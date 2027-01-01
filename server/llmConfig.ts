import crypto from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';
import type {
  AiProviderId,
  BrowserSettings,
  BrowserUserAgentMode,
  DailyQuotaCooldownMode,
  LlmApiKeyPublic,
  LlmConfigPublic,
  LlmFailoverSettings,
  LlmGenerationParams,
  LlmKeyHealthStatus,
  LlmLiveStatus,
  LlmSwitchEvent,
  RoutingStrategy,
} from '../src/types';
import { getEffectiveGatewayKey, loadGatewayConfig } from './gatewayConfig';

export const LLM_CONFIG_PATH = path.resolve(process.env.LLM_CONFIG_PATH || './data/llm_failover.json');

export const LLM_PROVIDERS: AiProviderId[] = [
  'gemini',
  'groq',
  'openrouter',
  'deepseek',
  'nanogpt',
  'custom',
];

export const LLM_PROVIDER_META: Record<
  AiProviderId,
  {
    label: string;
    defaultBaseUrl: string;
    defaultModel: string;
    envVar: string;
    suggestedModels: string[];
  }
> = {
  gemini: {
    label: 'Gemini',
    defaultBaseUrl: 'Google AI API (server SDK)',
    defaultModel: 'gemini-helium',
    envVar: 'GEMINI_API_KEY',
    suggestedModels: ['gemini-helium', 'gemini-4-hydrogen', 'gemini-3.5-flash-lite'],
  },
  groq: {
    label: 'Groq',
    defaultBaseUrl: 'https://api.groq.com/openai/v1',
    defaultModel: 'llama-3.3-70b-versatile',
    envVar: 'GROQ_API_KEY',
    suggestedModels: ['llama-3.3-70b-versatile', 'llama-3.1-8b-instant', 'deepseek-r1-distill-llama-70b'],
  },
  openrouter: {
    label: 'OpenRouter',
    defaultBaseUrl: 'https://openrouter.ai/api/v1',
    defaultModel: 'deepseek/deepseek-chat-v3-0324:free',
    envVar: 'OPENROUTER_API_KEY',
    suggestedModels: [
      'deepseek/deepseek-chat-v3-0324:free',
      'meta-llama/llama-3.3-70b-instruct:free',
      'google/gemini-2.0-flash-exp:free',
      'anthropic/claude-3.5-sonnet',
    ],
  },
  deepseek: {
    label: 'DeepSeek',
    defaultBaseUrl: 'https://api.deepseek.com',
    defaultModel: 'deepseek-chat',
    envVar: 'DEEPSEEK_API_KEY',
    suggestedModels: ['deepseek-chat', 'deepseek-reasoner'],
  },
  nanogpt: {
    label: 'NanoGPT',
    defaultBaseUrl: 'https://nano-gpt.com/api/v1',
    defaultModel: 'deepseek-chat',
    envVar: 'NANOGPT_API_KEY',
    suggestedModels: ['deepseek-chat', 'deepseek-r1', 'chatgpt-4o-latest', 'claude-3-5-sonnet-20241022'],
  },
  custom: {
    label: 'Custom OpenAI-Compatible',
    defaultBaseUrl: '',
    defaultModel: '',
    envVar: 'CUSTOM_AI_API_KEY + CUSTOM_AI_BASE_URL',
    suggestedModels: ['llama3.1:70b', 'qwen2.5:32b', 'mistral-large'],
  },
};

export interface StoredLlmKey {
  id: string;
  provider: AiProviderId;
  label: string;
  apiKey: string;
  model: string;
  baseUrl: string;
  useKeygate?: boolean;
  authHeader?: string;
  enabled: boolean;
  priority: number;
  cooldownOverrideSec: number | null;
  maxRpm: number | null;
  dailyLimit: number | null;
  status: LlmKeyHealthStatus;
  lastError?: string;
  lastLatencyMs: number | null;
  lastTestedAt?: string;
  cooldownUntil: number | null;
  requestsToday: number;
  errorsToday: number;
  usageDate: string;
  isEnvFallback?: boolean;
}

export interface StoredLlmConfig {
  failover: LlmFailoverSettings;
  tuning: LlmGenerationParams;
  browser: BrowserSettings;
  keys: StoredLlmKey[];
}

export const DEFAULT_TUNING: LlmGenerationParams = {
  temperature: 0.4,
  maxOutputTokens: 2048,
  topP: 0.95,
  streamResponses: false,
  systemPromptOverride: '',
};

export const DEFAULT_FAILOVER: LlmFailoverSettings = {
  strategy: 'strict_priority',
  autoFallback: true,
  maxRetries: 4,
  timeoutSec: 45,
  rateLimitCooldownSec: 60,
  dailyQuotaMode: 'midnight_local',
  dailyQuotaCooldownHours: 12,
  serverErrorCooldownSec: 20,
  stickySession: true,
  autoSwitchNotifications: true,
  pinnedKeyId: null,
};

export const DEFAULT_BROWSER_SETTINGS: BrowserSettings = {
  homeUrl: 'https://en.wikipedia.org/wiki/Main_Page',
  maxContextChars: 18000,
  includeYoutubeTimestamps: true,
  userAgentMode: 'desktop_chrome',
};

function todayLocalKey(): string {
  const d = new Date();
  const y = d.getFullYear();
  const m = String(d.getMonth() + 1).padStart(2, '0');
  const day = String(d.getDate()).padStart(2, '0');
  return `${y}-${m}-${day}`;
}

function getEnvKey(provider: AiProviderId): string | null {
  if (provider === 'gemini') {
    const k = process.env.GEMINI_API_KEY?.trim();
    return k && k !== 'MY_GEMINI_API_KEY' ? k : null;
  }
  if (provider === 'groq') return process.env.GROQ_API_KEY?.trim() || null;
  if (provider === 'openrouter') return process.env.OPENROUTER_API_KEY?.trim() || null;
  if (provider === 'deepseek') return process.env.DEEPSEEK_API_KEY?.trim() || null;
  if (provider === 'nanogpt') return process.env.NANOGPT_API_KEY?.trim() || null;
  return process.env.CUSTOM_AI_API_KEY?.trim() || null;
}

function getEnvBaseUrl(provider: AiProviderId): string {
  if (provider === 'groq') return process.env.GROQ_BASE_URL?.trim() || LLM_PROVIDER_META.groq.defaultBaseUrl;
  if (provider === 'openrouter')
    return process.env.OPENROUTER_BASE_URL?.trim() || LLM_PROVIDER_META.openrouter.defaultBaseUrl;
  if (provider === 'deepseek') return process.env.DEEPSEEK_BASE_URL?.trim() || LLM_PROVIDER_META.deepseek.defaultBaseUrl;
  if (provider === 'nanogpt') return process.env.NANOGPT_BASE_URL?.trim() || LLM_PROVIDER_META.nanogpt.defaultBaseUrl;
  if (provider === 'custom') return process.env.CUSTOM_AI_BASE_URL?.trim() || '';
  return '';
}

function maskKey(raw: string): string {
  const t = raw.trim();
  if (!t) return '(empty)';
  if (t.length <= 8) return `••••${t.slice(-2)}`;
  const dash = t.indexOf('-');
  const prefix = dash > 0 && dash <= 8 ? `${t.slice(0, dash + 1)}` : t.slice(0, 4);
  return `${prefix}••••${t.slice(-4)}`;
}

// Runtime sliding-window RPM & round-robin / sticky session state
const rpmBuckets = new Map<string, number[]>();
const stickyBySession = new Map<string, string>();
let roundRobinCursor = 0;
let lastSwitchEvent: LlmSwitchEvent | null = null;
const envKeyTelemetry = new Map<
  string,
  {
    status: LlmKeyHealthStatus;
    lastError?: string;
    lastLatencyMs: number | null;
    lastTestedAt?: string;
    cooldownUntil: number | null;
    requestsToday: number;
    errorsToday: number;
    usageDate: string;
  }
>();

function getDefaultConfig(): StoredLlmConfig {
  return {
    failover: { ...DEFAULT_FAILOVER },
    tuning: { ...DEFAULT_TUNING },
    browser: { ...DEFAULT_BROWSER_SETTINGS },
    keys: [],
  };
}

function clampNum(v: unknown, min: number, max: number, fallback: number): number {
  const n = Number(v);
  if (!Number.isFinite(n)) return fallback;
  return Math.max(min, Math.min(max, n));
}

function normalizeUrl(raw: unknown): string {
  if (typeof raw !== 'string') return '';
  const t = raw.trim();
  if (!t) return '';
  try {
    const u = new URL(t);
    if (u.protocol === 'http:' || u.protocol === 'https:') {
      return t.replace(/\/+$/, '');
    }
    return '';
  } catch {
    return '';
  }
}

export function loadLlmConfig(): StoredLlmConfig {
  const defaults = getDefaultConfig();
  if (!fs.existsSync(LLM_CONFIG_PATH)) return defaults;
  try {
    const raw = JSON.parse(fs.readFileSync(LLM_CONFIG_PATH, 'utf8')) as Partial<StoredLlmConfig>;
    const today = todayLocalKey();
    const validStrategies: RoutingStrategy[] = ['strict_priority', 'round_robin', 'random_healthy'];
    const validDailyModes: DailyQuotaCooldownMode[] = ['hours', 'midnight_local'];
    const validUaModes: BrowserUserAgentMode[] = [
      'default',
      'desktop_chrome',
      'minimal_reader',
      'mobile_safari',
    ];

    const failover: LlmFailoverSettings = {
      strategy:
        raw.failover?.strategy && validStrategies.includes(raw.failover.strategy)
          ? raw.failover.strategy
          : defaults.failover.strategy,
      autoFallback:
        typeof raw.failover?.autoFallback === 'boolean'
          ? raw.failover.autoFallback
          : defaults.failover.autoFallback,
      maxRetries: Math.round(clampNum(raw.failover?.maxRetries, 1, 10, defaults.failover.maxRetries)),
      timeoutSec: Math.round(clampNum(raw.failover?.timeoutSec, 10, 120, defaults.failover.timeoutSec)),
      rateLimitCooldownSec: Math.round(
        clampNum(raw.failover?.rateLimitCooldownSec, 5, 3600, defaults.failover.rateLimitCooldownSec)
      ),
      dailyQuotaMode:
        raw.failover?.dailyQuotaMode && validDailyModes.includes(raw.failover.dailyQuotaMode)
          ? raw.failover.dailyQuotaMode
          : defaults.failover.dailyQuotaMode,
      dailyQuotaCooldownHours: Math.round(
        clampNum(raw.failover?.dailyQuotaCooldownHours, 1, 72, defaults.failover.dailyQuotaCooldownHours)
      ),
      serverErrorCooldownSec: Math.round(
        clampNum(raw.failover?.serverErrorCooldownSec, 5, 600, defaults.failover.serverErrorCooldownSec)
      ),
      stickySession:
        typeof raw.failover?.stickySession === 'boolean'
          ? raw.failover.stickySession
          : defaults.failover.stickySession,
      autoSwitchNotifications:
        typeof raw.failover?.autoSwitchNotifications === 'boolean'
          ? raw.failover.autoSwitchNotifications
          : defaults.failover.autoSwitchNotifications,
      pinnedKeyId: typeof raw.failover?.pinnedKeyId === 'string' ? raw.failover.pinnedKeyId : null,
    };

    const tuning: LlmGenerationParams = {
      temperature: Number(clampNum(raw.tuning?.temperature, 0, 2, defaults.tuning.temperature).toFixed(2)),
      maxOutputTokens: Math.round(
        clampNum(raw.tuning?.maxOutputTokens, 128, 32768, defaults.tuning.maxOutputTokens)
      ),
      topP: Number(clampNum(raw.tuning?.topP, 0.05, 1, defaults.tuning.topP).toFixed(2)),
      streamResponses:
        typeof raw.tuning?.streamResponses === 'boolean'
          ? raw.tuning.streamResponses
          : defaults.tuning.streamResponses,
      systemPromptOverride: String(raw.tuning?.systemPromptOverride ?? '').slice(0, 4000),
    };

    const browser: BrowserSettings = {
      homeUrl: normalizeUrl(raw.browser?.homeUrl) || defaults.browser.homeUrl,
      maxContextChars: Math.round(
        clampNum(raw.browser?.maxContextChars, 1000, 100000, defaults.browser.maxContextChars)
      ),
      includeYoutubeTimestamps:
        typeof raw.browser?.includeYoutubeTimestamps === 'boolean'
          ? raw.browser.includeYoutubeTimestamps
          : defaults.browser.includeYoutubeTimestamps,
      userAgentMode:
        raw.browser?.userAgentMode && validUaModes.includes(raw.browser.userAgentMode)
          ? raw.browser.userAgentMode
          : defaults.browser.userAgentMode,
    };

    const keys: StoredLlmKey[] = Array.isArray(raw.keys)
      ? raw.keys
          .filter((k) => k && typeof k.id === 'string' && LLM_PROVIDERS.includes(k.provider))
          .map((k, idx) => {
            const rollover = k.usageDate !== today;
            const cooldownUntil =
              typeof k.cooldownUntil === 'number' && k.cooldownUntil > Date.now()
                ? k.cooldownUntil
                : null;
            return {
              id: k.id,
              provider: k.provider,
              label: String(k.label || `${LLM_PROVIDER_META[k.provider].label} Key ${idx + 1}`).slice(0, 64),
              apiKey: String(k.apiKey || ''),
              model: String(k.model || LLM_PROVIDER_META[k.provider].defaultModel).trim(),
              baseUrl: normalizeUrl(k.baseUrl) || (k.provider === 'gemini' ? '' : LLM_PROVIDER_META[k.provider].defaultBaseUrl),
              useKeygate: Boolean(k.useKeygate),
              authHeader: typeof k.authHeader === 'string' ? k.authHeader.trim().slice(0, 80) : '',
              enabled: typeof k.enabled === 'boolean' ? k.enabled : true,
              priority: Number.isFinite(Number(k.priority)) ? Number(k.priority) : idx,
              cooldownOverrideSec:
                k.cooldownOverrideSec !== null &&
                k.cooldownOverrideSec !== undefined &&
                Number.isFinite(Number(k.cooldownOverrideSec)) &&
                Number(k.cooldownOverrideSec) > 0
                  ? Math.round(clampNum(k.cooldownOverrideSec, 5, 86400, 60))
                  : null,
              maxRpm:
                k.maxRpm !== null &&
                k.maxRpm !== undefined &&
                Number.isFinite(Number(k.maxRpm)) &&
                Number(k.maxRpm) > 0
                  ? Math.round(clampNum(k.maxRpm, 1, 6000, 60))
                  : null,
              dailyLimit:
                k.dailyLimit !== null &&
                k.dailyLimit !== undefined &&
                Number.isFinite(Number(k.dailyLimit)) &&
                Number(k.dailyLimit) > 0
                  ? Math.round(clampNum(k.dailyLimit, 1, 1000000, 1000))
                  : null,
              status: k.status || 'untested',
              lastError: typeof k.lastError === 'string' ? k.lastError : undefined,
              lastLatencyMs:
                typeof k.lastLatencyMs === 'number' && Number.isFinite(k.lastLatencyMs)
                  ? k.lastLatencyMs
                  : null,
              lastTestedAt: typeof k.lastTestedAt === 'string' ? k.lastTestedAt : undefined,
              cooldownUntil,
              requestsToday: rollover ? 0 : Math.max(0, Number(k.requestsToday || 0)),
              errorsToday: rollover ? 0 : Math.max(0, Number(k.errorsToday || 0)),
              usageDate: today,
            };
          })
          .sort((a, b) => a.priority - b.priority)
      : [];

    return { failover, tuning, browser, keys };
  } catch {
    return defaults;
  }
}

export function saveLlmConfig(cfg: StoredLlmConfig): void {
  fs.mkdirSync(path.dirname(LLM_CONFIG_PATH), { recursive: true });
  const tmpPath = `${LLM_CONFIG_PATH}.${crypto.randomUUID()}.tmp`;
  fs.writeFileSync(tmpPath, JSON.stringify(cfg, null, 2), { mode: 0o600, encoding: 'utf8' });
  fs.renameSync(tmpPath, LLM_CONFIG_PATH);
  try {
    fs.chmodSync(LLM_CONFIG_PATH, 0o600);
  } catch {
    // Ignore unsupported chmod filesystems
  }
}

function getEffectiveStatus(k: StoredLlmKey): LlmKeyHealthStatus {
  if (!k.enabled) return 'disabled';
  if (k.cooldownUntil && k.cooldownUntil > Date.now()) return 'cooldown';
  if (k.dailyLimit && k.requestsToday >= k.dailyLimit) return 'quota_cap';
  if (k.status === 'cooldown' && (!k.cooldownUntil || k.cooldownUntil <= Date.now())) {
    return 'active';
  }
  return k.status || 'untested';
}

export function getAllRuntimeKeys(cfg: StoredLlmConfig): StoredLlmKey[] {
  const list = [...cfg.keys].sort((a, b) => a.priority - b.priority);
  const today = todayLocalKey();

  // Add automatic virtual env fallback entries for any provider with an env var set
  for (const prov of LLM_PROVIDERS) {
    const envKey = getEnvKey(prov);
    if (!envKey) continue;
    const alreadyPresent = list.some((k) => k.provider === prov && k.apiKey === envKey);
    if (alreadyPresent) continue;
    const id = `env-${prov}`;
    let t = envKeyTelemetry.get(id);
    if (!t || t.usageDate !== today) {
      t = {
        status: 'active',
        lastLatencyMs: null,
        cooldownUntil: null,
        requestsToday: 0,
        errorsToday: 0,
        usageDate: today,
      };
      envKeyTelemetry.set(id, t);
    }
    list.push({
      id,
      provider: prov,
      label: `${LLM_PROVIDER_META[prov].label} (.env)`,
      apiKey: envKey,
      model: LLM_PROVIDER_META[prov].defaultModel,
      baseUrl: getEnvBaseUrl(prov),
      enabled: true,
      priority: 1000 + LLM_PROVIDERS.indexOf(prov),
      cooldownOverrideSec: null,
      maxRpm: null,
      dailyLimit: null,
      status: t.status,
      lastError: t.lastError,
      lastLatencyMs: t.lastLatencyMs,
      lastTestedAt: t.lastTestedAt,
      cooldownUntil: t.cooldownUntil && t.cooldownUntil > Date.now() ? t.cooldownUntil : null,
      requestsToday: t.requestsToday,
      errorsToday: t.errorsToday,
      usageDate: today,
      isEnvFallback: true,
    });
  }
  return list;
}

function toPublicKey(k: StoredLlmKey, idx: number): LlmApiKeyPublic {
  return {
    id: k.id,
    provider: k.provider,
    label: k.label,
    maskedKey: maskKey(k.apiKey),
    hasKey: Boolean(k.apiKey.trim()),
    model: k.model,
    baseUrl: k.baseUrl,
    useKeygate: Boolean(k.useKeygate),
    authHeader: k.authHeader || '',
    enabled: k.enabled,
    priority: idx,
    cooldownOverrideSec: k.cooldownOverrideSec,
    maxRpm: k.maxRpm,
    dailyLimit: k.dailyLimit,
    status: getEffectiveStatus(k),
    lastError: k.lastError,
    lastLatencyMs: k.lastLatencyMs,
    lastTestedAt: k.lastTestedAt,
    cooldownUntil: k.cooldownUntil && k.cooldownUntil > Date.now() ? k.cooldownUntil : null,
    requestsToday: k.requestsToday,
    errorsToday: k.errorsToday,
    isEnvFallback: k.isEnvFallback,
  };
}

export function getPublicLlmConfig(): LlmConfigPublic {
  const cfg = loadLlmConfig();
  const providerMeta = {} as LlmConfigPublic['providerMeta'];
  for (const id of LLM_PROVIDERS) {
    providerMeta[id] = {
      label: LLM_PROVIDER_META[id].label,
      defaultBaseUrl: LLM_PROVIDER_META[id].defaultBaseUrl,
      envVar: LLM_PROVIDER_META[id].envVar,
      envConfigured:
        id === 'custom'
          ? Boolean(getEnvKey('custom') && getEnvBaseUrl('custom'))
          : Boolean(getEnvKey(id)),
      suggestedModels: LLM_PROVIDER_META[id].suggestedModels,
    };
  }
  const allKeys = getAllRuntimeKeys(cfg);
  return {
    configPath: LLM_CONFIG_PATH,
    failover: cfg.failover,
    tuning: cfg.tuning,
    browser: cfg.browser,
    keys: allKeys.map((k, idx) => toPublicKey(k, idx)),
    providerMeta,
    lastSwitchEvent,
  };
}

export function getLiveLlmStatus(): LlmLiveStatus {
  const cfg = loadLlmConfig();
  const all = getAllRuntimeKeys(cfg);
  const gw = loadGatewayConfig();
  const hasGwKey = Boolean(getEffectiveGatewayKey(gw));
  const enabled = all.filter(
    (k) =>
      k.enabled &&
      (k.provider === 'gemini' ||
        k.apiKey.trim() ||
        k.baseUrl.trim() ||
        (k.useKeygate && (gw.enabled || hasGwKey)))
  );
  const healthy = enabled.filter((k) => {
    const st = getEffectiveStatus(k);
    return st !== 'cooldown' && st !== 'disabled' && st !== 'auth_error' && st !== 'quota_cap';
  });

  const pinned = cfg.failover.pinnedKeyId
    ? enabled.find((k) => k.id === cfg.failover.pinnedKeyId) || null
    : null;
  const active = pinned || healthy[0] || enabled[0] || null;
  const healthyBackups = Math.max(
    0,
    healthy.filter((k) => !active || k.id !== active.id).length
  );

  return {
    activeKeyId: active?.id ?? null,
    activeProvider: active?.provider ?? null,
    activeKeyLabel: active?.label ?? 'No key active',
    activeModel: active?.model ?? '',
    healthyBackups,
    totalEnabled: enabled.length,
    strategy: cfg.failover.strategy,
    autoFallback: cfg.failover.autoFallback,
    pinnedKeyId: pinned?.id ?? null,
    availableKeys: enabled.map((k) => ({
      id: k.id,
      provider: k.provider,
      label: k.label,
      model: k.model,
      status: getEffectiveStatus(k),
      cooldownUntil: k.cooldownUntil && k.cooldownUntil > Date.now() ? k.cooldownUntil : null,
      isEnvFallback: k.isEnvFallback,
    })),
    lastSwitchEvent,
  };
}

export function checkKeyRpmAllowed(key: StoredLlmKey): boolean {
  if (!key.maxRpm || key.maxRpm <= 0) return true;
  const now = Date.now();
  const windowStart = now - 60_000;
  const recent = (rpmBuckets.get(key.id) || []).filter((ts) => ts > windowStart);
  rpmBuckets.set(key.id, recent);
  return recent.length < key.maxRpm;
}

export function recordKeyAttemptStart(keyId: string): void {
  const now = Date.now();
  const windowStart = now - 60_000;
  const recent = (rpmBuckets.get(keyId) || []).filter((ts) => ts > windowStart);
  recent.push(now);
  rpmBuckets.set(keyId, recent);
}

export function computeCooldownUntil(
  reason: 'rate_limit' | 'daily_quota' | 'server_error',
  key: StoredLlmKey,
  failover: LlmFailoverSettings
): number {
  const now = Date.now();
  if (reason === 'daily_quota') {
    if (failover.dailyQuotaMode === 'midnight_local') {
      const next = new Date();
      next.setHours(24, 0, 5, 0);
      return next.getTime();
    }
    return now + failover.dailyQuotaCooldownHours * 3600_000;
  }
  if (key.cooldownOverrideSec && key.cooldownOverrideSec > 0) {
    return now + key.cooldownOverrideSec * 1000;
  }
  if (reason === 'server_error') {
    return now + failover.serverErrorCooldownSec * 1000;
  }
  return now + failover.rateLimitCooldownSec * 1000;
}

export function recordKeyOutcome(
  keyId: string,
  outcome:
    | { ok: true; latencyMs: number }
    | {
        ok: false;
        latencyMs: number;
        kind: 'rate_limit' | 'daily_quota' | 'auth_error' | 'server_error' | 'error';
        error: string;
      }
): void {
  const cfg = loadLlmConfig();
  const today = todayLocalKey();

  if (keyId.startsWith('env-')) {
    const existing = envKeyTelemetry.get(keyId) || {
      status: 'active' as LlmKeyHealthStatus,
      lastLatencyMs: null,
      cooldownUntil: null,
      requestsToday: 0,
      errorsToday: 0,
      usageDate: today,
    };
    const fakeKey = getAllRuntimeKeys(cfg).find((k) => k.id === keyId);
    existing.usageDate = today;
    existing.requestsToday++;
    existing.lastLatencyMs = outcome.latencyMs;
    existing.lastTestedAt = new Date().toISOString();
    if (outcome.ok) {
      existing.status = 'active';
      existing.lastError = undefined;
      existing.cooldownUntil = null;
    } else {
      existing.errorsToday++;
      existing.lastError = outcome.error.slice(0, 180);
      if (outcome.kind === 'auth_error') {
        existing.status = 'auth_error';
      } else if (outcome.kind === 'rate_limit' || outcome.kind === 'daily_quota' || outcome.kind === 'server_error') {
        existing.status = 'cooldown';
        existing.cooldownUntil = fakeKey
          ? computeCooldownUntil(outcome.kind, fakeKey, cfg.failover)
          : Date.now() + cfg.failover.rateLimitCooldownSec * 1000;
      } else {
        existing.status = 'error';
      }
    }
    envKeyTelemetry.set(keyId, existing);
    return;
  }

  const target = cfg.keys.find((k) => k.id === keyId);
  if (!target) return;
  target.usageDate = today;
  target.requestsToday++;
  target.lastLatencyMs = outcome.latencyMs;
  target.lastTestedAt = new Date().toISOString();
  if (outcome.ok) {
    target.status = 'active';
    target.lastError = undefined;
    target.cooldownUntil = null;
  } else {
    target.errorsToday++;
    target.lastError = outcome.error.slice(0, 180);
    if (outcome.kind === 'auth_error') {
      target.status = 'auth_error';
    } else if (outcome.kind === 'rate_limit' || outcome.kind === 'daily_quota' || outcome.kind === 'server_error') {
      target.status = 'cooldown';
      target.cooldownUntil = computeCooldownUntil(outcome.kind, target, cfg.failover);
    } else {
      target.status = 'error';
    }
  }
  saveLlmConfig(cfg);
}

export function setLastSwitchEvent(event: LlmSwitchEvent): void {
  lastSwitchEvent = event;
}

export function setStickySessionKey(sessionId: string, keyId: string): void {
  if (sessionId) stickyBySession.set(sessionId, keyId);
}

export function pickCandidateKeys(options: {
  preferredProvider: AiProviderId;
  sessionId?: string;
}): { candidates: StoredLlmKey[]; failover: LlmFailoverSettings; tuning: LlmGenerationParams } {
  const cfg = loadLlmConfig();
  const gw = loadGatewayConfig();
  const hasGwKey = Boolean(getEffectiveGatewayKey(gw));
  const all = getAllRuntimeKeys(cfg).filter(
    (k) =>
      k.enabled &&
      (k.apiKey.trim().length > 0 ||
        Boolean(k.useKeygate && (gw.enabled || hasGwKey)) ||
        Boolean(gw.enabled && hasGwKey))
  );
  const now = Date.now();

  const isHealthy = (k: StoredLlmKey) => {
    if (k.cooldownUntil && k.cooldownUntil > now) return false;
    if (k.status === 'auth_error') return false;
    if (k.dailyLimit && k.requestsToday >= k.dailyLimit) return false;
    if (!checkKeyRpmAllowed(k)) return false;
    return true;
  };

  // Order within a pool using configured routing strategy
  const orderPool = (pool: StoredLlmKey[]): StoredLlmKey[] => {
    if (pool.length <= 1) return pool;
    if (cfg.failover.strategy === 'round_robin') {
      const start = roundRobinCursor % pool.length;
      roundRobinCursor++;
      return [...pool.slice(start), ...pool.slice(0, start)];
    }
    if (cfg.failover.strategy === 'random_healthy') {
      const copy = [...pool];
      for (let i = copy.length - 1; i > 0; i--) {
        const j = Math.floor(Math.random() * (i + 1));
        [copy[i], copy[j]] = [copy[j], copy[i]];
      }
      return copy;
    }
    return [...pool].sort((a, b) => a.priority - b.priority);
  };

  const healthyPreferred = orderPool(all.filter((k) => k.provider === options.preferredProvider && isHealthy(k)));
  const healthyOthers = cfg.failover.autoFallback
    ? orderPool(all.filter((k) => k.provider !== options.preferredProvider && isHealthy(k)))
    : [];

  let ordered: StoredLlmKey[] = [...healthyPreferred, ...healthyOthers];

  // Honor sticky session key first if healthy
  if (cfg.failover.stickySession && options.sessionId) {
    const stickyId = stickyBySession.get(options.sessionId);
    if (stickyId) {
      const found = ordered.find((k) => k.id === stickyId);
      if (found) {
        ordered = [found, ...ordered.filter((k) => k.id !== stickyId)];
      }
    }
  }

  // Honor manual pinned key from Live Status pill
  if (cfg.failover.pinnedKeyId) {
    const pinned = all.find((k) => k.id === cfg.failover.pinnedKeyId);
    if (pinned) {
      ordered = cfg.failover.autoFallback
        ? [pinned, ...ordered.filter((k) => k.id !== pinned.id)]
        : [pinned];
    }
  }

  // If no keys passed strict health/RPM filter, still fall back to preferred or enabled keys so user gets real error
  if (ordered.length === 0) {
    ordered = cfg.failover.autoFallback
      ? all.filter((k) => k.provider === options.preferredProvider).concat(all.filter((k) => k.provider !== options.preferredProvider))
      : all.filter((k) => k.provider === options.preferredProvider);
  }

  return {
    candidates: ordered.slice(0, Math.max(1, cfg.failover.maxRetries)),
    failover: cfg.failover,
    tuning: cfg.tuning,
  };
}

// ============================================================
// CRUD MUTATIONS
// ============================================================
export function updateFailoverSettings(patch: Partial<LlmFailoverSettings>): LlmConfigPublic {
  const cfg = loadLlmConfig();
  const validStrategies: RoutingStrategy[] = ['strict_priority', 'round_robin', 'random_healthy'];
  const validModes: DailyQuotaCooldownMode[] = ['hours', 'midnight_local'];
  if (patch.strategy && validStrategies.includes(patch.strategy)) cfg.failover.strategy = patch.strategy;
  if (typeof patch.autoFallback === 'boolean') cfg.failover.autoFallback = patch.autoFallback;
  if (patch.maxRetries !== undefined)
    cfg.failover.maxRetries = Math.round(clampNum(patch.maxRetries, 1, 10, cfg.failover.maxRetries));
  if (patch.timeoutSec !== undefined)
    cfg.failover.timeoutSec = Math.round(clampNum(patch.timeoutSec, 10, 120, cfg.failover.timeoutSec));
  if (patch.rateLimitCooldownSec !== undefined)
    cfg.failover.rateLimitCooldownSec = Math.round(
      clampNum(patch.rateLimitCooldownSec, 5, 3600, cfg.failover.rateLimitCooldownSec)
    );
  if (patch.dailyQuotaMode && validModes.includes(patch.dailyQuotaMode))
    cfg.failover.dailyQuotaMode = patch.dailyQuotaMode;
  if (patch.dailyQuotaCooldownHours !== undefined)
    cfg.failover.dailyQuotaCooldownHours = Math.round(
      clampNum(patch.dailyQuotaCooldownHours, 1, 72, cfg.failover.dailyQuotaCooldownHours)
    );
  if (patch.serverErrorCooldownSec !== undefined)
    cfg.failover.serverErrorCooldownSec = Math.round(
      clampNum(patch.serverErrorCooldownSec, 5, 600, cfg.failover.serverErrorCooldownSec)
    );
  if (typeof patch.stickySession === 'boolean') cfg.failover.stickySession = patch.stickySession;
  if (typeof patch.autoSwitchNotifications === 'boolean')
    cfg.failover.autoSwitchNotifications = patch.autoSwitchNotifications;
  if (patch.pinnedKeyId !== undefined) {
    cfg.failover.pinnedKeyId = patch.pinnedKeyId ? String(patch.pinnedKeyId) : null;
  }
  saveLlmConfig(cfg);
  return getPublicLlmConfig();
}

export function updateTuningSettings(patch: Partial<LlmGenerationParams>): LlmConfigPublic {
  const cfg = loadLlmConfig();
  if (patch.temperature !== undefined)
    cfg.tuning.temperature = Number(clampNum(patch.temperature, 0, 2, cfg.tuning.temperature).toFixed(2));
  if (patch.maxOutputTokens !== undefined)
    cfg.tuning.maxOutputTokens = Math.round(
      clampNum(patch.maxOutputTokens, 128, 32768, cfg.tuning.maxOutputTokens)
    );
  if (patch.topP !== undefined)
    cfg.tuning.topP = Number(clampNum(patch.topP, 0.05, 1, cfg.tuning.topP).toFixed(2));
  if (typeof patch.streamResponses === 'boolean') cfg.tuning.streamResponses = patch.streamResponses;
  if (typeof patch.systemPromptOverride === 'string')
    cfg.tuning.systemPromptOverride = patch.systemPromptOverride.slice(0, 4000);
  saveLlmConfig(cfg);
  return getPublicLlmConfig();
}

export function updateBrowserSettings(patch: Partial<BrowserSettings>): LlmConfigPublic {
  const cfg = loadLlmConfig();
  const validUa: BrowserUserAgentMode[] = ['default', 'desktop_chrome', 'minimal_reader', 'mobile_safari'];
  if (typeof patch.homeUrl === 'string') {
    const u = normalizeUrl(patch.homeUrl);
    if (u) cfg.browser.homeUrl = u;
  }
  if (patch.maxContextChars !== undefined)
    cfg.browser.maxContextChars = Math.round(
      clampNum(patch.maxContextChars, 1000, 100000, cfg.browser.maxContextChars)
    );
  if (typeof patch.includeYoutubeTimestamps === 'boolean')
    cfg.browser.includeYoutubeTimestamps = patch.includeYoutubeTimestamps;
  if (patch.userAgentMode && validUa.includes(patch.userAgentMode))
    cfg.browser.userAgentMode = patch.userAgentMode;
  saveLlmConfig(cfg);
  return getPublicLlmConfig();
}

export function addLlmKey(input: {
  provider: AiProviderId;
  label?: string;
  apiKey: string;
  model?: string;
  baseUrl?: string;
  useKeygate?: boolean;
  authHeader?: string;
  cooldownOverrideSec?: number | null;
  maxRpm?: number | null;
  dailyLimit?: number | null;
}): LlmConfigPublic {
  const cfg = loadLlmConfig();
  const apiKey = String(input.apiKey ?? '').trim();
  const useKeygate = Boolean(input.useKeygate);
  if (!apiKey && !useKeygate) throw new Error('API key is required (or enable Use Keygate).');
  const meta = LLM_PROVIDER_META[input.provider];
  const baseUrl = normalizeUrl(input.baseUrl) || (input.provider === 'gemini' ? '' : meta.defaultBaseUrl);
  if (input.provider === 'custom' && !baseUrl && !useKeygate) {
    throw new Error('A valid http:// or https:// Base URL is required for Custom endpoints.');
  }
  cfg.keys.push({
    id: `lk-${crypto.randomUUID().slice(0, 8)}`,
    provider: input.provider,
    label: String(input.label ?? '').trim().slice(0, 64) || `${meta.label} Key ${cfg.keys.length + 1}`,
    apiKey,
    model: String(input.model ?? '').trim() || meta.defaultModel,
    baseUrl,
    useKeygate,
    authHeader: typeof input.authHeader === 'string' ? input.authHeader.trim().slice(0, 80) : '',
    enabled: true,
    priority: cfg.keys.length,
    cooldownOverrideSec:
      input.cooldownOverrideSec && Number(input.cooldownOverrideSec) > 0
        ? Math.round(clampNum(input.cooldownOverrideSec, 5, 86400, 60))
        : null,
    maxRpm:
      input.maxRpm && Number(input.maxRpm) > 0 ? Math.round(clampNum(input.maxRpm, 1, 6000, 60)) : null,
    dailyLimit:
      input.dailyLimit && Number(input.dailyLimit) > 0
        ? Math.round(clampNum(input.dailyLimit, 1, 1000000, 1000))
        : null,
    status: 'untested',
    lastLatencyMs: null,
    cooldownUntil: null,
    requestsToday: 0,
    errorsToday: 0,
    usageDate: todayLocalKey(),
  });
  saveLlmConfig(cfg);
  return getPublicLlmConfig();
}

export function updateLlmKey(
  keyId: string,
  patch: Partial<{
    label: string;
    apiKey: string;
    model: string;
    baseUrl: string;
    useKeygate: boolean;
    authHeader: string;
    enabled: boolean;
    cooldownOverrideSec: number | null;
    maxRpm: number | null;
    dailyLimit: number | null;
  }>
): LlmConfigPublic {
  const cfg = loadLlmConfig();
  const target = cfg.keys.find((k) => k.id === keyId);
  if (!target) throw new Error('Key not found.');
  if (typeof patch.label === 'string' && patch.label.trim()) target.label = patch.label.trim().slice(0, 64);
  if (typeof patch.apiKey === 'string' && patch.apiKey.trim()) {
    target.apiKey = patch.apiKey.trim();
    target.status = 'untested';
    target.cooldownUntil = null;
    target.lastError = undefined;
  }
  if (typeof patch.model === 'string') target.model = patch.model.trim();
  if (typeof patch.baseUrl === 'string') {
    const u = normalizeUrl(patch.baseUrl);
    if (u || target.provider === 'gemini' || target.useKeygate || patch.useKeygate) target.baseUrl = u;
  }
  if (typeof patch.useKeygate === 'boolean') target.useKeygate = patch.useKeygate;
  if (typeof patch.authHeader === 'string') target.authHeader = patch.authHeader.trim().slice(0, 80);
  if (typeof patch.enabled === 'boolean') target.enabled = patch.enabled;
  if (patch.cooldownOverrideSec !== undefined) {
    target.cooldownOverrideSec =
      patch.cooldownOverrideSec === null || Number(patch.cooldownOverrideSec) <= 0
        ? null
        : Math.round(clampNum(patch.cooldownOverrideSec, 5, 86400, 60));
  }
  if (patch.maxRpm !== undefined) {
    target.maxRpm =
      patch.maxRpm === null || Number(patch.maxRpm) <= 0
        ? null
        : Math.round(clampNum(patch.maxRpm, 1, 6000, 60));
  }
  if (patch.dailyLimit !== undefined) {
    target.dailyLimit =
      patch.dailyLimit === null || Number(patch.dailyLimit) <= 0
        ? null
        : Math.round(clampNum(patch.dailyLimit, 1, 1000000, 1000));
  }
  saveLlmConfig(cfg);
  return getPublicLlmConfig();
}

export function reorderLlmKeys(orderedIds: string[]): LlmConfigPublic {
  const cfg = loadLlmConfig();
  const byId = new Map(cfg.keys.map((k) => [k.id, k]));
  const next: StoredLlmKey[] = [];
  for (const id of orderedIds) {
    const rec = byId.get(id);
    if (rec) {
      next.push(rec);
      byId.delete(id);
    }
  }
  for (const rest of byId.values()) next.push(rest);
  cfg.keys = next.map((k, idx) => ({ ...k, priority: idx }));
  saveLlmConfig(cfg);
  return getPublicLlmConfig();
}

export function deleteLlmKey(keyId: string): LlmConfigPublic {
  const cfg = loadLlmConfig();
  cfg.keys = cfg.keys.filter((k) => k.id !== keyId).map((k, idx) => ({ ...k, priority: idx }));
  if (cfg.failover.pinnedKeyId === keyId) cfg.failover.pinnedKeyId = null;
  saveLlmConfig(cfg);
  return getPublicLlmConfig();
}

export function clearLlmKeyCooldown(keyId: string): LlmConfigPublic {
  if (keyId.startsWith('env-')) {
    const t = envKeyTelemetry.get(keyId);
    if (t) {
      t.cooldownUntil = null;
      t.status = 'active';
      t.lastError = undefined;
    }
    return getPublicLlmConfig();
  }
  const cfg = loadLlmConfig();
  const target = cfg.keys.find((k) => k.id === keyId);
  if (target) {
    target.cooldownUntil = null;
    target.status = target.enabled ? 'active' : 'disabled';
    target.lastError = undefined;
    saveLlmConfig(cfg);
  }
  return getPublicLlmConfig();
}

export function resetAllLlmCooldowns(): LlmConfigPublic {
  const cfg = loadLlmConfig();
  for (const k of cfg.keys) {
    k.cooldownUntil = null;
    if (k.status === 'cooldown' || k.status === 'error') {
      k.status = k.enabled ? 'active' : 'disabled';
    }
    k.lastError = undefined;
  }
  for (const t of envKeyTelemetry.values()) {
    t.cooldownUntil = null;
    t.status = 'active';
    t.lastError = undefined;
  }
  rpmBuckets.clear();
  saveLlmConfig(cfg);
  return getPublicLlmConfig();
}

export function revealSingleLlmKey(keyId: string): { apiKey: string; label: string } {
  const cfg = loadLlmConfig();
  const all = getAllRuntimeKeys(cfg);
  const found = all.find((k) => k.id === keyId);
  if (!found) throw new Error('Key not found.');
  return { apiKey: found.apiKey, label: found.label };
}

export function exportLlmConfigRaw(): StoredLlmConfig {
  return loadLlmConfig();
}

export function importLlmConfigRaw(payload: unknown): LlmConfigPublic {
  if (!payload || typeof payload !== 'object') {
    throw new Error('Invalid JSON config payload.');
  }
  const raw = payload as Partial<StoredLlmConfig>;
  // Write validated subset via temp file then reload through strict validator
  const sanitized = {
    failover: raw.failover || DEFAULT_FAILOVER,
    tuning: raw.tuning || DEFAULT_TUNING,
    browser: raw.browser || DEFAULT_BROWSER_SETTINGS,
    keys: Array.isArray(raw.keys) ? raw.keys : [],
  };
  fs.mkdirSync(path.dirname(LLM_CONFIG_PATH), { recursive: true });
  const tmpPath = `${LLM_CONFIG_PATH}.${crypto.randomUUID()}.tmp`;
  fs.writeFileSync(tmpPath, JSON.stringify(sanitized, null, 2), { mode: 0o600, encoding: 'utf8' });
  fs.renameSync(tmpPath, LLM_CONFIG_PATH);
  // Reload immediately to clamp/normalize and re-save clean JSON
  const cleaned = loadLlmConfig();
  saveLlmConfig(cleaned);
  return getPublicLlmConfig();
}
