import crypto from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';
import type {
  AircraftTrackResponse,
  AircraftTrackWaypoint,
  HistoricalAircraftLeg,
  LiveAircraft,
  OpenSkyAuthMode,
  OpenSkyConfigPublic,
  OpenSkyLiveResponse,
  OpenSkyRegionId,
} from '../src/types';
import { applyAuthCredentials, loadGatewayConfig } from './gatewayConfig';
import { readResponseTextCapped, safeFetch } from './urlSafety';

export const DATA_DIR = path.resolve(process.env.DATA_DIR || './data');
export const OPENSKY_CONFIG_PATH = path.resolve(
  process.env.OPENSKY_CONFIG_PATH || path.join(DATA_DIR, 'opensky_config.json')
);

export const DEFAULT_OPENSKY_BASE_URL = 'https://opensky-network.org/api';
export const DEFAULT_OPENSKY_TOKEN_URL =
  'https://auth.opensky-network.org/auth/realms/opensky-network/protocol/openid-connect/token';
export const DEFAULT_ADSB_FALLBACK_URL = 'https://api.adsb.lol/v2';

export interface StoredOpenSkyConfig {
  enabled: boolean;
  baseUrl: string;
  tokenUrl: string;
  fallbackBaseUrl: string;
  useFallback: boolean;
  authMode: OpenSkyAuthMode;
  username: string;
  password: string;
  clientId: string;
  clientSecret: string;
  useKeygate: boolean;
  authHeader: string;
  pollIntervalSec: number;
  maxAircraft: number;
  lastTestedAt: string | null;
  lastOpenSkyOk: boolean | null;
  lastOpenSkyStatus: number | null;
  lastOpenSkyError?: string;
  lastFallbackOk: boolean | null;
  lastFallbackStatus: number | null;
  lastLatencyMs: number | null;
}

const DEFAULT_CONFIG: StoredOpenSkyConfig = {
  enabled: true,
  baseUrl: process.env.OPENSKY_BASE_URL?.trim() || DEFAULT_OPENSKY_BASE_URL,
  tokenUrl: process.env.OPENSKY_TOKEN_URL?.trim() || DEFAULT_OPENSKY_TOKEN_URL,
  fallbackBaseUrl: process.env.ADSB_FALLBACK_URL?.trim() || DEFAULT_ADSB_FALLBACK_URL,
  useFallback: true,
  authMode: 'anonymous',
  username: '',
  password: '',
  clientId: '',
  clientSecret: '',
  useKeygate: false,
  authHeader: '',
  pollIntervalSec: 15,
  maxAircraft: 350,
  lastTestedAt: null,
  lastOpenSkyOk: null,
  lastOpenSkyStatus: null,
  lastFallbackOk: null,
  lastFallbackStatus: null,
  lastLatencyMs: null,
};

export interface RegionBounds {
  id: OpenSkyRegionId;
  label: string;
  lamin: number;
  lomin: number;
  lamax: number;
  lomax: number;
  adsbCenters: Array<{ lat: number; lon: number; distNm: number }>;
}

export const OPENSKY_REGIONS: Record<OpenSkyRegionId, RegionBounds> = {
  global: {
    id: 'global',
    label: 'Global Hubs',
    lamin: -60,
    lomin: -180,
    lamax: 75,
    lomax: 180,
    adsbCenters: [
      { lat: 33.94, lon: -118.41, distNm: 220 }, // LAX / SoCal
      { lat: 40.64, lon: -73.78, distNm: 220 }, // JFK / US East
      { lat: 41.97, lon: -87.91, distNm: 220 }, // ORD / Midwest
      { lat: 51.47, lon: -0.45, distNm: 220 }, // LHR / UK-EU
      { lat: 50.03, lon: 8.57, distNm: 220 }, // FRA / Central EU
      { lat: 25.25, lon: 55.37, distNm: 220 }, // DXB / Gulf
      { lat: 35.55, lon: 139.78, distNm: 220 }, // HND / Japan
      { lat: -33.94, lon: 151.18, distNm: 220 }, // SYD / Australia
    ],
  },
  north_america: {
    id: 'north_america',
    label: 'North America',
    lamin: 24,
    lomin: -128,
    lamax: 52,
    lomax: -65,
    adsbCenters: [
      { lat: 33.94, lon: -118.41, distNm: 250 },
      { lat: 39.86, lon: -104.67, distNm: 250 },
      { lat: 41.97, lon: -87.91, distNm: 250 },
      { lat: 32.9, lon: -97.04, distNm: 250 },
      { lat: 40.64, lon: -73.78, distNm: 250 },
    ],
  },
  europe: {
    id: 'europe',
    label: 'Europe',
    lamin: 36,
    lomin: -11,
    lamax: 62,
    lomax: 28,
    adsbCenters: [
      { lat: 51.47, lon: -0.45, distNm: 250 },
      { lat: 48.86, lon: 2.35, distNm: 250 },
      { lat: 50.03, lon: 8.57, distNm: 250 },
      { lat: 46.24, lon: 6.11, distNm: 220 },
    ],
  },
  socal: {
    id: 'socal',
    label: 'SoCal / LAX-SAN',
    lamin: 31.8,
    lomin: -121.2,
    lamax: 35.4,
    lomax: -115.4,
    adsbCenters: [{ lat: 33.5, lon: -118.1, distNm: 180 }],
  },
  northeast: {
    id: 'northeast',
    label: 'US East / JFK-DC',
    lamin: 38.2,
    lomin: -78.2,
    lamax: 42.8,
    lomax: -70.5,
    adsbCenters: [{ lat: 40.5, lon: -74.2, distNm: 210 }],
  },
  pnw: {
    id: 'pnw',
    label: 'PNW / Walla Walla',
    lamin: 44.0,
    lomin: -125.0,
    lamax: 49.0,
    lomax: -115.5,
    adsbCenters: [{ lat: 46.1, lon: -118.3, distNm: 220 }],
  },
  pacific: {
    id: 'pacific',
    label: 'East Asia / Japan',
    lamin: 28,
    lomin: 124,
    lamax: 44,
    lomax: 146,
    adsbCenters: [
      { lat: 35.55, lon: 139.78, distNm: 250 },
      { lat: 34.43, lon: 135.24, distNm: 220 },
    ],
  },
};

function maskSecret(val: string): string {
  const s = val.trim();
  if (!s) return '(not set)';
  if (s.length <= 6) return `••••${s.slice(-2)}`;
  return `${s.slice(0, 3)}••••${s.slice(-3)}`;
}

function cleanHttpUrl(raw: string): string {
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
    // ignore on restricted filesystems
  }
}

export function loadOpenSkyConfig(): StoredOpenSkyConfig {
  try {
    if (!fs.existsSync(OPENSKY_CONFIG_PATH)) {
      return { ...DEFAULT_CONFIG };
    }
    const raw = JSON.parse(fs.readFileSync(OPENSKY_CONFIG_PATH, 'utf8')) as Partial<StoredOpenSkyConfig>;
    const authMode: OpenSkyAuthMode =
      raw.authMode === 'basic' || raw.authMode === 'oauth2' || raw.authMode === 'anonymous'
        ? raw.authMode
        : 'anonymous';
    return {
      enabled: typeof raw.enabled === 'boolean' ? raw.enabled : DEFAULT_CONFIG.enabled,
      baseUrl: cleanHttpUrl(raw.baseUrl || '') || DEFAULT_CONFIG.baseUrl,
      tokenUrl: cleanHttpUrl(raw.tokenUrl || '') || DEFAULT_CONFIG.tokenUrl,
      fallbackBaseUrl: cleanHttpUrl(raw.fallbackBaseUrl || '') || DEFAULT_CONFIG.fallbackBaseUrl,
      useFallback: typeof raw.useFallback === 'boolean' ? raw.useFallback : DEFAULT_CONFIG.useFallback,
      authMode,
      username: typeof raw.username === 'string' ? raw.username.trim() : '',
      password: typeof raw.password === 'string' ? raw.password : '',
      clientId: typeof raw.clientId === 'string' ? raw.clientId.trim() : '',
      clientSecret: typeof raw.clientSecret === 'string' ? raw.clientSecret : '',
      useKeygate: Boolean(raw.useKeygate),
      authHeader: typeof raw.authHeader === 'string' ? raw.authHeader.trim().slice(0, 80) : '',
      pollIntervalSec: Math.max(10, Math.min(120, Math.round(Number(raw.pollIntervalSec) || 15))),
      maxAircraft: Math.max(25, Math.min(800, Math.round(Number(raw.maxAircraft) || 350))),
      lastTestedAt: typeof raw.lastTestedAt === 'string' ? raw.lastTestedAt : null,
      lastOpenSkyOk: typeof raw.lastOpenSkyOk === 'boolean' ? raw.lastOpenSkyOk : null,
      lastOpenSkyStatus:
        typeof raw.lastOpenSkyStatus === 'number' && Number.isFinite(raw.lastOpenSkyStatus)
          ? raw.lastOpenSkyStatus
          : null,
      lastOpenSkyError: typeof raw.lastOpenSkyError === 'string' ? raw.lastOpenSkyError : undefined,
      lastFallbackOk: typeof raw.lastFallbackOk === 'boolean' ? raw.lastFallbackOk : null,
      lastFallbackStatus:
        typeof raw.lastFallbackStatus === 'number' && Number.isFinite(raw.lastFallbackStatus)
          ? raw.lastFallbackStatus
          : null,
      lastLatencyMs:
        typeof raw.lastLatencyMs === 'number' && Number.isFinite(raw.lastLatencyMs)
          ? raw.lastLatencyMs
          : null,
    };
  } catch {
    return { ...DEFAULT_CONFIG };
  }
}

function getEffectiveAuth(cfg: StoredOpenSkyConfig): {
  mode: OpenSkyAuthMode;
  username: string;
  password: string;
  clientId: string;
  clientSecret: string;
  envConfigured: boolean;
} {
  const envUser = (process.env.OPENSKY_USER || '').trim();
  const envPass = process.env.OPENSKY_PASS || '';
  const envCid = (process.env.OPENSKY_CLIENT_ID || '').trim();
  const envCsec = process.env.OPENSKY_CLIENT_SECRET || '';
  const envConfigured = Boolean((envUser && envPass) || (envCid && envCsec));

  const username = cfg.username || envUser;
  const password = cfg.password || envPass;
  const clientId = cfg.clientId || envCid;
  const clientSecret = cfg.clientSecret || envCsec;

  let mode: OpenSkyAuthMode = cfg.authMode;
  if (mode === 'anonymous') {
    if (envCid && envCsec) mode = 'oauth2';
    else if (envUser && envPass) mode = 'basic';
  }
  return { mode, username, password, clientId, clientSecret, envConfigured };
}

export function getPublicOpenSkyConfig(): OpenSkyConfigPublic {
  const cfg = loadOpenSkyConfig();
  const eff = getEffectiveAuth(cfg);
  return {
    configPath: OPENSKY_CONFIG_PATH,
    enabled: cfg.enabled,
    baseUrl: cfg.baseUrl,
    defaultBaseUrl: DEFAULT_OPENSKY_BASE_URL,
    tokenUrl: cfg.tokenUrl,
    defaultTokenUrl: DEFAULT_OPENSKY_TOKEN_URL,
    fallbackBaseUrl: cfg.fallbackBaseUrl,
    defaultFallbackBaseUrl: DEFAULT_ADSB_FALLBACK_URL,
    useFallback: cfg.useFallback,
    authMode: cfg.authMode,
    username: cfg.username,
    hasPassword: Boolean(eff.password),
    maskedPassword: eff.password ? maskSecret(eff.password) : '(not set)',
    clientId: cfg.clientId,
    hasClientSecret: Boolean(eff.clientSecret),
    maskedClientSecret: eff.clientSecret ? maskSecret(eff.clientSecret) : '(not set)',
    useKeygate: cfg.useKeygate,
    authHeader: cfg.authHeader,
    pollIntervalSec: cfg.pollIntervalSec,
    maxAircraft: cfg.maxAircraft,
    envConfigured: eff.envConfigured,
    effectiveAuthMode: eff.mode,
    lastTestedAt: cfg.lastTestedAt,
    lastOpenSkyOk: cfg.lastOpenSkyOk,
    lastOpenSkyStatus: cfg.lastOpenSkyStatus,
    lastOpenSkyError: cfg.lastOpenSkyError,
    lastFallbackOk: cfg.lastFallbackOk,
    lastFallbackStatus: cfg.lastFallbackStatus,
    lastLatencyMs: cfg.lastLatencyMs,
  };
}

export function updateOpenSkyConfig(patch: Partial<{
  enabled: boolean;
  baseUrl: string;
  tokenUrl: string;
  fallbackBaseUrl: string;
  useFallback: boolean;
  authMode: OpenSkyAuthMode;
  username: string;
  password: string | null;
  clientId: string;
  clientSecret: string | null;
  useKeygate: boolean;
  authHeader: string;
  pollIntervalSec: number;
  maxAircraft: number;
}>): OpenSkyConfigPublic {
  const cur = loadOpenSkyConfig();
  const next: StoredOpenSkyConfig = { ...cur };

  if (typeof patch.enabled === 'boolean') next.enabled = patch.enabled;
  if (typeof patch.useFallback === 'boolean') next.useFallback = patch.useFallback;
  if (typeof patch.useKeygate === 'boolean') next.useKeygate = patch.useKeygate;

  if (typeof patch.baseUrl === 'string') {
    const cleaned = cleanHttpUrl(patch.baseUrl);
    if (patch.baseUrl.trim() && !cleaned) {
      throw new Error('OpenSky Base URL must be a valid http:// or https:// URL.');
    }
    next.baseUrl = cleaned || DEFAULT_OPENSKY_BASE_URL;
  }
  if (typeof patch.tokenUrl === 'string') {
    const cleaned = cleanHttpUrl(patch.tokenUrl);
    if (patch.tokenUrl.trim() && !cleaned) {
      throw new Error('OAuth2 Token URL must be a valid http:// or https:// URL.');
    }
    next.tokenUrl = cleaned || DEFAULT_OPENSKY_TOKEN_URL;
  }
  if (typeof patch.fallbackBaseUrl === 'string') {
    const cleaned = cleanHttpUrl(patch.fallbackBaseUrl);
    if (patch.fallbackBaseUrl.trim() && !cleaned) {
      throw new Error('Fallback ADS-B URL must be a valid http:// or https:// URL.');
    }
    next.fallbackBaseUrl = cleaned || DEFAULT_ADSB_FALLBACK_URL;
  }
  if (patch.authMode === 'anonymous' || patch.authMode === 'basic' || patch.authMode === 'oauth2') {
    next.authMode = patch.authMode;
  }
  if (typeof patch.username === 'string') next.username = patch.username.trim().slice(0, 128);
  if (patch.password === null) next.password = '';
  else if (typeof patch.password === 'string' && patch.password.trim()) {
    next.password = patch.password.trim().slice(0, 256);
  }
  if (typeof patch.clientId === 'string') next.clientId = patch.clientId.trim().slice(0, 128);
  if (patch.clientSecret === null) next.clientSecret = '';
  else if (typeof patch.clientSecret === 'string' && patch.clientSecret.trim()) {
    next.clientSecret = patch.clientSecret.trim().slice(0, 512);
  }
  if (typeof patch.authHeader === 'string') {
    next.authHeader = patch.authHeader.trim().replace(/[\r\n:]/g, '').slice(0, 80);
  }
  if (patch.pollIntervalSec !== undefined) {
    next.pollIntervalSec = Math.max(10, Math.min(120, Math.round(Number(patch.pollIntervalSec) || 15)));
  }
  if (patch.maxAircraft !== undefined) {
    next.maxAircraft = Math.max(25, Math.min(800, Math.round(Number(patch.maxAircraft) || 350)));
  }

  // Clear cached OAuth2 token when creds change
  if (patch.clientId !== undefined || patch.clientSecret !== undefined || patch.tokenUrl !== undefined) {
    oauthTokenCache = null;
  }

  writeAtomic(OPENSKY_CONFIG_PATH, next);
  return getPublicOpenSkyConfig();
}

// ============================================================
// CACHES
// ============================================================
let oauthTokenCache: { token: string; expiresAt: number } | null = null;
const liveCache = new Map<string, { expiresAt: number; payload: OpenSkyLiveResponse }>();
const trackCache = new Map<string, { expiresAt: number; payload: AircraftTrackResponse }>();

async function getOAuth2Token(cfg: StoredOpenSkyConfig): Promise<string> {
  const eff = getEffectiveAuth(cfg);
  if (!eff.clientId || !eff.clientSecret) return '';
  if (oauthTokenCache && oauthTokenCache.expiresAt > Date.now() + 20_000) {
    return oauthTokenCache.token;
  }
  const gw = loadGatewayConfig();
  const body = new URLSearchParams({
    grant_type: 'client_credentials',
    client_id: eff.clientId,
    client_secret: eff.clientSecret,
  });
  const { response } = await safeFetch(
    cfg.tokenUrl,
    {
      method: 'POST',
      headers: {
        'Content-Type': 'application/x-www-form-urlencoded',
        'User-Agent': 'WallaWalla-Aviation3D/1.0',
      },
      body: body.toString(),
    },
    { timeoutMs: 8_000, allowPrivate: Boolean(cfg.useKeygate && gw.allowPrivateHost) }
  );
  if (!response.ok) {
    throw new Error(`OpenSky OAuth2 HTTP ${response.status}`);
  }
  const raw = await readResponseTextCapped(response, 64 * 1024);
  const parsed = JSON.parse(raw) as { access_token?: string; expires_in?: number };
  if (!parsed.access_token) throw new Error('OpenSky OAuth2 response missing access_token.');
  const ttlSec = Math.max(60, Number(parsed.expires_in) || 1800);
  oauthTokenCache = {
    token: parsed.access_token,
    expiresAt: Date.now() + ttlSec * 1000,
  };
  return parsed.access_token;
}

async function buildOpenSkyHeaders(
  cfg: StoredOpenSkyConfig,
  url: URL
): Promise<{ headers: Record<string, string>; allowPrivate: boolean; authUsed: string }> {
  const headers: Record<string, string> = {
    Accept: 'application/json',
    'User-Agent': 'WallaWalla-Aviation3D/1.0',
  };
  const gw = loadGatewayConfig();
  if (cfg.useKeygate || cfg.authHeader) {
    const authRes = applyAuthCredentials({
      headers,
      url,
      authHeader: cfg.authHeader || undefined,
      useKeygate: cfg.useKeygate,
    });
    return {
      headers,
      allowPrivate: authRes.allowPrivate || Boolean(cfg.useKeygate && gw.allowPrivateHost),
      authUsed: cfg.useKeygate ? 'keygate' : 'custom_header',
    };
  }
  const eff = getEffectiveAuth(cfg);
  if (eff.mode === 'oauth2' && eff.clientId && eff.clientSecret) {
    const token = await getOAuth2Token(cfg);
    headers.Authorization = `Bearer ${token}`;
    return { headers, allowPrivate: false, authUsed: 'oauth2' };
  }
  if (eff.mode === 'basic' && eff.username && eff.password) {
    const encoded = Buffer.from(`${eff.username}:${eff.password}`, 'utf8').toString('base64');
    headers.Authorization = `Basic ${encoded}`;
    return { headers, allowPrivate: false, authUsed: 'basic' };
  }
  return { headers, allowPrivate: false, authUsed: 'anonymous' };
}

function clampCoord(val: number, min: number, max: number, fallback: number): number {
  return Number.isFinite(val) ? Math.max(min, Math.min(max, val)) : fallback;
}

function normalizeOpenSkyStates(rawStates: unknown[], maxCount: number): LiveAircraft[] {
  const out: LiveAircraft[] = [];
  for (const row of rawStates) {
    if (!Array.isArray(row)) continue;
    const lon = typeof row[5] === 'number' ? row[5] : NaN;
    const lat = typeof row[6] === 'number' ? row[6] : NaN;
    if (!Number.isFinite(lat) || !Number.isFinite(lon)) continue;
    const hex = String(row[0] ?? '').trim().toLowerCase();
    if (!hex) continue;
    const callsign = String(row[1] ?? '').trim().toUpperCase() || hex.toUpperCase();
    const baroM = typeof row[7] === 'number' ? row[7] : null;
    const geoM = typeof row[13] === 'number' ? row[13] : null;
    const altM = geoM ?? baroM;
    const altFt = altM !== null && Number.isFinite(altM) ? Math.round(altM * 3.28084) : null;
    const velMs = typeof row[9] === 'number' ? row[9] : null;
    const speedKts = velMs !== null && Number.isFinite(velMs) ? Math.round(velMs * 1.94384) : 0;
    const heading = typeof row[10] === 'number' && Number.isFinite(row[10]) ? Math.round(row[10]) : 0;
    const vertMs = typeof row[11] === 'number' && Number.isFinite(row[11]) ? Math.round(row[11] * 196.85) : null;

    out.push({
      hex,
      callsign,
      originCountry: String(row[2] ?? '').trim() || undefined,
      lat,
      lon,
      altFt,
      onGround: Boolean(row[8]),
      speedKts,
      heading,
      verticalRateFpm: vertMs,
      squawk: typeof row[14] === 'string' && row[14].trim() ? row[14].trim() : undefined,
      lastContact: typeof row[4] === 'number' ? row[4] : Math.floor(Date.now() / 1000),
      source: 'opensky',
    });
  }

  // Prefer airborne, higher-altitude traffic first so global map reads cleanly
  out.sort((a, b) => {
    if (a.onGround !== b.onGround) return a.onGround ? 1 : -1;
    return (b.altFt ?? 0) - (a.altFt ?? 0);
  });
  return out.slice(0, maxCount);
}

async function fetchOpenSkyLive(
  cfg: StoredOpenSkyConfig,
  bounds: { lamin: number; lomin: number; lamax: number; lomax: number }
): Promise<{ time: number; aircraft: LiveAircraft[]; totalSeen: number; authUsed: string }> {
  const url = new URL(`${cfg.baseUrl.replace(/\/+$/, '')}/states/all`);
  url.searchParams.set('lamin', bounds.lamin.toFixed(3));
  url.searchParams.set('lomin', bounds.lomin.toFixed(3));
  url.searchParams.set('lamax', bounds.lamax.toFixed(3));
  url.searchParams.set('lomax', bounds.lomax.toFixed(3));

  const { headers, allowPrivate, authUsed } = await buildOpenSkyHeaders(cfg, url);
  const { response } = await safeFetch(
    url.toString(),
    { method: 'GET', headers },
    { timeoutMs: 6_500, allowPrivate }
  );
  if (!response.ok) {
    throw new Error(`OpenSky HTTP ${response.status} ${response.statusText}`.trim());
  }
  const text = await readResponseTextCapped(response, 8 * 1024 * 1024);
  const data = JSON.parse(text) as { time?: number; states?: unknown[] | null };
  const rawStates = Array.isArray(data.states) ? data.states : [];
  const aircraft = normalizeOpenSkyStates(rawStates, cfg.maxAircraft);
  return {
    time: typeof data.time === 'number' ? data.time : Math.floor(Date.now() / 1000),
    aircraft,
    totalSeen: rawStates.length,
    authUsed,
  };
}

interface AdsbLolPlane {
  hex?: string;
  flight?: string;
  r?: string;
  t?: string;
  alt_baro?: number | string;
  alt_geom?: number;
  gs?: number;
  track?: number;
  baro_rate?: number;
  geom_rate?: number;
  squawk?: string;
  lat?: number;
  lon?: number;
  seen_pos?: number;
  seen?: number;
  category?: string;
  emergency?: string;
}

async function fetchAdsbLolCenter(
  baseUrl: string,
  lat: number,
  lon: number,
  distNm: number
): Promise<AdsbLolPlane[]> {
  const cleanBase = baseUrl.replace(/\/+$/, '');
  const clampedDist = Math.max(10, Math.min(250, Math.round(distNm)));
  const url = `${cleanBase}/lat/${lat.toFixed(2)}/lon/${lon.toFixed(2)}/dist/${clampedDist}`;
  const { response } = await safeFetch(
    url,
    {
      method: 'GET',
      headers: {
        Accept: 'application/json',
        'User-Agent': 'WallaWalla-Aviation3D/1.0',
      },
    },
    { timeoutMs: 6_500 }
  );
  if (!response.ok) {
    throw new Error(`adsb.lol HTTP ${response.status}`);
  }
  const text = await readResponseTextCapped(response, 5 * 1024 * 1024);
  const parsed = JSON.parse(text) as { ac?: AdsbLolPlane[] };
  return Array.isArray(parsed.ac) ? parsed.ac : [];
}

async function fetchAdsbLolLive(
  cfg: StoredOpenSkyConfig,
  centers: Array<{ lat: number; lon: number; distNm: number }>,
  bounds?: { lamin: number; lomin: number; lamax: number; lomax: number }
): Promise<{ time: number; aircraft: LiveAircraft[]; totalSeen: number }> {
  const results = await Promise.allSettled(
    centers.map((c) => fetchAdsbLolCenter(cfg.fallbackBaseUrl, c.lat, c.lon, c.distNm))
  );

  const byHex = new Map<string, LiveAircraft>();
  const nowUnix = Math.floor(Date.now() / 1000);
  let fulfilledCount = 0;

  for (const res of results) {
    if (res.status !== 'fulfilled') continue;
    fulfilledCount++;
    for (const p of res.value) {
      if (typeof p.lat !== 'number' || typeof p.lon !== 'number') continue;
      if (
        bounds &&
        (p.lat < bounds.lamin || p.lat > bounds.lamax || p.lon < bounds.lomin || p.lon > bounds.lomax)
      ) {
        continue;
      }
      const hex = String(p.hex ?? '').trim().toLowerCase();
      if (!hex || byHex.has(hex)) continue;

      const onGround = p.alt_baro === 'ground';
      const altBaro = typeof p.alt_baro === 'number' && Number.isFinite(p.alt_baro) ? Math.round(p.alt_baro) : null;
      const altGeom = typeof p.alt_geom === 'number' && Number.isFinite(p.alt_geom) ? Math.round(p.alt_geom) : null;
      const altFt = onGround ? 0 : altBaro ?? altGeom;
      const seenSec = typeof p.seen_pos === 'number' ? p.seen_pos : typeof p.seen === 'number' ? p.seen : 0;

      byHex.set(hex, {
        hex,
        callsign: String(p.flight ?? '').trim().toUpperCase() || hex.toUpperCase(),
        registration: p.r ? String(p.r).trim().toUpperCase() : undefined,
        aircraftType: p.t ? String(p.t).trim().toUpperCase() : undefined,
        lat: p.lat,
        lon: p.lon,
        altFt,
        onGround,
        speedKts: typeof p.gs === 'number' && Number.isFinite(p.gs) ? Math.round(p.gs) : 0,
        heading: typeof p.track === 'number' && Number.isFinite(p.track) ? Math.round(p.track) : 0,
        verticalRateFpm:
          typeof p.baro_rate === 'number'
            ? Math.round(p.baro_rate)
            : typeof p.geom_rate === 'number'
            ? Math.round(p.geom_rate)
            : null,
        squawk: p.squawk ? String(p.squawk).trim() : undefined,
        category: p.category ? String(p.category).trim() : undefined,
        emergency: p.emergency && p.emergency !== 'none' ? String(p.emergency).trim() : undefined,
        lastContact: Math.max(0, Math.round(nowUnix - seenSec)),
        source: 'adsb_lol',
      });
    }
  }

  if (fulfilledCount === 0) {
    throw new Error('adsb.lol fallback returned no reachable responses.');
  }

  const all = Array.from(byHex.values());
  const totalSeen = all.length;

  // For global multi-hub mode, balance selection across hubs & prioritize airborne jets
  all.sort((a, b) => {
    if (a.onGround !== b.onGround) return a.onGround ? 1 : -1;
    const scoreA = (a.altFt ?? 0) + (a.speedKts ?? 0) * 15;
    const scoreB = (b.altFt ?? 0) + (b.speedKts ?? 0) * 15;
    return scoreB - scoreA;
  });

  return {
    time: nowUnix,
    aircraft: all.slice(0, cfg.maxAircraft),
    totalSeen,
  };
}

export async function getLiveFlights(params: {
  region?: string;
  lamin?: number;
  lomin?: number;
  lamax?: number;
  lomax?: number;
  source?: 'auto' | 'opensky' | 'adsb_lol';
  force?: boolean;
}): Promise<OpenSkyLiveResponse> {
  const cfg = loadOpenSkyConfig();
  const regionKey: OpenSkyRegionId =
    params.region && params.region in OPENSKY_REGIONS
      ? (params.region as OpenSkyRegionId)
      : 'global';
  const regionDef = OPENSKY_REGIONS[regionKey];

  const hasCustomBounds =
    Number.isFinite(params.lamin) &&
    Number.isFinite(params.lomin) &&
    Number.isFinite(params.lamax) &&
    Number.isFinite(params.lomax);

  const bounds = hasCustomBounds
    ? {
        lamin: clampCoord(params.lamin!, -85, 85, regionDef.lamin),
        lomin: clampCoord(params.lomin!, -180, 180, regionDef.lomin),
        lamax: clampCoord(params.lamax!, -85, 85, regionDef.lamax),
        lomax: clampCoord(params.lomax!, -180, 180, regionDef.lomax),
      }
    : {
        lamin: regionDef.lamin,
        lomin: regionDef.lomin,
        lamax: regionDef.lamax,
        lomax: regionDef.lomax,
      };

  const preferredSource = params.source || 'auto';
  const cacheKey = `${preferredSource}:${regionKey}:${bounds.lamin.toFixed(1)},${bounds.lomin.toFixed(1)},${bounds.lamax.toFixed(1)},${bounds.lomax.toFixed(1)}`;

  if (!params.force) {
    const hit = liveCache.get(cacheKey);
    if (hit && hit.expiresAt > Date.now()) {
      return { ...hit.payload, cached: true };
    }
  }

  let openSkyError: string | undefined;

  if (preferredSource !== 'adsb_lol' && cfg.enabled) {
    try {
      const os = await fetchOpenSkyLive(cfg, bounds);
      const payload: OpenSkyLiveResponse = {
        time: os.time,
        count: os.aircraft.length,
        totalSeen: os.totalSeen,
        source: 'opensky',
        fallbackUsed: false,
        region: regionKey,
        cached: false,
        pollIntervalSec: cfg.pollIntervalSec,
        aircraft: os.aircraft,
      };
      liveCache.set(cacheKey, { expiresAt: Date.now() + 9_500, payload });
      return payload;
    } catch (err) {
      openSkyError = err instanceof Error ? err.message : 'OpenSky request failed';
      if (preferredSource === 'opensky' || !cfg.useFallback) {
        throw new Error(openSkyError);
      }
    }
  }

  const centers = hasCustomBounds
    ? [
        {
          lat: (bounds.lamin + bounds.lamax) / 2,
          lon: (bounds.lomin + bounds.lomax) / 2,
          distNm: 220,
        },
      ]
    : regionDef.adsbCenters;

  const fb = await fetchAdsbLolLive(cfg, centers, hasCustomBounds ? bounds : undefined);
  const payload: OpenSkyLiveResponse = {
    time: fb.time,
    count: fb.aircraft.length,
    totalSeen: fb.totalSeen,
    source: 'adsb_lol',
    fallbackUsed: preferredSource !== 'adsb_lol',
    fallbackReason: openSkyError
      ? `OpenSky unreachable from this host (${openSkyError}) — serving live ADS-B data from adsb.lol.`
      : undefined,
    region: regionKey,
    cached: false,
    pollIntervalSec: cfg.pollIntervalSec,
    aircraft: fb.aircraft,
  };
  liveCache.set(cacheKey, { expiresAt: Date.now() + 9_500, payload });
  return payload;
}

export async function getOpenSkyAircraftFlights(params: {
  icao24: string;
  begin?: number;
  end?: number;
  hours?: number;
}): Promise<{
  icao24: string;
  begin: number;
  end: number;
  count: number;
  flights: HistoricalAircraftLeg[];
}> {
  const hex = params.icao24.trim().toLowerCase();
  if (!/^[0-9a-f]{4,8}$/.test(hex)) {
    throw new Error('Provide a valid ICAO 24-bit hex address (e.g. a09fc4 or 39d2a8).');
  }
  const nowUnix = Math.floor(Date.now() / 1000);
  const hours = Math.max(1, Math.min(24 * 30, Math.round(Number(params.hours) || 48)));
  const end = Number.isFinite(params.end) ? Math.floor(params.end!) : nowUnix;
  const begin = Number.isFinite(params.begin) ? Math.floor(params.begin!) : end - hours * 3600;

  const cfg = loadOpenSkyConfig();
  const url = new URL(`${cfg.baseUrl.replace(/\/+$/, '')}/flights/aircraft`);
  url.searchParams.set('icao24', hex);
  url.searchParams.set('begin', String(begin));
  url.searchParams.set('end', String(end));

  const { headers, allowPrivate } = await buildOpenSkyHeaders(cfg, url);
  const { response } = await safeFetch(
    url.toString(),
    { method: 'GET', headers },
    { timeoutMs: 8_000, allowPrivate }
  );
  if (response.status === 401 || response.status === 403) {
    throw new Error(
      `OpenSky returned HTTP ${response.status}. Historical flight logs require an authenticated OpenSky account (or Keygate route) configured in Settings → Aviation / OpenSky.`
    );
  }
  if (response.status === 404) {
    return { icao24: hex, begin, end, count: 0, flights: [] };
  }
  if (!response.ok) {
    throw new Error(`OpenSky historical flights HTTP ${response.status}.`);
  }

  const text = await readResponseTextCapped(response, 4 * 1024 * 1024);
  const rows = JSON.parse(text) as Array<Record<string, unknown>>;
  const flights: HistoricalAircraftLeg[] = (Array.isArray(rows) ? rows : []).map((r) => ({
    icao24: String(r.icao24 ?? hex).toLowerCase(),
    callsign: String(r.callsign ?? '').trim().toUpperCase() || hex.toUpperCase(),
    firstSeen: Number(r.firstSeen) || 0,
    lastSeen: Number(r.lastSeen) || 0,
    estDepartureAirport: r.estDepartureAirport ? String(r.estDepartureAirport).trim().toUpperCase() : null,
    estArrivalAirport: r.estArrivalAirport ? String(r.estArrivalAirport).trim().toUpperCase() : null,
    estDepartureAirportHorizDistance:
      typeof r.estDepartureAirportHorizDistance === 'number' ? r.estDepartureAirportHorizDistance : null,
    estArrivalAirportHorizDistance:
      typeof r.estArrivalAirportHorizDistance === 'number' ? r.estArrivalAirportHorizDistance : null,
  }));

  return { icao24: hex, begin, end, count: flights.length, flights };
}

export async function getOpenSkyTrack(params: {
  icao24: string;
  time?: number;
}): Promise<AircraftTrackResponse> {
  const hex = params.icao24.trim().toLowerCase();
  if (!/^[0-9a-f]{4,8}$/.test(hex)) {
    throw new Error('Provide a valid ICAO 24-bit hex address.');
  }
  const timeVal = Number.isFinite(params.time) ? Math.floor(params.time!) : 0;
  const cacheKey = `${hex}:${timeVal}`;
  const hit = trackCache.get(cacheKey);
  if (hit && hit.expiresAt > Date.now()) {
    return { ...hit.payload, cached: true };
  }

  const cfg = loadOpenSkyConfig();
  const url = new URL(`${cfg.baseUrl.replace(/\/+$/, '')}/tracks/all`);
  url.searchParams.set('icao24', hex);
  url.searchParams.set('time', String(timeVal));

  const { headers, allowPrivate } = await buildOpenSkyHeaders(cfg, url);
  const { response } = await safeFetch(
    url.toString(),
    { method: 'GET', headers },
    { timeoutMs: 8_000, allowPrivate }
  );
  if (response.status === 401 || response.status === 403) {
    throw new Error(
      `OpenSky returned HTTP ${response.status}. Waypoint tracks require OpenSky credentials (or Keygate) in Settings → Aviation / OpenSky.`
    );
  }
  if (response.status === 404) {
    return {
      icao24: hex,
      callsign: hex.toUpperCase(),
      startTime: 0,
      endTime: 0,
      path: [],
      source: 'opensky',
      cached: false,
    };
  }
  if (!response.ok) {
    throw new Error(`OpenSky track HTTP ${response.status}.`);
  }

  const text = await readResponseTextCapped(response, 4 * 1024 * 1024);
  const data = JSON.parse(text) as {
    icao24?: string;
    callsign?: string;
    startTime?: number;
    endTime?: number;
    path?: unknown[];
  };

  const pts: AircraftTrackWaypoint[] = (Array.isArray(data.path) ? data.path : [])
    .filter((row): row is unknown[] => Array.isArray(row) && typeof row[1] === 'number' && typeof row[2] === 'number')
    .map((row) => ({
      time: Number(row[0]) || 0,
      lat: Number(row[1]),
      lon: Number(row[2]),
      altFt: typeof row[3] === 'number' && Number.isFinite(row[3]) ? Math.round(row[3] * 3.28084) : null,
      heading: typeof row[4] === 'number' && Number.isFinite(row[4]) ? Math.round(row[4]) : null,
      onGround: Boolean(row[5]),
    }));

  const payload: AircraftTrackResponse = {
    icao24: String(data.icao24 ?? hex).toLowerCase(),
    callsign: String(data.callsign ?? '').trim().toUpperCase() || hex.toUpperCase(),
    startTime: Number(data.startTime) || 0,
    endTime: Number(data.endTime) || 0,
    path: pts,
    source: 'opensky',
    cached: false,
  };
  trackCache.set(cacheKey, { expiresAt: Date.now() + 60_000, payload });
  return payload;
}

export async function testOpenSkyConnections(): Promise<{
  openSky: { ok: boolean; status: number | null; count?: number; latencyMs: number; error?: string };
  fallback: { ok: boolean; status: number | null; count?: number; latencyMs: number; error?: string };
  config: OpenSkyConfigPublic;
}> {
  const cfg = loadOpenSkyConfig();
  const testBounds = { lamin: 32.5, lomin: -119.0, lamax: 34.5, lomax: -116.5 };

  const osStart = Date.now();
  let osResult: { ok: boolean; status: number | null; count?: number; latencyMs: number; error?: string };
  try {
    const url = new URL(`${cfg.baseUrl.replace(/\/+$/, '')}/states/all`);
    url.searchParams.set('lamin', String(testBounds.lamin));
    url.searchParams.set('lomin', String(testBounds.lomin));
    url.searchParams.set('lamax', String(testBounds.lamax));
    url.searchParams.set('lomax', String(testBounds.lomax));
    const { headers, allowPrivate } = await buildOpenSkyHeaders(cfg, url);
    const { response } = await safeFetch(url.toString(), { method: 'GET', headers }, { timeoutMs: 6_500, allowPrivate });
    const latencyMs = Date.now() - osStart;
    if (!response.ok) {
      osResult = { ok: false, status: response.status, latencyMs, error: `HTTP ${response.status} ${response.statusText}`.trim() };
    } else {
      const text = await readResponseTextCapped(response, 2 * 1024 * 1024);
      const data = JSON.parse(text) as { states?: unknown[] };
      osResult = { ok: true, status: response.status, count: Array.isArray(data.states) ? data.states.length : 0, latencyMs };
    }
  } catch (err) {
    osResult = {
      ok: false,
      status: null,
      latencyMs: Date.now() - osStart,
      error: err instanceof Error ? err.message : 'Unreachable',
    };
  }

  const fbStart = Date.now();
  let fbResult: { ok: boolean; status: number | null; count?: number; latencyMs: number; error?: string };
  try {
    const list = await fetchAdsbLolCenter(cfg.fallbackBaseUrl, 33.94, -118.41, 150);
    fbResult = { ok: true, status: 200, count: list.length, latencyMs: Date.now() - fbStart };
  } catch (err) {
    fbResult = {
      ok: false,
      status: null,
      latencyMs: Date.now() - fbStart,
      error: err instanceof Error ? err.message : 'Unreachable',
    };
  }

  cfg.lastTestedAt = new Date().toISOString();
  cfg.lastOpenSkyOk = osResult.ok;
  cfg.lastOpenSkyStatus = osResult.status;
  cfg.lastOpenSkyError = osResult.error;
  cfg.lastFallbackOk = fbResult.ok;
  cfg.lastFallbackStatus = fbResult.status;
  cfg.lastLatencyMs = osResult.ok ? osResult.latencyMs : fbResult.latencyMs;
  writeAtomic(OPENSKY_CONFIG_PATH, cfg);

  return { openSky: osResult, fallback: fbResult, config: getPublicOpenSkyConfig() };
}
