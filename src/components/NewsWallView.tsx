import { useCallback, useEffect, useMemo, useState } from 'react';
import {
  BookmarkPlus,
  ExternalLink,
  Globe,
  Plus,
  RefreshCw,
  Search,
  Send,
  SlidersHorizontal,
  Sparkles,
  X,
} from 'lucide-react';
import type {
  AiContextItem,
  GrabbedPageResult,
  NewsArticle,
  NewsFeedFetchSummary,
  NewsFeedPublic,
  NewsFeedType,
  NewsWallConfigPublic,
  NewsWallLayoutMode,
} from '../types';
import { LlmStatusPill } from './LlmStatusPill';

interface NewsWallViewProps {
  onOpenBrowser: (url: string) => void;
  onSendToAi: (item: AiContextItem) => void;
  onPinGrabbed: (grabbed: GrabbedPageResult) => Promise<void>;
  onHarvestGrabbed: (grabbed: GrabbedPageResult) => Promise<void>;
  onOpenSettingsFeeds: () => void;
  onNotice: (kind: 'info' | 'warn' | 'error', text: string) => void;
}

const DETAIL_NAMES: Record<1 | 2 | 3, string> = {
  1: 'Headline',
  2: 'Summary',
  3: 'Full Detail',
};

const QUICK_RSS_PRESETS = [
  { name: 'ProPublica', endpointUrl: 'https://www.propublica.org/feeds/propublica/main', category: 'investigation' },
  { name: 'Al Jazeera', endpointUrl: 'https://www.aljazeera.com/xml/rss/all.xml', category: 'world' },
  { name: 'Ars Technica', endpointUrl: 'https://feeds.arstechnica.com/arstechnica/index', category: 'tech' },
  { name: 'DW World', endpointUrl: 'https://rss.dw.com/xml/rss-en-world', category: 'world' },
];

function timeAgo(iso: string): string {
  const ms = Date.parse(iso);
  if (!Number.isFinite(ms)) return '';
  const diffMin = Math.floor((Date.now() - ms) / 60_000);
  if (diffMin < 1) return 'just now';
  if (diffMin < 60) return `${diffMin}m ago`;
  const hrs = Math.floor(diffMin / 60);
  if (hrs < 24) return `${hrs}h ago`;
  const days = Math.floor(hrs / 24);
  return `${days}d ago`;
}

function articleToGrabbed(art: NewsArticle): GrabbedPageResult {
  const text = [
    art.title,
    art.sourceName ? `Source: ${art.sourceName}` : '',
    art.author ? `Author: ${art.author}` : '',
    art.publishedAt ? `Published: ${art.publishedAt}` : '',
    art.url ? `URL: ${art.url}` : '',
    '',
    art.content || art.description,
  ]
    .filter(Boolean)
    .join('\n');
  return {
    url: art.url,
    kind: 'page',
    title: art.title,
    byline: art.author || art.sourceName,
    siteName: art.sourceName,
    excerpt: art.description.slice(0, 220),
    text,
    source: 'plain',
    charCount: text.length,
  };
}

export function NewsWallView({
  onOpenBrowser,
  onSendToAi,
  onPinGrabbed,
  onHarvestGrabbed,
  onOpenSettingsFeeds,
  onNotice,
}: NewsWallViewProps) {
  const [config, setConfig] = useState<NewsWallConfigPublic | null>(null);
  const [articles, setArticles] = useState<NewsArticle[]>([]);
  const [summaries, setSummaries] = useState<NewsFeedFetchSummary[]>([]);
  const [loading, setLoading] = useState(true);
  const [refreshing, setRefreshing] = useState(false);

  const [selectedFeedId, setSelectedFeedId] = useState<string>('all');
  const [filterText, setFilterText] = useState('');
  const [mobileSearchOpen, setMobileSearchOpen] = useState(false);
  const [layoutMode, setLayoutMode] = useState<NewsWallLayoutMode>('grid');

  // Slide-over drawer for EVERY feed's slider & details (or single feed)
  const [sliderFeedId, setSliderFeedId] = useState<string | null>(null);
  const [selectedArticle, setSelectedArticle] = useState<NewsArticle | null>(null);
  const [actingId, setActingId] = useState<string | null>(null);

  // Quick Add Feed modal inside slide-over
  const [addOpen, setAddOpen] = useState(false);
  const [addName, setAddName] = useState('');
  const [addType, setAddType] = useState<NewsFeedType>('rss');
  const [addUrl, setAddUrl] = useState('');
  const [addKey, setAddKey] = useState('');
  const [addQuery, setAddQuery] = useState('');
  const [addCategory, setAddCategory] = useState('world');

  const fetchConfigAndArticles = useCallback(async (force = false) => {
    if (force) setRefreshing(true);
    else setLoading(true);
    try {
      const [cfgRes, artRes] = await Promise.all([
        fetch('/api/news/config'),
        fetch(`/api/news/articles${force ? '?force=true' : ''}`),
      ]);
      if (cfgRes.ok) {
        const cfg = (await cfgRes.json()) as NewsWallConfigPublic;
        setConfig(cfg);
        setLayoutMode(cfg.wallSettings.layoutMode);
      }
      if (artRes.ok) {
        const artData = await artRes.json();
        setArticles(artData.articles || []);
        setSummaries(artData.feedSummaries || []);
      }
    } catch (err) {
      onNotice('error', err instanceof Error ? err.message : 'Could not load News Wall.');
    } finally {
      setLoading(false);
      setRefreshing(false);
    }
  }, [onNotice]);

  useEffect(() => {
    void fetchConfigAndArticles(false);
  }, [fetchConfigAndArticles]);

  const feedMap = useMemo(() => {
    const m = new Map<string, NewsFeedPublic>();
    (config?.feeds || []).forEach((f) => m.set(f.id, f));
    return m;
  }, [config]);

  const summaryMap = useMemo(() => {
    const m = new Map<string, NewsFeedFetchSummary>();
    summaries.forEach((s) => m.set(s.feedId, s));
    return m;
  }, [summaries]);

  const filteredArticles = useMemo(() => {
    const q = filterText.trim().toLowerCase();
    return articles.filter((a) => {
      if (selectedFeedId !== 'all' && a.feedId !== selectedFeedId) return false;
      if (q && !`${a.title} ${a.description} ${a.sourceName} ${a.feedName}`.toLowerCase().includes(q)) {
        return false;
      }
      return true;
    });
  }, [articles, selectedFeedId, filterText]);

  const patchFeedSlider = async (feedId: string, patch: Record<string, unknown>, refetch = false) => {
    const res = await fetch(`/api/news/feeds/${encodeURIComponent(feedId)}`, {
      method: 'PATCH',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify(patch),
    });
    if (res.ok) {
      const next = (await res.json()) as NewsWallConfigPublic;
      setConfig(next);
      if (refetch) {
        const artRes = await fetch(`/api/news/articles?feedId=${encodeURIComponent(feedId)}&force=true`);
        if (artRes.ok) {
          const data = await artRes.json();
          setArticles((prev) => {
            const others = prev.filter((a) => a.feedId !== feedId);
            return [...others, ...(data.articles || [])].sort((a, b) => {
              const sA = a.priorityWeight * 3_600_000 + (Date.parse(a.publishedAt) || 0);
              const sB = b.priorityWeight * 3_600_000 + (Date.parse(b.publishedAt) || 0);
              return sB - sA;
            });
          });
          setSummaries((prev) => [
            ...prev.filter((s) => s.feedId !== feedId),
            ...(data.feedSummaries || []),
          ]);
        }
      }
    }
  };

  const changeLayout = async (next: NewsWallLayoutMode) => {
    setLayoutMode(next);
    await fetch('/api/news/settings', {
      method: 'PATCH',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ layoutMode: next }),
    });
  };

  const handleQuickAdd = async (preset?: { name: string; endpointUrl: string; category: string }) => {
    const payload = preset
      ? {
          name: preset.name,
          type: 'rss',
          endpointUrl: preset.endpointUrl,
          category: preset.category,
          limit: 10,
          refreshIntervalMin: 20,
          detailLevel: 2,
          priorityWeight: 7,
        }
      : {
          name: addName.trim() || addType,
          type: addType,
          endpointUrl: addUrl.trim(),
          apiKey: addKey.trim(),
          query: addQuery.trim(),
          category: addCategory,
          country: 'us',
          limit: 10,
          refreshIntervalMin: 15,
          detailLevel: 2,
          priorityWeight: 7,
        };
    const res = await fetch('/api/news/feeds', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify(payload),
    });
    const data = await res.json();
    if (!res.ok) {
      onNotice('error', data.error || 'Could not add feed.');
      return;
    }
    setConfig(data as NewsWallConfigPublic);
    setAddOpen(false);
    setAddName('');
    setAddUrl('');
    setAddKey('');
    setAddQuery('');
    onNotice('info', `Added "${payload.name}" feed.`);
    void fetchConfigAndArticles(true);
  };

  const handleSendArticle = (art: NewsArticle) => {
    onSendToAi({
      id: `ctx-${Date.now().toString(36)}-${art.id}`,
      kind: 'page',
      title: art.title,
      url: art.url,
      content: `${art.title}\nSource: ${art.sourceName} (${art.feedName})\nPublished: ${art.publishedAt}\nURL: ${art.url}\n\n${art.content || art.description}`,
      sourceLabel: art.feedName,
      capturedAt: new Date().toISOString(),
    });
    onNotice('info', `Sent "${art.title.slice(0, 60)}" to AI Roundtable context.`);
  };

  const handlePinArticle = async (art: NewsArticle) => {
    setActingId(`pin-${art.id}`);
    try {
      await onPinGrabbed(articleToGrabbed(art));
    } finally {
      setActingId(null);
    }
  };

  const handleHarvestArticle = async (art: NewsArticle) => {
    setActingId(`harv-${art.id}`);
    try {
      await onHarvestGrabbed(articleToGrabbed(art));
    } finally {
      setActingId(null);
    }
  };

  const statusDot = (status: string) => {
    if (status === 'ok') return 'bg-emerald-400';
    if (status === 'rate_limited') return 'bg-amber-400';
    if (status === 'auth_error' || status === 'error') return 'bg-red-400';
    return 'bg-slate-600';
  };

  const enabledFeeds = (config?.feeds || []).filter((f) => f.enabled);
  const sliderFeed = sliderFeedId && sliderFeedId !== 'all' ? feedMap.get(sliderFeedId) ?? null : null;

  const renderCard = (art: NewsArticle, overrideDetail?: 1 | 2 | 3) => {
    const feedCfg = feedMap.get(art.feedId);
    const detail: 1 | 2 | 3 = overrideDetail ?? feedCfg?.detailLevel ?? 2;

    return (
      <article
        key={art.id}
        className="group rounded-md border border-slate-800/90 bg-[#0D1117] hover:border-slate-600 transition-colors flex flex-col overflow-hidden"
      >
        {detail >= 2 && art.imageUrl && (
          <button
            type="button"
            onClick={() => setSelectedArticle(art)}
            className="h-36 w-full overflow-hidden bg-[#080A0D] shrink-0 text-left"
          >
            <img
              src={art.imageUrl}
              alt=""
              loading="lazy"
              className="w-full h-full object-cover opacity-90 group-hover:opacity-100 group-hover:scale-[1.02] transition-all"
              onError={(e) => {
                (e.currentTarget as HTMLImageElement).style.display = 'none';
              }}
            />
          </button>
        )}

        <div className="p-3.5 flex-1 flex flex-col gap-2">
          <div className="flex items-center justify-between gap-2 text-[10px] font-mono-tabular text-slate-400">
            <span className="truncate">
              <span className="text-cyan-300 font-semibold">{art.sourceName}</span>
              <span className="text-slate-600"> · </span>
              <span>{art.feedName}</span>
            </span>
            <span className="shrink-0 text-slate-500">{timeAgo(art.publishedAt)}</span>
          </div>

          <button
            type="button"
            onClick={() => setSelectedArticle(art)}
            className="text-left text-sm font-semibold leading-snug text-slate-100 hover:text-amber-300 transition-colors line-clamp-3"
          >
            {art.title}
          </button>

          {detail >= 2 && art.description && (
            <p className={`text-xs leading-relaxed text-slate-400 ${detail === 2 ? 'line-clamp-3' : 'line-clamp-6'}`}>
              {art.description}
            </p>
          )}

          {detail === 3 && (
            <div className="text-[10px] font-mono-tabular text-slate-500 pt-1 space-y-0.5">
              {art.author && <div>By {art.author}</div>}
              <div>
                Category: {art.category} · Weight: {art.priorityWeight}/10 · Lang: {art.language}
              </div>
            </div>
          )}

          <div className="mt-auto pt-2 border-t border-slate-800/70 flex flex-wrap items-center justify-between gap-1 text-xs sm:text-[11px]">
            <div className="flex items-center gap-1">
              <button
                type="button"
                onClick={() => onOpenBrowser(art.url)}
                className="inline-flex items-center gap-1 px-2 py-1.5 sm:px-1.5 sm:py-1 rounded text-cyan-300 hover:text-cyan-200 active:bg-slate-800/70"
              >
                <Globe className="w-3.5 h-3.5 sm:w-3 sm:h-3" />
                Browser
              </button>
              <button
                type="button"
                onClick={() => handleSendArticle(art)}
                className="inline-flex items-center gap-1 px-2 py-1.5 sm:px-1.5 sm:py-1 rounded text-amber-300 hover:text-amber-200 active:bg-slate-800/70"
              >
                <Send className="w-3.5 h-3.5 sm:w-3 sm:h-3" />
                AI
              </button>
            </div>
            <div className="flex items-center gap-1">
              <button
                type="button"
                disabled={actingId === `pin-${art.id}`}
                onClick={() => void handlePinArticle(art)}
                className="inline-flex items-center gap-1 px-2 py-1.5 sm:px-1.5 sm:py-1 rounded text-slate-300 hover:text-slate-100 active:bg-slate-800/70 disabled:opacity-40"
              >
                <BookmarkPlus className="w-3.5 h-3.5 sm:w-3 sm:h-3" />
                Pin
              </button>
              <button
                type="button"
                disabled={actingId === `harv-${art.id}`}
                onClick={() => void handleHarvestArticle(art)}
                className="inline-flex items-center gap-1 px-2 py-1.5 sm:px-1.5 sm:py-1 rounded text-slate-300 hover:text-amber-200 active:bg-slate-800/70 disabled:opacity-40"
              >
                <Sparkles className="w-3.5 h-3.5 sm:w-3 sm:h-3" />
                Harvest
              </button>
            </div>
          </div>
        </div>
      </article>
    );
  };

  return (
    <div className="h-full w-full flex flex-col bg-[#090B0E] overflow-hidden relative">
      {/* Header Toolbar */}
      <div className="shrink-0 px-3 sm:px-5 pt-2.5 sm:pt-4 pb-2.5 sm:pb-3 border-b border-slate-800/90 bg-[#0B0E13] space-y-2.5 sm:space-y-3">
        <div className="flex items-center justify-between gap-2 sm:gap-3">
          <div className="flex items-baseline gap-2.5 min-w-0">
            <h1 className="font-display text-xl sm:text-2xl font-bold tracking-wide text-slate-100 whitespace-nowrap">
              News Wall
            </h1>
            <span className="text-[11px] sm:text-xs font-mono-tabular text-slate-500 truncate">
              {enabledFeeds.length} feeds · {filteredArticles.length} stories
            </span>
          </div>

          {/* Mobile Compact Icon Controls (< md) */}
          <div className="flex md:hidden items-center gap-1 shrink-0">
            <button
              type="button"
              onClick={() => setMobileSearchOpen((v) => !v)}
              className={`min-h-[40px] min-w-[40px] inline-flex items-center justify-center rounded border transition-colors ${
                mobileSearchOpen || filterText
                  ? 'border-cyan-400 bg-cyan-500/15 text-cyan-200'
                  : 'border-slate-800 bg-[#080A0D] text-slate-300'
              }`}
              aria-label="Filter headlines"
            >
              <Search className="w-4 h-4" />
            </button>
            <button
              type="button"
              onClick={() => setSliderFeedId(selectedFeedId === 'all' ? 'all' : selectedFeedId)}
              className="min-h-[40px] min-w-[40px] inline-flex items-center justify-center rounded border border-slate-700 bg-[#080A0D] text-cyan-300"
              aria-label="Feed sliders and details"
            >
              <SlidersHorizontal className="w-4 h-4" />
            </button>
            <button
              type="button"
              onClick={() => setAddOpen(true)}
              className="min-h-[40px] min-w-[40px] inline-flex items-center justify-center rounded bg-amber-500 text-slate-950"
              aria-label="Add news feed"
            >
              <Plus className="w-4 h-4" />
            </button>
            <button
              type="button"
              disabled={refreshing}
              onClick={() => void fetchConfigAndArticles(true)}
              className="min-h-[40px] min-w-[40px] inline-flex items-center justify-center rounded border border-slate-800 bg-[#080A0D] text-slate-300 disabled:opacity-50"
              aria-label="Refresh feeds"
            >
              <RefreshCw className={`w-4 h-4 ${refreshing ? 'animate-spin' : ''}`} />
            </button>
          </div>

          {/* Desktop Controls (>= md) */}
          <div className="hidden md:flex flex-wrap items-center gap-2">
            <div className="hidden lg:block">
              <LlmStatusPill onNotice={(k, t) => onNotice(k, t)} />
            </div>

            <div className="relative">
              <Search className="w-3.5 h-3.5 text-slate-500 absolute left-2.5 top-1/2 -translate-y-1/2" />
              <input
                type="text"
                value={filterText}
                onChange={(e) => setFilterText(e.target.value)}
                placeholder="Filter headlines..."
                className="w-44 lg:w-56 rounded border border-slate-800 bg-[#080A0D] pl-8 pr-2.5 py-1.5 text-xs text-slate-100 placeholder:text-slate-500 focus:outline-none focus:border-cyan-400"
              />
            </div>

            <div className="flex items-center p-0.5 rounded border border-slate-800 bg-[#080A0D] text-[11px]">
              {(['grid', 'columns', 'compact'] as NewsWallLayoutMode[]).map((m) => (
                <button
                  key={m}
                  type="button"
                  onClick={() => void changeLayout(m)}
                  className={`px-2 py-1 rounded capitalize transition-colors ${
                    layoutMode === m ? 'bg-slate-800 text-cyan-200 font-medium' : 'text-slate-400 hover:text-slate-200'
                  }`}
                >
                  {m === 'columns' ? 'By Feed' : m}
                </button>
              ))}
            </div>

            <button
              type="button"
              onClick={() => setSliderFeedId('all')}
              className="inline-flex items-center gap-1.5 px-2.5 py-1.5 rounded border border-slate-700 hover:border-cyan-400 text-xs text-cyan-200 whitespace-nowrap"
            >
              <SlidersHorizontal className="w-3.5 h-3.5" />
              Sliders
            </button>

            <button
              type="button"
              onClick={() => setAddOpen(true)}
              className="inline-flex items-center gap-1 px-2.5 py-1.5 rounded bg-amber-500 hover:bg-amber-400 text-xs font-semibold text-slate-950 whitespace-nowrap"
            >
              <Plus className="w-3.5 h-3.5" />
              Add Feed
            </button>

            <button
              type="button"
              disabled={refreshing}
              onClick={() => void fetchConfigAndArticles(true)}
              className="inline-flex items-center gap-1.5 px-2.5 py-1.5 rounded border border-slate-700 hover:border-slate-500 text-xs text-slate-200 disabled:opacity-50 whitespace-nowrap"
            >
              <RefreshCw className={`w-3.5 h-3.5 ${refreshing ? 'animate-spin' : ''}`} />
              Refresh
            </button>
          </div>
        </div>

        {/* Collapsible Mobile Search & Layout Strip (< md) */}
        {mobileSearchOpen && (
          <div className="flex md:hidden items-center gap-2">
            <div className="relative flex-1 min-w-0">
              <Search className="w-3.5 h-3.5 text-slate-500 absolute left-2.5 top-1/2 -translate-y-1/2" />
              <input
                type="text"
                value={filterText}
                onChange={(e) => setFilterText(e.target.value)}
                placeholder="Filter headlines..."
                className="w-full rounded border border-slate-700 bg-[#080A0D] pl-8 pr-8 py-2 text-xs text-slate-100 placeholder:text-slate-500 focus:outline-none focus:border-cyan-400"
              />
              {filterText && (
                <button
                  type="button"
                  onClick={() => setFilterText('')}
                  className="absolute right-2 top-1/2 -translate-y-1/2 text-slate-400"
                  aria-label="Clear filter"
                >
                  <X className="w-3.5 h-3.5" />
                </button>
              )}
            </div>
            <div className="flex items-center p-0.5 rounded border border-slate-800 bg-[#080A0D] text-[11px] shrink-0">
              {(['grid', 'compact'] as NewsWallLayoutMode[]).map((m) => (
                <button
                  key={m}
                  type="button"
                  onClick={() => void changeLayout(m)}
                  className={`px-2.5 py-1.5 rounded capitalize ${
                    layoutMode === m ? 'bg-slate-800 text-cyan-200 font-medium' : 'text-slate-400'
                  }`}
                >
                  {m}
                </button>
              ))}
            </div>
          </div>
        )}

        {/* Feed Tabs + Direct Per-Feed Slider Trigger */}
        <div className="flex items-center gap-1.5 sm:gap-2 overflow-x-auto no-scrollbar pb-0.5 text-xs">
          <button
            type="button"
            onClick={() => setSelectedFeedId('all')}
            className={`min-h-[36px] sm:min-h-0 px-3 py-1.5 sm:py-1 rounded border whitespace-nowrap shrink-0 transition-colors ${
              selectedFeedId === 'all'
                ? 'border-cyan-400 bg-cyan-500/10 text-cyan-200 font-medium'
                : 'border-slate-800 bg-[#080A0D] text-slate-400 hover:text-slate-200'
            }`}
          >
            All ({articles.length})
          </button>

          {enabledFeeds.map((f) => {
            const sum = summaryMap.get(f.id);
            const active = selectedFeedId === f.id;
            const count = sum?.count ?? f.articleCount;
            return (
              <div
                key={f.id}
                className={`inline-flex items-center rounded border shrink-0 transition-colors ${
                  active
                    ? 'border-amber-400/80 bg-amber-500/10 text-amber-200'
                    : 'border-slate-800 bg-[#080A0D] text-slate-300 hover:border-slate-600'
                }`}
              >
                <button
                  type="button"
                  onClick={() => setSelectedFeedId(f.id)}
                  className="min-h-[36px] sm:min-h-0 inline-flex items-center gap-1.5 pl-2.5 pr-1.5 py-1.5 sm:py-1 whitespace-nowrap"
                >
                  <span className={`w-1.5 h-1.5 rounded-full ${statusDot(sum?.status ?? f.status)}`} />
                  <span className="font-medium">{f.name}</span>
                  <span className="font-mono-tabular text-[10px] text-slate-500">{count}</span>
                </button>
                <button
                  type="button"
                  onClick={() => setSliderFeedId(f.id)}
                  title={`${f.name} slider & details`}
                  aria-label={`${f.name} slider and details`}
                  className="min-h-[36px] sm:min-h-0 pr-2.5 pl-1.5 py-1.5 sm:py-1 text-slate-400 hover:text-cyan-300"
                >
                  <SlidersHorizontal className="w-3.5 h-3.5 sm:w-3 sm:h-3" />
                </button>
              </div>
            );
          })}
        </div>

        {/* Inline Per-Feed Quick Sliders Bar (tablet/desktop; mobile taps Sliders drawer for full touch controls) */}
        {selectedFeedId !== 'all' && feedMap.get(selectedFeedId) && (() => {
          const f = feedMap.get(selectedFeedId)!;
          const sum = summaryMap.get(f.id);
          return (
            <div className="hidden sm:grid rounded border border-slate-800/90 bg-[#080A0D] px-3.5 py-2.5 sm:grid-cols-2 lg:grid-cols-5 gap-3 items-center text-[11px]">
              <div className="space-y-0.5">
                <div className="flex justify-between">
                  <span className="text-slate-400">Articles Limit</span>
                  <span className="font-mono-tabular text-cyan-300">{f.limit}</span>
                </div>
                <input
                  type="range"
                  min={3}
                  max={30}
                  value={f.limit}
                  onChange={(e) => void patchFeedSlider(f.id, { limit: Number(e.target.value) }, true)}
                  className="w-full accent-cyan-400"
                />
              </div>
              <div className="space-y-0.5">
                <div className="flex justify-between">
                  <span className="text-slate-400">Detail Level</span>
                  <span className="font-mono-tabular text-amber-300">{DETAIL_NAMES[f.detailLevel]}</span>
                </div>
                <input
                  type="range"
                  min={1}
                  max={3}
                  value={f.detailLevel}
                  onChange={(e) => void patchFeedSlider(f.id, { detailLevel: Number(e.target.value) })}
                  className="w-full accent-amber-400"
                />
              </div>
              <div className="space-y-0.5">
                <div className="flex justify-between">
                  <span className="text-slate-400">Refresh Interval</span>
                  <span className="font-mono-tabular text-cyan-300">{f.refreshIntervalMin}m</span>
                </div>
                <input
                  type="range"
                  min={5}
                  max={120}
                  step={5}
                  value={f.refreshIntervalMin}
                  onChange={(e) => void patchFeedSlider(f.id, { refreshIntervalMin: Number(e.target.value) })}
                  className="w-full accent-cyan-400"
                />
              </div>
              <div className="space-y-0.5">
                <div className="flex justify-between">
                  <span className="text-slate-400">Priority Weight</span>
                  <span className="font-mono-tabular text-emerald-300">{f.priorityWeight}/10</span>
                </div>
                <input
                  type="range"
                  min={1}
                  max={10}
                  value={f.priorityWeight}
                  onChange={(e) => void patchFeedSlider(f.id, { priorityWeight: Number(e.target.value) })}
                  className="w-full accent-emerald-400"
                />
              </div>
              <div className="font-mono-tabular text-[10px] text-slate-400 space-y-0.5">
                <div>Status: <span className={sum?.status === 'ok' ? 'text-emerald-400' : 'text-amber-300'}>{sum?.status ?? f.status}</span> · {f.lastLatencyMs !== null ? `${f.lastLatencyMs}ms` : '—'}</div>
                <div className="truncate text-slate-500">
                  {sum?.error || `${f.category}${f.query ? ` · q=${f.query}` : ''}`}
                </div>
              </div>
            </div>
          );
        })()}
      </div>

      {/* Main Feed Canvas */}
      <div className="flex-1 min-h-0 overflow-y-auto p-3 sm:p-5">
        {loading ? (
          <div className="py-24 text-center text-sm font-mono-tabular text-slate-400">
            Fetching live news feeds...
          </div>
        ) : filteredArticles.length === 0 ? (
          <div className="py-24 text-center space-y-3 text-slate-400">
            <p className="text-sm">No articles match the current feed filters.</p>
            <div className="flex justify-center gap-2">
              <button
                type="button"
                onClick={() => setSliderFeedId('all')}
                className="px-3 py-1.5 rounded border border-slate-700 hover:border-cyan-400 text-xs text-cyan-200"
              >
                Inspect Feed Sliders
              </button>
              <button
                type="button"
                onClick={() => void fetchConfigAndArticles(true)}
                className="px-3 py-1.5 rounded bg-amber-500 hover:bg-amber-400 text-xs font-semibold text-slate-950"
              >
                Refresh Feeds
              </button>
            </div>
          </div>
        ) : layoutMode === 'columns' ? (
          <div className="grid grid-cols-1 md:grid-cols-2 xl:grid-cols-4 gap-4 items-start">
            {enabledFeeds
              .filter((f) => selectedFeedId === 'all' || f.id === selectedFeedId)
              .map((f) => {
                const feedArts = filteredArticles.filter((a) => a.feedId === f.id);
                const sum = summaryMap.get(f.id);
                return (
                  <div key={f.id} className="space-y-3 min-w-0">
                    <div className="flex items-center justify-between border-b border-slate-800 pb-2">
                      <div className="flex items-center gap-2 min-w-0">
                        <span className={`w-2 h-2 rounded-full shrink-0 ${statusDot(sum?.status ?? f.status)}`} />
                        <span className="font-display text-base font-semibold text-slate-100 truncate">
                          {f.name}
                        </span>
                      </div>
                      <button
                        type="button"
                        onClick={() => setSliderFeedId(f.id)}
                        className="p-1 text-slate-400 hover:text-cyan-300 shrink-0"
                        title="Feed sliders & details"
                      >
                        <SlidersHorizontal className="w-3.5 h-3.5" />
                      </button>
                    </div>
                    {sum?.error && (
                      <div className="rounded border border-red-500/30 bg-red-950/20 px-2.5 py-2 text-[11px] text-red-300">
                        {sum.error}
                      </div>
                    )}
                    <div className="space-y-3">
                      {feedArts.map((a) => renderCard(a))}
                    </div>
                  </div>
                );
              })}
          </div>
        ) : layoutMode === 'compact' ? (
          <div className="max-w-5xl mx-auto divide-y divide-slate-800/80 rounded-md border border-slate-800 bg-[#0D1117]">
            {filteredArticles.map((art) => (
              <div
                key={art.id}
                className="px-4 py-2.5 flex flex-wrap items-center justify-between gap-3 hover:bg-[#11161F] transition-colors"
              >
                <div className="min-w-0 flex-1 space-y-0.5">
                  <button
                    type="button"
                    onClick={() => setSelectedArticle(art)}
                    className="text-left text-sm font-medium text-slate-100 hover:text-amber-300 truncate block w-full"
                  >
                    {art.title}
                  </button>
                  <div className="text-[11px] font-mono-tabular text-slate-500">
                    <span className="text-cyan-300">{art.sourceName}</span> · {art.feedName} · {timeAgo(art.publishedAt)}
                  </div>
                </div>
                <div className="flex items-center gap-3 text-[11px] shrink-0">
                  <button type="button" onClick={() => onOpenBrowser(art.url)} className="text-cyan-300 hover:underline">
                    Browser
                  </button>
                  <button type="button" onClick={() => handleSendArticle(art)} className="text-amber-300 hover:underline">
                    AI
                  </button>
                  <button type="button" onClick={() => void handlePinArticle(art)} className="text-slate-300 hover:underline">
                    Pin
                  </button>
                </div>
              </div>
            ))}
          </div>
        ) : (
          <div className="grid grid-cols-1 md:grid-cols-2 lg:grid-cols-3 xl:grid-cols-4 gap-4">
            {filteredArticles.map((art) => renderCard(art))}
          </div>
        )}
      </div>

      {/* SLIDE-OVER DRAWER: Per-Feed Sliders & Diagnostics */}
      {sliderFeedId !== null && (
        <aside className="fixed inset-0 md:inset-y-0 md:left-auto md:right-0 z-50 w-full md:w-[460px] flex flex-col border-l border-slate-700/80 bg-[#0A0D12]/98 md:bg-[#0A0D12]/95 backdrop-blur-xl shadow-2xl shadow-black/70 pb-safe">
          <div className="shrink-0 h-12 px-4 border-b border-slate-800 flex items-center justify-between gap-2">
            <span className="font-display text-lg font-semibold text-slate-100 truncate">
              {sliderFeed ? `${sliderFeed.name} — Slider & Details` : 'All Feed Sliders & Details'}
            </span>
            <button
              type="button"
              onClick={() => setSliderFeedId(null)}
              className="min-h-[44px] min-w-[44px] inline-flex items-center justify-center text-slate-400 hover:text-slate-100 shrink-0"
              aria-label="Close sliders drawer"
            >
              <X className="w-5 h-5" />
            </button>
          </div>
          <div className="flex-1 overflow-y-auto p-4 space-y-4 text-xs">
            {(sliderFeed ? [sliderFeed] : config?.feeds || []).map((f) => {
              const sum = summaryMap.get(f.id);
              return (
                <div key={f.id} className="rounded-md border border-slate-800 bg-[#0D1117] p-3.5 space-y-3">
                  <div className="flex items-start justify-between gap-2">
                    <div>
                      <div className="flex items-center gap-2">
                        <span className={`w-2 h-2 rounded-full ${statusDot(sum?.status ?? f.status)}`} />
                        <span className="font-semibold text-slate-100">{f.name}</span>
                      </div>
                      <div className="text-[10px] font-mono-tabular text-slate-500 mt-0.5">
                        {f.type} · {f.maskedKey} · {f.requestsToday} req today
                      </div>
                    </div>
                    <input
                      type="checkbox"
                      checked={f.enabled}
                      onChange={(e) => void patchFeedSlider(f.id, { enabled: e.target.checked })}
                      className="accent-cyan-400"
                      aria-label={`Toggle ${f.name}`}
                    />
                  </div>

                  {/* Diagnostic Details */}
                  <div className="rounded border border-slate-800/80 bg-[#080A0D] p-2.5 text-[11px] font-mono-tabular space-y-1 text-slate-300">
                    <div className="flex justify-between">
                      <span className="text-slate-500">Status</span>
                      <span className={(sum?.status ?? f.status) === 'ok' ? 'text-emerald-400' : 'text-amber-300'}>
                        {sum?.status ?? f.status}
                      </span>
                    </div>
                    <div className="flex justify-between">
                      <span className="text-slate-500">Cached Articles</span>
                      <span>{sum?.count ?? f.articleCount}</span>
                    </div>
                    <div className="flex justify-between">
                      <span className="text-slate-500">Last Latency</span>
                      <span>{f.lastLatencyMs !== null ? `${f.lastLatencyMs}ms` : '—'}</span>
                    </div>
                    <div className="flex justify-between">
                      <span className="text-slate-500">Category / Locale</span>
                      <span>{f.category}{f.country ? ` · ${f.country.toUpperCase()}` : ''}</span>
                    </div>
                    {f.query && (
                      <div className="flex justify-between">
                        <span className="text-slate-500">Query Filter</span>
                        <span className="text-cyan-300 truncate max-w-[180px]">{f.query}</span>
                      </div>
                    )}
                    {(sum?.error || f.lastError) && (
                      <div className="text-red-300/90 pt-1 break-words">{sum?.error || f.lastError}</div>
                    )}
                  </div>

                  {/* 4 Live Sliders */}
                  <div className="space-y-2.5">
                    <div className="space-y-1">
                      <div className="flex justify-between">
                        <span className="text-slate-400">Articles Limit</span>
                        <span className="font-mono-tabular text-cyan-300">{f.limit}</span>
                      </div>
                      <input
                        type="range"
                        min={3}
                        max={30}
                        value={f.limit}
                        onChange={(e) => void patchFeedSlider(f.id, { limit: Number(e.target.value) }, true)}
                        className="w-full accent-cyan-400"
                      />
                    </div>
                    <div className="space-y-1">
                      <div className="flex justify-between">
                        <span className="text-slate-400">Auto-Refresh Interval</span>
                        <span className="font-mono-tabular text-cyan-300">{f.refreshIntervalMin} min</span>
                      </div>
                      <input
                        type="range"
                        min={5}
                        max={120}
                        step={5}
                        value={f.refreshIntervalMin}
                        onChange={(e) => void patchFeedSlider(f.id, { refreshIntervalMin: Number(e.target.value) })}
                        className="w-full accent-cyan-400"
                      />
                    </div>
                    <div className="space-y-1">
                      <div className="flex justify-between">
                        <span className="text-slate-400">Card Detail Level</span>
                        <span className="font-mono-tabular text-amber-300">{DETAIL_NAMES[f.detailLevel]}</span>
                      </div>
                      <input
                        type="range"
                        min={1}
                        max={3}
                        value={f.detailLevel}
                        onChange={(e) => void patchFeedSlider(f.id, { detailLevel: Number(e.target.value) })}
                        className="w-full accent-amber-400"
                      />
                    </div>
                    <div className="space-y-1">
                      <div className="flex justify-between">
                        <span className="text-slate-400">Priority Weight</span>
                        <span className="font-mono-tabular text-emerald-300">{f.priorityWeight} / 10</span>
                      </div>
                      <input
                        type="range"
                        min={1}
                        max={10}
                        value={f.priorityWeight}
                        onChange={(e) => void patchFeedSlider(f.id, { priorityWeight: Number(e.target.value) })}
                        className="w-full accent-emerald-400"
                      />
                    </div>
                  </div>
                </div>
              );
            })}

            <button
              type="button"
              onClick={() => {
                setSliderFeedId(null);
                onOpenSettingsFeeds();
              }}
              className="w-full py-2 rounded border border-slate-700 hover:border-cyan-400 text-xs text-cyan-200"
            >
              Open Full News Feeds Manager in Settings
            </button>
          </div>
        </aside>
      )}

      {/* SLIDE-OVER DRAWER: Article Details */}
      {selectedArticle && (
        <aside className="fixed inset-0 md:inset-y-0 md:left-auto md:right-0 z-50 w-full md:w-[520px] flex flex-col border-l border-slate-700/80 bg-[#0A0D12]/98 md:bg-[#0A0D12]/95 backdrop-blur-xl shadow-2xl shadow-black/70 pb-safe">
          <div className="shrink-0 h-12 px-4 border-b border-slate-800 flex items-center justify-between gap-2">
            <span className="text-xs font-mono-tabular text-cyan-300 truncate">
              {selectedArticle.sourceName} · {selectedArticle.feedName}
            </span>
            <button
              type="button"
              onClick={() => setSelectedArticle(null)}
              className="min-h-[44px] min-w-[44px] inline-flex items-center justify-center text-slate-400 hover:text-slate-100 shrink-0"
              aria-label="Close article details"
            >
              <X className="w-5 h-5" />
            </button>
          </div>
          <div className="flex-1 overflow-y-auto p-5 space-y-4">
            {selectedArticle.imageUrl && (
              <img
                src={selectedArticle.imageUrl}
                alt=""
                className="w-full max-h-60 object-cover rounded border border-slate-800"
              />
            )}
            <h2 className="font-display text-2xl font-semibold leading-snug text-slate-100">
              {selectedArticle.title}
            </h2>
            <div className="text-xs font-mono-tabular text-slate-400 space-y-0.5">
              {selectedArticle.author && <div>Author: {selectedArticle.author}</div>}
              <div>Published: {selectedArticle.publishedAt.slice(0, 19).replace('T', ' ')} UTC</div>
              <div>Category: {selectedArticle.category} · Priority: {selectedArticle.priorityWeight}/10</div>
            </div>
            <p className="text-sm leading-relaxed text-slate-300 whitespace-pre-wrap">
              {selectedArticle.content || selectedArticle.description || 'Open in Browser or click Send to AI to extract the full article text.'}
            </p>
            <div className="flex flex-wrap gap-2 pt-3 border-t border-slate-800">
              <button
                type="button"
                onClick={() => onOpenBrowser(selectedArticle.url)}
                className="inline-flex items-center gap-1.5 px-3 py-1.5 rounded border border-cyan-500/50 hover:bg-cyan-500/15 text-xs text-cyan-200"
              >
                <Globe className="w-3.5 h-3.5" />
                Open in Browser
              </button>
              <button
                type="button"
                onClick={() => handleSendArticle(selectedArticle)}
                className="inline-flex items-center gap-1.5 px-3 py-1.5 rounded bg-amber-500 hover:bg-amber-400 text-xs font-semibold text-slate-950"
              >
                <Send className="w-3.5 h-3.5" />
                Send to AI
              </button>
              <button
                type="button"
                onClick={() => void handlePinArticle(selectedArticle)}
                className="inline-flex items-center gap-1.5 px-3 py-1.5 rounded border border-slate-700 hover:border-slate-500 text-xs text-slate-200"
              >
                <BookmarkPlus className="w-3.5 h-3.5" />
                Pin to Wall
              </button>
              <button
                type="button"
                onClick={() => void handleHarvestArticle(selectedArticle)}
                className="inline-flex items-center gap-1.5 px-3 py-1.5 rounded border border-slate-700 hover:border-amber-400 text-xs text-amber-200"
              >
                <Sparkles className="w-3.5 h-3.5" />
                Run Harvester
              </button>
              <a
                href={selectedArticle.url}
                target="_blank"
                rel="noopener noreferrer"
                className="inline-flex items-center gap-1 px-2.5 py-1.5 text-xs text-slate-400 hover:text-slate-200"
              >
                <ExternalLink className="w-3 h-3" />
                Source
              </a>
            </div>
          </div>
        </aside>
      )}

      {/* ADD FEED MODAL */}
      {addOpen && (
        <div className="fixed inset-0 z-50 bg-black/75 backdrop-blur-sm flex items-center justify-center p-3 sm:p-4">
          <div className="w-full max-w-lg max-h-[90dvh] overflow-y-auto rounded-md border border-slate-700 bg-[#0C1016] p-4 sm:p-5 space-y-4 text-xs shadow-2xl">
            <div className="flex items-center justify-between border-b border-slate-800 pb-2.5">
              <h3 className="font-display text-xl font-semibold text-slate-100">Add News Feed</h3>
              <button
                type="button"
                onClick={() => setAddOpen(false)}
                className="min-h-[40px] min-w-[40px] inline-flex items-center justify-center text-slate-400 hover:text-slate-100"
                aria-label="Close add feed modal"
              >
                <X className="w-5 h-5" />
              </button>
            </div>

            <div className="space-y-3">
              <div className="grid grid-cols-1 sm:grid-cols-2 gap-3">
                <div>
                  <label className="block text-[11px] text-slate-400 mb-1">Provider Type</label>
                  <select
                    value={addType}
                    onChange={(e) => {
                      const t = e.target.value as NewsFeedType;
                      setAddType(t);
                      if (t === 'newsapi_org') setAddUrl('https://newsapi.org/v2/top-headlines');
                      else if (t === 'thenewsapi') setAddUrl('https://api.thenewsapi.com/v1/news/top');
                      else setAddUrl('');
                    }}
                    className="w-full rounded border border-slate-700 bg-[#080A0D] px-2.5 py-1.5 text-slate-100"
                  >
                    <option value="rss">RSS / Atom Feed (no key)</option>
                    <option value="newsapi_org">NewsAPI.org</option>
                    <option value="thenewsapi">TheNewsAPI.com (newsapi.com)</option>
                    <option value="custom_json">Custom JSON Endpoint</option>
                  </select>
                </div>
                <div>
                  <label className="block text-[11px] text-slate-400 mb-1">Category</label>
                  <select
                    value={addCategory}
                    onChange={(e) => setAddCategory(e.target.value)}
                    className="w-full rounded border border-slate-700 bg-[#080A0D] px-2.5 py-1.5 text-slate-100"
                  >
                    {['general', 'world', 'politics', 'business', 'tech', 'science', 'health', 'investigation'].map((c) => (
                      <option key={c} value={c}>
                        {c}
                      </option>
                    ))}
                  </select>
                </div>
              </div>

              <input
                value={addName}
                onChange={(e) => setAddName(e.target.value)}
                placeholder="Feed display name"
                className="w-full rounded border border-slate-700 bg-[#080A0D] px-3 py-2 text-slate-100"
              />

              {(addType === 'rss' || addType === 'custom_json') && (
                <input
                  type="url"
                  value={addUrl}
                  onChange={(e) => setAddUrl(e.target.value)}
                  placeholder="https://example.com/feed.xml"
                  className="w-full rounded border border-slate-700 bg-[#080A0D] px-3 py-2 font-mono-tabular text-slate-100"
                />
              )}

              {addType !== 'rss' && (
                <input
                  type="password"
                  autoComplete="off"
                  value={addKey}
                  onChange={(e) => setAddKey(e.target.value)}
                  placeholder="API Key / Token"
                  className="w-full rounded border border-slate-700 bg-[#080A0D] px-3 py-2 font-mono-tabular text-slate-100"
                />
              )}

              <input
                value={addQuery}
                onChange={(e) => setAddQuery(e.target.value)}
                placeholder="Optional keyword filter (e.g. DOJ, aviation, semiconductor)"
                className="w-full rounded border border-slate-700 bg-[#080A0D] px-3 py-2 text-slate-100"
              />

              <div className="pt-2 border-t border-slate-800 space-y-1.5">
                <div className="text-[11px] text-slate-500">One-click public RSS presets:</div>
                <div className="flex flex-wrap gap-1.5">
                  {QUICK_RSS_PRESETS.map((p) => (
                    <button
                      key={p.name}
                      type="button"
                      onClick={() => void handleQuickAdd(p)}
                      className="px-2.5 py-1 rounded border border-slate-700 hover:border-cyan-400 text-[11px] text-slate-300"
                    >
                      + {p.name}
                    </button>
                  ))}
                </div>
              </div>
            </div>

            <div className="flex justify-end gap-2 pt-2">
              <button type="button" onClick={() => setAddOpen(false)} className="px-3 py-1.5 text-slate-400 hover:text-slate-200">
                Cancel
              </button>
              <button
                type="button"
                onClick={() => void handleQuickAdd()}
                className="px-4 py-1.5 rounded bg-amber-500 hover:bg-amber-400 font-semibold text-slate-950"
              >
                Add Feed
              </button>
            </div>
          </div>
        </div>
      )}
    </div>
  );
}
