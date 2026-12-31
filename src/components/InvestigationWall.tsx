import { useEffect, useMemo, useRef, useState, type DragEvent, type PointerEvent as ReactPointerEvent } from 'react';
import {
  FileText,
  GitBranch,
  Maximize2,
  Minus,
  Paperclip,
  Plane,
  Plus,
  ShieldAlert,
  Sparkles,
} from 'lucide-react';
import type { NodeKind, WallEdge, WallNode } from '../types';
import { NodeInspector } from './NodeInspector';

const CARD_W = 280;
const CARD_PIN_Y = 22;

interface InvestigationWallProps {
  nodes: WallNode[];
  edges: WallEdge[];
  focusNodeId: string | null;
  onClearFocus: () => void;
  onUpdateNode: (id: string, patch: Record<string, unknown>, silent?: boolean) => Promise<void>;
  onDeleteNode: (id: string) => Promise<void>;
  onCreateEdge: (sourceId: string, targetId: string, label: string) => Promise<void>;
  onUpdateEdge: (id: string, patch: Record<string, unknown>) => Promise<void>;
  onDeleteEdge: (id: string) => Promise<void>;
  onUploadFile: (file: File, opts: { attachNodeId?: string; x?: number; y?: number; spawnCard?: boolean }) => Promise<void>;
  onRunAgent: (agent: 'harvester' | 'connector' | 'auditor', nodeId?: string) => Promise<void>;
  onOpenRoundtable?: (nodeId: string) => void;
  onQuickCreateNote: (x: number, y: number) => Promise<void>;
  busyAgent: string | null;
}

export function InvestigationWall({
  nodes,
  edges,
  focusNodeId,
  onClearFocus,
  onUpdateNode,
  onDeleteNode,
  onCreateEdge,
  onUpdateEdge,
  onDeleteEdge,
  onUploadFile,
  onRunAgent,
  onOpenRoundtable,
  onQuickCreateNote,
  busyAgent,
}: InvestigationWallProps) {
  const viewportRef = useRef<HTMLDivElement | null>(null);
  const [pan, setPan] = useState({ x: 60, y: 48 });
  const [zoom, setZoom] = useState(0.92);
  const [selectedNodeId, setSelectedNodeId] = useState<string | null>(null);
  const [selectedEdgeId, setSelectedEdgeId] = useState<string | null>(null);
  const [linkingFromId, setLinkingFromId] = useState<string | null>(null);
  const [mouseWorld, setMouseWorld] = useState<{ x: number; y: number }>({ x: 0, y: 0 });
  const [filterKind, setFilterKind] = useState<'all' | 'high' | 'draft' | NodeKind>('all');
  const [dropTargetNodeId, setDropTargetNodeId] = useState<string | null>(null);
  const [canvasDragOver, setCanvasDragOver] = useState(false);

  // Local optimistic coordinates while dragging for 60fps smoothness
  const [localCoords, setLocalCoords] = useState<Record<string, { x: number; y: number }>>({});
  const dragRef = useRef<
    | { mode: 'pan'; startX: number; startY: number; origPanX: number; origPanY: number }
    | { mode: 'node'; nodeId: string; startX: number; startY: number; origX: number; origY: number; moved: boolean }
    | null
  >(null);

  const visibleNodes = useMemo(() => {
    return nodes.filter((n) => {
      if (filterKind === 'all') return n.status !== 'archived';
      if (filterKind === 'high') return n.signal_score >= 7 && n.status !== 'archived';
      if (filterKind === 'draft') return n.status === 'draft';
      return n.kind === filterKind && n.status !== 'archived';
    });
  }, [nodes, filterKind]);

  const visibleNodeIds = useMemo(() => new Set(visibleNodes.map((n) => n.id)), [visibleNodes]);

  const visibleEdges = useMemo(
    () =>
      edges.filter(
        (e) =>
          e.status !== 'cut' &&
          visibleNodeIds.has(e.source_id) &&
          visibleNodeIds.has(e.target_id)
      ),
    [edges, visibleNodeIds]
  );

  const nodePos = (n: WallNode) => localCoords[n.id] ?? { x: n.x, y: n.y };

  const selectedNode = useMemo(
    () => nodes.find((n) => n.id === selectedNodeId) ?? null,
    [nodes, selectedNodeId]
  );
  const selectedEdge = useMemo(
    () => edges.find((e) => e.id === selectedEdgeId) ?? null,
    [edges, selectedEdgeId]
  );

  const fitView = () => {
    if (!viewportRef.current || visibleNodes.length === 0) return;
    const rect = viewportRef.current.getBoundingClientRect();
    let minX = Infinity;
    let minY = Infinity;
    let maxX = -Infinity;
    let maxY = -Infinity;
    for (const n of visibleNodes) {
      const p = nodePos(n);
      minX = Math.min(minX, p.x);
      minY = Math.min(minY, p.y);
      maxX = Math.max(maxX, p.x + CARD_W);
      maxY = Math.max(maxY, p.y + 185);
    }
    const pad = 70;
    const w = Math.max(1, maxX - minX + pad * 2);
    const h = Math.max(1, maxY - minY + pad * 2);
    const nextZoom = Math.max(0.35, Math.min(1.15, Math.min(rect.width / w, rect.height / h)));
    setZoom(nextZoom);
    setPan({
      x: (rect.width - (maxX - minX) * nextZoom) / 2 - minX * nextZoom,
      y: (rect.height - (maxY - minY) * nextZoom) / 2 - minY * nextZoom,
    });
  };

  // Focus node requested from Search / Agents / Aviation
  useEffect(() => {
    if (!focusNodeId || !viewportRef.current) return;
    const target = nodes.find((n) => n.id === focusNodeId);
    if (!target) return;
    const rect = viewportRef.current.getBoundingClientRect();
    const targetZoom = 1;
    setZoom(targetZoom);
    setPan({
      x: rect.width / 2 - (target.x + CARD_W / 2) * targetZoom,
      y: rect.height / 2 - (target.y + 90) * targetZoom,
    });
    setSelectedNodeId(target.id);
    setSelectedEdgeId(null);
    onClearFocus();
  }, [focusNodeId, nodes, onClearFocus]);

  // Global pointer handlers for silky mouse + touch panning & node dragging
  useEffect(() => {
    const onMove = (e: PointerEvent) => {
      const vp = viewportRef.current;
      if (vp) {
        const rect = vp.getBoundingClientRect();
        setMouseWorld({
          x: (e.clientX - rect.left - pan.x) / zoom,
          y: (e.clientY - rect.top - pan.y) / zoom,
        });
      }
      const d = dragRef.current;
      if (!d) return;
      if (d.mode === 'pan') {
        setPan({
          x: d.origPanX + (e.clientX - d.startX),
          y: d.origPanY + (e.clientY - d.startY),
        });
      } else if (d.mode === 'node') {
        const dx = (e.clientX - d.startX) / zoom;
        const dy = (e.clientY - d.startY) / zoom;
        if (Math.abs(dx) > 4 || Math.abs(dy) > 4) d.moved = true;
        setLocalCoords((prev) => ({
          ...prev,
          [d.nodeId]: { x: Math.round(d.origX + dx), y: Math.round(d.origY + dy) },
        }));
      }
    };

    const onUp = () => {
      const d = dragRef.current;
      dragRef.current = null;
      if (d && d.mode === 'node' && d.moved) {
        setLocalCoords((prev) => {
          const coords = prev[d.nodeId];
          if (coords) {
            const maxZ = nodes.reduce((m, n) => Math.max(m, n.z_index), 1);
            void onUpdateNode(d.nodeId, { x: coords.x, y: coords.y, z_index: maxZ + 1 }, true);
          }
          const copy = { ...prev };
          delete copy[d.nodeId];
          return copy;
        });
      } else if (d && d.mode === 'node') {
        setLocalCoords((prev) => {
          const copy = { ...prev };
          delete copy[d.nodeId];
          return copy;
        });
      }
    };

    window.addEventListener('pointermove', onMove);
    window.addEventListener('pointerup', onUp);
    window.addEventListener('pointercancel', onUp);
    return () => {
      window.removeEventListener('pointermove', onMove);
      window.removeEventListener('pointerup', onUp);
      window.removeEventListener('pointercancel', onUp);
    };
  }, [zoom, pan.x, pan.y, nodes, onUpdateNode]);

  // Attach non-passive wheel listener for smooth zoom toward pointer
  useEffect(() => {
    const vp = viewportRef.current;
    if (!vp) return;
    const onWheel = (e: WheelEvent) => {
      e.preventDefault();
      const rect = vp.getBoundingClientRect();
      const mx = e.clientX - rect.left;
      const my = e.clientY - rect.top;
      const delta = e.deltaY < 0 ? 1.1 : 0.91;
      setZoom((prevZoom) => {
        const nextZoom = Math.max(0.3, Math.min(2.0, prevZoom * delta));
        setPan((prevPan) => ({
          x: mx - ((mx - prevPan.x) / prevZoom) * nextZoom,
          y: my - ((my - prevPan.y) / prevZoom) * nextZoom,
        }));
        return nextZoom;
      });
    };
    vp.addEventListener('wheel', onWheel, { passive: false });
    return () => vp.removeEventListener('wheel', onWheel);
  }, []);

  const handleCanvasPointerDown = (e: ReactPointerEvent<HTMLDivElement>) => {
    if (e.pointerType === 'mouse' && e.button !== 0 && e.button !== 1) return;
    if (linkingFromId) {
      setLinkingFromId(null);
      return;
    }
    setSelectedNodeId(null);
    setSelectedEdgeId(null);
    dragRef.current = {
      mode: 'pan',
      startX: e.clientX,
      startY: e.clientY,
      origPanX: pan.x,
      origPanY: pan.y,
    };
  };

  const handleCardPointerDown = (e: ReactPointerEvent<HTMLDivElement>, node: WallNode) => {
    e.stopPropagation();
    if (linkingFromId && linkingFromId !== node.id) {
      void onCreateEdge(linkingFromId, node.id, 'linked');
      setLinkingFromId(null);
      return;
    }
    setSelectedNodeId(node.id);
    setSelectedEdgeId(null);
    const p = nodePos(node);
    dragRef.current = {
      mode: 'node',
      nodeId: node.id,
      startX: e.clientX,
      startY: e.clientY,
      origX: p.x,
      origY: p.y,
      moved: false,
    };
  };

  const handleCanvasDrop = (e: DragEvent<HTMLDivElement>) => {
    e.preventDefault();
    setCanvasDragOver(false);
    setDropTargetNodeId(null);
    const file = e.dataTransfer.files?.[0];
    if (!file || !viewportRef.current) return;
    const rect = viewportRef.current.getBoundingClientRect();
    const worldX = Math.round((e.clientX - rect.left - pan.x) / zoom - CARD_W / 2);
    const worldY = Math.round((e.clientY - rect.top - pan.y) / zoom - 40);
    void onUploadFile(file, { x: worldX, y: worldY, spawnCard: true });
  };

  const handleCardDrop = (e: DragEvent<HTMLDivElement>, nodeId: string) => {
    e.preventDefault();
    e.stopPropagation();
    setDropTargetNodeId(null);
    setCanvasDragOver(false);
    const file = e.dataTransfer.files?.[0];
    if (file) {
      void onUploadFile(file, { attachNodeId: nodeId });
    }
  };

  const computeStringCurve = (x1: number, y1: number, x2: number, y2: number) => {
    const dx = x2 - x1;
    const dy = y2 - y1;
    const dist = Math.hypot(dx, dy);
    const sag = Math.min(115, Math.max(24, dist * 0.16));
    const cx = (x1 + x2) / 2;
    const cy = (y1 + y2) / 2 + sag;
    // Exact point on quadratic Bezier at t=0.5 for the string label
    const lx = 0.25 * x1 + 0.5 * cx + 0.25 * x2;
    const ly = 0.25 * y1 + 0.5 * cy + 0.25 * y2;
    return { d: `M ${x1} ${y1} Q ${cx} ${cy} ${x2} ${y2}`, lx, ly };
  };

  const nodeMap = useMemo(() => new Map(nodes.map((n) => [n.id, n])), [nodes]);
  const linkingNode = linkingFromId ? nodeMap.get(linkingFromId) : null;

  return (
    <div className="flex h-full w-full overflow-hidden">
      {/* Infinite Corkboard Viewport */}
      <div className="relative flex-1 h-full overflow-hidden">
        {/* Compact Workspace Toolbar */}
        <div className="absolute top-2.5 left-2.5 right-2.5 sm:top-3 sm:left-3 sm:right-3 z-20 flex flex-col sm:flex-row sm:flex-wrap sm:items-center sm:justify-between gap-1.5 sm:gap-2 pointer-events-none">
          <div className="pointer-events-auto flex items-center gap-1 p-1 rounded-md border border-slate-800/90 bg-[#0E1217]/95 overflow-x-auto no-scrollbar max-w-full">
            {(
              [
                ['all', 'All'],
                ['high', '7+ Signal'],
                ['draft', 'Drafts'],
                ['receipt', 'Receipts'],
                ['person', 'People'],
                ['org', 'Orgs'],
                ['flight', 'Flights'],
              ] as const
            ).map(([key, label]) => (
              <button
                key={key}
                type="button"
                onClick={() => setFilterKind(key)}
                className={`px-2.5 py-1.5 sm:py-1 rounded text-xs font-medium transition-colors whitespace-nowrap shrink-0 ${
                  filterKind === key
                    ? 'bg-slate-800 text-amber-300'
                    : 'text-slate-400 hover:text-slate-200'
                }`}
              >
                {label}
              </button>
            ))}
          </div>

          <div className="pointer-events-auto flex items-center gap-1.5 overflow-x-auto no-scrollbar max-w-full">
            <button
              type="button"
              onClick={() => {
                const vp = viewportRef.current?.getBoundingClientRect();
                const wx = vp ? Math.round((vp.width / 2 - pan.x) / zoom - CARD_W / 2) : 300;
                const wy = vp ? Math.round((vp.height / 2 - pan.y) / zoom - 60) : 220;
                void onQuickCreateNote(wx, wy);
              }}
              className="px-2.5 sm:px-3 py-1.5 rounded-md border border-slate-700 bg-[#0E1217]/95 hover:border-slate-500 text-xs font-medium text-slate-200 transition-colors whitespace-nowrap shrink-0"
            >
              + Note
            </button>
            <button
              type="button"
              disabled={busyAgent !== null}
              onClick={() => void onRunAgent('connector')}
              className="inline-flex items-center gap-1.5 px-2.5 sm:px-3 py-1.5 rounded-md border border-slate-700 bg-[#0E1217]/95 hover:border-cyan-400/70 text-xs font-medium text-cyan-200 disabled:opacity-50 transition-colors whitespace-nowrap shrink-0"
            >
              <GitBranch className="w-3.5 h-3.5" />
              {busyAgent === 'connector' ? 'Linking...' : 'Connector'}
            </button>
            <button
              type="button"
              disabled={busyAgent !== null}
              onClick={() => void onRunAgent('auditor')}
              className="inline-flex items-center gap-1.5 px-2.5 sm:px-3 py-1.5 rounded-md border border-slate-700 bg-[#0E1217]/95 hover:border-red-400/70 text-xs font-medium text-red-200 disabled:opacity-50 transition-colors whitespace-nowrap shrink-0"
            >
              <ShieldAlert className="w-3.5 h-3.5" />
              {busyAgent === 'auditor' ? 'Auditing...' : 'Auditor'}
            </button>
          </div>
        </div>

        {/* Linking hint */}
        {linkingNode && (
          <div className="absolute top-16 left-1/2 -translate-x-1/2 z-30 rounded-md border border-red-500/60 bg-[#140B0C] px-4 py-2 text-xs text-red-200">
            Click any card to attach red string from <span className="font-semibold">{linkingNode.title}</span> — or click canvas to cancel.
          </div>
        )}

        {/* Canvas drag overlay */}
        {canvasDragOver && (
          <div className="absolute inset-0 z-30 pointer-events-none border-2 border-dashed border-amber-400/70 bg-amber-500/5 flex items-center justify-center">
            <div className="rounded-md border border-amber-400/60 bg-[#10141A] px-5 py-3 text-sm text-amber-200 font-medium">
              Drop file to archive in the_vault and pin a receipt card here
            </div>
          </div>
        )}

        {/* Infinite Canvas */}
        <div
          ref={viewportRef}
          onPointerDown={handleCanvasPointerDown}
          onDragOver={(e) => {
            e.preventDefault();
            setCanvasDragOver(true);
          }}
          onDragLeave={(e) => {
            if (e.currentTarget === e.target) setCanvasDragOver(false);
          }}
          onDrop={handleCanvasDrop}
          className={`wall-grid relative w-full h-full overflow-hidden select-none touch-none ${
            linkingFromId ? 'cursor-crosshair' : 'cursor-grab active:cursor-grabbing'
          }`}
          style={{
            backgroundPosition: `${pan.x}px ${pan.y}px`,
          }}
        >
          {/* Transformed World Layer */}
          <div
            className="absolute top-0 left-0 origin-top-left"
            style={{
              transform: `translate(${pan.x}px, ${pan.y}px) scale(${zoom})`,
            }}
          >
            {/* SVG Physics Red Strings Layer */}
            <svg
              className="absolute top-0 left-0 overflow-visible pointer-events-none"
              style={{ width: 1, height: 1 }}
            >
              {visibleEdges.map((edge) => {
                const s = nodeMap.get(edge.source_id);
                const t = nodeMap.get(edge.target_id);
                if (!s || !t) return null;
                const sp = nodePos(s);
                const tp = nodePos(t);
                const x1 = sp.x + CARD_W / 2;
                const y1 = sp.y + CARD_PIN_Y;
                const x2 = tp.x + CARD_W / 2;
                const y2 = tp.y + CARD_PIN_Y;
                const { d, lx, ly } = computeStringCurve(x1, y1, x2, y2);
                const isSelected = edge.id === selectedEdgeId;
                const isConfirmed = edge.status === 'confirmed';
                const strokeColor = isSelected
                  ? '#22D3EE'
                  : isConfirmed
                  ? '#DC2626'
                  : edge.weight >= 0.85
                  ? '#EF4444'
                  : '#F59E0B';

                return (
                  <g key={edge.id} className="pointer-events-auto cursor-pointer">
                    {/* Invisible generous click hit target */}
                    <path
                      d={d}
                      fill="none"
                      stroke="transparent"
                      strokeWidth={18}
                      onClick={(ev) => {
                        ev.stopPropagation();
                        setSelectedEdgeId(edge.id);
                        setSelectedNodeId(null);
                      }}
                    />
                    {/* Soft string shadow */}
                    <path
                      d={d}
                      fill="none"
                      stroke="rgba(0,0,0,0.55)"
                      strokeWidth={isConfirmed ? 4 : 3}
                      transform="translate(0, 3)"
                    />
                    {/* Visible red string */}
                    <path
                      d={d}
                      fill="none"
                      stroke={strokeColor}
                      strokeWidth={isSelected ? 3 : isConfirmed ? 2.4 : 2}
                      strokeDasharray={isConfirmed ? undefined : '7 6'}
                      strokeOpacity={isConfirmed ? 0.92 : 0.88}
                      onClick={(ev) => {
                        ev.stopPropagation();
                        setSelectedEdgeId(edge.id);
                        setSelectedNodeId(null);
                      }}
                    />
                    {/* Label tag along sag midpoint */}
                    {edge.label && (
                      <g
                        transform={`translate(${lx}, ${ly})`}
                        onClick={(ev) => {
                          ev.stopPropagation();
                          setSelectedEdgeId(edge.id);
                          setSelectedNodeId(null);
                        }}
                      >
                        <rect
                          x={-Math.max(36, edge.label.length * 3.8 + 10)}
                          y={-11}
                          width={Math.max(72, edge.label.length * 7.6 + 20)}
                          height={22}
                          rx={4}
                          fill="#0D1117"
                          stroke={strokeColor}
                          strokeOpacity={isSelected ? 0.95 : 0.45}
                          strokeWidth={1}
                        />
                        <text
                          textAnchor="middle"
                          dominantBaseline="central"
                          fill={isSelected ? '#67E8F9' : isConfirmed ? '#FCA5A5' : '#FDE68A'}
                          fontSize={10.5}
                          fontFamily="IBM Plex Mono, monospace"
                        >
                          {edge.label}
                        </text>
                      </g>
                    )}
                  </g>
                );
              })}

              {/* Rubber-band preview when manually drawing a new string */}
              {linkingNode && (
                <path
                  d={
                    computeStringCurve(
                      nodePos(linkingNode).x + CARD_W / 2,
                      nodePos(linkingNode).y + CARD_PIN_Y,
                      mouseWorld.x,
                      mouseWorld.y
                    ).d
                  }
                  fill="none"
                  stroke="#EF4444"
                  strokeWidth={2}
                  strokeDasharray="6 5"
                />
              )}
            </svg>

            {/* Draggable Investigation Cards */}
            {visibleNodes.map((node) => {
              const p = nodePos(node);
              const isSelected = node.id === selectedNodeId;
              const isHighCrimson = node.signal_score >= 8.5;
              const isHighAmber = node.signal_score >= 7 && !isHighCrimson;
              const isDraft = node.status === 'draft';
              const isFlagged = node.status === 'flagged';
              const isDropTarget = dropTargetNodeId === node.id;

              const glowClass = isHighCrimson
                ? 'signal-glow-crimson'
                : isHighAmber
                ? 'signal-glow-amber'
                : 'card-shadow';

              const borderClass = isSelected
                ? 'border-cyan-400'
                : isDropTarget
                ? 'border-amber-400'
                : isDraft
                ? 'border-dashed border-amber-500/50'
                : isFlagged
                ? 'border-red-500/55'
                : 'border-slate-800/90 hover:border-slate-600';

              const pinColor = isHighCrimson
                ? 'bg-red-500'
                : isHighAmber
                ? 'bg-amber-400'
                : node.kind === 'flight'
                ? 'bg-cyan-400'
                : 'bg-red-600';

              return (
                <div
                  key={node.id}
                  data-node-id={node.id}
                  onPointerDown={(e) => handleCardPointerDown(e, node)}
                  onDragOver={(e) => {
                    e.preventDefault();
                    e.stopPropagation();
                    setDropTargetNodeId(node.id);
                  }}
                  onDragLeave={(e) => {
                    e.stopPropagation();
                    if (dropTargetNodeId === node.id) setDropTargetNodeId(null);
                  }}
                  onDrop={(e) => handleCardDrop(e, node.id)}
                  className={`absolute rounded-md border bg-[#11151C] transition-colors cursor-move ${glowClass} ${borderClass}`}
                  style={{
                    width: CARD_W,
                    transform: `translate(${p.x}px, ${p.y}px)`,
                    zIndex: isSelected ? 999 : node.z_index,
                  }}
                >
                  {/* Top pushpin anchor */}
                  <div className="flex items-center justify-center pt-3 pb-1">
                    <span
                      className={`w-3 h-3 rounded-full ${pinColor} ring-2 ring-[#080A0D]`}
                      aria-hidden="true"
                    />
                  </div>

                  <div className="px-4 pb-3.5 space-y-2">
                    {/* Clean unboxed typographic metadata kicker */}
                    <div className="flex items-center justify-between gap-2 text-[11px] font-mono-tabular text-slate-400">
                      <span className="truncate">
                        {node.kind}
                        {isDraft ? ' · draft' : ''}
                        {isFlagged ? ' · audit flagged' : ''}
                      </span>
                      <span
                        className={`shrink-0 font-semibold ${
                          isHighCrimson
                            ? 'text-red-400'
                            : isHighAmber
                            ? 'text-amber-300'
                            : 'text-slate-300'
                        }`}
                      >
                        {node.signal_score.toFixed(1)}/10
                      </span>
                    </div>

                    {/* Title */}
                    <h3 className="font-display text-lg font-semibold leading-tight tracking-wide text-slate-100">
                      {node.title}
                    </h3>

                    {/* Summary */}
                    <p className="text-xs leading-relaxed text-slate-400 line-clamp-3">
                      {node.summary || node.body || 'No notes captured yet.'}
                    </p>

                    {/* Subtle Footer Indicators */}
                    <div className="pt-2 border-t border-slate-800/80 flex items-center justify-between gap-2 text-[11px] font-mono-tabular text-slate-500">
                      <span className="inline-flex items-center gap-1.5 truncate">
                        {node.kind === 'flight' ? (
                          <Plane className="w-3 h-3 text-cyan-400 shrink-0" />
                        ) : node.vault_file_id ? (
                          <Paperclip className="w-3 h-3 text-amber-400 shrink-0" />
                        ) : node.created_by_agent ? (
                          <Sparkles className="w-3 h-3 text-slate-400 shrink-0" />
                        ) : (
                          <FileText className="w-3 h-3 text-slate-500 shrink-0" />
                        )}
                        <span className="truncate">
                          {node.event_date
                            ? node.event_date.slice(0, 10)
                            : node.vault_file?.original_name || 'unscheduled'}
                        </span>
                      </span>
                      {node.hash_changed > 0 && (
                        <span className="text-red-400 shrink-0">SHA diff</span>
                      )}
                    </div>
                  </div>
                </div>
              );
            })}
          </div>
        </div>

        {/* Bottom-left Compact Zoom & Legend Controls */}
        <div className="absolute bottom-3 left-3 z-20 flex items-center gap-3 rounded-md border border-slate-800/90 bg-[#0E1217]/95 px-3 py-1.5 text-[11px] text-slate-400">
          <div className="flex items-center gap-1">
            <button
              type="button"
              onClick={() => setZoom((z) => Math.max(0.3, z - 0.12))}
              className="p-1 rounded hover:bg-slate-800 text-slate-300"
              aria-label="Zoom out"
            >
              <Minus className="w-3.5 h-3.5" />
            </button>
            <span className="w-11 text-center font-mono-tabular text-slate-200">
              {Math.round(zoom * 100)}%
            </span>
            <button
              type="button"
              onClick={() => setZoom((z) => Math.min(2.0, z + 0.12))}
              className="p-1 rounded hover:bg-slate-800 text-slate-300"
              aria-label="Zoom in"
            >
              <Plus className="w-3.5 h-3.5" />
            </button>
            <button
              type="button"
              onClick={fitView}
              className="p-1 rounded hover:bg-slate-800 text-slate-300 ml-0.5"
              aria-label="Fit wall to view"
            >
              <Maximize2 className="w-3.5 h-3.5" />
            </button>
          </div>
          <span className="h-3.5 w-px bg-slate-800" aria-hidden="true" />
          <div className="hidden sm:flex items-center gap-3 font-mono-tabular">
            <span>
              <span className="inline-block w-3 h-0.5 bg-red-600 align-middle mr-1" />
              Confirmed
            </span>
            <span>
              <span className="inline-block w-3 h-0 border-t border-dashed border-amber-400 align-middle mr-1" />
              Draft lead
            </span>
            <span>{visibleNodes.length} cards · {visibleEdges.length} strings</span>
          </div>
        </div>
      </div>

      {/* Right-hand Inspector Drawer */}
      <NodeInspector
        node={selectedNode}
        edge={selectedEdge}
        allNodes={nodes}
        onClose={() => {
          setSelectedNodeId(null);
          setSelectedEdgeId(null);
        }}
        onUpdateNode={(id, patch) => onUpdateNode(id, patch)}
        onDeleteNode={async (id) => {
          await onDeleteNode(id);
          setSelectedNodeId(null);
        }}
        onUploadToNode={(nodeId, file) => onUploadFile(file, { attachNodeId: nodeId })}
        onUpdateEdge={onUpdateEdge}
        onDeleteEdge={async (id) => {
          await onDeleteEdge(id);
          setSelectedEdgeId(null);
        }}
        onRunAgent={(agent, nodeId) => onRunAgent(agent, nodeId)}
        onOpenRoundtable={onOpenRoundtable}
        onStartLink={(id) => setLinkingFromId(id)}
        busyAgent={busyAgent}
      />
    </div>
  );
}
