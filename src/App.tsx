import { useCallback, useEffect, useState } from 'react';
import {
  Bot,
  Globe,
  HardDrive,
  Landmark,
  Menu,
  Network,
  Newspaper,
  Plane,
  Plus,
  Search,
  Settings,
  X,
} from 'lucide-react';
import { AgentsView } from './components/AgentsView';
import { Aviation3DView } from './components/Aviation3DView';
import { BrowserDrawer } from './components/BrowserDrawer';
import { CaptureModal } from './components/CaptureModal';
import { FollowTheMoneyView } from './components/FollowTheMoneyView';
import { InvestigationWall } from './components/InvestigationWall';
import { NewsWallView } from './components/NewsWallView';
import { SearchBackupView } from './components/SearchBackupView';
import { SettingsView } from './components/SettingsView';
import { VaultView } from './components/VaultView';
import type { AiContextItem, AirportHub, GrabbedPageResult, WorkspaceSnapshot } from './types';

type Tab = 'news' | 'intel' | 'wall' | 'aviation' | 'vault' | 'agents' | 'search' | 'settings';

const EMPTY_STATS = {
  nodes: 0,
  draftNodes: 0,
  highSignalNodes: 0,
  flaggedNodes: 0,
  edges: 0,
  confirmedEdges: 0,
  draftEdges: 0,
  vaultFiles: 0,
  vaultBytes: 0,
  flights: 0,
  dbSizeBytes: 0,
  vaultDir: './the_vault',
  dbPath: './data/walla_walla.db',
};

export default function App() {
  const [tab, setTab] = useState<Tab>('news');
  const [settingsSubTab, setSettingsSubTab] = useState<'gateway' | 'aviation' | 'providers' | 'news' | 'intel' | undefined>(undefined);
  const [snapshot, setSnapshot] = useState<WorkspaceSnapshot>({
    nodes: [],
    edges: [],
    vaultFiles: [],
    agentRuns: [],
    flights: [],
    roundtableRuns: [],
    stats: EMPTY_STATS,
  });
  const [hubs, setHubs] = useState<AirportHub[]>([]);
  const [loading, setLoading] = useState(true);
  const [captureOpen, setCaptureOpen] = useState(false);
  const [busyAgent, setBusyAgent] = useState<string | null>(null);
  const [focusNodeId, setFocusNodeId] = useState<string | null>(null);
  const [roundtableNodeId, setRoundtableNodeId] = useState<string>('');
  const [browserOpen, setBrowserOpen] = useState(false);
  const [browserUrl, setBrowserUrl] = useState<string>('');
  const [mobileMenuOpen, setMobileMenuOpen] = useState(false);
  const [aiContextItems, setAiContextItems] = useState<AiContextItem[]>([]);
  const [notice, setNotice] = useState<{ kind: 'info' | 'warn' | 'error'; text: string } | null>(null);
  const [lastSwitchTs, setLastSwitchTs] = useState<string>('');
  const [autoSwitchNotify, setAutoSwitchNotify] = useState<boolean>(true);

  const checkLlmSwitchEvent = useCallback(async () => {
    try {
      const res = await fetch('/api/llm/status');
      if (!res.ok) return;
      const status = await res.json();
      const ev = status?.lastSwitchEvent;
      if (autoSwitchNotify && ev?.timestamp && ev.timestamp !== lastSwitchTs) {
        setLastSwitchTs(ev.timestamp);
        if (lastSwitchTs) {
          setNotice({
            kind: 'warn',
            text: `LLM failover: ${ev.fromLabel} → ${ev.toLabel} (${ev.reason})`,
          });
        }
      }
    } catch {
      // Ignore transient poll errors
    }
  }, [autoSwitchNotify, lastSwitchTs]);

  const showNotice = useCallback((kind: 'info' | 'warn' | 'error', text: string) => {
    setNotice({ kind, text });
  }, []);

  useEffect(() => {
    if (!notice || notice.kind === 'error') return;
    const t = window.setTimeout(() => setNotice(null), 5000);
    return () => clearTimeout(t);
  }, [notice]);

  const loadSnapshot = useCallback(async () => {
    const res = await fetch('/api/snapshot');
    if (!res.ok) throw new Error('Failed to load workspace snapshot.');
    const data = (await res.json()) as WorkspaceSnapshot;
    setSnapshot(data);
  }, []);

  useEffect(() => {
    Promise.all([
      loadSnapshot(),
      fetch('/api/hubs')
        .then((r) => (r.ok ? r.json() : { hubs: [] }))
        .then((d) => setHubs(d.hubs || [])),
      fetch('/api/llm/config')
        .then((r) => (r.ok ? r.json() : null))
        .then((d) => {
          if (d?.failover) setAutoSwitchNotify(Boolean(d.failover.autoSwitchNotifications));
          if (d?.lastSwitchEvent?.timestamp) setLastSwitchTs(String(d.lastSwitchEvent.timestamp));
        })
        .catch(() => undefined),
    ])
      .catch((err) => {
        showNotice('error', err instanceof Error ? err.message : 'Unable to connect to server.');
      })
      .finally(() => setLoading(false));
  }, [loadSnapshot, showNotice]);

  const handleUpdateNode = useCallback(
    async (id: string, patch: Record<string, unknown>, silent = false) => {
      const res = await fetch(`/api/nodes/${encodeURIComponent(id)}`, {
        method: 'PATCH',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify(patch),
      });
      const data = await res.json();
      if (!res.ok) {
        showNotice('error', data.error || 'Could not update card.');
        return;
      }
      if (silent) {
        setSnapshot((prev) => ({
          ...prev,
          nodes: prev.nodes.map((n) => (n.id === id ? data.node : n)),
          stats: data.stats ?? prev.stats,
        }));
      } else {
        await loadSnapshot();
        showNotice('info', `Saved "${data.node.title}".`);
      }
    },
    [loadSnapshot, showNotice]
  );

  const handleDeleteNode = useCallback(
    async (id: string) => {
      const res = await fetch(`/api/nodes/${encodeURIComponent(id)}`, { method: 'DELETE' });
      if (!res.ok) {
        showNotice('error', 'Failed to delete card.');
        return;
      }
      await loadSnapshot();
      showNotice('info', 'Card removed from wall.');
    },
    [loadSnapshot, showNotice]
  );

  const handleCreateEdge = useCallback(
    async (sourceId: string, targetId: string, label: string) => {
      const res = await fetch('/api/edges', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ source_id: sourceId, target_id: targetId, label, status: 'confirmed' }),
      });
      const data = await res.json();
      if (!res.ok) {
        showNotice('error', data.error || 'Could not create string link.');
        return;
      }
      await loadSnapshot();
      showNotice('info', 'Confirmed red string attached.');
    },
    [loadSnapshot, showNotice]
  );

  const handleUpdateEdge = useCallback(
    async (id: string, patch: Record<string, unknown>) => {
      const res = await fetch(`/api/edges/${encodeURIComponent(id)}`, {
        method: 'PATCH',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify(patch),
      });
      if (!res.ok) {
        showNotice('error', 'Could not update string.');
        return;
      }
      await loadSnapshot();
      showNotice('info', patch.status === 'confirmed' ? 'String approved as solid red.' : 'String updated.');
    },
    [loadSnapshot, showNotice]
  );

  const handleDeleteEdge = useCallback(
    async (id: string) => {
      const res = await fetch(`/api/edges/${encodeURIComponent(id)}`, { method: 'DELETE' });
      if (!res.ok) {
        showNotice('error', 'Could not cut string.');
        return;
      }
      await loadSnapshot();
      showNotice('info', 'Red string cut.');
    },
    [loadSnapshot, showNotice]
  );

  const handleUploadFile = useCallback(
    async (
      file: File,
      opts: { attachNodeId?: string; x?: number; y?: number; spawnCard?: boolean }
    ) => {
      const fd = new FormData();
      fd.append('file', file);
      if (opts.attachNodeId) fd.append('attachNodeId', opts.attachNodeId);
      if (opts.spawnCard) fd.append('spawnCard', 'true');
      if (opts.x !== undefined) fd.append('x', String(opts.x));
      if (opts.y !== undefined) fd.append('y', String(opts.y));

      const res = await fetch('/api/vault/upload', { method: 'POST', body: fd });
      const data = await res.json();
      if (!res.ok) {
        showNotice('error', data.error || 'Upload to the_vault failed.');
        return;
      }
      await loadSnapshot();
      if (data.hashChanged) {
        showNotice('warn', `SHA-256 mismatch detected for "${file.name}". Narrative flip score updated.`);
      } else {
        showNotice('info', `Archived "${file.name}" in the_vault.`);
      }
    },
    [loadSnapshot, showNotice]
  );

  const handleDeleteVaultFile = useCallback(
    async (id: string) => {
      const res = await fetch(`/api/vault/${encodeURIComponent(id)}`, { method: 'DELETE' });
      if (!res.ok) {
        showNotice('error', 'Could not remove file from the_vault.');
        return;
      }
      await loadSnapshot();
      showNotice('info', 'File removed from the_vault.');
    },
    [loadSnapshot, showNotice]
  );

  const handleQuickCreateNote = useCallback(
    async (x: number, y: number) => {
      const res = await fetch('/api/nodes', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          title: 'New Lead Note',
          kind: 'note',
          x,
          y,
          summary: 'Double-check primary filing and drop receipt onto this card.',
          body: '',
          status: 'confirmed',
        }),
      });
      const data = await res.json();
      if (res.ok && data.node) {
        await loadSnapshot();
        setFocusNodeId(data.node.id);
      }
    },
    [loadSnapshot]
  );

  const handleRunAgent = useCallback(
    async (
      agent: 'harvester' | 'connector' | 'auditor' | 'flight_correlator',
      target?: { nodeId?: string; vaultFileId?: string }
    ) => {
      setBusyAgent(agent);
      try {
        const endpoint =
          agent === 'harvester'
            ? '/api/agents/harvester'
            : agent === 'connector'
            ? '/api/agents/connector'
            : agent === 'auditor'
            ? '/api/agents/auditor'
            : '/api/agents/flight-correlate';

        const payload =
          agent === 'harvester'
            ? {
                nodeId: target?.nodeId,
                vaultFileId: target?.vaultFileId,
                rawText:
                  !target?.nodeId && !target?.vaultFileId
                    ? snapshot.nodes
                        .slice(0, 3)
                        .map((n) => `${n.title}: ${n.summary}`)
                        .join('\n\n')
                    : undefined,
              }
            : agent === 'connector' || agent === 'auditor'
            ? { targetNodeId: target?.nodeId }
            : {};

        const res = await fetch(endpoint, {
          method: 'POST',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify(payload),
        });
        const data = await res.json();
        if (!res.ok) {
          showNotice('error', data.error || `${agent} agent failed.`);
          return;
        }
        await loadSnapshot();
        showNotice('info', data.summary || data.aiSummary || `${agent} run completed.`);
      } catch (err) {
        showNotice('error', err instanceof Error ? err.message : `${agent} error.`);
      } finally {
        setBusyAgent(null);
        void checkLlmSwitchEvent();
      }
    },
    [checkLlmSwitchEvent, loadSnapshot, showNotice, snapshot.nodes]
  );

  const handleRecomputeScores = useCallback(async () => {
    const res = await fetch('/api/scores/recompute', { method: 'POST' });
    if (res.ok) {
      await loadSnapshot();
      showNotice('info', 'Recomputed 0–10 Signal Scores across all wall cards.');
    }
  }, [loadSnapshot, showNotice]);

  const jumpToNode = useCallback((nodeId: string) => {
    setTab('wall');
    setFocusNodeId(nodeId);
  }, []);

  const handleOpenBrowser = useCallback((url: string) => {
    setBrowserUrl(url);
    setBrowserOpen(true);
  }, []);

  const handleSendToAi = useCallback((item: AiContextItem) => {
    setAiContextItems((prev) => [item, ...prev.slice(0, 11)]);
  }, []);

  const handlePinGrabbed = useCallback(
    async (grabbed: GrabbedPageResult) => {
      const res = await fetch('/api/nodes', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          title: grabbed.title.slice(0, 120),
          kind: 'receipt',
          status: 'confirmed',
          source_url: grabbed.url,
          summary: grabbed.excerpt || grabbed.text.slice(0, 220),
          body: grabbed.text.slice(0, 12000),
          event_date: new Date().toISOString(),
        }),
      });
      const data = await res.json();
      if (!res.ok) {
        showNotice('error', data.error || 'Could not pin card to wall.');
        return;
      }
      await loadSnapshot();
      showNotice('info', `Pinned "${grabbed.title}" as a receipt card on the wall.`);
    },
    [loadSnapshot, showNotice]
  );

  const handleHarvestGrabbed = useCallback(
    async (grabbed: GrabbedPageResult) => {
      setBusyAgent('harvester');
      try {
        const res = await fetch('/api/agents/harvester', {
          method: 'POST',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify({
            rawText: `${grabbed.title}\nSource: ${grabbed.url}\n\n${grabbed.text.slice(0, 14000)}`,
            sourceLabel: grabbed.title,
          }),
        });
        const data = await res.json();
        if (!res.ok) {
          showNotice('error', data.error || 'Harvester failed.');
          return;
        }
        await loadSnapshot();
        showNotice('info', data.summary || 'Harvester spawned draft cards from grabbed page.');
      } finally {
        setBusyAgent(null);
      }
    },
    [loadSnapshot, showNotice]
  );

  const navItems: Array<{ id: Tab; label: string }> = [
    { id: 'news', label: 'News Wall' },
    { id: 'intel', label: 'Money' },
    { id: 'wall', label: 'Wall' },
    { id: 'aviation', label: 'Aviation 3D' },
    { id: 'vault', label: 'Vault' },
    { id: 'agents', label: 'Agents' },
    { id: 'search', label: 'Search' },
    { id: 'settings', label: 'Settings' },
  ];

  const activeNavLabel = navItems.find((n) => n.id === tab)?.label ?? 'News Wall';
  const isMoreTabActive = tab === 'agents' || tab === 'aviation' || tab === 'vault' || tab === 'settings';

  const selectTab = (next: Tab) => {
    if (next === 'settings') setSettingsSubTab(undefined);
    setTab(next);
    setMobileMenuOpen(false);
  };

  return (
    <div className="h-[100dvh] w-full flex flex-col overflow-hidden bg-[#090B0E] text-[#E6EBF2]">
      {/* Mobile-First Compact Top Bar (< md) */}
      <header className="flex md:hidden h-12 shrink-0 px-3 border-b border-slate-800/90 bg-[#0C0F14] items-center justify-between gap-2 pt-safe">
        <button
          type="button"
          onClick={() => selectTab('news')}
          className="flex items-baseline gap-2 min-w-0 min-h-[44px] text-left"
        >
          <span className="font-display text-xl font-bold tracking-wider text-slate-100 whitespace-nowrap shrink-0">
            Walla Walla
          </span>
          <span className="text-[11px] font-mono-tabular text-amber-300/90 truncate">
            {activeNavLabel}
          </span>
        </button>

        <div className="flex items-center gap-1 shrink-0">
          <button
            type="button"
            onClick={() => setBrowserOpen(true)}
            className="relative min-h-[44px] min-w-[44px] inline-flex items-center justify-center rounded-md text-slate-300 hover:text-cyan-300 active:bg-slate-800/70"
            aria-label="Open in-app browser"
          >
            <Globe className="w-5 h-5 text-cyan-400" />
            {aiContextItems.length > 0 && (
              <span className="absolute top-1.5 right-1 min-w-[16px] h-4 px-1 rounded-full bg-amber-500 text-[10px] font-mono-tabular font-bold text-slate-950 flex items-center justify-center">
                {aiContextItems.length}
              </span>
            )}
          </button>
          <button
            type="button"
            onClick={() => setCaptureOpen(true)}
            className="min-h-[36px] px-3 rounded-md bg-amber-500 active:bg-amber-400 text-xs font-semibold text-slate-950 inline-flex items-center gap-1 whitespace-nowrap shrink-0"
            aria-label="Capture receipt"
          >
            <Plus className="w-4 h-4" />
            <span>Capture</span>
          </button>
        </div>
      </header>

      {/* Desktop 3-Zone Top Bar (>= md) */}
      <header className="hidden md:flex h-14 shrink-0 px-5 border-b border-slate-800/90 bg-[#0C0F14] items-center justify-between gap-6 lg:gap-8">
        {/* Zone 1: Single text wordmark */}
        <button
          type="button"
          onClick={() => selectTab('news')}
          className="font-display text-2xl font-bold tracking-wider text-slate-100 hover:text-amber-300 transition-colors whitespace-nowrap shrink-0"
        >
          Walla Walla
        </button>

        {/* Zone 2: Clean single-line text navigation links */}
        <nav className="flex items-center gap-5 lg:gap-6 text-sm overflow-x-auto no-scrollbar" aria-label="Primary navigation">
          {navItems.map((item) => {
            const active = tab === item.id;
            return (
              <button
                key={item.id}
                type="button"
                onClick={() => selectTab(item.id)}
                className={`py-1 font-medium border-b-2 transition-colors whitespace-nowrap shrink-0 ${
                  active
                    ? 'border-amber-400 text-slate-100'
                    : 'border-transparent text-slate-400 hover:text-slate-200'
                }`}
              >
                {item.label}
              </button>
            );
          })}
        </nav>

        {/* Zone 3: Single primary action */}
        <div className="shrink-0">
          <button
            type="button"
            onClick={() => setCaptureOpen(true)}
            className="px-4 py-2 rounded-md bg-amber-500 hover:bg-amber-400 text-xs font-semibold text-slate-950 transition-colors whitespace-nowrap shrink-0"
          >
            Capture Receipt
          </button>
        </div>
      </header>

      {/* Inline Feedback Notice */}
      {notice && (
        <div
          className={`shrink-0 px-5 py-2 border-b text-xs flex items-center justify-between gap-3 ${
            notice.kind === 'error'
              ? 'bg-red-950/60 border-red-500/40 text-red-200'
              : notice.kind === 'warn'
              ? 'bg-amber-950/60 border-amber-500/40 text-amber-200'
              : 'bg-[#0F1722] border-cyan-500/30 text-cyan-200'
          }`}
        >
          <span className="truncate">{notice.text}</span>
          <button
            type="button"
            onClick={() => setNotice(null)}
            className="p-0.5 hover:opacity-80 shrink-0"
            aria-label="Dismiss notice"
          >
            <X className="w-3.5 h-3.5" />
          </button>
        </div>
      )}

      {/* Main Content Viewport */}
      <main className="flex-1 min-h-0 overflow-hidden">
        {loading ? (
          <div className="h-full w-full flex items-center justify-center text-sm text-slate-400 font-mono-tabular">
            Loading SQLite workspace and the_vault index...
          </div>
        ) : tab === 'news' ? (
          <NewsWallView
            onOpenBrowser={handleOpenBrowser}
            onSendToAi={handleSendToAi}
            onPinGrabbed={handlePinGrabbed}
            onHarvestGrabbed={handleHarvestGrabbed}
            onOpenSettingsFeeds={() => {
              setSettingsSubTab('news');
              setTab('settings');
            }}
            onNotice={showNotice}
          />
        ) : tab === 'intel' ? (
          <FollowTheMoneyView
            onOpenBrowser={handleOpenBrowser}
            onSendToAi={handleSendToAi}
            onOpenSettingsIntel={() => {
              setSettingsSubTab('intel');
              setTab('settings');
            }}
            onNotice={showNotice}
          />
        ) : tab === 'wall' ? (
          <InvestigationWall
            nodes={snapshot.nodes}
            edges={snapshot.edges}
            focusNodeId={focusNodeId}
            onClearFocus={() => setFocusNodeId(null)}
            onUpdateNode={handleUpdateNode}
            onDeleteNode={handleDeleteNode}
            onCreateEdge={handleCreateEdge}
            onUpdateEdge={handleUpdateEdge}
            onDeleteEdge={handleDeleteEdge}
            onUploadFile={handleUploadFile}
            onRunAgent={(agent, nodeId) => handleRunAgent(agent, { nodeId })}
            onOpenRoundtable={(nodeId) => {
              setRoundtableNodeId(nodeId);
              setTab('agents');
            }}
            onQuickCreateNote={handleQuickCreateNote}
            busyAgent={busyAgent}
          />
        ) : tab === 'aviation' ? (
          <Aviation3DView
            flights={snapshot.flights}
            hubs={hubs}
            onRefreshFlights={loadSnapshot}
            onJumpToNode={jumpToNode}
            onRunAiCorrelate={() => handleRunAgent('flight_correlator')}
            onOpenAviationSettings={() => {
              setSettingsSubTab('aviation');
              setTab('settings');
            }}
            busyAgent={busyAgent}
          />
        ) : tab === 'vault' ? (
          <VaultView
            files={snapshot.vaultFiles}
            vaultDir={snapshot.stats.vaultDir}
            onUploadFile={handleUploadFile}
            onDeleteFile={handleDeleteVaultFile}
            onRunHarvester={(vfId) => handleRunAgent('harvester', { vaultFileId: vfId })}
            busyAgent={busyAgent}
          />
        ) : tab === 'agents' ? (
          <AgentsView
            nodes={snapshot.nodes}
            edges={snapshot.edges}
            runs={snapshot.agentRuns}
            roundtableRuns={snapshot.roundtableRuns || []}
            defaultRoundtableNodeId={roundtableNodeId}
            aiContextItems={aiContextItems}
            onRemoveAiContext={(id) => setAiContextItems((prev) => prev.filter((c) => c.id !== id))}
            onClearAiContext={() => setAiContextItems([])}
            busyAgent={busyAgent}
            onRunAgent={(agent) => handleRunAgent(agent)}
            onApproveNode={(id) => handleUpdateNode(id, { status: 'confirmed' })}
            onDeleteNode={handleDeleteNode}
            onApproveEdge={(id) => handleUpdateEdge(id, { status: 'confirmed' })}
            onCutEdge={handleDeleteEdge}
            onJumpToNode={jumpToNode}
            onRefresh={loadSnapshot}
            onNotice={(k, t) => showNotice(k, t)}
          />
        ) : tab === 'search' ? (
          <SearchBackupView
            stats={snapshot.stats}
            onJumpToNode={jumpToNode}
            onJumpToAviation={() => setTab('aviation')}
            onRecomputeScores={handleRecomputeScores}
            onOpenBrowser={handleOpenBrowser}
            onSendToAi={handleSendToAi}
            onNotice={showNotice}
          />
        ) : (
          <SettingsView
            initialTab={settingsSubTab}
            onSettingsSaved={(msg) => {
              void loadSnapshot();
              showNotice('info', msg);
            }}
            onError={(msg) => showNotice('error', msg)}
            onLlmConfigChanged={(cfg) => {
              setAutoSwitchNotify(cfg.failover.autoSwitchNotifications);
            }}
          />
        )}
      </main>

      {/* Mobile Bottom Tab Bar (< md) — thumb-zone navigation */}
      <nav
        aria-label="Mobile navigation"
        className="grid md:hidden grid-cols-5 shrink-0 border-t border-slate-800/90 bg-[#0C0F14]/95 backdrop-blur-md pb-safe z-30"
      >
        {(
          [
            { id: 'news' as const, label: 'News', icon: Newspaper },
            { id: 'intel' as const, label: 'Money', icon: Landmark },
            { id: 'wall' as const, label: 'Wall', icon: Network },
            { id: 'search' as const, label: 'Search', icon: Search },
          ]
        ).map((item) => {
          const Icon = item.icon;
          const active = tab === item.id && !mobileMenuOpen;
          return (
            <button
              key={item.id}
              type="button"
              onClick={() => selectTab(item.id)}
              className={`min-h-[54px] flex flex-col items-center justify-center gap-0.5 text-[11px] font-medium transition-colors ${
                active ? 'text-amber-400' : 'text-slate-400 active:text-slate-100'
              }`}
            >
              <Icon className="w-5 h-5" />
              <span>{item.label}</span>
            </button>
          );
        })}

        <button
          type="button"
          onClick={() => setMobileMenuOpen((v) => !v)}
          className={`min-h-[54px] flex flex-col items-center justify-center gap-0.5 text-[11px] font-medium transition-colors ${
            mobileMenuOpen || isMoreTabActive ? 'text-amber-400' : 'text-slate-400 active:text-slate-100'
          }`}
          aria-expanded={mobileMenuOpen}
          aria-label="More sections"
        >
          <Menu className="w-5 h-5" />
          <span>More</span>
        </button>
      </nav>

      {/* Mobile Slide-Up More Navigation Sheet */}
      {mobileMenuOpen && (
        <div className="fixed inset-0 z-40 md:hidden flex flex-col justify-end">
          <div
            className="absolute inset-0 bg-black/70 backdrop-blur-xs"
            onClick={() => setMobileMenuOpen(false)}
          />
          <div className="relative z-10 rounded-t-xl border-t border-slate-700/90 bg-[#0D1117] px-4 pt-3 pb-[calc(env(safe-area-inset-bottom,0px)+16px)] space-y-2 shadow-2xl">
            <div className="flex items-center justify-between pb-2 border-b border-slate-800/90">
              <span className="font-display text-lg font-semibold tracking-wide text-slate-100">
                Research Center
              </span>
              <button
                type="button"
                onClick={() => setMobileMenuOpen(false)}
                className="min-h-[44px] min-w-[44px] inline-flex items-center justify-center rounded-md text-slate-400 hover:text-slate-100"
                aria-label="Close navigation menu"
              >
                <X className="w-5 h-5" />
              </button>
            </div>

            <div className="grid grid-cols-1 gap-1.5">
              {(
                [
                  { id: 'agents' as const, label: 'AI Agents & Roundtable', desc: 'Harvester, Connector, Auditor & models', icon: Bot },
                  { id: 'aviation' as const, label: 'Aviation 3D Globe', desc: 'Flight paths & Gleason projections', icon: Plane },
                  { id: 'vault' as const, label: 'the_vault Archive', desc: `${snapshot.stats.vaultFiles} hashed files & receipts`, icon: HardDrive },
                  { id: 'settings' as const, label: 'Settings & API Keys', desc: 'LLMs, News, Intel APIs, Search & Storage', icon: Settings },
                ]
              ).map((entry) => {
                const Icon = entry.icon;
                const active = tab === entry.id;
                return (
                  <button
                    key={entry.id}
                    type="button"
                    onClick={() => selectTab(entry.id)}
                    className={`min-h-[52px] w-full flex items-center gap-3 px-3.5 py-2.5 rounded-lg border text-left transition-colors ${
                      active
                        ? 'border-amber-400/70 bg-amber-500/10 text-amber-200'
                        : 'border-slate-800 bg-[#0A0D12] text-slate-200 active:bg-slate-800/70'
                    }`}
                  >
                    <Icon className={`w-5 h-5 shrink-0 ${active ? 'text-amber-400' : 'text-cyan-400'}`} />
                    <div className="min-w-0 flex-1">
                      <div className="text-sm font-semibold">{entry.label}</div>
                      <div className="text-[11px] text-slate-400 truncate">{entry.desc}</div>
                    </div>
                  </button>
                );
              })}

              <div className="grid grid-cols-2 gap-2 pt-1.5">
                <button
                  type="button"
                  onClick={() => {
                    setMobileMenuOpen(false);
                    setBrowserOpen(true);
                  }}
                  className="min-h-[48px] inline-flex items-center justify-center gap-2 rounded-lg border border-cyan-500/40 bg-cyan-500/10 text-xs font-semibold text-cyan-200"
                >
                  <Globe className="w-4 h-4" />
                  <span>Browser &amp; Grab</span>
                </button>
                <button
                  type="button"
                  onClick={() => {
                    setMobileMenuOpen(false);
                    setCaptureOpen(true);
                  }}
                  className="min-h-[48px] inline-flex items-center justify-center gap-2 rounded-lg bg-amber-500 text-xs font-semibold text-slate-950"
                >
                  <Plus className="w-4 h-4" />
                  <span>Capture Receipt</span>
                </button>
              </div>
            </div>
          </div>
        </div>
      )}

      {/* Sleek floating In-App Browser Drawer toggle (desktop only; mobile uses top bar + More sheet) */}
      {!browserOpen && (
        <button
          type="button"
          onClick={() => setBrowserOpen(true)}
          className="hidden md:inline-flex fixed bottom-4 right-4 z-40 items-center gap-2 px-3.5 py-2 rounded-md border border-slate-700/90 bg-[#0D1117]/90 backdrop-blur-md hover:border-cyan-400 text-xs font-medium text-slate-100 shadow-lg shadow-black/50 transition-colors"
          aria-label="Open in-app browser drawer"
        >
          <Globe className="w-3.5 h-3.5 text-cyan-400" />
          <span className="whitespace-nowrap">Browser</span>
          {aiContextItems.length > 0 && (
            <span className="font-mono-tabular text-amber-300">· {aiContextItems.length}</span>
          )}
        </button>
      )}

      <BrowserDrawer
        open={browserOpen}
        initialUrl={browserUrl}
        aiContextCount={aiContextItems.length}
        onClose={() => {
          setBrowserOpen(false);
          setBrowserUrl('');
        }}
        onSendToAi={handleSendToAi}
        onPinReceipt={handlePinGrabbed}
        onHarvestGrabbed={handleHarvestGrabbed}
        onNotice={showNotice}
      />

      <CaptureModal
        open={captureOpen}
        onClose={() => setCaptureOpen(false)}
        onCreated={async ({ runHarvester, nodeId, vaultFileId }) => {
          await loadSnapshot();
          if (nodeId) setFocusNodeId(nodeId);
          if (runHarvester) {
            await handleRunAgent('harvester', { nodeId, vaultFileId });
          } else {
            showNotice('info', 'Receipt captured and indexed in SQLite FTS5.');
          }
        }}
      />
    </div>
  );
}
