import 'dotenv/config';
import { createBareServer } from '@tomphttp/bare-server-node';
import express, { type Request, type Response } from 'express';
import crypto from 'node:crypto';
import fs from 'node:fs';
import http from 'node:http';
import multer from 'multer';
import path from 'node:path';
import { createServer as createViteServer } from 'vite';
import {
  DB_PATH,
  VAULT_DIR,
  db,
  getAllAgentRuns,
  getAllEdges,
  getAllFlights,
  getAllNodes,
  getAllRoundtableRuns,
  getAllVaultFiles,
  getAppSettings,
  getNodeRevisions,
  getWorkspaceStats,
  hydrateEdge,
  hydrateFlight,
  hydrateNode,
  initSchema,
  recomputeScores,
  saveAppSettings,
  seedInitialData,
  sha256,
} from './server/db';
import {
  computeFlightCorrelations,
  runAiFlightCorrelation,
  runAuditor,
  runConnector,
  runHarvester,
  runRoundtableDebate,
} from './server/agents';
import { GLOBAL_HUBS, lookupHub } from './server/airports';
import {
  getPublicGatewayConfig,
  revealGatewayApiKey,
  testGatewayConnection,
  updateGatewayConfig,
} from './server/gatewayConfig';
import {
  addLlmKey,
  clearLlmKeyCooldown,
  deleteLlmKey,
  exportLlmConfigRaw,
  getLiveLlmStatus,
  getPublicLlmConfig,
  importLlmConfigRaw,
  loadLlmConfig,
  reorderLlmKeys,
  resetAllLlmCooldowns,
  revealSingleLlmKey,
  updateBrowserSettings,
  updateFailoverSettings,
  updateLlmKey,
  updateTuningSettings,
} from './server/llmConfig';
import {
  getProviderStatuses,
  testAllEnabledLlmKeys,
  testProviderConnection,
  testSingleLlmKey,
} from './server/llmRouter';
import {
  deleteFromWebDav,
  fetchFromWebDav,
  getActiveVaultDir,
  inspectStorageStatus,
  resolveSafeFilePath,
  uploadToWebDav,
} from './server/storage';
import { grabUrlContent } from './server/grab';
import {
  SEARCH_PROVIDER_ORDER,
  addSearchKey,
  clearSearchKeyCooldown,
  deleteSearchKey,
  getPublicSearchConfig,
  reorderProviders,
  reorderSearchKeys,
  resetAllSearchCooldowns,
  runMultiSearch,
  testSavedSearchKey,
  updateProviderMeta,
  updateSearchKey,
  updateSearchTuning,
} from './server/searchRouter';
import {
  addNewsFeed,
  deleteNewsFeed,
  fetchAllNewsArticles,
  fetchFeedArticles,
  getPublicNewsConfig,
  loadNewsConfig,
  reorderNewsFeeds,
  revealNewsFeedKey,
  updateNewsFeed,
  updateNewsWallSettings,
} from './server/newsRouter';
import {
  getLiveFlights,
  getOpenSkyAircraftFlights,
  getOpenSkyTrack,
  getPublicOpenSkyConfig,
  testOpenSkyConnections,
  updateOpenSkyConfig,
} from './server/opensky';
import {
  buildEntityDossier,
  generateFollowTheMoneyBrief,
  getSecFilings,
  searchFederalContracts,
  searchGleif,
  searchLittleSis,
  searchNonprofits,
  searchOpenFec,
  searchSecEntities,
  searchSenateLobbying,
} from './server/intelConnectors';
import {
  FOLLOW_THE_MONEY_PRESET_ID,
  FOLLOW_THE_MONEY_PRESET_NAME,
  FOLLOW_THE_MONEY_SYSTEM_PROMPT,
} from './server/intelPresets';
import {
  addManualEdge,
  addWatchlistEntity,
  clearIntelCache,
  deleteMoneyMapEdge,
  deleteWatchlistEntity,
  getMoneyMapSnapshot,
  getPublicIntelConfig,
  listAllEdges,
  loadWatchlist,
  updateIntelConfig,
  updateWatchlistEntity,
} from './server/intelStore';
import type {
  AiProviderId,
  AppSettings,
  IntelCategory,
  IntelEdgeType,
  SearchHit,
  SearchProviderId,
  StorageMode,
  VaultFile,
} from './src/types';

initSchema();
seedInitialData();

// Bare server for Ultraviolet proxy (blockLocal enabled by default for SSRF safety)
const bareServer = createBareServer('/bare/', {
  blockLocal: true,
  logErrors: false,
});

const app = express();
app.use(express.json({ limit: '10mb' }));

// Serve Ultraviolet client scripts, service worker, bare-mux, and bare-as-module3 transport
const uvPublicDir = path.resolve('public/uv');
const uvDistDir = path.resolve('node_modules/@titaniumnetwork-dev/ultraviolet/dist');
const bareMuxDistDir = path.resolve('node_modules/@mercuryworkshop/bare-mux/dist');
const bareModDistDir = path.resolve('node_modules/@mercuryworkshop/bare-as-module3/dist');

app.use('/uv', express.static(uvPublicDir, { fallthrough: true }));
app.use('/uv', express.static(uvDistDir));
app.use('/baremux', express.static(bareMuxDistDir));
app.use('/baremod', express.static(bareModDistDir));

// Safe upload handling directly into the active vault storage directory
const ALLOWED_EXTS = new Set([
  '.pdf', '.png', '.jpg', '.jpeg', '.webp', '.gif',
  '.txt', '.md', '.csv', '.json', '.html', '.htm',
  '.mp3', '.wav', '.m4a', '.ogg', '.log',
]);

const storage = multer.diskStorage({
  destination: (_req, _file, cb) => {
    const dir = getActiveVaultDir(getAppSettings(), VAULT_DIR);
    fs.mkdirSync(dir, { recursive: true });
    cb(null, dir);
  },
  filename: (_req, file, cb) => {
    const extRaw = path.extname(file.originalname || '').toLowerCase();
    const safeExt = ALLOWED_EXTS.has(extRaw) ? extRaw : '.bin';
    cb(null, `vault-${crypto.randomUUID()}${safeExt}`);
  },
});

const upload = multer({
  storage,
  limits: { fileSize: 100 * 1024 * 1024 },
});

function sanitizeUrl(raw: unknown): string {
  if (typeof raw !== 'string') return '';
  const trimmed = raw.trim();
  if (!trimmed) return '';
  try {
    const parsed = new URL(trimmed);
    if (parsed.protocol === 'http:' || parsed.protocol === 'https:') {
      return parsed.toString();
    }
    return '';
  } catch {
    return '';
  }
}

function sanitizeFtsQuery(raw: string): string {
  const tokens = raw
    .replace(/[^a-zA-Z0-9_\-\s]/g, ' ')
    .split(/\s+/)
    .map((t) => t.trim())
    .filter((t) => t.length >= 2)
    .slice(0, 8);
  if (tokens.length === 0) return '';
  return tokens.map((t) => `"${t}"*`).join(' AND ');
}

function extractTextFromFile(fullPath: string, mime: string, originalName: string): string {
  const lower = (mime + ' ' + originalName).toLowerCase();
  if (
    lower.includes('text/') ||
    lower.endsWith('.md') ||
    lower.endsWith('.txt') ||
    lower.endsWith('.csv') ||
    lower.endsWith('.json') ||
    lower.endsWith('.log') ||
    lower.endsWith('.html') ||
    lower.endsWith('.htm')
  ) {
    try {
      const buf = fs.readFileSync(fullPath);
      return buf.toString('utf8').slice(0, 200_000);
    } catch {
      return '';
    }
  }
  return '';
}

// ============================================================
// WORKSPACE SNAPSHOT & STATS
// ============================================================
app.get('/api/snapshot', (_req: Request, res: Response) => {
  res.json({
    nodes: getAllNodes(),
    edges: getAllEdges(),
    vaultFiles: getAllVaultFiles(),
    agentRuns: getAllAgentRuns(60),
    flights: getAllFlights(),
    roundtableRuns: getAllRoundtableRuns(25),
    stats: getWorkspaceStats(),
  });
});

app.get('/api/hubs', (_req: Request, res: Response) => {
  const list = Object.entries(GLOBAL_HUBS).map(([code, info]) => ({ code, ...info }));
  res.json({ hubs: list });
});

app.post('/api/scores/recompute', (_req: Request, res: Response) => {
  recomputeScores();
  res.json({ nodes: getAllNodes(), stats: getWorkspaceStats() });
});

// ============================================================
// SETTINGS (NON-SECRET CONFIG + LIVE ENV STATUS & TESTS)
// ============================================================
app.get('/api/settings', async (_req: Request, res: Response) => {
  const settings = getAppSettings();
  const providers = getProviderStatuses(settings);
  const storageStatus = await inspectStorageStatus(settings, VAULT_DIR);
  res.json({ settings, providers, storageStatus });
});

app.patch('/api/settings', async (req: Request, res: Response) => {
  const current = getAppSettings();
  const b = (req.body ?? {}) as Partial<AppSettings> & Record<string, unknown>;

  // Reject any attempted secret fields in request body
  const forbiddenKeys = ['apiKey', 'api_key', 'secret', 'password', 'pass', 'token'];
  const serialized = JSON.stringify(b).toLowerCase();
  if (forbiddenKeys.some((k) => serialized.includes(`"${k.toLowerCase()}"`))) {
    res.status(400).json({
      error: 'API keys and storage passwords must be set in server environment variables (.env / Secrets), never stored in database settings.',
    });
    return;
  }

  const validModes: StorageMode[] = ['local', 'hetzner_mount', 'webdav', 's3'];
  const validProviders: AiProviderId[] = ['gemini', 'groq', 'openrouter', 'deepseek', 'nanogpt', 'custom'];

  const cleanProvider = (p: unknown, fallback: AiProviderId): AiProviderId =>
    typeof p === 'string' && validProviders.includes(p as AiProviderId)
      ? (p as AiProviderId)
      : fallback;

  const cleanBaseUrl = (u: unknown, fallback: string): string => {
    if (typeof u !== 'string') return fallback;
    const t = u.trim();
    if (!t) return '';
    return sanitizeUrl(t) || fallback;
  };

  const next: AppSettings = {
    storageMode:
      typeof b.storageMode === 'string' && validModes.includes(b.storageMode as StorageMode)
        ? (b.storageMode as StorageMode)
        : current.storageMode,
    vaultMountPath:
      typeof b.vaultMountPath === 'string' && b.vaultMountPath.trim()
        ? path.resolve(b.vaultMountPath.trim())
        : current.vaultMountPath,
    maxUploadMb:
      b.maxUploadMb !== undefined && Number.isFinite(Number(b.maxUploadMb))
        ? Math.max(5, Math.min(500, Math.round(Number(b.maxUploadMb))))
        : current.maxUploadMb,
    providers: {
      gemini: {
        defaultModel: String(b.providers?.gemini?.defaultModel ?? current.providers.gemini.defaultModel).trim() || 'gemini-helium',
      },
      groq: {
        baseUrl: cleanBaseUrl(b.providers?.groq?.baseUrl, current.providers.groq?.baseUrl || 'https://api.groq.com/openai/v1'),
        defaultModel: String(b.providers?.groq?.defaultModel ?? current.providers.groq?.defaultModel ?? 'llama-3.3-70b-versatile').trim() || 'llama-3.3-70b-versatile',
      },
      openrouter: {
        baseUrl: cleanBaseUrl(b.providers?.openrouter?.baseUrl, current.providers.openrouter?.baseUrl || 'https://openrouter.ai/api/v1'),
        defaultModel: String(b.providers?.openrouter?.defaultModel ?? current.providers.openrouter?.defaultModel ?? 'anthropic/claude-3.5-sonnet').trim() || 'anthropic/claude-3.5-sonnet',
      },
      deepseek: {
        baseUrl: cleanBaseUrl(b.providers?.deepseek?.baseUrl, current.providers.deepseek.baseUrl),
        defaultModel: String(b.providers?.deepseek?.defaultModel ?? current.providers.deepseek.defaultModel).trim() || 'deepseek-chat',
      },
      nanogpt: {
        baseUrl: cleanBaseUrl(b.providers?.nanogpt?.baseUrl, current.providers.nanogpt.baseUrl),
        defaultModel: String(b.providers?.nanogpt?.defaultModel ?? current.providers.nanogpt.defaultModel).trim() || 'deepseek-chat',
      },
      custom: {
        baseUrl: cleanBaseUrl(b.providers?.custom?.baseUrl, current.providers.custom.baseUrl),
        defaultModel: String(b.providers?.custom?.defaultModel ?? current.providers.custom.defaultModel).trim(),
      },
    },
    agents: {
      harvester: {
        provider: cleanProvider(b.agents?.harvester?.provider, current.agents.harvester.provider),
        model: String(b.agents?.harvester?.model ?? current.agents.harvester.model).trim(),
      },
      connector: {
        provider: cleanProvider(b.agents?.connector?.provider, current.agents.connector.provider),
        model: String(b.agents?.connector?.model ?? current.agents.connector.model).trim(),
      },
      auditor: {
        provider: cleanProvider(b.agents?.auditor?.provider, current.agents.auditor.provider),
        model: String(b.agents?.auditor?.model ?? current.agents.auditor.model).trim(),
      },
      flight_correlator: {
        provider: cleanProvider(b.agents?.flight_correlator?.provider, current.agents.flight_correlator.provider),
        model: String(b.agents?.flight_correlator?.model ?? current.agents.flight_correlator.model).trim(),
      },
    },
    roundtable: {
      enabled:
        typeof b.roundtable?.enabled === 'boolean'
          ? b.roundtable.enabled
          : current.roundtable.enabled,
      rounds:
        b.roundtable?.rounds !== undefined && Number.isFinite(Number(b.roundtable.rounds))
          ? Math.max(1, Math.min(4, Math.round(Number(b.roundtable.rounds))))
          : current.roundtable.rounds,
      participants:
        Array.isArray(b.roundtable?.participants) && b.roundtable.participants.length >= 2
          ? b.roundtable.participants.slice(0, 5).map((p, idx) => ({
              id: String(p.id || `p-${idx + 1}`).slice(0, 32),
              name: String(p.name || `Model ${idx + 1}`).slice(0, 48),
              role: String(p.role || 'Analyze evidence objectively.').slice(0, 260),
              provider: cleanProvider(p.provider, 'gemini'),
              model: String(p.model || 'gemini-helium').trim(),
            }))
          : current.roundtable.participants,
      synthesizer: {
        provider: cleanProvider(b.roundtable?.synthesizer?.provider, current.roundtable.synthesizer.provider),
        model: String(b.roundtable?.synthesizer?.model ?? current.roundtable.synthesizer.model).trim(),
      },
    },
  };

  const saved = saveAppSettings(next);
  const providers = getProviderStatuses(saved);
  const storageStatus = await inspectStorageStatus(saved, VAULT_DIR);
  res.json({ settings: saved, providers, storageStatus, stats: getWorkspaceStats() });
});

app.post('/api/settings/test-provider', async (req: Request, res: Response) => {
  const settings = getAppSettings();
  const validProviders: AiProviderId[] = ['gemini', 'groq', 'openrouter', 'deepseek', 'nanogpt', 'custom'];
  const provider = String(req.body?.provider ?? '');
  if (!validProviders.includes(provider as AiProviderId)) {
    res.status(400).json({ error: 'Invalid provider.' });
    return;
  }
  const model = String(req.body?.model ?? '').trim();
  const result = await testProviderConnection(provider as AiProviderId, model, settings);
  res.status(result.ok ? 200 : 502).json(result);
});

// ============================================================
// LLM AUTO-FAILOVER, PER-KEY TELEMETRY, MODEL TUNING & BROWSER SETTINGS
// ============================================================
app.get('/api/llm/config', (_req: Request, res: Response) => {
  res.setHeader('Cache-Control', 'no-store');
  res.json(getPublicLlmConfig());
});

app.get('/api/llm/status', (_req: Request, res: Response) => {
  res.setHeader('Cache-Control', 'no-store');
  res.json(getLiveLlmStatus());
});

app.patch('/api/llm/config/failover', (req: Request, res: Response) => {
  try {
    res.json(updateFailoverSettings(req.body ?? {}));
  } catch (err) {
    res.status(400).json({ error: err instanceof Error ? err.message : 'Invalid failover settings.' });
  }
});

app.patch('/api/llm/config/tuning', (req: Request, res: Response) => {
  try {
    res.json(updateTuningSettings(req.body ?? {}));
  } catch (err) {
    res.status(400).json({ error: err instanceof Error ? err.message : 'Invalid tuning settings.' });
  }
});

app.patch('/api/llm/config/browser', (req: Request, res: Response) => {
  try {
    res.json(updateBrowserSettings(req.body ?? {}));
  } catch (err) {
    res.status(400).json({ error: err instanceof Error ? err.message : 'Invalid browser settings.' });
  }
});

app.post('/api/llm/config/pin', (req: Request, res: Response) => {
  try {
    const patch: { pinnedKeyId?: string | null; autoFallback?: boolean } = {};
    if ('pinnedKeyId' in (req.body ?? {})) {
      patch.pinnedKeyId = req.body.pinnedKeyId ? String(req.body.pinnedKeyId) : null;
    }
    if (typeof req.body?.autoFallback === 'boolean') {
      patch.autoFallback = req.body.autoFallback;
    }
    updateFailoverSettings(patch);
    res.json(getLiveLlmStatus());
  } catch (err) {
    res.status(400).json({ error: err instanceof Error ? err.message : 'Failed to update pin state.' });
  }
});

app.post('/api/llm/config/keys', (req: Request, res: Response) => {
  const b = req.body ?? {};
  const validProviders: AiProviderId[] = ['gemini', 'groq', 'openrouter', 'deepseek', 'nanogpt', 'custom'];
  const provider = String(b.provider ?? '');
  if (!validProviders.includes(provider as AiProviderId)) {
    res.status(400).json({ error: 'Invalid LLM provider.' });
    return;
  }
  try {
    const config = addLlmKey({
      provider: provider as AiProviderId,
      label: typeof b.label === 'string' ? b.label : undefined,
      apiKey: String(b.apiKey ?? ''),
      model: typeof b.model === 'string' ? b.model : undefined,
      baseUrl: typeof b.baseUrl === 'string' ? b.baseUrl : undefined,
      useKeygate: Boolean(b.useKeygate),
      authHeader: typeof b.authHeader === 'string' ? b.authHeader : undefined,
      cooldownOverrideSec:
        b.cooldownOverrideSec === null || b.cooldownOverrideSec === '' || b.cooldownOverrideSec === undefined
          ? null
          : Number(b.cooldownOverrideSec),
      maxRpm: b.maxRpm === null || b.maxRpm === '' || b.maxRpm === undefined ? null : Number(b.maxRpm),
      dailyLimit: b.dailyLimit === null || b.dailyLimit === '' || b.dailyLimit === undefined ? null : Number(b.dailyLimit),
    });
    res.status(201).json(config);
  } catch (err) {
    res.status(400).json({ error: err instanceof Error ? err.message : 'Could not add LLM key.' });
  }
});

app.patch('/api/llm/config/keys/:keyId', (req: Request, res: Response) => {
  try {
    const config = updateLlmKey(req.params.keyId, req.body ?? {});
    res.json(config);
  } catch (err) {
    const msg = err instanceof Error ? err.message : 'Failed to update key.';
    res.status(/not found/i.test(msg) ? 404 : 400).json({ error: msg });
  }
});

app.post('/api/llm/config/keys/reorder', (req: Request, res: Response) => {
  const orderedIds = Array.isArray(req.body?.orderedIds) ? req.body.orderedIds.map(String) : [];
  res.json(reorderLlmKeys(orderedIds));
});

app.post('/api/llm/config/keys/:keyId/reveal', (req: Request, res: Response) => {
  res.setHeader('Cache-Control', 'no-store');
  try {
    res.json(revealSingleLlmKey(req.params.keyId));
  } catch (err) {
    res.status(404).json({ error: err instanceof Error ? err.message : 'Key not found.' });
  }
});

app.post('/api/llm/config/keys/:keyId/clear-cooldown', (req: Request, res: Response) => {
  try {
    res.json(clearLlmKeyCooldown(req.params.keyId));
  } catch (err) {
    res.status(404).json({ error: err instanceof Error ? err.message : 'Key not found.' });
  }
});

app.post('/api/llm/config/keys/:keyId/test', async (req: Request, res: Response) => {
  try {
    const result = await testSingleLlmKey(req.params.keyId);
    res.status(result.ok ? 200 : 502).json(result);
  } catch (err) {
    res.status(404).json({ error: err instanceof Error ? err.message : 'Key test failed.' });
  }
});

app.delete('/api/llm/config/keys/:keyId', (req: Request, res: Response) => {
  res.json(deleteLlmKey(req.params.keyId));
});

app.post('/api/llm/config/test-all', async (_req: Request, res: Response) => {
  try {
    const result = await testAllEnabledLlmKeys();
    res.json(result);
  } catch (err) {
    res.status(500).json({ error: err instanceof Error ? err.message : 'Batch test failed.' });
  }
});

app.post('/api/llm/config/reset-cooldowns', (_req: Request, res: Response) => {
  res.json(resetAllLlmCooldowns());
});

app.get('/api/llm/config/export', (_req: Request, res: Response) => {
  res.setHeader('Cache-Control', 'no-store');
  res.setHeader('Content-Type', 'application/json');
  res.setHeader('Content-Disposition', `attachment; filename="walla_walla_llm_config_${new Date().toISOString().slice(0, 10)}.json"`);
  res.send(JSON.stringify(exportLlmConfigRaw(), null, 2));
});

app.post('/api/llm/config/import', (req: Request, res: Response) => {
  try {
    const config = importLlmConfigRaw(req.body);
    res.json(config);
  } catch (err) {
    res.status(400).json({ error: err instanceof Error ? err.message : 'Invalid config JSON.' });
  }
});

app.post('/api/settings/test-storage', async (_req: Request, res: Response) => {
  const settings = getAppSettings();
  const storageStatus = await inspectStorageStatus(settings, VAULT_DIR);
  res.json({ storageStatus });
});

// ============================================================
// NODES CRUD + SHA-256 HASH DIFFING
// ============================================================
app.get('/api/nodes/:id/revisions', (req: Request, res: Response) => {
  res.json({ revisions: getNodeRevisions(req.params.id) });
});

app.post('/api/nodes', (req: Request, res: Response) => {
  const body = req.body ?? {};
  const title = String(body.title ?? '').trim();
  if (!title) {
    res.status(400).json({ error: 'Title is required.' });
    return;
  }
  const id = `node-${crypto.randomUUID().slice(0, 8)}`;
  const kind = ['person', 'org', 'event', 'receipt', 'note', 'claim', 'flight'].includes(body.kind)
    ? String(body.kind)
    : 'note';
  const status = ['confirmed', 'draft', 'flagged', 'archived'].includes(body.status)
    ? String(body.status)
    : 'confirmed';
  const text = String(body.body ?? '');
  const summary = String(body.summary ?? text.slice(0, 220));
  const x = Number.isFinite(Number(body.x)) ? Number(body.x) : Math.round(240 + Math.random() * 480);
  const y = Number.isFinite(Number(body.y)) ? Number(body.y) : Math.round(140 + Math.random() * 300);
  const zIndex = Number.isFinite(Number(body.z_index)) ? Number(body.z_index) : 10;
  const sourceUrl = sanitizeUrl(body.source_url);
  const eventDate = String(body.event_date ?? '');
  const entities = Array.isArray(body.entities) ? body.entities.map(String) : [];
  const claims = Array.isArray(body.claims) ? body.claims.map(String) : [];
  const vaultFileId = typeof body.vault_file_id === 'string' && body.vault_file_id ? body.vault_file_id : null;
  const hash = sha256(`${title}\n${text}\n${sourceUrl}`);
  const now = new Date().toISOString();

  db.prepare(`
    INSERT INTO nodes (
      id, title, kind, body, summary, x, y, z_index, status, source_url, event_date,
      sha256_hash, prev_sha256_hash, hash_changed, vault_file_id, entities_json, claims_json,
      created_by_agent, created_at, updated_at
    ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, NULL, 0, ?, ?, ?, NULL, ?, ?)
  `).run(
    id, title, kind, text, summary, x, y, zIndex, status, sourceUrl, eventDate,
    hash, vaultFileId, JSON.stringify(entities), JSON.stringify(claims), now, now
  );

  db.prepare(`
    INSERT INTO node_revisions (id, node_id, sha256_hash, snapshot_text, diff_note, created_at)
    VALUES (?, ?, ?, ?, ?, ?)
  `).run(`rev-${crypto.randomUUID().slice(0, 8)}`, id, hash, `${title}\n${text}`.slice(0, 4000), 'Initial capture.', now);

  recomputeScores();
  const row = db.prepare(`SELECT * FROM nodes WHERE id = ?`).get(id) as Record<string, unknown>;
  const vfMap = new Map(getAllVaultFiles().map((v) => [v.id, v]));
  res.status(201).json({ node: hydrateNode(row, vfMap), stats: getWorkspaceStats() });
});

app.patch('/api/nodes/:id', (req: Request, res: Response) => {
  const existing = db.prepare(`SELECT * FROM nodes WHERE id = ?`).get(req.params.id) as Record<string, unknown> | undefined;
  if (!existing) {
    res.status(404).json({ error: 'Node not found.' });
    return;
  }

  const b = req.body ?? {};
  const nextTitle = b.title !== undefined ? String(b.title).trim() || String(existing.title) : String(existing.title);
  const nextKind =
    b.kind !== undefined && ['person', 'org', 'event', 'receipt', 'note', 'claim', 'flight'].includes(b.kind)
      ? String(b.kind)
      : String(existing.kind);
  const nextBody = b.body !== undefined ? String(b.body) : String(existing.body ?? '');
  const nextSummary = b.summary !== undefined ? String(b.summary) : String(existing.summary ?? '');
  const nextX = b.x !== undefined && Number.isFinite(Number(b.x)) ? Number(b.x) : Number(existing.x);
  const nextY = b.y !== undefined && Number.isFinite(Number(b.y)) ? Number(b.y) : Number(existing.y);
  const nextZ = b.z_index !== undefined && Number.isFinite(Number(b.z_index)) ? Number(b.z_index) : Number(existing.z_index);
  const nextStatus =
    b.status !== undefined && ['confirmed', 'draft', 'flagged', 'archived'].includes(b.status)
      ? String(b.status)
      : String(existing.status);
  const nextUrl = b.source_url !== undefined ? sanitizeUrl(b.source_url) : String(existing.source_url ?? '');
  const nextDate = b.event_date !== undefined ? String(b.event_date) : String(existing.event_date ?? '');
  const nextEntities = b.entities !== undefined && Array.isArray(b.entities) ? JSON.stringify(b.entities.map(String)) : String(existing.entities_json ?? '[]');
  const nextClaims = b.claims !== undefined && Array.isArray(b.claims) ? JSON.stringify(b.claims.map(String)) : String(existing.claims_json ?? '[]');
  const nextVaultFileId = b.vault_file_id !== undefined ? (b.vault_file_id ? String(b.vault_file_id) : null) : ((existing.vault_file_id as string | null) ?? null);

  const contentChanged =
    (b.title !== undefined && nextTitle !== String(existing.title)) ||
    (b.body !== undefined && nextBody !== String(existing.body ?? ''));

  let nextHash = String(existing.sha256_hash ?? '');
  let prevHash = (existing.prev_sha256_hash as string | null) ?? null;
  let hashChanged = Number(existing.hash_changed ?? 0);
  const now = new Date().toISOString();

  if (contentChanged) {
    const computed = sha256(`${nextTitle}\n${nextBody}\n${nextUrl}`);
    if (computed !== nextHash) {
      prevHash = nextHash;
      nextHash = computed;
      hashChanged = 1;
      db.prepare(`
        INSERT INTO node_revisions (id, node_id, sha256_hash, snapshot_text, diff_note, created_at)
        VALUES (?, ?, ?, ?, ?, ?)
      `).run(
        `rev-${crypto.randomUUID().slice(0, 8)}`,
        req.params.id,
        computed,
        `${nextTitle}\n${nextBody}`.slice(0, 4000),
        String(b.diff_note || 'SHA-256 content hash changed on edit.'),
        now
      );
    }
  }

  db.prepare(`
    UPDATE nodes SET
      title = ?, kind = ?, body = ?, summary = ?, x = ?, y = ?, z_index = ?,
      status = ?, source_url = ?, event_date = ?, sha256_hash = ?, prev_sha256_hash = ?,
      hash_changed = ?, vault_file_id = ?, entities_json = ?, claims_json = ?, updated_at = ?
    WHERE id = ?
  `).run(
    nextTitle, nextKind, nextBody, nextSummary, nextX, nextY, nextZ,
    nextStatus, nextUrl, nextDate, nextHash, prevHash,
    hashChanged, nextVaultFileId, nextEntities, nextClaims, now, req.params.id
  );

  const needsRescore =
    contentChanged ||
    b.summary !== undefined ||
    b.event_date !== undefined ||
    b.status !== undefined ||
    b.entities !== undefined ||
    b.claims !== undefined;
  if (needsRescore) recomputeScores();

  const updated = db.prepare(`SELECT * FROM nodes WHERE id = ?`).get(req.params.id) as Record<string, unknown>;
  const vfMap = new Map(getAllVaultFiles().map((v) => [v.id, v]));
  res.json({ node: hydrateNode(updated, vfMap), stats: getWorkspaceStats() });
});

app.delete('/api/nodes/:id', (req: Request, res: Response) => {
  db.prepare(`DELETE FROM nodes WHERE id = ?`).run(req.params.id);
  recomputeScores();
  res.json({ deleted: true, stats: getWorkspaceStats() });
});

// ============================================================
// EDGES (PHYSICS RED STRINGS)
// ============================================================
app.post('/api/edges', (req: Request, res: Response) => {
  const b = req.body ?? {};
  const sourceId = String(b.source_id ?? '');
  const targetId = String(b.target_id ?? '');
  if (!sourceId || !targetId || sourceId === targetId) {
    res.status(400).json({ error: 'Valid distinct source_id and target_id required.' });
    return;
  }
  const id = `edge-${crypto.randomUUID().slice(0, 8)}`;
  const status = ['confirmed', 'draft', 'cut'].includes(b.status) ? String(b.status) : 'confirmed';
  const label = String(b.label ?? '').slice(0, 60);
  const reason = String(b.agent_reason ?? 'Manual link.');
  const weight = Math.max(0.2, Math.min(1, Number(b.weight ?? 1)));
  const now = new Date().toISOString();

  db.prepare(`
    INSERT INTO edges (id, source_id, target_id, label, status, agent_reason, weight, created_by_agent, created_at)
    VALUES (?, ?, ?, ?, ?, ?, ?, NULL, ?)
  `).run(id, sourceId, targetId, label, status, reason, weight, now);

  recomputeScores();
  const row = db.prepare(`SELECT * FROM edges WHERE id = ?`).get(id) as Record<string, unknown>;
  res.status(201).json({ edge: hydrateEdge(row), nodes: getAllNodes(), stats: getWorkspaceStats() });
});

app.patch('/api/edges/:id', (req: Request, res: Response) => {
  const existing = db.prepare(`SELECT * FROM edges WHERE id = ?`).get(req.params.id) as Record<string, unknown> | undefined;
  if (!existing) {
    res.status(404).json({ error: 'Edge not found.' });
    return;
  }
  const b = req.body ?? {};
  const label = b.label !== undefined ? String(b.label).slice(0, 60) : String(existing.label ?? '');
  const status =
    b.status !== undefined && ['confirmed', 'draft', 'cut'].includes(b.status)
      ? String(b.status)
      : String(existing.status);
  const reason = b.agent_reason !== undefined ? String(b.agent_reason) : String(existing.agent_reason ?? '');

  db.prepare(`UPDATE edges SET label = ?, status = ?, agent_reason = ? WHERE id = ?`).run(
    label, status, reason, req.params.id
  );
  recomputeScores();
  const updated = db.prepare(`SELECT * FROM edges WHERE id = ?`).get(req.params.id) as Record<string, unknown>;
  res.json({ edge: hydrateEdge(updated), nodes: getAllNodes(), stats: getWorkspaceStats() });
});

app.delete('/api/edges/:id', (req: Request, res: Response) => {
  db.prepare(`DELETE FROM edges WHERE id = ?`).run(req.params.id);
  recomputeScores();
  res.json({ deleted: true, nodes: getAllNodes(), stats: getWorkspaceStats() });
});

// ============================================================
// THE VAULT (LOCAL / MOUNTED HETZNER / WEBDAV)
// ============================================================
app.get('/api/vault', (_req: Request, res: Response) => {
  const settings = getAppSettings();
  res.json({
    vaultFiles: getAllVaultFiles(),
    vaultDir: getActiveVaultDir(settings, VAULT_DIR),
    storageMode: settings.storageMode,
  });
});

app.post('/api/vault/upload', upload.single('file'), async (req: Request, res: Response) => {
  const file = req.file;
  if (!file) {
    res.status(400).json({ error: 'No file uploaded.' });
    return;
  }
  const settings = getAppSettings();
  const activeDir = getActiveVaultDir(settings, VAULT_DIR);
  const fullPath = resolveSafeFilePath(activeDir, file.filename);
  if (!fullPath || !fs.existsSync(fullPath)) {
    res.status(400).json({ error: 'Invalid upload path.' });
    return;
  }

  const buffer = fs.readFileSync(fullPath);
  const hash = sha256(buffer);
  const originalName = path.basename(file.originalname || file.filename);
  const extractedText = extractTextFromFile(fullPath, file.mimetype || '', originalName);
  const now = new Date().toISOString();

  // Push straight to WebDAV if configured in that mode (and clean local spool copy)
  let storedDirLabel = activeDir;
  if (settings.storageMode === 'webdav') {
    try {
      await uploadToWebDav(file.filename, buffer, file.mimetype || 'application/octet-stream');
      storedDirLabel = 'webdav://hetzner-storage-box';
      try {
        fs.unlinkSync(fullPath);
      } catch {
        // Ignore temp cleanup
      }
    } catch (err) {
      try {
        fs.unlinkSync(fullPath);
      } catch {
        // Ignore cleanup
      }
      res.status(502).json({
        error: err instanceof Error ? err.message : 'WebDAV upload failed.',
      });
      return;
    }
  }

  const prior = db
    .prepare(`SELECT * FROM vault_files WHERE original_name = ? ORDER BY created_at DESC LIMIT 1`)
    .get(originalName) as VaultFile | undefined;

  const id = `vf-${crypto.randomUUID().slice(0, 8)}`;
  const prevHash = prior && prior.sha256_hash !== hash ? prior.sha256_hash : prior?.prev_sha256_hash ?? null;
  const versionCount = prior ? prior.version_count + 1 : 1;

  db.prepare(`
    INSERT INTO vault_files (id, original_name, stored_name, mime_type, size_bytes, sha256_hash, prev_sha256_hash, version_count, extracted_text, storage_dir, created_at)
    VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
  `).run(
    id,
    originalName,
    file.filename,
    file.mimetype || 'application/octet-stream',
    file.size,
    hash,
    prevHash,
    versionCount,
    extractedText,
    storedDirLabel,
    now
  );

  const attachNodeId = typeof req.body?.attachNodeId === 'string' ? req.body.attachNodeId : '';
  const spawnCard = String(req.body?.spawnCard ?? 'false') === 'true';
  let updatedNode = null;

  if (attachNodeId) {
    const existingNode = db.prepare(`SELECT * FROM nodes WHERE id = ?`).get(attachNodeId) as Record<string, unknown> | undefined;
    if (existingNode) {
      const hashDiff = prior && prior.sha256_hash !== hash ? 1 : Number(existingNode.hash_changed ?? 0);
      db.prepare(`
        UPDATE nodes SET vault_file_id = ?, prev_sha256_hash = COALESCE(?, prev_sha256_hash), sha256_hash = ?, hash_changed = ?, updated_at = ?
        WHERE id = ?
      `).run(id, prior?.sha256_hash ?? null, hash, hashDiff, now, attachNodeId);

      if (prior && prior.sha256_hash !== hash) {
        db.prepare(`
          INSERT INTO node_revisions (id, node_id, sha256_hash, snapshot_text, diff_note, created_at)
          VALUES (?, ?, ?, ?, ?, ?)
        `).run(
          `rev-${crypto.randomUUID().slice(0, 8)}`,
          attachNodeId,
          hash,
          extractedText.slice(0, 4000) || `Binary upload ${originalName} (${file.size} bytes)`,
          `SHA-256 mismatch on re-uploaded file "${originalName}" (v${versionCount}).`,
          now
        );
      }
      recomputeScores();
      const row = db.prepare(`SELECT * FROM nodes WHERE id = ?`).get(attachNodeId) as Record<string, unknown>;
      updatedNode = hydrateNode(row, new Map(getAllVaultFiles().map((v) => [v.id, v])));
    }
  } else if (spawnCard) {
    const nodeId = `node-${crypto.randomUUID().slice(0, 8)}`;
    const hashChanged = prior && prior.sha256_hash !== hash ? 1 : 0;
    const summary =
      extractedText.slice(0, 220).replace(/\s+/g, ' ').trim() ||
      `Archived in the_vault (${Math.round(file.size / 1024)} KB ${file.mimetype || 'file'}).`;
    db.prepare(`
      INSERT INTO nodes (
        id, title, kind, body, summary, x, y, z_index, status, source_url, event_date,
        sha256_hash, prev_sha256_hash, hash_changed, vault_file_id, entities_json, claims_json,
        created_by_agent, created_at, updated_at
      ) VALUES (?, ?, 'receipt', ?, ?, ?, ?, 15, 'confirmed', '', ?, ?, ?, ?, ?, '[]', '[]', NULL, ?, ?)
    `).run(
      nodeId,
      originalName,
      extractedText.slice(0, 12000),
      summary,
      Number.isFinite(Number(req.body?.x)) ? Number(req.body.x) : 340,
      Number.isFinite(Number(req.body?.y)) ? Number(req.body.y) : 220,
      now,
      hash,
      prevHash,
      hashChanged,
      id,
      now,
      now
    );
    recomputeScores();
    const row = db.prepare(`SELECT * FROM nodes WHERE id = ?`).get(nodeId) as Record<string, unknown>;
    updatedNode = hydrateNode(row, new Map(getAllVaultFiles().map((v) => [v.id, v])));
  }

  const saved = db.prepare(`SELECT * FROM vault_files WHERE id = ?`).get(id) as VaultFile;
  res.status(201).json({
    vaultFile: saved,
    hashChanged: Boolean(prior && prior.sha256_hash !== hash),
    node: updatedNode,
    stats: getWorkspaceStats(),
  });
});

app.get('/api/vault/:id/stream', async (req: Request, res: Response) => {
  const vf = db.prepare(`SELECT * FROM vault_files WHERE id = ?`).get(req.params.id) as VaultFile | undefined;
  if (!vf) {
    res.status(404).json({ error: 'Vault file not found.' });
    return;
  }
  res.setHeader('X-Content-Type-Options', 'nosniff');
  const isHtml = vf.mime_type.toLowerCase().includes('html') || /\.(html|htm)$/i.test(vf.original_name);
  res.setHeader('Content-Type', isHtml ? 'text/plain; charset=utf-8' : vf.mime_type || 'application/octet-stream');
  res.setHeader('Content-Disposition', `inline; filename="${vf.original_name.replace(/"/g, '')}"`);

  if (vf.storage_dir.startsWith('webdav://')) {
    try {
      const buf = await fetchFromWebDav(vf.stored_name);
      res.send(buf);
    } catch (err) {
      res.status(502).json({ error: err instanceof Error ? err.message : 'WebDAV stream failed.' });
    }
    return;
  }

  const fullPath = resolveSafeFilePath(vf.storage_dir || VAULT_DIR, vf.stored_name);
  if (!fullPath || !fs.existsSync(fullPath)) {
    res.status(404).json({ error: 'File missing on storage volume.' });
    return;
  }
  fs.createReadStream(fullPath).pipe(res);
});

app.delete('/api/vault/:id', async (req: Request, res: Response) => {
  const vf = db.prepare(`SELECT * FROM vault_files WHERE id = ?`).get(req.params.id) as VaultFile | undefined;
  if (!vf) {
    res.status(404).json({ error: 'Vault file not found.' });
    return;
  }
  if (vf.storage_dir.startsWith('webdav://')) {
    await deleteFromWebDav(vf.stored_name);
  } else {
    const fullPath = resolveSafeFilePath(vf.storage_dir || VAULT_DIR, vf.stored_name);
    if (fullPath && fs.existsSync(fullPath)) {
      try {
        fs.unlinkSync(fullPath);
      } catch {
        // Ignore cleanup error
      }
    }
  }
  db.prepare(`DELETE FROM vault_files WHERE id = ?`).run(req.params.id);
  res.json({ deleted: true, stats: getWorkspaceStats() });
});

// ============================================================
// AI AGENTS & MULTI-MODEL ROUNDTABLE
// ============================================================
app.post('/api/agents/harvester', async (req: Request, res: Response) => {
  try {
    const result = await runHarvester({
      nodeId: req.body?.nodeId,
      vaultFileId: req.body?.vaultFileId,
      rawText: req.body?.rawText,
      sourceLabel: req.body?.sourceLabel,
    });
    res.json({ ...result, nodes: getAllNodes(), edges: getAllEdges(), agentRuns: getAllAgentRuns(60), stats: getWorkspaceStats() });
  } catch (err) {
    res.status(502).json({ error: err instanceof Error ? err.message : 'Harvester agent error.' });
  }
});

app.post('/api/agents/connector', async (req: Request, res: Response) => {
  try {
    const result = await runConnector({ targetNodeId: req.body?.targetNodeId });
    res.json({ ...result, nodes: getAllNodes(), edges: getAllEdges(), agentRuns: getAllAgentRuns(60), stats: getWorkspaceStats() });
  } catch (err) {
    res.status(502).json({ error: err instanceof Error ? err.message : 'Connector agent error.' });
  }
});

app.post('/api/agents/auditor', async (req: Request, res: Response) => {
  try {
    const result = await runAuditor({ targetNodeId: req.body?.targetNodeId });
    res.json({ ...result, nodes: getAllNodes(), edges: getAllEdges(), agentRuns: getAllAgentRuns(60), stats: getWorkspaceStats() });
  } catch (err) {
    res.status(502).json({ error: err instanceof Error ? err.message : 'Auditor agent error.' });
  }
});

app.get('/api/roundtable', (_req: Request, res: Response) => {
  res.json({ runs: getAllRoundtableRuns(25) });
});

app.post('/api/roundtable/run', async (req: Request, res: Response) => {
  try {
    const run = await runRoundtableDebate({
      topic: req.body?.topic,
      targetNodeId: req.body?.targetNodeId,
      rounds: req.body?.rounds,
      participants: req.body?.participants,
      externalContext: Array.isArray(req.body?.externalContext) ? req.body.externalContext : undefined,
    });
    res.json({ run, runs: getAllRoundtableRuns(25), agentRuns: getAllAgentRuns(60) });
  } catch (err) {
    res.status(502).json({ error: err instanceof Error ? err.message : 'Roundtable run failed.' });
  }
});

app.post('/api/roundtable/:id/apply-leads', (req: Request, res: Response) => {
  const row = db
    .prepare(`SELECT * FROM roundtable_runs WHERE id = ?`)
    .get(req.params.id) as { proposed_leads_json: string; topic: string } | undefined;
  if (!row) {
    res.status(404).json({ error: 'Roundtable transcript not found.' });
    return;
  }

  let leads: Array<{
    type: 'node' | 'edge';
    title?: string;
    kind?: string;
    summary?: string;
    source_id?: string;
    target_id?: string;
    label?: string;
    reason?: string;
  }> = [];
  try {
    leads = JSON.parse(row.proposed_leads_json || '[]');
  } catch {
    leads = [];
  }

  const validNodeIds = new Set(getAllNodes().map((n) => n.id));
  const now = new Date().toISOString();
  let createdNodes = 0;
  let createdEdges = 0;

  for (const l of leads) {
    if (l.type === 'node' && l.title) {
      const id = `node-${crypto.randomUUID().slice(0, 8)}`;
      const kind = ['person', 'org', 'event', 'receipt', 'note', 'claim'].includes(l.kind || '')
        ? String(l.kind)
        : 'note';
      const summary = String(l.summary || `Proposed from roundtable: ${row.topic}`);
      db.prepare(`
        INSERT INTO nodes (
          id, title, kind, body, summary, x, y, z_index, status, source_url, event_date,
          sha256_hash, prev_sha256_hash, hash_changed, vault_file_id, entities_json, claims_json,
          created_by_agent, created_at, updated_at
        ) VALUES (?, ?, ?, ?, ?, ?, ?, 18, 'draft', '', '', ?, NULL, 0, NULL, '[]', '[]', 'roundtable', ?, ?)
      `).run(
        id,
        l.title.slice(0, 120),
        kind,
        summary,
        summary,
        Math.round(300 + Math.random() * 440),
        Math.round(180 + Math.random() * 260),
        sha256(`${l.title}\n${summary}`),
        now,
        now
      );
      createdNodes++;
    } else if (l.type === 'edge' && l.source_id && l.target_id && validNodeIds.has(l.source_id) && validNodeIds.has(l.target_id) && l.source_id !== l.target_id) {
      db.prepare(`
        INSERT INTO edges (id, source_id, target_id, label, status, agent_reason, weight, created_by_agent, created_at)
        VALUES (?, ?, ?, ?, 'draft', ?, 0.78, 'roundtable', ?)
      `).run(
        `edge-${crypto.randomUUID().slice(0, 8)}`,
        l.source_id,
        l.target_id,
        String(l.label || 'roundtable lead').slice(0, 48),
        String(l.reason || `Proposed during multi-model roundtable: ${row.topic}`),
        now
      );
      createdEdges++;
    }
  }

  recomputeScores();
  res.json({
    createdNodes,
    createdEdges,
    nodes: getAllNodes(),
    edges: getAllEdges(),
    stats: getWorkspaceStats(),
  });
});

app.delete('/api/roundtable/:id', (req: Request, res: Response) => {
  db.prepare(`DELETE FROM roundtable_runs WHERE id = ?`).run(req.params.id);
  res.json({ deleted: true, runs: getAllRoundtableRuns(25) });
});

// ============================================================
// AVIATION FLIGHT LOGS & CORRELATION
// ============================================================
app.get('/api/flights', (_req: Request, res: Response) => {
  const flights = getAllFlights();
  const correlations = computeFlightCorrelations(flights, getAllNodes());
  res.json({ flights, correlations });
});

app.get('/api/flights/opensky/config', (_req: Request, res: Response) => {
  res.setHeader('Cache-Control', 'no-store');
  res.json(getPublicOpenSkyConfig());
});

app.patch('/api/flights/opensky/config', (req: Request, res: Response) => {
  try {
    const b = req.body ?? {};
    const updated = updateOpenSkyConfig({
      enabled: typeof b.enabled === 'boolean' ? b.enabled : undefined,
      baseUrl: typeof b.baseUrl === 'string' ? b.baseUrl : undefined,
      tokenUrl: typeof b.tokenUrl === 'string' ? b.tokenUrl : undefined,
      fallbackBaseUrl: typeof b.fallbackBaseUrl === 'string' ? b.fallbackBaseUrl : undefined,
      useFallback: typeof b.useFallback === 'boolean' ? b.useFallback : undefined,
      authMode:
        b.authMode === 'anonymous' || b.authMode === 'basic' || b.authMode === 'oauth2'
          ? b.authMode
          : undefined,
      username: typeof b.username === 'string' ? b.username : undefined,
      password: b.password === null ? null : typeof b.password === 'string' ? b.password : undefined,
      clientId: typeof b.clientId === 'string' ? b.clientId : undefined,
      clientSecret:
        b.clientSecret === null ? null : typeof b.clientSecret === 'string' ? b.clientSecret : undefined,
      useKeygate: typeof b.useKeygate === 'boolean' ? b.useKeygate : undefined,
      authHeader: typeof b.authHeader === 'string' ? b.authHeader : undefined,
      pollIntervalSec: b.pollIntervalSec !== undefined ? Number(b.pollIntervalSec) : undefined,
      maxAircraft: b.maxAircraft !== undefined ? Number(b.maxAircraft) : undefined,
    });
    res.setHeader('Cache-Control', 'no-store');
    res.json(updated);
  } catch (err) {
    res.status(400).json({ error: err instanceof Error ? err.message : 'Invalid OpenSky config.' });
  }
});

app.post('/api/flights/opensky/test', async (_req: Request, res: Response) => {
  try {
    const result = await testOpenSkyConnections();
    res.json(result);
  } catch (err) {
    res.status(500).json({ error: err instanceof Error ? err.message : 'Connection test failed.' });
  }
});

app.get('/api/flights/opensky', async (req: Request, res: Response) => {
  try {
    const q = req.query;
    const region = typeof q.region === 'string' ? q.region : 'global';
    const sourceRaw = typeof q.source === 'string' ? q.source : 'auto';
    const source: 'auto' | 'opensky' | 'adsb_lol' =
      sourceRaw === 'opensky' || sourceRaw === 'adsb_lol' ? sourceRaw : 'auto';
    const lamin = q.lamin !== undefined ? Number(q.lamin) : NaN;
    const lomin = q.lomin !== undefined ? Number(q.lomin) : NaN;
    const lamax = q.lamax !== undefined ? Number(q.lamax) : NaN;
    const lomax = q.lomax !== undefined ? Number(q.lomax) : NaN;
    const force = q.force === '1' || q.force === 'true';

    const data = await getLiveFlights({
      region,
      source,
      lamin: Number.isFinite(lamin) ? lamin : undefined,
      lomin: Number.isFinite(lomin) ? lomin : undefined,
      lamax: Number.isFinite(lamax) ? lamax : undefined,
      lomax: Number.isFinite(lomax) ? lomax : undefined,
      force,
    });
    res.json(data);
  } catch (err) {
    res.status(502).json({ error: err instanceof Error ? err.message : 'Live flight feed unavailable.' });
  }
});

app.get('/api/flights/opensky/aircraft', async (req: Request, res: Response) => {
  try {
    const icao24 = String(req.query.icao24 ?? '').trim();
    const begin = req.query.begin !== undefined ? Number(req.query.begin) : undefined;
    const end = req.query.end !== undefined ? Number(req.query.end) : undefined;
    const hours = req.query.hours !== undefined ? Number(req.query.hours) : undefined;
    const data = await getOpenSkyAircraftFlights({ icao24, begin, end, hours });
    res.json(data);
  } catch (err) {
    const msg = err instanceof Error ? err.message : 'Could not fetch historical flights.';
    const status = /401|403|authenticated|credentials/i.test(msg) ? 401 : 502;
    res.status(status).json({ error: msg, authRequired: status === 401 });
  }
});

app.get('/api/flights/opensky/track', async (req: Request, res: Response) => {
  try {
    const icao24 = String(req.query.icao24 ?? '').trim();
    const time = req.query.time !== undefined ? Number(req.query.time) : 0;
    const data = await getOpenSkyTrack({ icao24, time });
    res.json(data);
  } catch (err) {
    const msg = err instanceof Error ? err.message : 'Could not fetch aircraft track.';
    const status = /401|403|authenticated|credentials/i.test(msg) ? 401 : 502;
    res.status(status).json({ error: msg, authRequired: status === 401 });
  }
});

app.post('/api/flights', (req: Request, res: Response) => {
  const b = req.body ?? {};
  const originCode = String(b.origin_code ?? '').trim().toUpperCase();
  const destCode = String(b.dest_code ?? '').trim().toUpperCase();
  const callsign = String(b.callsign ?? '').trim().toUpperCase();
  if (!callsign || !originCode || !destCode) {
    res.status(400).json({ error: 'callsign, origin_code, and dest_code are required.' });
    return;
  }

  const origHub = lookupHub(originCode);
  const destHub = lookupHub(destCode);
  const oLat = Number.isFinite(Number(b.origin_lat)) ? Number(b.origin_lat) : origHub?.lat ?? NaN;
  const oLon = Number.isFinite(Number(b.origin_lon)) ? Number(b.origin_lon) : origHub?.lon ?? NaN;
  const dLat = Number.isFinite(Number(b.dest_lat)) ? Number(b.dest_lat) : destHub?.lat ?? NaN;
  const dLon = Number.isFinite(Number(b.dest_lon)) ? Number(b.dest_lon) : destHub?.lon ?? NaN;

  if (![oLat, oLon, dLat, dLon].every(Number.isFinite)) {
    res.status(400).json({ error: 'Unknown airport code; provide origin/dest latitude & longitude.' });
    return;
  }

  const id = `flt-${crypto.randomUUID().slice(0, 8)}`;
  const now = new Date().toISOString();
  db.prepare(`
    INSERT INTO flights (
      id, callsign, tail_number, operator, origin_code, dest_code, origin_name, dest_name,
      origin_lat, origin_lon, dest_lat, dest_lon, departure_date, arrival_date, altitude_ft,
      notes, correlated_node_ids_json, source_vault_file_id, created_at
    ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, '[]', NULL, ?)
  `).run(
    id,
    callsign,
    String(b.tail_number ?? callsign).toUpperCase(),
    String(b.operator ?? ''),
    originCode,
    destCode,
    String(b.origin_name ?? origHub?.name ?? originCode),
    String(b.dest_name ?? destHub?.name ?? destCode),
    oLat, oLon, dLat, dLon,
    String(b.departure_date || now),
    String(b.arrival_date ?? ''),
    Number.isFinite(Number(b.altitude_ft)) ? Number(b.altitude_ft) : 39000,
    String(b.notes ?? ''),
    now
  );

  const row = db.prepare(`SELECT * FROM flights WHERE id = ?`).get(id) as Record<string, unknown>;
  const flights = getAllFlights();
  res.status(201).json({
    flight: hydrateFlight(row),
    correlations: computeFlightCorrelations(flights, getAllNodes()),
    stats: getWorkspaceStats(),
  });
});

app.post('/api/flights/import', (req: Request, res: Response) => {
  const csv = String(req.body?.csv ?? '');
  if (!csv.trim()) {
    res.status(400).json({ error: 'CSV content is empty.' });
    return;
  }
  const lines = csv.split(/\r?\n/).filter((l) => l.trim().length > 0);
  if (lines.length < 2) {
    res.status(400).json({ error: 'CSV must include header row and at least one flight row.' });
    return;
  }
  const header = lines[0].split(',').map((h) => h.replace(/"/g, '').trim().toLowerCase());
  const col = (name: string[]) => header.findIndex((h) => name.some((n) => h.includes(n)));
  const iCall = col(['callsign', 'flight']);
  const iTail = col(['tail', 'reg']);
  const iOp = col(['operator', 'owner', 'carrier']);
  const iOrig = col(['origin', 'from', 'dep_code']);
  const iDest = col(['dest', 'to', 'arr_code']);
  const iDate = col(['date', 'departure', 'time']);
  const iAlt = col(['alt', 'fl']);
  const iNotes = col(['note', 'comment', 'remark']);

  const insert = db.prepare(`
    INSERT INTO flights (
      id, callsign, tail_number, operator, origin_code, dest_code, origin_name, dest_name,
      origin_lat, origin_lon, dest_lat, dest_lon, departure_date, arrival_date, altitude_ft,
      notes, correlated_node_ids_json, source_vault_file_id, created_at
    ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, '', ?, ?, '[]', NULL, ?)
  `);

  let imported = 0;
  let skipped = 0;
  const now = new Date().toISOString();

  for (let i = 1; i < lines.length && imported < 200; i++) {
    const vals = lines[i].split(/,(?=(?:(?:[^"]*"){2})*[^"]*$)/).map((c) => c.replace(/^"|"$/g, '').trim());
    const origCode = (vals[iOrig] || '').toUpperCase();
    const destCode = (vals[iDest] || '').toUpperCase();
    const callsign = (vals[iCall] || `FLT${i}`).toUpperCase();
    const oHub = lookupHub(origCode);
    const dHub = lookupHub(destCode);
    if (!oHub || !dHub) {
      skipped++;
      continue;
    }
    insert.run(
      `flt-${crypto.randomUUID().slice(0, 8)}`,
      callsign,
      (vals[iTail] || callsign).toUpperCase(),
      vals[iOp] || '',
      origCode,
      destCode,
      oHub.name,
      dHub.name,
      oHub.lat, oHub.lon, dHub.lat, dHub.lon,
      vals[iDate] || now,
      Number.isFinite(Number(vals[iAlt])) ? Number(vals[iAlt]) : 39000,
      vals[iNotes] || '',
      now
    );
    imported++;
  }

  const flights = getAllFlights();
  res.json({
    imported,
    skipped,
    flights,
    correlations: computeFlightCorrelations(flights, getAllNodes()),
    stats: getWorkspaceStats(),
  });
});

app.delete('/api/flights/:id', (req: Request, res: Response) => {
  db.prepare(`DELETE FROM flights WHERE id = ?`).run(req.params.id);
  const flights = getAllFlights();
  res.json({
    deleted: true,
    flights,
    correlations: computeFlightCorrelations(flights, getAllNodes()),
    stats: getWorkspaceStats(),
  });
});

app.post('/api/flights/:id/spawn-card', (req: Request, res: Response) => {
  const row = db.prepare(`SELECT * FROM flights WHERE id = ?`).get(req.params.id) as Record<string, unknown> | undefined;
  if (!row) {
    res.status(404).json({ error: 'Flight not found.' });
    return;
  }
  const f = hydrateFlight(row);
  const correlation = computeFlightCorrelations([f], getAllNodes())[0];
  const nodeId = `node-${crypto.randomUUID().slice(0, 8)}`;
  const now = new Date().toISOString();
  const title = `Flight Log: ${f.callsign} (${f.origin_code} → ${f.dest_code})`;
  const body = [
    `Tail: ${f.tail_number || 'Unknown'} | Operator: ${f.operator || 'Unknown'}`,
    `Route: ${f.origin_name} (${f.origin_code}) → ${f.dest_name} (${f.dest_code})`,
    `Departure: ${f.departure_date}`,
    `Cruise Altitude: ${f.altitude_ft.toLocaleString()} ft`,
    f.notes ? `\nNotes: ${f.notes}` : '',
  ].join('\n');

  db.prepare(`
    INSERT INTO nodes (
      id, title, kind, body, summary, x, y, z_index, status, source_url, event_date,
      sha256_hash, prev_sha256_hash, hash_changed, vault_file_id, entities_json, claims_json,
      created_by_agent, created_at, updated_at
    ) VALUES (?, ?, 'flight', ?, ?, ?, ?, 18, 'draft', '', ?, ?, NULL, 0, ?, ?, '[]', 'flight_correlator', ?, ?)
  `).run(
    nodeId,
    title,
    body,
    `${f.operator || f.tail_number} departed ${f.origin_code} toward ${f.dest_code} (${f.departure_date.slice(0, 10)}).`,
    260,
    460,
    f.departure_date,
    sha256(`${title}\n${body}`),
    f.source_vault_file_id,
    JSON.stringify([f.callsign, f.tail_number, f.operator, f.origin_code, f.dest_code].filter(Boolean)),
    now,
    now
  );

  const insertEdge = db.prepare(`
    INSERT INTO edges (id, source_id, target_id, label, status, agent_reason, weight, created_by_agent, created_at)
    VALUES (?, ?, ?, ?, 'draft', ?, 0.85, 'flight_correlator', ?)
  `);
  for (const m of correlation.matchedNodes.slice(0, 3)) {
    const label = m.hoursApart !== null && m.hoursApart <= 72 ? `${m.hoursApart}h overlap` : `${m.matchType} match`;
    insertEdge.run(`edge-${crypto.randomUUID().slice(0, 8)}`, nodeId, m.nodeId, label, m.reason, now);
  }

  recomputeScores();
  res.status(201).json({
    nodeId,
    nodes: getAllNodes(),
    edges: getAllEdges(),
    stats: getWorkspaceStats(),
  });
});

app.post('/api/agents/flight-correlate', async (_req: Request, res: Response) => {
  try {
    const result = await runAiFlightCorrelation();
    res.json({
      ...result,
      nodes: getAllNodes(),
      edges: getAllEdges(),
      agentRuns: getAllAgentRuns(60),
      stats: getWorkspaceStats(),
    });
  } catch (err) {
    res.status(502).json({ error: err instanceof Error ? err.message : 'Flight correlator error.' });
  }
});

// ============================================================
// FTS5 INSTANT SEARCH & SINGLE-FILE .DB BACKUP
// ============================================================
app.get('/api/search', (req: Request, res: Response) => {
  const raw = String(req.query.q ?? '').trim();
  if (!raw) {
    res.json({ hits: [] });
    return;
  }
  const ftsQuery = sanitizeFtsQuery(raw);
  const hits: SearchHit[] = [];

  if (ftsQuery) {
    try {
      const rows = db
        .prepare(
          `SELECT n.id, n.title, n.kind, n.status, n.signal_score, n.event_date, n.vault_file_id, n.x, n.y,
                  snippet(nodes_fts, 1, '[', ']', '...', 18) as snippet
           FROM nodes_fts
           JOIN nodes n ON n.rowid = nodes_fts.rowid
           WHERE nodes_fts MATCH ?
           ORDER BY bm25(nodes_fts) ASC
           LIMIT 30`
        )
        .all(ftsQuery) as Array<Record<string, unknown>>;

      for (const r of rows) {
        hits.push({
          id: String(r.id),
          title: String(r.title),
          kind: String(r.kind) as SearchHit['kind'],
          status: String(r.status) as SearchHit['status'],
          signal_score: Number(r.signal_score ?? 0),
          event_date: String(r.event_date ?? ''),
          snippet: String(r.snippet ?? ''),
          vault_file_id: (r.vault_file_id as string | null) ?? null,
          hit_type: 'node',
          x: Number(r.x ?? 0),
          y: Number(r.y ?? 0),
        });
      }
    } catch {
      const like = `%${raw}%`;
      const rows = db
        .prepare(
          `SELECT id, title, kind, status, signal_score, event_date, vault_file_id, x, y, summary as snippet
           FROM nodes
           WHERE title LIKE ? OR body LIKE ? OR summary LIKE ?
           LIMIT 30`
        )
        .all(like, like, like) as Array<Record<string, unknown>>;
      for (const r of rows) {
        hits.push({
          id: String(r.id),
          title: String(r.title),
          kind: String(r.kind) as SearchHit['kind'],
          status: String(r.status) as SearchHit['status'],
          signal_score: Number(r.signal_score ?? 0),
          event_date: String(r.event_date ?? ''),
          snippet: String(r.snippet ?? ''),
          vault_file_id: (r.vault_file_id as string | null) ?? null,
          hit_type: 'node',
          x: Number(r.x ?? 0),
          y: Number(r.y ?? 0),
        });
      }
    }
  }

  const like = `%${raw}%`;
  const fRows = db
    .prepare(
      `SELECT id, callsign, tail_number, operator, origin_code, dest_code, departure_date, notes
       FROM flights
       WHERE callsign LIKE ? OR tail_number LIKE ? OR operator LIKE ? OR origin_code LIKE ? OR dest_code LIKE ? OR notes LIKE ?
       LIMIT 15`
    )
    .all(like, like, like, like, like, like) as Array<Record<string, unknown>>;
  for (const f of fRows) {
    hits.push({
      id: String(f.id),
      title: `Flight ${String(f.callsign)} (${String(f.origin_code)} → ${String(f.dest_code)})`,
      kind: 'flight',
      status: 'confirmed',
      signal_score: 0,
      event_date: String(f.departure_date ?? ''),
      snippet: `${String(f.operator || f.tail_number)} — ${String(f.notes || '').slice(0, 140)}`,
      vault_file_id: null,
      hit_type: 'flight',
    });
  }

  res.json({ hits });
});

// ============================================================
// IN-APP BROWSER GRAB (READABILITY / CHEERIO / YOUTUBE TRANSCRIPT)
// ============================================================
app.post('/api/grab', async (req: Request, res: Response) => {
  const url = String(req.body?.url ?? '').trim();
  if (!url) {
    res.status(400).json({ error: 'URL is required.' });
    return;
  }
  try {
    const browserSettings = loadLlmConfig().browser;
    const result = await grabUrlContent(url, browserSettings);
    res.json(result);
  } catch (err) {
    const msg = err instanceof Error ? err.message : 'Failed to extract page content.';
    const status = /blocked|invalid|only http/i.test(msg) ? 400 : 502;
    res.status(status).json({ error: msg });
  }
});

// ============================================================
// MULTI-PROVIDER WEB SEARCH (DYNAMIC KEYS + AUTOMATIC FAILOVER)
// ============================================================
function assertSearchProvider(raw: string): SearchProviderId | null {
  return SEARCH_PROVIDER_ORDER.includes(raw as SearchProviderId) ? (raw as SearchProviderId) : null;
}

app.get('/api/search/config', (_req: Request, res: Response) => {
  res.json(getPublicSearchConfig());
});

app.patch('/api/search/config/tuning', (req: Request, res: Response) => {
  try {
    res.json(updateSearchTuning(req.body ?? {}));
  } catch (err) {
    res.status(400).json({ error: err instanceof Error ? err.message : 'Invalid search tuning.' });
  }
});

app.post('/api/search/config/reset-cooldowns', (_req: Request, res: Response) => {
  res.json(resetAllSearchCooldowns());
});

app.patch('/api/search/config/order', (req: Request, res: Response) => {
  const order: string[] = Array.isArray(req.body?.providerOrder)
    ? req.body.providerOrder.map((v: unknown) => String(v))
    : [];
  const valid = order.filter((id): id is SearchProviderId => SEARCH_PROVIDER_ORDER.includes(id as SearchProviderId));
  res.json(reorderProviders(valid));
});

app.patch('/api/search/config/:provider', (req: Request, res: Response) => {
  const provider = assertSearchProvider(req.params.provider);
  if (!provider) {
    res.status(400).json({ error: 'Unknown search provider.' });
    return;
  }
  res.json(
    updateProviderMeta(provider, {
      enabled: typeof req.body?.enabled === 'boolean' ? req.body.enabled : undefined,
      baseUrl: typeof req.body?.baseUrl === 'string' ? req.body.baseUrl : undefined,
      useKeygate: typeof req.body?.useKeygate === 'boolean' ? req.body.useKeygate : undefined,
      authHeader: typeof req.body?.authHeader === 'string' ? req.body.authHeader : undefined,
    })
  );
});

app.post('/api/search/config/:provider/keys', (req: Request, res: Response) => {
  const provider = assertSearchProvider(req.params.provider);
  if (!provider) {
    res.status(400).json({ error: 'Unknown search provider.' });
    return;
  }
  try {
    const config = addSearchKey(provider, {
      label: req.body?.label,
      apiKey: String(req.body?.apiKey ?? ''),
      baseUrl: typeof req.body?.baseUrl === 'string' ? req.body.baseUrl : undefined,
      useKeygate: Boolean(req.body?.useKeygate),
      authHeader: typeof req.body?.authHeader === 'string' ? req.body.authHeader : undefined,
    });
    res.status(201).json(config);
  } catch (err) {
    res.status(400).json({ error: err instanceof Error ? err.message : 'Could not add key.' });
  }
});

app.patch('/api/search/config/:provider/keys/:keyId', (req: Request, res: Response) => {
  const provider = assertSearchProvider(req.params.provider);
  if (!provider) {
    res.status(400).json({ error: 'Unknown search provider.' });
    return;
  }
  try {
    const config = updateSearchKey(provider, req.params.keyId, {
      label: typeof req.body?.label === 'string' ? req.body.label : undefined,
      enabled: typeof req.body?.enabled === 'boolean' ? req.body.enabled : undefined,
      apiKey: typeof req.body?.apiKey === 'string' ? req.body.apiKey : undefined,
      baseUrl: typeof req.body?.baseUrl === 'string' ? req.body.baseUrl : undefined,
      useKeygate: typeof req.body?.useKeygate === 'boolean' ? req.body.useKeygate : undefined,
      authHeader: typeof req.body?.authHeader === 'string' ? req.body.authHeader : undefined,
      cooldownOverrideSec:
        req.body?.cooldownOverrideSec === null || req.body?.cooldownOverrideSec === '' || req.body?.cooldownOverrideSec === undefined
          ? req.body?.cooldownOverrideSec === undefined
            ? undefined
            : null
          : Number(req.body.cooldownOverrideSec),
    });
    res.json(config);
  } catch (err) {
    res.status(404).json({ error: err instanceof Error ? err.message : 'Key not found.' });
  }
});

app.post('/api/search/config/:provider/keys/:keyId/clear-cooldown', (req: Request, res: Response) => {
  const provider = assertSearchProvider(req.params.provider);
  if (!provider) {
    res.status(400).json({ error: 'Unknown search provider.' });
    return;
  }
  try {
    res.json(clearSearchKeyCooldown(provider, req.params.keyId));
  } catch (err) {
    res.status(404).json({ error: err instanceof Error ? err.message : 'Key not found.' });
  }
});

app.post('/api/search/config/:provider/keys/reorder', (req: Request, res: Response) => {
  const provider = assertSearchProvider(req.params.provider);
  if (!provider) {
    res.status(400).json({ error: 'Unknown search provider.' });
    return;
  }
  const orderedIds = Array.isArray(req.body?.orderedIds) ? req.body.orderedIds.map(String) : [];
  res.json(reorderSearchKeys(provider, orderedIds));
});

app.delete('/api/search/config/:provider/keys/:keyId', (req: Request, res: Response) => {
  const provider = assertSearchProvider(req.params.provider);
  if (!provider) {
    res.status(400).json({ error: 'Unknown search provider.' });
    return;
  }
  res.json(deleteSearchKey(provider, req.params.keyId));
});

app.post('/api/search/config/:provider/keys/:keyId/test', async (req: Request, res: Response) => {
  const provider = assertSearchProvider(req.params.provider);
  if (!provider) {
    res.status(400).json({ error: 'Unknown search provider.' });
    return;
  }
  try {
    const result = await testSavedSearchKey(provider, req.params.keyId);
    res.status(result.ok ? 200 : 502).json(result);
  } catch (err) {
    res.status(404).json({ error: err instanceof Error ? err.message : 'Key test failed.' });
  }
});

app.post('/api/search', async (req: Request, res: Response) => {
  const query = String(req.body?.query ?? '').trim();
  if (!query) {
    res.status(400).json({ error: 'Query is required.' });
    return;
  }
  const rawProv = req.body?.provider ? String(req.body.provider).trim() : '';
  const provider = rawProv ? assertSearchProvider(rawProv) || undefined : undefined;
  const maxResults = Number.isFinite(Number(req.body?.maxResults)) ? Number(req.body.maxResults) : 8;
  try {
    const response = await runMultiSearch({ query, provider, maxResults });
    res.json(response);
  } catch (err) {
    res.status(502).json({ error: err instanceof Error ? err.message : 'Search failed.' });
  }
});

// ============================================================
// NEWS WALL (MULTI-FEED NEWSAPI.ORG, THENEWSAPI.COM, RSS, CUSTOM JSON)
// ============================================================
app.get('/api/news/config', (_req: Request, res: Response) => {
  res.setHeader('Cache-Control', 'no-store');
  res.json(getPublicNewsConfig());
});

app.patch('/api/news/settings', (req: Request, res: Response) => {
  try {
    res.json(updateNewsWallSettings(req.body ?? {}));
  } catch (err) {
    res.status(400).json({ error: err instanceof Error ? err.message : 'Invalid news wall settings.' });
  }
});

app.get('/api/news/articles', async (req: Request, res: Response) => {
  const force = String(req.query.force ?? '') === 'true';
  const feedId = req.query.feedId ? String(req.query.feedId).trim() : undefined;
  try {
    const result = await fetchAllNewsArticles({ force, feedId });
    res.json(result);
  } catch (err) {
    res.status(502).json({ error: err instanceof Error ? err.message : 'Failed to fetch news articles.' });
  }
});

app.post('/api/news/feeds', (req: Request, res: Response) => {
  try {
    res.status(201).json(addNewsFeed(req.body ?? {}));
  } catch (err) {
    res.status(400).json({ error: err instanceof Error ? err.message : 'Could not add news feed.' });
  }
});

app.post('/api/news/feeds/reorder', (req: Request, res: Response) => {
  const orderedIds = Array.isArray(req.body?.orderedIds) ? req.body.orderedIds.map(String) : [];
  res.json(reorderNewsFeeds(orderedIds));
});

app.patch('/api/news/feeds/:id', (req: Request, res: Response) => {
  try {
    res.json(updateNewsFeed(req.params.id, req.body ?? {}));
  } catch (err) {
    const msg = err instanceof Error ? err.message : 'Could not update feed.';
    res.status(/not found/i.test(msg) ? 404 : 400).json({ error: msg });
  }
});

app.post('/api/news/feeds/:id/reveal', (req: Request, res: Response) => {
  res.setHeader('Cache-Control', 'no-store');
  try {
    res.json(revealNewsFeedKey(req.params.id));
  } catch (err) {
    res.status(404).json({ error: err instanceof Error ? err.message : 'Feed not found.' });
  }
});

app.post('/api/news/feeds/:id/refresh', async (req: Request, res: Response) => {
  try {
    const result = await fetchFeedArticles(req.params.id, { force: true });
    res.json(result);
  } catch (err) {
    const msg = err instanceof Error ? err.message : 'Feed refresh failed.';
    res.status(/not found/i.test(msg) ? 404 : 502).json({ error: msg });
  }
});

app.delete('/api/news/feeds/:id', (req: Request, res: Response) => {
  res.json(deleteNewsFeed(req.params.id));
});

// ============================================================
// FOLLOW THE MONEY: INTEL APIs, WATCHLIST, MONEY MAP & AI BRIEF
// ============================================================
const VALID_INTEL_CATEGORIES = new Set<IntelCategory>([
  'asset_manager',
  'banking',
  'policy',
  'foundation',
  'defense_tech',
  'gov_agency',
  'politician',
  'lobbying_firm',
  'parent_org',
  'other',
]);

const VALID_EDGE_TYPES = new Set<IntelEdgeType>([
  'owns_13f',
  'federal_contract',
  'grant_990',
  'lobbying_spend',
  'pac_donation',
  'revolving_door',
  'board_overlap',
  'parent_subsidiary',
]);

app.get('/api/intel/presets', (_req: Request, res: Response) => {
  res.json({
    presets: [
      {
        id: FOLLOW_THE_MONEY_PRESET_ID,
        name: FOLLOW_THE_MONEY_PRESET_NAME,
        prompt: FOLLOW_THE_MONEY_SYSTEM_PROMPT,
      },
    ],
  });
});

// ============================================================
// KEYGATE / UNIFIED API GATEWAY CONFIG
// ============================================================
app.get('/api/gateway/config', (_req: Request, res: Response) => {
  res.setHeader('Cache-Control', 'no-store');
  res.json(getPublicGatewayConfig());
});

app.patch('/api/gateway/config', (req: Request, res: Response) => {
  try {
    const b = (req.body ?? {}) as Record<string, unknown>;
    const updated = updateGatewayConfig({
      ...(typeof b.enabled === 'boolean' ? { enabled: b.enabled } : {}),
      ...(typeof b.baseUrl === 'string' ? { baseUrl: b.baseUrl } : {}),
      ...(b.apiKey === null || typeof b.apiKey === 'string' ? { apiKey: b.apiKey as string | null } : {}),
      ...(typeof b.authHeader === 'string' ? { authHeader: b.authHeader } : {}),
      ...(typeof b.authPrefix === 'string' ? { authPrefix: b.authPrefix } : {}),
      ...(typeof b.queryParamKey === 'string' ? { queryParamKey: b.queryParamKey } : {}),
      ...(typeof b.allowPrivateHost === 'boolean' ? { allowPrivateHost: b.allowPrivateHost } : {}),
    });
    res.json(updated);
  } catch (err) {
    res.status(400).json({ error: err instanceof Error ? err.message : 'Invalid gateway config.' });
  }
});

app.post('/api/gateway/reveal', (_req: Request, res: Response) => {
  res.setHeader('Cache-Control', 'no-store');
  res.json({ apiKey: revealGatewayApiKey() });
});

app.post('/api/gateway/test', async (req: Request, res: Response) => {
  const testPath = typeof req.body?.testPath === 'string' ? req.body.testPath : '';
  const result = await testGatewayConnection(testPath);
  res.status(result.ok ? 200 : 502).json(result);
});

app.post('/api/gateway/route-all', (req: Request, res: Response) => {
  const useKeygate = typeof req.body?.useKeygate === 'boolean' ? req.body.useKeygate : true;
  const applyBaseUrl = Boolean(req.body?.applyBaseUrl);
  const gw = getPublicGatewayConfig();
  const base = gw.baseUrl.replace(/\/+$/, '');

  // Enable/disable Use Keygate on all Search providers
  for (const provId of SEARCH_PROVIDER_ORDER) {
    updateProviderMeta(provId, { useKeygate });
  }
  // Enable/disable Use Keygate on all 7 Intel connectors
  const intelIds = ['sec_edgar', 'usaspending', 'propublica_990', 'littlesis', 'gleif', 'senate_lda', 'openfec'] as const;
  const connectorsPatch: Record<string, { useKeygate: boolean }> = {};
  for (const id of intelIds) connectorsPatch[id] = { useKeygate };
  updateIntelConfig({ connectors: connectorsPatch });

  // Enable/disable Use Keygate on all existing LLM keys (and optionally point baseUrl to Keygate)
  const llmCfg = loadLlmConfig();
  for (const k of llmCfg.keys) {
    updateLlmKey(k.id, {
      useKeygate,
      ...(applyBaseUrl && base ? { baseUrl: base } : {}),
    });
  }

  // Enable/disable Use Keygate on News feeds (non-public APIs)
  const newsCfg = loadNewsConfig();
  for (const f of newsCfg.feeds) {
    if (f.type === 'newsapi_org' || f.type === 'thenewsapi' || f.type === 'custom_json') {
      updateNewsFeed(f.id, { useKeygate } as Parameters<typeof updateNewsFeed>[1]);
    }
  }

  res.json({ ok: true, useKeygate, applyBaseUrl, baseUrl: base });
});

app.get('/api/intel/config', (_req: Request, res: Response) => {
  res.json(getPublicIntelConfig());
});

app.patch('/api/intel/config', (req: Request, res: Response) => {
  const b = (req.body ?? {}) as Record<string, unknown>;
  const updated = updateIntelConfig({
    ...(typeof b.secUserAgent === 'string' ? { secUserAgent: b.secUserAgent } : {}),
    ...(typeof b.cacheTtlMinutes === 'number' ? { cacheTtlMinutes: b.cacheTtlMinutes } : {}),
    ...(b.openFecApiKey === null || typeof b.openFecApiKey === 'string'
      ? { openFecApiKey: b.openFecApiKey as string | null }
      : {}),
    ...(b.littleSisApiKey === null || typeof b.littleSisApiKey === 'string'
      ? { littleSisApiKey: b.littleSisApiKey as string | null }
      : {}),
    ...(b.connectors && typeof b.connectors === 'object'
      ? { connectors: b.connectors as Parameters<typeof updateIntelConfig>[0]['connectors'] }
      : {}),
  });
  res.json(updated);
});

app.post('/api/intel/cache/clear', (_req: Request, res: Response) => {
  const removed = clearIntelCache();
  res.json({ removed, config: getPublicIntelConfig() });
});

// Individual Primary-Source API Connectors
app.get('/api/intel/sec/search', async (req: Request, res: Response) => {
  try {
    const q = String(req.query.q || '').trim();
    const force = req.query.force === '1' || req.query.force === 'true';
    if (!q) {
      res.status(400).json({ error: 'Query parameter q is required.' });
      return;
    }
    res.json(await searchSecEntities(q, force));
  } catch (err) {
    res.status(502).json({ error: err instanceof Error ? err.message : 'SEC search failed.' });
  }
});

app.get('/api/intel/sec/filings', async (req: Request, res: Response) => {
  try {
    const cik = String(req.query.cik || '').trim();
    const force = req.query.force === '1' || req.query.force === 'true';
    if (!cik) {
      res.status(400).json({ error: 'Query parameter cik is required.' });
      return;
    }
    res.json(await getSecFilings(cik, force));
  } catch (err) {
    res.status(502).json({ error: err instanceof Error ? err.message : 'SEC filings fetch failed.' });
  }
});

app.post('/api/intel/contracts', async (req: Request, res: Response) => {
  try {
    const name = String(req.body?.name || req.body?.q || '').trim();
    const force = Boolean(req.body?.force);
    if (!name) {
      res.status(400).json({ error: 'Recipient name is required.' });
      return;
    }
    res.json(await searchFederalContracts(name, force));
  } catch (err) {
    res.status(502).json({ error: err instanceof Error ? err.message : 'USAspending query failed.' });
  }
});

app.get('/api/intel/nonprofits', async (req: Request, res: Response) => {
  try {
    const q = String(req.query.q || '').trim();
    const ein = String(req.query.ein || '').trim() || undefined;
    const force = req.query.force === '1' || req.query.force === 'true';
    if (!q && !ein) {
      res.status(400).json({ error: 'Query parameter q or ein is required.' });
      return;
    }
    res.json(await searchNonprofits(q, ein, force));
  } catch (err) {
    res.status(502).json({ error: err instanceof Error ? err.message : 'ProPublica 990 lookup failed.' });
  }
});

app.get('/api/intel/littlesis', async (req: Request, res: Response) => {
  try {
    const q = String(req.query.q || '').trim();
    const force = req.query.force === '1' || req.query.force === 'true';
    if (!q) {
      res.status(400).json({ error: 'Query parameter q is required.' });
      return;
    }
    res.json(await searchLittleSis(q, force));
  } catch (err) {
    res.status(502).json({ error: err instanceof Error ? err.message : 'LittleSis lookup failed.' });
  }
});

app.get('/api/intel/gleif', async (req: Request, res: Response) => {
  try {
    const q = String(req.query.q || '').trim();
    const force = req.query.force === '1' || req.query.force === 'true';
    if (!q) {
      res.status(400).json({ error: 'Query parameter q is required.' });
      return;
    }
    res.json(await searchGleif(q, force));
  } catch (err) {
    res.status(502).json({ error: err instanceof Error ? err.message : 'GLEIF lookup failed.' });
  }
});

app.get('/api/intel/lobbying', async (req: Request, res: Response) => {
  try {
    const q = String(req.query.q || '').trim();
    const force = req.query.force === '1' || req.query.force === 'true';
    if (!q) {
      res.status(400).json({ error: 'Query parameter q is required.' });
      return;
    }
    res.json(await searchSenateLobbying(q, force));
  } catch (err) {
    res.status(502).json({ error: err instanceof Error ? err.message : 'Senate LDA lookup failed.' });
  }
});

app.get('/api/intel/fec', async (req: Request, res: Response) => {
  try {
    const q = String(req.query.q || '').trim();
    const force = req.query.force === '1' || req.query.force === 'true';
    if (!q) {
      res.status(400).json({ error: 'Query parameter q is required.' });
      return;
    }
    res.json(await searchOpenFec(q, force));
  } catch (err) {
    res.status(502).json({ error: err instanceof Error ? err.message : 'OpenFEC lookup failed.' });
  }
});

// Unified Concurrent Dossier Lookup
app.post('/api/intel/dossier', async (req: Request, res: Response) => {
  try {
    const b = (req.body ?? {}) as Record<string, unknown>;
    const entityName = String(b.entityName || '').trim();
    if (!entityName) {
      res.status(400).json({ error: 'entityName is required.' });
      return;
    }
    const dossier = await buildEntityDossier({
      entityName,
      entityId: typeof b.entityId === 'string' ? b.entityId : undefined,
      cik: typeof b.cik === 'string' ? b.cik : undefined,
      ein: typeof b.ein === 'string' ? b.ein : undefined,
      force: Boolean(b.force),
    });
    res.json(dossier);
  } catch (err) {
    res.status(500).json({ error: err instanceof Error ? err.message : 'Dossier lookup failed.' });
  }
});

// AI Follow-the-Money Brief (via existing LLM Auto-Failover Router)
app.post('/api/intel/brief', async (req: Request, res: Response) => {
  try {
    const b = (req.body ?? {}) as Record<string, unknown>;
    const entityId = typeof b.entityId === 'string' ? b.entityId : undefined;
    const entityName = String(b.entityName || '').trim();
    const existing = entityId ? loadWatchlist().find((e) => e.id === entityId) : undefined;
    const finalName = entityName || existing?.name || '';
    if (!finalName) {
      res.status(400).json({ error: 'entityName or valid entityId is required.' });
      return;
    }
    const receipts = Array.isArray(b.receipts) ? b.receipts : existing?.receipts || [];
    const notes = typeof b.notes === 'string' ? b.notes : existing?.notes || '';
    const out = await generateFollowTheMoneyBrief({
      entityId: entityId || existing?.id,
      entityName: finalName,
      receipts,
      notes,
    });
    res.json(out);
  } catch (err) {
    res.status(502).json({ error: err instanceof Error ? err.message : 'AI brief generation failed.' });
  }
});

// Entity Watchlist CRUD
app.get('/api/intel/watchlist', (_req: Request, res: Response) => {
  res.json({ entities: loadWatchlist() });
});

app.post('/api/intel/watchlist', (req: Request, res: Response) => {
  const b = (req.body ?? {}) as Record<string, unknown>;
  const name = String(b.name || '').trim();
  if (!name) {
    res.status(400).json({ error: 'Entity name is required.' });
    return;
  }
  const catRaw = String(b.category || 'other') as IntelCategory;
  const category = VALID_INTEL_CATEGORIES.has(catRaw) ? catRaw : 'other';
  const tags = Array.isArray(b.tags)
    ? b.tags.map(String)
    : typeof b.tags === 'string'
    ? b.tags.split(',')
    : [];

  const entity = addWatchlistEntity({
    name,
    category,
    ticker: typeof b.ticker === 'string' ? b.ticker : undefined,
    cik: typeof b.cik === 'string' ? b.cik : undefined,
    ein: typeof b.ein === 'string' ? b.ein : undefined,
    lei: typeof b.lei === 'string' ? b.lei : undefined,
    tags,
    notes: typeof b.notes === 'string' ? b.notes : '',
  });
  res.status(201).json({ entity, entities: loadWatchlist() });
});

app.patch('/api/intel/watchlist/:id', (req: Request, res: Response) => {
  const b = (req.body ?? {}) as Record<string, unknown>;
  const patch: Parameters<typeof updateWatchlistEntity>[1] = {};
  if (typeof b.name === 'string') patch.name = b.name;
  if (typeof b.category === 'string' && VALID_INTEL_CATEGORIES.has(b.category as IntelCategory)) {
    patch.category = b.category as IntelCategory;
  }
  if (typeof b.ticker === 'string') patch.ticker = b.ticker;
  if (typeof b.cik === 'string') patch.cik = b.cik;
  if (typeof b.ein === 'string') patch.ein = b.ein;
  if (typeof b.lei === 'string') patch.lei = b.lei;
  if (typeof b.notes === 'string') patch.notes = b.notes;
  if (Array.isArray(b.tags)) patch.tags = b.tags.map(String);
  else if (typeof b.tags === 'string') patch.tags = b.tags.split(',');

  const updated = updateWatchlistEntity(req.params.id, patch);
  if (!updated) {
    res.status(404).json({ error: 'Watchlist entity not found.' });
    return;
  }
  res.json({ entity: updated, entities: loadWatchlist() });
});

app.delete('/api/intel/watchlist/:id', (req: Request, res: Response) => {
  const removed = deleteWatchlistEntity(req.params.id);
  if (!removed) {
    res.status(404).json({ error: 'Watchlist entity not found.' });
    return;
  }
  res.json({ ok: true, entities: loadWatchlist() });
});

// Money Map Graph & Manual Edge CRUD
app.get('/api/intel/map', (_req: Request, res: Response) => {
  res.json(getMoneyMapSnapshot());
});

app.get('/api/intel/edges', (_req: Request, res: Response) => {
  res.json({ edges: listAllEdges() });
});

app.post('/api/intel/edges', (req: Request, res: Response) => {
  const b = (req.body ?? {}) as Record<string, unknown>;
  const sourceLabel = String(b.sourceLabel || '').trim();
  const targetLabel = String(b.targetLabel || '').trim();
  if (!sourceLabel || !targetLabel) {
    res.status(400).json({ error: 'Both source and target entity names are required.' });
    return;
  }
  const typeRaw = String(b.type || 'board_overlap') as IntelEdgeType;
  const type = VALID_EDGE_TYPES.has(typeRaw) ? typeRaw : 'board_overlap';
  const safeLink = sanitizeUrl(b.url);
  const edge = addManualEdge({
    sourceId: typeof b.sourceId === 'string' ? b.sourceId : undefined,
    sourceLabel,
    sourceCategory:
      typeof b.sourceCategory === 'string' && VALID_INTEL_CATEGORIES.has(b.sourceCategory as IntelCategory)
        ? (b.sourceCategory as IntelCategory)
        : 'other',
    targetId: typeof b.targetId === 'string' ? b.targetId : undefined,
    targetLabel,
    targetCategory:
      typeof b.targetCategory === 'string' && VALID_INTEL_CATEGORIES.has(b.targetCategory as IntelCategory)
        ? (b.targetCategory as IntelCategory)
        : 'other',
    type,
    amountUsd: typeof b.amountUsd === 'number' && Number.isFinite(b.amountUsd) ? b.amountUsd : null,
    date: typeof b.date === 'string' ? b.date : undefined,
    summary: typeof b.summary === 'string' ? b.summary : undefined,
    billOrCommittee: typeof b.billOrCommittee === 'string' ? b.billOrCommittee : undefined,
    filingType: typeof b.filingType === 'string' ? b.filingType : undefined,
    url: safeLink,
    revolvingDoor: Boolean(b.revolvingDoor),
  });
  res.status(201).json({ edge, map: getMoneyMapSnapshot() });
});

app.delete('/api/intel/edges/:id', (req: Request, res: Response) => {
  deleteMoneyMapEdge(req.params.id);
  res.json({ ok: true, map: getMoneyMapSnapshot() });
});

app.get('/api/backup/db', async (_req: Request, res: Response) => {
  const dateStr = new Date().toISOString().slice(0, 10);
  const tmpBackup = path.resolve(path.dirname(DB_PATH), `backup-${crypto.randomUUID()}.db`);
  try {
    await db.backup(tmpBackup);
    res.setHeader('Content-Type', 'application/x-sqlite3');
    res.setHeader('Content-Disposition', `attachment; filename="walla_walla_${dateStr}.db"`);
    const stream = fs.createReadStream(tmpBackup);
    stream.on('close', () => {
      try {
        if (fs.existsSync(tmpBackup)) fs.unlinkSync(tmpBackup);
      } catch {
        // Ignore cleanup
      }
    });
    stream.pipe(res);
  } catch (err) {
    res.status(500).json({ error: err instanceof Error ? err.message : 'Backup failed.' });
  }
});

// ============================================================
// VITE DEV MIDDLEWARE / PRODUCTION STATIC SERVING
// ============================================================
async function start() {
  const port = Number(process.env.PORT || 7001);
  if (process.env.NODE_ENV !== 'production') {
    const vite = await createViteServer({
      server: { middlewareMode: true, hmr: false},
      appType: 'spa',
    });
    app.use(vite.middlewares);
  } else {
    const distDir = path.resolve('dist');
    app.use(express.static(distDir));
    app.get('*', (_req, res) => {
      res.sendFile(path.join(distDir, 'index.html'));
    });
  }

  const httpServer = http.createServer((req, res) => {
    if (bareServer.shouldRoute(req)) {
      bareServer.routeRequest(req, res);
    } else {
      app(req, res);
    }
  });

  httpServer.on('upgrade', (req, socket, head) => {
    if (bareServer.shouldRoute(req)) {
      bareServer.routeUpgrade(req, socket, head);
    } else {
      socket.end();
    }
  });

  httpServer.listen(port, '0.0.0.0', () => {
    console.log(`Walla Walla running on http://localhost:${port} (bare proxy mounted at /bare/)`);
  });
}

start();
