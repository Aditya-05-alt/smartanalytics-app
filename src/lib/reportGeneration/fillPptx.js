import 'server-only';

import fs from 'node:fs/promises';
import path from 'node:path';
import { randomUUID } from 'node:crypto';
import { buildPptxFillData, monthLabel } from '@/lib/reportGeneration/buildFillData';
import { fillPptxTemplate } from '@/lib/reportGeneration/pptxFillNode';
import { buildOverviewCompareChartPng } from '@/lib/reportGeneration/overviewChart';
import {
  ensureGlobalDriveTemplate,
  getConfiguredTemplateDriveId,
} from '@/lib/reportGeneration/driveTemplate';

const TEMPLATE_REL = path.join(
  'templates',
  'report-generation',
  'sky-river-structure.pptx'
);

const OUTPUT_DIR = path.join(process.cwd(), 'storage', 'report-generation');

const SKY_RIVER_BRAND_MAP = {
  'Zoomers RV': 'Sky River RV',
  "Zoomer's RV": 'Sky River RV',
  Zoomers: 'Sky River',
  Zoomer: 'Sky River',
  'ZoomersRV.Com': 'SkyRiverRV.com',
  'Zoomers Meeting': 'Sky River Meeting',
};

export function localFallbackTemplatePath() {
  return path.join(process.cwd(), TEMPLATE_REL);
}

export function templatePathForAccount(account) {
  // Prefer Drive global template when configured; local file is fallback only.
  void account;
  return localFallbackTemplatePath();
}

async function resolveTemplatePath(account, onProgress) {
  const driveId = getConfiguredTemplateDriveId();
  if (driveId) {
    const downloaded = await ensureGlobalDriveTemplate({
      // Always refresh so Generate uses the current Drive global template.
      forceRefresh: true,
      onProgress,
    });
    if (downloaded.ok && downloaded.path) return downloaded.path;
  }
  const localPath = templatePathForAccount(account);
  await fs.access(localPath);
  onProgress?.('Using local fallback template (no Drive template configured)');
  return localPath;
}

export function brandMapForAccount(account) {
  const label = String(account?.label || '').trim();
  if (
    account?.id === 'sky-river' ||
    account?.key === 'sky-river' ||
    /sky\s*river/i.test(label)
  ) {
    return SKY_RIVER_BRAND_MAP;
  }
  // Same Zoomer-based global template → swap brand strings to this dealer.
  if (!label) return {};
  const short = label.replace(/\s+RV( Sales)?$/i, '').trim() || label;
  return {
    'Zoomers RV': label,
    "Zoomer's RV": label,
    Zoomers: short,
    Zoomer: short,
    'ZoomersRV.Com': `${short.replace(/\s+/g, '')}.com`,
    'Zoomers Meeting': `${short} Meeting`,
  };
}

/**
 * Fetch GA4/Ads token data, fill local PPTX template (Node-only), return download metadata.
 */
export async function generateFilledPptx({
  account,
  startDate,
  endDate,
  onProgress,
}) {
  const emit = (message) => onProgress?.(message);

  const templatePath = await resolveTemplatePath(account, emit);

  emit('Fetching GA4 Explore-matching totals for full template…');
  const { tokens, meta, chartSeries } = await buildPptxFillData({
    ga4CustomerId: account.ga4CustomerId,
    startDate,
    endDate,
    customerName: account.label,
  });
  emit(
    `Data fetched from ${meta.source || 'ga4_live_api'}: ${meta.tokenCount} tokens`
  );
  if (meta.sampleSlideTokens?.ga4_total_users) {
    emit(
      `Totals · ${meta.sampleSlideTokens.customer_name || account.label} · ${meta.sampleSlideTokens.current_month_label} · users ${meta.sampleSlideTokens.ga4_total_users} · sessions ${meta.sampleSlideTokens.ga4_total_sessions} · views ${meta.sampleSlideTokens.ga4_total_views}`
    );
  }
  if (meta.sampleSlideTokens?.ga4_paid_cross_users) {
    emit(
      `Paid+Cross · users ${meta.sampleSlideTokens.ga4_paid_cross_users} · sessions ${meta.sampleSlideTokens.ga4_paid_cross_sessions} · views ${meta.sampleSlideTokens.ga4_paid_cross_views}`
    );
  }
  if (meta.sampleSlideTokens?.vdp_total_views) {
    emit(
      `VDP · total ${meta.sampleSlideTokens.vdp_total_views} · org ${meta.sampleSlideTokens.vdp_org_views} · paid+cross ${meta.sampleSlideTokens.vdp_paid_cross_views} · fb ${meta.sampleSlideTokens.vdp_facebook_views} · direct ${meta.sampleSlideTokens.vdp_direct_views}`
    );
  }
  if (meta.sampleSlideTokens?.ads_cost) {
    emit(
      `Google Ads · cost ${meta.sampleSlideTokens.ads_cost} · impr ${meta.sampleSlideTokens.ads_impr} · clicks ${meta.sampleSlideTokens.ads_clicks} · CPC ${meta.sampleSlideTokens.ads_cpc} · CTR ${meta.sampleSlideTokens.ads_ctr} · IS ${meta.sampleSlideTokens.ads_impr_share}${meta.adsSource ? ` (${meta.adsSource})` : ''}`
    );
  }

  const chart = buildOverviewCompareChartPng({
    current: chartSeries?.current || [],
    previous: chartSeries?.previous || [],
    currentLabel: chartSeries?.currentLabel || 'Current',
    previousLabel: chartSeries?.previousLabel || 'Previous',
  });
  const chartImages = {
    chart_overview_compare: {
      buffer: chart.buffer,
      ext: chart.ext,
      contentType: chart.contentType,
    },
  };
  emit(
    `VDP Overview compare chart ready (${(chartSeries?.current || []).length} days)`
  );

  await fs.mkdir(OUTPUT_DIR, { recursive: true });
  const id = randomUUID();
  const label = monthLabel(endDate);
  const safeName = String(account.label || account.id)
    .replace(/[^\w\-]+/g, '_')
    .replace(/_+/g, '_');
  const filename = `${safeName}_${label}_filled.pptx`;
  const outputPath = path.join(OUTPUT_DIR, `${id}.pptx`);
  const dataPath = path.join(OUTPUT_DIR, `${id}.tokens.json`);
  const metaPath = path.join(OUTPUT_DIR, `${id}.meta.json`);

  await fs.writeFile(dataPath, JSON.stringify(tokens, null, 2), 'utf8');

  emit('Filling the template (project Node fill)…');
  const brandMap = brandMapForAccount(account);
  const fillResult = await fillPptxTemplate({
    templatePath,
    outputPath,
    data: tokens,
    brandMap,
    chartImages,
  });

  emit(
    `PPT filled successfully · ${fillResult.slides_processed || 0} slides · ${fillResult.found_count || 0} replacements`
  );
  if (fillResult.charts_replaced) {
    emit(`Overview compare chart swapped into ${fillResult.charts_replaced} picture(s)`);
  } else {
    emit(
      'No chart picture found — set Alt Text on the chart image to: chart_overview_compare'
    );
  }
  if (fillResult.missing_count) {
    emit(`WARNING — ${fillResult.missing_count} placeholders left unmatched`);
    for (const line of (fillResult.missing || []).slice(0, 5)) {
      emit(`  missing: ${line}`);
    }
  } else {
    emit('All placeholders filled across the full deck');
  }

  const downloadPath = `/api/report-generation/download/${id}`;
  const metaOut = {
    id,
    filename,
    downloadPath,
    account: {
      id: account.id,
      name: account.label,
      ga4CustomerId: account.ga4CustomerId,
    },
    range: { start: startDate, end: endDate },
    fill: fillResult,
    dataMeta: meta,
    createdAt: new Date().toISOString(),
  };
  await fs.writeFile(metaPath, JSON.stringify(metaOut, null, 2), 'utf8');

  return metaOut;
}

export async function readGeneratedMeta(id) {
  const safe = String(id || '').replace(/[^a-zA-Z0-9\-]/g, '');
  if (!safe) return null;
  try {
    const raw = await fs.readFile(path.join(OUTPUT_DIR, `${safe}.meta.json`), 'utf8');
    return JSON.parse(raw);
  } catch {
    return null;
  }
}

export function generatedPptxPath(id) {
  const safe = String(id || '').replace(/[^a-zA-Z0-9\-]/g, '');
  return path.join(OUTPUT_DIR, `${safe}.pptx`);
}
