/**
 * Overview compare chart as PNG (no native canvas — pure Node zlib PNG).
 * Paired bars: previous (gray) + current (blue) by day index.
 */
import zlib from 'node:zlib';

function dayLabel(iso) {
  const d = new Date(`${iso}T00:00:00`);
  if (Number.isNaN(d.getTime())) return '';
  return d.toLocaleString('en-US', { month: 'short', day: '2-digit' });
}

function pairSeries(current = [], previous = []) {
  const len = Math.max(current.length, previous.length);
  const out = [];
  for (let i = 0; i < len; i += 1) {
    out.push({
      curDate: current[i]?.date || previous[i]?.date || '',
      curValue: Number(current[i]?.views || 0),
      cmpValue: Number(previous[i]?.views || 0),
    });
  }
  return out;
}

function crc32(buf) {
  let c = ~0;
  for (let i = 0; i < buf.length; i += 1) {
    c ^= buf[i];
    for (let k = 0; k < 8; k += 1) {
      c = c & 1 ? (0xedb88320 ^ (c >>> 1)) : c >>> 1;
    }
  }
  return ~c >>> 0;
}

function pngChunk(type, data) {
  const typeBuf = Buffer.from(type, 'ascii');
  const len = Buffer.alloc(4);
  len.writeUInt32BE(data.length, 0);
  const crcBuf = Buffer.alloc(4);
  crcBuf.writeUInt32BE(crc32(Buffer.concat([typeBuf, data])), 0);
  return Buffer.concat([len, typeBuf, data, crcBuf]);
}

function encodePng(width, height, rgba) {
  const raw = Buffer.alloc((width * 4 + 1) * height);
  for (let y = 0; y < height; y += 1) {
    const rowStart = y * (width * 4 + 1);
    raw[rowStart] = 0;
    rgba.copy(raw, rowStart + 1, y * width * 4, (y + 1) * width * 4);
  }
  const ihdr = Buffer.alloc(13);
  ihdr.writeUInt32BE(width, 0);
  ihdr.writeUInt32BE(height, 4);
  ihdr[8] = 8;
  ihdr[9] = 6;
  ihdr[10] = 0;
  ihdr[11] = 0;
  ihdr[12] = 0;
  const compressed = zlib.deflateSync(raw);
  return Buffer.concat([
    Buffer.from([137, 80, 78, 71, 13, 10, 26, 10]),
    pngChunk('IHDR', ihdr),
    pngChunk('IDAT', compressed),
    pngChunk('IEND', Buffer.alloc(0)),
  ]);
}

function fillRect(rgba, w, x, y, rw, rh, color) {
  const x0 = Math.max(0, Math.floor(x));
  const y0 = Math.max(0, Math.floor(y));
  const x1 = Math.min(w, Math.ceil(x + rw));
  const y1 = Math.min(rgba.length / (w * 4), Math.ceil(y + rh));
  for (let py = y0; py < y1; py += 1) {
    for (let px = x0; px < x1; px += 1) {
      const i = (py * w + px) * 4;
      rgba[i] = color[0];
      rgba[i + 1] = color[1];
      rgba[i + 2] = color[2];
      rgba[i + 3] = color[3];
    }
  }
}

/** Tiny 5x7 digit/letter bitmap for axis labels (A-Z, 0-9, space, -). */
const GLYPHS = {
  ' ': [0, 0, 0, 0, 0],
  '-': [0, 0, 0x1f, 0, 0],
  0: [0x1f, 0x11, 0x11, 0x11, 0x1f],
  1: [0, 0x12, 0x1f, 0x10, 0],
  2: [0x1d, 0x15, 0x15, 0x15, 0x17],
  3: [0x11, 0x15, 0x15, 0x15, 0x1f],
  4: [0x7, 0x4, 0x4, 0x1f, 0x4],
  5: [0x17, 0x15, 0x15, 0x15, 0x1d],
  6: [0x1f, 0x15, 0x15, 0x15, 0x1d],
  7: [0x1, 0x1, 0x1d, 0x1, 0x1],
  8: [0x1f, 0x15, 0x15, 0x15, 0x1f],
  9: [0x17, 0x15, 0x15, 0x15, 0x1f],
  A: [0x1e, 0x5, 0x5, 0x5, 0x1e],
  B: [0x1f, 0x15, 0x15, 0x15, 0xa],
  C: [0xe, 0x11, 0x11, 0x11, 0xa],
  D: [0x1f, 0x11, 0x11, 0x11, 0xe],
  E: [0x1f, 0x15, 0x15, 0x15, 0x11],
  F: [0x1f, 0x5, 0x5, 0x5, 0x1],
  G: [0xe, 0x11, 0x15, 0x15, 0x1c],
  H: [0x1f, 0x4, 0x4, 0x4, 0x1f],
  I: [0x11, 0x1f, 0x11, 0],
  J: [0x8, 0x10, 0x10, 0x11, 0xf],
  K: [0x1f, 0x4, 0xa, 0x11, 0],
  L: [0x1f, 0x10, 0x10, 0x10, 0],
  M: [0x1f, 0x2, 0x4, 0x2, 0x1f],
  N: [0x1f, 0x2, 0x4, 0x8, 0x1f],
  O: [0xe, 0x11, 0x11, 0x11, 0xe],
  P: [0x1f, 0x5, 0x5, 0x5, 0x2],
  Q: [0xe, 0x11, 0x19, 0x11, 0x1e],
  R: [0x1f, 0x5, 0xd, 0x15, 0x12],
  S: [0x12, 0x15, 0x15, 0x15, 0x9],
  T: [0x1, 0x1, 0x1f, 0x1, 0x1],
  U: [0xf, 0x10, 0x10, 0x10, 0xf],
  V: [0x7, 0x8, 0x10, 0x8, 0x7],
  W: [0x1f, 0x8, 0x4, 0x8, 0x1f],
  X: [0x1b, 0x4, 0x4, 0x4, 0x1b],
  Y: [0x3, 0x4, 0x18, 0x4, 0x3],
  Z: [0x19, 0x15, 0x15, 0x15, 0x13],
  k: [0x1f, 0x4, 0xa, 0x10, 0],
};

function drawText(rgba, w, x, y, text, color, scale = 2) {
  let cx = Math.floor(x);
  const cy = Math.floor(y);
  const s = String(text || '').toUpperCase();
  for (const ch of s) {
    const g = GLYPHS[ch] || GLYPHS[' '];
    for (let col = 0; col < g.length; col += 1) {
      const bits = g[col];
      for (let row = 0; row < 5; row += 1) {
        if (bits & (1 << row)) {
          fillRect(rgba, w, cx + col * scale, cy + row * scale, scale, scale, color);
        }
      }
    }
    cx += (g.length + 1) * scale;
  }
}

/**
 * @returns {{ buffer: Buffer, contentType: string, ext: string }}
 */
export function buildOverviewCompareChartPng({
  current = [],
  previous = [],
  currentLabel = 'Current',
  previousLabel = 'Previous',
  width = 1100,
  height = 420,
} = {}) {
  const series = pairSeries(current, previous);
  const rgba = Buffer.alloc(width * height * 4, 255);
  // opaque white already from 255 fill — set alpha
  for (let i = 3; i < rgba.length; i += 4) rgba[i] = 255;

  const pad = { top: 48, right: 28, bottom: 64, left: 56 };
  const plotW = width - pad.left - pad.right;
  const plotH = height - pad.top - pad.bottom;
  const maxVal = Math.max(
    1,
    ...series.flatMap((d) => [d.curValue, d.cmpValue])
  );
  const niceMax = Math.ceil(maxVal / 1000) * 1000 || 1000;
  const n = Math.max(series.length, 1);
  const slot = plotW / n;
  const barW = Math.max(2, Math.min(14, slot * 0.32));
  const gap = 2;

  const COLOR_CUR = [59, 130, 246, 255];
  const COLOR_CMP = [148, 163, 184, 255];
  const GRID = [229, 231, 235, 255];
  const INK = [55, 65, 81, 255];
  const MUTED = [107, 114, 128, 255];

  drawText(rgba, width, pad.left, 16, 'VDP Views - Overview Compare', INK, 2);

  fillRect(rgba, width, width - 280, 16, 12, 12, COLOR_CMP);
  drawText(rgba, width, width - 262, 16, previousLabel.slice(0, 12), MUTED, 2);
  fillRect(rgba, width, width - 140, 16, 12, 12, COLOR_CUR);
  drawText(rgba, width, width - 122, 16, currentLabel.slice(0, 12), MUTED, 2);

  for (let i = 0; i <= 4; i += 1) {
    const v = (niceMax / 4) * i;
    const y = pad.top + plotH - (v / niceMax) * plotH;
    fillRect(rgba, width, pad.left, y, plotW, 1, GRID);
    const label = v >= 1000 ? `${Math.round(v / 1000)}k` : String(Math.round(v));
    drawText(rgba, width, 8, y - 5, label, MUTED, 2);
  }

  const labelEvery = n > 20 ? Math.ceil(n / 10) : n > 12 ? 2 : 1;
  series.forEach((item, i) => {
    const cx = pad.left + slot * i + slot / 2;
    const curH = (item.curValue / niceMax) * plotH;
    const cmpH = (item.cmpValue / niceMax) * plotH;
    fillRect(
      rgba,
      width,
      cx - barW - gap / 2,
      pad.top + plotH - cmpH,
      barW,
      cmpH,
      COLOR_CMP
    );
    fillRect(
      rgba,
      width,
      cx + gap / 2,
      pad.top + plotH - curH,
      barW,
      curH,
      COLOR_CUR
    );
    if (i % labelEvery === 0 || i === n - 1) {
      drawText(
        rgba,
        width,
        cx - 18,
        height - pad.bottom + 10,
        dayLabel(item.curDate),
        MUTED,
        1
      );
    }
  });

  const buffer = encodePng(width, height, rgba);
  return {
    buffer,
    contentType: 'image/png',
    ext: 'png',
  };
}

/** @deprecated alias */
export function buildOverviewCompareChartSvg(opts) {
  return buildOverviewCompareChartPng(opts);
}
