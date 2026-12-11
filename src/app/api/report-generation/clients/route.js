import { NextResponse } from 'next/server';
import { requireReportGenerationAccess } from '@/lib/reportGeneration/access';
import { listReportAccounts } from '@/lib/reportGeneration/demoAccounts';

export const dynamic = 'force-dynamic';

export async function GET() {
  const gate = await requireReportGenerationAccess();
  if (!gate.ok) {
    return NextResponse.json({ error: gate.error }, { status: gate.status });
  }

  const clients = await listReportAccounts();
  return NextResponse.json({
    clients,
    meta: {
      template: 'shared-global',
      note: 'One Drive/global template for all dealers; each generate writes a unique file (no overwrite).',
    },
  });
}
