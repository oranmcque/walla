import crypto from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';
import type {
  IntelCategory,
  IntelConfigPublic,
  IntelConnectorConfigPublic,
  IntelEdgeType,
  IntelReceipt,
  IntelSourceName,
  MoneyMapEdge,
  MoneyMapNode,
  WatchlistEntity,
} from '../src/types';

export type IntelConnectorId = Exclude<IntelSourceName, 'manual'>;

export const INTEL_CONNECTOR_IDS: IntelConnectorId[] = [
  'sec_edgar',
  'usaspending',
  'propublica_990',
  'littlesis',
  'gleif',
  'senate_lda',
  'openfec',
];

export const INTEL_CONNECTOR_DEFAULTS: Record<
  IntelConnectorId,
  {
    label: string;
    endpointUrl: string;
    secondaryUrl?: string;
    requiresKey: boolean;
    note: string;
  }
> = {
  sec_edgar: {
    label: 'SEC EDGAR',
    endpointUrl: 'https://data.sec.gov/submissions',
    secondaryUrl: 'https://www.sec.gov/files/company_tickers.json',
    requiresKey: false,
    note: 'Submissions base URL (appends /CIK##########.json). Secondary URL is company_tickers.json.',
  },
  usaspending: {
    label: 'USAspending',
    endpointUrl: 'https://api.usaspending.gov/api/v2/search/spending_by_award/',
    requiresKey: false,
    note: 'POST endpoint for federal contracts & grants.',
  },
  propublica_990: {
    label: 'ProPublica Form 990',
    endpointUrl: 'https://projects.propublica.org/nonprofits/api/v2',
    requiresKey: false,
    note: 'Base URL (appends /search.json and /organizations/{ein}.json).',
  },
  littlesis: {
    label: 'LittleSis Power Map',
    endpointUrl: 'https://littlesis.org/api',
    requiresKey: false,
    note: 'Base URL (appends /entities/search and /entities/{id}/relationships). Optional Bearer token.',
  },
  gleif: {
    label: 'GLEIF Corporate LEI',
    endpointUrl: 'https://api.gleif.org/api/v1/lei-records',
    requiresKey: false,
    note: 'LEI records search endpoint (accepts filter[entity.legalName]).',
  },
  senate_lda: {
    label: 'Senate LDA Lobbying',
    endpointUrl: 'https://lda.senate.gov/api/v1/filings/',
    requiresKey: false,
    note: 'LD-1/LD-2 filings endpoint with revolving-door detection.',
  },
  openfec: {
    label: 'OpenFEC Campaign Finance',
    endpointUrl: 'https://api.open.fec.gov/v1',
    requiresKey: true,
    note: 'Base URL (appends /committees/ and /schedules/schedule_b/). Uses DEMO_KEY if blank.',
  },
};

export interface StoredIntelConnector {
  enabled: boolean;
  endpointUrl: string;
  secondaryUrl?: string;
  apiKey: string;
  authHeader: string;
  useKeygate: boolean;
}

export const DATA_DIR = path.resolve(process.env.DATA_DIR || './data');
export const INTEL_CONFIG_PATH = path.resolve(process.env.INTEL_CONFIG_PATH || path.join(DATA_DIR, 'intel_config.json'));
export const WATCHLIST_PATH = path.resolve(process.env.WATCHLIST_PATH || path.join(DATA_DIR, 'watchlist.json'));
export const INTEL_EDGES_PATH = path.resolve(process.env.INTEL_EDGES_PATH || path.join(DATA_DIR, 'intel_edges.json'));
export const INTEL_CACHE_PATH = path.resolve(process.env.INTEL_CACHE_PATH || path.join(DATA_DIR, 'intel_cache.json'));

interface StoredIntelConfig {
  secUserAgent: string;
  cacheTtlMinutes: number;
  openFecApiKey: string;
  littleSisApiKey: string;
  connectors: Record<IntelConnectorId, StoredIntelConnector>;
}

interface StoredCacheEntry {
  data: unknown;
  expiresAtMs: number;
  storedAtMs: number;
}

interface StoredCacheFile {
  entries: Record<string, StoredCacheEntry>;
}

interface StoredEdgesFile {
  edges: MoneyMapEdge[];
  discoveredNodes: MoneyMapNode[];
}

function defaultConnectors(): Record<IntelConnectorId, StoredIntelConnector> {
  const out = {} as Record<IntelConnectorId, StoredIntelConnector>;
  for (const id of INTEL_CONNECTOR_IDS) {
    const d = INTEL_CONNECTOR_DEFAULTS[id];
    out[id] = {
      enabled: true,
      endpointUrl: d.endpointUrl,
      ...(d.secondaryUrl ? { secondaryUrl: d.secondaryUrl } : {}),
      apiKey: '',
      authHeader: '',
      useKeygate: false,
    };
  }
  return out;
}

const DEFAULT_CONFIG: StoredIntelConfig = {
  secUserAgent: 'ResearchEngine/1.0 (contact@example.com)',
  cacheTtlMinutes: 360,
  openFecApiKey: '',
  littleSisApiKey: '',
  connectors: defaultConnectors(),
};

export function slugifyEntityId(name: string): string {
  const s = name
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, '-')
    .replace(/^-+|-+$/g, '')
    .slice(0, 64);
  return s || `entity-${crypto.randomBytes(4).toString('hex')}`;
}

function maskSecret(val: string): string {
  const s = val.trim();
  if (!s) return '(not set)';
  if (s.length <= 8) return '••••' + s.slice(-2);
  return `${s.slice(0, 4)}••••${s.slice(-4)}`;
}

function ensureDataDir(): void {
  fs.mkdirSync(DATA_DIR, { recursive: true });
}

function writeJsonAtomic(filePath: string, data: unknown, mode?: number): void {
  ensureDataDir();
  const dir = path.dirname(filePath);
  fs.mkdirSync(dir, { recursive: true });
  const tmp = `${filePath}.${crypto.randomBytes(4).toString('hex')}.tmp`;
  fs.writeFileSync(tmp, JSON.stringify(data, null, 2), { encoding: 'utf8', mode: mode ?? 0o644 });
  fs.renameSync(tmp, filePath);
  if (mode !== undefined) {
    try {
      fs.chmodSync(filePath, mode);
    } catch {
      // Ignore chmod issues on restricted filesystems
    }
  }
}

// ============================================================
// CONFIG STORE (OpenFEC key, LittleSis key, SEC UA, Cache TTL)
// ============================================================
function cleanConnectorUrl(raw: unknown, fallback: string): string {
  if (typeof raw !== 'string') return fallback;
  const t = raw.trim();
  if (!t) return fallback;
  try {
    const u = new URL(t);
    if (u.protocol !== 'http:' && u.protocol !== 'https:') return fallback;
    return t.replace(/\/+$/, '') === t && !t.endsWith('/') ? t : t;
  } catch {
    return fallback;
  }
}

export function loadIntelConfig(): StoredIntelConfig {
  const baseConnectors = defaultConnectors();
  try {
    if (!fs.existsSync(INTEL_CONFIG_PATH)) {
      return { ...DEFAULT_CONFIG, connectors: baseConnectors };
    }
    const raw = JSON.parse(fs.readFileSync(INTEL_CONFIG_PATH, 'utf8')) as Partial<StoredIntelConfig>;
    for (const id of INTEL_CONNECTOR_IDS) {
      const def = INTEL_CONNECTOR_DEFAULTS[id];
      const saved = raw.connectors?.[id];
      if (!saved) continue;
      baseConnectors[id] = {
        enabled: typeof saved.enabled === 'boolean' ? saved.enabled : true,
        endpointUrl: cleanConnectorUrl(saved.endpointUrl, def.endpointUrl),
        ...(def.secondaryUrl
          ? { secondaryUrl: cleanConnectorUrl(saved.secondaryUrl, def.secondaryUrl) }
          : {}),
        apiKey: typeof saved.apiKey === 'string' ? saved.apiKey.trim() : '',
        authHeader: typeof saved.authHeader === 'string' ? saved.authHeader.trim().slice(0, 80) : '',
        useKeygate: Boolean(saved.useKeygate),
      };
    }
    return {
      secUserAgent:
        typeof raw.secUserAgent === 'string' && raw.secUserAgent.trim()
          ? raw.secUserAgent.trim().slice(0, 180)
          : DEFAULT_CONFIG.secUserAgent,
      cacheTtlMinutes:
        typeof raw.cacheTtlMinutes === 'number' && Number.isFinite(raw.cacheTtlMinutes)
          ? Math.max(5, Math.min(10080, Math.round(raw.cacheTtlMinutes)))
          : DEFAULT_CONFIG.cacheTtlMinutes,
      openFecApiKey: typeof raw.openFecApiKey === 'string' ? raw.openFecApiKey.trim() : '',
      littleSisApiKey: typeof raw.littleSisApiKey === 'string' ? raw.littleSisApiKey.trim() : '',
      connectors: baseConnectors,
    };
  } catch {
    return { ...DEFAULT_CONFIG, connectors: baseConnectors };
  }
}

export function getConnectorRuntimeConfig(id: IntelConnectorId): StoredIntelConnector {
  const cfg = loadIntelConfig();
  const c = cfg.connectors[id];
  if (id === 'openfec' && !c.apiKey && cfg.openFecApiKey) {
    return { ...c, apiKey: cfg.openFecApiKey };
  }
  if (id === 'littlesis' && !c.apiKey && cfg.littleSisApiKey) {
    return { ...c, apiKey: cfg.littleSisApiKey };
  }
  return c;
}

export function getEffectiveOpenFecKey(): { key: string; isDemo: boolean } {
  const cfg = loadIntelConfig();
  const connKey = cfg.connectors.openfec?.apiKey?.trim();
  if (connKey) return { key: connKey, isDemo: false };
  if (cfg.openFecApiKey) return { key: cfg.openFecApiKey, isDemo: false };
  const envKey = process.env.OPENFEC_API_KEY?.trim();
  if (envKey) return { key: envKey, isDemo: false };
  return { key: 'DEMO_KEY', isDemo: true };
}

export function getEffectiveLittleSisKey(): string {
  const cfg = loadIntelConfig();
  const connKey = cfg.connectors.littlesis?.apiKey?.trim();
  if (connKey) return connKey;
  if (cfg.littleSisApiKey) return cfg.littleSisApiKey;
  return process.env.LITTLESIS_API_KEY?.trim() || '';
}

export function getPublicIntelConfig(): IntelConfigPublic {
  const cfg = loadIntelConfig();
  const envFec = process.env.OPENFEC_API_KEY?.trim() || '';
  const envLs = process.env.LITTLESIS_API_KEY?.trim() || '';
  const effectiveFec = cfg.connectors.openfec?.apiKey || cfg.openFecApiKey || envFec;
  const effectiveLs = cfg.connectors.littlesis?.apiKey || cfg.littleSisApiKey || envLs;
  const cache = loadCacheFile();

  const connectors: IntelConnectorConfigPublic[] = INTEL_CONNECTOR_IDS.map((id) => {
    const def = INTEL_CONNECTOR_DEFAULTS[id];
    const c = cfg.connectors[id];
    const effectiveKey =
      c.apiKey ||
      (id === 'openfec' ? cfg.openFecApiKey || envFec : id === 'littlesis' ? cfg.littleSisApiKey || envLs : '');
    return {
      id,
      label: def.label,
      enabled: c.enabled,
      endpointUrl: c.endpointUrl,
      defaultEndpointUrl: def.endpointUrl,
      ...(def.secondaryUrl
        ? { secondaryUrl: c.secondaryUrl || def.secondaryUrl, defaultSecondaryUrl: def.secondaryUrl }
        : {}),
      hasApiKey: Boolean(effectiveKey),
      maskedKey: effectiveKey
        ? maskSecret(effectiveKey)
        : c.useKeygate
        ? '(Keygate)'
        : id === 'openfec'
        ? 'DEMO_KEY'
        : '(none)',
      authHeader: c.authHeader || '',
      useKeygate: Boolean(c.useKeygate),
      requiresKey: def.requiresKey,
      note: def.note,
    };
  });

  return {
    configPath: INTEL_CONFIG_PATH,
    watchlistPath: WATCHLIST_PATH,
    edgesPath: INTEL_EDGES_PATH,
    cachePath: INTEL_CACHE_PATH,
    secUserAgent: cfg.secUserAgent,
    cacheTtlMinutes: cfg.cacheTtlMinutes,
    openFec: {
      hasCustomKey: Boolean(effectiveFec),
      maskedKey: effectiveFec ? maskSecret(effectiveFec) : 'DEMO_KEY',
      usingDemoKey: !effectiveFec,
      envConfigured: Boolean(envFec),
    },
    littleSis: {
      hasCustomKey: Boolean(effectiveLs),
      maskedKey: effectiveLs ? maskSecret(effectiveLs) : '(public / none)',
      envConfigured: Boolean(envLs),
    },
    connectors,
    cacheEntries: Object.keys(cache.entries).length,
  };
}

export function updateIntelConfig(patch: {
  secUserAgent?: string;
  cacheTtlMinutes?: number;
  openFecApiKey?: string | null;
  littleSisApiKey?: string | null;
  connectors?: Partial<
    Record<
      IntelConnectorId,
      Partial<{
        enabled: boolean;
        endpointUrl: string;
        secondaryUrl: string;
        apiKey: string | null;
        authHeader: string;
        useKeygate: boolean;
      }>
    >
  >;
}): IntelConfigPublic {
  const current = loadIntelConfig();
  const nextConnectors = { ...current.connectors };

  if (patch.connectors && typeof patch.connectors === 'object') {
    for (const id of INTEL_CONNECTOR_IDS) {
      const p = patch.connectors[id];
      if (!p) continue;
      const def = INTEL_CONNECTOR_DEFAULTS[id];
      const cur = nextConnectors[id];
      nextConnectors[id] = {
        enabled: typeof p.enabled === 'boolean' ? p.enabled : cur.enabled,
        endpointUrl:
          typeof p.endpointUrl === 'string'
            ? cleanConnectorUrl(p.endpointUrl, def.endpointUrl)
            : cur.endpointUrl,
        ...(def.secondaryUrl
          ? {
              secondaryUrl:
                typeof p.secondaryUrl === 'string'
                  ? cleanConnectorUrl(p.secondaryUrl, def.secondaryUrl)
                  : cur.secondaryUrl || def.secondaryUrl,
            }
          : {}),
        apiKey:
          p.apiKey === null
            ? ''
            : typeof p.apiKey === 'string' && p.apiKey.trim()
            ? p.apiKey.trim().slice(0, 512)
            : cur.apiKey,
        authHeader:
          typeof p.authHeader === 'string'
            ? p.authHeader.trim().slice(0, 80)
            : cur.authHeader,
        useKeygate: typeof p.useKeygate === 'boolean' ? p.useKeygate : cur.useKeygate,
      };
    }
  }

  const next: StoredIntelConfig = {
    secUserAgent:
      typeof patch.secUserAgent === 'string' && patch.secUserAgent.trim()
        ? patch.secUserAgent.trim().slice(0, 180)
        : current.secUserAgent,
    cacheTtlMinutes:
      typeof patch.cacheTtlMinutes === 'number' && Number.isFinite(patch.cacheTtlMinutes)
        ? Math.max(5, Math.min(10080, Math.round(patch.cacheTtlMinutes)))
        : current.cacheTtlMinutes,
    openFecApiKey:
      patch.openFecApiKey === null
        ? ''
        : typeof patch.openFecApiKey === 'string'
        ? patch.openFecApiKey.trim().slice(0, 512)
        : current.openFecApiKey,
    littleSisApiKey:
      patch.littleSisApiKey === null
        ? ''
        : typeof patch.littleSisApiKey === 'string'
        ? patch.littleSisApiKey.trim().slice(0, 512)
        : current.littleSisApiKey,
    connectors: nextConnectors,
  };
  if (patch.openFecApiKey === null) next.connectors.openfec.apiKey = '';
  if (patch.littleSisApiKey === null) next.connectors.littlesis.apiKey = '';
  writeJsonAtomic(INTEL_CONFIG_PATH, next, 0o600);
  return getPublicIntelConfig();
}

// ============================================================
// LOCAL JSON CACHE (TTL-backed, prevents hitting API limits)
// ============================================================
let memCache: StoredCacheFile | null = null;

function loadCacheFile(): StoredCacheFile {
  if (memCache) return memCache;
  try {
    if (fs.existsSync(INTEL_CACHE_PATH)) {
      const raw = JSON.parse(fs.readFileSync(INTEL_CACHE_PATH, 'utf8')) as Partial<StoredCacheFile>;
      if (raw && typeof raw.entries === 'object' && raw.entries !== null) {
        memCache = { entries: raw.entries };
        return memCache;
      }
    }
  } catch {
    // Recreate clean cache
  }
  memCache = { entries: {} };
  return memCache;
}

export function getCachedValue<T>(key: string): T | null {
  const store = loadCacheFile();
  const entry = store.entries[key];
  if (!entry) return null;
  if (entry.expiresAtMs <= Date.now()) {
    delete store.entries[key];
    return null;
  }
  return entry.data as T;
}

export function setCachedValue<T>(key: string, data: T, ttlMinutesOverride?: number): void {
  const store = loadCacheFile();
  const ttlMin = ttlMinutesOverride ?? loadIntelConfig().cacheTtlMinutes;
  const now = Date.now();
  // Keep cache bounded to 400 keys
  const keys = Object.keys(store.entries);
  if (keys.length >= 400) {
    keys
      .sort((a, b) => (store.entries[a]?.storedAtMs || 0) - (store.entries[b]?.storedAtMs || 0))
      .slice(0, 100)
      .forEach((k) => delete store.entries[k]);
  }
  store.entries[key] = {
    data,
    storedAtMs: now,
    expiresAtMs: now + ttlMin * 60_000,
  };
  writeJsonAtomic(INTEL_CACHE_PATH, store);
}

export function clearIntelCache(): number {
  const store = loadCacheFile();
  const removed = Object.keys(store.entries).length;
  memCache = { entries: {} };
  writeJsonAtomic(INTEL_CACHE_PATH, memCache);
  return removed;
}

// ============================================================
// BASELINE WATCHLIST SEED (All 30 Requested Core Entities)
// ============================================================
interface SeedEntity {
  name: string;
  category: IntelCategory;
  ticker?: string;
  cik?: string;
  ein?: string;
  tags: string[];
  notes: string;
}

const BASELINE_SEED: SeedEntity[] = [
  // Asset Managers
  { name: 'BlackRock', category: 'asset_manager', ticker: 'BLK', cik: '0001364742', tags: ['big-three', '13f', 'etf'], notes: 'Largest global asset manager; track 13F-HR holdings and Aladdin government contracts.' },
  { name: 'Vanguard', category: 'asset_manager', cik: '0000102909', tags: ['big-three', '13f', 'index'], notes: 'Mutualized index fund giant; track 13F-HR cross-ownership stakes.' },
  { name: 'State Street', category: 'asset_manager', ticker: 'STT', cik: '0000093751', tags: ['big-three', '13f', 'custodian'], notes: 'Major institutional custodian & ETF sponsor (SPDR).' },

  // Banking & Dynasties
  { name: 'Rothschild & Co', category: 'banking', tags: ['merchant-bank', 'advisory', 'europe'], notes: 'European financial advisory group; track GLEIF parent chain and sovereign mandates.' },
  { name: 'JPMorgan Chase', category: 'banking', ticker: 'JPM', cik: '0000019617', tags: ['primary-dealer', 'g-sib', 'pac'], notes: 'Largest US bank; track Federal Reserve primary dealer activity, lobbying & PAC spend.' },
  { name: 'Goldman Sachs', category: 'banking', ticker: 'GS', cik: '0000886982', tags: ['primary-dealer', 'revolving-door', 'g-sib'], notes: 'Investment banking powerhouse; track Treasury revolving-door officials and lobbying.' },
  { name: 'Citigroup', category: 'banking', ticker: 'C', cik: '0000831001', tags: ['primary-dealer', 'g-sib', 'pac'], notes: 'Global bank; track Treasury/Fed appointments and federal awards.' },
  { name: 'Morgan Stanley', category: 'banking', ticker: 'MS', cik: '0000895421', tags: ['primary-dealer', 'g-sib', 'asset-mgmt'], notes: 'Major investment bank & wealth manager; track 13F-HR & lobbying disclosures.' },
  { name: 'Bank for International Settlements', category: 'banking', tags: ['central-banking', 'basel', 'international'], notes: 'Central bank for central banks headquartered in Basel; track BIS Innovation Hub ties.' },
  { name: 'Federal Reserve', category: 'banking', tags: ['central-bank', 'monetary-policy', 'us-gov'], notes: 'US central banking system; track policy overlaps and rotating staff.' },

  // Policy & Think Tanks
  { name: 'World Economic Forum', category: 'policy', tags: ['davos', 'policy', 'international'], notes: 'Geneva-based forum; track partner org overlaps and Form 990 grants from US foundations.' },
  { name: 'Council on Foreign Relations', category: 'policy', ein: '131628168', tags: ['foreign-policy', '990', 'think-tank'], notes: 'US foreign policy organization; track IRS Form 990 revenue & corporate member overlap.' },
  { name: 'Trilateral Commission', category: 'policy', tags: ['foreign-policy', 'board-overlap'], notes: 'Trilateral policy discussion group; map member overlaps via LittleSis & disclosures.' },
  { name: 'Bilderberg Group', category: 'policy', tags: ['policy', 'forum', 'europe-us'], notes: 'Annual strategic conference; track recurring attendee organizations and government roles.' },
  { name: 'Chatham House', category: 'policy', tags: ['foreign-policy', 'uk', 'think-tank'], notes: 'Royal Institute of International Affairs (London); track donor foundations.' },

  // Foundations (990 Grantmakers)
  { name: 'Bill & Melinda Gates Foundation', category: 'foundation', ein: '562618866', tags: ['990', 'grantmaker', 'global-health'], notes: 'Major US private foundation; track Form 990 assets, grant recipients & media funding.' },
  { name: 'Rockefeller Foundation', category: 'foundation', ein: '131659629', tags: ['990', 'grantmaker', 'policy'], notes: 'Legacy US grantmaking foundation; track 990 grants to policy & research bodies.' },
  { name: 'Ford Foundation', category: 'foundation', ein: '131684331', tags: ['990', 'grantmaker', 'media'], notes: 'Major grantmaker funding NGOs, advocacy & journalism; inspect Form 990 filings.' },
  { name: 'Carnegie Endowment for International Peace', category: 'foundation', ein: '130552040', tags: ['990', 'think-tank', 'foreign-policy'], notes: 'International affairs think tank; track Form 990 donors and revolving-door fellows.' },

  // Defense / Data / Tech
  { name: 'Lockheed Martin', category: 'defense_tech', ticker: 'LMT', cik: '0000936468', tags: ['defense', 'prime', 'pentagon'], notes: 'Top US defense prime contractor; track USAspending DoD awards, LDA lobbying & PAC.' },
  { name: 'RTX', category: 'defense_tech', ticker: 'RTX', cik: '0000101829', tags: ['defense', 'raytheon', 'prime'], notes: 'RTX Corporation (formerly Raytheon Technologies); track DoD contracts & revolving door.' },
  { name: 'Northrop Grumman', category: 'defense_tech', ticker: 'NOC', cik: '0001133421', tags: ['defense', 'prime', 'aerospace'], notes: 'Aerospace & defense prime; track federal awards and Senate LDA disclosures.' },
  { name: 'Boeing', category: 'defense_tech', ticker: 'BA', cik: '0000012927', tags: ['defense', 'aerospace', 'faa'], notes: 'Aerospace/defense manufacturer; track DoD/NASA contracts and FAA lobbying.' },
  { name: 'General Dynamics', category: 'defense_tech', ticker: 'GD', cik: '0000040533', tags: ['defense', 'prime', 'it'], notes: 'Defense & IT contractor; track shipbuilding & federal IT awards.' },
  { name: 'Palantir Technologies', category: 'defense_tech', ticker: 'PLTR', cik: '0001321655', tags: ['data', 'defense-ai', 'intel'], notes: 'Defense & intelligence data analytics contractor; track DoD/DHS/IC awards and lobbying.' },
  { name: 'Microsoft', category: 'defense_tech', ticker: 'MSFT', cik: '0000789019', tags: ['big-tech', 'cloud', 'defense'], notes: 'Enterprise cloud/AI vendor (JWCC/DoD); track federal awards, lobbying & PAC spend.' },
  { name: 'Alphabet', category: 'defense_tech', ticker: 'GOOGL', cik: '0001652044', tags: ['big-tech', 'cloud', 'ai'], notes: 'Parent of Google; track federal lobbying, antitrust filings & cloud contracts.' },
  { name: 'Amazon', category: 'defense_tech', ticker: 'AMZN', cik: '0001018724', tags: ['big-tech', 'aws', 'cloud'], notes: 'AWS cloud & logistics; track intelligence/DoD cloud awards and lobbying.' },
  { name: 'Meta Platforms', category: 'defense_tech', ticker: 'META', cik: '0001326801', tags: ['big-tech', 'social', 'ai'], notes: 'Parent of Facebook/Instagram/WhatsApp; track lobbying & PAC spend.' },
  { name: 'Apple', category: 'defense_tech', ticker: 'AAPL', cik: '0000320193', tags: ['big-tech', 'hardware', 'supply-chain'], notes: 'Consumer tech giant; track SEC filings, lobbying & regulatory disclosures.' },
];

export function loadWatchlist(): WatchlistEntity[] {
  if (!fs.existsSync(WATCHLIST_PATH)) {
    const now = new Date().toISOString();
    const seeded: WatchlistEntity[] = BASELINE_SEED.map((s) => ({
      id: slugifyEntityId(s.name),
      name: s.name,
      category: s.category,
      ticker: s.ticker,
      cik: s.cik,
      ein: s.ein,
      tags: s.tags,
      notes: s.notes,
      isBaseline: true,
      lastPulledAt: null,
      receiptCount: 0,
      receipts: [],
      totalContractsUsd: 0,
      totalLobbyingUsd: 0,
      totalGrantsOrRevUsd: 0,
      totalPacUsd: 0,
      revolvingDoorCount: 0,
      aiBrief: '',
      aiBriefUpdatedAt: null,
      createdAt: now,
      updatedAt: now,
    }));
    writeJsonAtomic(WATCHLIST_PATH, seeded);
    return seeded;
  }
  try {
    const raw = JSON.parse(fs.readFileSync(WATCHLIST_PATH, 'utf8'));
    return Array.isArray(raw) ? (raw as WatchlistEntity[]) : [];
  } catch {
    return [];
  }
}

export function saveWatchlist(entities: WatchlistEntity[]): void {
  writeJsonAtomic(WATCHLIST_PATH, entities);
}

export function addWatchlistEntity(input: {
  name: string;
  category: IntelCategory;
  ticker?: string;
  cik?: string;
  ein?: string;
  lei?: string;
  tags?: string[];
  notes?: string;
}): WatchlistEntity {
  const list = loadWatchlist();
  const baseId = slugifyEntityId(input.name);
  let id = baseId;
  let counter = 2;
  while (list.some((e) => e.id === id)) {
    id = `${baseId}-${counter++}`;
  }
  const now = new Date().toISOString();
  const entity: WatchlistEntity = {
    id,
    name: input.name.trim(),
    category: input.category,
    ticker: input.ticker?.trim().toUpperCase() || undefined,
    cik: input.cik?.replace(/\D/g, '').padStart(10, '0') || undefined,
    ein: input.ein?.replace(/\D/g, '') || undefined,
    lei: input.lei?.trim().toUpperCase() || undefined,
    tags: Array.isArray(input.tags)
      ? input.tags.map((t) => t.trim().toLowerCase()).filter(Boolean).slice(0, 12)
      : [],
    notes: (input.notes || '').trim(),
    isBaseline: false,
    lastPulledAt: null,
    receiptCount: 0,
    receipts: [],
    totalContractsUsd: 0,
    totalLobbyingUsd: 0,
    totalGrantsOrRevUsd: 0,
    totalPacUsd: 0,
    revolvingDoorCount: 0,
    aiBrief: '',
    aiBriefUpdatedAt: null,
    createdAt: now,
    updatedAt: now,
  };
  list.unshift(entity);
  saveWatchlist(list);
  return entity;
}

export function updateWatchlistEntity(
  id: string,
  patch: Partial<{
    name: string;
    category: IntelCategory;
    ticker: string;
    cik: string;
    ein: string;
    lei: string;
    jurisdiction: string;
    tags: string[];
    notes: string;
    receipts: IntelReceipt[];
    lastPulledAt: string;
    totalContractsUsd: number;
    totalLobbyingUsd: number;
    totalGrantsOrRevUsd: number;
    totalPacUsd: number;
    revolvingDoorCount: number;
    aiBrief: string;
    aiBriefUpdatedAt: string;
  }>
): WatchlistEntity | null {
  const list = loadWatchlist();
  const idx = list.findIndex((e) => e.id === id);
  if (idx === -1) return null;
  const cur = list[idx];
  const next: WatchlistEntity = {
    ...cur,
    ...(patch.name !== undefined ? { name: patch.name.trim() || cur.name } : {}),
    ...(patch.category !== undefined ? { category: patch.category } : {}),
    ...(patch.ticker !== undefined ? { ticker: patch.ticker.trim().toUpperCase() || undefined } : {}),
    ...(patch.cik !== undefined
      ? { cik: patch.cik.replace(/\D/g, '') ? patch.cik.replace(/\D/g, '').padStart(10, '0') : undefined }
      : {}),
    ...(patch.ein !== undefined ? { ein: patch.ein.replace(/\D/g, '') || undefined } : {}),
    ...(patch.lei !== undefined ? { lei: patch.lei.trim().toUpperCase() || undefined } : {}),
    ...(patch.jurisdiction !== undefined ? { jurisdiction: patch.jurisdiction.trim() || undefined } : {}),
    ...(patch.tags !== undefined
      ? { tags: patch.tags.map((t) => t.trim().toLowerCase()).filter(Boolean).slice(0, 12) }
      : {}),
    ...(patch.notes !== undefined ? { notes: patch.notes } : {}),
    ...(patch.receipts !== undefined ? { receipts: patch.receipts, receiptCount: patch.receipts.length } : {}),
    ...(patch.lastPulledAt !== undefined ? { lastPulledAt: patch.lastPulledAt } : {}),
    ...(patch.totalContractsUsd !== undefined ? { totalContractsUsd: patch.totalContractsUsd } : {}),
    ...(patch.totalLobbyingUsd !== undefined ? { totalLobbyingUsd: patch.totalLobbyingUsd } : {}),
    ...(patch.totalGrantsOrRevUsd !== undefined ? { totalGrantsOrRevUsd: patch.totalGrantsOrRevUsd } : {}),
    ...(patch.totalPacUsd !== undefined ? { totalPacUsd: patch.totalPacUsd } : {}),
    ...(patch.revolvingDoorCount !== undefined ? { revolvingDoorCount: patch.revolvingDoorCount } : {}),
    ...(patch.aiBrief !== undefined ? { aiBrief: patch.aiBrief } : {}),
    ...(patch.aiBriefUpdatedAt !== undefined ? { aiBriefUpdatedAt: patch.aiBriefUpdatedAt } : {}),
    updatedAt: new Date().toISOString(),
  };
  list[idx] = next;
  saveWatchlist(list);
  return next;
}

export function deleteWatchlistEntity(id: string): boolean {
  const list = loadWatchlist();
  const next = list.filter((e) => e.id !== id);
  if (next.length === list.length) return false;
  saveWatchlist(next);
  return true;
}

// ============================================================
// MONEY MAP EDGES & DISCOVERED NODES STORE
// ============================================================
function loadEdgesFile(): StoredEdgesFile {
  if (!fs.existsSync(INTEL_EDGES_PATH)) {
    // Seed a handful of well-known public structural/policy links so the graph is immediately explorable
    const now = new Date().toISOString();
    const starter: StoredEdgesFile = {
      discoveredNodes: [],
      edges: [
        {
          id: 'seed-blk-lmt',
          sourceId: 'blackrock',
          sourceLabel: 'BlackRock',
          targetId: 'lockheed-martin',
          targetLabel: 'Lockheed Martin',
          type: 'owns_13f',
          summary: 'Recurring top institutional holder — pull live SEC 13F-HR / DEF 14A to verify current quarter share count.',
          filingType: 'DEF 14A / 13F-HR',
          source: 'sec_edgar',
          url: 'https://www.sec.gov/edgar/browse/?CIK=0000936468',
          manual: true,
          createdAt: now,
        },
        {
          id: 'seed-vng-lmt',
          sourceId: 'vanguard',
          sourceLabel: 'Vanguard',
          targetId: 'lockheed-martin',
          targetLabel: 'Lockheed Martin',
          type: 'owns_13f',
          summary: 'Recurring top institutional holder — pull live SEC 13F-HR / DEF 14A to verify current quarter share count.',
          filingType: 'DEF 14A / 13F-HR',
          source: 'sec_edgar',
          url: 'https://www.sec.gov/edgar/browse/?CIK=0000936468',
          manual: true,
          createdAt: now,
        },
        {
          id: 'seed-blk-rtx',
          sourceId: 'blackrock',
          sourceLabel: 'BlackRock',
          targetId: 'rtx',
          targetLabel: 'RTX',
          type: 'owns_13f',
          summary: 'Recurring institutional holder — verify latest quarter via SEC EDGAR DEF 14A.',
          filingType: 'DEF 14A / 13F-HR',
          source: 'sec_edgar',
          url: 'https://www.sec.gov/edgar/browse/?CIK=0000101829',
          manual: true,
          createdAt: now,
        },
        {
          id: 'seed-stt-msft',
          sourceId: 'state-street',
          sourceLabel: 'State Street',
          targetId: 'microsoft',
          targetLabel: 'Microsoft',
          type: 'owns_13f',
          summary: 'Index/ETF custodian holder — verify latest quarter via SEC EDGAR.',
          filingType: '13F-HR',
          source: 'sec_edgar',
          url: 'https://www.sec.gov/edgar/browse/?CIK=0000789019',
          manual: true,
          createdAt: now,
        },
        {
          id: 'seed-vng-msft',
          sourceId: 'vanguard',
          sourceLabel: 'Vanguard',
          targetId: 'microsoft',
          targetLabel: 'Microsoft',
          type: 'owns_13f',
          summary: 'Index holder — verify latest quarter via SEC EDGAR DEF 14A.',
          filingType: 'DEF 14A',
          source: 'sec_edgar',
          url: 'https://www.sec.gov/edgar/browse/?CIK=0000789019',
          manual: true,
          createdAt: now,
        },
        {
          id: 'seed-vng-googl',
          sourceId: 'vanguard',
          sourceLabel: 'Vanguard',
          targetId: 'alphabet',
          targetLabel: 'Alphabet',
          type: 'owns_13f',
          summary: 'Institutional holder — verify latest quarter via SEC EDGAR DEF 14A.',
          filingType: 'DEF 14A',
          source: 'sec_edgar',
          url: 'https://www.sec.gov/edgar/browse/?CIK=0001652044',
          manual: true,
          createdAt: now,
        },
        {
          id: 'seed-blk-jpm',
          sourceId: 'blackrock',
          sourceLabel: 'BlackRock',
          targetId: 'jpmorgan-chase',
          targetLabel: 'JPMorgan Chase',
          type: 'owns_13f',
          summary: 'Cross-ownership between asset manager and G-SIB bank — verify via DEF 14A.',
          filingType: 'DEF 14A',
          source: 'sec_edgar',
          url: 'https://www.sec.gov/edgar/browse/?CIK=0000019617',
          manual: true,
          createdAt: now,
        },
        {
          id: 'seed-gates-cfr',
          sourceId: 'bill-melinda-gates-foundation',
          sourceLabel: 'Bill & Melinda Gates Foundation',
          targetId: 'council-on-foreign-relations',
          targetLabel: 'Council on Foreign Relations',
          type: 'grant_990',
          summary: 'Foundation-to-think-tank link — verify exact grant amounts in ProPublica Form 990.',
          filingType: 'Form 990',
          source: 'propublica_990',
          url: 'https://projects.propublica.org/nonprofits/organizations/562618866',
          manual: true,
          createdAt: now,
        },
        {
          id: 'seed-ford-carnegie',
          sourceId: 'ford-foundation',
          sourceLabel: 'Ford Foundation',
          targetId: 'carnegie-endowment-for-international-peace',
          targetLabel: 'Carnegie Endowment for International Peace',
          type: 'grant_990',
          summary: 'Verify latest Schedule I grant amounts via ProPublica Form 990.',
          filingType: 'Form 990',
          source: 'propublica_990',
          url: 'https://projects.propublica.org/nonprofits/organizations/131684331',
          manual: true,
          createdAt: now,
        },
      ],
    };
    writeJsonAtomic(INTEL_EDGES_PATH, starter);
    return starter;
  }
  try {
    const raw = JSON.parse(fs.readFileSync(INTEL_EDGES_PATH, 'utf8')) as Partial<StoredEdgesFile>;
    return {
      edges: Array.isArray(raw.edges) ? raw.edges : [],
      discoveredNodes: Array.isArray(raw.discoveredNodes) ? raw.discoveredNodes : [],
    };
  } catch {
    return { edges: [], discoveredNodes: [] };
  }
}

export function saveEdgesFile(data: StoredEdgesFile): void {
  writeJsonAtomic(INTEL_EDGES_PATH, data);
}

export function getMoneyMapSnapshot(): { nodes: MoneyMapNode[]; edges: MoneyMapEdge[] } {
  const watchlist = loadWatchlist();
  const stored = loadEdgesFile();
  const nodeMap = new Map<string, MoneyMapNode>();

  for (const w of watchlist) {
    nodeMap.set(w.id, {
      id: w.id,
      label: w.name,
      category: w.category,
      inWatchlist: true,
      watchlistId: w.id,
      cik: w.cik,
      ein: w.ein,
      lei: w.lei,
      receiptCount: w.receiptCount,
      revolvingDoorCount: w.revolvingDoorCount || 0,
      totalAmountUsd:
        (w.totalContractsUsd || 0) +
        (w.totalLobbyingUsd || 0) +
        (w.totalPacUsd || 0) +
        (w.totalGrantsOrRevUsd || 0),
    });
  }

  for (const dn of stored.discoveredNodes) {
    if (!nodeMap.has(dn.id)) {
      nodeMap.set(dn.id, dn);
    }
  }

  // Ensure endpoints of every edge exist as nodes
  for (const e of stored.edges) {
    if (!nodeMap.has(e.sourceId)) {
      nodeMap.set(e.sourceId, {
        id: e.sourceId,
        label: e.sourceLabel,
        category: 'other',
        inWatchlist: false,
        receiptCount: 1,
      });
    }
    if (!nodeMap.has(e.targetId)) {
      nodeMap.set(e.targetId, {
        id: e.targetId,
        label: e.targetLabel,
        category: 'other',
        inWatchlist: false,
        receiptCount: 1,
      });
    }
  }

  return {
    nodes: Array.from(nodeMap.values()),
    edges: stored.edges,
  };
}

export function mergeDiscoveredGraph(nodes: MoneyMapNode[], edges: MoneyMapEdge[]): void {
  if (nodes.length === 0 && edges.length === 0) return;
  const stored = loadEdgesFile();
  const nodeMap = new Map(stored.discoveredNodes.map((n) => [n.id, n]));
  for (const n of nodes) {
    nodeMap.set(n.id, { ...nodeMap.get(n.id), ...n });
  }
  const edgeMap = new Map(stored.edges.map((e) => [e.id, e]));
  for (const e of edges) {
    edgeMap.set(e.id, e);
  }
  saveEdgesFile({
    discoveredNodes: Array.from(nodeMap.values()).slice(-600),
    edges: Array.from(edgeMap.values()).slice(-1200),
  });
}

export function addManualEdge(input: {
  sourceId?: string;
  sourceLabel: string;
  sourceCategory?: IntelCategory;
  targetId?: string;
  targetLabel: string;
  targetCategory?: IntelCategory;
  type: IntelEdgeType;
  amountUsd?: number | null;
  date?: string;
  summary?: string;
  billOrCommittee?: string;
  filingType?: string;
  url?: string;
  revolvingDoor?: boolean;
}): MoneyMapEdge {
  const stored = loadEdgesFile();
  const sourceId = input.sourceId?.trim() || slugifyEntityId(input.sourceLabel);
  const targetId = input.targetId?.trim() || slugifyEntityId(input.targetLabel);
  const watchlistIds = new Set(loadWatchlist().map((w) => w.id));

  const newNodes: MoneyMapNode[] = [];
  if (!watchlistIds.has(sourceId)) {
    newNodes.push({
      id: sourceId,
      label: input.sourceLabel.trim(),
      category: input.sourceCategory || 'other',
      inWatchlist: false,
      receiptCount: 1,
    });
  }
  if (!watchlistIds.has(targetId)) {
    newNodes.push({
      id: targetId,
      label: input.targetLabel.trim(),
      category: input.targetCategory || 'other',
      inWatchlist: false,
      receiptCount: 1,
    });
  }

  const edge: MoneyMapEdge = {
    id: `manual-${crypto.randomUUID().slice(0, 12)}`,
    sourceId,
    sourceLabel: input.sourceLabel.trim(),
    targetId,
    targetLabel: input.targetLabel.trim(),
    type: input.type,
    amountUsd: typeof input.amountUsd === 'number' && Number.isFinite(input.amountUsd) ? input.amountUsd : null,
    date: input.date?.trim() || new Date().toISOString().slice(0, 10),
    summary: (input.summary || '').trim(),
    billOrCommittee: (input.billOrCommittee || '').trim() || undefined,
    filingType: (input.filingType || 'Manual Receipt').trim(),
    source: 'manual',
    url: (input.url || '').trim(),
    revolvingDoor: Boolean(input.revolvingDoor || input.type === 'revolving_door'),
    manual: true,
    createdAt: new Date().toISOString(),
  };

  const nodeMap = new Map(stored.discoveredNodes.map((n) => [n.id, n]));
  for (const n of newNodes) {
    if (!nodeMap.has(n.id)) nodeMap.set(n.id, n);
  }
  stored.discoveredNodes = Array.from(nodeMap.values());
  stored.edges.unshift(edge);
  saveEdgesFile(stored);
  return edge;
}

export function deleteMoneyMapEdge(id: string): boolean {
  const stored = loadEdgesFile();
  const next = stored.edges.filter((e) => e.id !== id);
  if (next.length === stored.edges.length) return false;
  stored.edges = next;
  saveEdgesFile(stored);
  return true;
}

export function listAllEdges(): MoneyMapEdge[] {
  return loadEdgesFile().edges;
}
