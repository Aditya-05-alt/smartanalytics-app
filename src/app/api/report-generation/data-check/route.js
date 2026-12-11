import { NextResponse } from 'next/server';
import { requireReportGenerationAccess } from '@/lib/reportGeneration/access';
import { runReportDataCheck } from '@/lib/reportGeneration/dataCheck';

export const dynamic = 'force-dynamic';
export const maxDuration = 60;

export async function GET(request) {
  const gate = await requireReportGenerationAccess();
  if (!gate.ok) {
    return NextResponse.json({ error: gate.error }, { status: gate.status });
  }

  const { searchParams } = new URL(request.url);
  const accountId = searchParams.get('account') || searchParams.get('client') || '';
  const from = searchParams.get('from') || '';
  const to = searchParams.get('to') || '';

  const result = await runReportDataCheck({ accountId, from, to });
  if (!result.ok) {
    return NextResponse.json(
      { error: result.error, account: result.account || null, range: result.range || null },
      { status: result.status || 500 }
    );
  }

  return NextResponse.json(result);
}
