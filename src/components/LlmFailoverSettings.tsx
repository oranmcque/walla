import { useCallback, useEffect, useRef, useState } from 'react';
import {
  ArrowDown,
  ArrowUp,
  ChevronDown,
  ChevronRight,
  Download,
  Eye,
  EyeOff,
  Globe,
  Plus,
  RefreshCw,
  RotateCcw,
  Sliders,
  Trash2,
  Upload,
  Zap,
} from 'lucide-react';
import type {
  AiProviderId,
  BrowserSettings,
  BrowserUserAgentMode,
  DailyQuotaCooldownMode,
  LlmApiKeyPublic,
  LlmConfigPublic,
  LlmFailoverSettings,
  LlmGenerationParams,
  RoutingStrategy,
} from '../types';

interface LlmFailoverSettingsProps {
  mode: 'providers' | 'tuning' | 'browser';
  onNotice: (msg: string) => void;
  onError: (msg: string) => void;
  onConfigChanged?: (cfg: LlmConfigPublic) => void;
}

const PROVIDER_ORDER: AiProviderId[] = [
  'gemini',
  'groq',
  'openrouter',
  'deepseek',
  'nanogpt',
  'custom',
];

const STRATEGY_LABELS: Record<RoutingStrategy, { title: string; hint: string }> = {
  strict_priority: {
    title: 'Strict Priority',
    hint: 'Always use #1 until exhausted or cooling down, then #2.',
  },
  round_robin: {
    title: 'Round-Robin',
    hint: 'Spread requests evenly across healthy keys to stay under RPM limits.',
  },
  random_healthy: {
    title: 'Random Healthy',
    hint: 'Pick randomly among healthy keys to distribute load.',
  },
};

const DEFAULT_TUNING_UI: LlmGenerationParams = {
  temperature: 0.35,
  maxOutputTokens: 2048,
  topP: 0.9,
  streamResponses: false,
  systemPromptOverride: '',
};

const DEFAULT_BROWSER_UI: BrowserSettings = {
  homeUrl: 'https://example.org',
  maxContextChars: 18000,
  includeYoutubeTimestamps: true,
  userAgentMode: 'default',
};

function formatCooldown(cooldownUntil: number | null, nowMs: number): string {
  if (!cooldownUntil || cooldownUntil <= nowMs) return '';
  const totalSec = Math.max(0, Math.ceil((cooldownUntil - nowMs) / 1000));
  const hrs = Math.floor(totalSec / 3600);
  const mins = Math.floor((totalSec % 3600) / 60);
  const secs = totalSec % 60;
  if (hrs > 0) {
    return `${hrs}h ${String(mins).padStart(2, '0')}m`;
  }
  return `${String(mins).padStart(2, '0')}:${String(secs).padStart(2, '0')}`;
}

export function LlmFailoverSettings({
  mode,
  onNotice,
  onError,
  onConfigChanged,
}: LlmFailoverSettingsProps) {
  const [config, setConfig] = useState<LlmConfigPublic | null>(null);
  const [loading, setLoading] = useState(true);
  const [nowMs, setNowMs] = useState(() => Date.now());

  // Expandable key rows & revealed secrets (kept strictly in memory)
  const [expandedIds, setExpandedIds] = useState<Record<string, boolean>>({});
  const [revealedKeys, setRevealedKeys] = useState<Record<string, string>>({});
  const [keyEdits, setKeyEdits] = useState<
    Record<
      string,
      {
        label: string;
        model: string;
        baseUrl: string;
        useKeygate: boolean;
        authHeader: string;
        cooldownOverrideSec: string;
        maxRpm: string;
        dailyLimit: string;
        newApiKey: string;
      }
    >
  >({});

  // Add key drawer
  const [showAddForm, setShowAddForm] = useState(false);
  const [addProvider, setAddProvider] = useState<AiProviderId>('gemini');
  const [addLabel, setAddLabel] = useState('');
  const [addKey, setAddKey] = useState('');
  const [addModel, setAddModel] = useState('');
  const [addBaseUrl, setAddBaseUrl] = useState('');
  const [addUseKeygate, setAddUseKeygate] = useState(false);
  const [addAuthHeader, setAddAuthHeader] = useState('');
  const [addCooldown, setAddCooldown] = useState('');
  const [addRpm, setAddRpm] = useState('');
  const [addDailyLimit, setAddDailyLimit] = useState('');

  // Drafts for tuning & browser modes
  const [tuningDraft, setTuningDraft] = useState<LlmGenerationParams>(DEFAULT_TUNING_UI);
  const [browserDraft, setBrowserDraft] = useState<BrowserSettings>(DEFAULT_BROWSER_UI);
  const [intelPresets, setIntelPresets] = useState<Array<{ id: string; name: string; prompt: string }>>([]);

  const [busyGlobal, setBusyGlobal] = useState<string | null>(null);
  const [testingKeyId, setTestingKeyId] = useState<string | null>(null);
  const fileInputRef = useRef<HTMLInputElement | null>(null);

  const applyConfig = useCallback(
    (next: LlmConfigPublic) => {
      setConfig(next);
      setTuningDraft(next.tuning);
      setBrowserDraft(next.browser);
      onConfigChanged?.(next);
    },
    [onConfigChanged]
  );

  const loadConfig = useCallback(async () => {
    setLoading(true);
    try {
      const res = await fetch('/api/llm/config');
      const data = await res.json();
      if (!res.ok) throw new Error(data.error || 'Could not load LLM failover config.');
      applyConfig(data as LlmConfigPublic);
    } catch (err) {
      onError(err instanceof Error ? err.message : 'Failed to load LLM config.');
    } finally {
      setLoading(false);
    }
  }, [applyConfig, onError]);

  useEffect(() => {
    void loadConfig();
  }, [loadConfig]);

  useEffect(() => {
    if (mode !== 'tuning') return;
    fetch('/api/intel/presets')
      .then((r) => (r.ok ? r.json() : { presets: [] }))
      .then((d) => {
        if (Array.isArray(d?.presets)) setIntelPresets(d.presets);
      })
      .catch(() => undefined);
  }, [mode]);

  // 1s ticker for live MM:SS cooldown countdowns
  useEffect(() => {
    const t = window.setInterval(() => setNowMs(Date.now()), 1000);
    return () => clearInterval(t);
  }, []);

  if (loading || !config) {
    return (
      <div className="rounded-md border border-slate-800 bg-[#0D1117] p-4 text-xs font-mono-tabular text-slate-400">
        Loading LLM routing configuration...
      </div>
    );
  }

  const patchFailover = async (patch: Partial<LlmFailoverSettings>) => {
    const res = await fetch('/api/llm/config/failover', {
      method: 'PATCH',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify(patch),
    });
    const data = await res.json();
    if (!res.ok) {
      onError(data.error || 'Could not update failover setting.');
      return;
    }
    applyConfig(data as LlmConfigPublic);
  };

  const handleSaveTuning = async (override?: LlmGenerationParams) => {
    setBusyGlobal('tuning');
    try {
      const payload = override ?? tuningDraft;
      const res = await fetch('/api/llm/config/tuning', {
        method: 'PATCH',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify(payload),
      });
      const data = await res.json();
      if (!res.ok) throw new Error(data.error || 'Could not save generation parameters.');
      applyConfig(data as LlmConfigPublic);
      onNotice(override ? 'Reset generation parameters to defaults.' : 'Saved LLM generation parameters.');
    } catch (err) {
      onError(err instanceof Error ? err.message : 'Failed to save tuning.');
    } finally {
      setBusyGlobal(null);
    }
  };

  const handleSaveBrowser = async () => {
    setBusyGlobal('browser');
    try {
      const res = await fetch('/api/llm/config/browser', {
        method: 'PATCH',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify(browserDraft),
      });
      const data = await res.json();
      if (!res.ok) throw new Error(data.error || 'Could not save browser settings.');
      applyConfig(data as LlmConfigPublic);
      onNotice('Saved In-App Browser & extraction settings.');
    } catch (err) {
      onError(err instanceof Error ? err.message : 'Failed to save browser settings.');
    } finally {
      setBusyGlobal(null);
    }
  };

  const handleTestAll = async () => {
    setBusyGlobal('test-all');
    try {
      const res = await fetch('/api/llm/config/test-all', { method: 'POST' });
      const data = await res.json();
      if (!res.ok) throw new Error(data.error || 'Batch key test failed.');
      if (data.config) applyConfig(data.config as LlmConfigPublic);
      const okCount = Array.isArray(data.results) ? data.results.filter((r: { ok: boolean }) => r.ok).length : 0;
      const total = Array.isArray(data.results) ? data.results.length : 0;
      onNotice(`Tested ${total} enabled key(s): ${okCount} healthy.`);
    } catch (err) {
      onError(err instanceof Error ? err.message : 'Test All Keys failed.');
    } finally {
      setBusyGlobal(null);
    }
  };

  const handleResetAllCooldowns = async () => {
    setBusyGlobal('reset-cooldowns');
    try {
      const res = await fetch('/api/llm/config/reset-cooldowns', { method: 'POST' });
      const data = await res.json();
      if (!res.ok) throw new Error(data.error || 'Could not reset cooldowns.');
      applyConfig(data as LlmConfigPublic);
      onNotice('Cleared all LLM key cooldown timers.');
    } catch (err) {
      onError(err instanceof Error ? err.message : 'Reset failed.');
    } finally {
      setBusyGlobal(null);
    }
  };

  const handleExport = async () => {
    try {
      const res = await fetch('/api/llm/config/export');
      if (!res.ok) throw new Error('Export failed.');
      const blob = await res.blob();
      const url = URL.createObjectURL(blob);
      const a = document.createElement('a');
      a.href = url;
      a.download = `walla_walla_llm_config_${new Date().toISOString().slice(0, 10)}.json`;
      document.body.appendChild(a);
      a.click();
      a.remove();
      URL.revokeObjectURL(url);
      onNotice('Exported LLM failover config JSON.');
    } catch (err) {
      onError(err instanceof Error ? err.message : 'Export failed.');
    }
  };

  const handleImportFile = async (file: File) => {
    try {
      const text = await file.text();
      const parsed = JSON.parse(text);
      const res = await fetch('/api/llm/config/import', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify(parsed),
      });
      const data = await res.json();
      if (!res.ok) throw new Error(data.error || 'Invalid config JSON.');
      applyConfig(data as LlmConfigPublic);
      setRevealedKeys({});
      setKeyEdits({});
      onNotice('Imported LLM failover config JSON.');
    } catch (err) {
      onError(err instanceof Error ? err.message : 'Could not import JSON config.');
    }
  };

  const openExpand = (k: LlmApiKeyPublic) => {
    setExpandedIds((prev) => ({ ...prev, [k.id]: !prev[k.id] }));
    if (!keyEdits[k.id]) {
      setKeyEdits((prev) => ({
        ...prev,
        [k.id]: {
          label: k.label,
          model: k.model,
          baseUrl: k.baseUrl,
          useKeygate: Boolean(k.useKeygate),
          authHeader: k.authHeader || '',
          cooldownOverrideSec: k.cooldownOverrideSec === null ? '' : String(k.cooldownOverrideSec),
          maxRpm: k.maxRpm === null ? '' : String(k.maxRpm),
          dailyLimit: k.dailyLimit === null ? '' : String(k.dailyLimit),
          newApiKey: '',
        },
      }));
    }
  };

  const handleRevealToggle = async (keyId: string) => {
    if (revealedKeys[keyId]) {
      setRevealedKeys((prev) => {
        const next = { ...prev };
        delete next[keyId];
        return next;
      });
      return;
    }
    try {
      const res = await fetch(`/api/llm/config/keys/${encodeURIComponent(keyId)}/reveal`, {
        method: 'POST',
      });
      const data = await res.json();
      if (!res.ok) throw new Error(data.error || 'Could not reveal key.');
      setRevealedKeys((prev) => ({ ...prev, [keyId]: String(data.apiKey || '(empty)') }));
    } catch (err) {
      onError(err instanceof Error ? err.message : 'Reveal failed.');
    }
  };

  const handleAddKey = async () => {
    const res = await fetch('/api/llm/config/keys', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({
        provider: addProvider,
        label: addLabel.trim() || undefined,
        apiKey: addKey.trim(),
        model: addModel.trim() || undefined,
        baseUrl: addBaseUrl.trim() || undefined,
        useKeygate: addUseKeygate,
        authHeader: addAuthHeader.trim() || undefined,
        cooldownOverrideSec: addCooldown.trim() === '' ? null : Number(addCooldown),
        maxRpm: addRpm.trim() === '' ? null : Number(addRpm),
        dailyLimit: addDailyLimit.trim() === '' ? null : Number(addDailyLimit),
      }),
    });
    const data = await res.json();
    if (!res.ok) {
      onError(data.error || 'Could not add API key.');
      return;
    }
    applyConfig(data as LlmConfigPublic);
    setAddLabel('');
    setAddKey('');
    setAddModel('');
    setAddBaseUrl('');
    setAddUseKeygate(false);
    setAddAuthHeader('');
    setAddCooldown('');
    setAddRpm('');
    setAddDailyLimit('');
    setShowAddForm(false);
    onNotice(`Added ${config.providerMeta[addProvider].label} key.`);
  };

  const handleSaveKeyEdit = async (keyId: string) => {
    const draft = keyEdits[keyId];
    if (!draft) return;
    const payload: Record<string, unknown> = {
      label: draft.label.trim(),
      model: draft.model.trim(),
      baseUrl: draft.baseUrl.trim(),
      useKeygate: draft.useKeygate,
      authHeader: draft.authHeader.trim(),
      cooldownOverrideSec: draft.cooldownOverrideSec.trim() === '' ? null : Number(draft.cooldownOverrideSec),
      maxRpm: draft.maxRpm.trim() === '' ? null : Number(draft.maxRpm),
      dailyLimit: draft.dailyLimit.trim() === '' ? null : Number(draft.dailyLimit),
    };
    if (draft.newApiKey.trim()) {
      payload.apiKey = draft.newApiKey.trim();
    }
    const res = await fetch(`/api/llm/config/keys/${encodeURIComponent(keyId)}`, {
      method: 'PATCH',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify(payload),
    });
    const data = await res.json();
    if (!res.ok) {
      onError(data.error || 'Could not update key.');
      return;
    }
    applyConfig(data as LlmConfigPublic);
    setRevealedKeys((prev) => {
      const next = { ...prev };
      delete next[keyId];
      return next;
    });
    setKeyEdits((prev) => ({
      ...prev,
      [keyId]: { ...draft, newApiKey: '' },
    }));
    onNotice('Updated key configuration.');
  };

  const handleToggleKeyEnabled = async (k: LlmApiKeyPublic) => {
    const res = await fetch(`/api/llm/config/keys/${encodeURIComponent(k.id)}`, {
      method: 'PATCH',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ enabled: !k.enabled }),
    });
    if (res.ok) applyConfig((await res.json()) as LlmConfigPublic);
  };

  const handleMoveKey = async (idx: number, delta: -1 | 1) => {
    const storedOnly = config.keys.filter((k) => !k.isEnvFallback);
    const targetKey = config.keys[idx];
    if (!targetKey || targetKey.isEnvFallback) return;
    const sIdx = storedOnly.findIndex((k) => k.id === targetKey.id);
    const nextIdx = sIdx + delta;
    if (nextIdx < 0 || nextIdx >= storedOnly.length) return;
    const ids = storedOnly.map((k) => k.id);
    [ids[sIdx], ids[nextIdx]] = [ids[nextIdx], ids[sIdx]];
    const res = await fetch('/api/llm/config/keys/reorder', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ orderedIds: ids }),
    });
    if (res.ok) applyConfig((await res.json()) as LlmConfigPublic);
  };

  const handleTestKey = async (keyId: string) => {
    setTestingKeyId(keyId);
    try {
      const res = await fetch(`/api/llm/config/keys/${encodeURIComponent(keyId)}/test`, {
        method: 'POST',
      });
      const data = await res.json();
      if (data.config) applyConfig(data.config as LlmConfigPublic);
      if (data.ok) {
        onNotice(`Key healthy (${data.latencyMs}ms).`);
      } else {
        onError(`Key test failed: ${data.error || data.status}`);
      }
    } finally {
      setTestingKeyId(null);
    }
  };

  const handleClearCooldown = async (keyId: string) => {
    const res = await fetch(`/api/llm/config/keys/${encodeURIComponent(keyId)}/clear-cooldown`, {
      method: 'POST',
    });
    if (res.ok) {
      applyConfig((await res.json()) as LlmConfigPublic);
      onNotice('Cleared key cooldown.');
    }
  };

  const handleDeleteKey = async (keyId: string) => {
    const res = await fetch(`/api/llm/config/keys/${encodeURIComponent(keyId)}`, {
      method: 'DELETE',
    });
    if (res.ok) {
      applyConfig((await res.json()) as LlmConfigPublic);
      onNotice('Removed API key.');
    }
  };

  const statusMeta = (k: LlmApiKeyPublic) => {
    const liveCd = formatCooldown(k.cooldownUntil, nowMs);
    if (!k.enabled || k.status === 'disabled') {
      return { text: 'Disabled', cls: 'text-slate-500' };
    }
    if (liveCd) {
      return { text: `Cooldown ${liveCd}`, cls: 'text-amber-300' };
    }
    if (k.status === 'auth_error') {
      return { text: 'Auth Error', cls: 'text-red-400' };
    }
    if (k.status === 'quota_cap') {
      return { text: 'Quota Cap', cls: 'text-amber-300' };
    }
    if (k.status === 'error') {
      return { text: 'Error', cls: 'text-red-300' };
    }
    return { text: 'Active', cls: 'text-emerald-400' };
  };

  // ==========================================================
  // MODE: MODEL TUNING
  // ==========================================================
  if (mode === 'tuning') {
    return (
      <section className="space-y-4">
        <div className="flex flex-wrap items-center justify-between gap-2 border-b border-slate-800 pb-2">
          <div className="flex items-center gap-2">
            <Sliders className="w-4 h-4 text-cyan-400" />
            <h2 className="font-display text-xl font-semibold text-slate-100">
              LLM Generation Parameters
            </h2>
          </div>
          <div className="flex items-center gap-2">
            <button
              type="button"
              disabled={busyGlobal === 'tuning'}
              onClick={() => void handleSaveTuning(DEFAULT_TUNING_UI)}
              className="inline-flex items-center gap-1 px-2.5 py-1.5 rounded border border-slate-700 hover:border-slate-500 text-xs text-slate-300 disabled:opacity-50"
            >
              <RotateCcw className="w-3.5 h-3.5" />
              Reset Defaults
            </button>
            <button
              type="button"
              disabled={busyGlobal === 'tuning'}
              onClick={() => void handleSaveTuning()}
              className="px-3.5 py-1.5 rounded bg-amber-500 hover:bg-amber-400 text-xs font-semibold text-slate-950 disabled:opacity-50"
            >
              {busyGlobal === 'tuning' ? 'Saving...' : 'Save Tuning'}
            </button>
          </div>
        </div>

        <div className="rounded-md border border-slate-800 bg-[#0D1117] p-5 space-y-5 text-xs">
          <div className="grid grid-cols-1 md:grid-cols-3 gap-6">
            <div className="space-y-2">
              <div className="flex items-center justify-between">
                <label className="text-slate-300 font-medium">Temperature</label>
                <span className="font-mono-tabular text-cyan-300">
                  {tuningDraft.temperature.toFixed(2)}
                </span>
              </div>
              <input
                type="range"
                min={0}
                max={2}
                step={0.05}
                value={tuningDraft.temperature}
                onChange={(e) =>
                  setTuningDraft((prev) => ({ ...prev, temperature: Number(e.target.value) }))
                }
                className="w-full accent-cyan-400"
              />
              <p className="text-[11px] text-slate-500">
                Lower = strict evidence extraction; higher = exploratory cross-examination.
              </p>
            </div>

            <div className="space-y-2">
              <div className="flex items-center justify-between">
                <label className="text-slate-300 font-medium">Top-P</label>
                <span className="font-mono-tabular text-cyan-300">
                  {tuningDraft.topP.toFixed(2)}
                </span>
              </div>
              <input
                type="range"
                min={0.05}
                max={1}
                step={0.05}
                value={tuningDraft.topP}
                onChange={(e) =>
                  setTuningDraft((prev) => ({ ...prev, topP: Number(e.target.value) }))
                }
                className="w-full accent-cyan-400"
              />
              <p className="text-[11px] text-slate-500">
                Nucleus sampling cutoff applied across Gemini &amp; OpenAI-compatible models.
              </p>
            </div>

            <div className="space-y-2">
              <label className="block text-slate-300 font-medium">Max Output Tokens</label>
              <input
                type="number"
                min={128}
                max={32768}
                step={128}
                value={tuningDraft.maxOutputTokens}
                onChange={(e) =>
                  setTuningDraft((prev) => ({
                    ...prev,
                    maxOutputTokens: Math.max(128, Math.min(32768, Number(e.target.value) || 2048)),
                  }))
                }
                className="w-full rounded border border-slate-700 bg-[#080A0D] px-3 py-2 text-xs font-mono-tabular text-slate-100 focus:outline-none focus:border-cyan-400"
              />
              <p className="text-[11px] text-slate-500">Range: 128 – 32,768 tokens per completion.</p>
            </div>
          </div>

          <div className="pt-3 border-t border-slate-800/80 flex items-center justify-between gap-4">
            <label className="flex items-center gap-2.5 cursor-pointer text-slate-200">
              <input
                type="checkbox"
                checked={tuningDraft.streamResponses}
                onChange={(e) =>
                  setTuningDraft((prev) => ({ ...prev, streamResponses: e.target.checked }))
                }
                className="accent-cyan-400"
              />
              <span>Stream Responses (when supported by caller)</span>
            </label>
            <span className="text-[11px] font-mono-tabular text-slate-500">
              Saved in {config.configPath}
            </span>
          </div>

          <div className="space-y-2">
            <div className="flex flex-wrap items-center justify-between gap-2">
              <label className="block text-slate-300 font-medium">
                System Prompt Override (Research Mode)
              </label>
              <div className="flex flex-wrap items-center gap-1.5">
                {intelPresets.map((preset) => (
                  <button
                    key={preset.id}
                    type="button"
                    onClick={() => {
                      setTuningDraft((prev) => ({ ...prev, systemPromptOverride: preset.prompt }));
                      onNotice(`Loaded "${preset.name}" preset. Click Save Tuning to apply.`);
                    }}
                    className="px-2.5 py-1 rounded border border-amber-500/40 bg-amber-500/10 hover:bg-amber-500/20 text-[11px] font-medium text-amber-200 transition-colors"
                  >
                    Load {preset.name} Preset
                  </button>
                ))}
                {tuningDraft.systemPromptOverride && (
                  <button
                    type="button"
                    onClick={() => setTuningDraft((prev) => ({ ...prev, systemPromptOverride: '' }))}
                    className="px-2 py-1 rounded border border-slate-700 hover:border-slate-500 text-[11px] text-slate-400 hover:text-slate-200"
                  >
                    Clear
                  </button>
                )}
              </div>
            </div>
            <textarea
              rows={7}
              value={tuningDraft.systemPromptOverride}
              onChange={(e) =>
                setTuningDraft((prev) => ({ ...prev, systemPromptOverride: e.target.value }))
              }
              placeholder="Optional custom instructions appended to every agent & Roundtable call (or click 'Load Follow the Money Preset' above)."
              className="w-full rounded border border-slate-700 bg-[#080A0D] px-3 py-2 text-xs leading-relaxed text-slate-100 placeholder:text-slate-500 focus:outline-none focus:border-cyan-400 font-mono-tabular"
            />
          </div>
        </div>
      </section>
    );
  }

  // ==========================================================
  // MODE: BROWSER & PROXY
  // ==========================================================
  if (mode === 'browser') {
    return (
      <section className="space-y-4">
        <div className="flex flex-wrap items-center justify-between gap-2 border-b border-slate-800 pb-2">
          <div className="flex items-center gap-2">
            <Globe className="w-4 h-4 text-cyan-400" />
            <h2 className="font-display text-xl font-semibold text-slate-100">
              In-App Browser (Ultraviolet) &amp; Extraction
            </h2>
          </div>
          <button
            type="button"
            disabled={busyGlobal === 'browser'}
            onClick={() => void handleSaveBrowser()}
            className="px-3.5 py-1.5 rounded bg-amber-500 hover:bg-amber-400 text-xs font-semibold text-slate-950 disabled:opacity-50"
          >
            {busyGlobal === 'browser' ? 'Saving...' : 'Save Browser Settings'}
          </button>
        </div>

        <div className="rounded-md border border-slate-800 bg-[#0D1117] p-5 space-y-5 text-xs">
          <div className="grid grid-cols-1 md:grid-cols-2 gap-5">
            <div className="space-y-1.5">
              <label className="block text-slate-300 font-medium">Default Home / Start URL</label>
              <input
                type="url"
                value={browserDraft.homeUrl}
                onChange={(e) => setBrowserDraft((prev) => ({ ...prev, homeUrl: e.target.value }))}
                placeholder="https://example.org"
                className="w-full rounded border border-slate-700 bg-[#080A0D] px-3 py-2 text-xs font-mono-tabular text-slate-100 focus:outline-none focus:border-cyan-400"
              />
              <p className="text-[11px] text-slate-500">
                Loaded when opening the drawer without a specific URL target.
              </p>
            </div>

            <div className="space-y-1.5">
              <label className="block text-slate-300 font-medium">User-Agent / Proxy Mode</label>
              <select
                value={browserDraft.userAgentMode}
                onChange={(e) =>
                  setBrowserDraft((prev) => ({
                    ...prev,
                    userAgentMode: e.target.value as BrowserUserAgentMode,
                  }))
                }
                className="w-full rounded border border-slate-700 bg-[#080A0D] px-3 py-2 text-xs text-slate-100 focus:outline-none focus:border-cyan-400"
              >
                <option value="default">Default (Walla Walla Reader)</option>
                <option value="desktop_chrome">Desktop Chrome</option>
                <option value="minimal_reader">Minimal Reader</option>
                <option value="mobile_safari">Mobile Safari</option>
              </select>
              <p className="text-[11px] text-slate-500">
                Applied server-side on article extraction requests via /api/grab.
              </p>
            </div>
          </div>

          <div className="space-y-2">
            <div className="flex items-center justify-between">
              <label className="text-slate-300 font-medium">
                Max Extracted Context Length
              </label>
              <span className="font-mono-tabular text-cyan-300">
                {browserDraft.maxContextChars.toLocaleString()} chars
              </span>
            </div>
            <input
              type="range"
              min={1000}
              max={60000}
              step={1000}
              value={browserDraft.maxContextChars}
              onChange={(e) =>
                setBrowserDraft((prev) => ({ ...prev, maxContextChars: Number(e.target.value) }))
              }
              className="w-full accent-cyan-400"
            />
            <p className="text-[11px] text-slate-500">
              Truncates grabbed webpages and transcripts before sending them to AI context.
            </p>
          </div>

          <div className="pt-3 border-t border-slate-800/80 flex flex-wrap items-center justify-between gap-3">
            <label className="flex items-center gap-2.5 cursor-pointer text-slate-200">
              <input
                type="checkbox"
                checked={browserDraft.includeYoutubeTimestamps}
                onChange={(e) =>
                  setBrowserDraft((prev) => ({
                    ...prev,
                    includeYoutubeTimestamps: e.target.checked,
                  }))
                }
                className="accent-cyan-400"
              />
              <span>Auto-Include YouTube Timestamps ([MM:SS])</span>
            </label>
            <span className="text-[11px] font-mono-tabular text-slate-500">
              Proxy route: /uv/service/ → /bare/
            </span>
          </div>
        </div>
      </section>
    );
  }

  // ==========================================================
  // MODE: LLM PROVIDERS & GLOBAL FAILOVER CONTROLS
  // ==========================================================
  const f = config.failover;

  return (
    <section className="space-y-6">
      {/* Header & Global Utilities */}
      <div className="flex flex-wrap items-center justify-between gap-3 border-b border-slate-800 pb-3">
        <div>
          <div className="flex items-center gap-2">
            <Zap className="w-4 h-4 text-amber-400" />
            <h2 className="font-display text-xl font-semibold text-slate-100">
              LLM Auto-Failover &amp; Multi-Key Pool
            </h2>
          </div>
          <p className="text-[11px] font-mono-tabular text-slate-500 mt-0.5">
            Stored server-side ({config.configPath}) · keys masked in list view · automatic rotation on 429 / quota / 5xx
          </p>
        </div>

        <div className="flex flex-wrap items-center gap-2">
          <button
            type="button"
            disabled={busyGlobal !== null}
            onClick={() => void handleTestAll()}
            className="inline-flex items-center gap-1.5 px-3 py-1.5 rounded border border-slate-700 hover:border-cyan-400 text-xs text-cyan-200 disabled:opacity-50 whitespace-nowrap"
          >
            <Zap className="w-3.5 h-3.5" />
            {busyGlobal === 'test-all' ? 'Testing...' : 'Test All Keys'}
          </button>
          <button
            type="button"
            disabled={busyGlobal !== null}
            onClick={() => void handleResetAllCooldowns()}
            className="inline-flex items-center gap-1.5 px-3 py-1.5 rounded border border-slate-700 hover:border-amber-400 text-xs text-amber-200 disabled:opacity-50 whitespace-nowrap"
          >
            <RefreshCw className="w-3.5 h-3.5" />
            Reset Cooldowns
          </button>
          <button
            type="button"
            onClick={() => void handleExport()}
            className="inline-flex items-center gap-1.5 px-2.5 py-1.5 rounded border border-slate-700 hover:border-slate-500 text-xs text-slate-300 whitespace-nowrap"
          >
            <Download className="w-3.5 h-3.5" />
            Export JSON
          </button>
          <button
            type="button"
            onClick={() => fileInputRef.current?.click()}
            className="inline-flex items-center gap-1.5 px-2.5 py-1.5 rounded border border-slate-700 hover:border-slate-500 text-xs text-slate-300 whitespace-nowrap"
          >
            <Upload className="w-3.5 h-3.5" />
            Import JSON
          </button>
          <input
            ref={fileInputRef}
            type="file"
            accept="application/json,.json"
            className="hidden"
            onChange={(e) => {
              const file = e.target.files?.[0];
              if (file) void handleImportFile(file);
              e.target.value = '';
            }}
          />
        </div>
      </div>

      {/* Global Routing Controls */}
      <div className="rounded-md border border-slate-800 bg-[#0D1117] p-4 space-y-5 text-xs">
        <div className="grid grid-cols-1 sm:grid-cols-3 gap-2">
          {(['strict_priority', 'round_robin', 'random_healthy'] as RoutingStrategy[]).map((s) => (
            <button
              key={s}
              type="button"
              onClick={() => void patchFailover({ strategy: s })}
              className={`text-left p-3 rounded border transition-colors ${
                f.strategy === s
                  ? 'border-cyan-400 bg-cyan-500/10'
                  : 'border-slate-800 bg-[#080A0D] hover:border-slate-600'
              }`}
            >
              <div className={`font-semibold ${f.strategy === s ? 'text-cyan-200' : 'text-slate-200'}`}>
                {STRATEGY_LABELS[s].title}
              </div>
              <div className="text-[11px] text-slate-500 mt-0.5">{STRATEGY_LABELS[s].hint}</div>
            </button>
          ))}
        </div>

        <div className="grid grid-cols-1 md:grid-cols-3 gap-5 pt-2 border-t border-slate-800/80">
          <div className="space-y-1.5">
            <div className="flex justify-between">
              <span className="text-slate-300">Max Retries Per Request</span>
              <span className="font-mono-tabular text-cyan-300">{f.maxRetries}</span>
            </div>
            <input
              type="range"
              min={1}
              max={10}
              value={f.maxRetries}
              onChange={(e) => void patchFailover({ maxRetries: Number(e.target.value) })}
              className="w-full accent-cyan-400"
            />
          </div>

          <div className="space-y-1.5">
            <div className="flex justify-between">
              <span className="text-slate-300">Request Timeout</span>
              <span className="font-mono-tabular text-cyan-300">{f.timeoutSec}s</span>
            </div>
            <input
              type="range"
              min={10}
              max={120}
              step={5}
              value={f.timeoutSec}
              onChange={(e) => void patchFailover({ timeoutSec: Number(e.target.value) })}
              className="w-full accent-cyan-400"
            />
          </div>

          <div className="space-y-1.5">
            <div className="flex justify-between">
              <span className="text-slate-300">Rate-Limit (429) Cooldown</span>
              <span className="font-mono-tabular text-amber-300">{f.rateLimitCooldownSec}s</span>
            </div>
            <input
              type="range"
              min={10}
              max={900}
              step={10}
              value={f.rateLimitCooldownSec}
              onChange={(e) => void patchFailover({ rateLimitCooldownSec: Number(e.target.value) })}
              className="w-full accent-amber-400"
            />
          </div>

          <div className="space-y-1.5">
            <div className="flex justify-between">
              <span className="text-slate-300">Server Error (5xx) Cooldown</span>
              <span className="font-mono-tabular text-amber-300">{f.serverErrorCooldownSec}s</span>
            </div>
            <input
              type="range"
              min={5}
              max={300}
              step={5}
              value={f.serverErrorCooldownSec}
              onChange={(e) => void patchFailover({ serverErrorCooldownSec: Number(e.target.value) })}
              className="w-full accent-amber-400"
            />
          </div>

          <div className="space-y-1.5 md:col-span-2">
            <div className="flex flex-wrap items-center justify-between gap-2">
              <span className="text-slate-300">Daily Quota Exhaustion Cooldown</span>
              <select
                value={f.dailyQuotaMode}
                onChange={(e) =>
                  void patchFailover({ dailyQuotaMode: e.target.value as DailyQuotaCooldownMode })
                }
                className="rounded border border-slate-700 bg-[#080A0D] px-2 py-1 text-[11px] text-slate-100"
              >
                <option value="midnight_local">Reset at Midnight Local</option>
                <option value="hours">Custom Hours Cooldown</option>
              </select>
            </div>
            {f.dailyQuotaMode === 'hours' && (
              <div className="flex items-center gap-3 pt-1">
                <input
                  type="range"
                  min={1}
                  max={24}
                  value={f.dailyQuotaCooldownHours}
                  onChange={(e) =>
                    void patchFailover({ dailyQuotaCooldownHours: Number(e.target.value) })
                  }
                  className="flex-1 accent-amber-400"
                />
                <span className="font-mono-tabular text-amber-300 w-10 text-right">
                  {f.dailyQuotaCooldownHours}h
                </span>
              </div>
            )}
          </div>
        </div>

        <div className="flex flex-wrap items-center gap-6 pt-3 border-t border-slate-800/80">
          <label className="inline-flex items-center gap-2 text-slate-200 cursor-pointer">
            <input
              type="checkbox"
              checked={f.autoFallback}
              onChange={(e) => void patchFailover({ autoFallback: e.target.checked })}
              className="accent-cyan-400"
            />
            Auto-Fallback on failure
          </label>
          <label className="inline-flex items-center gap-2 text-slate-200 cursor-pointer">
            <input
              type="checkbox"
              checked={f.stickySession}
              onChange={(e) => void patchFailover({ stickySession: e.target.checked })}
              className="accent-cyan-400"
            />
            Sticky Session (hold backup key per thread)
          </label>
          <label className="inline-flex items-center gap-2 text-slate-200 cursor-pointer">
            <input
              type="checkbox"
              checked={f.autoSwitchNotifications}
              onChange={(e) => void patchFailover({ autoSwitchNotifications: e.target.checked })}
              className="accent-cyan-400"
            />
            Auto-Switch Notifications
          </label>
        </div>
      </div>

      {/* Add Key Bar & Dynamic List */}
      <div className="space-y-3">
        <div className="flex flex-wrap items-center justify-between gap-2">
          <div className="text-xs font-mono-tabular text-slate-400">
            {config.keys.length} key{config.keys.length === 1 ? '' : 's'} configured (expand any row for RPM cap, cooldown override &amp; telemetry)
          </div>
          <button
            type="button"
            onClick={() => setShowAddForm((v) => !v)}
            className="inline-flex items-center gap-1.5 px-3 py-1.5 rounded bg-amber-500 hover:bg-amber-400 text-xs font-semibold text-slate-950"
          >
            <Plus className="w-3.5 h-3.5" />
            Add API Key
          </button>
        </div>

        {showAddForm && (
          <div className="rounded-md border border-cyan-500/40 bg-[#0D1117] p-4 space-y-3 text-xs">
            <div className="grid grid-cols-1 md:grid-cols-12 gap-3">
              <div className="md:col-span-3">
                <label className="block text-[11px] text-slate-400 mb-1">Provider</label>
                <select
                  value={addProvider}
                  onChange={(e) => {
                    const nextProv = e.target.value as AiProviderId;
                    setAddProvider(nextProv);
                    setAddModel(config.providerMeta[nextProv].suggestedModels[0] || '');
                    setAddBaseUrl(
                      nextProv === 'gemini' ? '' : config.providerMeta[nextProv].defaultBaseUrl || ''
                    );
                  }}
                  className="w-full rounded border border-slate-700 bg-[#080A0D] px-2.5 py-1.5 text-xs text-slate-100"
                >
                  {PROVIDER_ORDER.map((id) => (
                    <option key={id} value={id}>
                      {config.providerMeta[id].label}
                    </option>
                  ))}
                </select>
              </div>
              <div className="md:col-span-3">
                <label className="block text-[11px] text-slate-400 mb-1">Label</label>
                <input
                  value={addLabel}
                  onChange={(e) => setAddLabel(e.target.value)}
                  placeholder="Primary / Backup #2"
                  className="w-full rounded border border-slate-700 bg-[#080A0D] px-2.5 py-1.5 text-xs text-slate-100"
                />
              </div>
              <div className="md:col-span-6">
                <label className="block text-[11px] text-slate-400 mb-1">
                  API Key {addUseKeygate ? '(optional — blank uses Keygate)' : ''}
                </label>
                <input
                  type="password"
                  autoComplete="off"
                  value={addKey}
                  onChange={(e) => setAddKey(e.target.value)}
                  placeholder={addUseKeygate ? 'Blank to use Keygate master key' : 'Paste API key (optional for Keygate / local Ollama)'}
                  className="w-full rounded border border-slate-700 bg-[#080A0D] px-2.5 py-1.5 text-xs font-mono-tabular text-slate-100"
                />
              </div>
              <div className="md:col-span-4">
                <label className="block text-[11px] text-slate-400 mb-1">Model ID</label>
                <input
                  list={`add-models-${addProvider}`}
                  value={addModel}
                  onChange={(e) => setAddModel(e.target.value)}
                  placeholder={config.providerMeta[addProvider].suggestedModels[0] || 'model-id'}
                  className="w-full rounded border border-slate-700 bg-[#080A0D] px-2.5 py-1.5 text-xs font-mono-tabular text-slate-100"
                />
                <datalist id={`add-models-${addProvider}`}>
                  {config.providerMeta[addProvider].suggestedModels.map((m) => (
                    <option key={m} value={m} />
                  ))}
                </datalist>
              </div>
              <div className="md:col-span-5">
                <label className="block text-[11px] text-slate-400 mb-1">
                  Base URL / Endpoint {addProvider === 'gemini' ? '(blank = native SDK, URL = OpenAI-compat/Keygate)' : '(custom / Keygate override)'}
                </label>
                <input
                  value={addBaseUrl}
                  onChange={(e) => setAddBaseUrl(e.target.value)}
                  placeholder={
                    addProvider === 'gemini'
                      ? 'http://62.171.135.244:7000 (leave blank for native SDK)'
                      : config.providerMeta[addProvider].defaultBaseUrl || 'https://...'
                  }
                  className="w-full rounded border border-slate-700 bg-[#080A0D] px-2.5 py-1.5 text-xs font-mono-tabular text-slate-100"
                />
              </div>
              <div className="md:col-span-1">
                <label className="block text-[11px] text-slate-400 mb-1">CD (s)</label>
                <input
                  type="number"
                  min={0}
                  value={addCooldown}
                  onChange={(e) => setAddCooldown(e.target.value)}
                  placeholder="auto"
                  className="w-full rounded border border-slate-700 bg-[#080A0D] px-2 py-1.5 text-xs font-mono-tabular text-slate-100"
                />
              </div>
              <div className="md:col-span-1">
                <label className="block text-[11px] text-slate-400 mb-1">RPM</label>
                <input
                  type="number"
                  min={1}
                  value={addRpm}
                  onChange={(e) => setAddRpm(e.target.value)}
                  placeholder="—"
                  className="w-full rounded border border-slate-700 bg-[#080A0D] px-2 py-1.5 text-xs font-mono-tabular text-slate-100"
                />
              </div>
              <div className="md:col-span-1">
                <label className="block text-[11px] text-slate-400 mb-1">Daily</label>
                <input
                  type="number"
                  min={1}
                  value={addDailyLimit}
                  onChange={(e) => setAddDailyLimit(e.target.value)}
                  placeholder="—"
                  className="w-full rounded border border-slate-700 bg-[#080A0D] px-2 py-1.5 text-xs font-mono-tabular text-slate-100"
                />
              </div>
              <div className="md:col-span-6">
                <label className="block text-[11px] text-slate-400 mb-1">Auth Header (optional)</label>
                <input
                  value={addAuthHeader}
                  onChange={(e) => setAddAuthHeader(e.target.value)}
                  placeholder="Authorization / x-api-key (blank = default)"
                  className="w-full rounded border border-slate-700 bg-[#080A0D] px-2.5 py-1.5 text-xs font-mono-tabular text-slate-100"
                />
              </div>
              <div className="md:col-span-6 flex items-end pb-1.5">
                <label className="inline-flex items-center gap-2 text-xs text-amber-200 cursor-pointer">
                  <input
                    type="checkbox"
                    checked={addUseKeygate}
                    onChange={(e) => setAddUseKeygate(e.target.checked)}
                    className="accent-amber-400"
                  />
                  Use Keygate master key (routes Gemini via OpenAI-compatible endpoint)
                </label>
              </div>
            </div>
            <div className="flex justify-end gap-2">
              <button
                type="button"
                onClick={() => setShowAddForm(false)}
                className="px-3 py-1.5 rounded text-xs text-slate-400 hover:text-slate-200"
              >
                Cancel
              </button>
              <button
                type="button"
                onClick={() => void handleAddKey()}
                className="px-3.5 py-1.5 rounded bg-amber-500 hover:bg-amber-400 text-xs font-semibold text-slate-950"
              >
                Save Key
              </button>
            </div>
          </div>
        )}

        <div className="divide-y divide-slate-800/80 rounded-md border border-slate-800 bg-[#0D1117]">
          {config.keys.map((k, idx) => {
            const expanded = Boolean(expandedIds[k.id]);
            const st = statusMeta(k);
            const cdActive = Boolean(k.cooldownUntil && k.cooldownUntil > nowMs);
            const revealed = revealedKeys[k.id];
            const draft = keyEdits[k.id];
            const storedOnlyCount = config.keys.filter((item) => !item.isEnvFallback).length;

            return (
              <div key={k.id} className="text-xs">
                <div className="px-3.5 py-3 flex flex-wrap items-center justify-between gap-2">
                  <div className="flex items-center gap-2 min-w-0">
                    {!k.isEnvFallback ? (
                      <div className="flex flex-col gap-0.5 shrink-0">
                        <button
                          type="button"
                          disabled={idx === 0}
                          onClick={() => void handleMoveKey(idx, -1)}
                          className="p-0.5 text-slate-500 hover:text-slate-200 disabled:opacity-25"
                          aria-label="Move key up"
                        >
                          <ArrowUp className="w-3 h-3" />
                        </button>
                        <button
                          type="button"
                          disabled={idx >= storedOnlyCount - 1}
                          onClick={() => void handleMoveKey(idx, 1)}
                          className="p-0.5 text-slate-500 hover:text-slate-200 disabled:opacity-25"
                          aria-label="Move key down"
                        >
                          <ArrowDown className="w-3 h-3" />
                        </button>
                      </div>
                    ) : (
                      <div className="w-4 shrink-0" />
                    )}

                    <button
                      type="button"
                      onClick={() => openExpand(k)}
                      className="p-1 text-slate-400 hover:text-slate-100 shrink-0"
                      aria-label="Toggle key details"
                    >
                      {expanded ? <ChevronDown className="w-3.5 h-3.5" /> : <ChevronRight className="w-3.5 h-3.5" />}
                    </button>

                    {!k.isEnvFallback && (
                      <input
                        type="checkbox"
                        checked={k.enabled}
                        onChange={() => void handleToggleKeyEnabled(k)}
                        className="accent-cyan-400 shrink-0"
                        aria-label={`Enable ${k.label}`}
                      />
                    )}

                    <div className="min-w-0">
                      <div className="flex flex-wrap items-center gap-2">
                        <span className="font-semibold text-slate-100">{k.label}</span>
                        <span className="font-mono-tabular text-[11px] text-cyan-300">
                          {config.providerMeta[k.provider]?.label || k.provider}
                        </span>
                        <span className="font-mono-tabular text-[11px] text-slate-500">
                          {k.model}
                        </span>
                        {k.useKeygate && (
                          <span className="font-mono-tabular text-[10px] text-amber-300">
                            · Keygate
                          </span>
                        )}
                        <span className={`font-mono-tabular text-[11px] ${st.cls}`}>
                          · {st.text}
                        </span>
                      </div>
                      <div className="font-mono-tabular text-[10px] text-slate-500 mt-0.5 flex flex-wrap items-center gap-3">
                        <span>{revealed ?? k.maskedKey}</span>
                        <span>Latency: {k.lastLatencyMs !== null ? `${k.lastLatencyMs}ms` : '—'}</span>
                        <span>Today: {k.requestsToday} req / {k.errorsToday} err</span>
                        {k.maxRpm !== null && <span>Cap: {k.maxRpm} RPM</span>}
                        {k.dailyLimit !== null && <span>Limit: {k.dailyLimit}/day</span>}
                      </div>
                    </div>
                  </div>

                  <div className="flex items-center gap-1.5 shrink-0">
                    <button
                      type="button"
                      onClick={() => void handleRevealToggle(k.id)}
                      className="p-1.5 rounded border border-slate-800 hover:border-slate-600 text-slate-400 hover:text-slate-100"
                      title={revealed ? 'Hide key' : 'Reveal key'}
                      aria-label={revealed ? 'Hide key' : 'Reveal key'}
                    >
                      {revealed ? <EyeOff className="w-3.5 h-3.5" /> : <Eye className="w-3.5 h-3.5" />}
                    </button>
                    {cdActive && (
                      <button
                        type="button"
                        onClick={() => void handleClearCooldown(k.id)}
                        className="px-2 py-1 rounded border border-amber-500/40 text-[11px] text-amber-200 hover:bg-amber-500/10 whitespace-nowrap"
                      >
                        Clear CD
                      </button>
                    )}
                    <button
                      type="button"
                      disabled={testingKeyId === k.id}
                      onClick={() => void handleTestKey(k.id)}
                      className="inline-flex items-center gap-1 px-2.5 py-1 rounded border border-slate-700 hover:border-cyan-400 text-[11px] text-cyan-200 disabled:opacity-50 whitespace-nowrap"
                    >
                      <Zap className="w-3 h-3" />
                      {testingKeyId === k.id ? 'Testing...' : 'Test'}
                    </button>
                    {!k.isEnvFallback && (
                      <button
                        type="button"
                        onClick={() => void handleDeleteKey(k.id)}
                        className="p-1.5 rounded text-slate-500 hover:text-red-400"
                        aria-label={`Delete ${k.label}`}
                      >
                        <Trash2 className="w-3.5 h-3.5" />
                      </button>
                    )}
                  </div>
                </div>

                {/* Expandable Advanced Row */}
                {expanded && (
                  <div className="px-5 py-3.5 border-t border-slate-800/70 bg-[#080A0D] space-y-3">
                    {k.lastError && (
                      <div className="text-[11px] font-mono-tabular text-red-300/90 break-all">
                        Last error: {k.lastError}
                      </div>
                    )}
                    {k.isEnvFallback ? (
                      <div className="text-[11px] text-slate-400">
                        This virtual entry comes from your server environment (<span className="font-mono-tabular text-slate-200">{config.providerMeta[k.provider]?.envVar}</span>). Click &ldquo;Add API Key&rdquo; above to configure per-key overrides, RPM caps, or backup keys.
                      </div>
                    ) : draft ? (
                      <div className="space-y-3">
                        <div className="grid grid-cols-1 md:grid-cols-12 gap-2.5">
                          <div className="md:col-span-3">
                            <label className="block text-[10px] text-slate-500 mb-1">Label</label>
                            <input
                              value={draft.label}
                              onChange={(e) =>
                                setKeyEdits((prev) => ({
                                  ...prev,
                                  [k.id]: { ...draft, label: e.target.value },
                                }))
                              }
                              className="w-full rounded border border-slate-700 bg-[#0D1117] px-2.5 py-1.5 text-xs text-slate-100"
                            />
                          </div>
                          <div className="md:col-span-3">
                            <label className="block text-[10px] text-slate-500 mb-1">Model ID</label>
                            <input
                              value={draft.model}
                              onChange={(e) =>
                                setKeyEdits((prev) => ({
                                  ...prev,
                                  [k.id]: { ...draft, model: e.target.value },
                                }))
                              }
                              className="w-full rounded border border-slate-700 bg-[#0D1117] px-2.5 py-1.5 text-xs font-mono-tabular text-slate-100"
                            />
                          </div>
                          <div className="md:col-span-3">
                            <label className="block text-[10px] text-slate-500 mb-1">
                              Base URL {k.provider === 'gemini' ? '(blank = SDK, URL = compat)' : ''}
                            </label>
                            <input
                              value={draft.baseUrl}
                              onChange={(e) =>
                                setKeyEdits((prev) => ({
                                  ...prev,
                                  [k.id]: { ...draft, baseUrl: e.target.value },
                                }))
                              }
                              placeholder={
                                k.provider === 'gemini'
                                  ? 'http://62.171.135.244:7000'
                                  : config.providerMeta[k.provider]?.defaultBaseUrl || 'https://...'
                              }
                              className="w-full rounded border border-slate-700 bg-[#0D1117] px-2.5 py-1.5 text-xs font-mono-tabular text-slate-100"
                            />
                          </div>
                          <div className="md:col-span-3">
                            <label className="block text-[10px] text-slate-500 mb-1">Replace API Key</label>
                            <input
                              type="password"
                              autoComplete="off"
                              value={draft.newApiKey}
                              onChange={(e) =>
                                setKeyEdits((prev) => ({
                                  ...prev,
                                  [k.id]: { ...draft, newApiKey: e.target.value },
                                }))
                              }
                              placeholder="Leave blank to keep"
                              className="w-full rounded border border-slate-700 bg-[#0D1117] px-2.5 py-1.5 text-xs font-mono-tabular text-slate-100"
                            />
                          </div>
                        </div>

                        <div className="grid grid-cols-1 md:grid-cols-12 gap-2.5 items-end">
                          <div className="md:col-span-4">
                            <label className="block text-[10px] text-slate-500 mb-1">
                              Cooldown Override (sec, blank = global)
                            </label>
                            <input
                              type="number"
                              min={0}
                              value={draft.cooldownOverrideSec}
                              onChange={(e) =>
                                setKeyEdits((prev) => ({
                                  ...prev,
                                  [k.id]: { ...draft, cooldownOverrideSec: e.target.value },
                                }))
                              }
                              placeholder={`${config.failover.rateLimitCooldownSec}`}
                              className="w-full rounded border border-slate-700 bg-[#0D1117] px-2.5 py-1.5 text-xs font-mono-tabular text-slate-100"
                            />
                          </div>
                          <div className="md:col-span-4">
                            <label className="block text-[10px] text-slate-500 mb-1">Max RPM Throttle</label>
                            <input
                              type="number"
                              min={1}
                              value={draft.maxRpm}
                              onChange={(e) =>
                                setKeyEdits((prev) => ({
                                  ...prev,
                                  [k.id]: { ...draft, maxRpm: e.target.value },
                                }))
                              }
                              placeholder="Unlimited"
                              className="w-full rounded border border-slate-700 bg-[#0D1117] px-2.5 py-1.5 text-xs font-mono-tabular text-slate-100"
                            />
                          </div>
                          <div className="md:col-span-4">
                            <label className="block text-[10px] text-slate-500 mb-1">Daily Request Soft Cap</label>
                            <input
                              type="number"
                              min={1}
                              value={draft.dailyLimit}
                              onChange={(e) =>
                                setKeyEdits((prev) => ({
                                  ...prev,
                                  [k.id]: { ...draft, dailyLimit: e.target.value },
                                }))
                              }
                              placeholder="Unlimited"
                              className="w-full rounded border border-slate-700 bg-[#0D1117] px-2.5 py-1.5 text-xs font-mono-tabular text-slate-100"
                            />
                          </div>
                        </div>
                        <div className="grid grid-cols-1 md:grid-cols-12 gap-2.5 items-end">
                          <div className="md:col-span-4">
                            <label className="block text-[10px] text-slate-500 mb-1">Auth Header Override</label>
                            <input
                              value={draft.authHeader}
                              onChange={(e) =>
                                setKeyEdits((prev) => ({
                                  ...prev,
                                  [k.id]: { ...draft, authHeader: e.target.value },
                                }))
                              }
                              placeholder="Authorization / x-api-key"
                              className="w-full rounded border border-slate-700 bg-[#0D1117] px-2.5 py-1.5 text-xs font-mono-tabular text-slate-100"
                            />
                          </div>
                          <div className="md:col-span-5 pb-1.5">
                            <label className="inline-flex items-center gap-2 text-xs text-amber-200 cursor-pointer">
                              <input
                                type="checkbox"
                                checked={draft.useKeygate}
                                onChange={(e) =>
                                  setKeyEdits((prev) => ({
                                    ...prev,
                                    [k.id]: { ...draft, useKeygate: e.target.checked },
                                  }))
                                }
                                className="accent-amber-400"
                              />
                              Use Keygate master key
                            </label>
                          </div>
                          <div className="md:col-span-3 flex justify-end gap-2">
                            <button
                              type="button"
                              onClick={() => void handleSaveKeyEdit(k.id)}
                              className="px-3 py-1.5 rounded bg-cyan-500/20 border border-cyan-400/60 hover:bg-cyan-500/30 text-xs font-semibold text-cyan-200"
                            >
                              Save Changes
                            </button>
                          </div>
                        </div>
                      </div>
                    ) : null}
                  </div>
                )}
              </div>
            );
          })}
        </div>
      </div>
    </section>
  );
}
