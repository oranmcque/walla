import crypto from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';
import type {
  SearchApiKeyPublic,
  SearchConfigPublic,
  SearchFreshness,
  SearchProviderConfigPublic,
  SearchProviderId,
  SearchTuningSettings,
  WebSearchResponse,
  WebSearchResult,
} from '../src/types';
import { applyAuthCredentials, getEffectiveGatewayKey, loadGatewayConfig } from './gatewayConfig';
import { assertSafeUrl, safeFetch } from './urlSafety';

export const SEARCH_KEYS_PATH = path.resolve(process.env.SEARCH_KEYS_PATH || './data/search_keys.json');

export const SEARCH_PROVIDER_ORDER: SearchProviderId[] = [
  'tavily',
  'brave',
  'serper',
  'exa',
  'perplexity',
  'searxng',
];

const PROVIDER_META: Record<
  SearchProviderId,
  {
    label: string;
    description: string;
    envVar: string;
    defaultBaseUrl: string;
    requiresBaseUrl?: boolean;
    keyOptional?: boolean;
  }
> = {
  tavily: {
    label: 'Tavily',
    description: 'AI-native search with clean extracted snippets.',
    envVar: 'TAVILY_API_KEY',
    defaultBaseUrl: 'https://api.tavily.com/search',
  },
  brave: {
    label: 'Brave Search',
    description: 'Independent web index with privacy-focused results.',
    envVar: 'BRAVE_API_KEY',
    defaultBaseUrl: 'https://api.search.brave.com/res/v1/web/search',
  },
  serper: {
    label: 'Serper (Google)',
    description: 'Fast Google SERP JSON results.',
    envVar: 'SERPER_API_KEY',
    defaultBaseUrl: 'https://google.serper.dev/search',
  },
  exa: {
    label: 'Exa',
    description: 'Semantic neural web search and highlights.',
    envVar: 'EXA_API_KEY',
    defaultBaseUrl: 'https://api.exa.ai/search',
  },
  perplexity: {
    label: 'Perplexity Sonar',
    description: 'Live grounded synthesis returning cited sources.',
    envVar: 'PERPLEXITY_API_KEY',
    defaultBaseUrl: 'https://api.perplexity.ai/chat/completions',
  },
  searxng: {
    label: 'SearXNG (Self-Hosted)',
    description: 'Custom SearXNG instance JSON API (optional key header).',
    envVar: 'SEARXNG_BASE_URL / SEARXNG_API_KEY',
    defaultBaseUrl: '',
    requiresBaseUrl: true,
    keyOptional: true,
  },
};

const DEFAULT_SEARCH_TUNING: SearchTuningSettings = {
  maxResults: 8,
  safeSearch: false,
  freshness: 'any',
  autoFeedTopN: 0,
};

interface StoredKeyRecord {
  id: string;
  label: string;
  apiKey: string;
  baseUrl?: string;
  useKeygate?: boolean;
  authHeader?: string;
  enabled: boolean;
  priority: number;
  cooldownOverrideSec?: number | null;
  lastStatus?: 'ok' | 'rate_limited' | 'auth_error' | 'error';
  lastError?: string;
  lastLatencyMs?: number | null;
  lastTestedAt?: string;
  cooldownUntil?: number | null;
  requestsToday?: number;
  errorsToday?: number;
  usageDate?: string;
}

interface StoredSearchConfig {
  providerOrder: SearchProviderId[];
  tuning: SearchTuningSettings;
  providers: Record<
    SearchProviderId,
    {
      enabled: boolean;
      baseUrl?: string;
      useKeygate?: boolean;
      authHeader?: string;
      keys: StoredKeyRecord[];
    }
  >;
}

function todayLocalKey(): string {
  const d = new Date();
  return `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, '0')}-${String(d.getDate()).padStart(2, '0')}`;
}

function getDefaultSearchConfig(): StoredSearchConfig {
  return {
    providerOrder: [...SEARCH_PROVIDER_ORDER],
    tuning: { ...DEFAULT_SEARCH_TUNING },
    providers: {
      tavily: { enabled: true, baseUrl: PROVIDER_META.tavily.defaultBaseUrl, useKeygate: false, authHeader: '', keys: [] },
      brave: { enabled: true, baseUrl: PROVIDER_META.brave.defaultBaseUrl, useKeygate: false, authHeader: '', keys: [] },
      serper: { enabled: true, baseUrl: PROVIDER_META.serper.defaultBaseUrl, useKeygate: false, authHeader: '', keys: [] },
      exa: { enabled: true, baseUrl: PROVIDER_META.exa.defaultBaseUrl, useKeygate: false, authHeader: '', keys: [] },
      perplexity: { enabled: true, baseUrl: PROVIDER_META.perplexity.defaultBaseUrl, useKeygate: false, authHeader: '', keys: [] },
      searxng: {
        enabled: Boolean(process.env.SEARXNG_BASE_URL?.trim()),
        baseUrl: process.env.SEARXNG_BASE_URL?.trim() || '',
        useKeygate: false,
        authHeader: '',
        keys: [],
      },
    },
  };
}

function loadConfig(): StoredSearchConfig {
  const defaults = getDefaultSearchConfig();
  if (!fs.existsSync(SEARCH_KEYS_PATH)) return defaults;
  try {
    const raw = fs.readFileSync(SEARCH_KEYS_PATH, 'utf8');
    const parsed = JSON.parse(raw) as Partial<StoredSearchConfig>;
    const today = todayLocalKey();
    const validFreshness: SearchFreshness[] = ['any', 'day', 'week', 'month', 'year'];
    const order = Array.isArray(parsed.providerOrder)
      ? [
          ...parsed.providerOrder.filter((p): p is SearchProviderId =>
            SEARCH_PROVIDER_ORDER.includes(p as SearchProviderId)
          ),
          ...SEARCH_PROVIDER_ORDER.filter((p) => !parsed.providerOrder?.includes(p)),
        ]
      : defaults.providerOrder;

    const tuning: SearchTuningSettings = {
      maxResults: Number.isFinite(Number(parsed.tuning?.maxResults))
        ? Math.max(3, Math.min(20, Math.round(Number(parsed.tuning?.maxResults))))
        : DEFAULT_SEARCH_TUNING.maxResults,
      safeSearch:
        typeof parsed.tuning?.safeSearch === 'boolean'
          ? parsed.tuning.safeSearch
          : DEFAULT_SEARCH_TUNING.safeSearch,
      freshness:
        parsed.tuning?.freshness && validFreshness.includes(parsed.tuning.freshness)
          ? parsed.tuning.freshness
          : DEFAULT_SEARCH_TUNING.freshness,
      autoFeedTopN: Number.isFinite(Number(parsed.tuning?.autoFeedTopN))
        ? Math.max(0, Math.min(10, Math.round(Number(parsed.tuning?.autoFeedTopN))))
        : DEFAULT_SEARCH_TUNING.autoFeedTopN,
    };

    const providers = { ...defaults.providers };
    for (const id of SEARCH_PROVIDER_ORDER) {
      const p = parsed.providers?.[id];
      if (!p) continue;
      providers[id] = {
        enabled: typeof p.enabled === 'boolean' ? p.enabled : defaults.providers[id].enabled,
        baseUrl:
          typeof p.baseUrl === 'string' && p.baseUrl.trim()
            ? p.baseUrl.trim()
            : defaults.providers[id].baseUrl,
        useKeygate: Boolean(p.useKeygate),
        authHeader: typeof p.authHeader === 'string' ? p.authHeader.trim().slice(0, 80) : '',
        keys: Array.isArray(p.keys)
          ? p.keys
              .filter((k) => k && typeof k.id === 'string')
              .map((k, idx) => {
                const rollover = k.usageDate !== today;
                return {
                  id: k.id,
                  label: String(k.label || `Key ${idx + 1}`).slice(0, 64),
                  apiKey: String(k.apiKey || ''),
                  baseUrl: typeof k.baseUrl === 'string' ? k.baseUrl.trim() : '',
                  useKeygate: Boolean(k.useKeygate),
                  authHeader: typeof k.authHeader === 'string' ? k.authHeader.trim().slice(0, 80) : '',
                  enabled: typeof k.enabled === 'boolean' ? k.enabled : true,
                  priority: Number.isFinite(Number(k.priority)) ? Number(k.priority) : idx,
                  cooldownOverrideSec:
                    k.cooldownOverrideSec && Number.isFinite(Number(k.cooldownOverrideSec))
                      ? Math.max(5, Math.min(86400, Math.round(Number(k.cooldownOverrideSec))))
                      : null,
                  lastStatus: k.lastStatus,
                  lastError: k.lastError,
                  lastLatencyMs:
                    typeof k.lastLatencyMs === 'number' && Number.isFinite(k.lastLatencyMs)
                      ? k.lastLatencyMs
                      : null,
                  lastTestedAt: k.lastTestedAt,
                  cooldownUntil:
                    typeof k.cooldownUntil === 'number' && k.cooldownUntil > Date.now()
                      ? k.cooldownUntil
                      : null,
                  requestsToday: rollover ? 0 : Math.max(0, Number(k.requestsToday || 0)),
                  errorsToday: rollover ? 0 : Math.max(0, Number(k.errorsToday || 0)),
                  usageDate: today,
                };
              })
              .sort((a, b) => a.priority - b.priority)
          : [],
      };
    }
    return { providerOrder: order, tuning, providers };
  } catch {
    return defaults;
  }
}

function saveConfig(cfg: StoredSearchConfig): void {
  fs.mkdirSync(path.dirname(SEARCH_KEYS_PATH), { recursive: true });
  const tmpPath = `${SEARCH_KEYS_PATH}.${crypto.randomUUID()}.tmp`;
  fs.writeFileSync(tmpPath, JSON.stringify(cfg, null, 2), { mode: 0o600, encoding: 'utf8' });
  fs.renameSync(tmpPath, SEARCH_KEYS_PATH);
  try {
    fs.chmodSync(SEARCH_KEYS_PATH, 0o600);
  } catch {
    // Ignore on filesystems that don't support chmod
  }
}

function maskApiKey(key: string): string {
  const t = key.trim();
  if (!t) return '(none)';
  if (t.length <= 8) return `••••${t.slice(-2)}`;
  const prefix = t.includes('-') ? `${t.split('-')[0]}-` : t.slice(0, 4);
  return `${prefix}••••${t.slice(-4)}`;
}

function getEnvFallbackKey(provider: SearchProviderId): string | null {
  const map: Record<SearchProviderId, string | undefined> = {
    tavily: process.env.TAVILY_API_KEY,
    brave: process.env.BRAVE_API_KEY,
    serper: process.env.SERPER_API_KEY,
    exa: process.env.EXA_API_KEY,
    perplexity: process.env.PERPLEXITY_API_KEY,
    searxng: process.env.SEARXNG_API_KEY,
  };
  const v = map[provider]?.trim();
  return v || null;
}

export function getPublicSearchConfig(): SearchConfigPublic {
  const cfg = loadConfig();
  const providers = {} as Record<SearchProviderId, SearchProviderConfigPublic>;
  for (const id of SEARCH_PROVIDER_ORDER) {
    const meta = PROVIDER_META[id];
    const p = cfg.providers[id];
    const envKey = getEnvFallbackKey(id);
    const keys: SearchApiKeyPublic[] = p.keys
      .slice()
      .sort((a, b) => a.priority - b.priority)
      .map((k, idx) => {
        const activeCd = k.cooldownUntil && k.cooldownUntil > Date.now() ? k.cooldownUntil : null;
        return {
          id: k.id,
          label: k.label,
          maskedKey: maskApiKey(k.apiKey),
          hasKey: Boolean(k.apiKey.trim()),
          enabled: k.enabled,
          priority: idx,
          baseUrl: k.baseUrl || '',
          useKeygate: Boolean(k.useKeygate),
          authHeader: k.authHeader || '',
          cooldownOverrideSec: k.cooldownOverrideSec ?? null,
          lastStatus: k.lastStatus,
          lastError: k.lastError,
          lastLatencyMs: k.lastLatencyMs ?? null,
          lastTestedAt: k.lastTestedAt,
          cooldownUntil: activeCd,
          cooldownActive: Boolean(activeCd),
          requestsToday: k.requestsToday ?? 0,
          errorsToday: k.errorsToday ?? 0,
        };
      });
    providers[id] = {
      id,
      label: meta.label,
      description: meta.description,
      envVar: meta.envVar,
      envConfigured: id === 'searxng' ? Boolean(process.env.SEARXNG_BASE_URL?.trim()) : Boolean(envKey),
      requiresBaseUrl: meta.requiresBaseUrl,
      keyOptional: meta.keyOptional,
      enabled: p.enabled,
      baseUrl: p.baseUrl || meta.defaultBaseUrl,
      defaultBaseUrl: meta.defaultBaseUrl,
      useKeygate: Boolean(p.useKeygate),
      authHeader: p.authHeader || '',
      keys,
    };
  }
  return {
    providerOrder: cfg.providerOrder,
    providers,
    tuning: cfg.tuning,
    configPath: SEARCH_KEYS_PATH,
  };
}

export function updateSearchTuning(patch: Partial<SearchTuningSettings>): SearchConfigPublic {
  const cfg = loadConfig();
  const validFreshness: SearchFreshness[] = ['any', 'day', 'week', 'month', 'year'];
  if (patch.maxResults !== undefined && Number.isFinite(Number(patch.maxResults))) {
    cfg.tuning.maxResults = Math.max(3, Math.min(20, Math.round(Number(patch.maxResults))));
  }
  if (typeof patch.safeSearch === 'boolean') cfg.tuning.safeSearch = patch.safeSearch;
  if (patch.freshness && validFreshness.includes(patch.freshness)) {
    cfg.tuning.freshness = patch.freshness;
  }
  if (patch.autoFeedTopN !== undefined && Number.isFinite(Number(patch.autoFeedTopN))) {
    cfg.tuning.autoFeedTopN = Math.max(0, Math.min(10, Math.round(Number(patch.autoFeedTopN))));
  }
  saveConfig(cfg);
  return getPublicSearchConfig();
}

export function updateProviderMeta(
  providerId: SearchProviderId,
  patch: { enabled?: boolean; baseUrl?: string; useKeygate?: boolean; authHeader?: string }
): SearchConfigPublic {
  const cfg = loadConfig();
  const p = cfg.providers[providerId];
  if (typeof patch.enabled === 'boolean') p.enabled = patch.enabled;
  if (typeof patch.useKeygate === 'boolean') p.useKeygate = patch.useKeygate;
  if (typeof patch.authHeader === 'string') p.authHeader = patch.authHeader.trim().slice(0, 80);
  if (typeof patch.baseUrl === 'string') {
    const trimmed = patch.baseUrl.trim();
    if (!trimmed) {
      p.baseUrl = PROVIDER_META[providerId].defaultBaseUrl;
    } else {
      try {
        const parsed = new URL(trimmed);
        if (parsed.protocol === 'http:' || parsed.protocol === 'https:') {
          p.baseUrl = trimmed.replace(/\/+$/, '');
        }
      } catch {
        // Ignore malformed URL update
      }
    }
  }
  saveConfig(cfg);
  return getPublicSearchConfig();
}

export function reorderProviders(order: SearchProviderId[]): SearchConfigPublic {
  const cfg = loadConfig();
  const cleaned = [
    ...order.filter((id) => SEARCH_PROVIDER_ORDER.includes(id)),
    ...SEARCH_PROVIDER_ORDER.filter((id) => !order.includes(id)),
  ];
  cfg.providerOrder = cleaned;
  saveConfig(cfg);
  return getPublicSearchConfig();
}

export function addSearchKey(
  providerId: SearchProviderId,
  input: {
    label?: string;
    apiKey: string;
    baseUrl?: string;
    useKeygate?: boolean;
    authHeader?: string;
    cooldownOverrideSec?: number | null;
  }
): SearchConfigPublic {
  const cfg = loadConfig();
  const p = cfg.providers[providerId];
  const apiKey = String(input.apiKey ?? '').trim();
  const useKeygate = Boolean(input.useKeygate || p.useKeygate);
  if (!PROVIDER_META[providerId].keyOptional && !apiKey && !useKeygate) {
    throw new Error('API key value is required (or enable Use Keygate).');
  }
  const label = String(input.label ?? '').trim() || `${PROVIDER_META[providerId].label} Key ${p.keys.length + 1}`;
  p.keys.push({
    id: `sk-${crypto.randomUUID().slice(0, 8)}`,
    label: label.slice(0, 64),
    apiKey,
    baseUrl: typeof input.baseUrl === 'string' ? input.baseUrl.trim() : '',
    useKeygate: Boolean(input.useKeygate),
    authHeader: typeof input.authHeader === 'string' ? input.authHeader.trim().slice(0, 80) : '',
    enabled: true,
    priority: p.keys.length,
    cooldownOverrideSec:
      input.cooldownOverrideSec && Number(input.cooldownOverrideSec) > 0
        ? Math.max(5, Math.min(86400, Math.round(Number(input.cooldownOverrideSec))))
        : null,
    lastLatencyMs: null,
    cooldownUntil: null,
    requestsToday: 0,
    errorsToday: 0,
    usageDate: todayLocalKey(),
  });
  saveConfig(cfg);
  return getPublicSearchConfig();
}

export function updateSearchKey(
  providerId: SearchProviderId,
  keyId: string,
  patch: {
    label?: string;
    enabled?: boolean;
    apiKey?: string;
    baseUrl?: string;
    useKeygate?: boolean;
    authHeader?: string;
    cooldownOverrideSec?: number | null;
  }
): SearchConfigPublic {
  const cfg = loadConfig();
  const p = cfg.providers[providerId];
  const target = p.keys.find((k) => k.id === keyId);
  if (!target) throw new Error('Key not found.');
  if (typeof patch.label === 'string' && patch.label.trim()) {
    target.label = patch.label.trim().slice(0, 64);
  }
  if (typeof patch.enabled === 'boolean') {
    target.enabled = patch.enabled;
  }
  if (typeof patch.baseUrl === 'string') {
    const trimmed = patch.baseUrl.trim();
    if (!trimmed) {
      target.baseUrl = '';
    } else {
      try {
        const u = new URL(trimmed);
        if (u.protocol === 'http:' || u.protocol === 'https:') target.baseUrl = trimmed.replace(/\/+$/, '');
      } catch {
        // Ignore invalid override
      }
    }
  }
  if (typeof patch.useKeygate === 'boolean') target.useKeygate = patch.useKeygate;
  if (typeof patch.authHeader === 'string') target.authHeader = patch.authHeader.trim().slice(0, 80);
  if (patch.cooldownOverrideSec !== undefined) {
    target.cooldownOverrideSec =
      patch.cooldownOverrideSec === null || Number(patch.cooldownOverrideSec) <= 0
        ? null
        : Math.max(5, Math.min(86400, Math.round(Number(patch.cooldownOverrideSec))));
  }
  if (typeof patch.apiKey === 'string' && patch.apiKey.trim()) {
    target.apiKey = patch.apiKey.trim();
    target.cooldownUntil = null;
    target.lastStatus = undefined;
    target.lastError = undefined;
  }
  saveConfig(cfg);
  return getPublicSearchConfig();
}

export function clearSearchKeyCooldown(providerId: SearchProviderId, keyId: string): SearchConfigPublic {
  const cfg = loadConfig();
  const target = cfg.providers[providerId].keys.find((k) => k.id === keyId);
  if (target) {
    target.cooldownUntil = null;
    if (target.lastStatus === 'rate_limited') target.lastStatus = 'ok';
    target.lastError = undefined;
    saveConfig(cfg);
  }
  return getPublicSearchConfig();
}

export function resetAllSearchCooldowns(): SearchConfigPublic {
  const cfg = loadConfig();
  for (const id of SEARCH_PROVIDER_ORDER) {
    for (const k of cfg.providers[id].keys) {
      k.cooldownUntil = null;
      if (k.lastStatus === 'rate_limited' || k.lastStatus === 'error') k.lastStatus = 'ok';
      k.lastError = undefined;
    }
  }
  saveConfig(cfg);
  return getPublicSearchConfig();
}

export function reorderSearchKeys(providerId: SearchProviderId, orderedIds: string[]): SearchConfigPublic {
  const cfg = loadConfig();
  const p = cfg.providers[providerId];
  const byId = new Map(p.keys.map((k) => [k.id, k]));
  const next: StoredKeyRecord[] = [];
  for (const id of orderedIds) {
    const rec = byId.get(id);
    if (rec) {
      next.push(rec);
      byId.delete(id);
    }
  }
  for (const rest of byId.values()) next.push(rest);
  p.keys = next.map((k, idx) => ({ ...k, priority: idx }));
  saveConfig(cfg);
  return getPublicSearchConfig();
}

export function deleteSearchKey(providerId: SearchProviderId, keyId: string): SearchConfigPublic {
  const cfg = loadConfig();
  const p = cfg.providers[providerId];
  p.keys = p.keys.filter((k) => k.id !== keyId).map((k, idx) => ({ ...k, priority: idx }));
  saveConfig(cfg);
  return getPublicSearchConfig();
}

class ProviderHttpError extends Error {
  status: number;
  constructor(status: number, message: string) {
    super(message);
    this.status = status;
  }
}

async function executeSingleProviderSearch(
  provider: SearchProviderId,
  apiKey: string,
  baseUrl: string | undefined,
  query: string,
  maxResults: number,
  tuning: SearchTuningSettings,
  authOpts?: { useKeygate?: boolean; authHeader?: string }
): Promise<WebSearchResult[]> {
  const limit = Math.max(1, Math.min(20, Math.round(maxResults || tuning.maxResults || 8)));
  const fresh = tuning.freshness;
  const endpointRaw = (baseUrl?.trim() || PROVIDER_META[provider].defaultBaseUrl).replace(/\/+$/, '');
  const useKeygate = Boolean(authOpts?.useKeygate);
  const authHeader = authOpts?.authHeader || '';

  if (provider === 'tavily') {
    const u = new URL(endpointRaw || PROVIDER_META.tavily.defaultBaseUrl);
    const headers: Record<string, string> = { 'Content-Type': 'application/json' };
    const { effectiveKey, allowPrivate } = applyAuthCredentials({
      headers,
      url: u,
      apiKey,
      authHeader,
      useKeygate,
    });
    const body: Record<string, unknown> = {
      ...(effectiveKey && !useKeygate && !authHeader ? { api_key: effectiveKey } : {}),
      query,
      max_results: limit,
      search_depth: 'basic',
    };
    if (fresh !== 'any') body.time_range = fresh;
    const { response: res } = await safeFetch(
      u.toString(),
      {
        method: 'POST',
        headers,
        body: JSON.stringify(body),
      },
      { allowPrivate, timeoutMs: 15000 }
    );
    if (!res.ok) throw new ProviderHttpError(res.status, `Tavily HTTP ${res.status}`);
    const data = (await res.json()) as {
      results?: Array<{ title?: string; url?: string; content?: string }>;
    };
    return (data.results || []).slice(0, limit).map((r) => ({
      title: String(r.title || r.url || 'Result'),
      url: String(r.url || ''),
      snippet: String(r.content || '').slice(0, 420),
      sourceProvider: 'tavily',
    }));
  }

  if (provider === 'brave') {
    const u = new URL(endpointRaw || PROVIDER_META.brave.defaultBaseUrl);
    u.searchParams.set('q', query);
    u.searchParams.set('count', String(limit));
    u.searchParams.set('safesearch', tuning.safeSearch ? 'strict' : 'off');
    if (fresh === 'day') u.searchParams.set('freshness', 'pd');
    else if (fresh === 'week') u.searchParams.set('freshness', 'pw');
    else if (fresh === 'month') u.searchParams.set('freshness', 'pm');
    else if (fresh === 'year') u.searchParams.set('freshness', 'py');
    const headers: Record<string, string> = { Accept: 'application/json' };
    const { allowPrivate } = applyAuthCredentials({
      headers,
      url: u,
      apiKey,
      authHeader,
      useKeygate,
      defaultHeaderName: 'X-Subscription-Token',
    });
    const { response: res } = await safeFetch(
      u.toString(),
      { headers },
      { allowPrivate, timeoutMs: 15000 }
    );
    if (!res.ok) throw new ProviderHttpError(res.status, `Brave HTTP ${res.status}`);
    const data = (await res.json()) as {
      web?: { results?: Array<{ title?: string; url?: string; description?: string }> };
    };
    return (data.web?.results || []).slice(0, limit).map((r) => ({
      title: String(r.title || r.url || 'Result'),
      url: String(r.url || ''),
      snippet: String(r.description || '').replace(/<[^>]+>/g, '').slice(0, 420),
      sourceProvider: 'brave',
    }));
  }

  if (provider === 'serper') {
    const u = new URL(endpointRaw || PROVIDER_META.serper.defaultBaseUrl);
    const body: Record<string, unknown> = { q: query, num: limit };
    if (fresh === 'day') body.tbs = 'qdr:d';
    else if (fresh === 'week') body.tbs = 'qdr:w';
    else if (fresh === 'month') body.tbs = 'qdr:m';
    else if (fresh === 'year') body.tbs = 'qdr:y';
    const headers: Record<string, string> = { 'Content-Type': 'application/json' };
    const { allowPrivate } = applyAuthCredentials({
      headers,
      url: u,
      apiKey,
      authHeader,
      useKeygate,
      defaultHeaderName: 'X-API-KEY',
    });
    const { response: res } = await safeFetch(
      u.toString(),
      { method: 'POST', headers, body: JSON.stringify(body) },
      { allowPrivate, timeoutMs: 15000 }
    );
    if (!res.ok) throw new ProviderHttpError(res.status, `Serper HTTP ${res.status}`);
    const data = (await res.json()) as {
      organic?: Array<{ title?: string; link?: string; snippet?: string }>;
    };
    return (data.organic || []).slice(0, limit).map((r) => ({
      title: String(r.title || r.link || 'Result'),
      url: String(r.link || ''),
      snippet: String(r.snippet || '').slice(0, 420),
      sourceProvider: 'serper',
    }));
  }

  if (provider === 'exa') {
    const u = new URL(endpointRaw || PROVIDER_META.exa.defaultBaseUrl);
    const body: Record<string, unknown> = {
      query,
      numResults: limit,
      contents: { text: { maxCharacters: 420 } },
    };
    if (fresh !== 'any') {
      const days = fresh === 'day' ? 1 : fresh === 'week' ? 7 : fresh === 'month' ? 30 : 365;
      body.startPublishedDate = new Date(Date.now() - days * 86_400_000).toISOString();
    }
    const headers: Record<string, string> = { 'Content-Type': 'application/json' };
    const { allowPrivate } = applyAuthCredentials({
      headers,
      url: u,
      apiKey,
      authHeader,
      useKeygate,
      defaultHeaderName: 'x-api-key',
    });
    const { response: res } = await safeFetch(
      u.toString(),
      { method: 'POST', headers, body: JSON.stringify(body) },
      { allowPrivate, timeoutMs: 15000 }
    );
    if (!res.ok) throw new ProviderHttpError(res.status, `Exa HTTP ${res.status}`);
    const data = (await res.json()) as {
      results?: Array<{ title?: string; url?: string; text?: string; highlights?: string[] }>;
    };
    return (data.results || []).slice(0, limit).map((r) => ({
      title: String(r.title || r.url || 'Result'),
      url: String(r.url || ''),
      snippet: String(r.highlights?.[0] || r.text || '').slice(0, 420),
      sourceProvider: 'exa',
    }));
  }

  if (provider === 'perplexity') {
    const u = new URL(endpointRaw || PROVIDER_META.perplexity.defaultBaseUrl);
    const body: Record<string, unknown> = {
      model: 'sonar',
      messages: [
        {
          role: 'system',
          content: 'Provide concise factual findings with exact sources relevant to the search query.',
        },
        { role: 'user', content: query },
      ],
    };
    if (fresh !== 'any') body.search_recency_filter = fresh;
    const headers: Record<string, string> = { 'Content-Type': 'application/json' };
    const { allowPrivate } = applyAuthCredentials({
      headers,
      url: u,
      apiKey,
      authHeader,
      useKeygate,
      defaultHeaderName: 'Authorization',
      defaultHeaderPrefix: 'Bearer ',
    });
    const { response: res } = await safeFetch(
      u.toString(),
      { method: 'POST', headers, body: JSON.stringify(body) },
      { allowPrivate, timeoutMs: 25000 }
    );
    if (!res.ok) throw new ProviderHttpError(res.status, `Perplexity HTTP ${res.status}`);
    const data = (await res.json()) as {
      choices?: Array<{ message?: { content?: string } }>;
      citations?: string[];
      search_results?: Array<{ title?: string; url?: string; snippet?: string }>;
    };
    if (Array.isArray(data.search_results) && data.search_results.length > 0) {
      return data.search_results.slice(0, limit).map((r) => ({
        title: String(r.title || r.url || 'Perplexity Source'),
        url: String(r.url || ''),
        snippet: String(r.snippet || '').slice(0, 420),
        sourceProvider: 'perplexity',
      }));
    }
    const answer = String(data.choices?.[0]?.message?.content || '').trim();
    const cites = Array.isArray(data.citations) ? data.citations : [];
    const results: WebSearchResult[] = [];
    if (cites.length > 0) {
      cites.slice(0, limit).forEach((cUrl, idx) => {
        let hostLabel = cUrl;
        try {
          hostLabel = new URL(cUrl).hostname;
        } catch {
          hostLabel = cUrl.slice(0, 60);
        }
        results.push({
          title: idx === 0 ? `Perplexity Summary (${hostLabel})` : hostLabel,
          url: cUrl,
          snippet: idx === 0 ? answer.slice(0, 420) : `Cited source for "${query}".`,
          sourceProvider: 'perplexity',
        });
      });
    } else if (answer) {
      results.push({
        title: `Perplexity Sonar: ${query}`,
        url: '',
        snippet: answer.slice(0, 500),
        sourceProvider: 'perplexity',
      });
    }
    return results;
  }

  // SearXNG custom self-hosted instance
  const root = (baseUrl || process.env.SEARXNG_BASE_URL || '').trim().replace(/\/+$/, '');
  if (!root) throw new ProviderHttpError(400, 'SearXNG base URL is not configured.');
  const safeBase = await assertSafeUrl(root, { allowPrivate: true });
  const searchUrl = safeBase.pathname.endsWith('/search') ? new URL(safeBase.toString()) : new URL('/search', safeBase);
  searchUrl.searchParams.set('q', query);
  searchUrl.searchParams.set('format', 'json');
  searchUrl.searchParams.set('safesearch', tuning.safeSearch ? '2' : '0');
  if (fresh === 'day' || fresh === 'week' || fresh === 'month' || fresh === 'year') {
    searchUrl.searchParams.set('time_range', fresh);
  }

  const headers: Record<string, string> = { Accept: 'application/json' };
  applyAuthCredentials({
    headers,
    url: searchUrl,
    apiKey,
    authHeader,
    useKeygate,
    defaultHeaderName: 'Authorization',
    defaultHeaderPrefix: 'Bearer ',
  });

  const { response: res } = await safeFetch(
    searchUrl.toString(),
    { headers },
    { allowPrivate: true, timeoutMs: 15000 }
  );
  if (!res.ok) throw new ProviderHttpError(res.status, `SearXNG HTTP ${res.status}`);
  const data = (await res.json()) as {
    results?: Array<{ title?: string; url?: string; content?: string }>;
  };
  return (data.results || []).slice(0, limit).map((r) => ({
    title: String(r.title || r.url || 'Result'),
    url: String(r.url || ''),
    snippet: String(r.content || '').slice(0, 420),
    sourceProvider: 'searxng',
  }));
}

export async function runMultiSearch(options: {
  query: string;
  provider?: SearchProviderId;
  maxResults?: number;
}): Promise<WebSearchResponse> {
  const query = options.query.trim();
  if (!query) throw new Error('Search query is required.');
  const cfg = loadConfig();
  const maxResults = options.maxResults ?? cfg.tuning.maxResults;
  const today = todayLocalKey();

  const baseOrder = cfg.providerOrder.filter((id) => cfg.providers[id].enabled);
  const orderedProviders: SearchProviderId[] =
    options.provider && SEARCH_PROVIDER_ORDER.includes(options.provider)
      ? [options.provider, ...baseOrder.filter((id) => id !== options.provider)]
      : baseOrder;

  const attempts: WebSearchResponse['attempts'] = [];
  let configDirty = false;
  let usedFirstProvider = true;

  for (const provId of orderedProviders) {
    const provCfg = cfg.providers[provId];
    const now = Date.now();
    const candidates: Array<{ id: string | null; label: string; apiKey: string; rec?: StoredKeyRecord }> = [];

    const gw = loadGatewayConfig();
    const gwKey = getEffectiveGatewayKey(gw);
    const enabledKeys = provCfg.keys
      .slice()
      .sort((a, b) => a.priority - b.priority)
      .filter(
        (k) =>
          k.enabled &&
          (PROVIDER_META[provId].keyOptional ||
            k.apiKey.trim() ||
            ((k.useKeygate || provCfg.useKeygate || gw.enabled) && gwKey))
      );

    const nonCooling = enabledKeys.filter((k) => !k.cooldownUntil || k.cooldownUntil <= now);
    const orderedKeys = nonCooling.length > 0 ? nonCooling : enabledKeys;
    for (const k of orderedKeys) {
      candidates.push({ id: k.id, label: k.label, apiKey: k.apiKey, rec: k });
    }

    const envKey = getEnvFallbackKey(provId);
    if (envKey && !candidates.some((c) => c.apiKey === envKey)) {
      candidates.push({ id: null, label: `${PROVIDER_META[provId].envVar} (env)`, apiKey: envKey });
    }

    if (candidates.length === 0 && (provCfg.useKeygate || gw.enabled) && gwKey) {
      candidates.push({ id: null, label: 'Keygate Master Key', apiKey: '' });
    }

    if (
      provId === 'searxng' &&
      candidates.length === 0 &&
      (provCfg.baseUrl?.trim() || process.env.SEARXNG_BASE_URL?.trim())
    ) {
      candidates.push({ id: null, label: 'Self-hosted SearXNG (no key)', apiKey: '' });
    }

    if (candidates.length === 0) {
      usedFirstProvider = false;
      continue;
    }

    for (const cand of candidates) {
      const start = Date.now();
      try {
        const results = await executeSingleProviderSearch(
          provId,
          cand.apiKey,
          cand.rec?.baseUrl?.trim() || provCfg.baseUrl,
          query,
          maxResults,
          cfg.tuning,
          {
            useKeygate: Boolean(cand.rec?.useKeygate || provCfg.useKeygate),
            authHeader: cand.rec?.authHeader?.trim() || provCfg.authHeader || '',
          }
        );
        const latencyMs = Date.now() - start;
        if (cand.rec) {
          cand.rec.usageDate = today;
          cand.rec.requestsToday = (cand.rec.requestsToday || 0) + 1;
          cand.rec.lastLatencyMs = latencyMs;
          cand.rec.lastStatus = 'ok';
          cand.rec.lastError = undefined;
          cand.rec.lastTestedAt = new Date().toISOString();
          cand.rec.cooldownUntil = null;
          configDirty = true;
        }
        attempts.push({ provider: provId, keyLabel: cand.label, status: 'ok' });
        if (configDirty) saveConfig(cfg);
        return {
          query,
          results,
          usedProvider: provId,
          usedKeyLabel: cand.label,
          fallbackTriggered: !usedFirstProvider || attempts.length > 1,
          attempts,
        };
      } catch (err) {
        const latencyMs = Date.now() - start;
        const httpStatus = err instanceof ProviderHttpError ? err.status : 0;
        const msg = err instanceof Error ? err.message : 'Search request failed.';
        if (cand.rec) {
          cand.rec.usageDate = today;
          cand.rec.requestsToday = (cand.rec.requestsToday || 0) + 1;
          cand.rec.errorsToday = (cand.rec.errorsToday || 0) + 1;
          cand.rec.lastLatencyMs = latencyMs;
          cand.rec.lastTestedAt = new Date().toISOString();
          cand.rec.lastError = msg.slice(0, 140);
          if (httpStatus === 429) {
            cand.rec.lastStatus = 'rate_limited';
            const cdSec = cand.rec.cooldownOverrideSec || 60;
            cand.rec.cooldownUntil = Date.now() + cdSec * 1000;
          } else if (httpStatus === 401 || httpStatus === 403) {
            cand.rec.lastStatus = 'auth_error';
          } else {
            cand.rec.lastStatus = 'error';
          }
          configDirty = true;
        }
        attempts.push({
          provider: provId,
          keyLabel: cand.label,
          status: httpStatus === 429 ? 'rate_limited' : httpStatus === 401 || httpStatus === 403 ? 'auth_error' : 'error',
          error: msg.slice(0, 140),
        });
      }
    }
    usedFirstProvider = false;
  }

  if (configDirty) saveConfig(cfg);
  const lastErr = attempts[attempts.length - 1]?.error;
  throw new Error(
    attempts.length === 0
      ? 'No search API keys configured. Open Settings → Search APIs to add one or more keys.'
      : `All configured search providers failed (${attempts.length} attempt${attempts.length === 1 ? '' : 's'}). Last error: ${lastErr || 'unknown error'}`
  );
}

export async function testSavedSearchKey(
  providerId: SearchProviderId,
  keyId: string
): Promise<{ ok: boolean; status: string; resultCount: number; error?: string; latencyMs: number; config: SearchConfigPublic }> {
  const cfg = loadConfig();
  const provCfg = cfg.providers[providerId];
  const rec = provCfg.keys.find((k) => k.id === keyId);
  if (!rec) throw new Error('Key not found.');
  const today = todayLocalKey();

  const start = Date.now();
  try {
    const results = await executeSingleProviderSearch(
      providerId,
      rec.apiKey,
      rec.baseUrl?.trim() || provCfg.baseUrl,
      'Walla Walla Washington',
      3,
      cfg.tuning,
      {
        useKeygate: Boolean(rec.useKeygate || provCfg.useKeygate),
        authHeader: rec.authHeader?.trim() || provCfg.authHeader || '',
      }
    );
    const latencyMs = Date.now() - start;
    rec.usageDate = today;
    rec.requestsToday = (rec.requestsToday || 0) + 1;
    rec.lastLatencyMs = latencyMs;
    rec.lastStatus = 'ok';
    rec.lastError = undefined;
    rec.lastTestedAt = new Date().toISOString();
    rec.cooldownUntil = null;
    saveConfig(cfg);
    return {
      ok: true,
      status: 'ok',
      resultCount: results.length,
      latencyMs,
      config: getPublicSearchConfig(),
    };
  } catch (err) {
    const latencyMs = Date.now() - start;
    const httpStatus = err instanceof ProviderHttpError ? err.status : 0;
    const msg = err instanceof Error ? err.message : 'Test failed.';
    rec.usageDate = today;
    rec.requestsToday = (rec.requestsToday || 0) + 1;
    rec.errorsToday = (rec.errorsToday || 0) + 1;
    rec.lastLatencyMs = latencyMs;
    rec.lastTestedAt = new Date().toISOString();
    rec.lastError = msg.slice(0, 140);
    rec.lastStatus = httpStatus === 429 ? 'rate_limited' : httpStatus === 401 || httpStatus === 403 ? 'auth_error' : 'error';
    saveConfig(cfg);
    return {
      ok: false,
      status: rec.lastStatus,
      resultCount: 0,
      error: msg,
      latencyMs,
      config: getPublicSearchConfig(),
    };
  }
}
