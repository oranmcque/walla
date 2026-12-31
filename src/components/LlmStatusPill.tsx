import { useCallback, useEffect, useRef, useState } from 'react';
import { RefreshCw } from 'lucide-react';
import type { LlmLiveStatus } from '../types';

interface LlmStatusPillProps {
  refreshSignal?: number;
  onStatusLoaded?: (status: LlmLiveStatus) => void;
  onNotice?: (kind: 'info' | 'error', text: string) => void;
}

const STRATEGY_SHORT: Record<LlmLiveStatus['strategy'], string> = {
  strict_priority: 'Priority',
  round_robin: 'Round-Robin',
  random_healthy: 'Random',
};

function fmtCooldown(until: number | null, nowMs: number): string {
  if (!until || until <= nowMs) return '';
  const s = Math.max(0, Math.ceil((until - nowMs) / 1000));
  return `${Math.floor(s / 60)}:${String(s % 60).padStart(2, '0')}`;
}

export function LlmStatusPill({ refreshSignal = 0, onStatusLoaded, onNotice }: LlmStatusPillProps) {
  const [status, setStatus] = useState<LlmLiveStatus | null>(null);
  const [open, setOpen] = useState(false);
  const [busy, setBusy] = useState(false);
  const [nowMs, setNowMs] = useState(() => Date.now());
  const containerRef = useRef<HTMLDivElement | null>(null);

  const loadStatus = useCallback(async () => {
    try {
      const res = await fetch('/api/llm/status');
      if (!res.ok) return;
      const data = (await res.json()) as LlmLiveStatus;
      setStatus(data);
      onStatusLoaded?.(data);
    } catch {
      // Quietly ignore transient network failure
    }
  }, [onStatusLoaded]);

  useEffect(() => {
    void loadStatus();
  }, [loadStatus, refreshSignal]);

  useEffect(() => {
    if (!open) return;
    const t = window.setInterval(() => setNowMs(Date.now()), 1000);
    const onDocClick = (e: MouseEvent) => {
      if (containerRef.current && !containerRef.current.contains(e.target as Node)) {
        setOpen(false);
      }
    };
    document.addEventListener('mousedown', onDocClick);
    return () => {
      window.clearInterval(t);
      document.removeEventListener('mousedown', onDocClick);
    };
  }, [open]);

  const pinKey = async (pinnedKeyId: string | null) => {
    setBusy(true);
    try {
      const res = await fetch('/api/llm/config/pin', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ pinnedKeyId }),
      });
      if (res.ok) {
        const data = (await res.json()) as LlmLiveStatus;
        setStatus(data);
        onStatusLoaded?.(data);
        onNotice?.('info', pinnedKeyId ? 'Pinned active LLM key.' : 'Returned to automatic routing.');
      }
    } finally {
      setBusy(false);
    }
  };

  const toggleFallback = async () => {
    if (!status) return;
    setBusy(true);
    try {
      const res = await fetch('/api/llm/config/pin', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ autoFallback: !status.autoFallback }),
      });
      if (res.ok) {
        const data = (await res.json()) as LlmLiveStatus;
        setStatus(data);
        onStatusLoaded?.(data);
      }
    } finally {
      setBusy(false);
    }
  };

  const resetCooldowns = async () => {
    setBusy(true);
    try {
      const res = await fetch('/api/llm/config/reset-cooldowns', { method: 'POST' });
      if (res.ok) {
        await loadStatus();
        onNotice?.('info', 'Reset all LLM key cooldowns.');
      }
    } finally {
      setBusy(false);
    }
  };

  if (!status) return null;

  const provLabel = status.activeProvider ? status.activeProvider.toUpperCase() : 'NO KEY';

  return (
    <div ref={containerRef} className="relative inline-block">
      <button
        type="button"
        onClick={() => {
          setOpen((v) => !v);
          void loadStatus();
        }}
        className="inline-flex items-center gap-2 px-2.5 py-1 rounded border border-slate-700/90 bg-[#0D1117]/90 hover:border-cyan-400 text-[11px] font-mono-tabular text-slate-200 whitespace-nowrap transition-colors"
      >
        <span className="text-cyan-300 font-semibold">
          {provLabel} · {status.activeKeyLabel || 'Unconfigured'}
        </span>
        <span className="text-slate-600">|</span>
        <span className={status.healthyBackups > 0 ? 'text-emerald-400' : 'text-amber-300'}>
          {status.healthyBackups} backup{status.healthyBackups === 1 ? '' : 's'}
        </span>
        <span className="text-slate-600">|</span>
        <span className="text-slate-400">
          {status.pinnedKeyId ? 'Pinned' : STRATEGY_SHORT[status.strategy]}
        </span>
      </button>

      {open && (
        <div className="absolute right-0 mt-1.5 w-72 z-50 rounded-md border border-slate-700 bg-[#0C1016]/95 backdrop-blur-xl shadow-2xl shadow-black/70 p-3 space-y-3 text-xs">
          <div className="flex items-center justify-between border-b border-slate-800 pb-2">
            <span className="font-semibold text-slate-100">Active LLM Routing</span>
            <button
              type="button"
              disabled={busy}
              onClick={() => void resetCooldowns()}
              className="inline-flex items-center gap-1 text-[11px] text-amber-300 hover:text-amber-200 disabled:opacity-50"
            >
              <RefreshCw className="w-3 h-3" />
              Reset CDs
            </button>
          </div>

          <label className="flex items-center justify-between gap-2 text-[11px] text-slate-300 cursor-pointer">
            <span>Auto-Fallback on error/429</span>
            <input
              type="checkbox"
              checked={status.autoFallback}
              disabled={busy}
              onChange={() => void toggleFallback()}
              className="accent-cyan-400"
            />
          </label>

          <div className="space-y-1 max-h-48 overflow-y-auto">
            <button
              type="button"
              disabled={busy}
              onClick={() => void pinKey(null)}
              className={`w-full text-left px-2 py-1.5 rounded text-[11px] flex items-center justify-between ${
                !status.pinnedKeyId
                  ? 'bg-cyan-500/15 text-cyan-200 border border-cyan-500/40'
                  : 'text-slate-300 hover:bg-slate-800/70'
              }`}
            >
              <span>Auto ({STRATEGY_SHORT[status.strategy]})</span>
              {!status.pinnedKeyId && <span className="font-mono-tabular text-[10px]">active</span>}
            </button>

            {status.availableKeys.map((k) => {
              const cd = fmtCooldown(k.cooldownUntil, nowMs);
              const isPinned = status.pinnedKeyId === k.id;
              return (
                <button
                  key={k.id}
                  type="button"
                  disabled={busy}
                  onClick={() => void pinKey(k.id)}
                  className={`w-full text-left px-2 py-1.5 rounded text-[11px] flex items-center justify-between gap-2 ${
                    isPinned
                      ? 'bg-amber-500/15 text-amber-200 border border-amber-500/40'
                      : 'text-slate-300 hover:bg-slate-800/70'
                  }`}
                >
                  <span className="truncate">
                    {k.provider} · {k.label}
                  </span>
                  <span
                    className={`font-mono-tabular text-[10px] shrink-0 ${
                      cd ? 'text-amber-300' : k.status === 'active' || k.status === 'untested' ? 'text-emerald-400' : 'text-red-400'
                    }`}
                  >
                    {cd ? `CD ${cd}` : isPinned ? 'pinned' : k.status}
                  </span>
                </button>
              );
            })}
          </div>
        </div>
      )}
    </div>
  );
}
