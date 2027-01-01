import { useEffect, useState } from 'react';
import {
  Check,
  Copy,
  HardDrive,
  MessageSquare,
  Plus,
  RefreshCw,
  Save,
  Trash2,
  Zap,
} from 'lucide-react';
import type {
  AiProviderId,
  AppSettings,
  LlmConfigPublic,
  ProviderStatus,
  StorageMode,
  StorageStatus,
} from '../types';
import { AviationApiSettings } from './AviationApiSettings';
import { GatewaySettings } from './GatewaySettings';
import { IntelApiSettings } from './IntelApiSettings';
import { LlmFailoverSettings } from './LlmFailoverSettings';
import { LlmStatusPill } from './LlmStatusPill';
import { NewsFeedsSettings } from './NewsFeedsSettings';
import { SearchApiSettings } from './SearchApiSettings';

interface SettingsViewProps {
  initialTab?: SettingsTab;
  onSettingsSaved: (msg: string) => void;
  onError: (msg: string) => void;
  onLlmConfigChanged?: (cfg: LlmConfigPublic) => void;
}

type SettingsTab = 'gateway' | 'aviation' | 'news' | 'intel' | 'providers' | 'tuning' | 'search' | 'browser' | 'agents' | 'storage';

const ENV_TEMPLATE = `# AI Providers (set in .env or Secrets — or use the multi-key JSON manager)
GEMINI_API_KEY=""
GROQ_API_KEY=""
GROQ_BASE_URL="https://api.groq.com/openai/v1"
OPENROUTER_API_KEY=""
OPENROUTER_BASE_URL="https://openrouter.ai/api/v1"
DEEPSEEK_API_KEY=""
DEEPSEEK_BASE_URL="https://api.deepseek.com"
NANOGPT_API_KEY=""
NANOGPT_BASE_URL="https://nano-gpt.com/api/v1"
CUSTOM_AI_API_KEY=""
CUSTOM_AI_BASE_URL=""
LLM_CONFIG_PATH="./data/llm_failover.json"

# Storage (local folder, mounted Hetzner Storage Box, WebDAV, or S3)
VAULT_MODE="hetzner_mount"
VAULT_DIR="/mnt/hetzner-storage/the_vault"
WEBDAV_URL="https://uXXXXXX.your-storagebox.de/the_vault"
WEBDAV_USER=""
WEBDAV_PASS=""
S3_ENDPOINT=""
S3_BUCKET=""
S3_REGION="auto"
S3_ACCESS_KEY=""
S3_SECRET_KEY=""

# Optional Search API fallbacks (multi-key JSON stored at data/search_keys.json)
TAVILY_API_KEY=""
BRAVE_API_KEY=""
SERPER_API_KEY=""
EXA_API_KEY=""
PERPLEXITY_API_KEY=""
SEARXNG_BASE_URL=""
SEARXNG_API_KEY=""`;

const FALLBACK_MODELS: Record<AiProviderId, string> = {
  gemini: 'gemini-helium',
  groq: 'llama-3.3-70b-versatile',
  openrouter: 'anthropic/claude-3.5-sonnet',
  deepseek: 'deepseek-chat',
  nanogpt: 'deepseek-chat',
  custom: '',
};

const TABS: Array<{ id: SettingsTab; label: string }> = [
  { id: 'gateway', label: 'Keygate / Gateway' },
  { id: 'aviation', label: 'Aviation / OpenSky' },
  { id: 'news', label: 'News Feeds' },
  { id: 'intel', label: 'Intel / Money APIs' },
  { id: 'providers', label: 'LLM Providers' },
  { id: 'tuning', label: 'Model Tuning' },
  { id: 'search', label: 'Search APIs' },
  { id: 'browser', label: 'Browser & Proxy' },
  { id: 'agents', label: 'Agents & Roundtable' },
  { id: 'storage', label: 'Vault Storage' },
];

export function SettingsView({
  initialTab,
  onSettingsSaved,
  onError,
  onLlmConfigChanged,
}: SettingsViewProps) {
  const [subTab, setSubTab] = useState<SettingsTab>(initialTab || 'providers');

  useEffect(() => {
    if (initialTab) setSubTab(initialTab);
  }, [initialTab]);
  const [settings, setSettings] = useState<AppSettings | null>(null);
  const [providers, setProviders] = useState<ProviderStatus[]>([]);
  const [storageStatus, setStorageStatus] = useState<StorageStatus | null>(null);
  const [loading, setLoading] = useState(true);
  const [saving, setSaving] = useState(false);
  const [testingStorage, setTestingStorage] = useState(false);
  const [testingProvider, setTestingProvider] = useState<string | null>(null);
  const [testResults, setTestResults] = useState<
    Record<string, { ok: boolean; latencyMs: number; text: string }>
  >({});
  const [copiedEnv, setCopiedEnv] = useState(false);
  const [pillTick, setPillTick] = useState(0);

  const loadSettings = async () => {
    setLoading(true);
    try {
      const res = await fetch('/api/settings');
      const data = await res.json();
      if (!res.ok) throw new Error(data.error || 'Could not load settings.');
      setSettings(data.settings);
      setProviders(data.providers || []);
      setStorageStatus(data.storageStatus || null);
    } catch (err) {
      onError(err instanceof Error ? err.message : 'Failed to load settings.');
    } finally {
      setLoading(false);
    }
  };

  useEffect(() => {
    void loadSettings();
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);

  if (loading || !settings) {
    return (
      <div className="h-full w-full flex items-center justify-center text-sm font-mono-tabular text-slate-400">
        Loading provider &amp; storage settings...
      </div>
    );
  }

  const getDefaultModel = (prov: AiProviderId) => {
    const entry = settings.providers[prov];
    return entry?.defaultModel || FALLBACK_MODELS[prov] || '';
  };

  const handleSave = async () => {
    setSaving(true);
    try {
      const res = await fetch('/api/settings', {
        method: 'PATCH',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify(settings),
      });
      const data = await res.json();
      if (!res.ok) throw new Error(data.error || 'Failed to save settings.');
      setSettings(data.settings);
      setProviders(data.providers || []);
      setStorageStatus(data.storageStatus || null);
      setPillTick((t) => t + 1);
      onSettingsSaved('Settings saved to SQLite.');
    } catch (err) {
      onError(err instanceof Error ? err.message : 'Failed to save settings.');
    } finally {
      setSaving(false);
    }
  };

  const handleTestProvider = async (id: AiProviderId, model: string) => {
    setTestingProvider(id);
    try {
      const res = await fetch('/api/settings/test-provider', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ provider: id, model }),
      });
      const data = await res.json();
      setTestResults((prev) => ({
        ...prev,
        [id]: {
          ok: Boolean(data.ok),
          latencyMs: Number(data.latencyMs ?? 0),
          text: data.ok ? `OK (${data.preview || 'reply received'})` : data.error || 'Failed',
        },
      }));
    } catch (err) {
      setTestResults((prev) => ({
        ...prev,
        [id]: {
          ok: false,
          latencyMs: 0,
          text: err instanceof Error ? err.message : 'Network error',
        },
      }));
    } finally {
      setTestingProvider(null);
    }
  };

  const handleTestStorage = async () => {
    setTestingStorage(true);
    try {
      await fetch('/api/settings', {
        method: 'PATCH',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          storageMode: settings.storageMode,
          vaultMountPath: settings.vaultMountPath,
        }),
      });
      const res = await fetch('/api/settings/test-storage', { method: 'POST' });
      const data = await res.json();
      setStorageStatus(data.storageStatus || null);
    } catch (err) {
      onError(err instanceof Error ? err.message : 'Storage test failed.');
    } finally {
      setTestingStorage(false);
    }
  };

  const formatBytes = (bytes: number | null) => {
    if (bytes === null || !Number.isFinite(bytes)) return '—';
    const gb = bytes / (1024 * 1024 * 1024);
    if (gb >= 1) return `${gb.toFixed(1)} GB`;
    return `${(bytes / (1024 * 1024)).toFixed(0)} MB`;
  };

  const updateParticipant = (
    idx: number,
    patch: Partial<AppSettings['roundtable']['participants'][number]>
  ) => {
    setSettings((prev) => {
      if (!prev) return prev;
      const next = [...prev.roundtable.participants];
      next[idx] = { ...next[idx], ...patch };
      return { ...prev, roundtable: { ...prev.roundtable, participants: next } };
    });
  };

  const addParticipant = () => {
    setSettings((prev) => {
      if (!prev || prev.roundtable.participants.length >= 5) return prev;
      return {
        ...prev,
        roundtable: {
          ...prev.roundtable,
          participants: [
            ...prev.roundtable.participants,
            {
              id: `p-${Date.now().toString(36)}`,
              name: 'Chronologist',
              role: 'Track exact timestamps, flight overlaps, and 72-hour sequencing.',
              provider: 'gemini',
              model: prev.providers.gemini.defaultModel || 'gemini-helium',
            },
          ],
        },
      };
    });
  };

  const removeParticipant = (idx: number) => {
    setSettings((prev) => {
      if (!prev || prev.roundtable.participants.length <= 2) return prev;
      return {
        ...prev,
        roundtable: {
          ...prev.roundtable,
          participants: prev.roundtable.participants.filter((_, i) => i !== idx),
        },
      };
    });
  };

  const providerOptions = (
    <>
      <option value="gemini">Gemini</option>
      <option value="groq">Groq</option>
      <option value="openrouter">OpenRouter</option>
      <option value="deepseek">DeepSeek</option>
      <option value="nanogpt">NanoGPT</option>
      <option value="custom">Custom</option>
    </>
  );

  return (
    <div className="h-full w-full overflow-y-auto bg-[#090B0E] p-3.5 sm:p-6">
      <div className="max-w-5xl mx-auto space-y-5 sm:space-y-6 pb-12">
        {/* Header */}
        <div className="flex flex-wrap items-end justify-between gap-3 sm:gap-4 pb-3.5 sm:pb-4 border-b border-slate-800/80">
          <div>
            <h1 className="font-display text-2xl sm:text-3xl font-semibold tracking-wide text-slate-100">
              System Settings
            </h1>
            <p className="text-xs sm:text-sm text-slate-400 mt-1">
              LLM failover &amp; tuning, multi-provider search, Ultraviolet browser extraction, agents, and Hetzner vault storage.
            </p>
          </div>

          <div className="flex flex-wrap items-center gap-2.5 sm:gap-3">
            <LlmStatusPill refreshSignal={pillTick} />
            {(subTab === 'agents' || subTab === 'storage') && (
              <button
                type="button"
                disabled={saving}
                onClick={() => void handleSave()}
                className="inline-flex items-center gap-1.5 px-4 py-2 rounded-md bg-amber-500 hover:bg-amber-400 disabled:opacity-50 text-xs font-semibold text-slate-950 whitespace-nowrap shrink-0"
              >
                <Save className="w-3.5 h-3.5" />
                {saving ? 'Saving...' : 'Save Settings'}
              </button>
            )}
          </div>
        </div>

        {/* Crisp single-line sub-navigation */}
        <div className="flex items-center gap-4 sm:gap-5 border-b border-slate-800/80 overflow-x-auto no-scrollbar text-xs">
          {TABS.map((t) => {
            const active = subTab === t.id;
            return (
              <button
                key={t.id}
                type="button"
                onClick={() => setSubTab(t.id)}
                className={`py-2.5 font-medium border-b-2 transition-colors whitespace-nowrap shrink-0 ${
                  active
                    ? 'border-cyan-400 text-slate-100'
                    : 'border-transparent text-slate-400 hover:text-slate-200'
                }`}
              >
                {t.label}
              </button>
            );
          })}
        </div>

        {/* Active Sub-Tab */}
        {subTab === 'gateway' && (
          <GatewaySettings onNotice={onSettingsSaved} onError={onError} />
        )}

        {subTab === 'aviation' && (
          <AviationApiSettings onNotice={onSettingsSaved} onError={onError} />
        )}

        {subTab === 'news' && (
          <NewsFeedsSettings onNotice={onSettingsSaved} onError={onError} />
        )}

        {subTab === 'intel' && (
          <IntelApiSettings onNotice={onSettingsSaved} onError={onError} />
        )}

        {subTab === 'providers' && (
          <div className="space-y-8">
            <LlmFailoverSettings
              mode="providers"
              onNotice={(m) => {
                setPillTick((t) => t + 1);
                onSettingsSaved(m);
              }}
              onError={onError}
              onConfigChanged={onLlmConfigChanged}
            />

            {/* Legacy env-based endpoint defaults quick-test */}
            <section className="space-y-3 pt-4 border-t border-slate-800/70">
              <div className="flex items-center gap-2">
                <Zap className="w-4 h-4 text-slate-400" />
                <h3 className="font-display text-lg font-semibold text-slate-200">
                  Environment Variable Fallbacks
                </h3>
              </div>
              <div className="divide-y divide-slate-800/80 rounded-md border border-slate-800 bg-[#0D1117]">
                {providers.map((p) => {
                  const testRes = testResults[p.id];
                  const modelVal = getDefaultModel(p.id);
                  return (
                    <div key={p.id} className="px-4 py-2.5 flex flex-wrap items-center justify-between gap-2 text-xs">
                      <div className="flex flex-wrap items-center gap-2.5">
                        <span className="font-semibold text-slate-100">{p.label}</span>
                        <span className="font-mono-tabular text-[11px] text-slate-500">{p.envVarName}</span>
                        <span className={`font-mono-tabular text-[11px] ${p.configured ? 'text-emerald-400' : 'text-slate-500'}`}>
                          {p.configured ? 'detected' : 'not set'}
                        </span>
                        {testRes && (
                          <span className={`font-mono-tabular text-[11px] ${testRes.ok ? 'text-emerald-300' : 'text-red-300'}`}>
                            · {testRes.latencyMs}ms · {testRes.text}
                          </span>
                        )}
                      </div>
                      <button
                        type="button"
                        disabled={testingProvider !== null}
                        onClick={() => void handleTestProvider(p.id, modelVal)}
                        className="px-2.5 py-1 rounded border border-slate-700 hover:border-cyan-400 text-[11px] text-cyan-200 disabled:opacity-50"
                      >
                        {testingProvider === p.id ? 'Testing...' : 'Ping Env'}
                      </button>
                    </div>
                  );
                })}
              </div>
            </section>
          </div>
        )}

        {subTab === 'tuning' && (
          <LlmFailoverSettings
            mode="tuning"
            onNotice={onSettingsSaved}
            onError={onError}
            onConfigChanged={onLlmConfigChanged}
          />
        )}

        {subTab === 'search' && (
          <SearchApiSettings onNotice={onSettingsSaved} onError={onError} />
        )}

        {subTab === 'browser' && (
          <LlmFailoverSettings
            mode="browser"
            onNotice={onSettingsSaved}
            onError={onError}
            onConfigChanged={onLlmConfigChanged}
          />
        )}

        {subTab === 'agents' && (
          <div className="space-y-8">
            <section className="space-y-4">
              <h2 className="font-display text-xl font-semibold text-slate-100 border-b border-slate-800 pb-2">
                Agent Model Routing
              </h2>
              <div className="grid grid-cols-1 md:grid-cols-2 gap-4">
                {(
                  [
                    ['harvester', 'Harvester', 'Entity, claim & receipt extraction (multimodal on Gemini)'],
                    ['connector', 'Connector', 'Red-string overlap, donor, and phrase-echo detection'],
                    ['auditor', 'Auditor', 'Skeptical evidence audit and primary-source verification'],
                    ['flight_correlator', 'Flight Correlator', 'Historical travel log & hub overlap correlation'],
                  ] as const
                ).map(([key, title, desc]) => {
                  const cfg = settings.agents[key];
                  return (
                    <div key={key} className="rounded-md border border-slate-800 bg-[#0D1117] p-4 space-y-2.5">
                      <div>
                        <div className="text-sm font-semibold text-slate-100">{title}</div>
                        <div className="text-[11px] text-slate-500">{desc}</div>
                      </div>
                      <div className="grid grid-cols-2 gap-2">
                        <select
                          value={cfg.provider}
                          onChange={(e) => {
                            const prov = e.target.value as AiProviderId;
                            const defModel = getDefaultModel(prov);
                            setSettings((prev) =>
                              prev
                                ? {
                                    ...prev,
                                    agents: { ...prev.agents, [key]: { provider: prov, model: defModel } },
                                  }
                                : prev
                            );
                          }}
                          className="rounded border border-slate-700 bg-[#080A0D] px-2.5 py-1.5 text-xs text-slate-100 focus:outline-none focus:border-cyan-400"
                        >
                          {providerOptions}
                        </select>
                        <input
                          type="text"
                          value={cfg.model}
                          onChange={(e) =>
                            setSettings((prev) =>
                              prev
                                ? {
                                    ...prev,
                                    agents: { ...prev.agents, [key]: { ...prev.agents[key], model: e.target.value } },
                                  }
                                : prev
                            )
                          }
                          className="rounded border border-slate-700 bg-[#080A0D] px-2.5 py-1.5 text-xs font-mono-tabular text-slate-100 focus:outline-none focus:border-cyan-400"
                        />
                      </div>
                    </div>
                  );
                })}
              </div>
            </section>

            <section className="space-y-4">
              <div className="flex flex-wrap items-center justify-between gap-2 border-b border-slate-800 pb-2">
                <div className="flex items-center gap-2">
                  <MessageSquare className="w-4 h-4 text-cyan-400" />
                  <h2 className="font-display text-xl font-semibold text-slate-100">
                    Multi-Model Roundtable Speakers
                  </h2>
                </div>
                <button
                  type="button"
                  onClick={addParticipant}
                  disabled={settings.roundtable.participants.length >= 5}
                  className="inline-flex items-center gap-1 px-2.5 py-1 rounded border border-slate-700 hover:border-cyan-400 text-xs text-slate-200 disabled:opacity-40"
                >
                  <Plus className="w-3.5 h-3.5" />
                  Add Speaker
                </button>
              </div>

              <div className="grid grid-cols-1 md:grid-cols-3 gap-4 rounded-md border border-slate-800 bg-[#0D1117] p-4 text-xs">
                <label className="flex items-center gap-2 text-slate-200 cursor-pointer">
                  <input
                    type="checkbox"
                    checked={settings.roundtable.enabled}
                    onChange={(e) =>
                      setSettings((prev) =>
                        prev
                          ? { ...prev, roundtable: { ...prev.roundtable, enabled: e.target.checked } }
                          : prev
                      )
                    }
                    className="accent-cyan-400"
                  />
                  Enable multi-model deep-dive mode
                </label>

                <div className="flex items-center gap-2">
                  <span className="text-slate-400 whitespace-nowrap">Debate Rounds</span>
                  <select
                    value={settings.roundtable.rounds}
                    onChange={(e) =>
                      setSettings((prev) =>
                        prev
                          ? { ...prev, roundtable: { ...prev.roundtable, rounds: Number(e.target.value) } }
                          : prev
                      )
                    }
                    className="rounded border border-slate-700 bg-[#080A0D] px-2.5 py-1 text-xs text-slate-100"
                  >
                    <option value={1}>1 round</option>
                    <option value={2}>2 rounds</option>
                    <option value={3}>3 rounds</option>
                    <option value={4}>4 rounds</option>
                  </select>
                </div>

                <div className="flex items-center gap-2">
                  <span className="text-slate-400 whitespace-nowrap">Synthesizer</span>
                  <select
                    value={settings.roundtable.synthesizer.provider}
                    onChange={(e) => {
                      const prov = e.target.value as AiProviderId;
                      setSettings((prev) =>
                        prev
                          ? {
                              ...prev,
                              roundtable: {
                                ...prev.roundtable,
                                synthesizer: {
                                  provider: prov,
                                  model: getDefaultModel(prov),
                                },
                              },
                            }
                          : prev
                      );
                    }}
                    className="rounded border border-slate-700 bg-[#080A0D] px-2 py-1 text-xs text-slate-100"
                  >
                    {providerOptions}
                  </select>
                  <input
                    type="text"
                    value={settings.roundtable.synthesizer.model}
                    onChange={(e) =>
                      setSettings((prev) =>
                        prev
                          ? {
                              ...prev,
                              roundtable: {
                                ...prev.roundtable,
                                synthesizer: { ...prev.roundtable.synthesizer, model: e.target.value },
                              },
                            }
                          : prev
                      )
                    }
                    className="w-28 rounded border border-slate-700 bg-[#080A0D] px-2 py-1 text-[11px] font-mono-tabular text-slate-100"
                  />
                </div>
              </div>

              <div className="space-y-2.5">
                {settings.roundtable.participants.map((p, idx) => (
                  <div
                    key={p.id}
                    className="rounded-md border border-slate-800 bg-[#0D1117] p-3.5 grid grid-cols-1 md:grid-cols-12 gap-2.5 items-start"
                  >
                    <input
                      value={p.name}
                      onChange={(e) => updateParticipant(idx, { name: e.target.value })}
                      placeholder="Persona Name"
                      className="md:col-span-2 rounded border border-slate-700 bg-[#080A0D] px-2.5 py-1.5 text-xs text-slate-100"
                    />
                    <input
                      value={p.role}
                      onChange={(e) => updateParticipant(idx, { role: e.target.value })}
                      placeholder="Role / Instructions"
                      className="md:col-span-5 rounded border border-slate-700 bg-[#080A0D] px-2.5 py-1.5 text-xs text-slate-300"
                    />
                    <select
                      value={p.provider}
                      onChange={(e) => {
                        const prov = e.target.value as AiProviderId;
                        updateParticipant(idx, {
                          provider: prov,
                          model: getDefaultModel(prov),
                        });
                      }}
                      className="md:col-span-2 rounded border border-slate-700 bg-[#080A0D] px-2 py-1.5 text-xs text-slate-100"
                    >
                      {providerOptions}
                    </select>
                    <input
                      value={p.model}
                      onChange={(e) => updateParticipant(idx, { model: e.target.value })}
                      className="md:col-span-2 rounded border border-slate-700 bg-[#080A0D] px-2 py-1.5 text-xs font-mono-tabular text-slate-100"
                    />
                    <div className="md:col-span-1 flex justify-end">
                      <button
                        type="button"
                        disabled={settings.roundtable.participants.length <= 2}
                        onClick={() => removeParticipant(idx)}
                        className="p-1.5 rounded text-slate-500 hover:text-red-400 disabled:opacity-30"
                        aria-label={`Remove ${p.name}`}
                      >
                        <Trash2 className="w-3.5 h-3.5" />
                      </button>
                    </div>
                  </div>
                ))}
              </div>
            </section>
          </div>
        )}

        {subTab === 'storage' && (
          <div className="space-y-8">
            <section className="space-y-4">
              <div className="flex flex-wrap items-center justify-between gap-2 border-b border-slate-800 pb-2">
                <div className="flex items-center gap-2">
                  <HardDrive className="w-4 h-4 text-emerald-400" />
                  <h2 className="font-display text-xl font-semibold text-slate-100">
                    External Storage &amp; Hetzner Vault
                  </h2>
                </div>
                <button
                  type="button"
                  disabled={testingStorage}
                  onClick={() => void handleTestStorage()}
                  className="inline-flex items-center gap-1.5 px-3 py-1.5 rounded border border-slate-700 hover:border-emerald-400 text-xs text-emerald-200 disabled:opacity-50"
                >
                  <RefreshCw className="w-3.5 h-3.5" />
                  {testingStorage ? 'Checking...' : 'Test Storage'}
                </button>
              </div>

              <div className="rounded-md border border-slate-800 bg-[#0D1117] p-4 space-y-4 text-xs">
                <div className="grid grid-cols-2 sm:grid-cols-4 gap-2">
                  {(
                    [
                      ['local', 'Local Folder'],
                      ['hetzner_mount', 'Mounted Hetzner Path'],
                      ['webdav', 'Hetzner WebDAV'],
                      ['s3', 'S3-Compatible'],
                    ] as const
                  ).map(([m, label]) => (
                    <button
                      key={m}
                      type="button"
                      onClick={() =>
                        setSettings((prev) =>
                          prev ? { ...prev, storageMode: m as StorageMode } : prev
                        )
                      }
                      className={`py-2 px-3 rounded border text-xs font-medium transition-colors ${
                        settings.storageMode === m
                          ? 'border-amber-400 bg-amber-500/15 text-amber-200'
                          : 'border-slate-700 bg-[#080A0D] text-slate-400 hover:text-slate-200'
                      }`}
                    >
                      {label}
                    </button>
                  ))}
                </div>

                {(settings.storageMode === 'local' || settings.storageMode === 'hetzner_mount') && (
                  <div className="grid grid-cols-1 md:grid-cols-3 gap-3">
                    <div className="md:col-span-2">
                      <label className="block text-[11px] text-slate-400 mb-1">
                        Vault Mount / Directory Path
                      </label>
                      <input
                        type="text"
                        value={settings.vaultMountPath}
                        onChange={(e) =>
                          setSettings((prev) =>
                            prev ? { ...prev, vaultMountPath: e.target.value } : prev
                          )
                        }
                        placeholder="/mnt/hetzner-storage/the_vault"
                        className="w-full rounded border border-slate-700 bg-[#080A0D] px-3 py-2 text-xs font-mono-tabular text-slate-100 focus:outline-none focus:border-cyan-400"
                      />
                    </div>
                    <div>
                      <label className="block text-[11px] text-slate-400 mb-1">Max Upload Size (MB)</label>
                      <input
                        type="number"
                        min={5}
                        max={500}
                        value={settings.maxUploadMb}
                        onChange={(e) =>
                          setSettings((prev) =>
                            prev ? { ...prev, maxUploadMb: Number(e.target.value) || 50 } : prev
                          )
                        }
                        className="w-full rounded border border-slate-700 bg-[#080A0D] px-3 py-2 text-xs font-mono-tabular text-slate-100 focus:outline-none focus:border-cyan-400"
                      />
                    </div>
                  </div>
                )}

                {storageStatus && (
                  <div className="pt-3 border-t border-slate-800/80 space-y-1.5 font-mono-tabular text-[11px]">
                    <div className="flex flex-wrap items-center justify-between gap-2">
                      <span
                        className={
                          storageStatus.accessible && storageStatus.writable
                            ? 'text-emerald-400'
                            : 'text-amber-300'
                        }
                      >
                        {storageStatus.accessible && storageStatus.writable
                          ? 'Read / Write verified'
                          : 'Configuration needed'}
                      </span>
                      {storageStatus.freeBytes !== null && (
                        <span className="text-slate-400">
                          Free {formatBytes(storageStatus.freeBytes)} / {formatBytes(storageStatus.totalBytes)}
                        </span>
                      )}
                    </div>
                    <div className="text-slate-300">{storageStatus.message}</div>
                    <div className="text-slate-500">
                      Env keys: {storageStatus.envHints.join(', ')}
                    </div>
                  </div>
                )}
              </div>
            </section>

            <section className="space-y-3">
              <div className="flex items-center justify-between">
                <h2 className="font-display text-lg font-semibold text-slate-100">
                  Server Environment Template (.env)
                </h2>
                <button
                  type="button"
                  onClick={() => {
                    void navigator.clipboard.writeText(ENV_TEMPLATE);
                    setCopiedEnv(true);
                    window.setTimeout(() => setCopiedEnv(false), 2000);
                  }}
                  className="inline-flex items-center gap-1.5 px-3 py-1 rounded border border-slate-700 hover:border-slate-500 text-xs text-slate-300"
                >
                  {copiedEnv ? <Check className="w-3.5 h-3.5 text-emerald-400" /> : <Copy className="w-3.5 h-3.5" />}
                  {copiedEnv ? 'Copied' : 'Copy .env'}
                </button>
              </div>
              <pre className="rounded-md border border-slate-800 bg-[#080A0D] p-4 text-[11px] leading-relaxed font-mono-tabular text-slate-300 overflow-x-auto">
                {ENV_TEMPLATE}
              </pre>
            </section>
          </div>
        )}
      </div>
    </div>
  );
}
