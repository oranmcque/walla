import crypto from 'node:crypto';
import fs from 'node:fs';
import type {
  AgentKind,
  FlightCorrelation,
  FlightLog,
  RoundtableMessage,
  RoundtableParticipant,
  RoundtableProposedLead,
  RoundtableRun,
  VaultFile,
  WallNode,
} from '../src/types';
import {
  VAULT_DIR,
  db,
  getAllEdges,
  getAllFlights,
  getAllNodes,
  getAppSettings,
  hydrateRoundtableRun,
  recomputeScores,
  sha256,
} from './db';
import { callLlm, type MultimodalAttachment } from './llmRouter';
import { getActiveVaultDir, resolveSafeFilePath } from './storage';

function logAgentRun(
  agent: AgentKind,
  status: 'completed' | 'error',
  targetId: string | null,
  summary: string,
  findings: Record<string, unknown>
): string {
  const id = `run-${crypto.randomUUID().slice(0, 8)}`;
  db.prepare(
    `INSERT INTO agent_runs (id, agent, status, target_id, summary, findings_json, created_at)
     VALUES (?, ?, ?, ?, ?, ?, ?)`
  ).run(id, agent, status, targetId, summary, JSON.stringify(findings), new Date().toISOString());
  return id;
}

function parseJsonSafe<T>(raw: string | undefined, fallback: T): T {
  if (!raw) return fallback;
  const trimmed = raw.trim();
  const stripped = trimmed
    .replace(/^```(?:json)?\s*/i, '')
    .replace(/```\s*$/i, '')
    .trim();
  try {
    return JSON.parse(stripped) as T;
  } catch {
    const firstBrace = stripped.indexOf('{');
    const lastBrace = stripped.lastIndexOf('}');
    if (firstBrace >= 0 && lastBrace > firstBrace) {
      try {
        return JSON.parse(stripped.slice(firstBrace, lastBrace + 1)) as T;
      } catch {
        return fallback;
      }
    }
    return fallback;
  }
}

export async function runHarvester(options: {
  nodeId?: string;
  vaultFileId?: string;
  rawText?: string;
  sourceLabel?: string;
}): Promise<{ createdNodes: WallNode[]; summary: string; runId: string }> {
  const settings = getAppSettings();
  const agentCfg = settings.agents.harvester;
  const existingNodes = getAllNodes();

  let sourceNode: WallNode | undefined;
  let vaultFile: VaultFile | undefined;
  let contentText = options.rawText?.trim() || '';
  let label = options.sourceLabel?.trim() || 'Captured Receipt';

  if (options.nodeId) {
    sourceNode = existingNodes.find((n) => n.id === options.nodeId);
    if (sourceNode) {
      label = sourceNode.title;
      contentText = [sourceNode.title, sourceNode.summary, sourceNode.body, sourceNode.source_url]
        .filter(Boolean)
        .join('\n\n');
      if (sourceNode.vault_file_id) {
        vaultFile = db
          .prepare(`SELECT * FROM vault_files WHERE id = ?`)
          .get(sourceNode.vault_file_id) as VaultFile | undefined;
      }
    }
  }

  if (options.vaultFileId && !vaultFile) {
    vaultFile = db
      .prepare(`SELECT * FROM vault_files WHERE id = ?`)
      .get(options.vaultFileId) as VaultFile | undefined;
    if (vaultFile) {
      label = vaultFile.original_name;
      if (vaultFile.extracted_text) {
        contentText = contentText
          ? `${contentText}\n\n${vaultFile.extracted_text}`
          : vaultFile.extracted_text;
      }
    }
  }

  const attachments: MultimodalAttachment[] = [];
  if (vaultFile && agentCfg.provider === 'gemini') {
    const activeDir = vaultFile.storage_dir || getActiveVaultDir(settings, VAULT_DIR);
    const filePath = resolveSafeFilePath(activeDir, vaultFile.stored_name);
    if (filePath && fs.existsSync(filePath) && vaultFile.size_bytes <= 8 * 1024 * 1024) {
      const mime = vaultFile.mime_type.toLowerCase();
      if (mime.startsWith('image/')) {
        attachments.push({
          type: 'image',
          mimeType: mime,
          base64Data: fs.readFileSync(filePath).toString('base64'),
        });
      } else if (mime === 'application/pdf') {
        attachments.push({
          type: 'document',
          mimeType: 'application/pdf',
          base64Data: fs.readFileSync(filePath).toString('base64'),
        });
      }
    }
  }

  const prompt = `Analyze this investigative source ("${label}") and extract 3 to 6 concise, high-signal draft cards covering the most important People, Orgs, Events, Claims, or Receipts mentioned. Do not invent facts absent from the text or attachment.
Return JSON: { "summary": string, "cards": [{ "title": string, "kind": "person"|"org"|"event"|"receipt"|"note"|"claim", "summary": string, "body": string, "event_date": string, "entities": string[], "claims": string[] }] }

Existing wall titles (avoid exact duplicates): ${existingNodes.map((n) => n.title).join(', ')}

Source text:
${contentText.slice(0, 14000) || '(See attached file)'}`;

  try {
    const rawOut = await callLlm(
      {
        provider: agentCfg.provider,
        model: agentCfg.model,
        sessionId: 'harvester',
        systemInstruction:
          'You are the Harvester agent for Walla Walla, an evidence-first investigation wall. Extract strictly factual entities, dates, claims, and receipts from the provided material.',
        prompt,
        attachments,
        expectJson: true,
        jsonSchema: {
          type: 'object',
          properties: {
            summary: { type: 'string' },
            cards: {
              type: 'array',
              items: {
                type: 'object',
                properties: {
                  title: { type: 'string' },
                  kind: {
                    type: 'string',
                    enum: ['person', 'org', 'event', 'receipt', 'note', 'claim'],
                  },
                  summary: { type: 'string' },
                  body: { type: 'string' },
                  event_date: { type: 'string' },
                  entities: { type: 'array', items: { type: 'string' } },
                  claims: { type: 'array', items: { type: 'string' } },
                },
                required: ['title', 'kind', 'summary', 'body'],
              },
            },
          },
          required: ['summary', 'cards'],
        },
      },
      settings
    );

    const parsed = parseJsonSafe<{
      summary: string;
      cards: Array<{
        title: string;
        kind: string;
        summary: string;
        body: string;
        event_date?: string;
        entities?: string[];
        claims?: string[];
      }>;
    }>(rawOut, { summary: 'No structured cards returned.', cards: [] });

    const now = new Date().toISOString();
    const baseX = sourceNode ? sourceNode.x + 340 : 280;
    const baseY = sourceNode ? sourceNode.y - 60 : 180;
    const createdIds: string[] = [];

    const insertNode = db.prepare(`
      INSERT INTO nodes (
        id, title, kind, body, summary, x, y, z_index, status, source_url, event_date,
        sha256_hash, prev_sha256_hash, hash_changed, vault_file_id, entities_json, claims_json,
        created_by_agent, created_at, updated_at
      ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, 'draft', ?, ?, ?, NULL, 0, ?, ?, ?, ?, ?, ?)
    `);

    const insertEdge = db.prepare(`
      INSERT INTO edges (id, source_id, target_id, label, status, agent_reason, weight, created_by_agent, created_at)
      VALUES (?, ?, ?, ?, 'draft', ?, 0.75, ?, ?)
    `);

    const agentTag = `harvester (${agentCfg.provider}:${agentCfg.model})`;

    parsed.cards.slice(0, 6).forEach((card, idx) => {
      const id = `node-${crypto.randomUUID().slice(0, 8)}`;
      const validKind = ['person', 'org', 'event', 'receipt', 'note', 'claim'].includes(card.kind)
        ? card.kind
        : 'note';
      const col = idx % 2;
      const row = Math.floor(idx / 2);
      const x = baseX + col * 310 + (Math.random() * 24 - 12);
      const y = baseY + row * 210 + (Math.random() * 24 - 12);
      const body = card.body || card.summary;
      insertNode.run(
        id,
        card.title.slice(0, 120),
        validKind,
        body,
        card.summary,
        Math.round(x),
        Math.round(y),
        10 + idx,
        sourceNode?.source_url || '',
        card.event_date || sourceNode?.event_date || '',
        sha256(`${card.title}\n${body}`),
        vaultFile?.id ?? sourceNode?.vault_file_id ?? null,
        JSON.stringify(card.entities ?? []),
        JSON.stringify(card.claims ?? []),
        agentTag,
        now,
        now
      );
      if (sourceNode) {
        insertEdge.run(
          `edge-${crypto.randomUUID().slice(0, 8)}`,
          sourceNode.id,
          id,
          'extracted from',
          `Harvester extracted ${validKind} from "${sourceNode.title}".`,
          agentTag,
          now
        );
      }
      createdIds.push(id);
    });

    recomputeScores();
    const runId = logAgentRun('harvester', 'completed', sourceNode?.id ?? vaultFile?.id ?? null, parsed.summary, {
      createdNodeIds: createdIds,
      count: createdIds.length,
      provider: agentCfg.provider,
      model: agentCfg.model,
    });
    const allAfter = getAllNodes();
    return {
      createdNodes: allAfter.filter((n) => createdIds.includes(n.id)),
      summary: parsed.summary,
      runId,
    };
  } catch (err) {
    const message = err instanceof Error ? err.message : String(err);
    logAgentRun('harvester', 'error', options.nodeId ?? options.vaultFileId ?? null, message, {
      provider: agentCfg.provider,
      model: agentCfg.model,
    });
    throw err;
  }
}

export async function runConnector(options: {
  targetNodeId?: string;
}): Promise<{ createdEdgesCount: number; summary: string; runId: string }> {
  const settings = getAppSettings();
  const agentCfg = settings.agents.connector;
  const nodes = getAllNodes();
  const existingEdges = getAllEdges();
  const target = options.targetNodeId
    ? nodes.find((n) => n.id === options.targetNodeId)
    : undefined;

  if (nodes.length < 2) {
    throw new Error('Add at least 2 cards to the wall before running Connector.');
  }

  const pairExists = (a: string, b: string) =>
    existingEdges.some(
      (e) =>
        e.status !== 'cut' &&
        ((e.source_id === a && e.target_id === b) || (e.source_id === b && e.target_id === a))
    );

  const compactNodes = nodes.map((n) => ({
    id: n.id,
    title: n.title,
    kind: n.kind,
    event_date: n.event_date,
    entities: n.entities,
    claims: n.claims,
    summary: n.summary.slice(0, 260),
    body_excerpt: n.body.slice(0, 320),
  }));

  const prompt = target
    ? `Compare target card "${target.id}" (${target.title}) against every other card on the wall. Find non-obvious shared donors, entities, scripted phrasing, shell-company overlaps, or timing collisions within 72h.`
    : `Compare all cards on the wall against one another. Find up to 6 meaningful unlinked connections (shared donors/entities, 48–72h overlaps, identical scripted phrasing, suppressed links).`;

  try {
    const rawOut = await callLlm(
      {
        provider: agentCfg.provider,
        model: agentCfg.model,
        sessionId: 'connector',
        systemInstruction:
          'You are the Connector agent for Walla Walla. Only propose grounded links referencing valid node IDs from the input JSON.',
        prompt: `${prompt}\nReturn JSON: { "summary": string, "links": [{ "source_id": string, "target_id": string, "label": string, "reason": string, "weight": number }] }\n\nCards JSON:\n${JSON.stringify(compactNodes)}`,
        expectJson: true,
        jsonSchema: {
          type: 'object',
          properties: {
            summary: { type: 'string' },
            links: {
              type: 'array',
              items: {
                type: 'object',
                properties: {
                  source_id: { type: 'string' },
                  target_id: { type: 'string' },
                  label: { type: 'string' },
                  reason: { type: 'string' },
                  weight: { type: 'number' },
                },
                required: ['source_id', 'target_id', 'label', 'reason'],
              },
            },
          },
          required: ['summary', 'links'],
        },
      },
      settings
    );

    const parsed = parseJsonSafe<{
      summary: string;
      links: Array<{
        source_id: string;
        target_id: string;
        label: string;
        reason: string;
        weight?: number;
      }>;
    }>(rawOut, { summary: 'No new links identified.', links: [] });

    const validIds = new Set(nodes.map((n) => n.id));
    const now = new Date().toISOString();
    const agentTag = `connector (${agentCfg.provider}:${agentCfg.model})`;
    const insertEdge = db.prepare(`
      INSERT INTO edges (id, source_id, target_id, label, status, agent_reason, weight, created_by_agent, created_at)
      VALUES (?, ?, ?, ?, 'draft', ?, ?, ?, ?)
    `);

    const createdEdgeIds: string[] = [];
    for (const l of parsed.links.slice(0, 8)) {
      if (!validIds.has(l.source_id) || !validIds.has(l.target_id)) continue;
      if (l.source_id === l.target_id) continue;
      if (pairExists(l.source_id, l.target_id)) continue;
      const eid = `edge-${crypto.randomUUID().slice(0, 8)}`;
      const w = Math.max(0.2, Math.min(1, Number(l.weight ?? 0.75)));
      insertEdge.run(eid, l.source_id, l.target_id, l.label.slice(0, 48), l.reason, w, agentTag, now);
      createdEdgeIds.push(eid);
    }

    recomputeScores();
    const runId = logAgentRun('connector', 'completed', target?.id ?? null, parsed.summary, {
      createdEdgeIds,
      count: createdEdgeIds.length,
      provider: agentCfg.provider,
      model: agentCfg.model,
    });
    return { createdEdgesCount: createdEdgeIds.length, summary: parsed.summary, runId };
  } catch (err) {
    const message = err instanceof Error ? err.message : String(err);
    logAgentRun('connector', 'error', target?.id ?? null, message, {
      provider: agentCfg.provider,
      model: agentCfg.model,
    });
    throw err;
  }
}

export async function runAuditor(options: {
  targetNodeId?: string;
}): Promise<{
  flaggedCount: number;
  summary: string;
  findings: Array<{ node_id: string; severity: string; issue: string; recommendation: string }>;
  runId: string;
}> {
  const settings = getAppSettings();
  const agentCfg = settings.agents.auditor;
  const allNodes = getAllNodes();
  const focusNodes = options.targetNodeId
    ? allNodes.filter((n) => n.id === options.targetNodeId)
    : allNodes.filter((n) => n.signal_score >= 5 || n.status === 'confirmed' || n.status === 'draft');

  if (focusNodes.length === 0) {
    throw new Error('No nodes available to audit.');
  }

  const compact = focusNodes.map((n) => ({
    id: n.id,
    title: n.title,
    kind: n.kind,
    status: n.status,
    signal_score: n.signal_score,
    has_vault_file: Boolean(n.vault_file_id),
    source_url: n.source_url,
    hash_changed: Boolean(n.hash_changed),
    summary: n.summary,
    claims: n.claims,
    event_date: n.event_date,
  }));

  try {
    const rawOut = await callLlm(
      {
        provider: agentCfg.provider,
        model: agentCfg.model,
        sessionId: 'auditor',
        systemInstruction:
          'You are the Auditor agent for Walla Walla. Stress-test claims rigorously and flag evidentiary gaps. Never delete cards — only report findings and suggest primary receipts to obtain.',
        prompt: `Audit these investigation wall nodes for weak evidence: missing primary sources, circular citations, unarchived URLs, vague claims, or missing dates.\nReturn JSON: { "summary": string, "findings": [{ "node_id": string, "severity": "low"|"medium"|"high", "issue": string, "recommendation": string }] }\n\nNodes JSON:\n${JSON.stringify(compact)}`,
        expectJson: true,
        jsonSchema: {
          type: 'object',
          properties: {
            summary: { type: 'string' },
            findings: {
              type: 'array',
              items: {
                type: 'object',
                properties: {
                  node_id: { type: 'string' },
                  severity: { type: 'string', enum: ['low', 'medium', 'high'] },
                  issue: { type: 'string' },
                  recommendation: { type: 'string' },
                },
                required: ['node_id', 'severity', 'issue', 'recommendation'],
              },
            },
          },
          required: ['summary', 'findings'],
        },
      },
      settings
    );

    const parsed = parseJsonSafe<{
      summary: string;
      findings: Array<{ node_id: string; severity: string; issue: string; recommendation: string }>;
    }>(rawOut, { summary: 'Audit returned no findings.', findings: [] });

    const validIds = new Set(allNodes.map((n) => n.id));
    const flagStmt = db.prepare(
      `UPDATE nodes SET status = 'flagged', updated_at = ? WHERE id = ? AND status != 'archived'`
    );
    const now = new Date().toISOString();
    let flaggedCount = 0;
    for (const f of parsed.findings) {
      if (validIds.has(f.node_id) && f.severity === 'high') {
        flagStmt.run(now, f.node_id);
        flaggedCount++;
      }
    }
    recomputeScores();
    const runId = logAgentRun('auditor', 'completed', options.targetNodeId ?? null, parsed.summary, {
      findings: parsed.findings,
      flaggedCount,
      provider: agentCfg.provider,
      model: agentCfg.model,
    });
    return { flaggedCount, summary: parsed.summary, findings: parsed.findings, runId };
  } catch (err) {
    const message = err instanceof Error ? err.message : String(err);
    logAgentRun('auditor', 'error', options.targetNodeId ?? null, message, {
      provider: agentCfg.provider,
      model: agentCfg.model,
    });
    throw err;
  }
}

export function computeFlightCorrelations(flights?: FlightLog[], nodes?: WallNode[]): FlightCorrelation[] {
  const fList = flights ?? getAllFlights();
  const nList = nodes ?? getAllNodes();

  return fList.map((f) => {
    const depMs = Date.parse(f.departure_date);
    const matched: FlightCorrelation['matchedNodes'] = [];
    const tokens = [
      f.callsign,
      f.tail_number,
      f.operator,
      f.origin_code,
      f.dest_code,
      f.origin_name.split(' ')[0],
      f.dest_name.split(' ')[0],
    ]
      .filter((t) => t && t.length >= 3)
      .map((t) => t.toLowerCase());

    for (const n of nList) {
      if (n.kind === 'flight' && n.title.toLowerCase().includes(f.callsign.toLowerCase())) {
        continue;
      }
      const haystack = [n.title, n.summary, n.body, ...n.entities, ...n.claims]
        .join(' ')
        .toLowerCase();

      const entityHit = tokens.find((t) => haystack.includes(t));
      const nMs = n.event_date ? Date.parse(n.event_date) : NaN;
      const hoursApart =
        Number.isFinite(depMs) && Number.isFinite(nMs)
          ? Math.round(Math.abs(depMs - nMs) / 3_600_000)
          : null;

      const timingHit = hoursApart !== null && hoursApart <= 72;
      const explicitLink = f.correlated_node_ids.includes(n.id);

      if (explicitLink || entityHit || timingHit) {
        let matchType: 'timing' | 'entity' | 'location' = 'timing';
        let reason = '';
        if (entityHit && timingHit) {
          matchType = 'entity';
          reason = `Matched "${entityHit.toUpperCase()}" and occurred ${hoursApart}h from event date.`;
        } else if (entityHit) {
          matchType =
            f.origin_code.toLowerCase() === entityHit || f.dest_code.toLowerCase() === entityHit
              ? 'location'
              : 'entity';
          reason = `Matched term "${entityHit.toUpperCase()}" inside card text or entities.`;
        } else if (timingHit) {
          matchType = 'timing';
          reason = `Departure within ${hoursApart}h of card timestamp.`;
        } else {
          matchType = 'entity';
          reason = 'Previously linked to this flight record.';
        }
        matched.push({
          nodeId: n.id,
          title: n.title,
          kind: n.kind,
          signalScore: n.signal_score,
          reason,
          hoursApart,
          matchType,
        });
      }
    }

    matched.sort((a, b) => {
      if (a.hoursApart !== null && b.hoursApart !== null) return a.hoursApart - b.hoursApart;
      if (a.hoursApart !== null) return -1;
      if (b.hoursApart !== null) return 1;
      return b.signalScore - a.signalScore;
    });

    return {
      flightId: f.id,
      callsign: f.callsign,
      tailNumber: f.tail_number,
      route: `${f.origin_code} → ${f.dest_code}`,
      departureDate: f.departure_date,
      matchedNodes: matched.slice(0, 8),
    };
  });
}

export async function runAiFlightCorrelation(): Promise<{
  correlations: FlightCorrelation[];
  aiSummary: string;
  draftEdgesCreated: number;
  runId: string;
}> {
  const settings = getAppSettings();
  const agentCfg = settings.agents.flight_correlator;
  const flights = getAllFlights();
  const nodes = getAllNodes();
  const correlations = computeFlightCorrelations(flights, nodes);

  const compactFlights = flights.map((f) => ({
    id: f.id,
    callsign: f.callsign,
    tail: f.tail_number,
    operator: f.operator,
    route: `${f.origin_code} -> ${f.dest_code}`,
    departure_date: f.departure_date,
    notes: f.notes,
  }));
  const compactNodes = nodes.map((n) => ({
    id: n.id,
    title: n.title,
    kind: n.kind,
    event_date: n.event_date,
    entities: n.entities,
    summary: n.summary.slice(0, 200),
  }));

  try {
    const rawOut = await callLlm(
      {
        provider: agentCfg.provider,
        model: agentCfg.model,
        sessionId: 'flight_correlator',
        systemInstruction:
          'You are the Flight Correlator agent for Walla Walla. Highlight only factual timing, callsign, tail-number, operator, and airport overlaps between historical flight logs and research nodes.',
        prompt: `Correlate these historical aviation logs with the investigation wall cards. Return JSON: { "summary": string, "highlights": [{ "flight_id": string, "node_id": string, "label": string, "reason": string }] }\n\nFlights:\n${JSON.stringify(compactFlights)}\n\nWall Cards:\n${JSON.stringify(compactNodes)}`,
        expectJson: true,
        jsonSchema: {
          type: 'object',
          properties: {
            summary: { type: 'string' },
            highlights: {
              type: 'array',
              items: {
                type: 'object',
                properties: {
                  flight_id: { type: 'string' },
                  node_id: { type: 'string' },
                  label: { type: 'string' },
                  reason: { type: 'string' },
                },
                required: ['flight_id', 'node_id', 'label', 'reason'],
              },
            },
          },
          required: ['summary', 'highlights'],
        },
      },
      settings
    );

    const parsed = parseJsonSafe<{
      summary: string;
      highlights: Array<{ flight_id: string; node_id: string; label: string; reason: string }>;
    }>(rawOut, { summary: 'Correlation complete.', highlights: [] });

    const flightMap = new Map(flights.map((f) => [f.id, f]));
    const validNodes = new Set(nodes.map((n) => n.id));
    let draftEdgesCreated = 0;
    const now = new Date().toISOString();
    const agentTag = `flight_correlator (${agentCfg.provider}:${agentCfg.model})`;

    for (const h of parsed.highlights) {
      const f = flightMap.get(h.flight_id);
      if (!f || !validNodes.has(h.node_id)) continue;
      const existingFlightNode = getAllNodes().find(
        (n) => n.kind === 'flight' && n.title.includes(f.callsign) && n.title.includes(f.origin_code)
      );
      if (existingFlightNode) {
        const existsEdge = getAllEdges().some(
          (e) =>
            e.status !== 'cut' &&
            ((e.source_id === existingFlightNode.id && e.target_id === h.node_id) ||
              (e.source_id === h.node_id && e.target_id === existingFlightNode.id))
        );
        if (!existsEdge) {
          db.prepare(
            `INSERT INTO edges (id, source_id, target_id, label, status, agent_reason, weight, created_by_agent, created_at)
             VALUES (?, ?, ?, ?, 'draft', ?, 0.82, ?, ?)`
          ).run(
            `edge-${crypto.randomUUID().slice(0, 8)}`,
            existingFlightNode.id,
            h.node_id,
            h.label.slice(0, 40),
            h.reason,
            agentTag,
            now
          );
          draftEdgesCreated++;
        }
      }
    }

    recomputeScores();
    const runId = logAgentRun('flight_correlator', 'completed', null, parsed.summary, {
      highlights: parsed.highlights,
      draftEdgesCreated,
      provider: agentCfg.provider,
      model: agentCfg.model,
    });
    return { correlations, aiSummary: parsed.summary, draftEdgesCreated, runId };
  } catch (err) {
    const message = err instanceof Error ? err.message : String(err);
    logAgentRun('flight_correlator', 'error', null, message, {
      provider: agentCfg.provider,
      model: agentCfg.model,
    });
    throw err;
  }
}

// ============================================================
// MULTI-MODEL ROUNDTABLE (MODELS TALKING TO EACH OTHER)
// ============================================================
export async function runRoundtableDebate(options: {
  topic?: string;
  targetNodeId?: string;
  rounds?: number;
  participants?: RoundtableParticipant[];
  externalContext?: Array<{ title: string; url?: string; kind?: string; content: string }>;
}): Promise<RoundtableRun> {
  const settings = getAppSettings();
  const participants =
    options.participants && options.participants.length >= 2
      ? options.participants
      : settings.roundtable.participants;
  const rounds = Math.max(1, Math.min(4, Math.round(options.rounds ?? settings.roundtable.rounds)));

  const nodes = getAllNodes();
  const edges = getAllEdges().filter((e) => e.status !== 'cut');
  const targetNode = options.targetNodeId ? nodes.find((n) => n.id === options.targetNodeId) : undefined;

  const focusContext = targetNode
    ? {
        primary_card: {
          id: targetNode.id,
          title: targetNode.title,
          kind: targetNode.kind,
          signal_score: targetNode.signal_score,
          event_date: targetNode.event_date,
          hash_changed: Boolean(targetNode.hash_changed),
          summary: targetNode.summary,
          body: targetNode.body.slice(0, 2200),
          entities: targetNode.entities,
          claims: targetNode.claims,
        },
        related_cards: nodes
          .filter((n) => n.id !== targetNode.id)
          .slice(0, 8)
          .map((n) => ({ id: n.id, title: n.title, kind: n.kind, event_date: n.event_date, summary: n.summary.slice(0, 200) })),
        edges: edges.slice(0, 14).map((e) => ({ source_id: e.source_id, target_id: e.target_id, label: e.label, status: e.status })),
      }
    : {
        wall_cards: nodes.slice(0, 12).map((n) => ({
          id: n.id,
          title: n.title,
          kind: n.kind,
          signal_score: n.signal_score,
          event_date: n.event_date,
          hash_changed: Boolean(n.hash_changed),
          summary: n.summary.slice(0, 220),
          entities: n.entities,
        })),
        edges: edges.slice(0, 16).map((e) => ({ source_id: e.source_id, target_id: e.target_id, label: e.label, status: e.status })),
      };

  const externalBlock =
    Array.isArray(options.externalContext) && options.externalContext.length > 0
      ? options.externalContext
          .slice(0, 6)
          .map(
            (item, idx) =>
              `[Attached Source ${idx + 1} (${item.kind || 'web'}): ${item.title}${item.url ? ` — ${item.url}` : ''}]\n${item.content.slice(0, 3500)}`
          )
          .join('\n\n')
      : '';

  const topic =
    options.topic?.trim() ||
    (targetNode
      ? `Deep-dive cross-examination of "${targetNode.title}" and connected evidence`
      : externalBlock
      ? `Cross-examination of attached web/transcript sources against the wall`
      : 'Full-wall cross-examination: strongest patterns, contradictions, and missing receipts');

  const transcript: RoundtableMessage[] = [];
  let anySuccess = false;

  for (let r = 1; r <= rounds; r++) {
    for (const p of participants) {
      const priorText =
        transcript.length > 0
          ? transcript
              .map((m) => `[Round ${m.round} — ${m.name} (${m.provider}:${m.model})]:\n${m.content}`)
              .join('\n\n')
          : '(You are speaking first — establish your opening evidence-based analysis.)';

      const turnPrompt = `Investigation Topic: ${topic}
Current Round: ${r} of ${rounds}

Evidence Dossier JSON:
${JSON.stringify(focusContext)}
${externalBlock ? `\nInjected Browser / Search Context:\n${externalBlock}\n` : ''}
Conversation So Far:
${priorText}

Instructions:
- Stay concise (120–220 words).
- Directly engage with and challenge or build on the previous speakers by name when present.
- Distinguish verified receipts from unverified gaps or coincidence.
- Cite concrete card IDs/titles, dates, phrasing echoes, attached sources, or SHA-256 changes.`;

      try {
        const reply = await callLlm(
          {
            provider: p.provider,
            model: p.model,
            sessionId: `roundtable-${p.id}`,
            systemInstruction: `You are ${p.name} inside the Walla Walla multi-model investigative roundtable. Role: ${p.role}`,
            prompt: turnPrompt,
          },
          settings
        );
        anySuccess = true;
        transcript.push({
          round: r,
          participantId: p.id,
          name: p.name,
          role: p.role,
          provider: p.provider,
          model: p.model,
          content: reply.trim() || '(empty response)',
          timestamp: new Date().toISOString(),
        });
      } catch (err) {
        transcript.push({
          round: r,
          participantId: p.id,
          name: p.name,
          role: p.role,
          provider: p.provider,
          model: p.model,
          content: `Unavailable: ${err instanceof Error ? err.message : String(err)}`,
          timestamp: new Date().toISOString(),
          error: true,
        });
      }
    }
  }

  let synthesis = '';
  let proposedLeads: RoundtableProposedLead[] = [];

  if (anySuccess) {
    const synthCfg = settings.roundtable.synthesizer;
    const validTranscript = transcript
      .filter((m) => !m.error)
      .map((m) => `[R${m.round} ${m.name} (${m.provider}:${m.model})]: ${m.content}`)
      .join('\n\n');

    try {
      const rawSynth = await callLlm(
        {
          provider: synthCfg.provider,
          model: synthCfg.model,
          sessionId: 'roundtable-synthesizer',
          systemInstruction:
            'You are the neutral Synthesizer for Walla Walla. Summarize consensus, unresolved disagreements, and propose up to 4 draft follow-up cards or red-string links grounded in the debate.',
          prompt: `Topic: ${topic}
Valid node IDs: ${nodes.map((n) => `${n.id} (${n.title})`).join(', ')}

Roundtable Transcript:
${validTranscript}

Return strict JSON:
{
  "synthesis": "3-5 sentence neutral summary covering strongest consensus, key objection, and next primary receipt to obtain.",
  "proposed_leads": [
    { "type": "node", "title": "...", "kind": "note|claim|receipt|person|org|event", "summary": "..." },
    { "type": "edge", "source_id": "...", "target_id": "...", "label": "...", "reason": "..." }
  ]
}`,
          expectJson: true,
          jsonSchema: {
            type: 'object',
            properties: {
              synthesis: { type: 'string' },
              proposed_leads: {
                type: 'array',
                items: {
                  type: 'object',
                  properties: {
                    type: { type: 'string', enum: ['node', 'edge'] },
                    title: { type: 'string' },
                    kind: { type: 'string' },
                    summary: { type: 'string' },
                    source_id: { type: 'string' },
                    target_id: { type: 'string' },
                    label: { type: 'string' },
                    reason: { type: 'string' },
                  },
                  required: ['type'],
                },
              },
            },
            required: ['synthesis', 'proposed_leads'],
          },
        },
        settings
      );

      const parsedSynth = parseJsonSafe<{
        synthesis: string;
        proposed_leads: RoundtableProposedLead[];
      }>(rawSynth, { synthesis: rawSynth.slice(0, 800), proposed_leads: [] });

      synthesis = parsedSynth.synthesis || '';
      proposedLeads = Array.isArray(parsedSynth.proposed_leads)
        ? parsedSynth.proposed_leads.slice(0, 6)
        : [];
    } catch (err) {
      synthesis = `Synthesis step failed (${synthCfg.provider}:${synthCfg.model}): ${err instanceof Error ? err.message : String(err)}`;
    }
  } else {
    synthesis = 'No configured roundtable models responded. Check provider env vars in Settings.';
  }

  const id = `rt-${crypto.randomUUID().slice(0, 8)}`;
  const now = new Date().toISOString();
  const status: 'completed' | 'error' = anySuccess ? 'completed' : 'error';

  db.prepare(`
    INSERT INTO roundtable_runs (
      id, topic, target_node_id, rounds, participants_json, transcript_json, synthesis, proposed_leads_json, status, created_at
    ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
  `).run(
    id,
    topic,
    targetNode?.id ?? null,
    rounds,
    JSON.stringify(participants),
    JSON.stringify(transcript),
    synthesis,
    JSON.stringify(proposedLeads),
    status,
    now
  );

  logAgentRun(
    'roundtable',
    status,
    targetNode?.id ?? null,
    synthesis.slice(0, 220),
    {
      roundtableId: id,
      rounds,
      participants: participants.map((p) => `${p.name} (${p.provider}:${p.model})`),
      proposedLeadCount: proposedLeads.length,
    }
  );

  const row = db.prepare(`SELECT * FROM roundtable_runs WHERE id = ?`).get(id) as Record<string, unknown>;
  return hydrateRoundtableRun(row);
}
