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
  if (forbiddenKeys.some((k
