import { useEffect, useState } from 'react';
import {
  Check,
  ExternalLink,
  GitBranch,
  History,
  Link2,
  MessageSquare,
  Scissors,
  ShieldAlert,
  Sparkles,
  Trash2,
  Upload,
  X,
} from 'lucide-react';
import type { NodeKind, NodeRevision, NodeStatus, WallEdge, WallNode } from '../types';
import { VaultPreview } from './VaultPreview';

interface NodeInspectorProps {
  node: WallNode | null;
  edge: WallEdge | null;
  allNodes: WallNode[];
  onClose: () => void;
  onUpdateNode: (id: string, patch: Record<string, unknown>) => Promise<void>;
  onDeleteNode: (id: string) => Promise<void>;
  onUploadToNode: (nodeId: string, file: File) => Promise<void>;
  onUpdateEdge: (id: string, patch: Record<string, unknown>) => Promise<void>;
  onDeleteEdge: (id: string) => Promise<void>;
  onRunAgent: (agent: 'harvester' | 'connector' | 'auditor', nodeId: string) => Promise<void>;
  onOpenRoundtable?: (nodeId: string) => void;
  onStartLink: (nodeId: string) => void;
  busyAgent: string | null;
}

export function NodeInspector({
  node,
  edge,
  allNodes,
  onClose,
  onUpdateNode,
  onDeleteNode,
  onUploadToNode,
  onUpdateEdge,
  onDeleteEdge,
  onRunAgent,
  onOpenRoundtable,
  onStartLink,
  busyAgent,
}: NodeInspectorProps) {
  const [title, setTitle] = useState('');
  const [kind, setKind] = useState<NodeKind>('note');
  const [status, setStatus] = useState<NodeStatus>('confirmed');
  const [summary, setSummary] = useState('');
  const [body, setBody] = useState('');
  const [sourceUrl, setSourceUrl] = useState('');
  const [eventDate, setEventDate] = useState('');
  const [revisions, setRevisions] = useState<NodeRevision[]>([]);
  const [saving, setSaving] = useState(false);

  const [edgeLabel, setEdgeLabel] = useState('');
  const [edgeReason, setEdgeReason] = useState('');

  useEffect(() => {
    if (node) {
      setTitle(node.title);
      setKind(node.kind);
      setStatus(node.status);
      setSummary(node.summary);
      setBody(node.body);
      setSourceUrl(node.source_url);
      setEventDate(node.event_date ? node.event_date.slice(0, 16) : '');
      fetch(`/api/nodes/${encodeURIComponent(node.id)}/revisions`)
        .then((r) => (r.ok ? r.json() : { revisions: [] }))
        .then((d) => setRevisions(d.revisions || []))
        .catch(() => setRevisions([]));
    }
  }, [node?.id, node?.updated_at]);

  useEffect(() => {
    if (edge) {
      setEdgeLabel(edge.label);
      setEdgeReason(edge.agent_reason);
    }
  }, [edge?.id, edge?.label, edge?.agent_reason]);

  if (!node && !edge) return null;

  // EDGE INSPECTOR
  if (edge && !node) {
    const src = allNodes.find((n) => n.id === edge.source_id);
    const dst = allNodes.find((n) => n.id === edge.target_id);
    return (
      <aside className="fixed inset-0 z-50 w-full md:static md:w-[340px] shrink-0 h-full border-l border-slate-800/80 bg-[#0E1217] flex flex-col overflow-hidden pb-safe">
        <div className="flex items-center justify-between px-4 py-3 border-b border-slate-800/80">
          <h3 className="font-display text-lg font-semibold tracking-wide text-slate-100">
            Red String Link
          </h3>
          <button
            type="button"
            onClick={onClose}
            className="min-h-[44px] min-w-[44px] md:min-h-0 md:min-w-0 inline-flex items-center justify-center p-1.5 rounded text-slate-400 hover:text-slate-100 hover:bg-slate-800/60"
            aria-label="Close inspector"
          >
            <X className="w-5 h-5 md:w-4 md:h-4" />
          </button>
        </div>

        <div className="flex-1 overflow-y-auto p-4 space-y-5 text-sm">
          <div className="text-xs text-slate-400 space-y-1">
            <div>
              <span className="text-slate-500">From:</span>{' '}
              <span className="text-slate-200 font-medium">{src?.title || edge.source_id}</span>
            </div>
            <div>
              <span className="text-slate-500">To:</span>{' '}
              <span className="text-slate-200 font-medium">{dst?.title || edge.target_id}</span>
            </div>
            <div className="pt-1 font-mono-tabular">
              State:{' '}
              <span className={edge.status === 'confirmed' ? 'text-red-400' : 'text-amber-300'}>
                {edge.status}
              </span>
              {edge.created_by_agent ? ` · by ${edge.created_by_agent}` : ' · manual'}
            </div>
          </div>

          <div className="space-y-1.5">
            <label className="block text-xs text-slate-400">String Label</label>
            <input
              type="text"
              value={edgeLabel}
              onChange={(e) => setEdgeLabel(e.target.value)}
              placeholder="e.g. funded by, 48h overlap, suppressed"
              className="w-full rounded-md border border-slate-700/80 bg-[#080A0D] px-3 py-2 text-xs text-slate-100 focus:outline-none focus:border-cyan-400"
            />
            <div className="flex flex-wrap gap-1.5 pt-1">
              {['funded by', '48h overlap', 'shared donor', 'echo phrasing', 'suppressed'].map((preset) => (
                <button
                  key={preset}
                  type="button"
                  onClick={() => setEdgeLabel(preset)}
                  className="px-2 py-1 rounded text-[11px] bg-slate-800/80 hover:bg-slate-700 text-slate-300 transition-colors"
                >
                  {preset}
                </button>
              ))}
            </div>
          </div>

          <div className="space-y-1.5">
            <label className="block text-xs text-slate-400">Agent Reasoning / Evidence Note</label>
            <textarea
              rows={3}
              value={edgeReason}
              onChange={(e) => setEdgeReason(e.target.value)}
              className="w-full rounded-md border border-slate-700/80 bg-[#080A0D] px-3 py-2 text-xs text-slate-200 focus:outline-none focus:border-cyan-400"
            />
          </div>

          <div className="space-y-2 pt-2 border-t border-slate-800/80">
            <button
              type="button"
              onClick={() => onUpdateEdge(edge.id, { label: edgeLabel, agent_reason: edgeReason, status: 'confirmed' })}
              className="w-full inline-flex items-center justify-center gap-1.5 px-3 py-2 rounded-md bg-red-600 hover:bg-red-500 text-xs font-semibold text-white transition-colors"
            >
              <Check className="w-3.5 h-3.5" />
              Approve &amp; Save Solid Red
            </button>
            <button
              type="button"
              onClick={() => onUpdateEdge(edge.id, { label: edgeLabel, agent_reason: edgeReason })}
              className="w-full px-3 py-2 rounded-md border border-slate-700 hover:bg-slate-800 text-xs font-medium text-slate-200 transition-colors"
            >
              Save Label Only
            </button>
            <button
              type="button"
              onClick={() => onDeleteEdge(edge.id)}
              className="w-full inline-flex items-center justify-center gap-1.5 px-3 py-2 rounded-md border border-red-500/30 hover:bg-red-500/15 text-xs font-medium text-red-300 transition-colors"
            >
              <Scissors className="w-3.5 h-3.5" />
              Cut String
            </button>
          </div>
        </div>
      </aside>
    );
  }

  if (!node) return null;

  const scoreTone =
    node.signal_score >= 8.5
      ? 'text-red-400'
      : node.signal_score >= 7
      ? 'text-amber-300'
      : 'text-slate-200';

  const handleSave = async () => {
    setSaving(true);
    try {
      await onUpdateNode(node.id, {
        title: title.trim() || node.title,
        kind,
        status,
        summary,
        body,
        source_url: sourceUrl,
        event_date: eventDate ? new Date(eventDate).toISOString() : '',
      });
    } finally {
      setSaving(false);
    }
  };

  const b = node.score_breakdown;

  return (
    <aside className="fixed inset-0 z-50 w-full md:static md:w-[380px] shrink-0 h-full border-l border-slate-800/80 bg-[#0E1217] flex flex-col overflow-hidden pb-safe">
      <div className="flex items-center justify-between gap-2 px-4 py-3 border-b border-slate-800/80">
        <div className="min-w-0">
          <div className="text-[11px] text-slate-400 font-mono-tabular truncate">
            {node.kind} · {node.status} · {node.signal_score.toFixed(1)} / 10
          </div>
          <h3 className="font-display text-lg font-semibold tracking-wide text-slate-100 truncate">
            {node.title}
          </h3>
        </div>
        <button
          type="button"
          onClick={onClose}
          className="min-h-[44px] min-w-[44px] md:min-h-0 md:min-w-0 inline-flex items-center justify-center p-1.5 rounded text-slate-400 hover:text-slate-100 hover:bg-slate-800/60 shrink-0"
          aria-label="Close inspector"
        >
          <X className="w-5 h-5 md:w-4 md:h-4" />
        </button>
      </div>

      <div className="flex-1 overflow-y-auto p-4 space-y-5 text-sm">
        {/* Quick actions */}
        <div className="flex flex-wrap gap-1.5">
          {node.status === 'draft' && (
            <button
              type="button"
              onClick={() => onUpdateNode(node.id, { status: 'confirmed' })}
              className="inline-flex items-center gap-1 px-2.5 py-1.5 rounded bg-emerald-600 hover:bg-emerald-500 text-xs font-semibold text-white whitespace-nowrap"
            >
              <Check className="w-3.5 h-3.5" />
              Approve Draft
            </button>
          )}
          <button
            type="button"
            onClick={() => onStartLink(node.id)}
            className="inline-flex items-center gap-1 px-2.5 py-1.5 rounded border border-slate-700 hover:border-red-400 text-xs text-slate-200 whitespace-nowrap"
          >
            <Link2 className="w-3.5 h-3.5 text-red-400" />
            Draw String
          </button>
          <button
            type="button"
            disabled={busyAgent !== null}
            onClick={() => onRunAgent('harvester', node.id)}
            className="inline-flex items-center gap-1 px-2.5 py-1.5 rounded border border-slate-700 hover:border-amber-400 text-xs text-amber-200 disabled:opacity-50 whitespace-nowrap"
          >
            <Sparkles className="w-3.5 h-3.5" />
            {busyAgent === 'harvester' ? 'Harvesting...' : 'Harvester'}
          </button>
          <button
            type="button"
            disabled={busyAgent !== null}
            onClick={() => onRunAgent('connector', node.id)}
            className="inline-flex items-center gap-1 px-2.5 py-1.5 rounded border border-slate-700 hover:border-cyan-400 text-xs text-cyan-200 disabled:opacity-50 whitespace-nowrap"
          >
            <GitBranch className="w-3.5 h-3.5" />
            {busyAgent === 'connector' ? 'Linking...' : 'Connector'}
          </button>
          <button
            type="button"
            disabled={busyAgent !== null}
            onClick={() => onRunAgent('auditor', node.id)}
            className="inline-flex items-center gap-1 px-2.5 py-1.5 rounded border border-slate-700 hover:border-red-400 text-xs text-red-200 disabled:opacity-50 whitespace-nowrap"
          >
            <ShieldAlert className="w-3.5 h-3.5" />
            {busyAgent === 'auditor' ? 'Auditing...' : 'Auditor'}
          </button>
          {onOpenRoundtable && (
            <button
              type="button"
              onClick={() => onOpenRoundtable(node.id)}
              className="inline-flex items-center gap-1 px-2.5 py-1.5 rounded border border-slate-700 hover:border-cyan-400 text-xs text-cyan-200 whitespace-nowrap"
            >
              <MessageSquare className="w-3.5 h-3.5" />
              Deep Dive
            </button>
          )}
        </div>

        {/* Signal Score Breakdown */}
        <section className="pt-3 border-t border-slate-800/80 space-y-2.5">
          <div className="flex items-baseline justify-between">
            <h4 className="text-xs font-semibold text-slate-300">Signal Score</h4>
            <span className={`font-mono-tabular text-base font-semibold ${scoreTone}`}>
              {node.signal_score.toFixed(1)} / 10
            </span>
          </div>

          {[
            { label: 'Timing Collision (72h)', val: b.timing?.score ?? node.score_timing, note: b.timing?.notes?.[0], color: 'bg-amber-400' },
            { label: 'Source Echo Factor', val: b.echo?.score ?? node.score_echo, note: b.echo?.notes?.[0], color: 'bg-cyan-400' },
            { label: 'Narrative Flip (SHA-256)', val: b.flip?.score ?? node.score_flip, note: b.flip?.notes?.[0], color: 'bg-red-400' },
            { label: 'Entity Graph Centrality', val: b.graph?.score ?? node.score_graph, note: b.graph?.notes?.[0], color: 'bg-slate-300' },
          ].map((row) => (
            <div key={row.label} className="space-y-1">
              <div className="flex justify-between text-[11px]">
                <span className="text-slate-400">{row.label}</span>
                <span className="font-mono-tabular text-slate-200">{row.val.toFixed(2)} / 2.5</span>
              </div>
              <div className="h-1.5 rounded-full bg-slate-800 overflow-hidden">
                <div
                  className={`h-full ${row.color}`}
                  style={{ width: `${Math.min(100, (row.val / 2.5) * 100)}%` }}
                />
              </div>
              {row.note && <p className="text-[11px] text-slate-500 leading-snug">{row.note}</p>}
            </div>
          ))}
        </section>

        {/* Vault File Preview */}
        <section className="pt-3 border-t border-slate-800/80 space-y-2.5">
          <div className="flex items-center justify-between">
            <h4 className="text-xs font-semibold text-slate-300">Vault Receipt</h4>
            <label className="inline-flex items-center gap-1 cursor-pointer text-[11px] text-cyan-300 hover:text-cyan-200">
              <Upload className="w-3 h-3" />
              Attach / Replace
              <input
                type="file"
                className="sr-only"
                onChange={(e) => {
                  const f = e.target.files?.[0];
                  if (f) onUploadToNode(node.id, f);
                }}
              />
            </label>
          </div>
          {node.vault_file ? (
            <VaultPreview file={node.vault_file} compact />
          ) : (
            <p className="text-xs text-slate-500">
              No file attached. Drop any PDF, screenshot, or transcript directly onto this card to archive in the_vault.
            </p>
          )}
        </section>

        {/* Editable Fields */}
        <section className="pt-3 border-t border-slate-800/80 space-y-3">
          <div>
            <label className="block text-[11px] text-slate-400 mb-1">Title</label>
            <input
              type="text"
              value={title}
              onChange={(e) => setTitle(e.target.value)}
              className="w-full rounded-md border border-slate-700/80 bg-[#080A0D] px-2.5 py-1.5 text-xs text-slate-100 focus:outline-none focus:border-cyan-400"
            />
          </div>

          <div className="grid grid-cols-2 gap-2">
            <div>
              <label className="block text-[11px] text-slate-400 mb-1">Kind</label>
              <select
                value={kind}
                onChange={(e) => setKind(e.target.value as NodeKind)}
                className="w-full rounded-md border border-slate-700/80 bg-[#080A0D] px-2 py-1.5 text-xs text-slate-100 focus:outline-none focus:border-cyan-400"
              >
                <option value="receipt">Receipt</option>
                <option value="note">Note</option>
                <option value="person">Person</option>
                <option value="org">Org</option>
                <option value="event">Event</option>
                <option value="claim">Claim</option>
                <option value="flight">Flight</option>
              </select>
            </div>
            <div>
              <label className="block text-[11px] text-slate-400 mb-1">Status</label>
              <select
                value={status}
                onChange={(e) => setStatus(e.target.value as NodeStatus)}
                className="w-full rounded-md border border-slate-700/80 bg-[#080A0D] px-2 py-1.5 text-xs text-slate-100 focus:outline-none focus:border-cyan-400"
              >
                <option value="confirmed">Confirmed</option>
                <option value="draft">Draft</option>
                <option value="flagged">Flagged</option>
                <option value="archived">Archived</option>
              </select>
            </div>
          </div>

          <div>
            <label className="block text-[11px] text-slate-400 mb-1">Event / Filing Date</label>
            <input
              type="datetime-local"
              value={eventDate}
              onChange={(e) => setEventDate(e.target.value)}
              className="w-full rounded-md border border-slate-700/80 bg-[#080A0D] px-2.5 py-1.5 text-xs text-slate-100 focus:outline-none focus:border-cyan-400"
            />
          </div>

          <div>
            <label className="block text-[11px] text-slate-400 mb-1">Source URL</label>
            <div className="flex gap-1.5">
              <input
                type="url"
                value={sourceUrl}
                onChange={(e) => setSourceUrl(e.target.value)}
                placeholder="https://..."
                className="flex-1 rounded-md border border-slate-700/80 bg-[#080A0D] px-2.5 py-1.5 text-xs text-slate-100 focus:outline-none focus:border-cyan-400"
              />
              {sourceUrl && (
                <a
                  href={sourceUrl}
                  target="_blank"
                  rel="noreferrer"
                  className="p-2 rounded-md border border-slate-700 text-cyan-300 hover:bg-slate-800"
                  aria-label="Open source link"
                >
                  <ExternalLink className="w-3.5 h-3.5" />
                </a>
              )}
            </div>
          </div>

          <div>
            <label className="block text-[11px] text-slate-400 mb-1">Summary</label>
            <textarea
              rows={2}
              value={summary}
              onChange={(e) => setSummary(e.target.value)}
              className="w-full rounded-md border border-slate-700/80 bg-[#080A0D] px-2.5 py-1.5 text-xs text-slate-200 focus:outline-none focus:border-cyan-400"
            />
          </div>

          <div>
            <label className="block text-[11px] text-slate-400 mb-1">Full Evidence Text</label>
            <textarea
              rows={5}
              value={body}
              onChange={(e) => setBody(e.target.value)}
              className="w-full rounded-md border border-slate-700/80 bg-[#080A0D] px-2.5 py-1.5 text-xs text-slate-200 font-mono-tabular focus:outline-none focus:border-cyan-400"
            />
          </div>

          <div className="flex items-center justify-between gap-2 pt-1">
            <button
              type="button"
              onClick={() => onDeleteNode(node.id)}
              className="inline-flex items-center gap-1 px-3 py-1.5 rounded-md border border-red-500/30 hover:bg-red-500/15 text-xs text-red-300 transition-colors"
            >
              <Trash2 className="w-3.5 h-3.5" />
              Delete
            </button>
            <button
              type="button"
              onClick={handleSave}
              disabled={saving}
              className="px-4 py-1.5 rounded-md bg-amber-500 hover:bg-amber-400 disabled:opacity-50 text-xs font-semibold text-slate-950 transition-colors"
            >
              {saving ? 'Saving...' : 'Save Changes'}
            </button>
          </div>
        </section>

        {/* SHA-256 Revision History */}
        <section className="pt-3 border-t border-slate-800/80 space-y-2">
          <div className="flex items-center gap-1.5 text-xs font-semibold text-slate-300">
            <History className="w-3.5 h-3.5 text-slate-400" />
            SHA-256 Hash History
          </div>
          <div className="text-[11px] font-mono-tabular text-slate-400 break-all">
            Current: <span className="text-slate-200">{node.sha256_hash.slice(0, 24)}...</span>
          </div>
          {node.hash_changed > 0 && node.prev_sha256_hash && (
            <div className="text-[11px] font-mono-tabular text-red-300 break-all">
              Changed from: {node.prev_sha256_hash.slice(0, 24)}...
            </div>
          )}
          {revisions.length > 0 && (
            <div className="space-y-1.5 pt-1">
              {revisions.map((rev) => (
                <div key={rev.id} className="rounded border border-slate-800 bg-[#0A0D12] p-2 text-[11px] space-y-0.5">
                  <div className="flex justify-between text-slate-400 font-mono-tabular">
                    <span>{rev.sha256_hash.slice(0, 10)}</span>
                    <span>{rev.created_at.slice(0, 10)}</span>
                  </div>
                  <div className="text-slate-300">{rev.diff_note}</div>
                </div>
              ))}
            </div>
          )}
        </section>
      </div>
    </aside>
  );
}
