import fs from 'node:fs/promises';
import path from 'node:path';
import { JWT } from 'google-auth-library';
import { loadGcpServiceAccountCredentials } from '@/lib/pipeline/gcpCredentials';

const CACHE_DIR = path.join(process.cwd(), 'storage', 'report-generation', 'templates');
const CACHE_NAME = 'global-template.pptx';

/** Extract Drive file id from a share URL or raw id. */
export function parseDriveFileId(raw) {
  const s = String(raw || '').trim();
  if (!s) return '';
  const fromPath = s.match(/\/file\/d\/([a-zA-Z0-9_-]+)/);
  if (fromPath?.[1]) return fromPath[1];
  const fromQuery = s.match(/[?&]id=([a-zA-Z0-9_-]+)/);
  if (fromQuery?.[1]) return fromQuery[1];
  if (/^[a-zA-Z0-9_-]{20,}$/.test(s)) return s;
  return '';
}

export function getConfiguredTemplateDriveId() {
  return (
    parseDriveFileId(process.env.REPORT_GENERATION_TEMPLATE_DRIVE_ID) ||
    parseDriveFileId(process.env.REPORT_GENERATION_TEMPLATE_DRIVE_URL) ||
    parseDriveFileId(process.env.PPTX_TEMPLATE_DRIVE_ID) ||
    ''
  );
}

async function getDriveToken() {
  const credentials = loadGcpServiceAccountCredentials();
  const authClient = new JWT({
    email: credentials.client_email,
    key: credentials.private_key,
    scopes: ['https://www.googleapis.com/auth/drive.readonly'],
  });
  const { token } = await authClient.getAccessToken();
  if (!token) throw new Error('Failed to get Google Drive access token');
  return { token, clientEmail: credentials.client_email };
}

/**
 * Download the global PPTX template from Google Drive into project storage.
 * Reuses cache unless forceRefresh is true.
 */
export async function ensureGlobalDriveTemplate({
  forceRefresh = false,
  onProgress,
} = {}) {
  const fileId = getConfiguredTemplateDriveId();
  if (!fileId) {
    return { ok: false, reason: 'missing_env', path: null, fileId: null };
  }

  await fs.mkdir(CACHE_DIR, { recursive: true });
  const localPath = path.join(CACHE_DIR, CACHE_NAME);

  if (!forceRefresh) {
    try {
      const st = await fs.stat(localPath);
      if (st.size > 1000) {
        onProgress?.(`Using cached Drive template (${CACHE_NAME})`);
        return { ok: true, path: localPath, fileId, cached: true };
      }
    } catch {
      /* download */
    }
  }

  onProgress?.(`Downloading global template from Drive (${fileId})…`);
  const { token, clientEmail } = await getDriveToken();

  const metaRes = await fetch(
    `https://www.googleapis.com/drive/v3/files/${encodeURIComponent(fileId)}?fields=id,name,mimeType,size`,
    {
      headers: { Authorization: `Bearer ${token}` },
      signal: AbortSignal.timeout(30_000),
    }
  );
  if (!metaRes.ok) {
    const txt = await metaRes.text().catch(() => '');
    throw new Error(
      `Drive template meta ${metaRes.status}: ${txt.slice(0, 220)}. ` +
        `Share the file with ${clientEmail} (Viewer).`
    );
  }
  const meta = await metaRes.json();
  const mime = String(meta.mimeType || '');
  if (mime.includes('google-apps')) {
    throw new Error(
      `Drive file is a Google native type (${mime}), not a .pptx binary. Export/upload as PowerPoint.`
    );
  }

  const mediaRes = await fetch(
    `https://www.googleapis.com/drive/v3/files/${encodeURIComponent(fileId)}?alt=media`,
    {
      headers: { Authorization: `Bearer ${token}` },
      signal: AbortSignal.timeout(180_000),
    }
  );
  if (!mediaRes.ok) {
    const txt = await mediaRes.text().catch(() => '');
    throw new Error(
      `Drive template download ${mediaRes.status}: ${txt.slice(0, 220)}. ` +
        `Share the file with ${clientEmail} (Viewer).`
    );
  }

  const buf = Buffer.from(await mediaRes.arrayBuffer());
  if (buf.length < 1000) {
    throw new Error('Downloaded Drive template looks empty');
  }
  await fs.writeFile(localPath, buf);
  onProgress?.(
    `Downloaded template: ${meta.name || CACHE_NAME} (${buf.length.toLocaleString()} bytes)`
  );

  return {
    ok: true,
    path: localPath,
    fileId,
    cached: false,
    name: meta.name || null,
    size: buf.length,
  };
}
