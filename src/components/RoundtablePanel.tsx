import { useState } from 'react';
import { GitBranch, MessageSquare, Trash2, X } from 'lucide-react';
import type { AiContextItem, RoundtableRun, WallNode } from '../types';
import { LlmStatusPill } from './LlmStatusPill';

interface RoundtablePanelProps {
  runs: RoundtableRun[];
  nodes: WallNode[];
  aiContextItems?: AiContextItem[];
  onRemoveAiContext?: (id: string) => void;
  onClearAiContext?: () => void;
  onRefresh: () => Promise<void>;
  onNotice: (kind: 'info' | 'error', text: string) => void;
  defaultTargetNodeId?: string;
}

export function RoundtablePanel({
  runs,
  nodes,
  aiContextItems = [],
  onRemoveAiContext,
  onClearAiContext,
  onRefresh,
  onNotice,
  defaultTargetNodeId = '',
}: RoundtablePanelProps) {
  const [topic, setTopic] = useState('');
  const [targetNodeId, setTargetNodeId] = useState(defaultTargetNodeId);
  const [rounds, setRounds] = useState(2);
  const [running, setRunning] = useState(false);
  const [selectedRunId, setSelectedRunId] = useState<string | null>(runs[0]?.id ?? null);
  const [applyingId, setApplyingId] = useState<string | null>(null);
  const [statusTick, setStatusTick] = useState(0);

  const selectedRun = runs.find((r) => r.id === selectedRunId) ?? runs[0] ?? null;

  const handleRun = async () => {
    setRunning(true);
    try {
      const res = await fetch('/api/roundtable/run', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          topic: topic.trim() || undefined,
          targetNodeId: targetNodeId || undefined,
          rounds,
          externalContext: aiContextItems.map((c) => ({
            title: c.title,
            url: c.url,
            kind: c.kind,
            content: c.content,
          })),
        }),
      });
      const data = await res.json();
      if (!res.ok) throw new Error(data.error || 'Roundtable failed.');
      await onRefresh();
      setSelectedRunId(data.run.id);
      setTopic('');
      onNotice('info', 'Multi-model roundtable finished. Review synthesis and proposed draft leads.');
    } catch (err) {
      onNotice('error', err instanceof Error ? err.message : 'Roundtable failed.');
    } finally {
      setRunning(false);
      setStatusTick((t) => t + 1);
    }
  };

  const handleApplyLeads = async (runId: string) => {
    setApplyingId(runId);
    try {
      const res = await fetch(`/api/roundtable/${encodeURIComponent(runId)}/apply-leads`, {
        method: 'POST',
      });
      const data = await res.json();
      if (!res.ok) throw new Error(data.error || 'Failed to apply leads.');
      await onRefresh();
      onNotice(
        'info',
        `Added ${data.createdNodes} draft card(s) and ${data.createdEdges} dashed red string(s) to the Wall.`
      );
    } catch (err) {
      onNotice('error', err instanceof Error ? err.message : 'Could not push leads.');
    } finally {
      setApplyingId(null);
    }
  };

  const handleDeleteRun = async (runId: string) => {
    await fetch(`/api/roundtable/${encodeURIComponent(runId)}`, { method: 'DELETE' });
    if (selectedRunId === runId) setSelectedRunId(null);
    await onRefresh();
  };

  return (
    <section className="space-y-4">
      <div className="flex flex-wrap items-center justify-between gap-2 border-b border-slate-800 pb-2">
        <div className="flex items-center gap-2">
          <MessageSquare className="w-4 h-4 text-cyan-400" />
          <h2 className="font-display text-xl font-semibold text-slate-100">
            Multi-Model Deep-Dive Roundtable
          </h2>
        </div>
        <LlmStatusPill refreshSignal={statusTick} onNotice={onNotice} />
      </div>

      {/* Launcher */}
      <div className="rounded-md border border-slate-800 bg-[#0D1117] p-4 space-y-3">
        <div className="grid grid-cols-1 md:grid-cols-12 gap-2.5">
          <input
            type="text"
            value={topic}
            onChange={(e) => setTopic(e.target.value)}
            placeholder="Deep-dive prompt (e.g. Challenge whether the N784ML flight matches the Rev 2 stealth edit)"
            className="md:col-span-6 rounded border border-slate-700 bg-[#080A0D] px-3 py-2 text-xs text-slate-100 placeholder:text-slate-500 focus:outline-none focus:border-cyan-400"
          />
          <select
            value={targetNodeId}
            onChange={(e) => setTargetNodeId(e.target.value)}
            className="md:col-span-3 rounded border border-slate-700 bg-[#080A0D] px-2.5 py-2 text-xs text-slate-200 focus:outline-none focus:border-cyan-400"
          >
            <option value="">Scope: Full Wall</option>
            {nodes.map((n) => (
              <option key={n.id} value={n.id}>
                Card: {n.title.slice(0, 32)}
              </option>
            ))}
          </select>
          <select
            value={rounds}
            onChange={(e) => setRounds(Number(e.target.value))}
            className="md:col-span-1 rounded border border-slate-700 bg-[#080A0D] px-2 py-2 text-xs text-slate-200"
          >
            <option value={1}>1R</option>
            <option value={2}>2R</option>
            <option value={3}>3R</option>
            <option value={4}>4R</option>
          </select>
          <button
            type="button"
            disabled={running}
            onClick={() => void handleRun()}
            className="md:col-span-2 rounded bg-cyan-500/20 hover:bg-cyan-500/30 border border-cyan-400/60 px-3 py-2 text-xs font-semibold text-cyan-200 disabled:opacity-50 whitespace-nowrap"
          >
            {running ? 'Debating...' : 'Start Roundtable'}
          </button>
        </div>
        {aiContextItems.length > 0 && (
          <div className="pt-2.5 border-t border-slate-800/80 space-y-2">
            <div className="flex items-center justify-between text-[11px] font-mono-tabular">
              <span className="text-amber-300">
                Attached Browser / Search Context ({aiContextItems.length})
              </span>
              {onClearAiContext && (
                <button
                  type="button"
                  onClick={onClearAiContext}
                  className="text-slate-400 hover:text-slate-200 underline"
                >
                  Clear all
                </button>
              )}
            </div>
            <div className="space-y-1.5">
              {aiContextItems.map((item) => (
                <div
                  key={item.id}
                  className="flex items-center justify-between gap-2 rounded border border-amber-500/25 bg-amber-500/5 px-2.5 py-1.5 text-[11px]"
                >
                  <span className="truncate text-slate-200">
                    <span className="font-mono-tabular text-amber-300">{item.kind}</span>
                    {' · '}
                    {item.title}
                    {item.sourceLabel ? ` (${item.sourceLabel})` : ''}
                  </span>
                  {onRemoveAiContext && (
                    <button
                      type="button"
                      onClick={() => onRemoveAiContext(item.id)}
                      className="text-slate-500 hover:text-red-300 shrink-0"
                      aria-label={`Remove ${item.title}`}
                    >
                      <X className="w-3.5 h-3.5" />
                    </button>
                  )}
                </div>
              ))}
            </div>
          </div>
        )}
        <p className="text-[11px] text-slate-500">
          Configured models (Gemini, DeepSeek, NanoGPT, Custom) debate turn-by-turn, challenge assumptions, and synthesize draft leads for your approval. Adjust speakers in Settings.
        </p>
      </div>

      {/* Transcript History + Viewer */}
      {runs.length > 0 && (
        <div className="grid grid-cols-1 lg:grid-cols-12 gap-4">
          <div className="lg:col-span-4 space-y-2 max-h-[420px] overflow-y-auto">
            {runs.map((r) => {
              const active = selectedRun?.id === r.id;
              return (
                <div
                  key={r.id}
                  onClick={() => setSelectedRunId(r.id)}
                  className={`rounded-md border p-3 cursor-pointer transition-colors space-y-1 ${
                    active
                      ? 'border-cyan-400/70 bg-[#121923]'
                      : 'border-slate-800 bg-[#10141A] hover:border-slate-600'
                  }`}
                >
                  <div className="flex items-start justify-between gap-2">
                    <span className="text-xs font-medium text-slate-100 line-clamp-2">{r.topic}</span>
                    <button
                      type="button"
                      onClick={(e) => {
                        e.stopPropagation();
                        void handleDeleteRun(r.id);
                      }}
                      className="p-0.5 text-slate-500 hover:text-red-400 shrink-0"
                      aria-label="Delete transcript"
                    >
                      <Trash2 className="w-3 h-3" />
                    </button>
                  </div>
                  <div className="text-[10px] font-mono-tabular text-slate-500">
                    {r.rounds}R · {r.participants.length} models · {r.proposed_leads.length} leads · {r.created_at.slice(0, 10)}
                  </div>
                </div>
              );
            })}
          </div>

          <div className="lg:col-span-8 rounded-md border border-slate-800 bg-[#0D1117] p-4 space-y-4 max-h-[520px] overflow-y-auto">
            {selectedRun && (
              <>
                <div className="pb-3 border-b border-slate-800 space-y-2">
                  <div className="text-sm font-semibold text-slate-100">{selectedRun.topic}</div>
                  <div className="rounded border border-amber-500/30 bg-amber-500/5 p-3 space-y-1">
                    <div className="text-[11px] font-mono-tabular text-amber-300">
                      Synthesizer Consensus
                    </div>
                    <p className="text-xs leading-relaxed text-slate-200">{selectedRun.synthesis}</p>
                  </div>
                </div>

                {selectedRun.proposed_leads.length > 0 && (
                  <div className="space-y-2 pb-3 border-b border-slate-800">
                    <div className="flex items-center justify-between">
                      <span className="text-xs font-semibold text-slate-300">
                        Proposed Draft Leads ({selectedRun.proposed_leads.length})
                      </span>
                      <button
                        type="button"
                        disabled={applyingId === selectedRun.id}
                        onClick={() => void handleApplyLeads(selectedRun.id)}
                        className="inline-flex items-center gap-1 px-2.5 py-1 rounded bg-amber-500 hover:bg-amber-400 text-[11px] font-semibold text-slate-950 disabled:opacity-50"
                      >
                        <GitBranch className="w-3 h-3" />
                        {applyingId === selectedRun.id ? 'Pushing...' : 'Push Draft Leads to Wall'}
                      </button>
                    </div>
                    <div className="space-y-1.5">
                      {selectedRun.proposed_leads.map((l, i) => (
                        <div key={i} className="rounded border border-slate-800 bg-[#080A0D] p-2 text-[11px] text-slate-300">
                          <span className="font-mono-tabular text-amber-300">{l.type}</span>
                          {' · '}
                          {l.type === 'node' ? (
                            <span>
                              <strong className="text-slate-100">{l.title}</strong> — {l.summary}
                            </span>
                          ) : (
                            <span>
                              {l.source_id} → {l.target_id} ({l.label}): {l.reason}
                            </span>
                          )}
                        </div>
                      ))}
                    </div>
                  </div>
                )}

                <div className="space-y-3">
                  {selectedRun.transcript.map((m, i) => (
                    <div
                      key={i}
                      className={`rounded border p-3 space-y-1.5 ${
                        m.error
                          ? 'border-red-500/30 bg-red-950/20'
                          : 'border-slate-800 bg-[#11151C]'
                      }`}
                    >
                      <div className="flex flex-wrap items-center justify-between gap-2 text-[11px] font-mono-tabular">
                        <span className="font-semibold text-cyan-300">
                          Round {m.round} · {m.name}
                        </span>
                        <span className="text-slate-500">
                          {m.provider}:{m.model}
                        </span>
                      </div>
                      <p className={`text-xs leading-relaxed whitespace-pre-wrap ${m.error ? 'text-red-300' : 'text-slate-300'}`}>
                        {m.content}
                      </p>
                    </div>
                  ))}
                </div>
              </>
            )}
          </div>
        </div>
      )}
    </section>
  );
}
