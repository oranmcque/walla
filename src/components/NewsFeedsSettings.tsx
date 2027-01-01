import { useCallback, useEffect, useState } from 'react';
import {
  ArrowDown,
  ArrowUp,
  ChevronDown,
  ChevronRight,
  Eye,
  EyeOff,
  Newspaper,
  Plus,
  RefreshCw,
  Trash2,
} from 'lucide-react';
import type { NewsFeedPublic, NewsFeedType, NewsWallConfigPublic } from '../types';

interface NewsFeedsSettingsProps {
  onNotice: (msg: string) => void;
  onError: (msg: string) => void;
  onConfigChanged?: (cfg: NewsWallConfigPublic) => void;
}

const FEED_TYPE_LABELS: Record<NewsFeedType, string> = {
  thenewsapi: 'TheNewsAPI.com (newsapi.com)',
  newsapi_org: 'NewsAPI.org',
  rss: 'RSS / Atom Feed',
  custom_json: 'Custom JSON API',
};

const RSS_PRESETS: Array<{ name: string; endpointUrl: string; category: string }> = [
  { name: 'ProPublica Investigations', endpointUrl: 'https://www.propublica.org/feeds/propublica/main', category: 'investigation' },
  { name: 'Al Jazeera English', endpointUrl: 'https://www.aljazeera.com/xml/rss/all.xml', category: 'world' },
  { name: 'Ars Technica', endpointUrl: 'https://feeds.arstechnica.com/arstechnica/index', category: 'tech' },
  { name: 'DW World News', endpointUrl: 'https://rss.dw.com/xml/rss-en-world', category: 'world' },
];

const CATEGORIES = [
  'general',
  'world',
  'politics',
  'business',
  'tech',
  'science',
  'health',
  'sports',
  'entertainment',
  'investigation',
];

const DETAIL_LABELS: Record<1 | 2 | 3, string> = {
  1: 'Headline',
  2: 'Summary',
  3: 'Full Detail',
};

export function NewsFeedsSettings({ onNotice, onError, onConfigChanged }: NewsFeedsSettingsProps) {
  const [config, setConfig] = useState<NewsWallConfigPublic | null>(null);
  const [loading, setLoading] = useState(true);
  const [expandedIds, setExpandedIds] = useState<Record<string, boolean>>({});
  const [revealedKeys, setRevealedKeys] = useState<Record<string, string>>({});
  const [refreshingId, setRefreshingId] = useState<string | null>(null);
  const [showAdd, setShowAdd] = useState(false);

  // Add form state
  const [newName, setNewName] = useState('');
  const [newType, setNewType] = useState<NewsFeedType>('rss');
  const [newUrl, setNewUrl] = useState('');
  const [newKey, setNewKey] = useState('');
  const [newUseKeygate, setNewUseKeygate] = useState(false);
  const [newAuthHeader, setNewAuthHeader] = useState('');
  const [newQuery, setNewQuery] = useState('');
  const [newCategory, setNewCategory] = useState('world');
  const [newCountry, setNewCountry] = useState('us');
  const [newLimit, setNewLimit] = useState(10);
  const [newRefresh, setNewRefresh] = useState(15);
  const [newDetail, setNewDetail] = useState<1 | 2 | 3>(2);
  const [newWeight, setNewWeight] = useState(7);

  // Edit drafts
  const [drafts, setDrafts] = useState<
    Record<
      string,
      {
        name: string;
        endpointUrl: string;
        useKeygate: boolean;
        authHeader: string;
        query: string;
        category: string;
        country: string;
        language: string;
        newApiKey: string;
        clearApiKey: boolean;
      }
    >
  >({});

  const applyConfig = useCallback(
    (next: NewsWallConfigPublic) => {
      setConfig(next);
      onConfigChanged?.(next);
    },
    [onConfigChanged]
  );

  const loadConfig = useCallback(async () => {
    setLoading(true);
    try {
      const res = await fetch('/api/news/config');
      const data = await res.json();
      if (!res.ok) throw new Error(data.error || 'Could not load news feeds.');
      applyConfig(data as NewsWallConfigPublic);
    } catch (err) {
      onError(err instanceof Error ? err.message : 'Failed to load news feeds.');
    } finally {
      setLoading(false);
    }
  }, [applyConfig, onError]);

  useEffect(() => {
    void loadConfig();
  }, [loadConfig]);

  if (loading || !config) {
    return (
      <div className="rounded-md border border-slate-800 bg-[#0D1117] p-4 text-xs font-mono-tabular text-slate-400">
        Loading news feed configuration...
      </div>
    );
  }

  const patchFeed = async (feedId: string, patch: Record<string, unknown>, quiet = false) => {
    const res = await fetch(`/api/news/feeds/${encodeURIComponent(feedId)}`, {
      method: 'PATCH',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify(patch),
    });
    const data = await res.json();
    if (!res.ok) {
      onError(data.error || 'Could not update news feed.');
      return;
    }
    applyConfig(data as NewsWallConfigPublic);
    if (!quiet) onNotice('Updated news feed settings.');
  };

  const handleAddFeed = async (preset?: { name: string; endpointUrl: string; category: string }) => {
    const payload = preset
      ? {
          name: preset.name,
          type: 'rss' as NewsFeedType,
          endpointUrl: preset.endpointUrl,
          category: preset.category,
          limit: 10,
          refreshIntervalMin: 20,
          detailLevel: 2,
          priorityWeight: 7,
        }
      : {
          name: newName.trim() || FEED_TYPE_LABELS[newType],
          type: newType,
          endpointUrl: newUrl.trim(),
          apiKey: newKey.trim(),
          useKeygate: newUseKeygate,
          authHeader: newAuthHeader.trim(),
          query: newQuery.trim(),
          category: newCategory,
          country: newCountry.trim(),
          limit: newLimit,
          refreshIntervalMin: newRefresh,
          detailLevel: newDetail,
          priorityWeight: newWeight,
        };
    const res = await fetch('/api/news/feeds', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify(payload),
    });
    const data = await res.json();
    if (!res.ok) {
      onError(data.error || 'Could not add news feed.');
      return;
    }
    applyConfig(data as NewsWallConfigPublic);
    if (!preset) {
      setNewName('');
      setNewUrl('');
      setNewKey('');
      setNewUseKeygate(false);
      setNewAuthHeader('');
      setNewQuery('');
      setShowAdd(false);
    }
    onNotice(`Added "${payload.name}" to the News Wall.`);
  };

  const handleDelete = async (feedId: string) => {
    const res = await fetch(`/api/news/feeds/${encodeURIComponent(feedId)}`, { method: 'DELETE' });
    if (res.ok) {
      applyConfig((await res.json()) as NewsWallConfigPublic);
      onNotice('Removed news feed.');
    }
  };

  const handleMove = async (idx: number, delta: -1 | 1) => {
    const nextIdx = idx + delta;
    if (nextIdx < 0 || nextIdx >= config.feeds.length) return;
    const ids = config.feeds.map((f) => f.id);
    [ids[idx], ids[nextIdx]] = [ids[nextIdx], ids[idx]];
    const res = await fetch('/api/news/feeds/reorder', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ orderedIds: ids }),
    });
    if (res.ok) applyConfig((await res.json()) as NewsWallConfigPublic);
  };

  const handleRefreshFeed = async (feedId: string) => {
    setRefreshingId(feedId);
    try {
      const res = await fetch(`/api/news/feeds/${encodeURIComponent(feedId)}/refresh`, { method: 'POST' });
      const data = await res.json();
      await loadConfig();
      if (data.summary?.status === 'ok') {
        onNotice(`Fetched ${data.summary.count} articles from ${data.summary.name} (${data.summary.lastLatencyMs}ms).`);
      } else {
        onError(`${data.summary?.name || 'Feed'}: ${data.summary?.error || 'Refresh failed'}`);
      }
    } finally {
      setRefreshingId(null);
    }
  };

  const handleReveal = async (feedId: string) => {
    if (revealedKeys[feedId]) {
      setRevealedKeys((prev) => {
        const next = { ...prev };
        delete next[feedId];
        return next;
      });
      return;
    }
    const res = await fetch(`/api/news/feeds/${encodeURIComponent(feedId)}/reveal`, { method: 'POST' });
    if (res.ok) {
      const data = await res.json();
      setRevealedKeys((prev) => ({ ...prev, [feedId]: String(data.apiKey || '(none)') }));
    }
  };

  const toggleExpand = (f: NewsFeedPublic) => {
    setExpandedIds((prev) => ({ ...prev, [f.id]: !prev[f.id] }));
    if (!drafts[f.id]) {
      setDrafts((prev) => ({
        ...prev,
        [f.id]: {
          name: f.name,
          endpointUrl: f.endpointUrl,
          useKeygate: Boolean(f.useKeygate),
          authHeader: f.authHeader || '',
          query: f.query,
          category: f.category,
          country: f.country,
          language: f.language,
          newApiKey: '',
          clearApiKey: false,
        },
      }));
    }
  };

  const statusColor = (status: NewsFeedPublic['status']) => {
    if (status === 'ok') return 'text-emerald-400';
    if (status === 'rate_limited') return 'text-amber-300';
    if (status === 'auth_error' || status === 'error') return 'text-red-400';
    return 'text-slate-500';
  };

  return (
    <section className="space-y-5">
      <div className="flex flex-wrap items-center justify-between gap-2 border-b border-slate-800 pb-2.5">
        <div>
          <div className="flex items-center gap-2">
            <Newspaper className="w-4 h-4 text-amber-400" />
            <h2 className="font-display text-xl font-semibold text-slate-100">
              News Wall Feeds &amp; Sliders
            </h2>
          </div>
          <p className="text-[11px] font-mono-tabular text-slate-500 mt-0.5">
            Stored server-side ({config.configPath}) · keys masked on bulk endpoints
          </p>
        </div>

        <button
          type="button"
          onClick={() => setShowAdd((v) => !v)}
          className="inline-flex items-center gap-1.5 px-3 py-1.5 rounded bg-amber-500 hover:bg-amber-400 text-xs font-semibold text-slate-950 whitespace-nowrap"
        >
          <Plus className="w-3.5 h-3.5" />
          Add News Feed
        </button>
      </div>

      {/* Add New Feed Form */}
      {showAdd && (
        <div className="rounded-md border border-cyan-500/40 bg-[#0D1117] p-4 space-y-4 text-xs">
          <div className="grid grid-cols-1 md:grid-cols-12 gap-3">
            <div className="md:col-span-4">
              <label className="block text-[11px] text-slate-400 mb-1">Feed Type</label>
              <select
                value={newType}
                onChange={(e) => {
                  const t = e.target.value as NewsFeedType;
                  setNewType(t);
                  if (t === 'newsapi_org') setNewUrl('https://newsapi.org/v2/top-headlines');
                  else if (t === 'thenewsapi') setNewUrl('https://api.thenewsapi.com/v1/news/top');
                  else setNewUrl('');
                }}
                className="w-full rounded border border-slate-700 bg-[#080A0D] px-2.5 py-1.5 text-slate-100"
              >
                <option value="rss">RSS / Atom Feed (No key)</option>
                <option value="newsapi_org">NewsAPI.org</option>
                <option value="thenewsapi">TheNewsAPI.com (newsapi.com)</option>
                <option value="custom_json">Custom JSON Endpoint</option>
              </select>
            </div>
            <div className="md:col-span-4">
              <label className="block text-[11px] text-slate-400 mb-1">Feed Name</label>
              <input
                value={newName}
                onChange={(e) => setNewName(e.target.value)}
                placeholder="e.g. Reuters World / Tech Investigations"
                className="w-full rounded border border-slate-700 bg-[#080A0D] px-2.5 py-1.5 text-slate-100"
              />
            </div>
            <div className="md:col-span-4">
              <label className="block text-[11px] text-slate-400 mb-1">
                {newType === 'rss' ? 'Keyword Filter (optional)' : 'Search / Topic Query (optional)'}
              </label>
              <input
                value={newQuery}
                onChange={(e) => setNewQuery(e.target.value)}
                placeholder="e.g. aviation, SEC filing, subpoena"
                className="w-full rounded border border-slate-700 bg-[#080A0D] px-2.5 py-1.5 text-slate-100"
              />
            </div>

            <div className="md:col-span-6">
              <label className="block text-[11px] text-slate-400 mb-1">
                Endpoint URL (http / https — supports custom or Keygate route)
              </label>
              <input
                type="url"
                value={newUrl}
                onChange={(e) => setNewUrl(e.target.value)}
                placeholder={
                  newType === 'newsapi_org'
                    ? 'https://newsapi.org/v2/top-headlines'
                    : newType === 'thenewsapi'
                    ? 'https://api.thenewsapi.com/v1/news/top'
                    : 'https://example.com/rss.xml or http://62.171.135.244:7000/...'
                }
                className="w-full rounded border border-slate-700 bg-[#080A0D] px-2.5 py-1.5 font-mono-tabular text-slate-100"
              />
            </div>

            <div className="md:col-span-3">
              <label className="block text-[11px] text-slate-400 mb-1">
                API Key {newType === 'rss' || newUseKeygate ? '(optional)' : ''}
              </label>
              <input
                type="password"
                autoComplete="off"
                value={newKey}
                onChange={(e) => setNewKey(e.target.value)}
                placeholder={newUseKeygate ? 'Blank uses Keygate' : 'Paste API key...'}
                className="w-full rounded border border-slate-700 bg-[#080A0D] px-2.5 py-1.5 font-mono-tabular text-slate-100"
              />
            </div>

            <div className="md:col-span-3">
              <label className="block text-[11px] text-slate-400 mb-1">Auth Header (optional)</label>
              <input
                type="text"
                value={newAuthHeader}
                onChange={(e) => setNewAuthHeader(e.target.value)}
                placeholder="Authorization / X-Api-Key"
                className="w-full rounded border border-slate-700 bg-[#080A0D] px-2.5 py-1.5 font-mono-tabular text-slate-100"
              />
            </div>

            <div className="md:col-span-6 flex items-center pt-1">
              <label className="inline-flex items-center gap-2 text-[11px] text-amber-200 cursor-pointer">
                <input
                  type="checkbox"
                  checked={newUseKeygate}
                  onChange={(e) => setNewUseKeygate(e.target.checked)}
                  className="accent-amber-400"
                />
                Use Keygate master key &amp; auth header
              </label>
            </div>

            <div className="md:col-span-3">
              <label className="block text-[11px] text-slate-400 mb-1">Category</label>
              <select
                value={newCategory}
                onChange={(e) => setNewCategory(e.target.value)}
                className="w-full rounded border border-slate-700 bg-[#080A0D] px-2.5 py-1.5 text-slate-100"
              >
                {CATEGORIES.map((c) => (
                  <option key={c} value={c}>
                    {c}
                  </option>
                ))}
              </select>
            </div>
            <div className="md:col-span-3">
              <label className="block text-[11px] text-slate-400 mb-1">Country / Locale</label>
              <input
                value={newCountry}
                onChange={(e) => setNewCountry(e.target.value)}
                placeholder="us, gb, de..."
                className="w-full rounded border border-slate-700 bg-[#080A0D] px-2.5 py-1.5 font-mono-tabular text-slate-100"
              />
            </div>
          </div>

          <div className="grid grid-cols-2 md:grid-cols-4 gap-4 pt-2 border-t border-slate-800/70">
            <div className="space-y-1">
              <div className="flex justify-between">
                <span className="text-slate-400">Articles</span>
                <span className="font-mono-tabular text-cyan-300">{newLimit}</span>
              </div>
              <input type="range" min={3} max={30} value={newLimit} onChange={(e) => setNewLimit(Number(e.target.value))} className="w-full accent-cyan-400" />
            </div>
            <div className="space-y-1">
              <div className="flex justify-between">
                <span className="text-slate-400">Refresh</span>
                <span className="font-mono-tabular text-cyan-300">{newRefresh}m</span>
              </div>
              <input type="range" min={5} max={120} step={5} value={newRefresh} onChange={(e) => setNewRefresh(Number(e.target.value))} className="w-full accent-cyan-400" />
            </div>
            <div className="space-y-1">
              <div className="flex justify-between">
                <span className="text-slate-400">Detail</span>
                <span className="font-mono-tabular text-amber-300">{DETAIL_LABELS[newDetail]}</span>
              </div>
              <input type="range" min={1} max={3} value={newDetail} onChange={(e) => setNewDetail(Number(e.target.value) as 1 | 2 | 3)} className="w-full accent-amber-400" />
            </div>
            <div className="space-y-1">
              <div className="flex justify-between">
                <span className="text-slate-400">Priority</span>
                <span className="font-mono-tabular text-emerald-300">{newWeight}/10</span>
              </div>
              <input type="range" min={1} max={10} value={newWeight} onChange={(e) => setNewWeight(Number(e.target.value))} className="w-full accent-emerald-400" />
            </div>
          </div>

          <div className="flex flex-wrap items-center justify-between gap-3 pt-2">
            <div className="flex flex-wrap items-center gap-1.5">
              <span className="text-[11px] text-slate-500 mr-1">Quick RSS:</span>
              {RSS_PRESETS.map((p) => (
                <button
                  key={p.name}
                  type="button"
                  onClick={() => void handleAddFeed(p)}
                  className="px-2 py-1 rounded border border-slate-700 hover:border-cyan-400 text-[11px] text-slate-300"
                >
                  + {p.name}
                </button>
              ))}
            </div>
            <div className="flex items-center gap-2">
              <button type="button" onClick={() => setShowAdd(false)} className="px-2.5 py-1.5 text-slate-400 hover:text-slate-200">
                Cancel
              </button>
              <button
                type="button"
                onClick={() => void handleAddFeed()}
                className="px-3.5 py-1.5 rounded bg-amber-500 hover:bg-amber-400 font-semibold text-slate-950"
              >
                Save Feed
              </button>
            </div>
          </div>
        </div>
      )}

      {/* Existing Feeds List with Inline Sliders & Expandable Details */}
      <div className="space-y-3">
        {config.feeds.map((f, idx) => {
          const isExp = Boolean(expandedIds[f.id]);
          const draft = drafts[f.id];
          const revealed = revealedKeys[f.id];

          return (
            <div key={f.id} className="rounded-md border border-slate-800 bg-[#0D1117] text-xs overflow-hidden">
              <div className="p-3.5 space-y-3">
                <div className="flex flex-wrap items-center justify-between gap-2">
                  <div className="flex items-center gap-2 min-w-0">
                    <div className="flex flex-col gap-0.5 shrink-0">
                      <button
                        type="button"
                        disabled={idx === 0}
                        onClick={() => void handleMove(idx, -1)}
                        className="p-0.5 text-slate-500 hover:text-slate-200 disabled:opacity-25"
                        aria-label="Move feed up"
                      >
                        <ArrowUp className="w-3 h-3" />
                      </button>
                      <button
                        type="button"
                        disabled={idx === config.feeds.length - 1}
                        onClick={() => void handleMove(idx, 1)}
                        className="p-0.5 text-slate-500 hover:text-slate-200 disabled:opacity-25"
                        aria-label="Move feed down"
                      >
                        <ArrowDown className="w-3 h-3" />
                      </button>
                    </div>
                    <button
                      type="button"
                      onClick={() => toggleExpand(f)}
                      className="p-1 text-slate-400 hover:text-slate-100 shrink-0"
                      aria-label="Toggle feed details"
                    >
                      {isExp ? <ChevronDown className="w-3.5 h-3.5" /> : <ChevronRight className="w-3.5 h-3.5" />}
                    </button>
                    <input
                      type="checkbox"
                      checked={f.enabled}
                      onChange={(e) => void patchFeed(f.id, { enabled: e.target.checked }, true)}
                      className="accent-cyan-400 shrink-0"
                      aria-label={`Enable ${f.name}`}
                    />
                    <div className="min-w-0">
                      <div className="flex flex-wrap items-center gap-2">
                        <span className="font-semibold text-slate-100">{f.name}</span>
                        <span className="font-mono-tabular text-[11px] text-slate-500">{FEED_TYPE_LABELS[f.type]}</span>
                        {f.useKeygate && (
                          <span className="font-mono-tabular text-[10px] text-amber-300">
                            · Keygate
                          </span>
                        )}
                        <span className={`font-mono-tabular text-[11px] ${statusColor(f.status)}`}>
                          · {f.status}
                        </span>
                      </div>
                      <div className="font-mono-tabular text-[10px] text-slate-500 flex flex-wrap gap-3 mt-0.5">
                        <span>{revealed ?? f.maskedKey}</span>
                        <span>{f.articleCount} articles</span>
                        <span>{f.lastLatencyMs !== null ? `${f.lastLatencyMs}ms` : '—'}</span>
                        <span>{f.requestsToday} req today</span>
                        {f.category && <span>cat: {f.category}</span>}
                        {f.query && <span>q: &ldquo;{f.query}&rdquo;</span>}
                      </div>
                    </div>
                  </div>

                  <div className="flex items-center gap-1.5 shrink-0">
                    {(f.type !== 'rss' || f.hasKey) && (
                      <button
                        type="button"
                        onClick={() => void handleReveal(f.id)}
                        className="p-1.5 rounded border border-slate-800 hover:border-slate-600 text-slate-400 hover:text-slate-100"
                        aria-label="Reveal key"
                      >
                        {revealed ? <EyeOff className="w-3.5 h-3.5" /> : <Eye className="w-3.5 h-3.5" />}
                      </button>
                    )}
                    <button
                      type="button"
                      disabled={refreshingId === f.id}
                      onClick={() => void handleRefreshFeed(f.id)}
                      className="inline-flex items-center gap-1 px-2.5 py-1 rounded border border-slate-700 hover:border-cyan-400 text-[11px] text-cyan-200 disabled:opacity-50"
                    >
                      <RefreshCw className={`w-3 h-3 ${refreshingId === f.id ? 'animate-spin' : ''}`} />
                      Fetch
                    </button>
                    <button
                      type="button"
                      onClick={() => void handleDelete(f.id)}
                      className="p-1.5 rounded text-slate-500 hover:text-red-400"
                      aria-label={`Delete ${f.name}`}
                    >
                      <Trash2 className="w-3.5 h-3.5" />
                    </button>
                  </div>
                </div>

                {/* Live Per-Feed Sliders Strip */}
                <div className="grid grid-cols-2 lg:grid-cols-4 gap-4 pt-2 border-t border-slate-800/70">
                  <div className="space-y-1">
                    <div className="flex justify-between text-[11px]">
                      <span className="text-slate-400">Articles Shown</span>
                      <span className="font-mono-tabular text-cyan-300">{f.limit}</span>
                    </div>
                    <input
                      type="range"
                      min={3}
                      max={30}
                      value={f.limit}
                      onChange={(e) => void patchFeed(f.id, { limit: Number(e.target.value) }, true)}
                      className="w-full accent-cyan-400"
                    />
                  </div>
                  <div className="space-y-1">
                    <div className="flex justify-between text-[11px]">
                      <span className="text-slate-400">Refresh Interval</span>
                      <span className="font-mono-tabular text-cyan-300">{f.refreshIntervalMin}m</span>
                    </div>
                    <input
                      type="range"
                      min={5}
                      max={120}
                      step={5}
                      value={f.refreshIntervalMin}
                      onChange={(e) => void patchFeed(f.id, { refreshIntervalMin: Number(e.target.value) }, true)}
                      className="w-full accent-cyan-400"
                    />
                  </div>
                  <div className="space-y-1">
                    <div className="flex justify-between text-[11px]">
                      <span className="text-slate-400">Detail Level</span>
                      <span className="font-mono-tabular text-amber-300">{DETAIL_LABELS[f.detailLevel]}</span>
                    </div>
                    <input
                      type="range"
                      min={1}
                      max={3}
                      value={f.detailLevel}
                      onChange={(e) => void patchFeed(f.id, { detailLevel: Number(e.target.value) }, true)}
                      className="w-full accent-amber-400"
                    />
                  </div>
                  <div className="space-y-1">
                    <div className="flex justify-between text-[11px]">
                      <span className="text-slate-400">Priority Weight</span>
                      <span className="font-mono-tabular text-emerald-300">{f.priorityWeight}/10</span>
                    </div>
                    <input
                      type="range"
                      min={1}
                      max={10}
                      value={f.priorityWeight}
                      onChange={(e) => void patchFeed(f.id, { priorityWeight: Number(e.target.value) }, true)}
                      className="w-full accent-emerald-400"
                    />
                  </div>
                </div>
              </div>

              {isExp && draft && (
                <div className="px-4 py-3 border-t border-slate-800/80 bg-[#080A0D] space-y-3">
                  {f.lastError && (
                    <div className="text-[11px] font-mono-tabular text-red-300/90 break-all">
                      Last error: {f.lastError}
                    </div>
                  )}
                  <div className="grid grid-cols-1 md:grid-cols-12 gap-2.5">
                    <div className="md:col-span-3">
                      <label className="block text-[10px] text-slate-500 mb-1">Feed Name</label>
                      <input
                        value={draft.name}
                        onChange={(e) => setDrafts((p) => ({ ...p, [f.id]: { ...draft, name: e.target.value } }))}
                        className="w-full rounded border border-slate-700 bg-[#0D1117] px-2.5 py-1.5 text-slate-100"
                      />
                    </div>
                    <div className="md:col-span-3">
                      <label className="block text-[10px] text-slate-500 mb-1">Query / Filter</label>
                      <input
                        value={draft.query}
                        onChange={(e) => setDrafts((p) => ({ ...p, [f.id]: { ...draft, query: e.target.value } }))}
                        placeholder="Optional topic"
                        className="w-full rounded border border-slate-700 bg-[#0D1117] px-2.5 py-1.5 text-slate-100"
                      />
                    </div>
                    <div className="md:col-span-2">
                      <label className="block text-[10px] text-slate-500 mb-1">Category</label>
                      <select
                        value={draft.category}
                        onChange={(e) => setDrafts((p) => ({ ...p, [f.id]: { ...draft, category: e.target.value } }))}
                        className="w-full rounded border border-slate-700 bg-[#0D1117] px-2 py-1.5 text-slate-100"
                      >
                        {CATEGORIES.map((c) => (
                          <option key={c} value={c}>
                            {c}
                          </option>
                        ))}
                      </select>
                    </div>
                    <div className="md:col-span-2">
                      <label className="block text-[10px] text-slate-500 mb-1">Country</label>
                      <input
                        value={draft.country}
                        onChange={(e) => setDrafts((p) => ({ ...p, [f.id]: { ...draft, country: e.target.value } }))}
                        className="w-full rounded border border-slate-700 bg-[#0D1117] px-2 py-1.5 font-mono-tabular text-slate-100"
                      />
                    </div>
                    <div className="md:col-span-2">
                      <label className="block text-[10px] text-slate-500 mb-1">Language</label>
                      <input
                        value={draft.language}
                        onChange={(e) => setDrafts((p) => ({ ...p, [f.id]: { ...draft, language: e.target.value } }))}
                        className="w-full rounded border border-slate-700 bg-[#0D1117] px-2 py-1.5 font-mono-tabular text-slate-100"
                      />
                    </div>
                  </div>
                  <div className="grid grid-cols-1 md:grid-cols-12 gap-2.5 items-end">
                    <div className="md:col-span-6">
                      <div className="flex items-center justify-between mb-1">
                        <label className="text-[10px] text-slate-500">Endpoint URL (custom / Keygate supported)</label>
                        {f.defaultEndpointUrl && (
                          <button
                            type="button"
                            onClick={() =>
                              setDrafts((p) => ({
                                ...p,
                                [f.id]: { ...draft, endpointUrl: f.defaultEndpointUrl || '' },
                              }))
                            }
                            className="text-[10px] text-cyan-400/80 hover:text-cyan-300"
                          >
                            Default URL
                          </button>
                        )}
                      </div>
                      <input
                        value={draft.endpointUrl}
                        onChange={(e) => setDrafts((p) => ({ ...p, [f.id]: { ...draft, endpointUrl: e.target.value } }))}
                        placeholder={f.defaultEndpointUrl || 'https://...'}
                        className="w-full rounded border border-slate-700 bg-[#0D1117] px-2.5 py-1.5 font-mono-tabular text-slate-100"
                      />
                    </div>
                    <div className="md:col-span-3">
                      <label className="block text-[10px] text-slate-500 mb-1">Auth Header (optional)</label>
                      <input
                        value={draft.authHeader}
                        onChange={(e) => setDrafts((p) => ({ ...p, [f.id]: { ...draft, authHeader: e.target.value } }))}
                        placeholder="Authorization / X-Api-Key"
                        className="w-full rounded border border-slate-700 bg-[#0D1117] px-2.5 py-1.5 font-mono-tabular text-slate-100"
                      />
                    </div>
                    <div className="md:col-span-3">
                      <label className="block text-[10px] text-slate-500 mb-1">Replace API Key (optional)</label>
                      <input
                        type="password"
                        autoComplete="off"
                        value={draft.newApiKey}
                        onChange={(e) =>
                          setDrafts((p) => ({
                            ...p,
                            [f.id]: { ...draft, newApiKey: e.target.value, clearApiKey: false },
                          }))
                        }
                        placeholder={draft.clearApiKey ? 'Will clear key on save' : 'Leave blank to keep'}
                        className="w-full rounded border border-slate-700 bg-[#0D1117] px-2.5 py-1.5 font-mono-tabular text-slate-100"
                      />
                    </div>
                  </div>
                  <div className="flex flex-wrap items-center justify-between gap-3 pt-1">
                    <div className="flex flex-wrap items-center gap-4">
                      <label className="inline-flex items-center gap-1.5 text-[11px] text-amber-200 cursor-pointer">
                        <input
                          type="checkbox"
                          checked={draft.useKeygate}
                          onChange={(e) =>
                            setDrafts((p) => ({ ...p, [f.id]: { ...draft, useKeygate: e.target.checked } }))
                          }
                          className="accent-amber-400"
                        />
                        Use Keygate master key
                      </label>
                      {f.hasKey && (
                        <label className="inline-flex items-center gap-1.5 text-[11px] text-red-300 cursor-pointer">
                          <input
                            type="checkbox"
                            checked={draft.clearApiKey}
                            onChange={(e) =>
                              setDrafts((p) => ({
                                ...p,
                                [f.id]: { ...draft, clearApiKey: e.target.checked, newApiKey: '' },
                              }))
                            }
                            className="accent-red-400"
                          />
                          Clear stored API key
                        </label>
                      )}
                    </div>
                    <button
                      type="button"
                      onClick={async () => {
                        const patch: Record<string, unknown> = {
                          name: draft.name,
                          query: draft.query,
                          category: draft.category,
                          country: draft.country,
                          language: draft.language,
                          endpointUrl: draft.endpointUrl.trim(),
                          useKeygate: draft.useKeygate,
                          authHeader: draft.authHeader.trim(),
                        };
                        if (draft.clearApiKey) patch.apiKey = '';
                        else if (draft.newApiKey.trim()) patch.apiKey = draft.newApiKey.trim();
                        await patchFeed(f.id, patch);
                        setDrafts((p) => ({
                          ...p,
                          [f.id]: { ...draft, newApiKey: '', clearApiKey: false },
                        }));
                        setRevealedKeys((p) => {
                          const next = { ...p };
                          delete next[f.id];
                          return next;
                        });
                      }}
                      className="px-3 py-1.5 rounded bg-cyan-500/20 border border-cyan-400/60 hover:bg-cyan-500/30 font-semibold text-cyan-200"
                    >
                      Save Details
                    </button>
                  </div>
                </div>
              )}
            </div>
          );
        })}
      </div>
    </section>
  );
}
