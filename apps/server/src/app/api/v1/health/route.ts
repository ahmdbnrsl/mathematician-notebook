import { corsPreflightResponse, jsonApiResponse } from '@/lib/apiResponse';
import { buildHealthPayload } from '@/lib/health';
import { getCloudAuthRuntime } from '@/lib/runtime';

export const dynamic = 'force-dynamic';

export async function GET(request?: Request) {
  const { config, now } = getCloudAuthRuntime();
  return jsonApiResponse(buildHealthPayload(now(), config), {
    status: 200,
    request,
    config,
  });
}

export async function OPTIONS(request: Request) {
  const { config } = getCloudAuthRuntime();
  return corsPreflightResponse(request, config, 'GET, OPTIONS');
}
