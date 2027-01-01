import { useEffect, useState } from 'react';
import {
  CheckCircle2,
  Eye,
  EyeOff,
  Globe,
  KeyRound,
  RefreshCw,
  Save,
  ShieldCheck,
  Trash2,
  XCircle,
  Zap,
} from 'lucide-react';
import type { GatewayConfigPublic } from '../types';

interface GatewaySettingsProps {
  onNotice: (msg: string) => void;
  onError: (msg: string) => void;
}

export function GatewaySettings({ onNotice, onError }: GatewaySettingsProps) {
  const [config, setConfig] = useState<GatewayConfigPublic | null>(null);
  const [loading, setLoading] = useState(true);
  const [saving, setSaving] = useState(false);
  const [testing, setTesting] = useState(false);
  const [routingAll, setRoutingAll] = useState(false);
  const [revealedKey, setRevealedKey] = useState<string | null>(null);

  const [enabled, setEnabled] = useState(false);
  const [baseUrl, setBaseUrl] = useState('http://62.171.135.244:7000');
  const [apiKeyInput, setApiKeyInput] = useState('');
  const [authHeader, setAuthHeader] = useState('Authorization');
  const [authPrefix, setAuthPrefix] = useState('Bearer ');
  const [queryParamKey, setQueryParamKey] = useState('');
  const [allowPrivateHost, setAllowPrivateHost] = useState(false);
  const [testPath, setTestPath] = useState('');

  const applyConfig = (data: GatewayConfigPublic) => {
    setConfig(data);
    setEnabled(data.enabled);
    setBaseUrl(data.baseUrl || 'http://62.171.135.244:7000');
    setAuthHeader(data.authHeader || 'Authorization');
    setAuthPrefix(data.authPrefix ?? 'Bearer ');
    setQueryParamKey(data.queryParamKey || '');
    setAllowPrivateHost(Boolean(data.allowPrivateHost));
  };

  const loadConfig = async () => {
    setLoading(true);
    try {
      const res = await fetch('/api/gateway/config');
      const data = await res.json();
      if (!res.ok) throw new Error(data.error || 'Could not load gateway settings.');
      applyConfig(data as GatewayConfigPublic);
    } catch (err) {
      onError(err instanceof Error ? err.message : 'Unable to load Keygate config.');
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
      const payload: Record<string, unknown> = {
        enabled,
        baseUrl: baseUrl.trim(),
        authHeader: authHeader.trim() || 'Authorization',
        authPrefix,
        queryParamKey: queryParamKey.trim(),
        allowPrivateHost,
      };
      if (apiKeyInput.trim()) payload.apiKey = apiKeyInput.trim();
      const res = await fetch('/api/gateway/config', {
        method: 'PATCH',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify(payload),
      });
      const data = await res.json();
      if (!res.ok) throw new Error(data.error || 'Save failed.');
      applyConfig(data as GatewayConfigPublic);
      setApiKeyInput('');
      setRevealedKey(null);
      onNotice('Keygate gateway settings saved locally.');
    } catch (err) {
      onError(err instanceof Error ? err.message : 'Failed to save gateway settings.');
    } finally {
      setSaving(false);
    }
  };

  const handleReveal = async () => {
    if (revealedKey !== null) {
      setRevealedKey(null);
      return;
    }
    try {
      const res = await fetch('/api/gateway/reveal', { method: 'POST' });
      const data = (await res.json()) as { apiKey?: string };
      setRevealedKey(data.apiKey || '(empty)');
    } catch {
      onError('Could not reveal gateway API key.');
    }
  };

  const handleClearKey = async () => {
    try {
      const res = await fetch('/api/gateway/config', {
        method: 'PATCH',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ apiKey: null }),
      });
      const data = await res.json();
      if (!res.ok) throw new Error(data.error || 'Failed to clear key.');
      applyConfig(data as GatewayConfigPublic);
      setRevealedKey(null);
      onNotice('Keygate master API key cleared.');
    } catch (err) {
      onError(err instanceof Error ? err.message : 'Could not clear key.');
    }
  };

  const handleTest = async () => {
    setTesting(true);
    try {
      // Save URL/headers first so test always checks latest input
      await fetch('/api/gateway/config', {
        method: 'PATCH',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          enabled,
          baseUrl: baseUrl.trim(),
          authHeader: authHeader.trim() || 'Authorization',
          authPrefix,
          queryParamKey: queryParamKey.trim(),
          allowPrivateHost,
          ...(apiKeyInput.trim() ? { apiKey: apiKeyInput.trim() } : {}),
        }),
      });
      setApiKeyInput('');
      const res = await fetch('/api/gateway/test', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ testPath }),
      });
      const data = (await res.json()) as {
        ok: boolean;
        status: number | null;
        latencyMs: number;
        url: string;
        error?: string;
        config: GatewayConfigPublic;
      };
      if (data.config) applyConfig(data.config);
      if (data.ok) {
        onNotice(`Gateway reachable: HTTP ${data.status} in ${data.latencyMs}ms`);
      } else {
        onError(`Gateway test failed: ${data.error || `HTTP ${data.status}`}`);
      }
    } catch (err) {
      onError(err instanceof Error ? err.message : 'Gateway connectivity test failed.');
    } finally {
      setTesting(false);
    }
  };

  const handleRouteAll = async (useKeygate: boolean, applyBaseUrl = false) => {
    setRoutingAll(true);
    try {
      const res = await fetch('/api/gateway/route-all', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ useKeygate, applyBaseUrl }),
      });
      const data = await res.json();
      if (!res.ok) throw new Error(data.error || 'Bulk routing update failed.');
      onNotice(
        useKeygate
          ? `Enabled "Use Keygate" on all LLM, Search, News & Intel APIs${applyBaseUrl ? ' (updated LLM Base URLs too)' : ''}. Adjust any individual endpoint path in its tab.`
          : 'Disabled "Use Keygate" flag across all APIs.'
      );
    } catch (err) {
      onError(err instanceof Error ? err.message : 'Could not update APIs.');
    } finally {
      setRoutingAll(false);
    }
  };

  if (loading || !config) {
    return (
      <div className="py-12 text-center text-xs font-mono-tabular text-slate-400">
        Loading Keygate gateway settings...
      </div>
    );
  }

  return (
    <div className="space-y-6 text-xs">
      <div className="flex flex-wrap items-center justify-between gap-3 pb-3 border-b border-slate-800/80">
        <div>
          <h2 className="font-display text-xl font-semibold text-slate-100 flex items-center gap-2">
            <KeyRound className="w-5 h-5 text-amber-400" />
            Keygate / Unified API Gateway
          </h2>
          <p className="text-slate-400 mt-0.5">
            One master API key and endpoint for your VPS aggregator. Every LLM, Search, News, and Intel API can also override its own custom URL and credentials.
          </p>
        </div>
        <button
          type="button"
          disabled={saving}
          onClick={() => void handleSave()}
          className="inline-flex items-center gap-1.5 min-h-[40px] px-4 py-2 rounded-md bg-amber-500 hover:bg-amber-400 disabled:opacity-50 text-xs font-semibold text-slate-950"
        >
          <Save className="w-3.5 h-3.5" />
          {saving ? 'Saving...' : 'Save Gateway'}
        </button>
      </div>

      {/* Master Config Card */}
      <div className="rounded-lg border border-slate-800 bg-[#0D1117] p-4 sm:p-5 space-y-4">
        <div className="flex flex-wrap items-center justify-between gap-3 pb-3 border-b border-slate-800/80">
          <label className="flex items-center gap-3 cursor-pointer">
            <input
              type="checkbox"
              checked={enabled}
              onChange={(e) => setEnabled(e.target.checked)}
              className="w-4 h-4 accent-amber-400"
            />
            <div>
              <div className="font-semibold text-slate-100 text-sm">Enable Keygate Master Routing</div>
              <div className="text-[11px] text-slate-400">
                When on, any API with blank credentials or &ldquo;Use Keygate&rdquo; checked inherits this key and auth header.
              </div>
            </div>
          </label>
          <span
            className={`font-mono-tabular text-[11px] px-2.5 py-1 rounded border ${
              enabled
                ? 'border-emerald-500/40 bg-emerald-500/10 text-emerald-300'
                : 'border-slate-700 bg-slate-800/40 text-slate-400'
            }`}
          >
            {enabled ? 'ACTIVE' : 'STANDBY'}
          </span>
        </div>

        <div className="grid grid-cols-1 md:grid-cols-2 gap-4">
          <label className="block space-y-1.5">
            <span className="font-semibold text-slate-200 flex items-center gap-1.5">
              <Globe className="w-3.5 h-3.5 text-cyan-400" />
              Gateway Base URL
            </span>
            <input
              type="url"
              value={baseUrl}
              onChange={(e) => setBaseUrl(e.target.value)}
              placeholder="http://62.171.135.244:7000"
              className="w-full min-h-[40px] rounded border border-slate-700 bg-[#080A0D] px-3 py-2 font-mono-tabular text-slate-100 placeholder:text-slate-500 focus:outline-none focus:border-cyan-400"
            />
            <span className="block text-[11px] text-slate-500">
              Any http:// or https:// gateway address with custom port.
            </span>
          </label>

          <div className="space-y-1.5">
            <div className="flex items-center justify-between gap-2">
              <label className="font-semibold text-slate-200">Master API Key</label>
              <span className="font-mono-tabular text-[11px] text-amber-300">
                {revealedKey !== null ? revealedKey : config.maskedKey}
              </span>
            </div>
            <input
              type="password"
              autoComplete="off"
              value={apiKeyInput}
              onChange={(e) => setApiKeyInput(e.target.value)}
              placeholder="Paste single Keygate API key (blank = keep current)"
              className="w-full min-h-[40px] rounded border border-slate-700 bg-[#080A0D] px-3 py-2 font-mono-tabular text-slate-100 placeholder:text-slate-500 focus:outline-none focus:border-cyan-400"
            />
            <div className="flex items-center gap-3 text-[11px]">
              {config.hasApiKey && (
                <>
                  <button
                    type="button"
                    onClick={() => void handleReveal()}
                    className="inline-flex items-center gap-1 text-slate-400 hover:text-cyan-300"
                  >
                    {revealedKey !== null ? <EyeOff className="w-3 h-3" /> : <Eye className="w-3 h-3" />}
                    {revealedKey !== null ? 'Hide' : 'Reveal'}
                  </button>
                  {!config.envConfigured && (
                    <button
                      type="button"
                      onClick={() => void handleClearKey()}
                      className="inline-flex items-center gap-1 text-red-300 hover:text-red-200"
                    >
                      <Trash2 className="w-3 h-3" />
                      Clear
                    </button>
                  )}
                </>
              )}
              <span className="text-slate-500 ml-auto font-mono-tabular truncate">
                {config.configPath}
              </span>
            </div>
          </div>
        </div>

        {/* Auth Header Customization */}
        <div className="grid grid-cols-1 sm:grid-cols-3 gap-3 pt-3 border-t border-slate-800/80">
          <label className="block space-y-1">
            <span className="font-medium text-slate-300">Auth Header Name</span>
            <input
              type="text"
              value={authHeader}
              onChange={(e) => setAuthHeader(e.target.value)}
              placeholder="Authorization or x-api-key"
              className="w-full min-h-[38px] rounded border border-slate-700 bg-[#080A0D] px-3 py-1.5 font-mono-tabular text-slate-100 focus:outline-none focus:border-cyan-400"
            />
          </label>
          <label className="block space-y-1">
            <span className="font-medium text-slate-300">Header Prefix (optional)</span>
            <input
              type="text"
              value={authPrefix}
              onChange={(e) => setAuthPrefix(e.target.value)}
              placeholder="Bearer  (leave blank for raw key)"
              className="w-full min-h-[38px] rounded border border-slate-700 bg-[#080A0D] px-3 py-1.5 font-mono-tabular text-slate-100 focus:outline-none focus:border-cyan-400"
            />
          </label>
          <label className="block space-y-1">
            <span className="font-medium text-slate-300">Query Param Key (optional)</span>
            <input
              type="text"
              value={queryParamKey}
              onChange={(e) => setQueryParamKey(e.target.value)}
              placeholder="e.g. api_key (blank = header only)"
              className="w-full min-h-[38px] rounded border border-slate-700 bg-[#080A0D] px-3 py-1.5 font-mono-tabular text-slate-100 focus:outline-none focus:border-cyan-400"
            />
          </label>
        </div>

        <label className="flex items-center gap-2.5 pt-2 cursor-pointer text-slate-300">
          <input
            type="checkbox"
            checked={allowPrivateHost}
            onChange={(e) => setAllowPrivateHost(e.target.checked)}
            className="accent-cyan-400"
          />
          <ShieldCheck className="w-4 h-4 text-cyan-400 shrink-0" />
          <span>
            Allow private/LAN/Tailscale gateway hosts (public VPS IPs like <span className="font-mono-tabular">62.171.135.244</span> already work; cloud metadata is always blocked)
          </span>
        </label>
      </div>

      {/* Connectivity Test */}
      <div className="rounded-lg border border-slate-800 bg-[#0D1117] p-4 space-y-3">
        <div className="flex flex-wrap items-center justify-between gap-2">
          <span className="font-semibold text-slate-100">Test Gateway Reachability</span>
          {config.lastTestedAt && (
            <span className="inline-flex items-center gap-1.5 font-mono-tabular text-[11px]">
              {config.lastTestOk ? (
                <CheckCircle2 className="w-3.5 h-3.5 text-emerald-400" />
              ) : (
                <XCircle className="w-3.5 h-3.5 text-red-400" />
              )}
              <span className={config.lastTestOk ? 'text-emerald-300' : 'text-red-300'}>
                {config.lastTestStatus ? `HTTP ${config.lastTestStatus}` : config.lastTestError || 'Failed'}
                {config.lastLatencyMs !== null ? ` · ${config.lastLatencyMs}ms` : ''}
              </span>
            </span>
          )}
        </div>
        <div className="flex flex-col sm:flex-row gap-2">
          <input
            type="text"
            value={testPath}
            onChange={(e) => setTestPath(e.target.value)}
            placeholder="Optional test path (e.g. /health or /v1/models)"
            className="flex-1 min-h-[38px] rounded border border-slate-700 bg-[#080A0D] px-3 py-1.5 font-mono-tabular text-slate-100 placeholder:text-slate-500 focus:outline-none focus:border-cyan-400"
          />
          <button
            type="button"
            disabled={testing}
            onClick={() => void handleTest()}
            className="min-h-[38px] px-4 rounded border border-cyan-500/40 bg-cyan-500/10 hover:bg-cyan-500/20 text-cyan-200 font-semibold inline-flex items-center justify-center gap-1.5 disabled:opacity-50"
          >
            <RefreshCw className={`w-3.5 h-3.5 ${testing ? 'animate-spin' : ''}`} />
            {testing ? 'Testing...' : 'Ping Keygate'}
          </button>
        </div>
      </div>

      {/* One-Click Bulk Switch */}
      <div className="rounded-lg border border-amber-500/30 bg-amber-950/15 p-4 space-y-3">
        <div className="flex items-start gap-2.5">
          <Zap className="w-4 h-4 text-amber-400 shrink-0 mt-0.5" />
          <div className="space-y-1">
            <div className="font-semibold text-amber-200">Quick Bulk Toggle Across All API Sections</div>
            <p className="text-[11px] text-slate-300 leading-relaxed">
              Turn on <span className="font-mono-tabular">Use Keygate</span> across every LLM key, Search provider, News API feed, and Intel connector in one click. You can still customize every individual endpoint URL, header, or API key inside each tab.
            </p>
          </div>
        </div>
        <div className="flex flex-wrap gap-2">
          <button
            type="button"
            disabled={routingAll}
            onClick={() => void handleRouteAll(true, false)}
            className="min-h-[38px] px-3.5 rounded bg-amber-500/20 hover:bg-amber-500/30 border border-amber-500/50 text-amber-100 font-semibold disabled:opacity-50"
          >
            Enable Keygate Key on All APIs
          </button>
          <button
            type="button"
            disabled={routingAll}
            onClick={() => void handleRouteAll(true, true)}
            className="min-h-[38px] px-3.5 rounded bg-cyan-500/15 hover:bg-cyan-500/25 border border-cyan-500/40 text-cyan-100 font-semibold disabled:opacity-50"
          >
            Enable Keygate + Point LLM URLs
          </button>
          <button
            type="button"
            disabled={routingAll}
            onClick={() => void handleRouteAll(false, false)}
            className="min-h-[38px] px-3.5 rounded border border-slate-700 hover:border-slate-500 text-slate-300 disabled:opacity-50"
          >
            Clear Keygate Flags
          </button>
        </div>
      </div>
    </div>
  );
}
