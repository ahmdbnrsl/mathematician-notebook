import crypto from 'node:crypto';
import { Pool } from 'pg';

export interface VerifiedGoogleIdentity {
  readonly issuer: string;
  readonly subject: string;
  readonly email: string | null;
  readonly emailVerified: boolean;
  readonly displayName: string | null;
  readonly avatarUrl: string | null;
}

export interface AppUser {
  readonly id: string;
  readonly displayName: string | null;
  readonly email: string | null;
  readonly avatarUrl: string | null;
  readonly provider: 'google';
  readonly createdAt: string;
}

export interface CloudSession {
  readonly id: string;
  readonly userId: string;
  readonly tokenHash: string;
  readonly createdAt: string;
  readonly expiresAt: string;
  readonly revokedAt: string | null;
}

export interface ActiveSessionLookup {
  readonly user: AppUser;
  readonly session: CloudSession;
}

export interface IdentityRepository {
  upsertGoogleIdentity(verified: VerifiedGoogleIdentity): Promise<AppUser>;
  createSession(userId: string, tokenHash: string, expiresAt: Date): Promise<CloudSession>;
  findActiveSessionByTokenHash(tokenHash: string, now?: Date): Promise<ActiveSessionLookup | null>;
  revokeSessionByTokenHash(tokenHash: string, now?: Date): Promise<boolean>;
  close?(): Promise<void>;
}

/**
 * Production Neon PostgreSQL identity & session repository.
 * Enforces immutable `app_users.id`, unique `(issuer, subject)` on `identity_links`,
 * ACID transactional first-login creation, and SHA-256 hashed server-managed sessions.
 */
export class PostgresIdentityRepository implements IdentityRepository {
  private readonly pool: Pool;
  private readonly ownsPool: boolean;

  constructor(connectionStringOrPool: string | Pool) {
    if (typeof connectionStringOrPool === 'string') {
      this.pool = new Pool({
        connectionString: connectionStringOrPool,
        max: 5,
        idleTimeoutMillis: 15_000,
        connectionTimeoutMillis: 8_000,
      });
      this.ownsPool = true;
    } else {
      this.pool = connectionStringOrPool;
      this.ownsPool = false;
    }
  }

  async upsertGoogleIdentity(verified: VerifiedGoogleIdentity): Promise<AppUser> {
    if (!verified.issuer || !verified.subject) {
      throw new Error('Verified Google issuer and subject are required.');
    }
    const client = await this.pool.connect();
    try {
      await client.query('BEGIN');

      const existingLink = await client.query<{
        user_id: string;
      }>(
        `SELECT user_id FROM identity_links
         WHERE issuer = $1 AND subject = $2
         FOR UPDATE`,
        [verified.issuer, verified.subject],
      );

      let userId: string;
      if (existingLink.rows.length > 0) {
        userId = existingLink.rows[0].user_id;
        await client.query(
          `UPDATE identity_links
           SET last_verified_at = NOW(), email_verified = $3
           WHERE issuer = $1 AND subject = $2`,
          [verified.issuer, verified.subject, verified.emailVerified],
        );
        await client.query(
          `UPDATE app_users
           SET display_name = COALESCE($2, display_name),
               primary_email = COALESCE($3, primary_email),
               avatar_url = COALESCE($4, avatar_url),
               updated_at = NOW()
           WHERE id = $1`,
          [userId, verified.displayName, verified.email, verified.avatarUrl],
        );
      } else {
        const candidateUserId = crypto.randomUUID();
        const linkId = crypto.randomUUID();
        await client.query(
          `INSERT INTO app_users (id, display_name, primary_email, avatar_url)
           VALUES ($1, $2, $3, $4)`,
          [candidateUserId, verified.displayName, verified.email, verified.avatarUrl],
        );
        const linkInsert = await client.query<{ user_id: string }>(
          `INSERT INTO identity_links
             (id, user_id, provider, issuer, subject, email_at_link, email_verified)
           VALUES ($1, $2, 'google', $3, $4, $5, $6)
           ON CONFLICT (issuer, subject) DO NOTHING
           RETURNING user_id`,
          [
            linkId,
            candidateUserId,
            verified.issuer,
            verified.subject,
            verified.email,
            verified.emailVerified,
          ],
        );

        if (linkInsert.rows.length > 0) {
          userId = linkInsert.rows[0].user_id;
        } else {
          // Concurrent first-login race: clean up unused candidate user and load winning identity.
          await client.query('DELETE FROM app_users WHERE id = $1', [candidateUserId]);
          const winner = await client.query<{ user_id: string }>(
            'SELECT user_id FROM identity_links WHERE issuer = $1 AND subject = $2',
            [verified.issuer, verified.subject],
          );
          if (winner.rows.length === 0) {
            throw new Error('Identity link resolution failed during concurrent sign-in.');
          }
          userId = winner.rows[0].user_id;
        }
      }

      const userRes = await client.query<{
        id: string;
        display_name: string | null;
        primary_email: string | null;
        avatar_url: string | null;
        created_at: Date;
      }>(
        `SELECT id, display_name, primary_email, avatar_url, created_at
         FROM app_users
         WHERE id = $1`,
        [userId],
      );

      await client.query('COMMIT');
      const row = userRes.rows[0];
      return Object.freeze({
        id: row.id,
        displayName: row.display_name,
        email: row.primary_email,
        avatarUrl: row.avatar_url,
        provider: 'google' as const,
        createdAt: row.created_at.toISOString(),
      });
    } catch (error) {
      await client.query('ROLLBACK').catch(() => undefined);
      throw error;
    } finally {
      client.release();
    }
  }

  async createSession(userId: string, tokenHash: string, expiresAt: Date): Promise<CloudSession> {
    const id = crypto.randomUUID();
    const res = await this.pool.query<{
      id: string;
      user_id: string;
      token_hash: string;
      created_at: Date;
      expires_at: Date;
      revoked_at: Date | null;
    }>(
      `INSERT INTO cloud_sessions (id, user_id, token_hash, expires_at)
       VALUES ($1, $2, $3, $4)
       RETURNING id, user_id, token_hash, created_at, expires_at, revoked_at`,
      [id, userId, tokenHash, expiresAt.toISOString()],
    );
    const row = res.rows[0];
    return Object.freeze({
      id: row.id,
      userId: row.user_id,
      tokenHash: row.token_hash,
      createdAt: row.created_at.toISOString(),
      expiresAt: row.expires_at.toISOString(),
      revokedAt: row.revoked_at ? row.revoked_at.toISOString() : null,
    });
  }

  async findActiveSessionByTokenHash(
    tokenHash: string,
    now: Date = new Date(),
  ): Promise<ActiveSessionLookup | null> {
    const res = await this.pool.query<{
      session_id: string;
      user_id: string;
      token_hash: string;
      session_created_at: Date;
      expires_at: Date;
      revoked_at: Date | null;
      display_name: string | null;
      primary_email: string | null;
      avatar_url: string | null;
      user_created_at: Date;
    }>(
      `SELECT
         s.id AS session_id,
         s.user_id,
         s.token_hash,
         s.created_at AS session_created_at,
         s.expires_at,
         s.revoked_at,
         u.display_name,
         u.primary_email,
         u.avatar_url,
         u.created_at AS user_created_at
       FROM cloud_sessions s
       INNER JOIN app_users u ON u.id = s.user_id
       WHERE s.token_hash = $1
         AND s.revoked_at IS NULL
         AND s.expires_at > $2`,
      [tokenHash, now.toISOString()],
    );
    if (res.rows.length === 0) return null;
    const row = res.rows[0];
    return Object.freeze({
      user: Object.freeze({
        id: row.user_id,
        displayName: row.display_name,
        email: row.primary_email,
        avatarUrl: row.avatar_url,
        provider: 'google' as const,
        createdAt: row.user_created_at.toISOString(),
      }),
      session: Object.freeze({
        id: row.session_id,
        userId: row.user_id,
        tokenHash: row.token_hash,
        createdAt: row.session_created_at.toISOString(),
        expiresAt: row.expires_at.toISOString(),
        revokedAt: row.revoked_at ? row.revoked_at.toISOString() : null,
      }),
    });
  }

  async revokeSessionByTokenHash(tokenHash: string, now: Date = new Date()): Promise<boolean> {
    const res = await this.pool.query(
      `UPDATE cloud_sessions
       SET revoked_at = $2
       WHERE token_hash = $1 AND revoked_at IS NULL`,
      [tokenHash, now.toISOString()],
    );
    return (res.rowCount ?? 0) > 0;
  }

  async close(): Promise<void> {
    if (this.ownsPool) {
      await this.pool.end();
    }
  }
}

/**
 * Isolated in-memory repository implementing the exact relational constraints of
 * `app_users`, `identity_links(issuer, subject)`, and `cloud_sessions` for automated tests.
 */
export class MemoryIdentityRepository implements IdentityRepository {
  private readonly users = new Map<string, AppUser>();
  private readonly linksByKey = new Map<string, string>();
  private readonly sessionsByHash = new Map<string, CloudSession>();

  async upsertGoogleIdentity(verified: VerifiedGoogleIdentity): Promise<AppUser> {
    if (!verified.issuer || !verified.subject) {
      throw new Error('Verified Google issuer and subject are required.');
    }
    const key = `${verified.issuer}\u0000${verified.subject}`;
    const existingUserId = this.linksByKey.get(key);
    if (existingUserId) {
      const existing = this.users.get(existingUserId)!;
      const updated: AppUser = Object.freeze({
        ...existing,
        displayName: verified.displayName ?? existing.displayName,
        email: verified.email ?? existing.email,
        avatarUrl: verified.avatarUrl ?? existing.avatarUrl,
      });
      this.users.set(existingUserId, updated);
      return updated;
    }

    const user: AppUser = Object.freeze({
      id: crypto.randomUUID(),
      displayName: verified.displayName,
      email: verified.email,
      avatarUrl: verified.avatarUrl,
      provider: 'google',
      createdAt: new Date().toISOString(),
    });
    this.users.set(user.id, user);
    this.linksByKey.set(key, user.id);
    return user;
  }

  async createSession(userId: string, tokenHash: string, expiresAt: Date): Promise<CloudSession> {
    if (!this.users.has(userId)) {
      throw new Error('Cannot create session for unknown user.');
    }
    if (this.sessionsByHash.has(tokenHash)) {
      throw new Error('Duplicate session token hash.');
    }
    const session: CloudSession = Object.freeze({
      id: crypto.randomUUID(),
      userId,
      tokenHash,
      createdAt: new Date().toISOString(),
      expiresAt: expiresAt.toISOString(),
      revokedAt: null,
    });
    this.sessionsByHash.set(tokenHash, session);
    return session;
  }

  async findActiveSessionByTokenHash(
    tokenHash: string,
    now: Date = new Date(),
  ): Promise<ActiveSessionLookup | null> {
    const session = this.sessionsByHash.get(tokenHash);
    if (!session || session.revokedAt !== null) return null;
    if (Date.parse(session.expiresAt) <= now.getTime()) return null;
    const user = this.users.get(session.userId);
    if (!user) return null;
    return Object.freeze({ user, session });
  }

  async revokeSessionByTokenHash(tokenHash: string, now: Date = new Date()): Promise<boolean> {
    const session = this.sessionsByHash.get(tokenHash);
    if (!session || session.revokedAt !== null) return false;
    this.sessionsByHash.set(
      tokenHash,
      Object.freeze({ ...session, revokedAt: now.toISOString() }),
    );
    return true;
  }

  getUserDisplayName(userId: string): string | null {
    return this.users.get(userId)?.displayName ?? null;
  }

  get userCount(): number {
    return this.users.size;
  }
}
