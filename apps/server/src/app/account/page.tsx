import { cookies } from 'next/headers';
import { resolveAuthErrorNotice, resolvePrimaryWebOrigin } from '@/lib/accountView';
import { getCloudAuthRuntime } from '@/lib/runtime';
import { SESSION_COOKIE_NAME, hashSessionToken } from '@/lib/sessionCookie';
import { AccountClient, type AccountUserView, type AccountViewStatus } from './AccountClient';

export const dynamic = 'force-dynamic';

interface AccountPageProps {
  readonly searchParams: Promise<{ readonly error?: string | string[] }>;
}

export default async function CloudAccountPage({ searchParams }: AccountPageProps) {
  const runtime = getCloudAuthRuntime();
  const { config, repository, now } = runtime;
  const resolvedParams = await searchParams;
  const rawError = Array.isArray(resolvedParams.error)
    ? resolvedParams.error[0]
    : resolvedParams.error;
  const errorNotice = resolveAuthErrorNotice(rawError);
  const primaryWebOrigin = resolvePrimaryWebOrigin(config);

  let initialStatus: AccountViewStatus = 'signed_out';
  let initialUser: AccountUserView | null = null;
  let initialExpiresAt: string | null = null;

  if (!config.isAuthOperational || !repository) {
    initialStatus = 'unconfigured';
  } else {
    const cookieStore = await cookies();
    const rawToken = cookieStore.get(SESSION_COOKIE_NAME)?.value;
    if (rawToken) {
      try {
        const active = await repository.findActiveSessionByTokenHash(
          hashSessionToken(rawToken),
          now(),
        );
        if (active) {
          initialStatus = 'authenticated';
          initialUser = {
            id: active.user.id,
            displayName: active.user.displayName,
            email: active.user.email,
            avatarUrl: active.user.avatarUrl,
            provider: active.user.provider,
          };
          initialExpiresAt = active.session.expiresAt;
        }
      } catch {
        initialStatus = 'storage_error';
      }
    }
  }

  return (
    <AccountClient
      initialStatus={initialStatus}
      initialUser={initialUser}
      initialExpiresAt={initialExpiresAt}
      primaryWebOrigin={primaryWebOrigin}
      allowedWebOrigins={config.allowedWebOrigins}
      initialError={errorNotice}
    />
  );
}
