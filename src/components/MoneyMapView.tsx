import { useCallback, useEffect, useMemo, useRef, useState, type PointerEvent as ReactPointerEvent } from 'react';
import {
  ExternalLink,
  Globe,
  Link2,
  Maximize2,
  Minus,
  Plus,
  Route,
  Sparkles,
  Trash2,
  X,
} from 'lucide-react';
import type {
  IntelCategory,
  IntelEdgeType,
  MoneyMapEdge,
  MoneyMapNode,
  WatchlistEntity,
} from '../types';
import {
  CATEGORY_META,
  EDGE_TYPES,
  EDGE_TYPE_META,
  SOURCE_META,
  WATCHLIST_CATEGORIES,
  formatUsdCompact,
  formatUsdExact,
  isSafeExternalUrl,
} from './intelMeta';

interface MoneyMapViewProps {
  nodes: MoneyMapNode[];
  edges: MoneyMapEdge[];
  watchlist: WatchlistEntity[];
  busyEntityId: string | null;
  onPullDossier: (entity: WatchlistEntity) => Promise<void>;
  onGenerateBrief: (entity: WatchlistEntity) => Promise<void>;
  onOpenBrowser: (url: string) => void;
  onOpenEntityDossier: (entity: WatchlistEntity) => void;
  onMapUpdated: (next: { nodes: MoneyMapNode[]; edges: MoneyMapEdge[] }) => void;
  onNotice: (kind: 'info' | 'warn' | 'error', text: string) => void;
}

interface Point {
  x: number;
  y: number;
}

// Deterministic seeded radial cluster layout + gentle repulsion so nodes never pile on top of each other
function computeInitialLayout(nodes: MoneyMapNode[], edges: MoneyMapEdge[]): Record<string, Point> {
  const pos: Record<string, Point> = {};
  const ringOrder: IntelCategory[] = [
    'asset_manager',
    'banking',
    'policy',
    'foundation',
    'defense_tech',
    'gov_agency',
    'lobbying_firm',
    'politician',
    'parent_org',
    'other',
  ];

  const grouped = new Map<IntelCategory, MoneyMapNode[]>();
  for (const n of nodes) {
    const arr = grouped.get(n.category) || [];
    arr.push(n);
    grouped.set(n.category, arr);
  }

  // Place watchlist categories in a clean constellation around origin
  ringOrder.forEach((cat, catIdx) => {
    const list = grouped.get(cat) || [];
    if (list.length === 0) return;
    const isCore = catIdx < 5;
    const baseAngle = (catIdx / (isCore ? 5 : 5)) * Math.PI * 2 - Math.PI / 2;
    const clusterRadius = isCore ? 290 : 590;
    const cx = Math.cos(baseAngle) * clusterRadius;
    const cy = Math.sin(baseAngle) * clusterRadius;

    list.forEach((node, i) => {
      const subCount = list.length;
      const spread = isCore ? Math.max(95, subCount * 20) : Math.max(80, Math.min(220, subCount * 22));
      const a = (i / Math.max(1, subCount)) * Math.PI * 2 + catIdx * 0.4;
      const r = subCount === 1 ? 0 : spread * (0.62 + (i % 2) * 0.35);
      pos[node.id] = {
        x: Math.round(cx + Math.cos(a) * r),
        y: Math.round(cy + Math.sin(a) * r),
      };
    });
  });

  // Short force relaxation pass for connected clarity & collision avoidance
  const ids = nodes.map((n) => n.id);
  const iterations = Math.min(40, ids.length > 80 ? 18 : 34);
  for (let it = 0; it < iterations; it++) {
    for (let i = 0; i < ids.length; i++) {
      const a = pos[ids[i]];
      for (let j = i + 1; j < ids.length; j++) {
        const b = pos[ids[j]];
        const dx = b.x - a.x;
        const dy = b.y - a.y;
        const dist = Math.hypot(dx, dy) || 1;
        const minDist = 112;
        if (dist < minDist) {
          const push = (minDist - dist) * 0.25;
          const ux = dx / dist;
          const uy = dy / dist;
          a.x -= ux * push;
          a.y -= uy * push;
          b.x += ux * push;
          b.y += uy * push;
        }
      }
    }
    for (const e of edges) {
      const a = pos[e.sourceId];
      const b = pos[e.targetId];
      if (!a || !b) continue;
      const dx = b.x - a.x;
      const dy = b.y - a.y;
      const dist = Math.hypot(dx, dy) || 1;
      if (dist > 260) {
        const pull = (dist - 260) * 0.04;
        const ux = dx / dist;
        const uy = dy / dist;
        a.x += ux * pull;
        a.y += uy * pull;
        b.x -= ux * pull;
        b.y -= uy * pull;
      }
    }
  }

  for (const k of ids) {
    pos[k] = { x: Math.round(pos[k].x), y: Math.round(pos[k].y) };
  }
  return pos;
}

function findShortestPath(
  edges: MoneyMapEdge[],
  startId: string,
  endId: string
): { nodeIds: Set<string>; edgeIds: Set<string>; hops: string[] } | null {
  if (!startId || !endId || startId === endId) return null;
  const adj = new Map<string, Array<{ next: string; edgeId: string }>>();
  for (const e of edges) {
    const a = adj.get(e.sourceId) || [];
    a.push({ next: e.targetId, edgeId: e.id });
    adj.set(e.sourceId, a);
    const b = adj.get(e.targetId) || [];
    b.push({ next: e.sourceId, edgeId: e.id });
    adj.set(e.targetId, b);
  }

  const queue: Array<{ id: string; nodes: string[]; edgeIds: string[] }> = [
    { id: startId, nodes: [startId], edgeIds: [] },
  ];
  const visited = new Set<string>([startId]);

  while (queue.length > 0) {
    const cur = queue.shift()!;
    for (const step of adj.get(cur.id) || []) {
      if (visited.has(step.next)) continue;
      const nextNodes = [...cur.nodes, step.next];
      const nextEdges = [...cur.edgeIds, step.edgeId];
      if (step.next === endId) {
        return {
          nodeIds: new Set(nextNodes),
          edgeIds: new Set(nextEdges),
          hops: nextNodes,
        };
      }
      visited.add(step.next);
      queue.push({ id: step.next, nodes: nextNodes, edgeIds: nextEdges });
    }
  }
  return null;
}

export function MoneyMapView({
  nodes,
  edges,
  watchlist,
  busyEntityId,
  onPullDossier,
  onGenerateBrief,
  onOpenBrowser,
  onOpenEntityDossier,
  onMapUpdated,
  onNotice,
}: MoneyMapViewProps) {
  const viewportRef = useRef<HTMLDivElement | null>(null);
  const [pan, setPan] = useState<Point>({ x: 0, y: 0 });
  const [zoom, setZoom] = useState(0.72);
  const [positions, setPositions] = useState<Record<string, Point>>({});
  const [activeEdgeTypes, setActiveEdgeTypes] = useState<Set<IntelEdgeType>>(() => new Set(EDGE_TYPES));
  const [showFiltersMobile, setShowFiltersMobile] = useState(false);

  const [selectedNodeId, setSelectedNodeId] = useState<string | null>(null);
  const [selectedEdgeId, setSelectedEdgeId] = useState<string | null>(null);

  // Shortest-path tracing
  const [pathFrom, setPathFrom] = useState('');
  const [pathTo, setPathTo] = useState('');

  // Manual link modal
  const [linkModalOpen, setLinkModalOpen] = useState(false);
  const [linkSrcLabel, setLinkSrcLabel] = useState('');
  const [linkSrcCat, setLinkSrcCat] = useState<IntelCategory>('defense_tech');
  const [linkDstLabel, setLinkDstLabel] = useState('');
  const [linkDstCat, setLinkDstCat] = useState<IntelCategory>('politician');
  const [linkType, setLinkType] = useState<IntelEdgeType>('pac_donation');
  const [linkAmount, setLinkAmount] = useState('');
  const [linkDate, setLinkDate] = useState('');
  const [linkBill, setLinkBill] = useState('');
  const [linkUrl, setLinkUrl] = useState('');
  const [linkSummary, setLinkSummary] = useState('');
  const [savingLink, setSavingLink] = useState(false);

  const dragRef = useRef<
    | { mode: 'pan'; startX: number; startY: number; origX: number; origY: number }
    | { mode: 'node'; nodeId: string; startX: number; startY: number; origX: number; origY: number; moved: boolean }
    | null
  >(null);

  // Initialize / preserve positions when new nodes arrive
  useEffect(() => {
    setPositions((prev) => {
      const missing = nodes.some((n) => !prev[n.id]);
      if (!missing && Object.keys(prev).length > 0) return prev;
      const fresh = computeInitialLayout(nodes, edges);
      return { ...fresh, ...prev };
    });
  }, [nodes, edges]);

  const fitToView = useCallback(() => {
    const vp = viewportRef.current;
    if (!vp) return;
    const rect = vp.getBoundingClientRect();
    setZoom(rect.width < 640 ? 0.44 : 0.68);
    setPan({ x: rect.width / 2, y: rect.height / 2 });
  }, []);

  useEffect(() => {
    fitToView();
  }, [fitToView]);

  const visibleEdges = useMemo(
    () => edges.filter((e) => activeEdgeTypes.has(e.type)),
    [edges, activeEdgeTypes]
  );

  const nodeMap = useMemo(() => new Map(nodes.map((n) => [n.id, n])), [nodes]);
  const watchlistMap = useMemo(() => new Map(watchlist.map((w) => [w.id, w])), [watchlist]);

  const degreeMap = useMemo(() => {
    const m = new Map<string, number>();
    for (const e of visibleEdges) {
      m.set(e.sourceId, (m.get(e.sourceId) || 0) + 1);
      m.set(e.targetId, (m.get(e.targetId) || 0) + 1);
    }
    return m;
  }, [visibleEdges]);

  const shortestPath = useMemo(
    () => findShortestPath(visibleEdges, pathFrom, pathTo),
    [visibleEdges, pathFrom, pathTo]
  );

  // Global pointer drag/pan handlers
  useEffect(() => {
    const onMove = (e: PointerEvent) => {
      const d = dragRef.current;
      if (!d) return;
      if (d.mode === 'pan') {
        setPan({ x: d.origX + (e.clientX - d.startX), y: d.origY + (e.clientY - d.startY) });
      } else {
        const dx = (e.clientX - d.startX) / zoom;
        const dy = (e.clientY - d.startY) / zoom;
        if (Math.abs(dx) > 4 || Math.abs(dy) > 4) d.moved = true;
        setPositions((prev) => ({
          ...prev,
          [d.nodeId]: { x: Math.round(d.origX + dx), y: Math.round(d.origY + dy) },
        }));
      }
    };
    const onUp = () => {
      dragRef.current = null;
    };
    window.addEventListener('pointermove', onMove);
    window.addEventListener('pointerup', onUp);
    window.addEventListener('pointercancel', onUp);
    return () => {
      window.removeEventListener('pointermove', onMove);
      window.removeEventListener('pointerup', onUp);
      window.removeEventListener('pointercancel', onUp);
    };
  }, [zoom]);

  // Smooth wheel zoom
  useEffect(() => {
    const vp = viewportRef.current;
    if (!vp) return;
    const onWheel = (e: WheelEvent) => {
      e.preventDefault();
      const rect = vp.getBoundingClientRect();
      const mx = e.clientX - rect.left;
      const my = e.clientY - rect.top;
      const factor = e.deltaY < 0 ? 1.12 : 0.89;
      setZoom((prevZoom) => {
        const nextZoom = Math.max(0.25, Math.min(2.2, prevZoom * factor));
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

  const handleCanvasDown = (e: ReactPointerEvent<HTMLDivElement>) => {
    if (e.pointerType === 'mouse' && e.button !== 0) return;
    dragRef.current = {
      mode: 'pan',
      startX: e.clientX,
      startY: e.clientY,
      origX: pan.x,
      origY: pan.y,
    };
  };

  const handleNodeDown = (e: ReactPointerEvent<SVGElement>, node: MoneyMapNode) => {
    e.stopPropagation();
    const p = positions[node.id] || { x: 0, y: 0 };
    setSelectedNodeId(node.id);
    setSelectedEdgeId(null);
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

  const toggleEdgeType = (t: IntelEdgeType) => {
    setActiveEdgeTypes((prev) => {
      const next = new Set(prev);
      if (next.has(t)) next.delete(t);
      else next.add(t);
      return next;
    });
  };

  const handleCreateManualEdge = async () => {
    if (!linkSrcLabel.trim() || !linkDstLabel.trim()) {
      onNotice('warn', 'Enter both source and target entity names.');
      return;
    }
    setSavingLink(true);
    try {
      const parsedAmt = linkAmount.trim() ? Number(linkAmount.replace(/[$,\s]/g, '')) : null;
      const res = await fetch('/api/intel/edges', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          sourceLabel: linkSrcLabel.trim(),
          sourceCategory: linkSrcCat,
          targetLabel: linkDstLabel.trim(),
          targetCategory: linkDstCat,
          type: linkType,
          amountUsd: parsedAmt && Number.isFinite(parsedAmt) ? parsedAmt : null,
          date: linkDate.trim() || undefined,
          billOrCommittee: linkBill.trim() || undefined,
          url: linkUrl.trim() || undefined,
          summary: linkSummary.trim() || undefined,
        }),
      });
      const data = await res.json();
      if (!res.ok) throw new Error(data.error || 'Could not add connection.');
      onMapUpdated(data.map);
      setLinkModalOpen(false);
      setLinkSrcLabel('');
      setLinkDstLabel('');
      setLinkAmount('');
      setLinkDate('');
      setLinkBill('');
      setLinkUrl('');
      setLinkSummary('');
      onNotice('info', 'Added manual connection to Money Map.');
    } catch (err) {
      onNotice('error', err instanceof Error ? err.message : 'Failed to create edge.');
    } finally {
      setSavingLink(false);
    }
  };

  const handleDeleteEdge = async (edgeId: string) => {
    try {
      const res = await fetch(`/api/intel/edges/${encodeURIComponent(edgeId)}`, { method: 'DELETE' });
      const data = await res.json();
      if (res.ok && data.map) {
        onMapUpdated(data.map);
        setSelectedEdgeId(null);
        onNotice('info', 'Removed connection from Money Map.');
      }
    } catch {
      onNotice('error', 'Failed to delete connection.');
    }
  };

  const selectedNode = selectedNodeId ? nodeMap.get(selectedNodeId) || null : null;
  const selectedWatchlist = selectedNode ? watchlistMap.get(selectedNode.id) || null : null;
  const selectedEdge = selectedEdgeId ? edges.find((e) => e.id === selectedEdgeId) || null : null;
  const connectedEdges = useMemo(
    () => (selectedNodeId ? visibleEdges.filter((e) => e.sourceId === selectedNodeId || e.targetId === selectedNodeId) : []),
    [selectedNodeId, visibleEdges]
  );

  const sortedNodes = useMemo(
    () => [...nodes].sort((a, b) => a.label.localeCompare(b.label)),
    [nodes]
  );

  return (
    <div className="relative h-full w-full flex overflow-hidden bg-[#07090D]">
      {/* Graph Viewport */}
      <div className="relative flex-1 h-full overflow-hidden">
        {/* Top Floating Controls */}
        <div className="absolute top-2.5 left-2.5 right-2.5 z-20 flex flex-col gap-1.5 pointer-events-none">
          <div className="flex flex-wrap items-center justify-between gap-2">
            <div className="pointer-events-auto flex items-center gap-1.5 overflow-x-auto no-scrollbar max-w-full rounded-md border border-slate-800/90 bg-[#0D1117]/92 backdrop-blur-md px-2 py-1.5 text-[11px]">
              <button
                type="button"
                onClick={() => setShowFiltersMobile((v) => !v)}
                className="sm:hidden px-2 py-1 rounded border border-slate-700 text-cyan-200 whitespace-nowrap"
              >
                Filters ({activeEdgeTypes.size}/{EDGE_TYPES.length})
              </button>
              <div className="hidden sm:flex items-center gap-1">
                {EDGE_TYPES.map((t) => {
                  const meta = EDGE_TYPE_META[t];
                  const on = activeEdgeTypes.has(t);
                  return (
                    <button
                      key={t}
                      type="button"
                      onClick={() => toggleEdgeType(t)}
                      className={`inline-flex items-center gap-1.5 px-2 py-1 rounded border whitespace-nowrap transition-colors ${
                        on
                          ? 'border-slate-600 bg-slate-800/90 text-slate-100'
                          : 'border-transparent text-slate-500 hover:text-slate-300'
                      }`}
                    >
                      <span
                        className="w-2 h-2 rounded-full shrink-0"
                        style={{ backgroundColor: on ? meta.color : '#334155' }}
                      />
                      <span>{meta.short}</span>
                    </button>
                  );
                })}
              </div>
            </div>

            <div className="pointer-events-auto flex items-center gap-1.5">
              <button
                type="button"
                onClick={() => setLinkModalOpen(true)}
                className="inline-flex items-center gap-1.5 px-3 py-1.5 rounded-md bg-amber-500 hover:bg-amber-400 text-xs font-semibold text-slate-950 whitespace-nowrap"
              >
                <Plus className="w-3.5 h-3.5" />
                Link Entities
              </button>
            </div>
          </div>

          {showFiltersMobile && (
            <div className="sm:hidden pointer-events-auto flex flex-wrap gap-1.5 rounded-md border border-slate-800 bg-[#0D1117]/95 p-2 text-[11px]">
              {EDGE_TYPES.map((t) => {
                const meta = EDGE_TYPE_META[t];
                const on = activeEdgeTypes.has(t);
                return (
                  <button
                    key={t}
                    type="button"
                    onClick={() => toggleEdgeType(t)}
                    className={`inline-flex items-center gap-1.5 px-2 py-1 rounded border ${
                      on ? 'border-slate-600 bg-slate-800 text-slate-100' : 'border-slate-800 text-slate-500'
                    }`}
                  >
                    <span
                      className="w-2 h-2 rounded-full"
                      style={{ backgroundColor: on ? meta.color : '#334155' }}
                    />
                    {meta.short}
                  </button>
                );
              })}
            </div>
          )}

          {/* Shortest Path Tracer Bar */}
          <div className="pointer-events-auto inline-flex flex-wrap items-center gap-1.5 self-start rounded-md border border-slate-800/90 bg-[#0D1117]/92 backdrop-blur-md px-2.5 py-1.5 text-[11px]">
            <Route className="w-3.5 h-3.5 text-cyan-400 shrink-0" />
            <span className="text-slate-400 hidden sm:inline">Shortest Path:</span>
            <select
              value={pathFrom}
              onChange={(e) => setPathFrom(e.target.value)}
              className="max-w-[130px] sm:max-w-[165px] rounded border border-slate-700 bg-[#080A0D] px-1.5 py-1 text-slate-100"
              aria-label="Path start entity"
            >
              <option value="">From…</option>
              {sortedNodes.map((n) => (
                <option key={n.id} value={n.id}>
                  {n.label}
                </option>
              ))}
            </select>
            <span className="text-slate-500">→</span>
            <select
              value={pathTo}
              onChange={(e) => setPathTo(e.target.value)}
              className="max-w-[130px] sm:max-w-[165px] rounded border border-slate-700 bg-[#080A0D] px-1.5 py-1 text-slate-100"
              aria-label="Path target entity"
            >
              <option value="">To…</option>
              {sortedNodes.map((n) => (
                <option key={n.id} value={n.id}>
                  {n.label}
                </option>
              ))}
            </select>
            {(pathFrom || pathTo) && (
              <button
                type="button"
                onClick={() => {
                  setPathFrom('');
                  setPathTo('');
                }}
                className="px-1.5 py-1 text-slate-400 hover:text-amber-300"
              >
                Clear
              </button>
            )}
            {pathFrom && pathTo && pathFrom !== pathTo && (
              <span className={`font-mono-tabular ${shortestPath ? 'text-amber-300' : 'text-red-300'}`}>
                {shortestPath
                  ? `${shortestPath.hops.length - 1} hop${shortestPath.hops.length === 2 ? '' : 's'}`
                  : 'No path'}
              </span>
            )}
          </div>
        </div>

        {/* Interactive SVG Canvas */}
        <div
          ref={viewportRef}
          onPointerDown={handleCanvasDown}
          className="wall-grid w-full h-full touch-none select-none cursor-grab active:cursor-grabbing overflow-hidden"
        >
          <svg className="w-full h-full block">
            <defs>
              {EDGE_TYPES.map((t) => (
                <marker
                  key={t}
                  id={`arrow-${t}`}
                  viewBox="0 0 10 10"
                  refX="22"
                  refY="5"
                  markerWidth="6"
                  markerHeight="6"
                  orient="auto-start-reverse"
                >
                  <path d="M 0 1 L 10 5 L 0 9 z" fill={EDGE_TYPE_META[t].color} />
                </marker>
              ))}
              <marker
                id="arrow-path"
                viewBox="0 0 10 10"
                refX="22"
                refY="5"
                markerWidth="7"
                markerHeight="7"
                orient="auto-start-reverse"
              >
                <path d="M 0 1 L 10 5 L 0 9 z" fill="#FDE047" />
              </marker>
            </defs>

            <g transform={`translate(${pan.x}, ${pan.y}) scale(${zoom})`}>
              {/* Directed Labeled Edges */}
              {visibleEdges.map((e) => {
                const sp = positions[e.sourceId];
                const tp = positions[e.targetId];
                if (!sp || !tp) return null;
                const meta = EDGE_TYPE_META[e.type];
                const inPath = shortestPath?.edgeIds.has(e.id) ?? false;
                const isSelected = e.id === selectedEdgeId;
                const dimmed = Boolean(shortestPath && !inPath);
                const mx = (sp.x + tp.x) / 2;
                const my = (sp.y + tp.y) / 2;
                const stroke = inPath ? '#FDE047' : isSelected ? '#22D3EE' : meta.color;

                return (
                  <g
                    key={e.id}
                    opacity={dimmed ? 0.14 : 1}
                    className="cursor-pointer"
                    onClick={(ev) => {
                      ev.stopPropagation();
                      setSelectedEdgeId(e.id);
                      setSelectedNodeId(null);
                    }}
                  >
                    <line
                      x1={sp.x}
                      y1={sp.y}
                      x2={tp.x}
                      y2={tp.y}
                      stroke="transparent"
                      strokeWidth={16}
                    />
                    <line
                      x1={sp.x}
                      y1={sp.y}
                      x2={tp.x}
                      y2={tp.y}
                      stroke={stroke}
                      strokeWidth={inPath ? 3.2 : isSelected ? 2.8 : 1.7}
                      strokeDasharray={meta.dashed ? '6 5' : undefined}
                      strokeOpacity={inPath || isSelected ? 1 : 0.72}
                      markerEnd={inPath ? 'url(#arrow-path)' : `url(#arrow-${e.type})`}
                    />
                    {(zoom >= 0.62 || inPath || isSelected) && (
                      <text
                        x={mx}
                        y={my - 5}
                        textAnchor="middle"
                        fill={inPath ? '#FEF08A' : '#CBD5E1'}
                        fontSize={10}
                        fontFamily="IBM Plex Mono, monospace"
                        style={{ pointerEvents: 'none' }}
                      >
                        {meta.short}
                        {e.amountUsd ? ` ${formatUsdCompact(e.amountUsd)}` : ''}
                      </text>
                    )}
                  </g>
                );
              })}

              {/* Nodes */}
              {nodes.map((n) => {
                const p = positions[n.id];
                if (!p) return null;
                const meta = CATEGORY_META[n.category];
                const deg = degreeMap.get(n.id) || 0;
                const r = n.inWatchlist ? Math.min(24, 15 + deg * 1.4) : Math.min(18, 10 + deg * 1.2);
                const inPath = shortestPath?.nodeIds.has(n.id) ?? false;
                const isSelected = n.id === selectedNodeId;
                const dimmed = Boolean(shortestPath && !inPath);

                return (
                  <g
                    key={n.id}
                    transform={`translate(${p.x}, ${p.y})`}
                    opacity={dimmed ? 0.2 : 1}
                    className="cursor-pointer"
                    onPointerDown={(ev) => handleNodeDown(ev, n)}
                  >
                    {(isSelected || inPath) && (
                      <circle
                        r={r + 7}
                        fill="none"
                        stroke={inPath ? '#FDE047' : '#22D3EE'}
                        strokeWidth={2}
                        strokeOpacity={0.9}
                      />
                    )}
                    {Boolean(n.revolvingDoorCount && n.revolvingDoorCount > 0) && (
                      <circle
                        r={r + 3.5}
                        fill="none"
                        stroke="#EF4444"
                        strokeWidth={1.5}
                        strokeDasharray="3 2"
                      />
                    )}
                    <circle
                      r={r}
                      fill="#0E131B"
                      stroke={meta.color}
                      strokeWidth={n.inWatchlist ? 2.6 : 1.7}
                    />
                    <circle r={Math.max(4, r * 0.36)} fill={meta.color} />
                    <text
                      y={r + 14}
                      textAnchor="middle"
                      fill="#E2E8F0"
                      fontSize={n.inWatchlist ? 11.5 : 10}
                      fontWeight={n.inWatchlist ? 600 : 400}
                      fontFamily="DM Sans, sans-serif"
                      style={{ pointerEvents: 'none' }}
                    >
                      {n.label.length > 24 ? `${n.label.slice(0, 22)}…` : n.label}
                    </text>
                  </g>
                );
              })}
            </g>
          </svg>
        </div>

        {/* Bottom-left Zoom Controls */}
        <div className="absolute bottom-3 left-3 z-20 flex items-center gap-1 rounded-md border border-slate-800/90 bg-[#0D1117]/92 p-1 text-slate-300">
          <button
            type="button"
            onClick={() => setZoom((z) => Math.max(0.25, z * 0.85))}
            className="p-1.5 rounded hover:bg-slate-800"
            aria-label="Zoom out"
          >
            <Minus className="w-3.5 h-3.5" />
          </button>
          <span className="px-1.5 text-[11px] font-mono-tabular">{Math.round(zoom * 100)}%</span>
          <button
            type="button"
            onClick={() => setZoom((z) => Math.min(2.2, z * 1.18))}
            className="p-1.5 rounded hover:bg-slate-800"
            aria-label="Zoom in"
          >
            <Plus className="w-3.5 h-3.5" />
          </button>
          <button
            type="button"
            onClick={fitToView}
            className="p-1.5 rounded hover:bg-slate-800"
            aria-label="Reset view"
            title="Center graph"
          >
            <Maximize2 className="w-3.5 h-3.5" />
          </button>
        </div>

        {/* Bottom-right Legend */}
        <div className="hidden md:flex absolute bottom-3 right-3 z-20 flex-wrap items-center gap-3 rounded-md border border-slate-800/90 bg-[#0D1117]/90 px-3 py-1.5 text-[10px] font-mono-tabular text-slate-400">
          <span>{nodes.length} nodes</span>
          <span>{visibleEdges.length} links</span>
          <span className="text-red-300">dashed red = revolving door</span>
        </div>
      </div>

      {/* NODE DOSSIER DRAWER */}
      {selectedNode && (
        <aside className="fixed inset-0 z-50 w-full md:static md:w-[370px] shrink-0 h-full border-l border-slate-800 bg-[#0D1117] flex flex-col overflow-hidden pb-safe">
          <div className="px-4 py-3 border-b border-slate-800 flex items-center justify-between gap-2">
            <div className="min-w-0">
              <div className="text-[11px] font-mono-tabular text-slate-400 truncate">
                {CATEGORY_META[selectedNode.category].label}
                {selectedNode.cik ? ` · CIK ${selectedNode.cik}` : ''}
                {selectedNode.ein ? ` · EIN ${selectedNode.ein}` : ''}
              </div>
              <h3 className="font-display text-xl font-semibold text-slate-100 truncate">
                {selectedNode.label}
              </h3>
            </div>
            <button
              type="button"
              onClick={() => setSelectedNodeId(null)}
              className="min-h-[44px] min-w-[44px] md:min-h-0 md:min-w-0 inline-flex items-center justify-center p-1.5 text-slate-400 hover:text-slate-100"
              aria-label="Close node dossier"
            >
              <X className="w-5 h-5 md:w-4 md:h-4" />
            </button>
          </div>

          <div className="flex-1 overflow-y-auto p-4 space-y-4 text-xs">
            <div className="flex flex-wrap gap-1.5">
              <button
                type="button"
                onClick={() => {
                  setPathFrom(selectedNode.id);
                  if (!pathTo) setPathTo(sortedNodes.find((n) => n.id !== selectedNode.id)?.id || '');
                  onNotice('info', `Tracing connections from ${selectedNode.label}. Pick a target entity.`);
                }}
                className="inline-flex items-center gap-1.5 px-2.5 py-1.5 rounded border border-cyan-500/40 bg-cyan-500/10 text-cyan-200"
              >
                <Route className="w-3.5 h-3.5" />
                Trace Connections
              </button>

              {selectedWatchlist && (
                <>
                  <button
                    type="button"
                    disabled={busyEntityId === selectedWatchlist.id}
                    onClick={() => void onPullDossier(selectedWatchlist)}
                    className="inline-flex items-center gap-1.5 px-2.5 py-1.5 rounded bg-amber-500 hover:bg-amber-400 text-slate-950 font-semibold disabled:opacity-50"
                  >
                    {busyEntityId === selectedWatchlist.id ? 'Pulling...' : 'Pull Live Receipts'}
                  </button>
                  <button
                    type="button"
                    onClick={() => void onGenerateBrief(selectedWatchlist)}
                    className="inline-flex items-center gap-1.5 px-2.5 py-1.5 rounded border border-slate-700 hover:border-amber-400 text-amber-200"
                  >
                    <Sparkles className="w-3.5 h-3.5" />
                    AI Brief
                  </button>
                  <button
                    type="button"
                    onClick={() => onOpenEntityDossier(selectedWatchlist)}
                    className="inline-flex items-center gap-1.5 px-2.5 py-1.5 rounded border border-slate-700 text-slate-200"
                  >
                    Full Dossier
                  </button>
                </>
              )}
            </div>

            {selectedWatchlist?.notes && (
              <div className="rounded border border-slate-800 bg-[#080A0D] p-3 text-slate-300 leading-relaxed">
                {selectedWatchlist.notes}
              </div>
            )}

            <div className="space-y-2">
              <div className="font-mono-tabular text-[11px] text-slate-400">
                Connected Links ({connectedEdges.length})
              </div>
              {connectedEdges.length === 0 ? (
                <p className="text-slate-500">No links under current filters. Pull live receipts or click + Link Entities.</p>
              ) : (
                <div className="space-y-2">
                  {connectedEdges.map((e) => {
                    const otherLabel = e.sourceId === selectedNode.id ? e.targetLabel : e.sourceLabel;
                    const dir = e.sourceId === selectedNode.id ? '→' : '←';
                    const meta = EDGE_TYPE_META[e.type];
                    return (
                      <button
                        key={e.id}
                        type="button"
                        onClick={() => {
                          setSelectedEdgeId(e.id);
                          setSelectedNodeId(null);
                        }}
                        className="w-full text-left rounded border border-slate-800 bg-[#080A0D] hover:border-slate-600 p-2.5 space-y-1 transition-colors"
                      >
                        <div className="flex items-center justify-between gap-2">
                          <span className="font-semibold text-slate-100 truncate">
                            {dir} {otherLabel}
                          </span>
                          <span className="font-mono-tabular text-[11px] shrink-0" style={{ color: meta.color }}>
                            {meta.short}
                          </span>
                        </div>
                        <div className="text-[11px] font-mono-tabular text-slate-400">
                          {e.amountUsd ? `${formatUsdExact(e.amountUsd)} · ` : ''}
                          {e.date || e.filingType || SOURCE_META[e.source].label}
                        </div>
                      </button>
                    );
                  })}
                </div>
              )}
            </div>

            {selectedWatchlist && selectedWatchlist.receipts.length > 0 && (
              <div className="space-y-2 pt-2 border-t border-slate-800/80">
                <div className="font-mono-tabular text-[11px] text-slate-400">
                  Attached Receipts ({selectedWatchlist.receipts.length})
                </div>
                <div className="space-y-1.5">
                  {selectedWatchlist.receipts.slice(0, 8).map((r) => (
                    <div key={r.id} className="rounded border border-slate-800/80 bg-[#080A0D] p-2.5 space-y-1">
                      <div className="flex items-center justify-between gap-2 text-[10px] font-mono-tabular">
                        <span className="text-cyan-300">{SOURCE_META[r.source].label} · {r.type}</span>
                        <span className="text-amber-300">{formatUsdCompact(r.amountUsd)}</span>
                      </div>
                      <div className="text-slate-200 line-clamp-2">{r.title}</div>
                      {isSafeExternalUrl(r.url) && (
                        <button
                          type="button"
                          onClick={() => onOpenBrowser(r.url)}
                          className="inline-flex items-center gap-1 text-[11px] text-cyan-300 hover:underline"
                        >
                          <Globe className="w-3 h-3" />
                          Open in Browser
                        </button>
                      )}
                    </div>
                  ))}
                </div>
              </div>
            )}
          </div>
        </aside>
      )}

      {/* EDGE RECEIPT INSPECTOR DRAWER */}
      {selectedEdge && (
        <aside className="fixed inset-0 z-50 w-full md:static md:w-[360px] shrink-0 h-full border-l border-slate-800 bg-[#0D1117] flex flex-col overflow-hidden pb-safe">
          <div className="px-4 py-3 border-b border-slate-800 flex items-center justify-between gap-2">
            <h3 className="font-display text-xl font-semibold text-slate-100">Connection Receipt</h3>
            <button
              type="button"
              onClick={() => setSelectedEdgeId(null)}
              className="min-h-[44px] min-w-[44px] md:min-h-0 md:min-w-0 inline-flex items-center justify-center p-1.5 text-slate-400 hover:text-slate-100"
              aria-label="Close edge receipt"
            >
              <X className="w-5 h-5 md:w-4 md:h-4" />
            </button>
          </div>
          <div className="flex-1 overflow-y-auto p-4 space-y-4 text-xs">
            <div className="rounded border border-slate-800 bg-[#080A0D] p-3.5 space-y-2">
              <div className="flex items-center gap-2 font-mono-tabular text-[11px]" style={{ color: EDGE_TYPE_META[selectedEdge.type].color }}>
                <Link2 className="w-3.5 h-3.5" />
                <span>{EDGE_TYPE_META[selectedEdge.type].label}</span>
              </div>
              <div className="text-sm font-semibold text-slate-100">
                {selectedEdge.sourceLabel} <span className="text-slate-500">→</span> {selectedEdge.targetLabel}
              </div>
              {selectedEdge.revolvingDoor && (
                <div className="text-[11px] font-semibold text-red-300">
                  Flagged: Revolving-Door Formerly Covered Official
                </div>
              )}
            </div>

            <div className="rounded border border-slate-800 bg-[#080A0D] p-3.5 space-y-1.5 font-mono-tabular text-[11px]">
              <div className="flex justify-between gap-2">
                <span className="text-slate-500">Dollar Amount</span>
                <span className="text-amber-300">{formatUsdExact(selectedEdge.amountUsd)}</span>
              </div>
              <div className="flex justify-between gap-2">
                <span className="text-slate-500">Date</span>
                <span className="text-slate-200">{selectedEdge.date || '—'}</span>
              </div>
              <div className="flex justify-between gap-2">
                <span className="text-slate-500">Filing / Source</span>
                <span className="text-cyan-300">{selectedEdge.filingType || SOURCE_META[selectedEdge.source].label}</span>
              </div>
              {selectedEdge.billOrCommittee && (
                <div className="flex justify-between gap-2">
                  <span className="text-slate-500">Bill / Committee</span>
                  <span className="text-slate-200 text-right">{selectedEdge.billOrCommittee}</span>
                </div>
              )}
            </div>

            {selectedEdge.summary && (
              <p className="text-slate-300 leading-relaxed">{selectedEdge.summary}</p>
            )}

            <div className="space-y-2 pt-2 border-t border-slate-800/80">
              {isSafeExternalUrl(selectedEdge.url) && (
                <>
                  <button
                    type="button"
                    onClick={() => onOpenBrowser(selectedEdge.url)}
                    className="w-full inline-flex items-center justify-center gap-1.5 px-3 py-2 rounded bg-cyan-600 hover:bg-cyan-500 text-xs font-semibold text-white"
                  >
                    <Globe className="w-3.5 h-3.5" />
                    Open Filing in Ultraviolet Drawer
                  </button>
                  <a
                    href={selectedEdge.url}
                    target="_blank"
                    rel="noopener noreferrer"
                    className="w-full inline-flex items-center justify-center gap-1.5 px-3 py-2 rounded border border-slate-700 hover:border-slate-500 text-slate-200"
                  >
                    <ExternalLink className="w-3.5 h-3.5" />
                    Open Direct Source
                  </a>
                </>
              )}
              <button
                type="button"
                onClick={() => void handleDeleteEdge(selectedEdge.id)}
                className="w-full inline-flex items-center justify-center gap-1.5 px-3 py-2 rounded border border-red-500/30 hover:bg-red-500/15 text-red-300"
              >
                <Trash2 className="w-3.5 h-3.5" />
                Remove Connection
              </button>
            </div>
          </div>
        </aside>
      )}

      {/* + LINK ENTITIES MANUAL MODAL */}
      {linkModalOpen && (
        <div className="fixed inset-0 z-50 bg-black/75 backdrop-blur-sm flex items-center justify-center p-3 sm:p-4">
          <div className="w-full max-w-lg max-h-[90dvh] overflow-y-auto rounded-md border border-slate-700 bg-[#0C1016] p-4 sm:p-5 space-y-4 text-xs shadow-2xl">
            <div className="flex items-center justify-between border-b border-slate-800 pb-2.5">
              <h3 className="font-display text-xl font-semibold text-slate-100">Link Entities (Manual Receipt)</h3>
              <button type="button" onClick={() => setLinkModalOpen(false)} className="text-slate-400 hover:text-slate-100">
                <X className="w-5 h-5" />
              </button>
            </div>

            <div className="grid grid-cols-1 sm:grid-cols-2 gap-3">
              <div className="space-y-1">
                <label className="text-slate-400">Source Entity</label>
                <input
                  list="mm-entities-list"
                  value={linkSrcLabel}
                  onChange={(e) => setLinkSrcLabel(e.target.value)}
                  placeholder="e.g. Lockheed Martin"
                  className="w-full rounded border border-slate-700 bg-[#080A0D] px-2.5 py-2 text-slate-100"
                />
                <select
                  value={linkSrcCat}
                  onChange={(e) => setLinkSrcCat(e.target.value as IntelCategory)}
                  className="w-full rounded border border-slate-800 bg-[#080A0D] px-2 py-1.5 text-slate-300"
                >
                  {WATCHLIST_CATEGORIES.map((c) => (
                    <option key={c} value={c}>{CATEGORY_META[c].label}</option>
                  ))}
                </select>
              </div>
              <div className="space-y-1">
                <label className="text-slate-400">Target Entity</label>
                <input
                  list="mm-entities-list"
                  value={linkDstLabel}
                  onChange={(e) => setLinkDstLabel(e.target.value)}
                  placeholder="e.g. Armed Services PAC"
                  className="w-full rounded border border-slate-700 bg-[#080A0D] px-2.5 py-2 text-slate-100"
                />
                <select
                  value={linkDstCat}
                  onChange={(e) => setLinkDstCat(e.target.value as IntelCategory)}
                  className="w-full rounded border border-slate-800 bg-[#080A0D] px-2 py-1.5 text-slate-300"
                >
                  {WATCHLIST_CATEGORIES.map((c) => (
                    <option key={c} value={c}>{CATEGORY_META[c].label}</option>
                  ))}
                </select>
              </div>
              <datalist id="mm-entities-list">
                {sortedNodes.map((n) => (
                  <option key={n.id} value={n.label} />
                ))}
              </datalist>
            </div>

            <div className="grid grid-cols-1 sm:grid-cols-3 gap-3">
              <div className="sm:col-span-1">
                <label className="block text-slate-400 mb-1">Link Type</label>
                <select
                  value={linkType}
                  onChange={(e) => setLinkType(e.target.value as IntelEdgeType)}
                  className="w-full rounded border border-slate-700 bg-[#080A0D] px-2 py-2 text-slate-100"
                >
                  {EDGE_TYPES.map((t) => (
                    <option key={t} value={t}>{EDGE_TYPE_META[t].label}</option>
                  ))}
                </select>
              </div>
              <div>
                <label className="block text-slate-400 mb-1">Amount (USD)</label>
                <input
                  value={linkAmount}
                  onChange={(e) => setLinkAmount(e.target.value)}
                  placeholder="250000"
                  className="w-full rounded border border-slate-700 bg-[#080A0D] px-2.5 py-2 font-mono-tabular text-slate-100"
                />
              </div>
              <div>
                <label className="block text-slate-400 mb-1">Date</label>
                <input
                  type="date"
                  value={linkDate}
                  onChange={(e) => setLinkDate(e.target.value)}
                  className="w-full rounded border border-slate-700 bg-[#080A0D] px-2.5 py-2 font-mono-tabular text-slate-100"
                />
              </div>
            </div>

            <input
              value={linkBill}
              onChange={(e) => setLinkBill(e.target.value)}
              placeholder="Bill / Committee / Agency (optional)"
              className="w-full rounded border border-slate-700 bg-[#080A0D] px-3 py-2 text-slate-100"
            />
            <input
              type="url"
              value={linkUrl}
              onChange={(e) => setLinkUrl(e.target.value)}
              placeholder="Source filing URL (https://...)"
              className="w-full rounded border border-slate-700 bg-[#080A0D] px-3 py-2 font-mono-tabular text-slate-100"
            />
            <textarea
              rows={2}
              value={linkSummary}
              onChange={(e) => setLinkSummary(e.target.value)}
              placeholder="Evidence note / receipt summary"
              className="w-full rounded border border-slate-700 bg-[#080A0D] px-3 py-2 text-slate-100"
            />

            <div className="flex justify-end gap-2">
              <button type="button" onClick={() => setLinkModalOpen(false)} className="px-3 py-1.5 text-slate-400 hover:text-slate-200">
                Cancel
              </button>
              <button
                type="button"
                disabled={savingLink}
                onClick={() => void handleCreateManualEdge()}
                className="px-4 py-1.5 rounded bg-amber-500 hover:bg-amber-400 font-semibold text-slate-950 disabled:opacity-50"
              >
                {savingLink ? 'Saving...' : 'Add Link'}
              </button>
            </div>
          </div>
        </div>
      )}
    </div>
  );
}
