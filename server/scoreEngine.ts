import type { ScoreBreakdown } from '../src/types';

export interface ScorableNode {
  id: string;
  title: string;
  kind: string;
  body: string;
  summary: string;
  status: string;
  event_date: string;
  hash_changed: number;
  entities: string[];
  claims: string[];
  revisionCount: number;
}

export interface ScorableEdge {
  source_id: string;
  target_id: string;
  status: string;
}

export interface NodeScoreResult {
  signal_score: number;
  score_timing: number;
  score_echo: number;
  score_flip: number;
  score_graph: number;
  score_breakdown: ScoreBreakdown;
}

const STOPWORDS = new Set([
  'the', 'and', 'for', 'that', 'with', 'this', 'from', 'have', 'were', 'been',
  'they', 'their', 'about', 'would', 'there', 'which', 'when', 'where', 'what',
  'into', 'also', 'after', 'before', 'within', 'more', 'than', 'over', 'under',
  'some', 'such', 'only', 'said', 'will', 'could', 'other', 'just', 'like',
]);

function extractShingles(text: string, n = 4): Set<string> {
  const clean = text
    .toLowerCase()
    .replace(/[^a-z0-9\s]/g, ' ')
    .split(/\s+/)
    .filter((w) => w.length > 2 && !STOPWORDS.has(w));
  const out = new Set<string>();
  if (clean.length < n) {
    if (clean.length >= 2) out.add(clean.join(' '));
    return out;
  }
  for (let i = 0; i <= clean.length - n; i++) {
    out.add(clean.slice(i, i + n).join(' '));
  }
  return out;
}

function parseDateMs(raw: string): number | null {
  if (!raw || !raw.trim()) return null;
  const d = Date.parse(raw);
  return Number.isFinite(d) ? d : null;
}

function computeAdjacency(nodes: ScorableNode[], edges: ScorableEdge[]): Map<string, Set<string>> {
  const adj = new Map<string, Set<string>>();
  for (const n of nodes) adj.set(n.id, new Set());
  for (const e of edges) {
    if (e.status === 'cut') continue;
    if (adj.has(e.source_id) && adj.has(e.target_id)) {
      adj.get(e.source_id)!.add(e.target_id);
      adj.get(e.target_id)!.add(e.source_id);
    }
  }
  return adj;
}

function bfsMinHops(
  startId: string,
  targets: Set<string>,
  adj: Map<string, Set<string>>
): number | null {
  if (targets.size === 0) return null;
  if (targets.has(startId)) return 0;
  const visited = new Set<string>([startId]);
  const queue: Array<[string, number]> = [[startId, 0]];
  while (queue.length > 0) {
    const [cur, depth] = queue.shift()!;
    const neighbors = adj.get(cur);
    if (!neighbors) continue;
    for (const next of neighbors) {
      if (visited.has(next)) continue;
      if (targets.has(next)) return depth + 1;
      visited.add(next);
      queue.push([next, depth + 1]);
    }
  }
  return null;
}

export function computeAllScores(
  nodes: ScorableNode[],
  edges: ScorableEdge[]
): Map<string, NodeScoreResult> {
  const adj = computeAdjacency(nodes, edges);
  const shinglesMap = new Map<string, Set<string>>();
  const dateMap = new Map<string, number | null>();

  // Recurring hubs: nodes with degree >= 3
  const hubIds = new Set<string>();
  for (const n of nodes) {
    const text = [n.title, n.summary, n.body, ...n.claims].join(' ');
    shinglesMap.set(n.id, extractShingles(text, 3));
    dateMap.set(n.id, parseDateMs(n.event_date));
    const deg = adj.get(n.id)?.size ?? 0;
    if (deg >= 3) hubIds.add(n.id);
  }

  const results = new Map<string, NodeScoreResult>();

  for (const n of nodes) {
    // 1. Timing Collision (0 - 2.5)
    const myDate = dateMap.get(n.id) ?? null;
    const overlaps: Array<{ nodeId: string; title: string; hoursApart: number }> = [];
    const timingNotes: string[] = [];
    if (myDate !== null) {
      for (const other of nodes) {
        if (other.id === n.id) continue;
        const otherDate = dateMap.get(other.id) ?? null;
        if (otherDate === null) continue;
        const hours = Math.abs(myDate - otherDate) / 3_600_000;
        if (hours <= 72) {
          overlaps.push({
            nodeId: other.id,
            title: other.title,
            hoursApart: Math.round(hours),
          });
        }
      }
      overlaps.sort((a, b) => a.hoursApart - b.hoursApart);
    }

    let timingScore = 0;
    if (overlaps.length > 0) {
      const closest = overlaps[0].hoursApart;
      timingScore = closest <= 24 ? 1.8 : closest <= 48 ? 1.45 : 1.1;
      timingScore += Math.min(0.7, (overlaps.length - 1) * 0.35);
      timingScore = Math.min(2.5, Math.round(timingScore * 100) / 100);
      timingNotes.push(`${overlaps.length} card${overlaps.length === 1 ? '' : 's'} within 72h (closest ${closest}h).`);
    } else if (myDate === null) {
      timingNotes.push('No event date recorded yet.');
    } else {
      timingNotes.push('No timing overlap within 72h window.');
    }

    // 2. Source Echo Factor (0 - 2.5)
    const myShingles = shinglesMap.get(n.id) ?? new Set<string>();
    const echoMatches: Array<{ nodeId: string; title: string; sharedPhrases: string[] }> = [];
    for (const other of nodes) {
      if (other.id === n.id) continue;
      const otherShingles = shinglesMap.get(other.id);
      if (!otherShingles) continue;
      const shared: string[] = [];
      for (const s of myShingles) {
        if (otherShingles.has(s)) {
          shared.push(s);
          if (shared.length >= 4) break;
        }
      }
      if (shared.length >= 1) {
        echoMatches.push({ nodeId: other.id, title: other.title, sharedPhrases: shared });
      }
    }
    echoMatches.sort((a, b) => b.sharedPhrases.length - a.sharedPhrases.length);
    const totalShared = echoMatches.reduce((acc, m) => acc + m.sharedPhrases.length, 0);
    let echoScore = 0;
    const echoNotes: string[] = [];
    if (totalShared > 0) {
      echoScore = Math.min(2.5, Math.round((0.85 + totalShared * 0.42) * 100) / 100);
      echoNotes.push(`${totalShared} matching phrase fragment${totalShared === 1 ? '' : 's'} across ${echoMatches.length} source${echoMatches.length === 1 ? '' : 's'}.`);
    } else {
      echoNotes.push('No repeated scripted phrasing detected.');
    }

    // 3. Narrative Flip / Suppression (0 - 2.5)
    let flipScore = 0;
    const flipNotes: string[] = [];
    const hashChanged = n.hash_changed > 0;
    if (hashChanged) {
      flipScore += 1.6;
      flipNotes.push('SHA-256 mismatch detected vs previous snapshot.');
    }
    if (n.revisionCount > 1) {
      flipScore += Math.min(0.6, (n.revisionCount - 1) * 0.3);
      flipNotes.push(`${n.revisionCount} archived revisions logged.`);
    }
    if (n.status === 'flagged') {
      flipScore += 0.3;
      flipNotes.push('Flagged during audit for review.');
    }
    const lowerText = (n.body + ' ' + n.summary).toLowerCase();
    if (/(deleted|redacted|stealth edit|retracted|archived|removed|suppressed)/.test(lowerText)) {
      flipScore += 0.55;
      flipNotes.push('References deleted, retracted, or edited material.');
    }
    flipScore = Math.min(2.5, Math.round(flipScore * 100) / 100);
    if (flipNotes.length === 0) {
      flipNotes.push('SHA-256 stable; no stealth edits recorded.');
    }

    // 4. Entity Graph (0 - 2.5)
    const degree = adj.get(n.id)?.size ?? 0;
    const otherHubs = new Set([...hubIds].filter((id) => id !== n.id));
    const minHops = bfsMinHops(n.id, otherHubs, adj);
    let graphScore = 0;
    const graphNotes: string[] = [];
    if (degree >= 4) {
      graphScore = 2.4;
    } else if (degree === 3) {
      graphScore = 2.0;
    } else if (degree === 2) {
      graphScore = 1.45;
    } else if (degree === 1) {
      graphScore = 0.8;
    }
    if (minHops === 1) {
      graphScore = Math.min(2.5, graphScore + 0.35);
      graphNotes.push(`Directly linked to recurring hub node (${degree} total edges).`);
    } else if (minHops === 2) {
      graphScore = Math.min(2.5, graphScore + 0.15);
      graphNotes.push(`2 degrees from recurring hub (${degree} total edges).`);
    } else if (degree > 0) {
      graphNotes.push(`${degree} active link${degree === 1 ? '' : 's'} on the wall.`);
    } else {
      graphNotes.push('Isolated node — run Connector to discover links.');
    }
    graphScore = Math.min(2.5, Math.round(graphScore * 100) / 100);

    const total = Math.min(
      10,
      Math.round((timingScore + echoScore + flipScore + graphScore) * 10) / 10
    );

    results.set(n.id, {
      signal_score: total,
      score_timing: timingScore,
      score_echo: echoScore,
      score_flip: flipScore,
      score_graph: graphScore,
      score_breakdown: {
        timing: { score: timingScore, max: 2.5, notes: timingNotes, overlaps: overlaps.slice(0, 5) },
        echo: { score: echoScore, max: 2.5, notes: echoNotes, matches: echoMatches.slice(0, 5) },
        flip: { score: flipScore, max: 2.5, notes: flipNotes, revisions: n.revisionCount, hashChanged },
        graph: { score: graphScore, max: 2.5, notes: graphNotes, degree, minHopsToHub: minHops },
      },
    });
  }

  return results;
}
