import Database from 'better-sqlite3';
import crypto from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';
import type {
  AgentRun,
  AppSettings,
  FlightLog,
  NodeRevision,
  RoundtableMessage,
  RoundtableParticipant,
  RoundtableProposedLead,
  RoundtableRun,
  StorageMode,
  VaultFile,
  WallEdge,
  WallNode,
  WorkspaceStats,
} from '../src/types';
import { computeAllScores, type ScorableEdge, type ScorableNode } from './scoreEngine';

export const VAULT_DIR = path.resolve(process.env.VAULT_DIR || './the_vault');
export const DB_PATH = path.resolve(process.env.DB_PATH || './data/walla_walla.db');

fs.mkdirSync(VAULT_DIR, { recursive: true });
fs.mkdirSync(path.dirname(DB_PATH), { recursive: true });

export const db = new Database(DB_PATH);
db.pragma('journal_mode = WAL');
db.pragma('foreign_keys = ON');

export function sha256(content: string | Buffer): string {
  return crypto.createHash('sha256').update(content).digest('hex');
}

export function getDefaultSettings(): AppSettings {
  const envMode = (process.env.VAULT_MODE || 'local') as StorageMode;
  const validModes: StorageMode[] = ['local', 'hetzner_mount', 'webdav', 's3'];
  const storageMode = validModes.includes(envMode) ? envMode : 'local';

  return {
    storageMode,
    vaultMountPath: VAULT_DIR,
    maxUploadMb: 50,
    providers: {
      gemini: { defaultModel: 'gemini-helium' },
      deepseek: {
        baseUrl: process.env.DEEPSEEK_BASE_URL || 'https://api.deepseek.com',
        defaultModel: process.env.DEEPSEEK_MODEL || 'deepseek-chat',
      },
      nanogpt: {
        baseUrl: process.env.NANOGPT_BASE_URL || 'https://nano-gpt.com/api/v1',
        defaultModel: process.env.NANOGPT_MODEL || 'deepseek-chat',
      },
      custom: {
        baseUrl: process.env.CUSTOM_AI_BASE_URL || '',
        defaultModel: process.env.CUSTOM_AI_MODEL || '',
      },
    },
    agents: {
      harvester: { provider: 'gemini', model: 'gemini-helium' },
      connector: { provider: 'gemini', model: 'gemini-helium' },
      auditor: { provider: 'gemini', model: 'gemini-helium' },
      flight_correlator: { provider: 'gemini', model: 'gemini-helium' },
    },
    roundtable: {
      enabled: true,
      rounds: 2,
      participants: [
        {
          id: 'p-pattern',
          name: 'Pattern Hunter',
          role: 'Spot non-obvious timing overlaps, funding trails, shell links, and scripted phrasing across sources.',
          provider: 'gemini',
          model: 'gemini-helium',
        },
        {
          id: 'p-auditor',
          name: 'Skeptical Auditor',
          role: 'Challenge weak assumptions, demand primary sources, flag circular citations or coincidence.',
          provider: 'deepseek',
          model: 'deepseek-reasoner',
        },
        {
          id: 'p-devils',
          name: 'Red Team Analyst',
          role: 'Stress-test alternative explanations, identify missing receipts, and propose concrete follow-up checks.',
          provider: 'nanogpt',
          model: 'chatgpt-4o-latest',
        },
      ],
      synthesizer: { provider: 'gemini', model: 'gemini-helium' },
    },
  };
}

export function initSchema(): void {
  db.exec(`
    CREATE TABLE IF NOT EXISTS vault_files (
      id TEXT PRIMARY KEY,
      original_name TEXT NOT NULL,
      stored_name TEXT NOT NULL,
      mime_type TEXT NOT NULL,
      size_bytes INTEGER NOT NULL,
      sha256_hash TEXT NOT NULL,
      prev_sha256_hash TEXT,
      version_count INTEGER NOT NULL DEFAULT 1,
      extracted_text TEXT NOT NULL DEFAULT '',
      storage_dir TEXT NOT NULL,
      created_at TEXT NOT NULL
    );

    CREATE TABLE IF NOT EXISTS nodes (
      id TEXT PRIMARY KEY,
      title TEXT NOT NULL,
      kind TEXT NOT NULL DEFAULT 'note',
      body TEXT NOT NULL DEFAULT '',
      summary TEXT NOT NULL DEFAULT '',
      x REAL NOT NULL DEFAULT 0,
      y REAL NOT NULL DEFAULT 0,
      z_index INTEGER NOT NULL DEFAULT 1,
      status TEXT NOT NULL DEFAULT 'confirmed',
      source_url TEXT NOT NULL DEFAULT '',
      event_date TEXT NOT NULL DEFAULT '',
      sha256_hash TEXT NOT NULL DEFAULT '',
      prev_sha256_hash TEXT,
      hash_changed INTEGER NOT NULL DEFAULT 0,
      vault_file_id TEXT,
      entities_json TEXT NOT NULL DEFAULT '[]',
      claims_json TEXT NOT NULL DEFAULT '[]',
      signal_score REAL NOT NULL DEFAULT 0,
      score_timing REAL NOT NULL DEFAULT 0,
      score_echo REAL NOT NULL DEFAULT 0,
      score_flip REAL NOT NULL DEFAULT 0,
      score_graph REAL NOT NULL DEFAULT 0,
      score_breakdown_json TEXT NOT NULL DEFAULT '{}',
      created_by_agent TEXT,
      created_at TEXT NOT NULL,
      updated_at TEXT NOT NULL,
      FOREIGN KEY (vault_file_id) REFERENCES vault_files(id) ON DELETE SET NULL
    );

    CREATE TABLE IF NOT EXISTS edges (
      id TEXT PRIMARY KEY,
      source_id TEXT NOT NULL,
      target_id TEXT NOT NULL,
      label TEXT NOT NULL DEFAULT '',
      status TEXT NOT NULL DEFAULT 'draft',
      agent_reason TEXT NOT NULL DEFAULT '',
      weight REAL NOT NULL DEFAULT 1,
      created_by_agent TEXT,
      created_at TEXT NOT NULL,
      FOREIGN KEY (source_id) REFERENCES nodes(id) ON DELETE CASCADE,
      FOREIGN KEY (target_id) REFERENCES nodes(id) ON DELETE CASCADE
    );

    CREATE TABLE IF NOT EXISTS node_revisions (
      id TEXT PRIMARY KEY,
      node_id TEXT NOT NULL,
      sha256_hash TEXT NOT NULL,
      snapshot_text TEXT NOT NULL,
      diff_note TEXT NOT NULL DEFAULT '',
      created_at TEXT NOT NULL,
      FOREIGN KEY (node_id) REFERENCES nodes(id) ON DELETE CASCADE
    );

    CREATE TABLE IF NOT EXISTS agent_runs (
      id TEXT PRIMARY KEY,
      agent TEXT NOT NULL,
      status TEXT NOT NULL,
      target_id TEXT,
      summary TEXT NOT NULL,
      findings_json TEXT NOT NULL DEFAULT '{}',
      created_at TEXT NOT NULL
    );

    CREATE TABLE IF NOT EXISTS flights (
      id TEXT PRIMARY KEY,
      callsign TEXT NOT NULL,
      tail_number TEXT NOT NULL DEFAULT '',
      operator TEXT NOT NULL DEFAULT '',
      origin_code TEXT NOT NULL,
      dest_code TEXT NOT NULL,
      origin_name TEXT NOT NULL DEFAULT '',
      dest_name TEXT NOT NULL DEFAULT '',
      origin_lat REAL NOT NULL,
      origin_lon REAL NOT NULL,
      dest_lat REAL NOT NULL,
      dest_lon REAL NOT NULL,
      departure_date TEXT NOT NULL,
      arrival_date TEXT NOT NULL DEFAULT '',
      altitude_ft INTEGER NOT NULL DEFAULT 37000,
      notes TEXT NOT NULL DEFAULT '',
      correlated_node_ids_json TEXT NOT NULL DEFAULT '[]',
      source_vault_file_id TEXT,
      created_at TEXT NOT NULL,
      FOREIGN KEY (source_vault_file_id) REFERENCES vault_files(id) ON DELETE SET NULL
    );

    CREATE TABLE IF NOT EXISTS app_settings (
      key TEXT PRIMARY KEY,
      value_json TEXT NOT NULL,
      updated_at TEXT NOT NULL
    );

    CREATE TABLE IF NOT EXISTS roundtable_runs (
      id TEXT PRIMARY KEY,
      topic TEXT NOT NULL,
      target_node_id TEXT,
      rounds INTEGER NOT NULL DEFAULT 2,
      participants_json TEXT NOT NULL DEFAULT '[]',
      transcript_json TEXT NOT NULL DEFAULT '[]',
      synthesis TEXT NOT NULL DEFAULT '',
      proposed_leads_json TEXT NOT NULL DEFAULT '[]',
      status TEXT NOT NULL DEFAULT 'completed',
      created_at TEXT NOT NULL
    );

    CREATE VIRTUAL TABLE IF NOT EXISTS nodes_fts USING fts5(
      title,
      body,
      summary,
      source_url,
      kind,
      entities_json,
      claims_json,
      content='nodes',
      content_rowid='rowid'
    );

    CREATE TRIGGER IF NOT EXISTS nodes_ai AFTER INSERT ON nodes BEGIN
      INSERT INTO nodes_fts(rowid, title, body, summary, source_url, kind, entities_json, claims_json)
      VALUES (new.rowid, new.title, new.body, new.summary, new.source_url, new.kind, new.entities_json, new.claims_json);
    END;

    CREATE TRIGGER IF NOT EXISTS nodes_ad AFTER DELETE ON nodes BEGIN
      INSERT INTO nodes_fts(nodes_fts, rowid, title, body, summary, source_url, kind, entities_json, claims_json)
      VALUES ('delete', old.rowid, old.title, old.body, old.summary, old.source_url, old.kind, old.entities_json, old.claims_json);
    END;

    CREATE TRIGGER IF NOT EXISTS nodes_au AFTER UPDATE ON nodes BEGIN
      INSERT INTO nodes_fts(nodes_fts, rowid, title, body, summary, source_url, kind, entities_json, claims_json)
      VALUES ('delete', old.rowid, old.title, old.body, old.summary, old.source_url, old.kind, old.entities_json, old.claims_json);
      INSERT INTO nodes_fts(rowid, title, body, summary, source_url, kind, entities_json, claims_json)
      VALUES (new.rowid, new.title, new.body, new.summary, new.source_url, new.kind, new.entities_json, new.claims_json);
    END;
  `);
}

function safeJsonParse<T>(raw: string | null | undefined, fallback: T): T {
  if (!raw) return fallback;
  try {
    return JSON.parse(raw) as T;
  } catch {
    return fallback;
  }
}

export function getAppSettings(): AppSettings {
  const defaults = getDefaultSettings();
  const row = db
    .prepare(`SELECT value_json FROM app_settings WHERE key = 'workspace'`)
    .get() as { value_json: string } | undefined;
  if (!row) return defaults;
  const saved = safeJsonParse<Partial<AppSettings>>(row.value_json, {});
  return {
    storageMode: saved.storageMode || defaults.storageMode,
    vaultMountPath: saved.vaultMountPath ?? defaults.vaultMountPath,
    maxUploadMb:
      Number.isFinite(Number(saved.maxUploadMb)) && Number(saved.maxUploadMb) > 0
        ? Math.min(500, Number(saved.maxUploadMb))
        : defaults.maxUploadMb,
    providers: {
      gemini: { ...defaults.providers.gemini, ...(saved.providers?.gemini || {}) },
      deepseek: { ...defaults.providers.deepseek, ...(saved.providers?.deepseek || {}) },
      nanogpt: { ...defaults.providers.nanogpt, ...(saved.providers?.nanogpt || {}) },
      custom: { ...defaults.providers.custom, ...(saved.providers?.custom || {}) },
    },
    agents: {
      harvester: { ...defaults.agents.harvester, ...(saved.agents?.harvester || {}) },
      connector: { ...defaults.agents.connector, ...(saved.agents?.connector || {}) },
      auditor: { ...defaults.agents.auditor, ...(saved.agents?.auditor || {}) },
      flight_correlator: {
        ...defaults.agents.flight_correlator,
        ...(saved.agents?.flight_correlator || {}),
      },
    },
    roundtable: {
      enabled:
        typeof saved.roundtable?.enabled === 'boolean'
          ? saved.roundtable.enabled
          : defaults.roundtable.enabled,
      rounds:
        Number.isFinite(Number(saved.roundtable?.rounds))
          ? Math.max(1, Math.min(4, Math.round(Number(saved.roundtable?.rounds))))
          : defaults.roundtable.rounds,
      participants:
        Array.isArray(saved.roundtable?.participants) && saved.roundtable.participants.length >= 2
          ? saved.roundtable.participants
          : defaults.roundtable.participants,
      synthesizer: {
        ...defaults.roundtable.synthesizer,
        ...(saved.roundtable?.synthesizer || {}),
      },
    },
  };
}

export function saveAppSettings(next: AppSettings): AppSettings {
  const now = new Date().toISOString();
  db.prepare(
    `INSERT INTO app_settings (key, value_json, updated_at)
     VALUES ('workspace', ?, ?)
     ON CONFLICT(key) DO UPDATE SET value_json = excluded.value_json, updated_at = excluded.updated_at`
  ).run(JSON.stringify(next), now);
  return getAppSettings();
}

export function hydrateNode(row: Record<string, unknown>, vaultMap?: Map<string, VaultFile>): WallNode {
  const vaultFileId = (row.vault_file_id as string | null) ?? null;
  const fallbackBreakdown = {
    timing: { score: 0, max: 2.5, notes: [], overlaps: [] },
    echo: { score: 0, max: 2.5, notes: [], matches: [] },
    flip: { score: 0, max: 2.5, notes: [], revisions: 0, hashChanged: false },
    graph: { score: 0, max: 2.5, notes: [], degree: 0, minHopsToHub: null },
  };
  return {
    id: String(row.id),
    title: String(row.title),
    kind: String(row.kind) as WallNode['kind'],
    body: String(row.body ?? ''),
    summary: String(row.summary ?? ''),
    x: Number(row.x ?? 0),
    y: Number(row.y ?? 0),
    z_index: Number(row.z_index ?? 1),
    status: String(row.status) as WallNode['status'],
    source_url: String(row.source_url ?? ''),
    event_date: String(row.event_date ?? ''),
    sha256_hash: String(row.sha256_hash ?? ''),
    prev_sha256_hash: (row.prev_sha256_hash as string | null) ?? null,
    hash_changed: Number(row.hash_changed ?? 0),
    vault_file_id: vaultFileId,
    vault_file: vaultFileId && vaultMap ? (vaultMap.get(vaultFileId) ?? null) : null,
    entities: safeJsonParse<string[]>(row.entities_json as string, []),
    claims: safeJsonParse<string[]>(row.claims_json as string, []),
    signal_score: Number(row.signal_score ?? 0),
    score_timing: Number(row.score_timing ?? 0),
    score_echo: Number(row.score_echo ?? 0),
    score_flip: Number(row.score_flip ?? 0),
    score_graph: Number(row.score_graph ?? 0),
    score_breakdown: safeJsonParse(row.score_breakdown_json as string, fallbackBreakdown),
    created_by_agent: (row.created_by_agent as string | null) ?? null,
    created_at: String(row.created_at),
    updated_at: String(row.updated_at),
  };
}

export function hydrateEdge(row: Record<string, unknown>): WallEdge {
  return {
    id: String(row.id),
    source_id: String(row.source_id),
    target_id: String(row.target_id),
    label: String(row.label ?? ''),
    status: String(row.status) as WallEdge['status'],
    agent_reason: String(row.agent_reason ?? ''),
    weight: Number(row.weight ?? 1),
    created_by_agent: (row.created_by_agent as string | null) ?? null,
    created_at: String(row.created_at),
  };
}

export function hydrateAgentRun(row: Record<string, unknown>): AgentRun {
  return {
    id: String(row.id),
    agent: String(row.agent) as AgentRun['agent'],
    status: String(row.status) as AgentRun['status'],
    target_id: (row.target_id as string | null) ?? null,
    summary: String(row.summary ?? ''),
    findings: safeJsonParse<Record<string, unknown>>(row.findings_json as string, {}),
    created_at: String(row.created_at),
  };
}

export function hydrateFlight(row: Record<string, unknown>): FlightLog {
  return {
    id: String(row.id),
    callsign: String(row.callsign),
    tail_number: String(row.tail_number ?? ''),
    operator: String(row.operator ?? ''),
    origin_code: String(row.origin_code),
    dest_code: String(row.dest_code),
    origin_name: String(row.origin_name ?? ''),
    dest_name: String(row.dest_name ?? ''),
    origin_lat: Number(row.origin_lat),
    origin_lon: Number(row.origin_lon),
    dest_lat: Number(row.dest_lat),
    dest_lon: Number(row.dest_lon),
    departure_date: String(row.departure_date),
    arrival_date: String(row.arrival_date ?? ''),
    altitude_ft: Number(row.altitude_ft ?? 37000),
    notes: String(row.notes ?? ''),
    correlated_node_ids: safeJsonParse<string[]>(row.correlated_node_ids_json as string, []),
    source_vault_file_id: (row.source_vault_file_id as string | null) ?? null,
    created_at: String(row.created_at),
  };
}

export function hydrateRoundtableRun(row: Record<string, unknown>): RoundtableRun {
  return {
    id: String(row.id),
    topic: String(row.topic),
    target_node_id: (row.target_node_id as string | null) ?? null,
    rounds: Number(row.rounds ?? 2),
    participants: safeJsonParse<RoundtableParticipant[]>(row.participants_json as string, []),
    transcript: safeJsonParse<RoundtableMessage[]>(row.transcript_json as string, []),
    synthesis: String(row.synthesis ?? ''),
    proposed_leads: safeJsonParse<RoundtableProposedLead[]>(row.proposed_leads_json as string, []),
    status: String(row.status) as RoundtableRun['status'],
    created_at: String(row.created_at),
  };
}

export function recomputeScores(): void {
  const rawNodes = db.prepare(`SELECT * FROM nodes`).all() as Record<string, unknown>[];
  const rawEdges = db.prepare(`SELECT source_id, target_id, status FROM edges`).all() as ScorableEdge[];
  const revCounts = new Map<string, number>();
  const revRows = db
    .prepare(`SELECT node_id, COUNT(*) as cnt FROM node_revisions GROUP BY node_id`)
    .all() as Array<{ node_id: string; cnt: number }>;
  for (const r of revRows) revCounts.set(r.node_id, r.cnt);

  const scorable: ScorableNode[] = rawNodes.map((r) => ({
    id: String(r.id),
    title: String(r.title),
    kind: String(r.kind),
    body: String(r.body ?? ''),
    summary: String(r.summary ?? ''),
    status: String(r.status),
    event_date: String(r.event_date ?? ''),
    hash_changed: Number(r.hash_changed ?? 0),
    entities: safeJsonParse<string[]>(r.entities_json as string, []),
    claims: safeJsonParse<string[]>(r.claims_json as string, []),
    revisionCount: revCounts.get(String(r.id)) ?? 0,
  }));

  const scores = computeAllScores(scorable, rawEdges);
  const updateStmt = db.prepare(`
    UPDATE nodes
    SET signal_score = ?, score_timing = ?, score_echo = ?, score_flip = ?, score_graph = ?, score_breakdown_json = ?
    WHERE id = ?
  `);

  const tx = db.transaction(() => {
    for (const [id, s] of scores.entries()) {
      updateStmt.run(
        s.signal_score,
        s.score_timing,
        s.score_echo,
        s.score_flip,
        s.score_graph,
        JSON.stringify(s.score_breakdown),
        id
      );
    }
  });
  tx();
}

export function getAllVaultFiles(): VaultFile[] {
  return db
    .prepare(`SELECT * FROM vault_files ORDER BY created_at DESC`)
    .all() as VaultFile[];
}

export function getAllNodes(): WallNode[] {
  const vaultMap = new Map<string, VaultFile>();
  for (const vf of getAllVaultFiles()) vaultMap.set(vf.id, vf);
  const rows = db.prepare(`SELECT * FROM nodes ORDER BY z_index ASC, created_at ASC`).all() as Record<string, unknown>[];
  return rows.map((r) => hydrateNode(r, vaultMap));
}

export function getAllEdges(): WallEdge[] {
  const rows = db.prepare(`SELECT * FROM edges ORDER BY created_at ASC`).all() as Record<string, unknown>[];
  return rows.map(hydrateEdge);
}

export function getAllAgentRuns(limit = 50): AgentRun[] {
  const rows = db
    .prepare(`SELECT * FROM agent_runs ORDER BY created_at DESC LIMIT ?`)
    .all(limit) as Record<string, unknown>[];
  return rows.map(hydrateAgentRun);
}

export function getAllFlights(): FlightLog[] {
  const rows = db
    .prepare(`SELECT * FROM flights ORDER BY departure_date DESC`)
    .all() as Record<string, unknown>[];
  return rows.map(hydrateFlight);
}

export function getAllRoundtableRuns(limit = 25): RoundtableRun[] {
  const rows = db
    .prepare(`SELECT * FROM roundtable_runs ORDER BY created_at DESC LIMIT ?`)
    .all(limit) as Record<string, unknown>[];
  return rows.map(hydrateRoundtableRun);
}

export function getNodeRevisions(nodeId: string): NodeRevision[] {
  return db
    .prepare(`SELECT * FROM node_revisions WHERE node_id = ? ORDER BY created_at DESC`)
    .all(nodeId) as NodeRevision[];
}

export function getWorkspaceStats(): WorkspaceStats {
  const settings = getAppSettings();
  const nodes = db.prepare(`SELECT COUNT(*) as c FROM nodes`).get() as { c: number };
  const draftNodes = db.prepare(`SELECT COUNT(*) as c FROM nodes WHERE status = 'draft'`).get() as { c: number };
  const highSignalNodes = db.prepare(`SELECT COUNT(*) as c FROM nodes WHERE signal_score >= 7`).get() as { c: number };
  const flaggedNodes = db.prepare(`SELECT COUNT(*) as c FROM nodes WHERE status = 'flagged'`).get() as { c: number };
  const edges = db.prepare(`SELECT COUNT(*) as c FROM edges WHERE status != 'cut'`).get() as { c: number };
  const confirmedEdges = db.prepare(`SELECT COUNT(*) as c FROM edges WHERE status = 'confirmed'`).get() as { c: number };
  const draftEdges = db.prepare(`SELECT COUNT(*) as c FROM edges WHERE status = 'draft'`).get() as { c: number };
  const vf = db
    .prepare(`SELECT COUNT(*) as c, COALESCE(SUM(size_bytes), 0) as s FROM vault_files`)
    .get() as { c: number; s: number };
  const flights = db.prepare(`SELECT COUNT(*) as c FROM flights`).get() as { c: number };
  let dbSizeBytes = 0;
  try {
    dbSizeBytes = fs.statSync(DB_PATH).size;
  } catch {
    dbSizeBytes = 0;
  }

  return {
    nodes: nodes.c,
    draftNodes: draftNodes.c,
    highSignalNodes: highSignalNodes.c,
    flaggedNodes: flaggedNodes.c,
    edges: edges.c,
    confirmedEdges: confirmedEdges.c,
    draftEdges: draftEdges.c,
    vaultFiles: vf.c,
    vaultBytes: vf.s,
    flights: flights.c,
    dbSizeBytes,
    vaultDir: settings.vaultMountPath || VAULT_DIR,
    dbPath: DB_PATH,
  };
}

export function seedInitialData(): void {
  const count = db.prepare(`SELECT COUNT(*) as c FROM nodes`).get() as { c: number };
  if (count.c > 0) return;

  const now = new Date().toISOString();

  const receipt1Content = [
    'MERIDIAN PORT AUTHORITY — AMENDED DOCKAGE FILING (REV 2)',
    'Document Ref: MPA-2026-0419-B',
    'Filing Date: 2026-03-14T14:20:00Z',
    'Subject: Emergency berth waiver and customs pre-clearance memorandum',
    '',
    'Key language observed across three regional bulletins:',
    '"routine infrastructure recalibration for seamless maritime continuity"',
    '',
    'Amendment Note (SHA-256 Revision Diff):',
    'Section 4.2 removed named beneficial owner "Harborline Holdings LLC" and',
    'replaced it with nominee trustee "Northgate Fiduciary Partners" 38 hours',
    'after the public hearing transcript was quietly retracted.',
    '',
    'Aircraft Ground Reference: Tail N784ML parked at SAN East Ramp, 2026-03-13.',
  ].join('\n');
  const receipt1Name = 'mpa_amended_filing_rev2.txt';
  const receipt1Stored = `seed-${crypto.randomUUID()}.txt`;
  fs.writeFileSync(path.join(VAULT_DIR, receipt1Stored), receipt1Content, 'utf8');
  const vf1Id = 'vf-mpa-filing';

  const receipt2Content = [
    'PRESS SYNDICATION COMPARISON — TRANSCRIPT EXTRACT',
    'Captured: 2026-03-15T09:10:00Z',
    'Outlets Compared: Pacific Ledger, Maritime Wire, Harbor Herald',
    '',
    'Identical boilerplate phrasing across 3 independent editors:',
    '"routine infrastructure recalibration for seamless maritime continuity"',
    '"temporary scheduling realignment pending quarterly oversight review"',
    '',
    'Auditor Note: Original press draft URL returned HTTP 404 after edit.',
    'Archived copy retained in the_vault prior to stealth deletion.',
  ].join('\n');
  const receipt2Name = 'syndication_echo_transcript.txt';
  const receipt2Stored = `seed-${crypto.randomUUID()}.txt`;
  fs.writeFileSync(path.join(VAULT_DIR, receipt2Stored), receipt2Content, 'utf8');
  const vf2Id = 'vf-echo-transcript';

  const insertVf = db.prepare(`
    INSERT INTO vault_files (id, original_name, stored_name, mime_type, size_bytes, sha256_hash, prev_sha256_hash, version_count, extracted_text, storage_dir, created_at)
    VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
  `);

  const h1 = sha256(receipt1Content);
  const h1Prev = sha256(receipt1Content.replace('Northgate Fiduciary Partners', 'Harborline Holdings LLC'));
  insertVf.run(vf1Id, receipt1Name, receipt1Stored, 'text/plain', Buffer.byteLength(receipt1Content), h1, h1Prev, 2, receipt1Content, VAULT_DIR, now);

  const h2 = sha256(receipt2Content);
  insertVf.run(vf2Id, receipt2Name, receipt2Stored, 'text/plain', Buffer.byteLength(receipt2Content), h2, null, 1, receipt2Content, VAULT_DIR, now);

  const insertNode = db.prepare(`
    INSERT INTO nodes (
      id, title, kind, body, summary, x, y, z_index, status, source_url, event_date,
      sha256_hash, prev_sha256_hash, hash_changed, vault_file_id, entities_json, claims_json,
      created_by_agent, created_at, updated_at
    ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
  `);

  const seedNodes = [
    {
      id: 'node-mpa-filing',
      title: 'MPA Amended Dockage Filing (Rev 2)',
      kind: 'receipt',
      summary: 'Stealth edit replaced Harborline Holdings LLC with nominee trustee Northgate Fiduciary Partners 38h after hearing retraction.',
      body: receipt1Content,
      x: 120,
      y: 110,
      z: 3,
      status: 'confirmed',
      url: 'https://example.org/docket/mpa-2026-0419-b',
      date: '2026-03-14T14:20:00Z',
      hash: h1,
      prevHash: h1Prev,
      hashChanged: 1,
      vfId: vf1Id,
      entities: ['Meridian Port Authority', 'Harborline Holdings LLC', 'Northgate Fiduciary Partners', 'N784ML'],
      claims: ['Routine infrastructure recalibration for seamless maritime continuity', 'Beneficial owner swapped after public hearing transcript retracted'],
      agent: null,
    },
    {
      id: 'node-harborline',
      title: 'Harborline Holdings LLC',
      kind: 'org',
      summary: 'Delaware shell entity listed on original Rev 1 filing; shares registered agent address with two consulting vehicles.',
      body: 'Cross-referenced registry extract links Harborline Holdings LLC to Northgate Fiduciary Partners. Repeated phrase in investor memo matches "routine infrastructure recalibration for seamless maritime continuity".',
      x: 520,
      y: 40,
      z: 2,
      status: 'confirmed',
      url: 'https://example.org/registry/harborline',
      date: '2026-03-12T18:00:00Z',
      hash: sha256('harborline-holdings-record-v2'),
      prevHash: sha256('harborline-holdings-record-v1'),
      hashChanged: 1,
      vfId: null,
      entities: ['Harborline Holdings LLC', 'Northgate Fiduciary Partners', 'Marcus Vance'],
      claims: ['Shares registered agent with two lobbying entities'],
      agent: null,
    },
    {
      id: 'node-echo-wire',
      title: '3-Outlet Syndication Echo',
      kind: 'event',
      summary: 'Pacific Ledger, Maritime Wire, and Harbor Herald published identical scripted wording within 18 hours; original draft deleted.',
      body: receipt2Content,
      x: 540,
      y: 350,
      z: 4,
      status: 'flagged',
      url: 'https://example.org/wire/echo-2026-0315',
      date: '2026-03-15T09:10:00Z',
      hash: h2,
      prevHash: sha256('echo-wire-draft-v1'),
      hashChanged: 1,
      vfId: vf2Id,
      entities: ['Pacific Ledger', 'Maritime Wire', 'Harbor Herald'],
      claims: ['Routine infrastructure recalibration for seamless maritime continuity', 'Temporary scheduling realignment pending quarterly oversight review'],
      agent: 'harvester',
    },
    {
      id: 'node-vance',
      title: 'Marcus Vance',
      kind: 'person',
      summary: 'Former port commission advisor tied to Northgate Fiduciary Partners; flew SAN → GVA 48h after amended filing.',
      body: 'Lobbying disclosures show Vance advised on maritime continuity waivers prior to leaving office. Flight correlation links N784ML departures from SAN to Geneva and London Luton during the 72-hour disclosure window.',
      x: 930,
      y: 120,
      z: 2,
      status: 'confirmed',
      url: 'https://example.org/disclosures/m-vance',
      date: '2026-03-16T07:30:00Z',
      hash: sha256('marcus-vance-profile'),
      prevHash: null,
      hashChanged: 0,
      vfId: null,
      entities: ['Marcus Vance', 'Northgate Fiduciary Partners', 'Meridian Port Authority', 'N784ML'],
      claims: ['Departed SAN 48h after filing amendment'],
      agent: null,
    },
    {
      id: 'node-northgate',
      title: 'Northgate Fiduciary Partners',
      kind: 'org',
      summary: 'Nominee trustee inserted into Rev 2 filing after hearing transcript was quietly redacted and archived.',
      body: 'Geneva-correspondent trust firm appearing in Section 4.2 after the deleted Rev 1 draft. Auditor noted missing primary beneficial-ownership certificate.',
      x: 940,
      y: 390,
      z: 1,
      status: 'draft',
      url: 'https://example.org/filings/northgate-trust',
      date: '2026-03-14T22:00:00Z',
      hash: sha256('northgate-trust-v1'),
      prevHash: null,
      hashChanged: 0,
      vfId: null,
      entities: ['Northgate Fiduciary Partners', 'Geneva', 'Harborline Holdings LLC'],
      claims: ['Inserted during stealth edit to obscure owner'],
      agent: 'harvester',
    },
    {
      id: 'node-flight-n784ml',
      title: 'Flight Log: N784ML (SAN → GVA)',
      kind: 'flight',
      summary: 'Executive charter callsign N784ML departed San Diego East Ramp 2026-03-16T05:15Z toward Geneva (via Gander tech stop).',
      body: 'Correlated historical ADS-B travel log: N784ML arrived SAN on 2026-03-13 (26h before Rev 2 dockage filing) and departed for GVA on 2026-03-16 (39h after filing). Operator: Crestline Aviation Leasing.',
      x: 130,
      y: 420,
      z: 2,
      status: 'draft',
      url: '',
      date: '2026-03-16T05:15:00Z',
      hash: sha256('flight-n784ml-san-gva'),
      prevHash: null,
      hashChanged: 0,
      vfId: null,
      entities: ['N784ML', 'Crestline Aviation Leasing', 'SAN', 'GVA'],
      claims: ['48h overlap between aircraft turnaround and amended filing'],
      agent: 'flight_correlator',
    },
  ];

  for (const n of seedNodes) {
    insertNode.run(
      n.id, n.title, n.kind, n.body, n.summary, n.x, n.y, n.z, n.status, n.url, n.date,
      n.hash, n.prevHash, n.hashChanged, n.vfId, JSON.stringify(n.entities), JSON.stringify(n.claims),
      n.agent, now, now
    );
  }

  const insertRev = db.prepare(`
    INSERT INTO node_revisions (id, node_id, sha256_hash, snapshot_text, diff_note, created_at)
    VALUES (?, ?, ?, ?, ?, ?)
  `);
  insertRev.run('rev-1', 'node-mpa-filing', h1Prev, 'Rev 1 Section 4.2 named Harborline Holdings LLC as sole beneficial owner.', 'Initial archived capture from port docket.', '2026-03-13T11:00:00Z');
  insertRev.run('rev-2', 'node-mpa-filing', h1, 'Rev 2 Section 4.2 substituted Northgate Fiduciary Partners; hearing link removed.', 'SHA-256 mismatch: beneficial owner name replaced 38h after retraction.', '2026-03-14T14:20:00Z');
  insertRev.run('rev-3', 'node-echo-wire', sha256('echo-wire-draft-v1'), 'Draft bulletin attributed quote to unnamed port spokesperson.', 'Initial syndicated draft.', '2026-03-14T16:10:00Z');
  insertRev.run('rev-4', 'node-echo-wire', h2, 'Attribution scrubbed across 3 outlets; original draft URL returns 404.', 'SHA-256 mismatch: stealth edit removed attribution.', '2026-03-15T09:10:00Z');

  const insertEdge = db.prepare(`
    INSERT INTO edges (id, source_id, target_id, label, status, agent_reason, weight, created_by_agent, created_at)
    VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)
  `);
  insertEdge.run('edge-1', 'node-mpa-filing', 'node-harborline', 'named owner (Rev 1)', 'confirmed', 'Directly cited in archived Section 4.2 before edit.', 1.0, null, now);
  insertEdge.run('edge-2', 'node-harborline', 'node-vance', 'former advisor', 'confirmed', 'Linked via state lobbying disclosure record.', 1.0, null, now);
  insertEdge.run('edge-3', 'node-mpa-filing', 'node-echo-wire', '19h overlap / echo', 'draft', 'Identical 7-word phrasing ("routine infrastructure recalibration for seamless maritime continuity") and 19h timestamp overlap.', 0.9, 'connector', now);
  insertEdge.run('edge-4', 'node-harborline', 'node-northgate', 'swapped trustee', 'draft', 'Northgate Fiduciary Partners replaced Harborline Holdings LLC in amended filing.', 0.85, 'connector', now);
  insertEdge.run('edge-5', 'node-vance', 'node-northgate', 'Geneva tie', 'draft', 'Shared entity mention across disclosures and trustee record.', 0.72, 'connector', now);
  insertEdge.run('edge-6', 'node-flight-n784ml', 'node-mpa-filing', '48h overlap', 'draft', 'Tail N784ML parked at SAN East Ramp within 48h of Rev 2 dockage filing.', 0.88, 'flight_correlator', now);
  insertEdge.run('edge-7', 'node-flight-n784ml', 'node-vance', 'flight window', 'draft', 'Departure SAN → GVA aligns with Marcus Vance disclosure timeline.', 0.8, 'flight_correlator', now);

  const insertFlight = db.prepare(`
    INSERT INTO flights (
      id, callsign, tail_number, operator, origin_code, dest_code, origin_name, dest_name,
      origin_lat, origin_lon, dest_lat, dest_lon, departure_date, arrival_date, altitude_ft,
      notes, correlated_node_ids_json, source_vault_file_id, created_at
    ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
  `);
  insertFlight.run(
    'flt-1', 'N784ML', 'N784ML', 'Crestline Aviation Leasing',
    'SAN', 'GVA', 'San Diego Intl', 'Geneva Airport',
    32.7338, -117.1933, 46.2381, 6.1089,
    '2026-03-16T05:15:00Z', '2026-03-16T18:40:00Z', 43000,
    'Departed East Ramp 39h after MPA Rev 2 filing; linked to Northgate Fiduciary Partners jurisdiction.',
    JSON.stringify(['node-mpa-filing', 'node-vance', 'node-northgate']),
    vf1Id, now
  );
  insertFlight.run(
    'flt-2', 'CRX412', 'VP-CGN', 'Meridian Air Charter',
    'TEB', 'LHR', 'Teterboro Exec', 'London Heathrow',
    40.8501, -74.0608, 51.47, -0.4543,
    '2026-03-13T02:10:00Z', '2026-03-13T09:05:00Z', 41000,
    'Overnight transatlantic leg preceding Harborline Holdings LLC registry amendment.',
    JSON.stringify(['node-harborline']),
    null, now
  );
  insertFlight.run(
    'flt-3', 'GLX908', 'N784ML', 'Crestline Aviation Leasing',
    'GVA', 'DXB', 'Geneva Airport', 'Dubai Intl',
    46.2381, 6.1089, 25.2532, 55.3657,
    '2026-03-18T11:30:00Z', '2026-03-18T17:45:00Z', 45000,
    'Follow-on positioning leg after 42h dwell at Geneva Executive Terminal.',
    JSON.stringify(['node-northgate']),
    null, now
  );
  insertFlight.run(
    'flt-4', 'PAC221', 'N319HP', 'Pacific Rim Logistics Air',
    'HND', 'JFK', 'Tokyo Haneda', 'New York JFK',
    35.5494, 139.7798, 40.6413, -73.7781,
    '2026-03-15T06:00:00Z', '2026-03-15T19:20:00Z', 39000,
    'Great-circle polar routing coinciding with 3-outlet syndication echo window.',
    JSON.stringify(['node-echo-wire']),
    vf2Id, now
  );

  const insertRun = db.prepare(`
    INSERT INTO agent_runs (id, agent, status, target_id, summary, findings_json, created_at)
    VALUES (?, ?, ?, ?, ?, ?, ?)
  `);
  insertRun.run(
    'run-seed-1',
    'connector',
    'completed',
    'node-mpa-filing',
    'Detected 19h timing overlap and identical scripted phrasing between MPA Filing (Rev 2) and 3-Outlet Syndication Echo.',
    JSON.stringify({ draftEdgesCreated: 3, examplePhrase: 'routine infrastructure recalibration for seamless maritime continuity' }),
    now
  );
  insertRun.run(
    'run-seed-2',
    'auditor',
    'completed',
    'node-echo-wire',
    'Flagged 3-Outlet Syndication Echo: original draft URL returns HTTP 404; verify independent primary docket source before confirming.',
    JSON.stringify({ flaggedNodes: ['node-echo-wire'], issues: ['Retracted original link', 'Missing independent primary citation'] }),
    now
  );

  recomputeScores();
}
