import fs from 'node:fs/promises';
import { requireReportGenerationAccess } from '@/lib/reportGeneration/access';
import {
  generatedPptxPath,
  readGeneratedMeta,
} from '@/lib/reportGeneration/fillPptx';

export const dynamic = 'force-dynamic';

export async function GET(_req, context) {
  const gate = await requireReportGenerationAccess();
  if (!gate.ok) {
    return Response.json({ error: gate.error }, { status: gate.status });
  }

  const params = await context.params;
  const id = params?.id;
  const meta = await readGeneratedMeta(id);
  if (!meta) {
    return Response.json({ error: 'Report not found' }, { status: 404 });
  }

  const filePath = generatedPptxPath(id);
  let buf;
  try {
    buf = await fs.readFile(filePath);
  } catch {
    return Response.json({ error: 'PPTX file missing' }, { status: 404 });
  }

  const filename = meta.filename || `report_${id}.pptx`;
  return new Response(buf, {
    status: 200,
    headers: {
      'Content-Type':
        'application/vnd.openxmlformats-officedocument.presentationml.presentation',
      'Content-Disposition': `attachment; filename="${filename}"`,
      'Cache-Control': 'no-store',
    },
  });
}
