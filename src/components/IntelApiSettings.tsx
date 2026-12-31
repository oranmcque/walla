import { useEffect, useState } from 'react';
import { Database, RefreshCw, Save, Trash2 } from 'lucide-react';
import type { IntelConfigPublic } from '../types';

interface IntelApiSettingsProps {
  onNotice: (msg: string) => void;
  onError: (msg: string) => void;
}

const FREE_SOURCES = [
  { name: 'SEC EDGAR', auth: 'None (custom User-Agent required)', url: 'data.sec.gov' },
  { name: 'USAspending', auth: 'None', url: 'api.usaspending.gov' },
  { name: 'ProPublica Form 990', auth: 'None', url: 'projects.propublica.org' },
  { name: 'GLEIF Corporate LEI', auth: 'None', url: 'api.gleif.org' },
  { name: 'Senate LDA Lobbying', auth: 'None', url: 'lda.senate.gov' },
  { name: 'LittleSis Power Map', auth: 'Public JSON (optional API key)', url: 'littlesis.org/api' },
  { name: 'OpenFEC Campaign Finance', auth: 'Free key (DEMO_KEY default)', url: 'api.open.fec.gov' },
];

export function IntelApiSettings({ onNotice, onError }: IntelApiSettingsProps) {
  const [config, setConfig] = useState<IntelConfigPublic | null>(null);
  const [loading, setLoading] = useState(true);
  const [saving, setSaving] = useState(false);
  const [clearing, setClearing] = useState(false);

  const [secUserAgent, setSecUserAgent] = useState('ResearchEngine/1.0 (contact@example.com)');
  const [cacheTtlMinutes, setCacheTtlMinutes] = useState(360);
  const [openFecKeyInput, setOpenFecKeyInput] = useState('');
  const [littleSisKeyInput, setLittleSisKeyInput] = useState('');

  const loadConfig = async () => {
    setLoading(true);
    try {
      const res = await fetch('/api/intel/config');
      const data = (await res.json()) as IntelConfigPublic;
      if (!res.ok) throw new Error('Failed to load intel API settings.');
      setConfig(data);
      setSecUserAgent(data.secUserAgent);
      setCacheTtlMinutes(data.cacheTtlMinutes);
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

  const handleSave = async () => {
    setSaving(true);
    try {
      const body: Record<string, unknown> = {
        secUserAgent: secUserAgent.trim(),
        cacheTtlMinutes,
      };
      if (openFecKeyInput.trim()) body.openFecApiKey = openFecKeyInput.trim();
      if (littleSisKeyInput.trim()) body.littleSisApiKey = littleSisKeyInput.trim();

      const res = await fetch('/api/intel/config', {
        method: 'PATCH',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify(body),
      });
      const data = (await res.json()) as IntelConfigPublic;
      if (!res.ok) throw new Error('Could not save Intel API settings.');
      setConfig(data);
      setOpenFecKeyInput('');
      setLittleSisKeyInput('');
      onNotice('Follow the Money API settings saved locally.');
    } catch (err) {
      onError(err instanceof Error ? err.message : 'Save failed.');
    } finally {
      setSaving(false);
    }
  };

  const handleClearKey = async (field: 'openFecApiKey' | 'littleSisApiKey') => {
    try {
      const res = await fetch('/api/intel/config', {
        method: 'PATCH',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ [field]: null }),
      });
      const data = (await res.json()) as IntelConfigPublic;
      if (!res.ok) throw new Error('Could not clear key.');
      setConfig(data);
      onNotice(field === 'openFecApiKey' ? 'OpenFEC reset to DEMO_KEY.' : 'LittleSis key cleared.');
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
      setConfig(data.config);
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
            Follow the Money — Primary-Source APIs
          </h2>
          <p className="text-slate-400 mt-0.5">
            Free public registries with local JSON caching. Stored at <span className="font-mono-tabular text-slate-300">{config.configPath}</span>.
          </p>
        </div>
        <button
          type="button"
          disabled={saving}
          onClick={() => void handleSave()}
          className="inline-flex items-center gap-1.5 px-4 py-2 rounded-md bg-amber-500 hover:bg-amber-400 disabled:opacity-50 text-xs font-semibold text-slate-950"
        >
          <Save className="w-3.5 h-3.5" />
          {saving ? 'Saving...' : 'Save Intel Settings'}
        </button>
      </div>

      {/* Optional Keys & Headers */}
      <div className="grid grid-cols-1 md:grid-cols-2 gap-4">
        <div className="rounded-md border border-slate-800 bg-[#0D1117] p-4 space-y-2.5">
          <div className="flex items-center justify-between gap-2">
            <label className="font-semibold text-slate-100">OpenFEC API Key (Optional)</label>
            <span className="font-mono-tabular text-[11px] text-amber-300">
              {config.openFec.usingDemoKey ? 'DEMO_KEY active' : config.openFec.maskedKey}
            </span>
          </div>
          <input
            type="password"
            autoComplete="off"
            value={openFecKeyInput}
            onChange={(e) => setOpenFecKeyInput(e.target.value)}
            placeholder="Paste free api.data.gov key (blank = keep current / DEMO_KEY)"
            className="w-full rounded border border-slate-700 bg-[#080A0D] px-3 py-2 font-mono-tabular text-slate-100 placeholder:text-slate-500 focus:outline-none focus:border-cyan-400"
          />
          <div className="flex items-center justify-between gap-2 text-[11px] text-slate-500">
            <span>Higher rate limits than DEMO_KEY for PAC &amp; donor lookups.</span>
            {config.openFec.hasCustomKey && !config.openFec.envConfigured && (
              <button
                type="button"
                onClick={() => void handleClearKey('openFecApiKey')}
                className="text-red-300 hover:text-red-200 inline-flex items-center gap-1 shrink-0"
              >
                <Trash2 className="w-3 h-3" />
                Reset
              </button>
            )}
          </div>
        </div>

        <div className="rounded-md border border-slate-800 bg-[#0D1117] p-4 space-y-2.5">
          <div className="flex items-center justify-between gap-2">
            <label className="font-semibold text-slate-100">LittleSis API Key (Optional)</label>
            <span className="font-mono-tabular text-[11px] text-slate-400">
              {config.littleSis.maskedKey}
            </span>
          </div>
          <input
            type="password"
            autoComplete="off"
            value={littleSisKeyInput}
            onChange={(e) => setLittleSisKeyInput(e.target.value)}
            placeholder="Optional token for littlesis.org/api"
            className="w-full rounded border border-slate-700 bg-[#080A0D] px-3 py-2 font-mono-tabular text-slate-100 placeholder:text-slate-500 focus:outline-none focus:border-cyan-400"
          />
          <div className="flex items-center justify-between gap-2 text-[11px] text-slate-500">
            <span>Falls back gracefully if LittleSis rate-limits public requests.</span>
            {config.littleSis.hasCustomKey && !config.littleSis.envConfigured && (
              <button
                type="button"
                onClick={() => void handleClearKey('littleSisApiKey')}
                className="text-red-300 hover:text-red-200 inline-flex items-center gap-1 shrink-0"
              >
                <Trash2 className="w-3 h-3" />
                Clear
              </button>
            )}
          </div>
        </div>
      </div>

      {/* SEC User-Agent & Local Cache TTL */}
      <div className="rounded-md border border-slate-800 bg-[#0D1117] p-4 space-y-4">
        <div className="space-y-1.5">
          <label className="block font-semibold text-slate-100">SEC EDGAR User-Agent Header (Required by data.sec.gov)</label>
          <input
            type="text"
            value={secUserAgent}
            onChange={(e) => setSecUserAgent(e.target.value)}
            className="w-full rounded border border-slate-700 bg-[#080A0D] px-3 py-2 font-mono-tabular text-slate-100 focus:outline-none focus:border-cyan-400"
          />
          <p className="text-[11px] text-slate-500">
            SEC requires a descriptive User-Agent with contact email (default: ResearchEngine/1.0 (contact@example.com)).
          </p>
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

      {/* Registry Directory */}
      <div className="rounded-md border border-slate-800 bg-[#0D1117] overflow-hidden">
        <div className="px-4 py-2.5 border-b border-slate-800/80 font-semibold text-slate-200">
          Connected Primary-Source Registries (7 Live Proxy Routes)
        </div>
        <div className="divide-y divide-slate-800/60">
          {FREE_SOURCES.map((s) => (
            <div key={s.name} className="px-4 py-2.5 flex flex-wrap items-center justify-between gap-2">
              <span className="font-medium text-slate-100">{s.name}</span>
              <span className="font-mono-tabular text-[11px] text-cyan-300">{s.url}</span>
              <span className="text-[11px] text-slate-400">{s.auth}</span>
            </div>
          ))}
        </div>
      </div>
    </div>
  );
}
