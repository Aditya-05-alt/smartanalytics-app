/**
 * Smoke-fill the cached global template — verifies every slide token is replaced.
 * Usage: node scripts/smoke_fill_pptx.mjs
 */
import FS from 'node:fs';
import path from 'node:path';
import { pathToFileURL } from 'node:url';
import JSZip from 'jszip';

const root = process.cwd();
const { fillPptxTemplate } = await import(
  pathToFileURL(
    path.join(root, 'src/lib/reportGeneration/pptxFillNode.js')
  ).href
);

const templatePath = path.join(
  root,
  'storage/report-generation/templates/global-template.pptx'
);
const outPath = path.join(root, 'storage/report-generation/smoke-full-fill.pptx');

// Collect every token still in the template (joined runs)
async function listTokens(pptxPath) {
  const buf = FS.readFileSync(pptxPath);
  const zip = await JSZip.loadAsync(buf);
  const slides = Object.keys(zip.files)
    .filter((n) => /^ppt\/slides\/slide\d+\.xml$/.test(n))
    .sort(
      (a, b) => Number(a.match(/(\d+)/)[1]) - Number(b.match(/(\d+)/)[1])
    );
  const all = new Set();
  for (const name of slides) {
    const xml = await zip.file(name).async('string');
    const paras = xml.match(/<a:p\b[\s\S]*?<\/a:p>/g) || [];
    for (const para of paras) {
      const runs = [...para.matchAll(/<a:t(?:\s[^>]*)?>([\s\S]*?)<\/a:t>/g)];
      const joined = runs.map((m) => m[1]).join('');
      const re = /\{\{\s*([a-zA-Z0-9_ ]+?)\s*\}\}/g;
      let m;
      while ((m = re.exec(joined))) {
        all.add(m[1].replace(/\s+/g, '').replace(/_+/g, '_'));
      }
    }
  }
  return [...all].sort();
}

const before = await listTokens(templatePath);
console.log('Template tokens:', before.length);

const tokens = Object.fromEntries(
  before.map((k) => {
    if (k === 'customer_name') return [k, 'Sky River RV'];
    if (k === 'current_month_label') return [k, 'November'];
    if (k === 'previous_month_label') return [k, 'October'];
    if (k.includes('duration')) return [k, '3m 12s'];
    if (k.includes('bounce') || k.includes('ctr') || k.includes('pct') || k.includes('share'))
      return [k, '12.34%'];
    if (k.startsWith('ads_cost') || k.startsWith('ads_cpc')) return [k, '$1,234.56'];
    return [k, '9,999'];
  })
);

const result = await fillPptxTemplate({
  templatePath,
  outputPath: outPath,
  data: tokens,
  brandMap: {
    'Zoomers RV': 'Sky River RV',
    "Zoomer's RV": 'Sky River RV',
    Zoomers: 'Sky River',
    Zoomer: 'Sky River',
  },
});

const after = await listTokens(outPath);
console.log(JSON.stringify({ ...result, remaining_tokens: after }, null, 2));

if (result.missing_count || after.length) {
  console.error('FAIL — leftover tokens:', after);
  process.exit(1);
}
console.log('OK — full deck filled, zero leftover tokens →', outPath);
