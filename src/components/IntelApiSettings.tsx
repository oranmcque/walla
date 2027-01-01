import { useEffect, useState } from 'react';
import { Database, RefreshCw, RotateCcw, Save, Trash2 } from 'lucide-react';
import type { IntelConfigPublic, IntelConnectorConfigPublic } from '../types';

interface IntelApiSettingsProps {
  onNotice: (msg: string) => void;
  onError: (msg: string) => void;
}

interface ConnectorDraft {
  enabled: boolean;
  endpointUrl: string;
  secondaryUrl: string;
  authHeader: string;
  useKeygate: boolean;
  newApiKey: string;
}

export function IntelApiSettings({ onNotice, onError }: IntelApiSettingsProps) {
  const [config, setConfig] = useState<IntelConfigPublic | null>(null);
  const [loading, setLoading] = useState(true);
  const [saving, setSaving] = useState(false);
  const [clearing, setClearing] = useState(false);

  const [secUserAgent, setSecUserAgent] = useState('ResearchEngine/1.0 (contact@example.com)');
  const [cacheTtlMinutes, setCacheTtlMinutes] = useState(360);
  const [drafts, setDrafts] = useState<Record<string, ConnectorDraft>>({});

  const applyConfig = (data: IntelConfigPublic) => {
    setConfig(data);
    setSecUserAgent(data.secUserAgent);
    setCacheTtlMinutes(data.cacheTtlMinutes);
    const nextDrafts: Record<string, ConnectorDraft> = {};
    for (const c of data.connectors || []) {
      nextDrafts[c.id] = {
        enabled: c.enabled,
        endpointUrl: c.endpointUrl,
        secondaryUrl: c.secondaryUrl || '',
        authHeader: c.authHeader || '',
        useKeygate: c.useKeygate,
        newApiKey: '',
      };
    }
    setDrafts(nextDrafts);
  };

  const loadConfig = async () => {
    setLoading(true);
    try {
      const res = await fetch('/api/intel/config');
      const data = (await res.json()) as IntelConfigPublic;
      if (!res.ok) throw new Error('Failed to load intel API settings.');
      applyConfig(data);
    } catch (err) {
      onError(err instanceof Error ? err.message : 'Unable to load Intel API config.');
    } finally {
      setLoading(false);
    }
  };

  useEffect(() => {
    void loadConfig();
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);

  const updateDraft = (id: string, patch: Partial<ConnectorDraft>) => {
    setDrafts((prev) => ({
      ...prev,
      [id]: {
        ...(prev[id] || {
          enabled: true,
          endpointUrl: '',
          secondaryUrl: '',
          authHeader: '',
          useKeygate: false,
          newApiKey: '',
        }),
        ...patch,
      },
    }));
  };

  const handleSaveAll = async () => {
    if (!config) return;
    setSaving(true);
    try {
      const connectorsPayload: Record<string, Record<string, unknown>> = {};
      for (const c of config.connectors || []) {
        const d = drafts[c.id];
        if (!d) continue;
        const entry: Record<string, unknown> = {
          enabled: d.enabled,
          endpointUrl: d.endpointUrl.trim() || c.defaultEndpointUrl,
          authHeader: d.authHeader.trim(),
          useKeygate: d.useKeygate,
        };
        if (c.defaultSecondaryUrl !== undefined) {
          entry.secondaryUrl = d.secondaryUrl.trim() || c.defaultSecondaryUrl;
        }
        if (d.newApiKey.trim()) {
          entry.apiKey = d.newApiKey.trim();
        }
        connectorsPayload[c.id] = entry;
      }

      const res = await fetch('/api/intel/config', {
        method: 'PATCH',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          secUserAgent: secUserAgent.trim(),
          cacheTtlMinutes,
          connectors: connectorsPayload,
        }),
      });
      const data = (await res.json()) as IntelConfigPublic;
      if (!res.ok) throw new Error('Could not save Intel API settings.');
      applyConfig(data);
      onNotice('All Intel / Money API endpoints and credentials saved.');
    } catch (err) {
      onError(err instanceof Error ? err.message : 'Save failed.');
    } finally {
      setSaving(false);
    }
  };

  const handleClearConnectorKey = async (c: IntelConnectorConfigPublic) => {
    try {
      const res = await fetch('/api/intel/config', {
        method: 'PATCH',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ connectors: { [c.id]: { apiKey: null } } }),
      });
      const data = (await res.json()) as IntelConfigPublic;
      if (!res.ok) throw new Error('Could not clear key.');
      applyConfig(data);
      onNotice(`Cleared custom key for ${c.label}.`);
    } catch (err) {
      onError(err instanceof Error ? err.message : 'Clear failed.');
    }
  };

  const handleClearCache = async () => {
    setClearing(true);
    try {
      const res = await fetch('/api/intel/cache/clear', { method: 'POST' });
      const data = (await res.json()) as { removed: number; config: IntelConfigPublic };
      if (!res.ok) throw new Error('Failed to clear cache.');
      applyConfig(data.config);
      onNotice(`Cleared ${data.removed} cached API response${data.removed === 1 ? '' : 's'}.`);
    } catch (err) {
      onError(err instanceof Error ? err.message : 'Cache clear failed.');
    } finally {
      setClearing(false);
    }
  };

  if (loading || !config) {
    return (
      <div className="py-12 text-center text-xs font-mono-tabular text-slate-400">
        Loading primary-source API settings...
      </div>
    );
  }

  return (
    <div className="space-y-6 text-xs">
      <div className="flex flex-wrap items-center justify-between gap-3 pb-3 border-b border-slate-800/80">
        <div>
          <h2 className="font-display text-xl font-semibold text-slate-100">
            Follow the Money — Custom Endpoints &amp; Credentials
          </h2>
          <p className="text-slate-400 mt-0.5">
            Every registry URL, auth header, API key, and Keygate toggle is editable. Stored at{' '}
            <span className="font-mono-tabular text-slate-300">{config.configPath}</span>.
          </p>
        </div>
        <button
          type="button"
          disabled={saving}
          onClick={() => void handleSaveAll()}
          className="inline-flex items-center gap-1.5 min-h-[40px] px-4 py-2 rounded-md bg-amber-500 hover:bg-amber-400 disabled:opacity-50 text-xs font-semibold text-slate-950"
        >
          <Save className="w-3.5 h-3.5" />
          {saving ? 'Saving...' : 'Save All Intel APIs'}
        </button>
      </div>

      {/* SEC User-Agent & Local Cache TTL */}
      <div className="rounded-md border border-slate-800 bg-[#0D1117] p-4 space-y-4">
        <div className="space-y-1.5">
          <label className="block font-semibold text-slate-100">
            SEC EDGAR User-Agent Header (Required by data.sec.gov)
          </label>
          <input
            type="text"
            value={secUserAgent}
            onChange={(e) => setSecUserAgent(e.target.value)}
            className="w-full min-h-[38px] rounded border border-slate-700 bg-[#080A0D] px-3 py-2 font-mono-tabular text-slate-100 focus:outline-none focus:border-cyan-400"
          />
        </div>

        <div className="grid grid-cols-1 md:grid-cols-2 gap-4 pt-3 border-t border-slate-800/80 items-center">
          <div className="space-y-1.5">
            <div className="flex justify-between">
              <span className="font-semibold text-slate-100">Local JSON Cache TTL</span>
              <span className="font-mono-tabular text-cyan-300">
                {cacheTtlMinutes >= 60 ? `${(cacheTtlMinutes / 60).toFixed(1)}h` : `${cacheTtlMinutes}m`}
              </span>
            </div>
            <input
              type="range"
              min={15}
              max={1440}
              step={15}
              value={cacheTtlMinutes}
              onChange={(e) => setCacheTtlMinutes(Number(e.target.value))}
              className="w-full accent-cyan-400"
            />
          </div>

          <div className="flex items-center justify-between gap-3 rounded border border-slate-800 bg-[#080A0D] px-3.5 py-2.5">
            <div className="flex items-center gap-2 min-w-0">
              <Database className="w-4 h-4 text-cyan-400 shrink-0" />
              <div className="min-w-0">
                <div className="font-mono-tabular text-slate-200">{config.cacheEntries} cached queries</div>
                <div className="text-[10px] text-slate-500 truncate">{config.cachePath}</div>
              </div>
            </div>
            <button
              type="button"
              disabled={clearing}
              onClick={() => void handleClearCache()}
              className="inline-flex items-center gap-1 px-2.5 py-1.5 rounded border border-slate-700 hover:border-amber-400 text-[11px] text-slate-200 disabled:opacity-50 shrink-0"
            >
              <RefreshCw className={`w-3 h-3 ${clearing ? 'animate-spin' : ''}`} />
              Purge Cache
            </button>
          </div>
        </div>
      </div>

      {/* Editable Cards for ALL 7 Connectors */}
      <div className="space-y-3">
        {(config.connectors || []).map((c) => {
          const d = drafts[c.id];
          if (!d) return null;
          return (
            <div
              key={c.id}
              className={`rounded-lg border p-4 space-y-3 transition-colors ${
                d.enabled
                  ? 'border-slate-800 bg-[#0D1117]'
                  : 'border-slate-800/50 bg-[#0A0D12]/60 opacity-70'
              }`}
            >
              <div className="flex flex-wrap items-center justify-between gap-2">
                <div className="flex items-center gap-2.5">
                  <input
                    type="checkbox"
                    checked={d.enabled}
                    onChange={(e) => updateDraft(c.id, { enabled: e.target.checked })}
                    className="w-4 h-4 accent-amber-400"
                    aria-label={`Enable ${c.label}`}
                  />
                  <div>
                    <div className="font-semibold text-sm text-slate-100">{c.label}</div>
                    <div className="text-[11px] text-slate-400">{c.note}</div>
                  </div>
                </div>

                <div className="flex flex-wrap items-center gap-2">
                  <label className="inline-flex items-center gap-1.5 px-2.5 py-1 rounded border border-amber-500/35 bg-amber-500/10 text-[11px] text-amber-200 cursor-pointer">
                    <input
                      type="checkbox"
                      checked={d.useKeygate}
                      onChange={(e) => updateDraft(c.id, { useKeygate: e.target.checked })}
                      className="accent-amber-400"
                    />
                    <span>Use Keygate</span>
                  </label>
                  <button
                    type="button"
                    onClick={() =>
                      updateDraft(c.id, {
                        endpointUrl: c.defaultEndpointUrl,
                        secondaryUrl: c.defaultSecondaryUrl || '',
                      })
                    }
                    className="inline-flex items-center gap-1 px-2 py-1 rounded border border-slate-700 hover:border-slate-500 text-[11px] text-slate-300"
                    title="Reset endpoint URL to official default"
                  >
                    <RotateCcw className="w-3 h-3" />
                    Default URL
                  </button>
                </div>
              </div>

              <div className="grid grid-cols-1 lg:grid-cols-2 gap-3">
                <label className="block space-y-1">
                  <span className="text-[11px] font-medium text-slate-300">
                    Endpoint URL (custom / Keygate route)
                  </span>
                  <input
                    type="url"
                    value={d.endpointUrl}
                    onChange={(e) => updateDraft(c.id, { endpointUrl: e.target.value })}
                    placeholder={c.defaultEndpointUrl}
                    className="w-full min-h-[36px] rounded border border-slate-700 bg-[#080A0D] px-3 py-1.5 font-mono-tabular text-[11px] text-cyan-200 focus:outline-none focus:border-cyan-400"
                  />
                </label>

                {c.defaultSecondaryUrl !== undefined && (
                  <label className="block space-y-1">
                    <span className="text-[11px] font-medium text-slate-300">
                      Company Tickers JSON URL
                    </span>
                    <input
                      type="url"
                      value={d.secondaryUrl}
                      onChange={(e) => updateDraft(c.id, { secondaryUrl: e.target.value })}
                      placeholder={c.defaultSecondaryUrl}
                      className="w-full min-h-[36px] rounded border border-slate-700 bg-[#080A0D] px-3 py-1.5 font-mono-tabular text-[11px] text-cyan-200 focus:outline-none focus:border-cyan-400"
                    />
                  </label>
                )}

                <div className="space-y-1">
                  <div className="flex items-center justify-between gap-2 text-[11px]">
                    <span className="font-medium text-slate-300">API Key (optional override)</span>
                    <span className="font-mono-tabular text-amber-300 flex items-center gap-2">
                      {c.maskedKey}
                      {c.hasApiKey && (
                        <button
                          type="button"
                          onClick={() => void handleClearConnectorKey(c)}
                          className="text-red-300 hover:text-red-200 inline-flex items-center gap-0.5"
                          title="Clear saved key"
                        >
                          <Trash2 className="w-3 h-3" />
                        </button>
                      )}
                    </span>
                  </div>
                  <input
                    type="password"
                    autoComplete="off"
                    value={d.newApiKey}
                    onChange={(e) => updateDraft(c.id, { newApiKey: e.target.value })}
                    placeholder="Leave blank to use Keygate or public access"
                    className="w-full min-h-[36px] rounded border border-slate-700 bg-[#080A0D] px-3 py-1.5 font-mono-tabular text-[11px] text-slate-100 placeholder:text-slate-500 focus:outline-none focus:border-cyan-400"
                  />
                </div>

                <label className="block space-y-1">
                  <span className="text-[11px] font-medium text-slate-300">
                    Auth Header Name (optional)
                  </span>
                  <input
                    type="text"
                    value={d.authHeader}
                    onChange={(e) => updateDraft(c.id, { authHeader: e.target.value })}
                    placeholder="Blank = default (or Keygate header)"
                    className="w-full min-h-[36px] rounded border border-slate-700 bg-[#080A0D] px-3 py-1.5 font-mono-tabular text-[11px] text-slate-100 placeholder:text-slate-500 focus:outline-none focus:border-cyan-400"
                  />
                </label>
              </div>
            </div>
          );
        })}
      </div>
    </div>
  );
}
