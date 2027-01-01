import { useEffect, useState } from 'react';
import {
  CheckCircle2,
  Plane,
  RefreshCw,
  Save,
  XCircle,
} from 'lucide-react';
import type { OpenSkyAuthMode, OpenSkyConfigPublic } from '../types';

interface AviationApiSettingsProps {
  onNotice: (msg: string) => void;
  onError: (msg: string) => void;
}

export function AviationApiSettings({ onNotice, onError }: AviationApiSettingsProps) {
  const [config, setConfig] = useState<OpenSkyConfigPublic | null>(null);
  const [loading, setLoading] = useState(true);
  const [saving, setSaving] = useState(false);
  const [testing, setTesting] = useState(false);

  const [enabled, setEnabled] = useState(true);
  const [baseUrl, setBaseUrl] = useState('https://opensky-network.org/api');
  const [tokenUrl, setTokenUrl] = useState(
    'https://auth.opensky-network.org/auth/realms/opensky-network/protocol/openid-connect/token'
  );
  const [fallbackBaseUrl, setFallbackBaseUrl] = useState('https://api.adsb.lol/v2');
  const [useFallback, setUseFallback] = useState(true);
  const [authMode, setAuthMode] = useState<OpenSkyAuthMode>('anonymous');
  const [username, setUsername] = useState('');
  const [passwordInput, setPasswordInput] = useState('');
  const [clearPassword, setClearPassword] = useState(false);
  const [clientId, setClientId] = useState('');
  const [clientSecretInput, setClientSecretInput] = useState('');
  const [clearClientSecret, setClearClientSecret] = useState(false);
  const [useKeygate, setUseKeygate] = useState(false);
  const [authHeader, setAuthHeader] = useState('');
  const [pollIntervalSec, setPollIntervalSec] = useState(15);
  const [maxAircraft, setMaxAircraft] = useState(350);

  const [testResult, setTestResult] = useState<{
    openSky: { ok: boolean; status: number | null; count?: number; latencyMs: number; error?: string };
    fallback: { ok: boolean; status: number | null; count?: number; latencyMs: number; error?: string };
  } | null>(null);

  const applyConfig = (d: OpenSkyConfigPublic) => {
    setConfig(d);
    setEnabled(d.enabled);
    setBaseUrl(d.baseUrl);
    setTokenUrl(d.tokenUrl);
    setFallbackBaseUrl(d.fallbackBaseUrl);
    setUseFallback(d.useFallback);
    setAuthMode(d.authMode);
    setUsername(d.username);
    setClientId(d.clientId);
    setUseKeygate(d.useKeygate);
    setAuthHeader(d.authHeader);
    setPollIntervalSec(d.pollIntervalSec);
    setMaxAircraft(d.maxAircraft);
  };

  const loadConfig = async () => {
    setLoading(true);
    try {
      const res = await fetch('/api/flights/opensky/config');
      const data = await res.json();
      if (!res.ok) throw new Error(data.error || 'Could not load aviation API config.');
      applyConfig(data as OpenSkyConfigPublic);
    } catch (err) {
      onError(err instanceof Error ? err.message : 'Failed to load OpenSky config.');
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
        tokenUrl: tokenUrl.trim(),
        fallbackBaseUrl: fallbackBaseUrl.trim(),
        useFallback,
        authMode,
        username: username.trim(),
        clientId: clientId.trim(),
        useKeygate,
        authHeader: authHeader.trim(),
        pollIntervalSec,
        maxAircraft,
      };
      if (clearPassword) payload.password = null;
      else if (passwordInput.trim()) payload.password = passwordInput.trim();
      if (clearClientSecret) payload.clientSecret = null;
      else if (clientSecretInput.trim()) payload.clientSecret = clientSecretInput.trim();

      const res = await fetch('/api/flights/opensky/config', {
        method: 'PATCH',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify(payload),
      });
      const data = await res.json();
      if (!res.ok) throw new Error(data.error || 'Failed to save OpenSky settings.');
      applyConfig(data as OpenSkyConfigPublic);
      setPasswordInput('');
      setClearPassword(false);
      setClientSecretInput('');
      setClearClientSecret(false);
      onNotice('Saved OpenSky Network & ADS-B radar settings.');
    } catch (err) {
      onError(err instanceof Error ? err.message : 'Could not save settings.');
    } finally {
      setSaving(false);
    }
  };

  const handleTest = async () => {
    setTesting(true);
    try {
      const res = await fetch('/api/flights/opensky/test', { method: 'POST' });
      const data = await res.json();
      if (!res.ok) throw new Error(data.error || 'Test failed.');
      setTestResult({ openSky: data.openSky, fallback: data.fallback });
      if (data.config) applyConfig(data.config as OpenSkyConfigPublic);
      if (data.openSky?.ok) {
        onNotice(`OpenSky online (${data.openSky.count ?? 0} states in ${data.openSky.latencyMs}ms).`);
      } else if (data.fallback?.ok) {
        onNotice(`OpenSky unreachable; adsb.lol fallback ready (${data.fallback.count ?? 0} aircraft).`);
      } else {
        onError('Both OpenSky and adsb.lol fallback failed to respond.');
      }
    } catch (err) {
      onError(err instanceof Error ? err.message : 'Test request failed.');
    } finally {
      setTesting(false);
    }
  };

  if (loading || !config) {
    return (
      <div className="rounded-md border border-slate-800 bg-[#0D1117] p-4 text-xs font-mono-tabular text-slate-400">
        Loading OpenSky &amp; ADS-B radar configuration...
      </div>
    );
  }

  return (
    <section className="space-y-5">
      <div className="flex flex-wrap items-center justify-between gap-3 border-b border-slate-800 pb-3">
        <div>
          <div className="flex items-center gap-2">
            <Plane className="w-4 h-4 text-cyan-400" />
            <h2 className="font-display text-xl font-semibold text-slate-100">
              OpenSky Network &amp; Live ADS-B Radar
            </h2>
          </div>
          <p className="text-[11px] font-mono-tabular text-slate-500 mt-0.5">
            Stored server-side ({config.configPath}) · automatic failover to adsb.lol if VPS IP is blocked
          </p>
        </div>

        <div className="flex items-center gap-2">
          <button
            type="button"
            disabled={testing}
            onClick={() => void handleTest()}
            className="inline-flex items-center gap-1.5 px-3 py-1.5 rounded border border-slate-700 hover:border-cyan-400 text-xs text-cyan-200 disabled:opacity-50"
          >
            <RefreshCw className={`w-3.5 h-3.5 ${testing ? 'animate-spin' : ''}`} />
            {testing ? 'Testing...' : 'Test Feeds'}
          </button>
          <button
            type="button"
            disabled={saving}
            onClick={() => void handleSave()}
            className="inline-flex items-center gap-1.5 px-3.5 py-1.5 rounded bg-amber-500 hover:bg-amber-400 text-xs font-semibold text-slate-950 disabled:opacity-50"
          >
            <Save className="w-3.5 h-3.5" />
            {saving ? 'Saving...' : 'Save Settings'}
          </button>
        </div>
      </div>

      {testResult && (
        <div className="grid grid-cols-1 md:grid-cols-2 gap-3 text-xs font-mono-tabular">
          <div className="rounded-md border border-slate-800 bg-[#0D1117] px-3.5 py-2.5 flex items-start justify-between gap-2">
            <div className="flex items-start gap-2">
              {testResult.openSky.ok ? (
                <CheckCircle2 className="w-4 h-4 text-emerald-400 shrink-0 mt-0.5" />
              ) : (
                <XCircle className="w-4 h-4 text-amber-400 shrink-0 mt-0.5" />
              )}
              <div>
                <div className="text-slate-100 font-semibold">OpenSky Network</div>
                <div className={testResult.openSky.ok ? 'text-emerald-300' : 'text-amber-300'}>
                  {testResult.openSky.ok
                    ? `Online · ${testResult.openSky.count ?? 0} states · ${testResult.openSky.latencyMs}ms`
                    : `${testResult.openSky.error || 'Unreachable'} (${testResult.openSky.latencyMs}ms)`}
                </div>
              </div>
            </div>
          </div>

          <div className="rounded-md border border-slate-800 bg-[#0D1117] px-3.5 py-2.5 flex items-start justify-between gap-2">
            <div className="flex items-start gap-2">
              {testResult.fallback.ok ? (
                <CheckCircle2 className="w-4 h-4 text-emerald-400 shrink-0 mt-0.5" />
              ) : (
                <XCircle className="w-4 h-4 text-red-400 shrink-0 mt-0.5" />
              )}
              <div>
                <div className="text-slate-100 font-semibold">adsb.lol Fallback</div>
                <div className={testResult.fallback.ok ? 'text-emerald-300' : 'text-red-300'}>
                  {testResult.fallback.ok
                    ? `Online · ${testResult.fallback.count ?? 0} aircraft · ${testResult.fallback.latencyMs}ms`
                    : `${testResult.fallback.error || 'Unreachable'} (${testResult.fallback.latencyMs}ms)`}
                </div>
              </div>
            </div>
          </div>
        </div>
      )}

      <div className="rounded-md border border-slate-800 bg-[#0D1117] p-4 space-y-4 text-xs">
        <div className="flex flex-wrap items-center gap-6">
          <label className="inline-flex items-center gap-2 text-slate-200 cursor-pointer">
            <input
              type="checkbox"
              checked={enabled}
              onChange={(e) => setEnabled(e.target.checked)}
              className="accent-cyan-400"
            />
            Enable OpenSky primary feed
          </label>
          <label className="inline-flex items-center gap-2 text-slate-200 cursor-pointer">
            <input
              type="checkbox"
              checked={useFallback}
              onChange={(e) => setUseFallback(e.target.checked)}
              className="accent-emerald-400"
            />
            Auto-failover to adsb.lol if OpenSky times out or blocks VPS IP
          </label>
          <label className="inline-flex items-center gap-2 text-amber-200 cursor-pointer">
            <input
              type="checkbox"
              checked={useKeygate}
              onChange={(e) => setUseKeygate(e.target.checked)}
              className="accent-amber-400"
            />
            Use Keygate master key
          </label>
        </div>

        <div className="grid grid-cols-1 md:grid-cols-12 gap-3 pt-2 border-t border-slate-800/80">
          <div className="md:col-span-6">
            <div className="flex items-center justify-between mb-1">
              <label className="text-[11px] text-slate-400">OpenSky API Base URL</label>
              <button
                type="button"
                onClick={() => setBaseUrl(config.defaultBaseUrl)}
                className="text-[10px] text-cyan-400/80 hover:text-cyan-300"
              >
                Default URL
              </button>
            </div>
            <input
              type="url"
              value={baseUrl}
              onChange={(e) => setBaseUrl(e.target.value)}
              placeholder={config.defaultBaseUrl}
              className="w-full rounded border border-slate-700 bg-[#080A0D] px-2.5 py-1.5 font-mono-tabular text-slate-100"
            />
          </div>

          <div className="md:col-span-6">
            <div className="flex items-center justify-between mb-1">
              <label className="text-[11px] text-slate-400">Fallback ADS-B URL (adsb.lol v2)</label>
              <button
                type="button"
                onClick={() => setFallbackBaseUrl(config.defaultFallbackBaseUrl)}
                className="text-[10px] text-cyan-400/80 hover:text-cyan-300"
              >
                Default URL
              </button>
            </div>
            <input
              type="url"
              value={fallbackBaseUrl}
              onChange={(e) => setFallbackBaseUrl(e.target.value)}
              placeholder={config.defaultFallbackBaseUrl}
              className="w-full rounded border border-slate-700 bg-[#080A0D] px-2.5 py-1.5 font-mono-tabular text-slate-100"
            />
          </div>

          <div className="md:col-span-4">
            <label className="block text-[11px] text-slate-400 mb-1">OpenSky Auth Mode</label>
            <select
              value={authMode}
              onChange={(e) => setAuthMode(e.target.value as OpenSkyAuthMode)}
              className="w-full rounded border border-slate-700 bg-[#080A0D] px-2.5 py-1.5 text-slate-100"
            >
              <option value="anonymous">Anonymous (live only, lower quota)</option>
              <option value="oauth2">OAuth2 Client Credentials (recommended)</option>
              <option value="basic">Legacy Basic Auth (user / pass)</option>
            </select>
          </div>

          <div className="md:col-span-4">
            <label className="block text-[11px] text-slate-400 mb-1">Auth Header Override (optional)</label>
            <input
              value={authHeader}
              onChange={(e) => setAuthHeader(e.target.value)}
              placeholder="Authorization / x-api-key"
              className="w-full rounded border border-slate-700 bg-[#080A0D] px-2.5 py-1.5 font-mono-tabular text-slate-100"
            />
          </div>

          <div className="md:col-span-4 flex flex-col justify-end text-[11px] font-mono-tabular text-slate-500 pb-1">
            <span>Effective auth: {config.effectiveAuthMode}</span>
            <span>Env vars detected: {config.envConfigured ? 'yes' : 'no'}</span>
          </div>
        </div>

        {authMode === 'basic' && (
          <div className="grid grid-cols-1 md:grid-cols-2 gap-3 pt-2 border-t border-slate-800/80">
            <div>
              <label className="block text-[11px] text-slate-400 mb-1">OpenSky Username</label>
              <input
                value={username}
                onChange={(e) => setUsername(e.target.value)}
                placeholder="your-opensky-username"
                className="w-full rounded border border-slate-700 bg-[#080A0D] px-2.5 py-1.5 font-mono-tabular text-slate-100"
              />
            </div>
            <div>
              <div className="flex items-center justify-between mb-1">
                <label className="text-[11px] text-slate-400">
                  Password ({config.maskedPassword})
                </label>
                {config.hasPassword && (
                  <label className="inline-flex items-center gap-1 text-[10px] text-red-300 cursor-pointer">
                    <input
                      type="checkbox"
                      checked={clearPassword}
                      onChange={(e) => setClearPassword(e.target.checked)}
                      className="accent-red-400"
                    />
                    Clear
                  </label>
                )}
              </div>
              <input
                type="password"
                autoComplete="off"
                value={passwordInput}
                onChange={(e) => {
                  setPasswordInput(e.target.value);
                  setClearPassword(false);
                }}
                placeholder="Leave blank to keep stored password"
                className="w-full rounded border border-slate-700 bg-[#080A0D] px-2.5 py-1.5 font-mono-tabular text-slate-100"
              />
            </div>
          </div>
        )}

        {authMode === 'oauth2' && (
          <div className="space-y-3 pt-2 border-t border-slate-800/80">
            <div className="grid grid-cols-1 md:grid-cols-2 gap-3">
              <div>
                <label className="block text-[11px] text-slate-400 mb-1">OAuth2 Client ID</label>
                <input
                  value={clientId}
                  onChange={(e) => setClientId(e.target.value)}
                  placeholder="your-client-id"
                  className="w-full rounded border border-slate-700 bg-[#080A0D] px-2.5 py-1.5 font-mono-tabular text-slate-100"
                />
              </div>
              <div>
                <div className="flex items-center justify-between mb-1">
                  <label className="text-[11px] text-slate-400">
                    Client Secret ({config.maskedClientSecret})
                  </label>
                  {config.hasClientSecret && (
                    <label className="inline-flex items-center gap-1 text-[10px] text-red-300 cursor-pointer">
                      <input
                        type="checkbox"
                        checked={clearClientSecret}
                        onChange={(e) => setClearClientSecret(e.target.checked)}
                        className="accent-red-400"
                      />
                      Clear
                    </label>
                  )}
                </div>
                <input
                  type="password"
                  autoComplete="off"
                  value={clientSecretInput}
                  onChange={(e) => {
                    setClientSecretInput(e.target.value);
                    setClearClientSecret(false);
                  }}
                  placeholder="Leave blank to keep stored secret"
                  className="w-full rounded border border-slate-700 bg-[#080A0D] px-2.5 py-1.5 font-mono-tabular text-slate-100"
                />
              </div>
            </div>
            <div>
              <div className="flex items-center justify-between mb-1">
                <label className="text-[11px] text-slate-400">OAuth2 Token URL</label>
                <button
                  type="button"
                  onClick={() => setTokenUrl(config.defaultTokenUrl)}
                  className="text-[10px] text-cyan-400/80 hover:text-cyan-300"
                >
                  Default Token URL
                </button>
              </div>
              <input
                type="url"
                value={tokenUrl}
                onChange={(e) => setTokenUrl(e.target.value)}
                className="w-full rounded border border-slate-700 bg-[#080A0D] px-2.5 py-1.5 font-mono-tabular text-slate-100"
              />
            </div>
          </div>
        )}

        <div className="grid grid-cols-1 md:grid-cols-2 gap-5 pt-2 border-t border-slate-800/80">
          <div className="space-y-1.5">
            <div className="flex justify-between text-[11px]">
              <span className="text-slate-300">Live Radar Poll Interval</span>
              <span className="font-mono-tabular text-cyan-300">{pollIntervalSec}s</span>
            </div>
            <input
              type="range"
              min={10}
              max={60}
              step={5}
              value={pollIntervalSec}
              onChange={(e) => setPollIntervalSec(Number(e.target.value))}
              className="w-full accent-cyan-400"
            />
            <p className="text-[10px] text-slate-500">
              OpenSky refreshes state vectors every 10–15s; slower intervals preserve daily credits.
            </p>
          </div>
          <div className="space-y-1.5">
            <div className="flex justify-between text-[11px]">
              <span className="text-slate-300">Max Aircraft Rendered on Globe</span>
              <span className="font-mono-tabular text-amber-300">{maxAircraft}</span>
            </div>
            <input
              type="range"
              min={50}
              max={600}
              step={25}
              value={maxAircraft}
              onChange={(e) => setMaxAircraft(Number(e.target.value))}
              className="w-full accent-amber-400"
            />
            <p className="text-[10px] text-slate-500">
              Prioritizes airborne, higher-altitude traffic so both Globe and Gleason stay crisp.
            </p>
          </div>
        </div>
      </div>

      <div className="rounded-md border border-slate-800 bg-[#080A0D] p-3.5 text-[11px] text-slate-400 space-y-1">
        <div className="text-slate-200 font-semibold">OpenSky Tips</div>
        <p>
          Keep a single free OpenSky account to unlock historical flights by aircraft (<span className="font-mono-tabular text-slate-300">/flights/aircraft</span>) and waypoint tracks (<span className="font-mono-tabular text-slate-300">/tracks/all</span>). OpenSky permanently bans duplicate accounts and occasionally blocks cloud VPS IPs — when that happens, Walla Walla automatically switches live radar polling to <span className="font-mono-tabular text-emerald-300">api.adsb.lol</span>.
        </p>
      </div>
    </section>
  );
}
