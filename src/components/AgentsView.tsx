import { Check, GitBranch, Plane, Scissors, ShieldAlert, Sparkles } from 'lucide-react';
import type { AgentRun, AiContextItem, RoundtableRun, WallEdge, WallNode } from '../types';
import { RoundtablePanel } from './RoundtablePanel';

interface AgentsViewProps {
  nodes: WallNode[];
  edges: WallEdge[];
  runs: AgentRun[];
  roundtableRuns: RoundtableRun[];
  defaultRoundtableNodeId?: string;
  aiContextItems?: AiContextItem[];
  onRemoveAiContext?: (id: string) => void;
  onClearAiContext?: () => void;
  busyAgent: string | null;
  onRunAgent: (agent: 'harvester' | 'connector' | 'auditor' | 'flight_correlator') => Promise<void>;
  onApproveNode: (id: string) => Promise<void>;
  onDeleteNode: (id: string) => Promise<void>;
  onApproveEdge: (id: string) => Promise<void>;
  onCutEdge: (id: string) => Promise<void>;
  onJumpToNode: (id: string) => void;
  onRefresh: () => Promise<void>;
  onNotice: (kind: 'info' | 'error', text: string) => void;
}

export function AgentsView({
  nodes,
  edges,
  runs,
  roundtableRuns,
  defaultRoundtableNodeId,
  aiContextItems,
  onRemoveAiContext,
  onClearAiContext,
  busyAgent,
  onRunAgent,
  onApproveNode,
  onDeleteNode,
  onApproveEdge,
  onCutEdge,
  onJumpToNode,
  onRefresh,
  onNotice,
}: AgentsViewProps) {
  const draftNodes = nodes.filter((n) => n.status === 'draft');
  const draftEdges = edges.filter((e) => e.status === 'draft');
  const nodeMap = new Map(nodes.map((n) => [n.id, n]));

  return (
    <div className="h-full w-full overflow-y-auto bg-[#090B0E] p-3.5 sm:p-6">
      <div className="max-w-6xl mx-auto space-y-6 sm:space-y-8 pb-10">
        <div>
          <h1 className="font-display text-2xl sm:text-3xl font-semibold tracking-wide text-slate-100">
            AI Agents &amp; Draft Queue
          </h1>
          <p className="text-xs sm:text-sm text-slate-400 mt-1">
            Agents operate strictly in draft-only mode until you approve, label, or cut what lands on the wall.
          </p>
        </div>

        {/* Agent Controls */}
        <section className="grid grid-cols-1 sm:grid-cols-2 lg:grid-cols-4 gap-3 sm:gap-4">
          {[
            {
              key: 'harvester' as const,
              title: 'Harvester',
              desc: 'Extracts People, Orgs, Dates, Claims, and Receipts from recent notes and vault files.',
              icon: Sparkles,
              accent: 'text-amber-300',
              btn: 'Run Harvester',
            },
            {
              key: 'connector' as const,
              title: 'Connector',
              desc: 'Spots shared donors, 72h date overlaps, and scripted phrasing across every wall card.',
              icon: GitBranch,
              accent: 'text-cyan-300',
              btn: 'Run Connector',
            },
            {
              key: 'auditor' as const,
              title: 'Auditor',
              desc: 'Stress-tests high-scoring clusters for missing primary sources and circular citations.',
              icon: ShieldAlert,
              accent: 'text-red-300',
              btn: 'Run Auditor',
            },
            {
              key: 'flight_correlator' as const,
              title: 'Flight Correlator',
              desc: 'Matches historical travel logs and airport hubs against wall timelines and entities.',
              icon: Plane,
              accent: 'text-emerald-300',
              btn: 'Correlate Flights',
            },
          ].map((a) => {
            const Icon = a.icon;
            return (
              <div
                key={a.key}
                className="rounded-md border border-slate-800/90 bg-[#10141A] p-4 flex flex-col justify-between gap-4"
              >
                <div className="space-y-2">
                  <div className="flex items-center gap-2">
                    <Icon className={`w-4 h-4 ${a.accent}`} />
                    <h2 className="font-display text-lg font-semibold tracking-wide text-slate-100">
                      {a.title}
                    </h2>
                  </div>
                  <p className="text-xs leading-relaxed text-slate-400">{a.desc}</p>
                </div>
                <button
                  type="button"
                  disabled={busyAgent !== null}
                  onClick={() => void onRunAgent(a.key)}
                  className="w-full py-2 rounded-md border border-slate-700 hover:border-slate-500 bg-[#0A0D12] text-xs font-semibold text-slate-200 disabled:opacity-50 transition-colors"
                >
                  {busyAgent === a.key ? 'Running...' : a.btn}
                </button>
              </div>
            );
          })}
        </section>

        {/* Multi-Model Roundtable Cross-Talk */}
        <RoundtablePanel
          runs={roundtableRuns}
          nodes={nodes}
          aiContextItems={aiContextItems}
          onRemoveAiContext={onRemoveAiContext}
          onClearAiContext={onClearAiContext}
          onRefresh={onRefresh}
          onNotice={onNotice}
          defaultTargetNodeId={defaultRoundtableNodeId}
        />

        {/* Draft Review Queue */}
        <section className="grid grid-cols-1 lg:grid-cols-2 gap-6">
          <div className="space-y-3">
            <div className="flex items-baseline justify-between border-b border-slate-800 pb-2">
              <h2 className="font-display text-xl font-semibold text-slate-100">
                Draft Cards
              </h2>
              <span className="text-xs font-mono-tabular text-amber-300">
                {draftNodes.length} awaiting approval
              </span>
            </div>
            {draftNodes.length === 0 ? (
              <p className="text-xs text-slate-500 py-4">All cards on the wall have been reviewed.</p>
            ) : (
              <div className="space-y-2.5">
                {draftNodes.map((n) => (
                  <div
                    key={n.id}
                    className="rounded-md border border-dashed border-amber-500/40 bg-[#10141A] p-3.5 space-y-2"
                  >
                    <div className="flex items-start justify-between gap-2">
                      <div>
                        <div className="text-[11px] font-mono-tabular text-slate-400">
                          {n.kind} · by {n.created_by_agent || 'agent'} · {n.signal_score.toFixed(1)}/10
                        </div>
                        <button
                          type="button"
                          onClick={() => onJumpToNode(n.id)}
                          className="text-left text-sm font-medium text-slate-100 hover:text-cyan-300"
                        >
                          {n.title}
                        </button>
                      </div>
                      <div className="flex items-center gap-1 shrink-0">
                        <button
                          type="button"
                          onClick={() => void onApproveNode(n.id)}
                          className="inline-flex items-center gap-1 px-2.5 py-1 rounded bg-emerald-600 hover:bg-emerald-500 text-xs font-medium text-white"
                        >
                          <Check className="w-3 h-3" />
                          Approve
                        </button>
                        <button
                          type="button"
                          onClick={() => void onDeleteNode(n.id)}
                          className="px-2 py-1 rounded border border-red-500/30 hover:bg-red-500/15 text-xs text-red-300"
                        >
                          Drop
                        </button>
                      </div>
                    </div>
                    <p className="text-xs text-slate-400 line-clamp-2">{n.summary}</p>
                  </div>
                ))}
              </div>
            )}
          </div>

          <div className="space-y-3">
            <div className="flex items-baseline justify-between border-b border-slate-800 pb-2">
              <h2 className="font-display text-xl font-semibold text-slate-100">
                Unverified Red Strings
              </h2>
              <span className="text-xs font-mono-tabular text-amber-300">
                {draftEdges.length} dashed leads
              </span>
            </div>
            {draftEdges.length === 0 ? (
              <p className="text-xs text-slate-500 py-4">No unverified dashed red strings pending.</p>
            ) : (
              <div className="space-y-2.5">
                {draftEdges.map((e) => {
                  const s = nodeMap.get(e.source_id);
                  const t = nodeMap.get(e.target_id);
                  return (
                    <div
                      key={e.id}
                      className="rounded-md border border-dashed border-red-500/40 bg-[#10141A] p-3.5 space-y-2"
                    >
                      <div className="flex items-start justify-between gap-2">
                        <div className="min-w-0">
                          <div className="text-[11px] font-mono-tabular text-amber-300">
                            {e.label || 'suggested link'} · by {e.created_by_agent || 'agent'}
                          </div>
                          <div className="text-xs text-slate-200 mt-0.5">
                            {s?.title || e.source_id} <span className="text-slate-500">→</span> {t?.title || e.target_id}
                          </div>
                        </div>
                        <div className="flex items-center gap-1 shrink-0">
                          <button
                            type="button"
                            onClick={() => void onApproveEdge(e.id)}
                            className="inline-flex items-center gap-1 px-2.5 py-1 rounded bg-red-600 hover:bg-red-500 text-xs font-medium text-white"
                          >
                            <Check className="w-3 h-3" />
                            Solidify
                          </button>
                          <button
                            type="button"
                            onClick={() => void onCutEdge(e.id)}
                            className="inline-flex items-center gap-1 px-2 py-1 rounded border border-slate-700 hover:border-red-400 text-xs text-slate-300"
                          >
                            <Scissors className="w-3 h-3" />
                            Cut
                          </button>
                        </div>
                      </div>
                      {e.agent_reason && <p className="text-xs text-slate-400">{e.agent_reason}</p>}
                    </div>
                  );
                })}
              </div>
            )}
          </div>
        </section>

        {/* Agent Run Log */}
        <section className="space-y-3">
          <h2 className="font-display text-xl font-semibold text-slate-100 border-b border-slate-800 pb-2">
            Recent Agent Runs
          </h2>
          <div className="overflow-x-auto rounded-md border border-slate-800 bg-[#0D1117]">
            <table className="w-full text-left text-xs">
              <thead className="border-b border-slate-800 text-slate-400 font-mono-tabular">
                <tr>
                  <th className="px-4 py-2.5 font-medium">Agent</th>
                  <th className="px-4 py-2.5 font-medium">Status</th>
                  <th className="px-4 py-2.5 font-medium">Summary</th>
                  <th className="px-4 py-2.5 font-medium text-right">Time</th>
                </tr>
              </thead>
              <tbody className="divide-y divide-slate-800/70">
                {runs.length === 0 ? (
                  <tr>
                    <td colSpan={4} className="px-4 py-4 text-slate-500">
                      No agent runs logged yet.
                    </td>
                  </tr>
                ) : (
                  runs.map((r) => (
                    <tr key={r.id} className="hover:bg-[#121720]">
                      <td className="px-4 py-2.5 font-mono-tabular text-slate-200 whitespace-nowrap">
                        {r.agent}
                      </td>
                      <td className={`px-4 py-2.5 font-mono-tabular whitespace-nowrap ${r.status === 'error' ? 'text-red-400' : 'text-emerald-400'}`}>
                        {r.status}
                      </td>
                      <td className="px-4 py-2.5 text-slate-300 max-w-xl">{r.summary}</td>
                      <td className="px-4 py-2.5 font-mono-tabular text-slate-500 text-right whitespace-nowrap">
                        {r.created_at.slice(0, 16).replace('T', ' ')}Z
                      </td>
                    </tr>
                  ))
                )}
              </tbody>
            </table>
          </div>
        </section>
      </div>
    </div>
  );
}
