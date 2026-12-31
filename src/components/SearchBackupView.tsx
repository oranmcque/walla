import { useEffect, useState } from 'react';
import {
  Database,
  Download,
  ExternalLink,
  Globe,
  RefreshCw,
  Search,
  Send,
} from 'lucide-react';
import type {
  AiContextItem,
  SearchHit,
  SearchProviderId,
  SearchTuningSettings,
  WebSearchResponse,
  WorkspaceStats,
} from '../types';

interface SearchBackupViewProps {
  stats: WorkspaceStats;
  onJumpToNode: (nodeId: string) => void;
  onJumpToAviation: () => void;
  onRecomputeScores: () => Promise<void>;
  onOpenBrowser: (url: string) => void;
  onSendToAi: (item: AiContextItem) => void;
  onNotice: (kind: 'info' | 'warn' | 'error', text: string) => void;
}

export function SearchBackupView({
  stats,
  onJumpToNode,
  onJumpToAviation,
  onRecomputeScores,
  onOpenBrowser,
  onSendToAi,
  onNotice,
}: SearchBackupViewProps) {
  const [mode, setMode] = useState<'fts' | 'web'>('fts');

  // Local FTS5 state
  const [query, setQuery] = useState('');
  const [hits, setHits] = useState<SearchHit[]>([]);
  const [loading, setLoading] = useState(false);

  // Live Multi-Provider Web Search state
  const [webQuery, setWebQuery] = useState('');
  const [webProvider, setWebProvider] = useState<'' | SearchProviderId>('');
  const [webMax, setWebMax] = useState(8);
  const [webLoading, setWebLoading] = useState(false);
  const [webResp, setWebResp] = useState<WebSearchResponse | null>(null);
  const [webError, setWebError] = useState('');
  const [searchTuning, setSearchTuning] = useState<SearchTuningSettings | null>(null);

  useEffect(() => {
    fetch('/api/search/config')
      .then((r) => (r.ok ? r.json() : null))
      .then((d) => {
        if (d?.tuning) {
          setSearchTuning(d.tuning as SearchTuningSettings);
          setWebMax(Number(d.tuning.maxResults) || 8);
        }
      })
      .catch(() => undefined);
  }, []);

  useEffect(() => {
    const trimmed = query.trim();
    if (!trimmed) {
      setHits([]);
      return;
    }
    const timer = window.setTimeout(async () => {
      setLoading(true);
      try {
        const res = await fetch(`/api/search?q=${encodeURIComponent(trimmed)}`);
        const data = await res.json();
        setHits(data.hits || []);
      } finally {
        setLoading(false);
      }
    }, 150);
    return () => clearTimeout(timer);
  }, [query]);

  const runLiveWebSearch = async (feedImmediately: boolean) => {
    const trimmed = webQuery.trim();
    if (!trimmed) return;
    setWebLoading(true);
    setWebError('');
    try {
      const res = await fetch('/api/search', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          query: trimmed,
          provider: webProvider || undefined,
          maxResults: webMax,
        }),
      });
      const data = await res.json();
      if (!res.ok) throw new Error(data.error || 'Web search failed.');
      const payload = data as WebSearchResponse;
      setWebResp(payload);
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
          title: `Search: ${trimmed}`,
          url: subset[0]?.url || '',
          content: formatted,
          sourceLabel: `${payload.usedProvider}${payload.fallbackTriggered ? ' (failover)' : ''}`,
          capturedAt: new Date().toISOString(),
        });
        onNotice(
          'info',
          `Fed ${subset.length} result${subset.length === 1 ? '' : 's'} from ${payload.usedProvider} into AI Roundtable context.`
        );
      }
    } catch (err) {
      const msg = err instanceof Error ? err.message : 'Search failed.';
      setWebError(msg);
      onNotice('error', msg);
    } finally {
      setWebLoading(false);
    }
  };

  return (
    <div className="h-full w-full overflow-y-auto bg-[#090B0E] p-3.5 sm:p-6">
      <div className="max-w-5xl mx-auto space-y-6 sm:space-y-8 pb-12">
        <div className="flex flex-wrap items-end justify-between gap-3 sm:gap-4">
          <div>
            <h1 className="font-display text-2xl sm:text-3xl font-semibold tracking-wide text-slate-100">
              Search &amp; Database Backup
            </h1>
            <p className="text-xs sm:text-sm text-slate-400 mt-1">
              Instant SQLite FTS5 indexing across your workspace, plus live multi-provider web search with automatic key failover.
            </p>
          </div>

          <div className="flex items-center gap-1 p-1 rounded-md border border-slate-800 bg-[#0D1117] text-xs">
            <button
              type="button"
              onClick={() => setMode('fts')}
              className={`px-3 py-1.5 rounded font-medium whitespace-nowrap transition-colors ${
                mode === 'fts'
                  ? 'bg-slate-800 text-slate-100'
                  : 'text-slate-400 hover:text-slate-200'
              }`}
            >
              Workspace FTS5
            </button>
            <button
              type="button"
              onClick={() => setMode('web')}
              className={`px-3 py-1.5 rounded font-medium whitespace-nowrap transition-colors ${
                mode === 'web'
                  ? 'bg-slate-800 text-cyan-200'
                  : 'text-slate-400 hover:text-slate-200'
              }`}
            >
              Live Web Search
            </button>
          </div>
        </div>

        {mode === 'fts' ? (
          <>
            {/* FTS5 Search Input */}
            <div className="relative">
              <Search className="w-4 h-4 text-slate-500 absolute left-3.5 top-1/2 -translate-y-1/2" />
              <input
                type="text"
                value={query}
                onChange={(e) => setQuery(e.target.value)}
                placeholder="Search phrasing, people, shell entities, SHA terms, or tail numbers (e.g. Harborline, N784ML, recalibration)..."
                className="w-full rounded-md border border-slate-700 bg-[#0D1117] pl-10 pr-4 py-3 text-sm text-slate-100 placeholder:text-slate-500 focus:outline-none focus:border-cyan-400"
              />
            </div>

            {!query && (
              <div className="flex flex-wrap items-center gap-2 text-xs text-slate-400">
                <span>Try:</span>
                {['Harborline', 'recalibration', 'N784ML', 'Geneva', 'retracted'].map((term) => (
                  <button
                    key={term}
                    type="button"
                    onClick={() => setQuery(term)}
                    className="px-2.5 py-1 rounded border border-slate-800 bg-[#10141A] hover:border-slate-600 text-slate-300"
                  >
                    {term}
                  </button>
                ))}
              </div>
            )}

            {query && (
              <section className="space-y-2.5">
                <div className="text-xs font-mono-tabular text-slate-400">
                  {loading
                    ? 'Searching FTS5 index...'
                    : `${hits.length} match${hits.length === 1 ? '' : 'es'} for "${query}"`}
                </div>
                {hits.map((h) => (
                  <div
                    key={`${h.hit_type}-${h.id}`}
                    className="rounded-md border border-slate-800 bg-[#10141A] p-4 flex items-start justify-between gap-4"
                  >
                    <div className="space-y-1 min-w-0">
                      <div className="text-[11px] font-mono-tabular text-slate-400">
                        {h.hit_type} · {h.kind} · {h.status}
                        {h.hit_type === 'node' && ` · ${h.signal_score.toFixed(1)}/10`}
                        {h.event_date ? ` · ${h.event_date.slice(0, 10)}` : ''}
                      </div>
                      <div className="text-sm font-medium text-slate-100">{h.title}</div>
                      <p className="text-xs text-slate-400 leading-relaxed">{h.snippet}</p>
                    </div>
                    <button
                      type="button"
                      onClick={() => (h.hit_type === 'node' ? onJumpToNode(h.id) : onJumpToAviation())}
                      className="inline-flex items-center gap-1 px-3 py-1.5 rounded border border-slate-700 hover:border-cyan-400 text-xs text-cyan-200 whitespace-nowrap shrink-0"
                    >
                      Open
                      <ExternalLink className="w-3 h-3" />
                    </button>
                  </div>
                ))}
              </section>
            )}
          </>
        ) : (
          <section className="space-y-4">
            <form
              onSubmit={(e) => {
                e.preventDefault();
                void runLiveWebSearch(false);
              }}
              className="rounded-md border border-slate-800 bg-[#0D1117] p-4 space-y-3"
            >
              <div className="relative">
                <Globe className="w-4 h-4 text-cyan-400 absolute left-3.5 top-1/2 -translate-y-1/2" />
                <input
                  type="text"
                  value={webQuery}
                  onChange={(e) => setWebQuery(e.target.value)}
                  placeholder="Query Tavily, Brave, Serper, Exa, Perplexity Sonar, or SearXNG with automatic failover..."
                  className="w-full rounded border border-slate-700 bg-[#080A0D] pl-10 pr-4 py-2.5 text-sm text-slate-100 placeholder:text-slate-500 focus:outline-none focus:border-cyan-400"
                />
              </div>
              <div className="flex flex-wrap items-center justify-between gap-2">
                <div className="flex flex-wrap items-center gap-2 text-xs">
                  <select
                    value={webProvider}
                    onChange={(e) => setWebProvider(e.target.value as '' | SearchProviderId)}
                    className="rounded border border-slate-700 bg-[#080A0D] px-2.5 py-1.5 text-xs text-slate-200"
                  >
                    <option value="">Provider: Auto Failover</option>
                    <option value="tavily">Tavily first</option>
                    <option value="brave">Brave Search first</option>
                    <option value="serper">Serper (Google) first</option>
                    <option value="exa">Exa first</option>
                    <option value="perplexity">Perplexity Sonar first</option>
                    <option value="searxng">SearXNG first</option>
                  </select>
                  <select
                    value={webMax}
                    onChange={(e) => setWebMax(Number(e.target.value))}
                    className="rounded border border-slate-700 bg-[#080A0D] px-2.5 py-1.5 text-xs text-slate-200"
                  >
                    <option value={5}>5 results</option>
                    <option value={8}>8 results</option>
                    <option value={12}>12 results</option>
                    <option value={20}>20 results</option>
                  </select>
                  {searchTuning && searchTuning.autoFeedTopN > 0 && (
                    <span className="font-mono-tabular text-[11px] text-amber-300">
                      Auto-feed top {searchTuning.autoFeedTopN}
                    </span>
                  )}
                </div>

                <div className="flex items-center gap-2">
                  <button
                    type="submit"
                    disabled={webLoading || !webQuery.trim()}
                    className="px-3.5 py-1.5 rounded border border-slate-700 hover:border-cyan-400 text-xs font-medium text-cyan-200 disabled:opacity-50"
                  >
                    {webLoading ? 'Searching...' : 'Search Web'}
                  </button>
                  <button
                    type="button"
                    disabled={webLoading || !webQuery.trim()}
                    onClick={() => void runLiveWebSearch(true)}
                    className="inline-flex items-center gap-1.5 px-3.5 py-1.5 rounded bg-amber-500 hover:bg-amber-400 text-xs font-semibold text-slate-950 disabled:opacity-50"
                  >
                    <Send className="w-3.5 h-3.5" />
                    Search &amp; Feed AI
                  </button>
                </div>
              </div>
            </form>

            {webError && (
              <div className="rounded border border-red-500/40 bg-red-950/30 p-3 text-xs text-red-200">
                {webError}
              </div>
            )}

            {webResp && (
              <div className="space-y-3">
                <div className="flex flex-wrap items-center justify-between gap-2 text-[11px] font-mono-tabular text-slate-400">
                  <span>
                    {webResp.results.length} results · provider: {webResp.usedProvider} · key: {webResp.usedKeyLabel}
                    {webResp.fallbackTriggered ? ' · failover triggered' : ''}
                  </span>
                  <span>
                    {webResp.attempts.length} attempt{webResp.attempts.length === 1 ? '' : 's'}
                  </span>
                </div>

                <div className="space-y-2.5">
                  {webResp.results.map((r, i) => (
                    <div
                      key={`${r.url}-${i}`}
                      className="rounded-md border border-slate-800 bg-[#10141A] p-4 space-y-2"
                    >
                      <div className="flex flex-wrap items-start justify-between gap-3">
                        <div className="min-w-0 space-y-1 flex-1">
                          <div className="text-[11px] font-mono-tabular text-slate-500">
                            {r.sourceProvider}
                            {r.url ? ` · ${r.url}` : ''}
                          </div>
                          <div className="text-sm font-medium text-slate-100">{r.title}</div>
                        </div>
                        <div className="flex items-center gap-2 shrink-0">
                          {r.url && (
                            <button
                              type="button"
                              onClick={() => onOpenBrowser(r.url)}
                              className="inline-flex items-center gap-1 px-2.5 py-1.5 rounded border border-slate-700 hover:border-cyan-400 text-xs text-cyan-200 whitespace-nowrap"
                            >
                              <Globe className="w-3 h-3" />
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
                              onNotice('info', `Fed "${r.title}" into AI Roundtable context.`);
                            }}
                            className="inline-flex items-center gap-1 px-2.5 py-1.5 rounded border border-amber-500/40 hover:bg-amber-500/15 text-xs text-amber-200 whitespace-nowrap"
                          >
                            <Send className="w-3 h-3" />
                            Feed AI
                          </button>
                        </div>
                      </div>
                      <p className="text-xs leading-relaxed text-slate-400">{r.snippet}</p>
                    </div>
                  ))}
                </div>
              </div>
            )}
          </section>
        )}

        {/* Single-file SQLite Backup & Storage Summary */}
        <section className="pt-6 border-t border-slate-800/80 space-y-4">
          <div className="flex flex-wrap items-center justify-between gap-3">
            <div className="flex items-center gap-2">
              <Database className="w-4 h-4 text-amber-400" />
              <h2 className="font-display text-xl font-semibold text-slate-100">
                Single-File SQLite Backup
              </h2>
            </div>
            <div className="flex items-center gap-2">
              <button
                type="button"
                onClick={() => void onRecomputeScores()}
                className="inline-flex items-center gap-1.5 px-3 py-2 rounded-md border border-slate-700 hover:border-slate-500 text-xs font-medium text-slate-200 whitespace-nowrap"
              >
                <RefreshCw className="w-3.5 h-3.5" />
                Recompute Signal Scores
              </button>
              <a
                href="/api/backup/db"
                download
                className="inline-flex items-center gap-1.5 px-4 py-2 rounded-md bg-amber-500 hover:bg-amber-400 text-xs font-semibold text-slate-950 whitespace-nowrap"
              >
                <Download className="w-3.5 h-3.5" />
                Download .db Backup
              </a>
            </div>
          </div>

          <div className="grid grid-cols-2 sm:grid-cols-4 gap-3 text-xs">
            {[
              { label: 'Wall Cards', value: `${stats.nodes} (${stats.highSignalNodes} high)` },
              { label: 'Red Strings', value: `${stats.edges} (${stats.draftEdges} draft)` },
              { label: 'Vault Files', value: `${stats.vaultFiles} (${(stats.vaultBytes / 1024).toFixed(1)} KB)` },
              { label: 'SQLite Size', value: `${(stats.dbSizeBytes / 1024).toFixed(1)} KB` },
            ].map((item) => (
              <div key={item.label} className="rounded-md border border-slate-800 bg-[#10141A] p-3.5">
                <div className="text-slate-400 text-[11px]">{item.label}</div>
                <div className="font-mono-tabular text-sm font-semibold text-slate-100 mt-1">
                  {item.value}
                </div>
              </div>
            ))}
          </div>

          <div className="text-[11px] font-mono-tabular text-slate-500 space-y-1">
            <div>DB Path: {stats.dbPath}</div>
            <div>Vault Path: {stats.vaultDir}</div>
          </div>
        </section>
      </div>
    </div>
  );
}
