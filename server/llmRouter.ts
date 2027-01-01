import { GoogleGenAI } from '@google/genai';
import type { AiProviderId, AppSettings, LlmGenerationParams, ProviderStatus } from '../src/types';
import {
  LLM_PROVIDERS,
  LLM_PROVIDER_META,
  type StoredLlmKey,
  getAllRuntimeKeys,
  getPublicLlmConfig,
  loadLlmConfig,
  pickCandidateKeys,
  recordKeyAttemptStart,
  recordKeyOutcome,
  setLastSwitchEvent,
  setStickySessionKey,
} from './llmConfig';
import { applyAuthCredentials, loadGatewayConfig } from './gatewayConfig';
import { assertSafeUrl } from './urlSafety';

export interface MultimodalAttachment {
  type: 'image' | 'document';
  mimeType: string;
  base64Data: string;
}

export interface LlmCallOptions {
  provider: AiProviderId;
  model: string;
  systemInstruction: string;
  prompt: string;
  attachments?: MultimodalAttachment[];
  jsonSchema?: Record<string, unknown>;
  expectJson?: boolean;
  sessionId?: string;
}

function normalizeCompletionsUrl(baseUrl: string): string {
  const clean = baseUrl.replace(/\/+$/, '');
  if (clean.endsWith('/chat/completions') || clean.endsWith('/completions')) return clean;
  if (clean.endsWith('/v1')) return `${clean}/chat/completions`;
  return `${clean}/v1/chat/completions`;
}

function classifyError(err: unknown): 'rate_limit' | 'daily_quota' | 'auth_error' | 'server_error' | 'error' {
  const status =
    typeof err === 'object' && err !== null && 'status' in err
      ? Number((err as { status?: unknown }).status)
      : 0;
  const msg = (err instanceof Error ? err.message : String(err)).toLowerCase();

  if (status === 401 || status === 403 || /\b(401|403|unauthorized|invalid api key|forbidden)\b/.test(msg)) {
    return 'auth_error';
  }
  if (/\b(daily|per day|quota exceeded|rpd|billing|insufficient_quota|exceeded your current quota)\b/.test(msg)) {
    return 'daily_quota';
  }
  if (status === 429 || /\b(429|rate limit|too many requests|resource_exhausted)\b/.test(msg)) {
    return 'rate_limit';
  }
  if ((status >= 500 && status <= 599) || /\b(500|502|503|504|overloaded|bad gateway|timed? out|abort)\b/.test(msg)) {
    return 'server_error';
  }
  return 'error';
}

class LlmHttpError extends Error {
  status: number;
  constructor(status: number, message: string) {
    super(message);
    this.status = status;
  }
}

export function getProviderStatuses(settings: AppSettings): ProviderStatus[] {
  const cfg = loadLlmConfig();
  const allKeys = getAllRuntimeKeys(cfg);
  return LLM_PROVIDERS.map((id) => {
    const meta = LLM_PROVIDER_META[id];
    const providerKeys = allKeys.filter((k) => k.provider === id && k.enabled && k.apiKey.trim());
    const legacyModel =
      id === 'gemini'
        ? settings.providers.gemini?.defaultModel
        : id === 'groq'
        ? settings.providers.groq?.defaultModel
        : id === 'openrouter'
        ? settings.providers.openrouter?.defaultModel
        : id === 'deepseek'
        ? settings.providers.deepseek?.defaultModel
        : id === 'nanogpt'
        ? settings.providers.nanogpt?.defaultModel
        : settings.providers.custom?.defaultModel;

    return {
      id,
      label: meta.label,
      configured: providerKeys.length > 0,
      envVarName: meta.envVar,
      baseUrl: providerKeys[0]?.baseUrl || meta.defaultBaseUrl || '(not configured)',
      defaultModel: providerKeys[0]?.model || legacyModel || meta.defaultModel,
      suggestedModels: meta.suggestedModels,
    };
  });
}

async function invokeSingleKey(
  key: StoredLlmKey,
  opts: LlmCallOptions,
  tuning: LlmGenerationParams,
  timeoutSec: number
): Promise<string> {
  const sysCombined = tuning.systemPromptOverride?.trim()
    ? `${opts.systemInstruction}\n\n[Research Mode Custom Instructions]\n${tuning.systemPromptOverride.trim()}`
    : opts.systemInstruction;

  const effectiveModel =
    (opts.provider === key.provider && opts.model?.trim()) ||
    key.model?.trim() ||
    LLM_PROVIDER_META[key.provider].defaultModel;

  const gw = loadGatewayConfig();
  const keyBaseTrimmed = (key.baseUrl || '').trim();
  const isCustomGeminiEndpoint =
    key.provider === 'gemini' && (Boolean(key.useKeygate) || /^https?:\/\//i.test(keyBaseTrimmed));

  if (key.provider === 'gemini' && !isCustomGeminiEndpoint) {
    const ai = new GoogleGenAI({
      apiKey: key.apiKey,
      httpOptions: { headers: { 'User-Agent': 'aistudio-build' } },
    });

    const inputBlocks: Array<
      | { type: 'text'; text: string }
      | { type: 'image'; mime_type: string; data: string }
      | { type: 'document'; mime_type: string; data: string }
    > = [];

    if (opts.attachments && opts.attachments.length > 0) {
      for (const att of opts.attachments) {
        inputBlocks.push({
          type: att.type,
          mime_type: att.mimeType,
          data: att.base64Data,
        });
      }
    }
    inputBlocks.push({ type: 'text', text: opts.prompt });

    const interaction = await ai.interactions.create({
      model: effectiveModel || 'gemini-helium',
      input: inputBlocks.length === 1 ? opts.prompt : inputBlocks,
      system_instruction: sysCombined,
      store: false,
      stream: false,
      generation_config: {
        temperature: tuning.temperature,
        max_output_tokens: tuning.maxOutputTokens,
        top_p: tuning.topP,
      },
      ...(opts.expectJson
        ? {
            response_format: opts.jsonSchema
              ? { type: 'text' as const, mime_type: 'application/json' as const, schema: opts.jsonSchema }
              : { type: 'text' as const, mime_type: 'application/json' as const },
          }
        : {}),
    });
    return interaction.output_text ?? '';
  }

  // OpenAI-compatible providers (Groq, OpenRouter, DeepSeek, NanoGPT, Custom, or Gemini via Keygate / custom endpoint)
  const useGwBase = Boolean((key.useKeygate || (gw.enabled && !key.apiKey.trim())) && !keyBaseTrimmed);
  const baseUrl = (
    keyBaseTrimmed ||
    (useGwBase ? gw.baseUrl : LLM_PROVIDER_META[key.provider].defaultBaseUrl) ||
    ''
  ).trim();
  if (!baseUrl || !/^https?:\/\//i.test(baseUrl)) {
    throw new Error(`A valid http:// or https:// Base URL is missing for key "${key.label}".`);
  }
  const endpoint = normalizeCompletionsUrl(baseUrl);
  const allowPrivate = Boolean(
    key.provider === 'custom' || (gw.allowPrivateHost && (key.useKeygate || gw.enabled))
  );
  await assertSafeUrl(endpoint, { allowPrivate });

  const endpointUrl = new URL(endpoint);
  const sysPrompt = opts.expectJson
    ? `${sysCombined}\n\nRespond strictly with valid JSON matching the requested structure. Do not wrap in markdown fences.`
    : sysCombined;

  const body: Record<string, unknown> = {
    model: effectiveModel || 'gpt-4o-mini',
    temperature: tuning.temperature,
    max_tokens: tuning.maxOutputTokens,
    top_p: tuning.topP,
    messages: [
      { role: 'system', content: sysPrompt },
      { role: 'user', content: opts.prompt },
    ],
  };

  if (
    opts.expectJson &&
    key.provider !== 'nanogpt' &&
    key.provider !== 'openrouter' &&
    key.provider !== 'gemini'
  ) {
    body.response_format = { type: 'json_object' };
  }

  const headers: Record<string, string> = {
    'Content-Type': 'application/json',
  };
  if (key.provider === 'openrouter') {
    headers['X-Title'] = 'Walla Walla Research Engine';
  }
  applyAuthCredentials({
    headers,
    url: endpointUrl,
    apiKey: key.apiKey,
    authHeader: key.authHeader,
    useKeygate: key.useKeygate,
    defaultHeaderName: 'Authorization',
    defaultHeaderPrefix: 'Bearer ',
  });

  const response = await fetch(endpointUrl.toString(), {
    method: 'POST',
    headers,
    body: JSON.stringify(body),
    signal: AbortSignal.timeout(Math.max(10, Math.min(120, timeoutSec)) * 1000),
  });

  if (!response.ok) {
    const errText = await response.text().catch(() => '');
    throw new LlmHttpError(
      response.status,
      `${key.provider} (${effectiveModel}) HTTP ${response.status}: ${errText.slice(0, 220) || response.statusText}`
    );
  }

  const data = (await response.json()) as {
    choices?: Array<{ message?: { content?: string; reasoning_content?: string } }>;
    output_text?: string;
    candidates?: Array<{ content?: { parts?: Array<{ text?: string }> } }>;
  };
  const msg = data.choices?.[0]?.message;
  return (
    msg?.content ||
    msg?.reasoning_content ||
    data.output_text ||
    data.candidates?.[0]?.content?.parts?.[0]?.text ||
    ''
  ).trim();
}

export async function callLlm(opts: LlmCallOptions, _settings?: AppSettings): Promise<string> {
  const { candidates, failover, tuning } = pickCandidateKeys({
    preferredProvider: opts.provider,
    sessionId: opts.sessionId,
  });

  if (candidates.length === 0) {
    throw new Error(
      `No enabled API keys configured for "${opts.provider}". Add a key in Settings → LLM Providers or set ${LLM_PROVIDER_META[opts.provider].envVar} in .env.`
    );
  }

  let lastErr: unknown = null;
  let failedLabel = '';

  for (let i = 0; i < candidates.length; i++) {
    const key = candidates[i];
    const start = Date.now();
    recordKeyAttemptStart(key.id);
    try {
      const reply = await invokeSingleKey(key, opts, tuning, failover.timeoutSec);
      const latencyMs = Date.now() - start;
      recordKeyOutcome(key.id, { ok: true, latencyMs });
      if (opts.sessionId && failover.stickySession) {
        setStickySessionKey(opts.sessionId, key.id);
      }
      if (i > 0 && failedLabel) {
        setLastSwitchEvent({
          fromLabel: failedLabel,
          toLabel: key.label,
          provider: key.provider,
          reason: lastErr instanceof Error ? lastErr.message.slice(0, 120) : 'failover',
          timestamp: new Date().toISOString(),
        });
      }
      return reply;
    } catch (err) {
      const latencyMs = Date.now() - start;
      const kind = classifyError(err);
      const msg = err instanceof Error ? err.message : String(err);
      recordKeyOutcome(key.id, { ok: false, latencyMs, kind, error: msg });
      lastErr = err;
      failedLabel = key.label;
      if (!failover.autoFallback) break;
    }
  }

  throw lastErr instanceof Error ? lastErr : new Error(String(lastErr || 'All LLM keys failed.'));
}

export async function testProviderConnection(
  provider: AiProviderId,
  model: string,
  settings: AppSettings
): Promise<{ ok: boolean; latencyMs: number; preview: string; error?: string }> {
  const start = Date.now();
  try {
    const reply = await callLlm(
      {
        provider,
        model,
        systemInstruction: 'Reply concisely with the single word OK.',
        prompt: 'Connectivity check. Reply OK.',
      },
      settings
    );
    return { ok: true, latencyMs: Date.now() - start, preview: reply.slice(0, 80) || 'OK' };
  } catch (err) {
    return {
      ok: false,
      latencyMs: Date.now() - start,
      preview: '',
      error: err instanceof Error ? err.message : String(err),
    };
  }
}

export async function testSingleLlmKey(keyId: string): Promise<{
  ok: boolean;
  latencyMs: number;
  preview: string;
  error?: string;
  config: ReturnType<typeof getPublicLlmConfig>;
}> {
  const cfg = loadLlmConfig();
  const key = getAllRuntimeKeys(cfg).find((k) => k.id === keyId);
  if (!key) throw new Error('Key not found.');

  const start = Date.now();
  recordKeyAttemptStart(key.id);
  try {
    const reply = await invokeSingleKey(
      key,
      {
        provider: key.provider,
        model: key.model,
        systemInstruction: 'Reply concisely with the single word OK.',
        prompt: 'Key connectivity check. Reply OK.',
      },
      { ...cfg.tuning, maxOutputTokens: 64, systemPromptOverride: '' },
      Math.min(25, cfg.failover.timeoutSec)
    );
    const latencyMs = Date.now() - start;
    recordKeyOutcome(key.id, { ok: true, latencyMs });
    return { ok: true, latencyMs, preview: reply.slice(0, 60) || 'OK', config: getPublicLlmConfig() };
  } catch (err) {
    const latencyMs = Date.now() - start;
    const msg = err instanceof Error ? err.message : String(err);
    recordKeyOutcome(key.id, { ok: false, latencyMs, kind: classifyError(err), error: msg });
    return { ok: false, latencyMs, preview: '', error: msg, config: getPublicLlmConfig() };
  }
}

export async function testAllEnabledLlmKeys(): Promise<{
  tested: number;
  passed: number;
  failed: number;
  results: Array<{ keyId: string; label: string; ok: boolean; latencyMs: number; error?: string }>;
  config: ReturnType<typeof getPublicLlmConfig>;
}> {
  const cfg = loadLlmConfig();
  const targets = getAllRuntimeKeys(cfg).filter((k) => k.enabled && k.apiKey.trim());
  const settled = await Promise.all(
    targets.map(async (key) => {
      const start = Date.now();
      try {
        await invokeSingleKey(
          key,
          {
            provider: key.provider,
            model: key.model,
            systemInstruction: 'Reply concisely with OK.',
            prompt: 'Ping.',
          },
          { ...cfg.tuning, maxOutputTokens: 32, systemPromptOverride: '' },
          Math.min(20, cfg.failover.timeoutSec)
        );
        const latencyMs = Date.now() - start;
        recordKeyOutcome(key.id, { ok: true, latencyMs });
        return { keyId: key.id, label: key.label, ok: true, latencyMs };
      } catch (err) {
        const latencyMs = Date.now() - start;
        const msg = err instanceof Error ? err.message : String(err);
        recordKeyOutcome(key.id, { ok: false, latencyMs, kind: classifyError(err), error: msg });
        return { keyId: key.id, label: key.label, ok: false, latencyMs, error: msg.slice(0, 140) };
      }
    })
  );
  const passed = settled.filter((r) => r.ok).length;
  return {
    tested: settled.length,
    passed,
    failed: settled.length - passed,
    results: settled,
    config: getPublicLlmConfig(),
  };
}
