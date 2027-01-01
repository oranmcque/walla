import * as cheerio from 'cheerio';
import crypto from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';
import type {
  NewsArticle,
  NewsFeedFetchSummary,
  NewsFeedPublic,
  NewsFeedStatus,
  NewsFeedType,
  NewsWallArticlesResponse,
  NewsWallConfigPublic,
  NewsWallLayoutMode,
  NewsWallSettings,
} from '../src/types';
import { applyAuthCredentials, loadGatewayConfig } from './gatewayConfig';
import { readResponseTextCapped, safeFetch } from './urlSafety';

export const NEWS_CONFIG_PATH = path.resolve(process.env.NEWS_CONFIG_PATH || './data/news_feeds.json');

interface StoredNewsFeed {
  id: string;
  name: string;
  type: NewsFeedType;
  enabled: boolean;
  priority: number;
  endpointUrl: string;
  useKeygate?: boolean;
  authHeader?: string;
  apiKey: string;
  query: string;
  category: string;
  country: string;
  language: string;
  limit: number;
  refreshIntervalMin: number;
  detailLevel: 1 | 2 | 3;
  priorityWeight: number;
  status: NewsFeedStatus;
  lastError?: string;
  lastFetchedAt: string | null;
  lastLatencyMs: number | null;
  articleCount: number;
  requestsToday: number;
  usageDate: string;
}

interface StoredNewsConfig {
  feeds: StoredNewsFeed[];
  wallSettings: NewsWallSettings;
}

const DEFAULT_WALL_SETTINGS: NewsWallSettings = {
  autoRefreshEnabled: true,
  layoutMode: 'grid',
  defaultDetailLevel: 2,
};

const feedCache = new Map<string, { articles: NewsArticle[]; fetchedAtMs: number }>();

function localDateKey(): string {
  const d = new Date();
  return `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, '0')}-${String(d.getDate()).padStart(2, '0')}`;
}

function maskSecret(secret: string): string {
  const s = secret.trim();
  if (!s) return '(no key)';
  if (s.length <= 8) return '••••' + s.slice(-2);
  return `${s.slice(0, 4)}••••${s.slice(-4)}`;
}

function clampInt(val: unknown, min: number, max: number, fallback: number): number {
  const n = Math.round(Number(val));
  if (!Number.isFinite(n)) return fallback;
  return Math.max(min, Math.min(max, n));
}

function sanitizeHttpUrl(raw: string): string {
  const t = raw.trim();
  if (!t) return '';
  try {
    const u = new URL(t);
    return u.protocol === 'http:' || u.protocol === 'https:' ? u.toString() : '';
  } catch {
    return '';
  }
}

function defaultFeeds(): StoredNewsFeed[] {
  const today = localDateKey();
  return [
    {
      id: 'feed-thenewsapi',
      name: 'TheNewsAPI.com',
      type: 'thenewsapi',
      enabled: true,
      priority: 0,
      endpointUrl: 'https://api.thenewsapi.com/v1/news/top',
      apiKey: '',
      query: '',
      category: 'general',
      country: 'us',
      language: 'en',
      limit: 10,
      refreshIntervalMin: 15,
      detailLevel: 2,
      priorityWeight: 9,
      status: 'untested',
      lastFetchedAt: null,
      lastLatencyMs: null,
      articleCount: 0,
      requestsToday: 0,
      usageDate: today,
    },
    {
      id: 'feed-newsapi-org',
      name: 'NewsAPI.org',
      type: 'newsapi_org',
      enabled: true,
      priority: 1,
      endpointUrl: 'https://newsapi.org/v2/top-headlines',
      apiKey: '',
      query: '',
      category: 'general',
      country: 'us',
      language: 'en',
      limit: 12,
      refreshIntervalMin: 15,
      detailLevel: 2,
      priorityWeight: 8,
      status: 'untested',
      lastFetchedAt: null,
      lastLatencyMs: null,
      articleCount: 0,
      requestsToday: 0,
      usageDate: today,
    },
    {
      id: 'feed-bbc-world',
      name: 'BBC World RSS',
      type: 'rss',
      enabled: true,
      priority: 2,
      endpointUrl: 'https://feeds.bbci.co.uk/news/world/rss.xml',
      apiKey: '',
      query: '',
      category: 'world',
      country: '',
      language: 'en',
      limit: 10,
      refreshIntervalMin: 20,
      detailLevel: 2,
      priorityWeight: 6,
      status: 'untested',
      lastFetchedAt: null,
      lastLatencyMs: null,
      articleCount: 0,
      requestsToday: 0,
      usageDate: today,
    },
    {
      id: 'feed-hn-rss',
      name: 'Hacker News RSS',
      type: 'rss',
      enabled: true,
      priority: 3,
      endpointUrl: 'https://news.ycombinator.com/rss',
      apiKey: '',
      query: '',
      category: 'tech',
      country: '',
      language: 'en',
      limit: 8,
      refreshIntervalMin: 20,
      detailLevel: 1,
      priorityWeight: 5,
      status: 'untested',
      lastFetchedAt: null,
      lastLatencyMs: null,
      articleCount: 0,
      requestsToday: 0,
      usageDate: today,
    },
  ];
}

function getEnvKeyForType(type: NewsFeedType): string {
  if (type === 'newsapi_org') return (process.env.NEWSAPI_ORG_API_KEY || '').trim();
  if (type === 'thenewsapi') {
    return (process.env.THENEWSAPI_API_KEY || process.env.NEWSAPI_COM_API_KEY || '').trim();
  }
  return '';
}

function normalizeFeed(raw: Partial<StoredNewsFeed>, idx: number): StoredNewsFeed {
  const today = localDateKey();
  const type: NewsFeedType =
    raw.type === 'newsapi_org' || raw.type === 'thenewsapi' || raw.type === 'rss' || raw.type === 'custom_json'
      ? raw.type
      : 'rss';
  const detailRaw = Number(raw.detailLevel ?? 2);
  const detailLevel: 1 | 2 | 3 = detailRaw === 1 ? 1 : detailRaw === 3 ? 3 : 2;
  const usageDate = typeof raw.usageDate === 'string' && raw.usageDate ? raw.usageDate : today;
  const requestsToday = usageDate === today ? clampInt(raw.requestsToday, 0, 1_000_000, 0) : 0;

  return {
    id: typeof raw.id === 'string' && raw.id.trim() ? raw.id.trim() : `feed-${crypto.randomUUID().slice(0, 8)}`,
    name: typeof raw.name === 'string' && raw.name.trim() ? raw.name.trim().slice(0, 64) : 'Untitled Feed',
    type,
    enabled: typeof raw.enabled === 'boolean' ? raw.enabled : true,
    priority: Number.isFinite(Number(raw.priority)) ? Number(raw.priority) : idx,
    endpointUrl:
      typeof raw.endpointUrl === 'string' && raw.endpointUrl.trim()
        ? raw.endpointUrl.trim()
        : type === 'newsapi_org'
        ? 'https://newsapi.org/v2/top-headlines'
        : type === 'thenewsapi'
        ? 'https://api.thenewsapi.com/v1/news/top'
        : '',
    useKeygate: Boolean(raw.useKeygate),
    authHeader: typeof raw.authHeader === 'string' ? raw.authHeader.trim().slice(0, 80) : '',
    apiKey: typeof raw.apiKey === 'string' ? raw.apiKey.trim() : '',
    query: typeof raw.query === 'string' ? raw.query.trim().slice(0, 180) : '',
    category: typeof raw.category === 'string' ? raw.category.trim().toLowerCase().slice(0, 40) : 'general',
    country: typeof raw.country === 'string' ? raw.country.trim().toLowerCase().slice(0, 8) : '',
    language: typeof raw.language === 'string' ? raw.language.trim().toLowerCase().slice(0, 8) : 'en',
    limit: clampInt(raw.limit, 3, 30, 10),
    refreshIntervalMin: clampInt(raw.refreshIntervalMin, 5, 120, 15),
    detailLevel,
    priorityWeight: clampInt(raw.priorityWeight, 1, 10, 7),
    status:
      raw.status === 'ok' ||
      raw.status === 'auth_error' ||
      raw.status === 'rate_limited' ||
      raw.status === 'error'
        ? raw.status
        : 'untested',
    lastError: typeof raw.lastError === 'string' ? raw.lastError : undefined,
    lastFetchedAt: typeof raw.lastFetchedAt === 'string' ? raw.lastFetchedAt : null,
    lastLatencyMs:
      raw.lastLatencyMs !== null && raw.lastLatencyMs !== undefined && Number.isFinite(Number(raw.lastLatencyMs))
        ? Math.max(0, Math.round(Number(raw.lastLatencyMs)))
        : null,
    articleCount: clampInt(raw.articleCount, 0, 500, 0),
    requestsToday,
    usageDate: today,
  };
}

export function loadNewsConfig(): StoredNewsConfig {
  try {
    if (fs.existsSync(NEWS_CONFIG_PATH)) {
      const raw = JSON.parse(fs.readFileSync(NEWS_CONFIG_PATH, 'utf8')) as Partial<StoredNewsConfig>;
      const feeds = Array.isArray(raw.feeds)
        ? raw.feeds.map((f, idx) => normalizeFeed(f, idx)).sort((a, b) => a.priority - b.priority)
        : defaultFeeds();
      const layoutMode: NewsWallLayoutMode =
        raw.wallSettings?.layoutMode === 'columns' || raw.wallSettings?.layoutMode === 'compact'
          ? raw.wallSettings.layoutMode
          : 'grid';
      const defDetail = Number(raw.wallSettings?.defaultDetailLevel ?? 2);
      const wallSettings: NewsWallSettings = {
        autoRefreshEnabled:
          typeof raw.wallSettings?.autoRefreshEnabled === 'boolean'
            ? raw.wallSettings.autoRefreshEnabled
            : DEFAULT_WALL_SETTINGS.autoRefreshEnabled,
        layoutMode,
        defaultDetailLevel: defDetail === 1 ? 1 : defDetail === 3 ? 3 : 2,
      };
      return { feeds, wallSettings };
    }
  } catch {
    // Fall through to defaults
  }
  return { feeds: defaultFeeds(), wallSettings: { ...DEFAULT_WALL_SETTINGS } };
}

function saveNewsConfig(cfg: StoredNewsConfig): void {
  const dir = path.dirname(NEWS_CONFIG_PATH);
  fs.mkdirSync(dir, { recursive: true });
  const tmp = `${NEWS_CONFIG_PATH}.${crypto.randomUUID()}.tmp`;
  fs.writeFileSync(tmp, JSON.stringify(cfg, null, 2), { mode: 0o600 });
  fs.renameSync(tmp, NEWS_CONFIG_PATH);
  try {
    fs.chmodSync(NEWS_CONFIG_PATH, 0o600);
  } catch {
    // Ignore on filesystems without chmod
  }
}

function toPublicFeed(f: StoredNewsFeed): NewsFeedPublic {
  const effectiveKey = f.apiKey || getEnvKeyForType(f.type);
  const defaultEndpointUrl =
    f.type === 'newsapi_org'
      ? 'https://newsapi.org/v2/top-headlines'
      : f.type === 'thenewsapi'
      ? 'https://api.thenewsapi.com/v1/news/top'
      : '';
  return {
    id: f.id,
    name: f.name,
    type: f.type,
    enabled: f.enabled,
    priority: f.priority,
    endpointUrl: f.endpointUrl || defaultEndpointUrl,
    defaultEndpointUrl,
    useKeygate: Boolean(f.useKeygate),
    authHeader: f.authHeader || '',
    maskedKey: effectiveKey ? maskSecret(effectiveKey) : f.useKeygate ? '(Keygate)' : f.type === 'rss' ? '(public RSS)' : '(no key)',
    hasKey: Boolean(effectiveKey),
    isEnvFallback: !f.apiKey && Boolean(getEnvKeyForType(f.type)),
    query: f.query,
    category: f.category,
    country: f.country,
    language: f.language,
    limit: f.limit,
    refreshIntervalMin: f.refreshIntervalMin,
    detailLevel: f.detailLevel,
    priorityWeight: f.priorityWeight,
    status: f.status,
    lastError: f.lastError,
    lastFetchedAt: f.lastFetchedAt,
    lastLatencyMs: f.lastLatencyMs,
    articleCount: f.articleCount,
    requestsToday: f.requestsToday,
  };
}

export function getPublicNewsConfig(): NewsWallConfigPublic {
  const cfg = loadNewsConfig();
  return {
    configPath: NEWS_CONFIG_PATH,
    feeds: cfg.feeds.map(toPublicFeed),
    wallSettings: cfg.wallSettings,
  };
}

export function updateNewsWallSettings(patch: Partial<NewsWallSettings>): NewsWallConfigPublic {
  const cfg = loadNewsConfig();
  if (typeof patch.autoRefreshEnabled === 'boolean') {
    cfg.wallSettings.autoRefreshEnabled = patch.autoRefreshEnabled;
  }
  if (patch.layoutMode === 'grid' || patch.layoutMode === 'columns' || patch.layoutMode === 'compact') {
    cfg.wallSettings.layoutMode = patch.layoutMode;
  }
  if (patch.defaultDetailLevel !== undefined) {
    const d = Number(patch.defaultDetailLevel);
    cfg.wallSettings.defaultDetailLevel = d === 1 ? 1 : d === 3 ? 3 : 2;
  }
  saveNewsConfig(cfg);
  return getPublicNewsConfig();
}

export function addNewsFeed(input: Partial<StoredNewsFeed>): NewsWallConfigPublic {
  const cfg = loadNewsConfig();
  const type: NewsFeedType =
    input.type === 'newsapi_org' ||
    input.type === 'thenewsapi' ||
    input.type === 'rss' ||
    input.type === 'custom_json'
      ? input.type
      : 'rss';

  if ((type === 'rss' || type === 'custom_json') && !sanitizeHttpUrl(String(input.endpointUrl || ''))) {
    throw new Error('A valid http:// or https:// feed URL is required for RSS and Custom JSON feeds.');
  }

  const next = normalizeFeed(
    {
      ...input,
      id: `feed-${crypto.randomUUID().slice(0, 8)}`,
      type,
      priority: cfg.feeds.length,
    },
    cfg.feeds.length
  );
  cfg.feeds.push(next);
  saveNewsConfig(cfg);
  return getPublicNewsConfig();
}

export function updateNewsFeed(feedId: string, patch: Partial<StoredNewsFeed>): NewsWallConfigPublic {
  const cfg = loadNewsConfig();
  const idx = cfg.feeds.findIndex((f) => f.id === feedId);
  if (idx === -1) throw new Error('News feed not found.');
  const current = cfg.feeds[idx];

  const nextEndpoint =
    patch.endpointUrl !== undefined ? patch.endpointUrl.trim() : current.endpointUrl;
  const nextType =
    patch.type === 'newsapi_org' ||
    patch.type === 'thenewsapi' ||
    patch.type === 'rss' ||
    patch.type === 'custom_json'
      ? patch.type
      : current.type;

  if ((nextType === 'rss' || nextType === 'custom_json') && !sanitizeHttpUrl(nextEndpoint)) {
    throw new Error('Feed URL must be a valid http:// or https:// URL.');
  }

  const updated = normalizeFeed(
    {
      ...current,
      ...patch,
      id: current.id,
      type: nextType,
      endpointUrl: nextEndpoint,
      apiKey: patch.apiKey !== undefined ? String(patch.apiKey).trim() : current.apiKey,
      priority: current.priority,
    },
    idx
  );

  // Invalidate cache if query/source/endpoint/limit/key changed
  const sourceChanged =
    updated.endpointUrl !== current.endpointUrl ||
    updated.useKeygate !== current.useKeygate ||
    updated.authHeader !== current.authHeader ||
    updated.query !== current.query ||
    updated.category !== current.category ||
    updated.country !== current.country ||
    updated.language !== current.language ||
    updated.limit !== current.limit ||
    updated.apiKey !== current.apiKey ||
    updated.type !== current.type;
  if (sourceChanged) {
    feedCache.delete(feedId);
  }

  cfg.feeds[idx] = updated;
  saveNewsConfig(cfg);
  return getPublicNewsConfig();
}

export function reorderNewsFeeds(orderedIds: string[]): NewsWallConfigPublic {
  const cfg = loadNewsConfig();
  const map = new Map(cfg.feeds.map((f) => [f.id, f]));
  const reordered: StoredNewsFeed[] = [];
  for (const id of orderedIds) {
    const f = map.get(id);
    if (f) {
      reordered.push(f);
      map.delete(id);
    }
  }
  for (const rest of map.values()) reordered.push(rest);
  reordered.forEach((f, idx) => {
    f.priority = idx;
  });
  cfg.feeds = reordered;
  saveNewsConfig(cfg);
  return getPublicNewsConfig();
}

export function deleteNewsFeed(feedId: string): NewsWallConfigPublic {
  const cfg = loadNewsConfig();
  cfg.feeds = cfg.feeds.filter((f) => f.id !== feedId);
  cfg.feeds.forEach((f, idx) => {
    f.priority = idx;
  });
  feedCache.delete(feedId);
  saveNewsConfig(cfg);
  return getPublicNewsConfig();
}

export function revealNewsFeedKey(feedId: string): { apiKey: string; name: string } {
  const cfg = loadNewsConfig();
  const feed = cfg.feeds.find((f) => f.id === feedId);
  if (!feed) throw new Error('News feed not found.');
  return { apiKey: feed.apiKey || getEnvKeyForType(feed.type), name: feed.name };
}

function stableArticleId(feedId: string, url: string, title: string): string {
  return crypto.createHash('sha1').update(`${feedId}|${url}|${title}`).digest('hex').slice(0, 12);
}

function stripHtmlTags(raw: string): string {
  if (!raw) return '';
  return raw
    .replace(/<!\[CDATA\[([\s\S]*?)\]\]>/g, '$1')
    .replace(/<[^>]+>/g, ' ')
    .replace(/&nbsp;/gi, ' ')
    .replace(/&amp;/gi, '&')
    .replace(/&lt;/gi, '<')
    .replace(/&gt;/gi, '>')
    .replace(/&quot;/gi, '"')
    .replace(/&#39;/gi, "'")
    .replace(/\s+/g, ' ')
    .trim();
}

function classifyHttpStatus(status: number, bodyText: string): NewsFeedStatus {
  if (status === 401 || status === 403 || /apiKeyInvalid|apiKeyDisabled|invalid_api_token/i.test(bodyText)) {
    return 'auth_error';
  }
  if (status === 429 || /rateLimited|usage_limit/i.test(bodyText)) {
    return 'rate_limited';
  }
  return 'error';
}

async function fetchFromNewsApiOrg(feed: StoredNewsFeed, apiKey: string): Promise<NewsArticle[]> {
  const gw = loadGatewayConfig();
  const useEverything = Boolean(feed.query.trim());
  const defaultBase = useEverything
    ? 'https://newsapi.org/v2/everything'
    : 'https://newsapi.org/v2/top-headlines';
  const configured = sanitizeHttpUrl(feed.endpointUrl || '');
  const baseStr =
    configured && !(useEverything && configured === 'https://newsapi.org/v2/top-headlines')
      ? configured
      : defaultBase;
  const url = new URL(baseStr);
  if (useEverything) {
    url.searchParams.set('q', feed.query.trim());
    if (feed.language) url.searchParams.set('language', feed.language);
    url.searchParams.set('sortBy', 'publishedAt');
  } else {
    if (feed.country) url.searchParams.set('country', feed.country);
    if (feed.category && feed.category !== 'all' && feed.category !== 'investigation') {
      url.searchParams.set('category', feed.category);
    }
  }
  url.searchParams.set('pageSize', String(feed.limit));

  const headers: Record<string, string> = {
    'User-Agent': 'WallaWallaResearch/1.0',
    Accept: 'application/json',
  };
  const { effectiveKey, allowPrivate } = applyAuthCredentials({
    headers,
    url,
    apiKey,
    authHeader: feed.authHeader,
    useKeygate: feed.useKeygate,
    defaultHeaderName: 'X-Api-Key',
  });
  if (!effectiveKey && !gw.enabled && !feed.useKeygate) {
    throw new Error('NewsAPI.org API key is missing (or enable Use Keygate).');
  }

  const { response } = await safeFetch(
    url.toString(),
    { headers },
    { timeoutMs: 12000, allowPrivate: allowPrivate || Boolean(feed.useKeygate) }
  );
  const text = await readResponseTextCapped(response, 2 * 1024 * 1024);
  if (!response.ok) {
    const errObj = (() => {
      try {
        return JSON.parse(text) as { message?: string };
      } catch {
        return null;
      }
    })();
    const err = new Error(errObj?.message || `NewsAPI.org HTTP ${response.status}`);
    (err as Error & { feedStatus?: NewsFeedStatus }).feedStatus = classifyHttpStatus(response.status, text);
    throw err;
  }
  const data = JSON.parse(text) as {
    status?: string;
    message?: string;
    articles?: Array<{
      title?: string;
      description?: string;
      content?: string;
      url?: string;
      urlToImage?: string;
      author?: string;
      publishedAt?: string;
      source?: { name?: string };
    }>;
  };
  if (data.status === 'error') {
    throw new Error(data.message || 'NewsAPI.org returned an error.');
  }
  return (data.articles || [])
    .filter((a) => a.title && a.title !== '[Removed]' && a.url)
    .slice(0, feed.limit)
    .map((a) => {
      const cleanUrl = sanitizeHttpUrl(a.url || '');
      const title = stripHtmlTags(a.title || '');
      return {
        id: stableArticleId(feed.id, cleanUrl, title),
        feedId: feed.id,
        feedName: feed.name,
        feedType: feed.type,
        title,
        description: stripHtmlTags(a.description || ''),
        content: stripHtmlTags(a.content || a.description || ''),
        url: cleanUrl,
        imageUrl: sanitizeHttpUrl(a.urlToImage || ''),
        sourceName: a.source?.name || feed.name,
        author: a.author || '',
        publishedAt: a.publishedAt || new Date().toISOString(),
        category: feed.category || 'general',
        language: feed.language || 'en',
        priorityWeight: feed.priorityWeight,
      };
    });
}

async function fetchFromTheNewsApi(feed: StoredNewsFeed, apiKey: string): Promise<NewsArticle[]> {
  const gw = loadGatewayConfig();
  const hasQuery = Boolean(feed.query.trim());
  const defaultBase = hasQuery
    ? 'https://api.thenewsapi.com/v1/news/all'
    : 'https://api.thenewsapi.com/v1/news/top';
  const configured = sanitizeHttpUrl(feed.endpointUrl || '');
  const baseUrl =
    configured && !(hasQuery && configured === 'https://api.thenewsapi.com/v1/news/top')
      ? configured
      : defaultBase;
  const url = new URL(baseUrl);
  if (feed.language) url.searchParams.set('language', feed.language);
  if (feed.country && !hasQuery) url.searchParams.set('locale', feed.country);
  if (hasQuery) url.searchParams.set('search', feed.query.trim());
  if (feed.category && feed.category !== 'all' && feed.category !== 'investigation') {
    url.searchParams.set('categories', feed.category);
  }
  url.searchParams.set('limit', String(Math.min(feed.limit, 25)));

  const headers: Record<string, string> = {
    'User-Agent': 'WallaWallaResearch/1.0',
    Accept: 'application/json',
  };
  const { effectiveKey, allowPrivate } = applyAuthCredentials({
    headers,
    url,
    apiKey,
    authHeader: feed.authHeader,
    useKeygate: feed.useKeygate,
    defaultQueryParam: 'api_token',
  });
  if (!effectiveKey && !gw.enabled && !feed.useKeygate) {
    throw new Error('TheNewsAPI.com API token is missing (or enable Use Keygate).');
  }

  const { response } = await safeFetch(
    url.toString(),
    { headers },
    { timeoutMs: 12000, allowPrivate: allowPrivate || Boolean(feed.useKeygate) }
  );
  const text = await readResponseTextCapped(response, 2 * 1024 * 1024);
  if (!response.ok) {
    const errObj = (() => {
      try {
        return JSON.parse(text) as { error?: { message?: string }; message?: string };
      } catch {
        return null;
      }
    })();
    const err = new Error(
      errObj?.error?.message || errObj?.message || `TheNewsAPI.com HTTP ${response.status}`
    );
    (err as Error & { feedStatus?: NewsFeedStatus }).feedStatus = classifyHttpStatus(response.status, text);
    throw err;
  }
  const data = JSON.parse(text) as {
    data?: Array<{
      uuid?: string;
      title?: string;
      description?: string;
      snippet?: string;
      url?: string;
      image_url?: string;
      source?: string;
      published_at?: string;
      categories?: string[];
      language?: string;
    }>;
  };
  return (data.data || [])
    .filter((a) => a.title && a.url)
    .slice(0, feed.limit)
    .map((a) => {
      const cleanUrl = sanitizeHttpUrl(a.url || '');
      const title = stripHtmlTags(a.title || '');
      return {
        id: a.uuid || stableArticleId(feed.id, cleanUrl, title),
        feedId: feed.id,
        feedName: feed.name,
        feedType: feed.type,
        title,
        description: stripHtmlTags(a.description || a.snippet || ''),
        content: stripHtmlTags(a.snippet || a.description || ''),
        url: cleanUrl,
        imageUrl: sanitizeHttpUrl(a.image_url || ''),
        sourceName: a.source || feed.name,
        author: '',
        publishedAt: a.published_at || new Date().toISOString(),
        category: a.categories?.[0] || feed.category || 'general',
        language: a.language || feed.language || 'en',
        priorityWeight: feed.priorityWeight,
      };
    });
}

async function fetchFromRss(feed: StoredNewsFeed): Promise<NewsArticle[]> {
  if (!feed.endpointUrl) throw new Error('RSS feed URL is missing.');
  const u = new URL(feed.endpointUrl);
  const headers: Record<string, string> = {
    'User-Agent': 'WallaWallaResearch/1.0 (+RSS Reader)',
    Accept: 'application/rss+xml, application/atom+xml, application/xml, text/xml;q=0.9, */*;q=0.8',
  };
  const { allowPrivate } = applyAuthCredentials({
    headers,
    url: u,
    apiKey: feed.apiKey,
    authHeader: feed.authHeader,
    useKeygate: feed.useKeygate,
  });
  const { response } = await safeFetch(
    u.toString(),
    { headers },
    { timeoutMs: 12000, allowPrivate: allowPrivate || Boolean(feed.useKeygate) }
  );
  const xml = await readResponseTextCapped(response, 3 * 1024 * 1024);
  if (!response.ok) {
    throw new Error(`RSS feed HTTP ${response.status}`);
  }
  const $ = cheerio.load(xml, { xmlMode: true });
  const channelTitle = stripHtmlTags($('channel > title').first().text() || $('feed > title').first().text() || feed.name);
  const articles: NewsArticle[] = [];

  const items = $('item').toArray();
  const entries = items.length > 0 ? items : $('entry').toArray();
  const queryFilter = feed.query.trim().toLowerCase();

  for (const el of entries) {
    if (articles.length >= feed.limit) break;
    const node = $(el);
    const title = stripHtmlTags(node.find('title').first().text());
    let link = node.find('link').first().text().trim();
    if (!link) {
      link = node.find('link[href]').first().attr('href') || '';
    }
    const cleanUrl = sanitizeHttpUrl(link);
    if (!title || !cleanUrl) continue;

    const rawDesc =
      node.find('description').first().text() ||
      node.find('summary').first().text() ||
      node.find('content\\:encoded').first().text() ||
      node.find('content').first().text() ||
      '';
    const description = stripHtmlTags(rawDesc).slice(0, 420);
    if (queryFilter && !`${title} ${description}`.toLowerCase().includes(queryFilter)) {
      continue;
    }

    const mediaThumb =
      node.find('media\\:thumbnail').first().attr('url') ||
      node.find('media\\:content').first().attr('url') ||
      node.find('enclosure[type^="image"]').first().attr('url') ||
      '';
    const pubDate =
      node.find('pubDate').first().text().trim() ||
      node.find('published').first().text().trim() ||
      node.find('updated').first().text().trim() ||
      new Date().toISOString();
    const author = stripHtmlTags(
      node.find('dc\\:creator').first().text() || node.find('author name').first().text() || node.find('author').first().text()
    );
    const parsedTime = Date.parse(pubDate);

    articles.push({
      id: stableArticleId(feed.id, cleanUrl, title),
      feedId: feed.id,
      feedName: feed.name,
      feedType: feed.type,
      title,
      description,
      content: description,
      url: cleanUrl,
      imageUrl: sanitizeHttpUrl(mediaThumb),
      sourceName: channelTitle || feed.name,
      author,
      publishedAt: Number.isFinite(parsedTime) ? new Date(parsedTime).toISOString() : new Date().toISOString(),
      category: feed.category || 'general',
      language: feed.language || 'en',
      priorityWeight: feed.priorityWeight,
    });
  }
  return articles;
}

async function fetchFromCustomJson(feed: StoredNewsFeed, apiKey: string): Promise<NewsArticle[]> {
  if (!feed.endpointUrl) throw new Error('Custom JSON endpoint URL is missing.');
  const u = new URL(feed.endpointUrl);
  const headers: Record<string, string> = {
    'User-Agent': 'WallaWallaResearch/1.0',
    Accept: 'application/json',
  };
  applyAuthCredentials({
    headers,
    url: u,
    apiKey,
    authHeader: feed.authHeader,
    useKeygate: feed.useKeygate,
    defaultHeaderName: 'Authorization',
    defaultHeaderPrefix: 'Bearer ',
  });
  const { response } = await safeFetch(u.toString(), { headers }, { timeoutMs: 12000, allowPrivate: true });
  const text = await readResponseTextCapped(response, 3 * 1024 * 1024);
  if (!response.ok) {
    const err = new Error(`Custom JSON HTTP ${response.status}`);
    (err as Error & { feedStatus?: NewsFeedStatus }).feedStatus = classifyHttpStatus(response.status, text);
    throw err;
  }
  const parsed = JSON.parse(text) as Record<string, unknown> | unknown[];
  const list = Array.isArray(parsed)
    ? parsed
    : Array.isArray(parsed.articles)
    ? parsed.articles
    : Array.isArray(parsed.data)
    ? parsed.data
    : Array.isArray(parsed.results)
    ? parsed.results
    : Array.isArray(parsed.items)
    ? parsed.items
    : [];

  return (list as Array<Record<string, unknown>>)
    .slice(0, feed.limit)
    .map((item) => {
      const title = stripHtmlTags(String(item.title || item.headline || item.name || ''));
      const url = sanitizeHttpUrl(String(item.url || item.link || item.href || ''));
      const desc = stripHtmlTags(String(item.description || item.summary || item.snippet || item.content || ''));
      const pub = String(item.publishedAt || item.published_at || item.date || item.pubDate || new Date().toISOString());
      const srcObj = item.source as { name?: string } | string | undefined;
      const sourceName =
        typeof srcObj === 'string' ? srcObj : srcObj?.name || feed.name;
      return {
        id: stableArticleId(feed.id, url, title),
        feedId: feed.id,
        feedName: feed.name,
        feedType: feed.type,
        title,
        description: desc.slice(0, 420),
        content: desc,
        url,
        imageUrl: sanitizeHttpUrl(String(item.imageUrl || item.image_url || item.urlToImage || item.image || '')),
        sourceName,
        author: String(item.author || ''),
        publishedAt: Number.isFinite(Date.parse(pub)) ? new Date(Date.parse(pub)).toISOString() : new Date().toISOString(),
        category: feed.category || 'general',
        language: feed.language || 'en',
        priorityWeight: feed.priorityWeight,
      };
    })
    .filter((a) => a.title && a.url);
}

export async function fetchFeedArticles(
  feedId: string,
  options: { force?: boolean } = {}
): Promise<{ articles: NewsArticle[]; summary: NewsFeedFetchSummary; feed: NewsFeedPublic }> {
  const cfg = loadNewsConfig();
  const idx = cfg.feeds.findIndex((f) => f.id === feedId);
  if (idx === -1) throw new Error('News feed not found.');
  const feed = cfg.feeds[idx];
  const nowMs = Date.now();
  const ttlMs = feed.refreshIntervalMin * 60_000;
  const cached = feedCache.get(feed.id);

  if (!options.force && cached && nowMs - cached.fetchedAtMs < ttlMs) {
    return {
      articles: cached.articles.slice(0, feed.limit),
      summary: {
        feedId: feed.id,
        name: feed.name,
        type: feed.type,
        status: feed.status,
        count: Math.min(cached.articles.length, feed.limit),
        lastFetchedAt: feed.lastFetchedAt,
        lastLatencyMs: feed.lastLatencyMs,
        cached: true,
        error: feed.lastError,
      },
      feed: toPublicFeed(feed),
    };
  }

  const effectiveKey = feed.apiKey || getEnvKeyForType(feed.type);
  const start = Date.now();
  try {
    let articles: NewsArticle[] = [];
    if (feed.type === 'newsapi_org') {
      articles = await fetchFromNewsApiOrg(feed, effectiveKey);
    } else if (feed.type === 'thenewsapi') {
      articles = await fetchFromTheNewsApi(feed, effectiveKey);
    } else if (feed.type === 'rss') {
      articles = await fetchFromRss(feed);
    } else {
      articles = await fetchFromCustomJson(feed, effectiveKey);
    }

    const latencyMs = Date.now() - start;
    const fetchedAt = new Date().toISOString();
    feed.status = 'ok';
    feed.lastError = undefined;
    feed.lastLatencyMs = latencyMs;
    feed.lastFetchedAt = fetchedAt;
    feed.articleCount = articles.length;
    feed.requestsToday = (feed.requestsToday || 0) + 1;
    feed.usageDate = localDateKey();

    cfg.feeds[idx] = feed;
    saveNewsConfig(cfg);
    feedCache.set(feed.id, { articles, fetchedAtMs: Date.now() });

    return {
      articles,
      summary: {
        feedId: feed.id,
        name: feed.name,
        type: feed.type,
        status: 'ok',
        count: articles.length,
        lastFetchedAt: fetchedAt,
        lastLatencyMs: latencyMs,
        cached: false,
      },
      feed: toPublicFeed(feed),
    };
  } catch (err) {
    const latencyMs = Date.now() - start;
    const msg = err instanceof Error ? err.message : String(err);
    const status = (err as Error & { feedStatus?: NewsFeedStatus }).feedStatus || 'error';
    feed.status = status;
    feed.lastError = msg.slice(0, 260);
    feed.lastLatencyMs = latencyMs;
    feed.requestsToday = (feed.requestsToday || 0) + 1;
    feed.usageDate = localDateKey();
    cfg.feeds[idx] = feed;
    saveNewsConfig(cfg);

    // Return stale cache if present so UI never blanks out unnecessarily
    const fallbackArticles = cached?.articles.slice(0, feed.limit) ?? [];
    return {
      articles: fallbackArticles,
      summary: {
        feedId: feed.id,
        name: feed.name,
        type: feed.type,
        status,
        count: fallbackArticles.length,
        lastFetchedAt: feed.lastFetchedAt,
        lastLatencyMs: latencyMs,
        cached: fallbackArticles.length > 0,
        error: msg,
      },
      feed: toPublicFeed(feed),
    };
  }
}

export async function fetchAllNewsArticles(options: {
  force?: boolean;
  feedId?: string;
} = {}): Promise<NewsWallArticlesResponse> {
  const cfg = loadNewsConfig();
  const targetFeeds = options.feedId
    ? cfg.feeds.filter((f) => f.id === options.feedId)
    : cfg.feeds.filter((f) => f.enabled);

  const results = await Promise.all(
    targetFeeds.map(async (f) => {
      try {
        return await fetchFeedArticles(f.id, { force: options.force });
      } catch (err) {
        return {
          articles: [] as NewsArticle[],
          summary: {
            feedId: f.id,
            name: f.name,
            type: f.type,
            status: 'error' as NewsFeedStatus,
            count: 0,
            lastFetchedAt: f.lastFetchedAt,
            lastLatencyMs: f.lastLatencyMs,
            cached: false,
            error: err instanceof Error ? err.message : String(err),
          },
          feed: toPublicFeed(f),
        };
      }
    })
  );

  // Deduplicate by URL across feeds, favoring higher priorityWeight
  const seen = new Map<string, NewsArticle>();
  for (const r of results) {
    for (const art of r.articles) {
      const key = art.url || `${art.feedId}:${art.title}`;
      const existing = seen.get(key);
      if (!existing || art.priorityWeight > existing.priorityWeight) {
        seen.set(key, art);
      }
    }
  }

  const articles = Array.from(seen.values()).sort((a, b) => {
    const scoreA = a.priorityWeight * 3_600_000 + (Date.parse(a.publishedAt) || 0);
    const scoreB = b.priorityWeight * 3_600_000 + (Date.parse(b.publishedAt) || 0);
    return scoreB - scoreA;
  });

  return {
    articles,
    feedSummaries: results.map((r) => r.summary),
    fetchedAt: new Date().toISOString(),
  };
}
