import fs from 'node:fs/promises';
import JSZip from 'jszip';

function escapeXml(value) {
  return String(value ?? '')
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;');
}

function unescapeXml(value) {
  return String(value ?? '')
    .replace(/&lt;/g, '<')
    .replace(/&gt;/g, '>')
    .replace(/&quot;/g, '"')
    .replace(/&apos;/g, "'")
    .replace(/&amp;/g, '&');
}

function escapeRegex(value) {
  return String(value).replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
}

/** Match {{token}} even with odd spaces inside braces / around underscores. */
function flexTokenRegex(key) {
  const parts = String(key)
    .split('_')
    .map((part) => escapeRegex(part));
  const body = parts.join('\\s*_\\s*');
  return new RegExp(`\\{\\{\\s*${body}\\s*\\}\\}`, 'g');
}

function applyReplacements(text, data, brandMap, found) {
  let out = text;

  if (brandMap) {
    for (const [old, next] of Object.entries(brandMap)) {
      if (!old) continue;
      if (out.includes(old)) out = out.split(old).join(String(next));
    }
  }

  if (!out.includes('{{') && !out.includes('PLACEHOLDER_')) return out;

  for (const [key, value] of Object.entries(data || {})) {
    const str = String(value ?? '');
    const tag1 = `{{${key}}}`;
    const tag2 = `PLACEHOLDER_${key}`;
    if (out.includes(tag1)) {
      out = out.split(tag1).join(str);
      found.push(key);
    }
    if (out.includes(tag2)) {
      out = out.split(tag2).join(str);
      found.push(key);
    }
    const flex = flexTokenRegex(key);
    if (flex.test(out)) {
      out = out.replace(flexTokenRegex(key), () => {
        found.push(key);
        return str;
      });
    }
  }

  return out;
}

/**
 * Replace tokens inside one OOXML paragraph by joining a:t runs,
 * writing the result into the first run, and clearing the rest.
 */
function rewriteParagraphXml(paraXml, data, brandMap, found, missing, slideLabel) {
  const runRe = /<a:t(\s[^>]*)?>([\s\S]*?)<\/a:t>/g;
  const runs = [...paraXml.matchAll(runRe)];
  if (!runs.length) return paraXml;

  const joined = runs.map((m) => unescapeXml(m[2])).join('');
  if (
    !joined.includes('{{') &&
    !joined.includes('PLACEHOLDER_') &&
    !(brandMap && Object.keys(brandMap).some((k) => k && joined.includes(k)))
  ) {
    return paraXml;
  }

  const replaced = applyReplacements(joined, data, brandMap, found);
  if (replaced.includes('{{') || replaced.includes('PLACEHOLDER_')) {
    missing.push(`${slideLabel}: ${replaced.slice(0, 100)}`);
  }
  if (replaced === joined) return paraXml;

  let runIndex = 0;
  return paraXml.replace(runRe, (_full, attrs = '') => {
    const text = runIndex === 0 ? escapeXml(replaced) : '';
    runIndex += 1;
    return `<a:t${attrs || ''}>${text}</a:t>`;
  });
}

function rewriteXmlDoc(xml, data, brandMap, found, missing, label) {
  return xml.replace(/<a:p\b[\s\S]*?<\/a:p>/g, (para) =>
    rewriteParagraphXml(para, data, brandMap, found, missing, label)
  );
}

/**
 * Find pictures whose alt text / title contains a chart key, resolve media paths.
 * In PowerPoint: select picture → Alt Text → Description = chart_overview_compare
 */
async function replaceChartImages(zip, chartImages = {}) {
  const replaced = [];
  if (!chartImages || !Object.keys(chartImages).length) return replaced;

  const slideNames = Object.keys(zip.files).filter((name) =>
    /^ppt\/slides\/slide\d+\.xml$/.test(name)
  );

  for (const slidePath of slideNames) {
    const xml = await zip.file(slidePath).async('string');
    const relsPath = slidePath.replace(
      'ppt/slides/',
      'ppt/slides/_rels/'
    ) + '.rels';
    const relsFile = zip.file(relsPath);
    if (!relsFile) continue;
    const relsXml = await relsFile.async('string');

    const ridToTarget = {};
    for (const m of relsXml.matchAll(
      /Id="(rId\d+)"[^>]*Target="([^"]+)"|Target="([^"]+)"[^>]*Id="(rId\d+)"/g
    )) {
      const id = m[1] || m[4];
      const target = m[2] || m[3];
      if (id && target) ridToTarget[id] = target;
    }

    // Picture non-visual props: descr / title hold our chart key
    const picBlocks = xml.match(/<p:pic\b[\s\S]*?<\/p:pic>/g) || [];
    for (const pic of picBlocks) {
      const descr =
        pic.match(/descr="([^"]*)"/i)?.[1] ||
        pic.match(/title="([^"]*)"/i)?.[1] ||
        '';
      const key = Object.keys(chartImages).find((k) =>
        descr.toLowerCase().includes(k.toLowerCase())
      );
      if (!key) continue;

      const embed =
        pic.match(/a:blip[^>]*r:embed="(rId\d+)"/)?.[1] ||
        pic.match(/r:embed="(rId\d+)"/)?.[1];
      if (!embed || !ridToTarget[embed]) continue;

      let target = ridToTarget[embed].replace(/^\.\.\//, 'ppt/');
      if (target.startsWith('media/')) target = `ppt/${target}`;
      // ../media/foo.png from slides/ → ppt/media/foo.png
      if (ridToTarget[embed].startsWith('../media/')) {
        target = `ppt/media/${ridToTarget[embed].slice('../media/'.length)}`;
      }

      const image = chartImages[key];
      if (!image?.buffer) continue;

      // Keep original media path/extension when PNG; otherwise write alongside.
      let mediaPath = target;
      if (image.ext && !mediaPath.endsWith(`.${image.ext}`)) {
        mediaPath = mediaPath.replace(/\.[^.]+$/, `.${image.ext}`);
        const newRelTarget = ridToTarget[embed].replace(
          /\.[^.]+$/,
          `.${image.ext}`
        );
        const nextRels = relsXml.replace(
          new RegExp(`(Id="${embed}"[^>]*Target=")[^"]+(")`),
          `$1${newRelTarget}$2`
        );
        if (nextRels !== relsXml) zip.file(relsPath, nextRels);
      }

      zip.file(mediaPath, image.buffer);
      replaced.push({ slide: slidePath, key, mediaPath });
    }
  }

  return replaced;
}

/**
 * Fill a local .pptx template with token/brand replacements (Node-only).
 * Walks every slide (and notes) so the full deck is populated.
 * Optional chartImages: { chart_overview_compare: { buffer, ext } }
 */
export async function fillPptxTemplate({
  templatePath,
  outputPath,
  data,
  brandMap = {},
  chartImages = {},
}) {
  const buf = await fs.readFile(templatePath);
  const zip = await JSZip.loadAsync(buf);
  const found = [];
  const missing = [];

  const slideNames = Object.keys(zip.files)
    .filter((name) => /^ppt\/slides\/slide\d+\.xml$/.test(name))
    .sort((a, b) => {
      const na = Number(a.match(/slide(\d+)/)?.[1] || 0);
      const nb = Number(b.match(/slide(\d+)/)?.[1] || 0);
      return na - nb;
    });

  for (const name of slideNames) {
    const slideNum = name.match(/slide(\d+)/)?.[1] || '?';
    const xml = await zip.file(name).async('string');
    const next = rewriteXmlDoc(
      xml,
      data,
      brandMap,
      found,
      missing,
      `Slide ${slideNum}`
    );
    if (next !== xml) zip.file(name, next);
  }

  const noteNames = Object.keys(zip.files).filter((name) =>
    /^ppt\/notesSlides\/notesSlide\d+\.xml$/.test(name)
  );
  for (const name of noteNames) {
    const num = name.match(/notesSlide(\d+)/)?.[1] || '?';
    const xml = await zip.file(name).async('string');
    const next = rewriteXmlDoc(
      xml,
      data,
      brandMap,
      found,
      missing,
      `Notes ${num}`
    );
    if (next !== xml) zip.file(name, next);
  }

  const chartsReplaced = await replaceChartImages(zip, chartImages);

  const out = await zip.generateAsync({
    type: 'nodebuffer',
    compression: 'DEFLATE',
  });
  await fs.writeFile(outputPath, out);

  return {
    found: [...new Set(found)].sort(),
    found_count: found.length,
    missing: [...new Set(missing)].sort(),
    missing_count: new Set(missing).size,
    slides_processed: slideNames.length,
    charts_replaced: chartsReplaced.length,
    charts: chartsReplaced,
    output: outputPath,
  };
}
