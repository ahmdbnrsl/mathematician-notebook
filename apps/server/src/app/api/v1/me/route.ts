import { corsPreflightResponse, jsonApiResponse } from '@/lib/apiResponse';
import { requireAuthenticatedSession } from '@/lib/authorization';
import { getCloudAuthRuntime } from '@/lib/runtime';

export const dynamic = 'force-dynamic';

export async function GET(request: Request) {
  const runtime = getCloudAuthRuntime();
  const authResult = await requireAuthenticatedSession(request, runtime);
  if (!authResult.ok) {
    return authResult.response;
  }

  const { user, session } = authResult.auth;
  return jsonApiResponse(
    {
      ok: true,
      user: {
        id: user.id,
        displayName: user.displayName,
        email: user.email,
        avatarUrl: user.avatarUrl,
        provider: user.provider,
      },
      session: {
        expiresAt: session.expiresAt,
      },
    },
    { status: 200, request, config: runtime.config },
  );
}

export async function OPTIONS(request: Request) {
  const { config } = getCloudAuthRuntime();
  return corsPreflightResponse(request, config, 'GET, OPTIONS');
}
