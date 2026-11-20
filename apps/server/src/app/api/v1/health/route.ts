import { jsonApiResponse } from '@/lib/apiResponse';
import { buildHealthPayload } from '@/lib/health';

export const dynamic = 'force-dynamic';

export async function GET() {
  return jsonApiResponse(buildHealthPayload());
}
