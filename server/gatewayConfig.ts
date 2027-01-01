import crypto from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';
import type { GatewayConfigPublic } from '../src/types';
import { assertSafeUrl, safeFetch } from './urlSafety';

export const DATA_DIR = path.resolve(process.env.DATA_DIR || './data');
export const GATEWAY_CONFIG_PATH = path.resolve(
  process.env.GATEWAY_CONFIG_PATH || path.join(DATA_DIR, 'gateway_config.json')
);

export const DEFAULT_KEYGATE_URL = 'http://62.171.135.244:7000';

export interface StoredGatewayConfig {
  enabled: boolean;
  baseUrl: string;
  apiKey: string;
  authHeader: string;
  authPrefix: string;
  queryParamKey: string;
  allowPrivateHost: boolean;
  lastTestedAt: string | null;
  lastTestOk: boolean | null;
  lastTestStatus: number | null;
  lastLatencyMs: number | null;
  lastTestError?: string;
}

const DEFAULT_GATEWAY: StoredGatewayConfig = {
  enabled: false,
  baseUrl: process.env.KEYGATE_BASE_URL?.trim() || DEFAULT_KEYGATE_URL,
  apiKey: '',
  authHeader: 'Authorization',
  authPrefix: 'Bearer ',
  queryParamKey: '',
  allowPrivateHost: false,
  lastTestedAt: null,
  lastTestOk: null,
  lastTestStatus: null,
  lastLatencyMs: null,
};

function maskSecret(val: string): string {
  const s = val.trim();
  if (!s) return '(not set)';
  if (s.length <= 8) return `••••${s.slice(-2)}`;
  return `${s.slice(0, 4)}••••${s.slice(-4)}`;
}

function cleanHttpBaseUrl(raw: string): string {
  const t = raw.trim();
  if (!t) return '';
  try {
    const u = new URL(t);
    if (u.protocol !== 'http:' && u.protocol !== 'https:') return '';
    return t.replace(/\/+$/, '');
  } catch {
    return '';
  }
}

function writeAtomic(filePath: string, data: unknown): void {
  fs.mkdirSync(path.dirname(filePath), { recursive: true });
  const tmp = `${filePath}.${crypto.randomBytes(4).toString('hex')}.tmp`;
  fs.writeFileSync(tmp, JSON.stringify(data, null, 2), { encoding: 'utf8', mode: 0o600 });
  fs.renameSync(tmp, filePath);
  try {
    fs.chmodSync(filePath, 0o600);
  } catch {
    // Ignore on restricted filesystems
  }
}

export function loadGatewayConfig(): StoredGatewayConfig {
  try {
    if (!fs.existsSync(GATEWAY_CONFIG_PATH)) {
      return { ...DEFAULT_GATEWAY };
    }
    const raw = JSON.parse(fs.readFileSync(GATEWAY_CONFIG_PATH, 'utf8')) as Partial<StoredGatewayConfig>;
    return {
      enabled: typeof raw.enabled === 'boolean' ? raw.enabled : DEFAULT_GATEWAY.enabled,
      baseUrl:
        typeof raw.baseUrl === 'string' && raw.baseUrl.trim()
          ? cleanHttpBaseUrl(raw.baseUrl) || DEFAULT_GATEWAY.baseUrl
          : DEFAULT_GATEWAY.baseUrl,
      apiKey: typeof raw.apiKey === 'string' ? raw.apiKey.trim() : '',
      authHeader:
        typeof raw.authHeader === 'string' && raw.authHeader.trim()
          ? raw.authHeader.trim().slice(0, 80)
          : 'Authorization',
      authPrefix: typeof raw.authPrefix === 'string' ? raw.authPrefix.slice(0, 32) : 'Bearer ',
      queryParamKey:
        typeof raw.queryParamKey === 'string' ? raw.queryParamKey.trim().slice(0, 64) : '',
      allowPrivateHost:
        typeof raw.allowPrivateHost === 'boolean' ? raw.allowPrivateHost : DEFAULT_GATEWAY.allowPrivateHost,
      lastTestedAt: typeof raw.lastTestedAt === 'string' ? raw.lastTestedAt : null,
      lastTestOk: typeof raw.lastTestOk === 'boolean' ? raw.lastTestOk : null,
      lastTestStatus:
        typeof raw.lastTestStatus === 'number' && Number.isFinite(raw.lastTestStatus)
          ? raw.lastTestStatus
          : null,
      lastLatencyMs:
        typeof raw.lastLatencyMs === 'number' && Number.isFinite(raw.lastLatencyMs)
          ? raw.lastLatencyMs
          : null,
      lastTestError: typeof raw.lastTestError === 'string' ? raw.lastTestError : undefined,
    };
  } catch {
    return { ...DEFAULT_GATEWAY };
  }
}

export function getEffectiveGatewayKey(cfg?: StoredGatewayConfig): string {
  const c = cfg || loadGatewayConfig();
  if (c.apiKey.trim()) return c.apiKey.trim();
  return (process.env.KEYGATE_API_KEY || '').trim();
}

export function getPublicGatewayConfig(): GatewayConfigPublic {
  const cfg = loadGatewayConfig();
  const envKey = (process.env.KEYGATE_API_KEY || '').trim();
  const effectiveKey = cfg.apiKey.trim() || envKey;
  return {
    configPath: GATEWAY_CONFIG_PATH,
    enabled: cfg.enabled,
    baseUrl: cfg.baseUrl,
    hasApiKey: Boolean(effectiveKey),
    maskedKey: effectiveKey ? maskSecret(effectiveKey) : '(not set)',
    authHeader: cfg.authHeader,
    authPrefix: cfg.authPrefix,
    queryParamKey: cfg.queryParamKey,
    allowPrivateHost: cfg.allowPrivateHost,
    envConfigured: Boolean(envKey),
    lastTestedAt: cfg.lastTestedAt,
    lastTestOk: cfg.lastTestOk,
    lastTestStatus: cfg.lastTestStatus,
    lastLatencyMs: cfg.lastLatencyMs,
    lastTestError: cfg.lastTestError,
  };
}

export function revealGatewayApiKey(): string {
  return getEffectiveGatewayKey();
}

export function updateGatewayConfig(patch: {
  enabled?: boolean;
  baseUrl?: string;
  apiKey?: string | null;
  authHeader?: string;
  authPrefix?: string;
  queryParamKey?: string;
  allowPrivateHost?: boolean;
}): GatewayConfigPublic {
  const cur = loadGatewayConfig();
  const next: StoredGatewayConfig = { ...cur };
  if (typeof patch.enabled === 'boolean') next.enabled = patch.enabled;
  if (typeof patch.baseUrl === 'string') {
    const cleaned = cleanHttpBaseUrl(patch.baseUrl);
    if (patch.baseUrl.trim() && !cleaned) {
      throw new Error('Gateway Base URL must start with http:// or https://');
    }
    if (cleaned) next.baseUrl = cleaned;
  }
  if (patch.apiKey === null) {
    next.apiKey = '';
  } else if (typeof patch.apiKey === 'string' && patch.apiKey.trim()) {
    next.apiKey = patch.apiKey.trim().slice(0, 512);
  }
  if (typeof patch.authHeader === 'string' && patch.authHeader.trim()) {
    next.authHeader = patch.authHeader.trim().replace(/[\r\n:]/g, '').slice(0, 80) || 'Authorization';
  }
  if (typeof patch.authPrefix === 'string') {
    next.authPrefix = patch.authPrefix.replace(/[\r\n]/g, '').slice(0, 32);
  }
  if (typeof patch.queryParamKey === 'string') {
    next.queryParamKey = patch.queryParamKey.trim().replace(/[^a-zA-Z0-9_-]/g, '').slice(0, 64);
  }
  if (typeof patch.allowPrivateHost === 'boolean') {
    next.allowPrivateHost = patch.allowPrivateHost;
  }
  writeAtomic(GATEWAY_CONFIG_PATH, next);
  return getPublicGatewayConfig();
}

/**
 * Applies Keygate / custom auth header and optional query param to outbound requests.
 * Never logs or exposes keys.
 */
export function applyAuthCredentials(opts: {
  headers: Record<string, string>;
  url: URL;
  apiKey?: string;
  authHeader?: string;
  useKeygate?: boolean;
  defaultHeaderName?: string;
  defaultHeaderPrefix?: string;
  defaultQueryParam?: string;
}): { effectiveKey: string; allowPrivate: boolean } {
  const gw = loadGatewayConfig();
  const gwKey = getEffectiveGatewayKey(gw);
  const useGw = Boolean(opts.useKeygate || (gw.enabled && !opts.apiKey?.trim()));
  const effectiveKey = (opts.apiKey?.trim() || (useGw ? gwKey : '')).trim();
  const allowPrivate = Boolean(gw.allowPrivateHost && (useGw || opts.useKeygate));

  if (!effectiveKey) {
    return { effectiveKey: '', allowPrivate };
  }

  const customHeader = opts.authHeader?.trim().replace(/[\r\n:]/g, '');
  if (customHeader) {
    const val =
      customHeader.toLowerCase() === 'authorization' && !/^bearer\s+/i.test(effectiveKey)
        ? `Bearer ${effectiveKey}`
        : effectiveKey;
    opts.headers[customHeader] = val;
    return { effectiveKey, allowPrivate };
  }

  if (opts.useKeygate || (gw.enabled && !opts.apiKey?.trim())) {
    const hName = gw.authHeader || 'Authorization';
    const prefix = gw.authPrefix ?? 'Bearer ';
    const headerValue =
      prefix && !effectiveKey.toLowerCase().startsWith(prefix.trim().toLowerCase() + ' ')
        ? `${prefix}${effectiveKey}`
        : effectiveKey;
    opts.headers[hName] = headerValue;
    if (gw.queryParamKey) {
      opts.url.searchParams.set(gw.queryParamKey, effectiveKey);
    }
    return { effectiveKey, allowPrivate };
  }

  if (opts.defaultHeaderName) {
    const prefix = opts.defaultHeaderPrefix ?? '';
    opts.headers[opts.defaultHeaderName] = `${prefix}${effectiveKey}`;
  } else if (opts.defaultQueryParam) {
    opts.url.searchParams.set(opts.defaultQueryParam, effectiveKey);
  }

  return { effectiveKey, allowPrivate };
}

export async function testGatewayConnection(testPath = ''): Promise<{
  ok: boolean;
  status: number | null;
  latencyMs: number;
  url: string;
  error?: string;
  config: GatewayConfigPublic;
}> {
  const cfg = loadGatewayConfig();
  const cleanPath = testPath.trim() ? `/${testPath.trim().replace(/^\/+/, '')}` : '';
  const targetUrl = `${cfg.baseUrl.replace(/\/+$/, '')}${cleanPath}`;
  const start = Date.now();
  try {
    await assertSafeUrl(targetUrl, { allowPrivate: cfg.allowPrivateHost });
    const parsed = new URL(targetUrl);
    const headers: Record<string, string> = { Accept: 'application/json, text/plain, */*' };
    const gwKey = getEffectiveGatewayKey(cfg);
    if (gwKey) {
      const prefix = cfg.authPrefix ?? 'Bearer ';
      headers[cfg.authHeader || 'Authorization'] =
        prefix && !gwKey.toLowerCase().startsWith(prefix.trim().toLowerCase() + ' ')
          ? `${prefix}${gwKey}`
          : gwKey;
      if (cfg.queryParamKey) parsed.searchParams.set(cfg.queryParamKey, gwKey);
    }
    const { response } = await safeFetch(
      parsed.toString(),
      { method: 'GET', headers },
      { allowPrivate: cfg.allowPrivateHost, timeoutMs: 10_000 }
    );
    const latencyMs = Date.now() - start;
    // Any HTTP response below 500 proves the gateway is reachable (many gateways return 401/404 on `/`)
    const ok = response.status < 500;
    cfg.lastTestedAt = new Date().toISOString();
    cfg.lastTestOk = ok;
    cfg.lastTestStatus = response.status;
    cfg.lastLatencyMs = latencyMs;
    cfg.lastTestError = ok ? undefined : `HTTP ${response.status} ${response.statusText}`;
    writeAtomic(GATEWAY_CONFIG_PATH, cfg);
    return {
      ok,
      status: response.status,
      latencyMs,
      url: targetUrl,
      error: cfg.lastTestError,
      config: getPublicGatewayConfig(),
    };
  } catch (err) {
    const latencyMs = Date.now() - start;
    const msg = err instanceof Error ? err.message : 'Unable to reach gateway.';
    cfg.lastTestedAt = new Date().toISOString();
    cfg.lastTestOk = false;
    cfg.lastTestStatus = null;
    cfg.lastLatencyMs = latencyMs;
    cfg.lastTestError = msg.slice(0, 200);
    writeAtomic(GATEWAY_CONFIG_PATH, cfg);
    return {
      ok: false,
      status: null,
      latencyMs,
      url: targetUrl,
      error: msg,
      config: getPublicGatewayConfig(),
    };
  }
}
