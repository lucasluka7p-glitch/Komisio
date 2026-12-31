import { defaultHealthEvaluator } from '@/lib/server/health';

export const runtime = 'nodejs';
export const dynamic = 'force-dynamic';

export async function GET() {
  const result = await defaultHealthEvaluator.evaluate();
  // Public health reports no secret values, paths, database errors or customer data.
  return Response.json(result.body, {
    status: result.httpStatus,
    headers: { 'Cache-Control': 'no-store' },
  });
}
