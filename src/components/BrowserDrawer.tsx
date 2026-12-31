import { useCallback, useEffect, useRef, useState } from 'react';
import {
  ArrowLeft,
  ArrowRight,
  BookmarkPlus,
  FileText,
  Globe,
  Maximize2,
  Minimize2,
  RotateCw,
  Search,
  Send,
  Sparkles,
  X,
} from 'lucide-react';
import type {
  AiContextItem,
  BrowserSettings,
  GrabbedPageResult,
  SearchProviderId,
  SearchTuningSettings,
  WebSearchResponse,
} from '../types';
import { LlmStatusPill } from './LlmStatusPill';

declare global {
  interface Window {
    Ultraviolet?: {
      codec: {
        xor: {
          encode: (str: string) => string;
          decode: (str: string) => string;
        };
      };
    };
    __uv$config?: {
      prefix: string;
      bare?: string;
      encodeUrl: (str: string) => string;
      decodeUrl: (str: string) => string;
    };
    BareMux?: {
      BareMuxConnection: new (workerPath: string) => {
        setTransport: (path: string, args: unknown[]) => Promise<void>;
        getTransport: () => Promise<string>;
      };
    };
  }
}

interface BrowserDrawerProps {
  open: boolean;
  initialUrl?: string;
  aiContextCount: number;
  onClose: () => void;
  onSendToAi: (item: AiContextItem) => void;
  onPinReceipt: (grabbed: GrabbedPageResult) => Promise<void>;
  onHarvestGrabbed: (grabbed: GrabbedPageResult) => Promise<void>;
  onNotice: (kind: 'info' | 'warn' | 'error', text: string) => void;
}

function loadScriptOnce(src: string): Promise<void> {
  return new Promise((resolve, reject) => {
    const existing = document.querySelector(`script[data-uv-src="${src}"]`) as HTMLScriptElement | null;
    if (existing) {
      if (existing.dataset.loaded === 'true') {
        resolve();
        return;
      }
      existing.addEventListener('load', () => resolve(), { once: true });
      existing.addEventListener('error', () => reject(new Error(`Failed to load ${src}`)), { once: true });
      return;
    }
    const script = document.createElement('script');
    script.src = src;
    script.async = true;
    script.dataset.uvSrc = src;
    script.onload = () => {
      script.dataset.loaded = 'true';
      resolve();
    };
    script.onerror = () => reject(new Error(`Failed to load ${src}`));
    document.head.appendChild(script);
  });
}

function normalizeInputUrl(raw: string): string {
  const t = raw.trim();
  if (!t) return '';
  if (/^https?:\/\//i.test(t)) return t;
  if (/^[^\s]+\.[^\s]+/.test(t)) return `https://${t}`;
  return `https://duckduckgo.com/?q=${encodeURIComponent(t)}`;
}

export function BrowserDrawer({
  open,
  initialUrl,
  aiContextCount,
  onClose,
  onSendToAi,
  onPinReceipt,
  onHarvestGrabbed,
  onNotice,
}: BrowserDrawerProps) {
  const [mode, setMode] = useState<'proxy' | 'readable' | 'search'>('proxy');
  const [wide, setWide] = useState<'compact' | 'wide' | 'full'>('compact');
  const [urlInput, setUrlInput] = useState('https://example.org');
  const [history, setHistory] = useState<string[]>([]);
  const [historyIdx, setHistoryIdx] = useState(-1);
  const [proxySrc, setProxySrc] = useState('');
  const [swState, setSwState] = useState<'idle' | 'initializing' | 'ready' | 'unavailable'>('idle');
  const [swMessage, setSwMessage] = useState('');
  const [reloadTick, setReloadTick] = useState(0);
  const [grabbing, setGrabbing] = useState(false);
  const [grabbed, setGrabbed] = useState<GrabbedPageResult | null>(null);
  const [acting, setActing] = useState<'pin' | 'harvest' | null>(null);

  // Integrated multi-provider search tab
  const [searchQuery, setSearchQuery] = useState('');
  const [searchProvider, setSearchProvider] = useState<'' | SearchProviderId>('');
  const [searching, setSearching] = useState(false);
  const [searchResp, setSearchResp] = useState<WebSearchResponse | null>(null);
  const [browserSettings, setBrowserSettings] = useState<BrowserSettings | null>(null);
  const [searchTuning, setSearchTuning] = useState<SearchTuningSettings | null>(null);

  const iframeRef = useRef<HTMLIFrameElement | null>(null);

  const ensureUltraviolet = useCallback(async (): Promise<boolean> => {
    if (swState === 'ready') return true;
    setSwState('initializing');
    setSwMessage('Initializing Ultraviolet service worker...');
    try {
      await loadScriptOnce('/uv/uv.bundle.js');
      await loadScriptOnce('/uv/uv.config.js');
      await loadScriptOnce('/baremux/index.js');

      if (!('serviceWorker' in navigator)) {
        setSwState('unavailable');
        setSwMessage('Service workers are unavailable in this browser context. Use Readable View or open on your VPS.');
        return false;
      }

      const reg = await navigator.serviceWorker.register('/uv/sw.js', {
        scope: '/uv/service/',
      });
      if (reg.installing) {
        await new Promise<void>((resolve) => {
          const worker = reg.installing!;
          worker.addEventListener('statechange', () => {
            if (worker.state === 'activated' || worker.state === 'redundant') resolve();
          });
          window.setTimeout(resolve, 2500);
        });
      }

      if (window.BareMux?.BareMuxConnection) {
        const conn = new window.BareMux.BareMuxConnection('/baremux/worker.js');
        const bareUrl = `${window.location.origin}/bare/`;
        await conn.setTransport('/baremod/index.mjs', [bareUrl]);
      }

      setSwState('ready');
      setSwMessage('');
      return true;
    } catch (err) {
      setSwState('unavailable');
      setSwMessage(
        err instanceof Error
          ? `Proxy worker notice: ${err.message}. You can still extract any URL or YouTube transcript with Readable View.`
          : 'Proxy worker could not start in this frame. Readable View works directly via the server.'
      );
      return false;
    }
  }, [swState]);

  const encodeForUv = useCallback((targetUrl: string): string => {
    const cfg = window.__uv$config;
    if (cfg?.encodeUrl) {
      return `${cfg.prefix}${cfg.encodeUrl(targetUrl)}`;
    }
    return `/uv/service/${encodeURIComponent(targetUrl)}`;
  }, []);

  const navigate = useCallback(
    async (raw: string, pushHistory = true) => {
      const target = normalizeInputUrl(raw);
      if (!target) return;
      setUrlInput(target);
      setGrabbed(null);
      if (pushHistory) {
        setHistory((prev) => [...prev.slice(0, historyIdx + 1), target]);
        setHistoryIdx((idx) => idx + 1);
      }
      const ok = await ensureUltraviolet();
      if (ok) {
        setProxySrc(encodeForUv(target));
        setReloadTick((t) => t + 1);
        setMode('proxy');
      } else {
        // Gracefully show readable view when SW cannot register
        setMode('readable');
        setGrabbing(true);
        try {
          const res = await fetch('/api/grab', {
            method: 'POST',
            headers: { 'Content-Type': 'application/json' },
            body: JSON.stringify({ url: target }),
          });
          const data = await res.json();
          if (!res.ok) throw new Error(data.error || 'Could not extract page.');
          setGrabbed(data as GrabbedPageResult);
        } catch (err) {
          onNotice('error', err instanceof Error ? err.message : 'Grab failed.');
        } finally {
          setGrabbing(false);
        }
      }
    },
    [encodeForUv, ensureUltraviolet, historyIdx, onNotice]
  );

  // Navigate when parent passes a new URL to open and load saved browser/search settings
  useEffect(() => {
    if (!open) return;
    fetch('/api/llm/config')
      .then((r) => (r.ok ? r.json() : null))
      .then((d) => {
        if (d?.browser) {
          setBrowserSettings(d.browser as BrowserSettings);
          if (!initialUrl && (!history.length || urlInput === 'https://example.org')) {
            setUrlInput(d.browser.homeUrl || 'https://example.org');
          }
        }
      })
      .catch(() => undefined);
    fetch('/api/search/config')
      .then((r) => (r.ok ? r.json() : null))
      .then((d) => {
        if (d?.tuning) setSearchTuning(d.tuning as SearchTuningSettings);
      })
      .catch(() => undefined);
    if (initialUrl && initialUrl.trim()) {
      void navigate(initialUrl.trim(), true);
    } else if (swState === 'idle') {
      void ensureUltraviolet();
    }
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [open, initialUrl]);

  const currentUrl = history[historyIdx] || urlInput;

  const handleGrab = async (sendImmediately: boolean) => {
    const target = normalizeInputUrl(urlInput || currentUrl);
    if (!target) return;
    setGrabbing(true);
    try {
      const res = await fetch('/api/grab', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ url: target }),
      });
      const data = await res.json();
      if (!res.ok) throw new Error(data.error || 'Could not extract content from URL.');
      const result = data as GrabbedPageResult;
      setGrabbed(result);
      if (sendImmediately) {
        onSendToAi({
          id: `ctx-${Date.now().toString(36)}`,
          kind: result.kind,
          title: result.title,
          url: result.url,
          content: result.text,
          sourceLabel: result.source,
          capturedAt: new Date().toISOString(),
        });
        onNotice(
          'info',
          `Sent ${result.kind === 'youtube' ? 'YouTube transcript' : 'page content'} "${result.title}" (${result.charCount.toLocaleString()} chars) to AI context.`
        );
      } else {
        setMode('readable');
      }
    } catch (err) {
      onNotice('error', err instanceof Error ? err.message : 'Failed to grab page content.');
    } finally {
      setGrabbing(false);
    }
  };

  const handleWebSearch = async (feedImmediately: boolean) => {
    const q = searchQuery.trim();
    if (!q) return;
    setSearching(true);
    try {
      const res = await fetch('/api/search', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          query: q,
          provider: searchProvider || undefined,
          maxResults: searchTuning?.maxResults ?? 8,
        }),
      });
      const data = await res.json();
      if (!res.ok) throw new Error(data.error || 'Web search failed.');
      const payload = data as WebSearchResponse;
      setSearchResp(payload);
      const autoCount = !feedImmediately && searchTuning?.autoFeedTopN ? searchTuning.autoFeedTopN : 0;
      const shouldFeed = feedImmediately || autoCount > 0;
      if (shouldFeed && payload.results.length > 0) {
        const subset = feedImmediately ? payload.results : payload.results.slice(0, autoCount);
        const formatted = subset
          .map((r, i) => `${i + 1}. ${r.title}\n   ${r.url}\n   ${r.snippet}`)
          .join('\n\n');
        onSendToAi({
          id: `ctx-${Date.now().toString(36)}`,
          kind: 'search',
          title: `Search: ${q}`,
          url: subset[0]?.url || '',
          content: formatted,
          sourceLabel: `${payload.usedProvider}${payload.fallbackTriggered ? ' (failover)' : ''}`,
          capturedAt: new Date().toISOString(),
        });
        onNotice(
          'info',
          `Fed ${subset.length} search result${subset.length === 1 ? '' : 's'} (${payload.usedProvider}) into AI context.`
        );
      }
    } catch (err) {
      onNotice('error', err instanceof Error ? err.message : 'Search failed.');
    } finally {
      setSearching(false);
    }
  };

  if (!open) return null;

  const widthClass =
    wide === 'full'
      ? 'w-full'
      : wide === 'wide'
      ? 'w-full md:w-[min(860px,96vw)]'
      : 'w-full md:w-[min(580px,95vw)]';

  const canBack = historyIdx > 0;
  const canForward = historyIdx >= 0 && historyIdx < history.length - 1;

  return (
    <aside
      aria-label="In-app browser drawer"
      className={`fixed inset-0 md:inset-y-0 md:left-auto md:right-0 z-50 ${widthClass} flex flex-col border-l border-slate-700/80 bg-[#0A0D12]/98 md:bg-[#0A0D12]/95 backdrop-blur-xl shadow-2xl shadow-black/70 transition-[width] duration-200 pb-safe`}
    >
      {/* Top Bar */}
      <div className="shrink-0 h-12 px-3 border-b border-slate-800/90 flex items-center justify-between gap-2 bg-[#0C1016]/90">
        <div className="flex items-center gap-2 min-w-0">
          <Globe className="w-4 h-4 text-cyan-400 shrink-0" />
          <span className="font-display text-base font-semibold tracking-wide text-slate-100 whitespace-nowrap">
            Browser &amp; Grab
          </span>
          {aiContextCount > 0 && (
            <span className="text-[11px] font-mono-tabular text-amber-300 whitespace-nowrap">
              · {aiContextCount} in AI
            </span>
          )}
        </div>

        <div className="flex items-center gap-1.5 shrink-0">
          <div className="hidden sm:block">
            <LlmStatusPill onNotice={(k, t) => onNotice(k, t)} />
          </div>
          <button
            type="button"
            onClick={() => setWide((w) => (w === 'compact' ? 'wide' : w === 'wide' ? 'full' : 'compact'))}
            className="hidden md:inline-flex p-1.5 rounded text-slate-400 hover:text-slate-100 hover:bg-slate-800/70"
            title="Resize drawer"
            aria-label="Resize drawer"
          >
            {wide === 'full' ? <Minimize2 className="w-3.5 h-3.5" /> : <Maximize2 className="w-3.5 h-3.5" />}
          </button>
          <button
            type="button"
            onClick={onClose}
            className="min-h-[44px] min-w-[44px] md:min-h-0 md:min-w-0 inline-flex items-center justify-center p-1.5 rounded text-slate-400 hover:text-slate-100 hover:bg-slate-800/70"
            aria-label="Close browser drawer"
          >
            <X className="w-5 h-5 md:w-4 md:h-4" />
          </button>
        </div>
      </div>

      {/* Navigation & Address Bar */}
      <div className="shrink-0 p-2.5 border-b border-slate-800/80 bg-[#0C1016]/80 space-y-2">
        <form
          onSubmit={(e) => {
            e.preventDefault();
            void navigate(urlInput, true);
          }}
          className="flex items-center gap-1.5"
        >
          <button
            type="button"
            disabled={!canBack}
            onClick={() => {
              if (!canBack) return;
              const nextIdx = historyIdx - 1;
              setHistoryIdx(nextIdx);
              void navigate(history[nextIdx], false);
            }}
            className="min-h-[38px] min-w-[38px] sm:min-h-0 sm:min-w-0 inline-flex items-center justify-center p-1.5 rounded border border-slate-800 bg-[#080A0D] text-slate-300 hover:border-slate-600 disabled:opacity-30 shrink-0"
            aria-label="Back"
          >
            <ArrowLeft className="w-3.5 h-3.5" />
          </button>
          <button
            type="button"
            disabled={!canForward}
            onClick={() => {
              if (!canForward) return;
              const nextIdx = historyIdx + 1;
              setHistoryIdx(nextIdx);
              void navigate(history[nextIdx], false);
            }}
            className="min-h-[38px] min-w-[38px] sm:min-h-0 sm:min-w-0 inline-flex items-center justify-center p-1.5 rounded border border-slate-800 bg-[#080A0D] text-slate-300 hover:border-slate-600 disabled:opacity-30 shrink-0"
            aria-label="Forward"
          >
            <ArrowRight className="w-3.5 h-3.5" />
          </button>
          <button
            type="button"
            onClick={() => {
              if (mode === 'readable') void handleGrab(false);
              else setReloadTick((t) => t + 1);
            }}
            className="min-h-[38px] min-w-[38px] sm:min-h-0 sm:min-w-0 inline-flex items-center justify-center p-1.5 rounded border border-slate-800 bg-[#080A0D] text-slate-300 hover:border-slate-600 shrink-0"
            aria-label="Reload"
          >
            <RotateCw className="w-3.5 h-3.5" />
          </button>

          <input
            type="text"
            value={urlInput}
            onChange={(e) => setUrlInput(e.target.value)}
            placeholder="https://example.org or YouTube URL..."
            className="flex-1 min-w-0 rounded border border-slate-700/80 bg-[#080A0D] px-2.5 py-2 sm:py-1.5 text-xs font-mono-tabular text-slate-100 placeholder:text-slate-500 focus:outline-none focus:border-cyan-400"
          />

          <button
            type="submit"
            className="min-h-[38px] sm:min-h-0 px-3 sm:px-2.5 py-1.5 rounded border border-slate-700 bg-slate-800/70 hover:border-cyan-400 text-xs font-medium text-slate-100 whitespace-nowrap shrink-0"
          >
            Go
          </button>
        </form>

        {/* Mode Switcher + Send to AI */}
        <div className="flex flex-wrap items-center justify-between gap-2">
          <div className="flex items-center gap-1 p-0.5 rounded bg-[#080A0D] border border-slate-800/90 text-[11px]">
            {(
              [
                ['proxy', 'Proxy View'],
                ['readable', 'Readable / Transcript'],
                ['search', 'Web Search'],
              ] as const
            ).map(([m, label]) => (
              <button
                key={m}
                type="button"
                onClick={() => {
                  setMode(m);
                  if (m === 'readable' && !grabbed && urlInput.trim()) {
                    void handleGrab(false);
                  }
                }}
                className={`px-2.5 py-1 rounded font-medium whitespace-nowrap transition-colors ${
                  mode === m
                    ? 'bg-slate-800 text-cyan-200'
                    : 'text-slate-400 hover:text-slate-200'
                }`}
              >
                {label}
              </button>
            ))}
          </div>

          <button
            type="button"
            disabled={grabbing || !urlInput.trim()}
            onClick={() => void handleGrab(true)}
            className="inline-flex items-center gap-1.5 px-3 py-1.5 rounded bg-amber-500 hover:bg-amber-400 disabled:opacity-50 text-xs font-semibold text-slate-950 whitespace-nowrap"
          >
            <Send className="w-3 h-3" />
            {grabbing ? 'Grabbing...' : 'Send to AI'}
          </button>
        </div>
        {browserSettings && (
          <div className="flex items-center justify-between text-[10px] font-mono-tabular text-slate-500">
            <span>Max extract: {browserSettings.maxContextChars.toLocaleString()} chars · UA: {browserSettings.userAgentMode}</span>
            <button
              type="button"
              onClick={() => void navigate(browserSettings.homeUrl, true)}
              className="text-cyan-300/80 hover:text-cyan-200 underline"
            >
              Home
            </button>
          </div>
        )}

        {swMessage && mode === 'proxy' && (
          <div className="flex items-center justify-between gap-2 rounded border border-amber-500/30 bg-amber-950/30 px-2.5 py-1.5 text-[11px] text-amber-200">
            <span className="truncate">{swMessage}</span>
            <button
              type="button"
              onClick={() => void handleGrab(false)}
              className="underline text-amber-100 whitespace-nowrap shrink-0"
            >
              Extract Text
            </button>
          </div>
        )}
      </div>

      {/* Main Viewport */}
      <div className="flex-1 min-h-0 flex flex-col bg-[#080A0D]">
        {mode === 'proxy' ? (
          proxySrc ? (
            <iframe
              key={`${proxySrc}-${reloadTick}`}
              ref={iframeRef}
              src={proxySrc}
              title="Ultraviolet proxied browser"
              sandbox="allow-scripts allow-same-origin allow-forms allow-popups allow-presentation"
              allow="autoplay; fullscreen; picture-in-picture"
              className="w-full h-full border-0 bg-white"
            />
          ) : (
            <div className="h-full flex flex-col items-center justify-center p-6 text-center space-y-3 text-slate-400">
              <Globe className="w-8 h-8 text-slate-600" />
              <div className="text-sm font-medium text-slate-200">
                Ultraviolet Proxy Ready (/uv/service/ → /bare/)
              </div>
              <p className="text-xs max-w-sm leading-relaxed text-slate-500">
                Enter any URL or YouTube link above to browse inline without leaving your investigation wall. Click <span className="text-amber-300">Send to AI</span> to extract clean article text or timestamped video transcripts straight into Roundtable context.
              </p>
              <div className="flex flex-wrap justify-center gap-2 pt-2">
                {['https://en.wikipedia.org/wiki/Walla_Walla,_Washington', 'https://news.ycombinator.com'].map(
                  (sample) => (
                    <button
                      key={sample}
                      type="button"
                      onClick={() => void navigate(sample, true)}
                      className="px-2.5 py-1 rounded border border-slate-800 hover:border-cyan-400 text-[11px] font-mono-tabular text-slate-300"
                    >
                      {new URL(sample).hostname}
                    </button>
                  )
                )}
              </div>
            </div>
          )
        ) : mode === 'readable' ? (
          <div className="h-full overflow-y-auto p-4 space-y-3">
            {grabbing ? (
              <div className="py-12 text-center text-xs font-mono-tabular text-slate-400">
                Extracting readable content / YouTube captions...
              </div>
            ) : grabbed ? (
              <>
                <div className="pb-3 border-b border-slate-800 space-y-1.5">
                  <div className="text-[11px] font-mono-tabular text-cyan-300">
                    {grabbed.kind === 'youtube' ? 'YouTube Transcript' : 'Article Extract'} · via {grabbed.source} · {grabbed.charCount.toLocaleString()} chars
                  </div>
                  <h3 className="font-display text-xl font-semibold text-slate-100 leading-snug">
                    {grabbed.title}
                  </h3>
                  {grabbed.byline && (
                    <div className="text-xs text-slate-400">{grabbed.byline}</div>
                  )}
                  <div className="flex flex-wrap items-center gap-2 pt-2">
                    <button
                      type="button"
                      onClick={() => {
                        onSendToAi({
                          id: `ctx-${Date.now().toString(36)}`,
                          kind: grabbed.kind,
                          title: grabbed.title,
                          url: grabbed.url,
                          content: grabbed.text,
                          sourceLabel: grabbed.source,
                          capturedAt: new Date().toISOString(),
                        });
                        onNotice('info', `Added "${grabbed.title}" to AI context.`);
                      }}
                      className="inline-flex items-center gap-1 px-2.5 py-1.5 rounded bg-amber-500 hover:bg-amber-400 text-[11px] font-semibold text-slate-950"
                    >
                      <Send className="w-3 h-3" />
                      Add to AI Context
                    </button>
                    <button
                      type="button"
                      disabled={acting !== null}
                      onClick={async () => {
                        setActing('pin');
                        try {
                          await onPinReceipt(grabbed);
                        } finally {
                          setActing(null);
                        }
                      }}
                      className="inline-flex items-center gap-1 px-2.5 py-1.5 rounded border border-slate-700 hover:border-cyan-400 text-[11px] text-slate-200 disabled:opacity-50"
                    >
                      <BookmarkPlus className="w-3 h-3" />
                      {acting === 'pin' ? 'Pinning...' : 'Pin as Card'}
                    </button>
                    <button
                      type="button"
                      disabled={acting !== null}
                      onClick={async () => {
                        setActing('harvest');
                        try {
                          await onHarvestGrabbed(grabbed);
                        } finally {
                          setActing(null);
                        }
                      }}
                      className="inline-flex items-center gap-1 px-2.5 py-1.5 rounded border border-slate-700 hover:border-amber-400 text-[11px] text-amber-200 disabled:opacity-50"
                    >
                      <Sparkles className="w-3 h-3" />
                      {acting === 'harvest' ? 'Harvesting...' : 'Run Harvester'}
                    </button>
                  </div>
                </div>
                <pre className="whitespace-pre-wrap break-words font-sans text-xs leading-relaxed text-slate-300">
                  {grabbed.text}
                </pre>
              </>
            ) : (
              <div className="py-12 text-center space-y-2 text-xs text-slate-500">
                <FileText className="w-6 h-6 mx-auto text-slate-600" />
                <p>Click <span className="text-slate-300">Send to AI</span> or enter a URL to extract clean article text or YouTube captions.</p>
              </div>
            )}
          </div>
        ) : (
          <div className="h-full overflow-y-auto p-4 space-y-3">
            <form
              onSubmit={(e) => {
                e.preventDefault();
                void handleWebSearch(false);
              }}
              className="space-y-2"
            >
              <div className="relative">
                <Search className="w-3.5 h-3.5 text-slate-500 absolute left-3 top-1/2 -translate-y-1/2" />
                <input
                  type="text"
                  value={searchQuery}
                  onChange={(e) => setSearchQuery(e.target.value)}
                  placeholder="Live multi-provider search (auto failover)..."
                  className="w-full rounded border border-slate-700 bg-[#0D1117] pl-8 pr-3 py-2 text-xs text-slate-100 placeholder:text-slate-500 focus:outline-none focus:border-cyan-400"
                />
              </div>
              <div className="flex flex-wrap items-center gap-2">
                <select
                  value={searchProvider}
                  onChange={(e) => setSearchProvider(e.target.value as '' | SearchProviderId)}
                  className="rounded border border-slate-700 bg-[#0D1117] px-2.5 py-1.5 text-[11px] text-slate-200"
                >
                  <option value="">Auto Failover</option>
                  <option value="tavily">Tavily</option>
                  <option value="brave">Brave Search</option>
                  <option value="serper">Serper (Google)</option>
                  <option value="exa">Exa</option>
                  <option value="perplexity">Perplexity Sonar</option>
                  <option value="searxng">SearXNG</option>
                </select>
                <button
                  type="submit"
                  disabled={searching || !searchQuery.trim()}
                  className="px-3 py-1.5 rounded border border-slate-700 hover:border-cyan-400 text-[11px] font-medium text-cyan-200 disabled:opacity-50"
                >
                  {searching ? 'Searching...' : 'Search'}
                </button>
                <button
                  type="button"
                  disabled={searching || !searchQuery.trim()}
                  onClick={() => void handleWebSearch(true)}
                  className="px-3 py-1.5 rounded bg-amber-500 hover:bg-amber-400 text-[11px] font-semibold text-slate-950 disabled:opacity-50"
                >
                  Search &amp; Feed AI
                </button>
              </div>
            </form>

            {searchResp && (
              <div className="space-y-2.5 pt-2 border-t border-slate-800/80">
                <div className="text-[11px] font-mono-tabular text-slate-400">
                  {searchResp.results.length} results · via {searchResp.usedProvider} ({searchResp.usedKeyLabel})
                  {searchResp.fallbackTriggered ? ' · failover active' : ''}
                </div>
                {searchResp.results.map((r, i) => (
                  <div
                    key={`${r.url}-${i}`}
                    className="rounded border border-slate-800 bg-[#0D1117] p-3 space-y-1.5"
                  >
                    <div className="text-[10px] font-mono-tabular text-slate-500">
                      {r.sourceProvider} ·{' '}
                      {(() => {
                        try {
                          return r.url ? new URL(r.url).hostname : 'citation';
                        } catch {
                          return r.url || 'citation';
                        }
                      })()}
                    </div>
                    <div className="text-xs font-medium text-slate-100">{r.title}</div>
                    <p className="text-[11px] leading-relaxed text-slate-400">{r.snippet}</p>
                    <div className="flex items-center gap-2 pt-1">
                      {r.url && (
                        <button
                          type="button"
                          onClick={() => void navigate(r.url, true)}
                          className="text-[11px] text-cyan-300 hover:underline"
                        >
                          Open in Browser
                        </button>
                      )}
                      <button
                        type="button"
                        onClick={() => {
                          onSendToAi({
                            id: `ctx-${Date.now().toString(36)}-${i}`,
                            kind: 'search',
                            title: r.title,
                            url: r.url,
                            content: `${r.title}\n${r.url}\n\n${r.snippet}`,
                            sourceLabel: r.sourceProvider,
                            capturedAt: new Date().toISOString(),
                          });
                          onNotice('info', `Fed "${r.title}" into AI context.`);
                        }}
                        className="text-[11px] text-amber-300 hover:underline"
                      >
                        Feed to AI
                      </button>
                    </div>
                  </div>
                ))}
              </div>
            )}
          </div>
        )}
      </div>
    </aside>
  );
}
