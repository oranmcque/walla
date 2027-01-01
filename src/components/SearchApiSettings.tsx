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
  const [newBaseUrl, setNewBaseUrl] = useState('');
  const [newUseKeygate, setNewUseKeygate] = useState(false);
  const [newAuthHeader, setNewAuthHeader] = useState('');
  const [testingKeyId, setTestingKeyId] = useState<string | null>(null);
  const [providerDrafts, setProviderDrafts] = useState<
    Record<string, { baseUrl: string; authHeader: string; useKeygate: boolean }>
  >({});
  const [busyProvider, setBusyProvider] = useState<string | null>(null);
  const [nowMs, setNowMs] = useState(() => Date.now());
  const [expandedKeyIds, setExpandedKeyIds] = useState<Record<string, boolean>>({});
  const [keyDrafts, setKeyDrafts] = useState<
    Record<
      string,
      {
        cooldownOverrideSec: string;
        baseUrl: string;
        authHeader: string;
        useKeygate: boolean;
        newApiKey: string;
      }
    >
  >({});
  const [resettingCooldowns, setResettingCooldowns] = useState(false);

  const syncProviderDrafts = (cfg: SearchConfigPublic) => {
    const next: Record<string, { baseUrl: string; authHeader: string; useKeygate: boolean }> = {};
    for (const id of cfg.providerOrder) {
      const p = cfg.providers[id];
      next[id] = {
        baseUrl: p.baseUrl || '',
        authHeader: p.authHeader || '',
        useKeygate: Boolean(p.useKeygate),
      };
    }
    setProviderDrafts(next);
  };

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
      const loaded = data as SearchConfigPublic;
      setConfig(loaded);
      syncProviderDrafts(loaded);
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

  const saveProviderEndpoint = async (providerId: SearchProviderId, overrideBaseUrl?: string) => {
    const draft = providerDrafts[providerId] ?? {
      baseUrl: config.providers[providerId].baseUrl || '',
      authHeader: config.providers[providerId].authHeader || '',
      useKeygate: Boolean(config.providers[providerId].useKeygate),
    };
    setBusyProvider(providerId);
    try {
      const nextUrl = overrideBaseUrl !== undefined ? overrideBaseUrl : draft.baseUrl.trim();
      const res = await fetch(`/api/search/config/${providerId}`, {
        method: 'PATCH',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          baseUrl: nextUrl,
          useKeygate: draft.useKeygate,
          authHeader: draft.authHeader.trim(),
        }),
      });
      const data = await res.json();
      if (!res.ok) throw new Error(data.error || `Could not save ${config.providers[providerId].label} endpoint.`);
      const updated = data as SearchConfigPublic;
      setConfig(updated);
      syncProviderDrafts(updated);
      onNotice(`Saved ${config.providers[providerId].label} endpoint & auth settings.`);
    } catch (err) {
      onError(err instanceof Error ? err.message : 'Failed to save provider settings.');
    } finally {
      setBusyProvider(null);
    }
  };

  const handleAddKey = async (providerId: SearchProviderId) => {
    const trimmed = newKey.trim();
    const prov = config.providers[providerId];
    const optional = prov.keyOptional || newUseKeygate || Boolean(prov.useKeygate);
    if (!optional && !trimmed) {
      onError('Enter an API key or enable Use Keygate before saving.');
      return;
    }
    const res = await fetch(`/api/search/config/${providerId}/keys`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({
        label: newLabel.trim(),
        apiKey: trimmed,
        baseUrl: newBaseUrl.trim() || undefined,
        useKeygate: newUseKeygate,
        authHeader: newAuthHeader.trim() || undefined,
      }),
    });
    const data = await res.json();
    if (!res.ok) {
      onError(data.error || 'Could not add API key.');
      return;
    }
    setConfig(data as SearchConfigPublic);
    setNewLabel('');
    setNewKey('');
    setNewBaseUrl('');
    setNewUseKeygate(false);
    setNewAuthHeader('');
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

  const saveKeyOverrides = async (providerId: SearchProviderId, keyId: string) => {
    const draft = keyDrafts[keyId];
    if (!draft) return;
    const rawCd = draft.cooldownOverrideSec.trim();
    const payload: Record<string, unknown> = {
      cooldownOverrideSec: rawCd === '' ? null : Number(rawCd),
      baseUrl: draft.baseUrl.trim(),
      useKeygate: draft.useKeygate,
      authHeader: draft.authHeader.trim(),
    };
    if (draft.newApiKey.trim()) {
      payload.apiKey = draft.newApiKey.trim();
    }
    const res = await fetch(`/api/search/config/${providerId}/keys/${keyId}`, {
      method: 'PATCH',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify(payload),
    });
    if (res.ok) {
      setConfig((await res.json()) as SearchConfigPublic);
      setKeyDrafts((prev) => ({ ...prev, [keyId]: { ...draft, newApiKey: '' } }));
      onNotice('Updated key endpoint & auth overrides.');
    } else {
      onError('Could not save key overrides.');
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
                        setNewBaseUrl('');
                        setNewUseKeygate(Boolean(p.useKeygate));
                        setNewAuthHeader(p.authHeader || '');
                      }}
                      className="inline-flex items-center gap-1 px-2.5 py-1.5 rounded border border-slate-700 hover:border-cyan-400 text-xs text-cyan-200 whitespace-nowrap"
                    >
                      <Plus className="w-3.5 h-3.5" />
                      Add Key
                    </button>
                  </div>
                </div>

                {/* Custom Endpoint URL & Auth (ALL 6 providers) */}
                {(() => {
                  const pDraft = providerDrafts[provId] ?? {
                    baseUrl: p.baseUrl || '',
                    authHeader: p.authHeader || '',
                    useKeygate: Boolean(p.useKeygate),
                  };
                  return (
                    <div className="pt-2.5 border-t border-slate-800/70 grid grid-cols-1 md:grid-cols-12 gap-2.5 items-end text-xs">
                      <div className="md:col-span-5">
                        <div className="flex items-center justify-between mb-1">
                          <label className="text-[11px] text-slate-400">
                            Endpoint URL {p.requiresBaseUrl ? '(supports LAN / localhost)' : '(custom / Keygate override)'}
                          </label>
                          {p.defaultBaseUrl && (
                            <button
                              type="button"
                              onClick={() =>
                                setProviderDrafts((prev) => ({
                                  ...prev,
                                  [provId]: { ...pDraft, baseUrl: p.defaultBaseUrl || '' },
                                }))
                              }
                              className="text-[10px] text-cyan-400/80 hover:text-cyan-300"
                            >
                              Default URL
                            </button>
                          )}
                        </div>
                        <input
                          type="url"
                          value={pDraft.baseUrl}
                          onChange={(e) =>
                            setProviderDrafts((prev) => ({
                              ...prev,
                              [provId]: { ...pDraft, baseUrl: e.target.value },
                            }))
                          }
                          placeholder={p.defaultBaseUrl || 'https://searx.yourdomain.com or http://62.171.135.244:7000/...'}
                          className="w-full rounded border border-slate-700 bg-[#080A0D] px-2.5 py-1.5 text-xs font-mono-tabular text-slate-100 focus:outline-none focus:border-cyan-400"
                        />
                      </div>
                      <div className="md:col-span-3">
                        <label className="block text-[11px] text-slate-400 mb-1">Auth Header (optional)</label>
                        <input
                          type="text"
                          value={pDraft.authHeader}
                          onChange={(e) =>
                            setProviderDrafts((prev) => ({
                              ...prev,
                              [provId]: { ...pDraft, authHeader: e.target.value },
                            }))
                          }
                          placeholder="Authorization / x-api-key"
                          className="w-full rounded border border-slate-700 bg-[#080A0D] px-2.5 py-1.5 text-xs font-mono-tabular text-slate-100 focus:outline-none focus:border-cyan-400"
                        />
                      </div>
                      <div className="md:col-span-2 pb-1.5">
                        <label className="inline-flex items-center gap-1.5 text-[11px] text-amber-200 cursor-pointer whitespace-nowrap">
                          <input
                            type="checkbox"
                            checked={pDraft.useKeygate}
                            onChange={(e) =>
                              setProviderDrafts((prev) => ({
                                ...prev,
                                [provId]: { ...pDraft, useKeygate: e.target.checked },
                              }))
                            }
                            className="accent-amber-400"
                          />
                          Use Keygate
                        </label>
                      </div>
                      <div className="md:col-span-2 flex justify-end">
                        <button
                          type="button"
                          disabled={busyProvider === provId}
                          onClick={() => void saveProviderEndpoint(provId)}
                          className="w-full md:w-auto px-3 py-1.5 rounded border border-slate-700 hover:border-emerald-400 text-xs text-emerald-200 disabled:opacity-50 whitespace-nowrap"
                        >
                          {busyProvider === provId ? 'Saving...' : 'Save Endpoint'}
                        </button>
                      </div>
                    </div>
                  );
                })()}

                {/* Dynamic + Add Key Form */}
                {isAdding && (
                  <div className="rounded border border-cyan-500/30 bg-[#080A0D] p-3 space-y-2.5">
                    <div className="grid grid-cols-1 md:grid-cols-12 gap-2 items-end">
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
                          API Key {p.keyOptional || newUseKeygate ? '(optional — blank uses Keygate)' : ''}
                        </label>
                        <input
                          type="password"
                          autoComplete="off"
                          value={newKey}
                          onChange={(e) => setNewKey(e.target.value)}
                          placeholder={newUseKeygate ? 'Blank to use Keygate master key' : `Paste ${p.label} API key...`}
                          className="w-full rounded border border-slate-700 bg-[#0D1117] px-2.5 py-1.5 text-xs font-mono-tabular text-slate-100 focus:outline-none focus:border-cyan-400"
                        />
                      </div>
                      <div className="md:col-span-3 pb-1.5">
                        <label className="inline-flex items-center gap-1.5 text-[11px] text-amber-200 cursor-pointer">
                          <input
                            type="checkbox"
                            checked={newUseKeygate}
                            onChange={(e) => setNewUseKeygate(e.target.checked)}
                            className="accent-amber-400"
                          />
                          Use Keygate key
                        </label>
                      </div>
                    </div>
                    <div className="grid grid-cols-1 md:grid-cols-12 gap-2 items-end">
                      <div className="md:col-span-6">
                        <label className="block text-[11px] text-slate-400 mb-1">Per-Key Base URL Override (optional)</label>
                        <input
                          type="url"
                          value={newBaseUrl}
                          onChange={(e) => setNewBaseUrl(e.target.value)}
                          placeholder="Leave blank to use provider endpoint"
                          className="w-full rounded border border-slate-700 bg-[#0D1117] px-2.5 py-1.5 text-xs font-mono-tabular text-slate-100 focus:outline-none focus:border-cyan-400"
                        />
                      </div>
                      <div className="md:col-span-3">
                        <label className="block text-[11px] text-slate-400 mb-1">Auth Header Override</label>
                        <input
                          type="text"
                          value={newAuthHeader}
                          onChange={(e) => setNewAuthHeader(e.target.value)}
                          placeholder="Optional header name"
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
                  </div>
                )}

              {/* Dynamic Keys List */}
              {p.keys.length > 0 ? (
                <div className="divide-y divide-slate-800/70 rounded border border-slate-800/80 bg-[#080A0D]">
                  {p.keys.map((k, kIdx) => {
                    const st = statusText(k);
                    const isExpanded = Boolean(expandedKeyIds[k.id]);
                    const liveCd = fmtCd(k.cooldownUntil);
                    const kDraft = keyDrafts[k.id] ?? {
                      cooldownOverrideSec: k.cooldownOverrideSec === null ? '' : String(k.cooldownOverrideSec),
                      baseUrl: k.baseUrl || '',
                      authHeader: k.authHeader || '',
                      useKeygate: Boolean(k.useKeygate),
                      newApiKey: '',
                    };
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
                              onClick={() => {
                                setExpandedKeyIds((prev) => ({ ...prev, [k.id]: !prev[k.id] }));
                                if (!keyDrafts[k.id]) {
                                  setKeyDrafts((prev) => ({
                                    ...prev,
                                    [k.id]: {
                                      cooldownOverrideSec: k.cooldownOverrideSec === null ? '' : String(k.cooldownOverrideSec),
                                      baseUrl: k.baseUrl || '',
                                      authHeader: k.authHeader || '',
                                      useKeygate: Boolean(k.useKeygate),
                                      newApiKey: '',
                                    },
                                  }));
                                }
                              }}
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
                                {(k.useKeygate || p.useKeygate) && (
                                  <span className="font-mono-tabular text-[10px] text-amber-300">
                                    · Keygate
                                  </span>
                                )}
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
                          <div className="px-4 py-3 border-t border-slate-800/70 bg-[#0D1117]/60 space-y-2.5 text-[11px]">
                            <div className="grid grid-cols-1 md:grid-cols-12 gap-2.5 items-end">
                              <div className="md:col-span-5">
                                <label className="block text-[10px] text-slate-500 mb-1">
                                  Base URL Override (blank = provider URL)
                                </label>
                                <input
                                  type="url"
                                  value={kDraft.baseUrl}
                                  onChange={(e) =>
                                    setKeyDrafts((prev) => ({
                                      ...prev,
                                      [k.id]: { ...kDraft, baseUrl: e.target.value },
                                    }))
                                  }
                                  placeholder={p.baseUrl || p.defaultBaseUrl || 'https://...'}
                                  className="w-full rounded border border-slate-700 bg-[#080A0D] px-2.5 py-1 text-xs font-mono-tabular text-slate-100"
                                />
                              </div>
                              <div className="md:col-span-3">
                                <label className="block text-[10px] text-slate-500 mb-1">Auth Header Override</label>
                                <input
                                  type="text"
                                  value={kDraft.authHeader}
                                  onChange={(e) =>
                                    setKeyDrafts((prev) => ({
                                      ...prev,
                                      [k.id]: { ...kDraft, authHeader: e.target.value },
                                    }))
                                  }
                                  placeholder="Optional header name"
                                  className="w-full rounded border border-slate-700 bg-[#080A0D] px-2.5 py-1 text-xs font-mono-tabular text-slate-100"
                                />
                              </div>
                              <div className="md:col-span-4">
                                <label className="block text-[10px] text-slate-500 mb-1">Replace API Key</label>
                                <input
                                  type="password"
                                  autoComplete="off"
                                  value={kDraft.newApiKey}
                                  onChange={(e) =>
                                    setKeyDrafts((prev) => ({
                                      ...prev,
                                      [k.id]: { ...kDraft, newApiKey: e.target.value },
                                    }))
                                  }
                                  placeholder="Leave blank to keep"
                                  className="w-full rounded border border-slate-700 bg-[#080A0D] px-2.5 py-1 text-xs font-mono-tabular text-slate-100"
                                />
                              </div>
                            </div>
                            <div className="flex flex-wrap items-end justify-between gap-3">
                              <div className="flex flex-wrap items-end gap-4">
                                <div>
                                  <label className="block text-[10px] text-slate-500 mb-1">
                                    Cooldown Override (sec, blank = default)
                                  </label>
                                  <input
                                    type="number"
                                    min={0}
                                    value={kDraft.cooldownOverrideSec}
                                    onChange={(e) =>
                                      setKeyDrafts((prev) => ({
                                        ...prev,
                                        [k.id]: { ...kDraft, cooldownOverrideSec: e.target.value },
                                      }))
                                    }
                                    placeholder="60"
                                    className="w-36 rounded border border-slate-700 bg-[#080A0D] px-2.5 py-1 text-xs font-mono-tabular text-slate-100"
                                  />
                                </div>
                                <label className="inline-flex items-center gap-1.5 text-[11px] text-amber-200 cursor-pointer pb-1">
                                  <input
                                    type="checkbox"
                                    checked={kDraft.useKeygate}
                                    onChange={(e) =>
                                      setKeyDrafts((prev) => ({
                                        ...prev,
                                        [k.id]: { ...kDraft, useKeygate: e.target.checked },
                                      }))
                                    }
                                    className="accent-amber-400"
                                  />
                                  Use Keygate master key
                                </label>
                              </div>
                              <button
                                type="button"
                                onClick={() => void saveKeyOverrides(provId, k.id)}
                                className="px-2.5 py-1 rounded border border-cyan-500/50 text-cyan-200 hover:bg-cyan-500/15"
                              >
                                Save Key Overrides
                              </button>
                            </div>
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
