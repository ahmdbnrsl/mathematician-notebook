import { describe, expect, it } from 'vitest';
import {
  acceptNotebookInvitation,
  buildShareInviteLink,
  createNotebookInvitation,
  extractInviteTokenFromLocationHash,
  hasInviteHashParam,
  leaveSharedNotebook,
  listNotebookInvitations,
  listNotebookMembers,
  parseInviteTokenInput,
  revokeNotebookInvitation,
  revokeNotebookMember,
  updateNotebookMemberRole,
} from './cloudSharingClient';

const VALID_TOKEN = 'AbCdEfGhIjKlMnOpQrStUvWxYz0123456789_-abcd';

function jsonResponse(body: unknown, status = 200, headers: Record<string, string> = {}) {
  return new Response(JSON.stringify(body), {
    status,
    headers: { 'content-type': 'application/json', ...headers },
  });
}

describe('cloudSharingClient', () => {
  it('builds fragment-only invite links and extracts/parses invite tokens safely', () => {
    const link = buildShareInviteLink('http://127.0.0.1:3007/', VALID_TOKEN);
    expect(link).toBe(`http://127.0.0.1:3007/#invite=${VALID_TOKEN}`);
    expect(link).not.toContain('?invite=');

    expect(hasInviteHashParam(`#invite=${VALID_TOKEN}`)).toBe(true);
    expect(hasInviteHashParam('#invite=short')).toBe(true);
    expect(hasInviteHashParam('#other=123')).toBe(false);
    expect(extractInviteTokenFromLocationHash(`#invite=${VALID_TOKEN}`)).toBe(VALID_TOKEN);
    expect(extractInviteTokenFromLocationHash('#other=123')).toBeNull();
    expect(extractInviteTokenFromLocationHash('#invite=too-short')).toBeNull();

    expect(parseInviteTokenInput(VALID_TOKEN)).toBe(VALID_TOKEN);
    expect(parseInviteTokenInput(`  ${link}  `)).toBe(VALID_TOKEN);
    expect(parseInviteTokenInput('http://127.0.0.1:3007/?invite=' + VALID_TOKEN)).toBeNull();
    expect(parseInviteTokenInput('not-valid')).toBeNull();
  });

  it('calls member and invitation endpoints with credentials:include and parses typed responses', async () => {
    const calls: Array<{ url: string; method: string; credentials?: RequestCredentials }> = [];
    const mockFetch = async (input: RequestInfo | URL, init?: RequestInit) => {
      const url = typeof input === 'string' ? input : input.toString();
      const method = init?.method ?? 'GET';
      calls.push({ url, method, credentials: init?.credentials });

      if (url.endsWith('/members') && method === 'GET') {
        return jsonResponse({
          ok: true,
          currentUserRole: 'owner',
          members: [
            {
              membershipId: 'm-1',
              userId: 'u-1',
              displayName: 'Alice',
              role: 'owner',
              isOwner: true,
              isCurrentUser: true,
              createdAt: '2026-11-21T00:00:00.000Z',
            },
          ],
        });
      }
      if (url.endsWith('/invitations') && method === 'GET') {
        return jsonResponse({ ok: true, invitations: [] });
      }
      if (url.endsWith('/invitations') && method === 'POST') {
        return jsonResponse(
          {
            ok: true,
            inviteToken: VALID_TOKEN,
            invitation: {
              id: 'inv-1',
              notebookId: 'nb-1',
              targetRole: 'editor',
              status: 'pending',
              createdAt: '2026-11-21T00:00:00.000Z',
              expiresAt: '2026-11-24T00:00:00.000Z',
              acceptedAt: null,
              revokedAt: null,
              acceptedByDisplayName: null,
            },
          },
          201,
        );
      }
      if (url.endsWith('/invitations/inv-1') && method === 'DELETE') {
        return jsonResponse({
          ok: true,
          invitation: {
            id: 'inv-1',
            notebookId: 'nb-1',
            targetRole: 'editor',
            status: 'revoked',
            createdAt: '2026-11-21T00:00:00.000Z',
            expiresAt: '2026-11-24T00:00:00.000Z',
            acceptedAt: null,
            revokedAt: '2026-11-21T01:00:00.000Z',
            acceptedByDisplayName: null,
          },
        });
      }
      if (url.endsWith('/members/m-2') && method === 'PATCH') {
        return jsonResponse({
          ok: true,
          member: {
            membershipId: 'm-2',
            userId: 'u-2',
            displayName: 'Bob',
            role: 'viewer',
            isOwner: false,
            isCurrentUser: false,
            createdAt: '2026-11-21T00:00:00.000Z',
          },
        });
      }
      if (url.endsWith('/members/m-2') && method === 'DELETE') {
        return jsonResponse({ ok: true, revokedMembershipId: 'm-2' });
      }
      if (url.endsWith('/leave') && method === 'POST') {
        return jsonResponse({ ok: true, leftNotebookId: 'nb-1' });
      }
      if (url.endsWith('/api/v1/invitations/accept') && method === 'POST') {
        return jsonResponse({
          ok: true,
          membershipId: 'm-3',
          role: 'editor',
          notebook: {
            id: 'nb-1',
            ownerUserId: 'u-1',
            title: 'Shared Notes',
            schemaVersion: 2,
            metadataRevision: 1,
            documentHeadRevision: 0,
            createdAt: '2026-11-21T00:00:00.000Z',
            updatedAt: '2026-11-21T00:00:00.000Z',
            accessRole: 'editor',
            isOwner: false,
            contentSynced: false,
          },
        });
      }
      return jsonResponse({ ok: false }, 404);
    };

    const membersRes = await listNotebookMembers({
      apiBaseUrl: 'http://127.0.0.1:8080',
      notebookId: 'nb-1',
      fetchImpl: mockFetch,
    });
    expect(membersRes.ok).toBe(true);

    const invListRes = await listNotebookInvitations({
      apiBaseUrl: 'http://127.0.0.1:8080',
      notebookId: 'nb-1',
      fetchImpl: mockFetch,
    });
    expect(invListRes.ok).toBe(true);

    const createRes = await createNotebookInvitation({
      apiBaseUrl: 'http://127.0.0.1:8080',
      notebookId: 'nb-1',
      targetRole: 'editor',
      expiresInHours: 72,
      fetchImpl: mockFetch,
    });
    expect(createRes.ok && createRes.inviteToken).toBe(VALID_TOKEN);

    const revokeInvRes = await revokeNotebookInvitation({
      apiBaseUrl: 'http://127.0.0.1:8080',
      notebookId: 'nb-1',
      invitationId: 'inv-1',
      fetchImpl: mockFetch,
    });
    expect(revokeInvRes.ok && revokeInvRes.invitation.status).toBe('revoked');

    const roleRes = await updateNotebookMemberRole({
      apiBaseUrl: 'http://127.0.0.1:8080',
      notebookId: 'nb-1',
      membershipId: 'm-2',
      role: 'viewer',
      fetchImpl: mockFetch,
    });
    expect(roleRes.ok && roleRes.member.role).toBe('viewer');

    const revokeMemberRes = await revokeNotebookMember({
      apiBaseUrl: 'http://127.0.0.1:8080',
      notebookId: 'nb-1',
      membershipId: 'm-2',
      fetchImpl: mockFetch,
    });
    expect(revokeMemberRes.ok && revokeMemberRes.revokedMembershipId).toBe('m-2');

    const leaveRes = await leaveSharedNotebook({
      apiBaseUrl: 'http://127.0.0.1:8080',
      notebookId: 'nb-1',
      fetchImpl: mockFetch,
    });
    expect(leaveRes.ok && leaveRes.leftNotebookId).toBe('nb-1');

    const acceptRes = await acceptNotebookInvitation({
      apiBaseUrl: 'http://127.0.0.1:8080',
      token: VALID_TOKEN,
      fetchImpl: mockFetch,
    });
    expect(acceptRes.ok && acceptRes.notebook.title).toBe('Shared Notes');

    expect(calls.every((c) => c.credentials === 'include')).toBe(true);
  });

  it('maps error statuses cleanly (400 invalid invite, 401 session expired, 409 already member, 429 rate limited, network outage)', async () => {
    const invErr = await acceptNotebookInvitation({
      apiBaseUrl: 'http://127.0.0.1:8080',
      token: VALID_TOKEN,
      fetchImpl: async () =>
        jsonResponse(
          { ok: false, error: 'INVITATION_INVALID_OR_EXPIRED', message: 'Expired.' },
          400,
        ),
    });
    expect(!invErr.ok && invErr.error.kind).toBe('invalid_invitation');

    const alreadyErr = await acceptNotebookInvitation({
      apiBaseUrl: 'http://127.0.0.1:8080',
      token: VALID_TOKEN,
      fetchImpl: async () =>
        jsonResponse(
          { ok: false, error: 'ALREADY_MEMBER', existingRole: 'owner', message: 'Already owner.' },
          409,
        ),
    });
    expect(!alreadyErr.ok && alreadyErr.error.kind).toBe('already_member');

    const rateErr = await createNotebookInvitation({
      apiBaseUrl: 'http://127.0.0.1:8080',
      notebookId: 'nb-1',
      targetRole: 'viewer',
      fetchImpl: async () =>
        jsonResponse(
          { ok: false, error: 'RATE_LIMITED', message: 'Slow down.' },
          429,
          { 'retry-after': '45' },
        ),
    });
    expect(!rateErr.ok && rateErr.error.kind).toBe('rate_limited');
    if (!rateErr.ok && rateErr.error.kind === 'rate_limited') {
      expect(rateErr.error.retryAfterSeconds).toBe(45);
    }

    const unauthErr = await listNotebookMembers({
      apiBaseUrl: 'http://127.0.0.1:8080',
      notebookId: 'nb-1',
      fetchImpl: async () => jsonResponse({ ok: false, error: 'UNAUTHENTICATED' }, 401),
    });
    expect(!unauthErr.ok && unauthErr.error.kind).toBe('unauthenticated');

    const offlineErr = await listNotebookMembers({
      apiBaseUrl: 'http://127.0.0.1:8080',
      notebookId: 'nb-1',
      fetchImpl: async () => {
        throw new TypeError('Failed to fetch');
      },
    });
    expect(!offlineErr.ok && offlineErr.error.kind).toBe('unavailable');
  });
});
