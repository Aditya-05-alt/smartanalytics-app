import { requireReportGenerationAccess } from '@/lib/reportGeneration/access';
import { getReportAccount } from '@/lib/reportGeneration/demoAccounts';
import { buildCheckPath } from '@/lib/reportGeneration/checkPaths';
import { runReportDataCheck } from '@/lib/reportGeneration/dataCheck';
import { generateFilledPptx } from '@/lib/reportGeneration/fillPptx';

export const dynamic = 'force-dynamic';
export const maxDuration = 300;

function sse(event, data) {
  return `data: ${JSON.stringify({ event, ...data })}\n\n`;
}

export async function POST(req) {
  const gate = await requireReportGenerationAccess();
  if (!gate.ok) {
    return Response.json({ error: gate.error }, { status: gate.status });
  }

  let body;
  try {
    body = await req.json();
  } catch {
    return Response.json({ error: 'Invalid JSON body' }, { status: 400 });
  }

  const clientId = String(body?.client_id || '').trim();
  const startDate = String(body?.start_date || '').trim();
  const endDate = String(body?.end_date || '').trim();
  const generatePpt = body?.generate_ppt !== false;
  const generateExcel = body?.generate_excel === true;

  if (!clientId || !startDate || !endDate) {
    return Response.json(
      { error: 'client_id, start_date, and end_date are required' },
      { status: 400 }
    );
  }

  const account = await getReportAccount(clientId);
  if (!account) {
    return Response.json(
      { error: 'Unknown dealer — pick an account from the list' },
      { status: 404 }
    );
  }

  if (!account.templateReady) {
    return Response.json(
      { error: `${account.label} is not ready for the shared template yet` },
      { status: 400 }
    );
  }

  const checkPath = buildCheckPath({
    accountId: account.ga4CustomerId || account.id,
    from: startDate,
    to: endDate,
  });

  const encoder = new TextEncoder();
  const stream = new ReadableStream({
    async start(controller) {
      const push = (event, data = {}) => {
        controller.enqueue(encoder.encode(sse(event, data)));
      };

      try {
        push('progress', {
          payload: { message: `Local pipeline · ${account.label}` },
        });
        push('progress', {
          payload: { message: `Date range ${startDate} → ${endDate}` },
        });

        push('progress', {
          payload: { message: 'Checking Smart Final Data coverage…' },
        });
        const check = await runReportDataCheck({
          accountId: account.id,
          from: startDate,
          to: endDate,
        });
        if (check.ok) {
          const final = check.checks?.[0];
          push('progress', {
            payload: {
              message: final?.ok
                ? `Final data OK · ${final.detail}`
                : `Final data gaps · ${final?.detail || 'incomplete'}`,
            },
          });
        } else {
          push('progress', {
            payload: { message: `Data check warning: ${check.error}` },
          });
        }

        let ppt = null;
        if (generatePpt) {
        push('progress', {
          payload: {
            message: `Shared template · ${account.label} (${account.ga4CustomerId}) — output is a new file (template not overwritten)`,
          },
        });
          ppt = await generateFilledPptx({
            account,
            startDate,
            endDate,
            onProgress: (message) =>
              push('progress', { payload: { message } }),
          });
          push('progress', {
            payload: {
              message: `Download ready: ${ppt.downloadPath}`,
            },
          });
        } else {
          push('progress', {
            payload: { message: 'PowerPoint export skipped' },
          });
        }

        if (generateExcel) {
          push('progress', {
            payload: {
              message: 'Excel export not wired in local pipeline yet',
            },
          });
        }

        push('progress', {
          payload: { message: `Open data check URL: ${checkPath}` },
        });

        push('result', {
          data: {
            status: ppt ? 'filled' : 'checked',
            checkPath,
            checkUrl: checkPath,
            account: {
              id: account.id,
              name: account.label,
              ga4CustomerId: account.ga4CustomerId,
              templateKey: account.templateKey,
            },
            range: { start: startDate, end: endDate },
            exports: { ppt: generatePpt, excel: generateExcel },
            allOk: Boolean(check?.allOk),
            checks: check?.checks || [],
            ppt: ppt
              ? {
                  id: ppt.id,
                  filename: ppt.filename,
                  download_url: ppt.downloadPath,
                  placeholders_found: ppt.fill?.found_count || 0,
                  placeholders_missing: ppt.fill?.missing_count || 0,
                }
              : null,
            message: ppt
              ? `PPTX filled and ready to download (${ppt.filename}).`
              : 'Local check finished.',
          },
        });
      } catch (err) {
        push('error', { detail: err?.message || 'Generate failed' });
      } finally {
        controller.close();
      }
    },
  });

  return new Response(stream, {
    status: 200,
    headers: {
      'Content-Type': 'text/event-stream; charset=utf-8',
      'Cache-Control': 'no-cache, no-transform',
      Connection: 'keep-alive',
      'X-Accel-Buffering': 'no',
    },
  });
}
