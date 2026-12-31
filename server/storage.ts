import fs from 'node:fs';
import path from 'node:path';
import type { AppSettings, StorageStatus } from '../src/types';

function isSafeRemoteUrl(raw: string): boolean {
  if (!raw || !raw.trim()) return false;
  try {
    const u = new URL(raw.trim());
    if (u.protocol !== 'https:' && u.protocol !== 'http:') return false;
    const h = u.hostname.toLowerCase();
    if (
      h === '127.0.0.1' ||
      h === 'localhost' ||
      h === '169.254.169.254' ||
      h === 'metadata.google.internal' ||
      h.startsWith('10.') ||
      h.startsWith('192.168.')
    ) {
      return false;
    }
    return true;
  } catch {
    return false;
  }
}

export function getActiveVaultDir(settings: AppSettings, fallbackDir: string): string {
  if (settings.storageMode === 'hetzner_mount' && settings.vaultMountPath.trim()) {
    return path.resolve(settings.vaultMountPath.trim());
  }
  if (settings.vaultMountPath.trim()) {
    return path.resolve(settings.vaultMountPath.trim());
  }
  return path.resolve(fallbackDir);
}

export function isWebDavConfigured(): boolean {
  return Boolean(
    process.env.WEBDAV_URL?.trim() &&
      process.env.WEBDAV_USER?.trim() &&
      process.env.WEBDAV_PASS?.trim()
  );
}

export function isS3Configured(): boolean {
  return Boolean(
    process.env.S3_ENDPOINT?.trim() &&
      process.env.S3_BUCKET?.trim() &&
      process.env.S3_ACCESS_KEY?.trim() &&
      process.env.S3_SECRET_KEY?.trim()
  );
}

function getWebDavHeaders(): Record<string, string> {
  const user = process.env.WEBDAV_USER || '';
  const pass = process.env.WEBDAV_PASS || '';
  const token = Buffer.from(`${user}:${pass}`).toString('base64');
  return { Authorization: `Basic ${token}` };
}

export function resolveSafeFilePath(baseDir: string, storedName: string): string | null {
  const safeBase = path.basename(storedName);
  const resolved = path.resolve(baseDir, safeBase);
  if (!resolved.startsWith(path.resolve(baseDir) + path.sep)) return null;
  return resolved;
}

export async function inspectStorageStatus(
  settings: AppSettings,
  fallbackDir: string
): Promise<StorageStatus> {
  const mode = settings.storageMode;
  const activeDir = getActiveVaultDir(settings, fallbackDir);
  const webdavReady = isWebDavConfigured();
  const s3Ready = isS3Configured();

  if (mode === 'webdav') {
    const url = process.env.WEBDAV_URL?.trim() || '';
    if (!webdavReady || !isSafeRemoteUrl(url)) {
      return {
        mode,
        activePath: url || '(WEBDAV_URL not set)',
        accessible: false,
        writable: false,
        freeBytes: null,
        totalBytes: null,
        webdavConfigured: webdavReady,
        s3Configured: s3Ready,
        envHints: ['WEBDAV_URL', 'WEBDAV_USER', 'WEBDAV_PASS'],
        message: 'Set WEBDAV_URL, WEBDAV_USER, and WEBDAV_PASS in your server environment to connect Hetzner Storage Box over WebDAV.',
      };
    }
    try {
      const res = await fetch(url, {
        method: 'OPTIONS',
        headers: getWebDavHeaders(),
        signal: AbortSignal.timeout(8000),
      });
      const ok = res.ok || res.status === 207 || res.status === 405;
      return {
        mode,
        activePath: url,
        accessible: ok,
        writable: ok,
        freeBytes: null,
        totalBytes: null,
        webdavConfigured: true,
        s3Configured: s3Ready,
        envHints: ['WEBDAV_URL', 'WEBDAV_USER', 'WEBDAV_PASS'],
        message: ok
          ? `Connected to WebDAV endpoint (HTTP ${res.status}).`
          : `WebDAV endpoint responded with HTTP ${res.status}.`,
      };
    } catch (err) {
      return {
        mode,
        activePath: url,
        accessible: false,
        writable: false,
        freeBytes: null,
        totalBytes: null,
        webdavConfigured: true,
        s3Configured: s3Ready,
        envHints: ['WEBDAV_URL', 'WEBDAV_USER', 'WEBDAV_PASS'],
        message: err instanceof Error ? err.message : 'Could not reach WebDAV endpoint.',
      };
    }
  }

  if (mode === 's3') {
    const ep = process.env.S3_ENDPOINT?.trim() || '';
    const bucket = process.env.S3_BUCKET?.trim() || '';
    return {
      mode,
      activePath: ep && bucket ? `${ep.replace(/\/+$/, '')}/${bucket}` : '(S3 env vars not set)',
      accessible: s3Ready,
      writable: s3Ready,
      freeBytes: null,
      totalBytes: null,
      webdavConfigured: webdavReady,
      s3Configured: s3Ready,
      envHints: ['S3_ENDPOINT', 'S3_BUCKET', 'S3_REGION', 'S3_ACCESS_KEY', 'S3_SECRET_KEY'],
      message: s3Ready
        ? 'S3 credentials detected on server. Local disk cache stays active until S3 bucket binding is tested.'
        : 'Set S3_ENDPOINT, S3_BUCKET, S3_ACCESS_KEY, and S3_SECRET_KEY in your server environment.',
    };
  }

  // Local folder or mounted Hetzner Storage Box folder
  let accessible = false;
  let writable = false;
  let freeBytes: number | null = null;
  let totalBytes: number | null = null;
  let message = '';

  try {
    fs.mkdirSync(activeDir, { recursive: true });
    fs.accessSync(activeDir, fs.constants.R_OK);
    accessible = true;
    const probeFile = path.join(activeDir, `.walla_probe_${Date.now()}`);
    fs.writeFileSync(probeFile, 'ok');
    fs.unlinkSync(probeFile);
    writable = true;

    if (typeof fs.statfsSync === 'function') {
      const st = fs.statfsSync(activeDir);
      freeBytes = Number(st.bavail) * Number(st.bsize);
      totalBytes = Number(st.blocks) * Number(st.bsize);
    }
    message =
      mode === 'hetzner_mount'
        ? `Mounted storage folder verified read/write at ${activeDir}.`
        : `Local vault directory verified read/write at ${activeDir}.`;
  } catch (err) {
    message = err instanceof Error ? err.message : `Cannot access storage folder ${activeDir}.`;
  }

  return {
    mode,
    activePath: activeDir,
    accessible,
    writable,
    freeBytes,
    totalBytes,
    webdavConfigured: webdavReady,
    s3Configured: s3Ready,
    envHints: ['VAULT_DIR', 'VAULT_MODE'],
    message,
  };
}

export async function uploadToWebDav(storedName: string, buffer: Buffer, mimeType: string): Promise<void> {
  const base = (process.env.WEBDAV_URL || '').replace(/\/+$/, '');
  if (!isSafeRemoteUrl(base) || !isWebDavConfigured()) {
    throw new Error('WebDAV storage is not configured in server environment.');
  }
  const target = `${base}/${encodeURIComponent(path.basename(storedName))}`;
  const res = await fetch(target, {
    method: 'PUT',
    headers: {
      ...getWebDavHeaders(),
      'Content-Type': mimeType || 'application/octet-stream',
    },
    body: new Uint8Array(buffer),
    signal: AbortSignal.timeout(30000),
  });
  if (!res.ok) {
    throw new Error(`WebDAV upload failed with HTTP ${res.status}.`);
  }
}

export async function fetchFromWebDav(storedName: string): Promise<Buffer> {
  const base = (process.env.WEBDAV_URL || '').replace(/\/+$/, '');
  if (!isSafeRemoteUrl(base) || !isWebDavConfigured()) {
    throw new Error('WebDAV storage is not configured.');
  }
  const target = `${base}/${encodeURIComponent(path.basename(storedName))}`;
  const res = await fetch(target, {
    method: 'GET',
    headers: getWebDavHeaders(),
    signal: AbortSignal.timeout(30000),
  });
  if (!res.ok) throw new Error(`WebDAV fetch failed (HTTP ${res.status}).`);
  return Buffer.from(await res.arrayBuffer());
}

export async function deleteFromWebDav(storedName: string): Promise<void> {
  const base = (process.env.WEBDAV_URL || '').replace(/\/+$/, '');
  if (!isSafeRemoteUrl(base) || !isWebDavConfigured()) return;
  const target = `${base}/${encodeURIComponent(path.basename(storedName))}`;
  await fetch(target, {
    method: 'DELETE',
    headers: getWebDavHeaders(),
    signal: AbortSignal.timeout(15000),
  }).catch(() => undefined);
}
