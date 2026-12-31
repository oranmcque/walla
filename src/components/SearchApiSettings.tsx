import { useEffect, useState } from 'react';
import {
  ArrowDown,
  ArrowUp,
  ChevronDown,
  ChevronRight,
  Plus,
  RefreshCw,
  Search,
  Sliders,
  Trash2,
  Zap,
} from 'lucide-react';
import type {
  SearchConfigPublic,
  SearchFreshness,
  SearchProviderId,
  SearchTuningSettings,
} from '../types';

interface SearchApiSettingsProps {
  onNotice: (msg: string) => void;
  onError: (msg: string) => void;
}

export function SearchApiSettings({ onNotice, onError }: SearchApiSettingsProps) {
  const [config, setConfig] = useState<SearchConfigPublic | null>(null);
  const [loading, setLoading] = useState(true);
  const [addingFor, setAddingFor] = useState<SearchProviderId | null>(null);
  const [newLabel, setNewLabel] = useState('');
  const [newKey, setNewKey] = useState('');
  const [testingKeyId, setTestingKeyId] = useState<string | null>(null);
  const [searxUrlDraft, setSearxUrlDraft] = useState('');
  const [busyProvider, setBusyProvider] = useState<string | null>(null);
  const [nowMs, setNowMs] = useState(() => Date.now());
  const [expandedKeyIds, setExpandedKeyIds] = useState<Record<string, boolean>>({});
  const [cooldownDrafts, setCooldownDrafts] = useState<Record<string, string>>({});
  const [resettingCooldowns, setResettingCooldowns] = useState(false);

  useEffect(() => {
    const t = window.setInterval(() => setNowMs(Date.now()), 1000);
    return () => clearInterval(t);
  }, []);

  const fmtCd = (until: number | null) => {
    if (!until || until <= nowMs) return '';
    const s = Math.max(0, Math.ceil((until - nowMs) / 1000));
    return `${String(Math.floor(s / 60)).padStart(2, '0')}:${String(s % 60).padStart(2, '0')}`;
  };

  const loadConfig = async () => {
    setLoading(true);
    try {
      const res = await fetch('/api/search/config');
      const data = await res.json();
      if (!res.ok) throw new Error(data.error || 'Could not load search API settings.');
      setConfig(data as SearchConfigPublic);
      setSearxUrlDraft((data as SearchConfigPublic).providers.searxng.baseUrl || '');
    } catch (err) {
      onError(err instanceof Error ? err.message : 'Failed to load Search API settings.');
    } finally {
      setLoading(false);
    }
  };

  useEffect(() => {
    void loadConfig();
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);

  if (loading || !config) {
    return (
      <div className="rounded-md border border-slate-800 bg-[#0D1117] p-4 text-xs font-mono-tabular text-slate-400">
        Loading Search API providers &amp; key priority lists...
      </div>
    );
  }

  const moveProvider = async (index: number, delta: -1 | 1) => {
    const nextIdx = index + delta;
    if (nextIdx < 0 || nextIdx >= config.providerOrder.length) return;
    const order = [...config.providerOrder];
    [order[index], order[nextIdx]] = [order[nextIdx], order[index]];
    const res = await fetch('/api/search/config/order', {
      method: 'PATCH',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ providerOrder: order }),
    });
    if (res.ok) {
      setConfig((await res.json()) as SearchConfigPublic);
    }
  };

  const toggleProvider = async (id: SearchProviderId, enabled: boolean) => {
    const res = await fetch(`/api/search/config/${id}`, {
      method: 'PATCH',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ enabled }),
    });
    if (res.ok) {
      setConfig((await res.json()) as SearchConfigPublic);
    }
  };

  const saveSearxUrl = async () => {
    setBusyProvider('searxng');
    try {
      const res = await fetch('/api/search/config/searxng', {
        method: 'PATCH',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ baseUrl: searxUrlDraft }),
      });
      if (!res.ok) throw new Error('Could not save SearXNG URL.');
      setConfig((await res.json()) as SearchConfigPublic);
      onNotice('Saved SearXNG base URL.');
    } catch (err) {
      onError(err instanceof Error ? err.message : 'Failed to save URL.');
    } finally {
      setBusyProvider(null);
    }
  };

  const handleAddKey = async (providerId: SearchProviderId) => {
    const trimmed = newKey.trim();
    const optional = config.providers[providerId].keyOptional;
    if (!optional && !trimmed) {
      onError('Enter an API key before saving.');
      return;
    }
    const res = await fetch(`/api/search/config/${providerId}/keys`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ label: newLabel.trim(), apiKey: trimmed }),
    });
    const data = await res.json();
    if (!res.ok) {
      onError(data.error || 'Could not add API key.');
      return;
    }
    setConfig(data as SearchConfigPublic);
    setNewLabel('');
    setNewKey('');
    setAddingFor(null);
    onNotice(`Added key to ${config.providers[providerId].label}.`);
  };

  const toggleKey = async (providerId: SearchProviderId, keyId: string, enabled: boolean) => {
    const res = await fetch(`/api/search/config/${providerId}/keys/${keyId}`, {
      method: 'PATCH',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ enabled }),
    });
    if (res.ok) setConfig((await res.json()) as SearchConfigPublic);
  };

  const moveKey = async (providerId: SearchProviderId, idx: number, delta: -1 | 1) => {
    const list = config.providers[providerId].keys;
    const nextIdx = idx + delta;
    if (nextIdx < 0 || nextIdx >= list.length) return;
    const orderedIds = list.map((k) => k.id);
    [orderedIds[idx], orderedIds[nextIdx]] = [orderedIds[nextIdx], orderedIds[idx]];
    const res = await fetch(`/api/search/config/${providerId}/keys/reorder`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ orderedIds }),
    });
    if (res.ok) setConfig((await res.json()) as SearchConfigPublic);
  };

  const deleteKey = async (providerId: SearchProviderId, keyId: string) => {
    const res = await fetch(`/api/search/config/${providerId}/keys/${keyId}`, {
      method: 'DELETE',
    });
    if (res.ok) {
      setConfig((await res.json()) as SearchConfigPublic);
      onNotice('Removed search API key.');
    }
  };

  const testKey = async (providerId: SearchProviderId, keyId: string) => {
    setTestingKeyId(keyId);
    try {
      const res = await fetch(`/api/search/config/${providerId}/keys/${keyId}/test`, {
        method: 'POST',
      });
      const data = await res.json();
      if (data.config) setConfig(data.config as SearchConfigPublic);
      if (data.ok) {
        onNotice(`Key verified (${data.resultCount} results in ${data.latencyMs}ms).`);
      } else {
        onError(`Key test failed: ${data.error || data.status}`);
      }
    } finally {
      setTestingKeyId(null);
    }
  };

  const updateTuning = async (patch: Partial<SearchTuningSettings>) => {
    const res = await fetch('/api/search/config/tuning', {
      method: 'PATCH',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify(patch),
    });
    if (res.ok) {
      setConfig((await res.json()) as SearchConfigPublic);
    } else {
      onError('Could not update search tuning.');
    }
  };

  const resetAllCooldowns = async () => {
    setResettingCooldowns(true);
    try {
      const res = await fetch('/api/search/config/reset-cooldowns', { method: 'POST' });
      if (res.ok) {
        setConfig((await res.json()) as SearchConfigPublic);
        onNotice('Cleared all search key cooldown timers.');
      }
    } finally {
      setResettingCooldowns(false);
    }
  };

  const clearKeyCooldown = async (providerId: SearchProviderId, keyId: string) => {
    const res = await fetch(`/api/search/config/${providerId}/keys/${keyId}/clear-cooldown`, {
      method: 'POST',
    });
    if (res.ok) {
      setConfig((await res.json()) as SearchConfigPublic);
      onNotice('Cleared search key cooldown.');
    }
  };

  const saveKeyCooldownOverride = async (providerId: SearchProviderId, keyId: string) => {
    const raw = (cooldownDrafts[keyId] ?? '').trim();
    const res = await fetch(`/api/search/config/${providerId}/keys/${keyId}`, {
      method: 'PATCH',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({
        cooldownOverrideSec: raw === '' ? null : Number(raw),
      }),
    });
    if (res.ok) {
      setConfig((await res.json()) as SearchConfigPublic);
      onNotice('Updated key cooldown override.');
    } else {
      onError('Could not save cooldown override.');
    }
  };

  const statusText = (k: SearchConfigPublic['providers'][SearchProviderId]['keys'][number]) => {
    const liveCd = fmtCd(k.cooldownUntil);
    if (liveCd) return { text: `Cooldown ${liveCd}`, cls: 'text-amber-300' };
    if (k.cooldownActive) return { text: '429 Cooldown', cls: 'text-amber-300' };
    if (k.lastStatus === 'ok') return { text: 'Verified', cls: 'text-emerald-400' };
    if (k.lastStatus === 'rate_limited') return { text: 'Rate Limited (429)', cls: 'text-amber-300' };
    if (k.lastStatus === 'auth_error') return { text: 'Auth Error (401/403)', cls: 'text-red-400' };
    if (k.lastStatus === 'error') return { text: 'Error', cls: 'text-red-300' };
    return { text: 'Untested', cls: 'text-slate-500' };
  };

  return (
    <section className="space-y-4">
      <div className="flex flex-wrap items-center justify-between gap-2 border-b border-slate-800 pb-2">
        <div className="flex items-center gap-2">
          <Search className="w-4 h-4 text-cyan-400" />
          <h2 className="font-display text-xl font-semibold text-slate-100">
            Search APIs (Multi-Key + Failover)
          </h2>
        </div>
        <div className="flex items-center gap-3">
          <span className="text-[11px] font-mono-tabular text-slate-500">
            {config.configPath}
          </span>
          <button
            type="button"
            disabled={resettingCooldowns}
            onClick={() => void resetAllCooldowns()}
            className="inline-flex items-center gap-1 px-2.5 py-1 rounded border border-slate-700 hover:border-amber-400 text-[11px] text-amber-200 disabled:opacity-50 whitespace-nowrap"
          >
            <RefreshCw className="w-3 h-3" />
            Reset All Cooldowns
          </button>
        </div>
      </div>

      {/* Search Tuning Block */}
      <div className="rounded-md border border-slate-800 bg-[#0D1117] p-4 space-y-3 text-xs">
        <div className="flex items-center gap-2 text-slate-200 font-semibold">
          <Sliders className="w-3.5 h-3.5 text-cyan-400" />
          <span>Search Tuning &amp; Auto-Feed</span>
        </div>
        <div className="grid grid-cols-1 sm:grid-cols-2 lg:grid-cols-4 gap-4 items-center">
          <div className="space-y-1">
            <div className="flex justify-between">
              <span className="text-slate-400">Max Results</span>
              <span className="font-mono-tabular text-cyan-300">{config.tuning.maxResults}</span>
            </div>
            <input
              type="range"
              min={3}
              max={20}
              value={config.tuning.maxResults}
              onChange={(e) => void updateTuning({ maxResults: Number(e.target.value) })}
              className="w-full accent-cyan-400"
            />
          </div>

          <div className="space-y-1">
            <div className="flex justify-between">
              <span className="text-slate-400">Auto-Feed Top N to AI</span>
              <span className="font-mono-tabular text-amber-300">{config.tuning.autoFeedTopN}</span>
            </div>
            <input
              type="range"
              min={0}
              max={10}
              value={config.tuning.autoFeedTopN}
              onChange={(e) => void updateTuning({ autoFeedTopN: Number(e.target.value) })}
              className="w-full accent-amber-400"
            />
          </div>

          <div className="space-y-1">
            <span className="block text-slate-400">Freshness / Time Range</span>
            <select
              value={config.tuning.freshness}
              onChange={(e) => void updateTuning({ freshness: e.target.value as SearchFreshness })}
              className="w-full rounded border border-slate-700 bg-[#080A0D] px-2.5 py-1.5 text-xs text-slate-100"
            >
              <option value="any">Any time</option>
              <option value="day">Past 24 hours</option>
              <option value="week">Past week</option>
              <option value="month">Past month</option>
              <option value="year">Past year</option>
            </select>
          </div>

          <label className="inline-flex items-center gap-2 text-slate-200 cursor-pointer pt-3">
            <input
              type="checkbox"
              checked={config.tuning.safeSearch}
              onChange={(e) => void updateTuning({ safeSearch: e.target.checked })}
              className="accent-cyan-400"
            />
            Safe Search
          </label>
        </div>
      </div>

      <p className="text-xs text-slate-400">
        Reorder providers and add multiple keys per provider. If a key hits a rate limit (429), auth error (401/403), or timeout, search automatically rotates to the next enabled key and then the next provider in priority order.
      </p>

      <div className="space-y-3">
        {config.providerOrder.map((provId, pIdx) => {
          const p = config.providers[provId];
          const isAdding = addingFor === provId;
          return (
            <div
              key={provId}
              className="rounded-md border border-slate-800 bg-[#0D1117] p-4 space-y-3"
            >
              {/* Provider Row Header */}
              <div className="flex flex-wrap items-center justify-between gap-3">
                <div className="flex items-start gap-3 min-w-0">
                  <div className="flex flex-col gap-0.5 pt-0.5">
                    <button
                      type="button"
                      disabled={pIdx === 0}
                      onClick={() => void moveProvider(pIdx, -1)}
                      className="p-0.5 rounded text-slate-500 hover:text-slate-200 disabled:opacity-25"
                      aria-label={`Move ${p.label} up`}
                    >
                      <ArrowUp className="w-3 h-3" />
                    </button>
                    <button
                      type="button"
                      disabled={pIdx === config.providerOrder.length - 1}
                      onClick={() => void moveProvider(pIdx, 1)}
                      className="p-0.5 rounded text-slate-500 hover:text-slate-200 disabled:opacity-25"
                      aria-label={`Move ${p.label} down`}
                    >
                      <ArrowDown className="w-3 h-3" />
                    </button>
                  </div>
                  <div>
                    <div className="flex flex-wrap items-center gap-2">
                      <span className="text-[11px] font-mono-tabular text-slate-500">
                        #{pIdx + 1}
                      </span>
                      <span className="text-sm font-semibold text-slate-100">{p.label}</span>
                      <span className="text-[11px] font-mono-tabular text-slate-500">
                        · {p.keys.filter((k) => k.enabled).length} active key{p.keys.filter((k) => k.enabled).length === 1 ? '' : 's'}
                        {p.envConfigured ? ' · env fallback ready' : ''}
                      </span>
                    </div>
                    <p className="text-[11px] text-slate-400 mt-0.5">{p.description}</p>
                  </div>
                </div>

                <div className="flex items-center gap-3 shrink-0">
                  <label className="inline-flex items-center gap-1.5 text-xs text-slate-300 cursor-pointer">
                    <input
                      type="checkbox"
                      checked={p.enabled}
                      onChange={(e) => void toggleProvider(provId, e.target.checked)}
                      className="accent-cyan-400"
                    />
                    Enabled
                  </label>
                  <button
                    type="button"
                    onClick={() => {
                      setAddingFor(isAdding ? null : provId);
                      setNewLabel('');
                      setNewKey('');
                    }}
                    className="inline-flex items-center gap-1 px-2.5 py-1.5 rounded border border-slate-700 hover:border-cyan-400 text-xs text-cyan-200 whitespace-nowrap"
                  >
                    <Plus className="w-3.5 h-3.5" />
                    Add Key
                  </button>
                </div>
              </div>

              {/* SearXNG Custom Base URL */}
              {p.requiresBaseUrl && (
                <div className="flex flex-wrap items-end gap-2 pt-2 border-t border-slate-800/70">
                  <div className="flex-1 min-w-[220px]">
                    <label className="block text-[11px] text-slate-400 mb-1">
                      SearXNG Instance Base URL (supports LAN / localhost / HTTPS)
                    </label>
                    <input
                      type="url"
                      value={searxUrlDraft}
                      onChange={(e) => setSearxUrlDraft(e.target.value)}
                      placeholder="https://searx.yourdomain.com or http://127.0.0.1:8888"
                      className="w-full rounded border border-slate-700 bg-[#080A0D] px-3 py-1.5 text-xs font-mono-tabular text-slate-100 focus:outline-none focus:border-cyan-400"
                    />
                  </div>
                  <button
                    type="button"
                    disabled={busyProvider === 'searxng'}
                    onClick={() => void saveSearxUrl()}
                    className="px-3 py-1.5 rounded border border-slate-700 hover:border-emerald-400 text-xs text-emerald-200 disabled:opacity-50"
                  >
                    Save URL
                  </button>
                </div>
              )}

              {/* Dynamic + Add Key Form */}
              {isAdding && (
                <div className="rounded border border-cyan-500/30 bg-[#080A0D] p-3 grid grid-cols-1 md:grid-cols-12 gap-2 items-end">
                  <div className="md:col-span-3">
                    <label className="block text-[11px] text-slate-400 mb-1">Label</label>
                    <input
                      type="text"
                      value={newLabel}
                      onChange={(e) => setNewLabel(e.target.value)}
                      placeholder="Primary / Backup #2"
                      className="w-full rounded border border-slate-700 bg-[#0D1117] px-2.5 py-1.5 text-xs text-slate-100 focus:outline-none focus:border-cyan-400"
                    />
                  </div>
                  <div className="md:col-span-6">
                    <label className="block text-[11px] text-slate-400 mb-1">
                      API Key {p.keyOptional ? '(optional)' : ''}
                    </label>
                    <input
                      type="password"
                      autoComplete="off"
                      value={newKey}
                      onChange={(e) => setNewKey(e.target.value)}
                      placeholder={`Paste ${p.label} API key...`}
                      className="w-full rounded border border-slate-700 bg-[#0D1117] px-2.5 py-1.5 text-xs font-mono-tabular text-slate-100 focus:outline-none focus:border-cyan-400"
                    />
                  </div>
                  <div className="md:col-span-3 flex items-center justify-end gap-2">
                    <button
                      type="button"
                      onClick={() => setAddingFor(null)}
                      className="px-2.5 py-1.5 rounded text-xs text-slate-400 hover:text-slate-200"
                    >
                      Cancel
                    </button>
                    <button
                      type="button"
                      onClick={() => void handleAddKey(provId)}
                      className="px-3 py-1.5 rounded bg-amber-500 hover:bg-amber-400 text-xs font-semibold text-slate-950"
                    >
                      Save Key
                    </button>
                  </div>
                </div>
              )}

              {/* Dynamic Keys List */}
              {p.keys.length > 0 ? (
                <div className="divide-y divide-slate-800/70 rounded border border-slate-800/80 bg-[#080A0D]">
                  {p.keys.map((k, kIdx) => {
                    const st = statusText(k);
                    const isExpanded = Boolean(expandedKeyIds[k.id]);
                    const liveCd = fmtCd(k.cooldownUntil);
                    const cdVal =
                      cooldownDrafts[k.id] !== undefined
                        ? cooldownDrafts[k.id]
                        : k.cooldownOverrideSec === null
                        ? ''
                        : String(k.cooldownOverrideSec);
                    return (
                      <div key={k.id} className="text-xs">
                        <div className="px-3 py-2 flex flex-wrap items-center justify-between gap-2">
                          <div className="flex items-center gap-2 min-w-0">
                            <div className="flex items-center gap-0.5 shrink-0">
                              <button
                                type="button"
                                disabled={kIdx === 0}
                                onClick={() => void moveKey(provId, kIdx, -1)}
                                className="p-0.5 text-slate-500 hover:text-slate-200 disabled:opacity-25"
                                aria-label="Raise key priority"
                              >
                                <ArrowUp className="w-3 h-3" />
                              </button>
                              <button
                                type="button"
                                disabled={kIdx === p.keys.length - 1}
                                onClick={() => void moveKey(provId, kIdx, 1)}
                                className="p-0.5 text-slate-500 hover:text-slate-200 disabled:opacity-25"
                                aria-label="Lower key priority"
                              >
                                <ArrowDown className="w-3 h-3" />
                              </button>
                            </div>
                            <button
                              type="button"
                              onClick={() =>
                                setExpandedKeyIds((prev) => ({ ...prev, [k.id]: !prev[k.id] }))
                              }
                              className="p-0.5 text-slate-500 hover:text-slate-200 shrink-0"
                              aria-label="Toggle key details"
                            >
                              {isExpanded ? <ChevronDown className="w-3.5 h-3.5" /> : <ChevronRight className="w-3.5 h-3.5" />}
                            </button>
                            <input
                              type="checkbox"
                              checked={k.enabled}
                              onChange={(e) => void toggleKey(provId, k.id, e.target.checked)}
                              className="accent-cyan-400"
                              aria-label={`Enable ${k.label}`}
                            />
                            <div className="min-w-0">
                              <div className="flex flex-wrap items-center gap-2">
                                <span className="font-medium text-slate-200">{k.label}</span>
                                <span className="font-mono-tabular text-[11px] text-slate-500">
                                  {k.maskedKey}
                                </span>
                                <span className={`font-mono-tabular text-[10px] ${st.cls}`}>
                                  · {st.text}
                                </span>
                              </div>
                              <div className="font-mono-tabular text-[10px] text-slate-500 flex flex-wrap gap-3">
                                <span>Latency: {k.lastLatencyMs !== null ? `${k.lastLatencyMs}ms` : '—'}</span>
                                <span>Today: {k.requestsToday} req / {k.errorsToday} err</span>
                              </div>
                              {k.lastError && k.lastStatus !== 'ok' && (
                                <div className="text-[10px] text-red-300/80 truncate max-w-md">
                                  {k.lastError}
                                </div>
                              )}
                            </div>
                          </div>

                          <div className="flex items-center gap-1.5 shrink-0">
                            {(liveCd || k.cooldownActive) && (
                              <button
                                type="button"
                                onClick={() => void clearKeyCooldown(provId, k.id)}
                                className="px-2 py-1 rounded border border-amber-500/40 text-[11px] text-amber-200 hover:bg-amber-500/10"
                              >
                                Clear CD
                              </button>
                            )}
                            <button
                              type="button"
                              disabled={testingKeyId === k.id}
                              onClick={() => void testKey(provId, k.id)}
                              className="inline-flex items-center gap-1 px-2 py-1 rounded border border-slate-700 hover:border-cyan-400 text-[11px] text-cyan-200 disabled:opacity-50"
                            >
                              <Zap className="w-3 h-3" />
                              {testingKeyId === k.id ? 'Testing...' : 'Test'}
                            </button>
                            <button
                              type="button"
                              onClick={() => void deleteKey(provId, k.id)}
                              className="p-1 rounded text-slate-500 hover:text-red-400"
                              aria-label={`Delete ${k.label}`}
                            >
                              <Trash2 className="w-3.5 h-3.5" />
                            </button>
                          </div>
                        </div>

                        {isExpanded && (
                          <div className="px-4 py-2.5 border-t border-slate-800/70 bg-[#0D1117]/60 flex flex-wrap items-end gap-3 text-[11px]">
                            <div>
                              <label className="block text-[10px] text-slate-500 mb-1">
                                Cooldown Override (sec, blank = default)
                              </label>
                              <input
                                type="number"
                                min={0}
                                value={cdVal}
                                onChange={(e) =>
                                  setCooldownDrafts((prev) => ({ ...prev, [k.id]: e.target.value }))
                                }
                                placeholder="60"
                                className="w-36 rounded border border-slate-700 bg-[#080A0D] px-2.5 py-1 text-xs font-mono-tabular text-slate-100"
                              />
                            </div>
                            <button
                              type="button"
                              onClick={() => void saveKeyCooldownOverride(provId, k.id)}
                              className="px-2.5 py-1 rounded border border-cyan-500/50 text-cyan-200 hover:bg-cyan-500/15"
                            >
                              Save Override
                            </button>
                          </div>
                        )}
                      </div>
                    );
                  })}
                </div>
              ) : (
                <div className="text-[11px] text-slate-500 font-mono-tabular">
                  No keys added yet — click &ldquo;+ Add Key&rdquo; to add one or more keys (or set {p.envVar} in .env).
                </div>
              )}
            </div>
          );
        })}
      </div>
    </section>
  );
}
