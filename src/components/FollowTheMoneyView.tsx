import { useCallback, useEffect, useMemo, useState, type ReactNode } from 'react';
import {
  AlertTriangle,
  CheckCircle2,
  ChevronRight,
  Clock,
  ExternalLink,
  FileText,
  Globe,
  Network,
  Pencil,
  Plus,
  RefreshCw,
  Search,
  Send,
  Settings,
  Sparkles,
  Trash2,
  Users,
  X,
} from 'lucide-react';
import type {
  AiContextItem,
  IntelCategory,
  IntelDossierResult,
  IntelReceipt,
  IntelSourceName,
  IntelSourceStatus,
  MoneyMapEdge,
  MoneyMapNode,
  WatchlistEntity,
} from '../types';
import {
  CATEGORY_META,
  SOURCE_META,
  WATCHLIST_CATEGORIES,
  formatUsdCompact,
  formatUsdExact,
  isSafeExternalUrl,
} from './intelMeta';
import { MoneyMapView } from './MoneyMapView';

interface FollowTheMoneyViewProps {
  onOpenBrowser: (url: string) => void;
  onSendToAi: (item: AiContextItem) => void;
  onOpenSettingsIntel: () => void;
  onNotice: (kind: 'info' | 'warn' | 'error', text: string) => void;
}

type SubView = 'watchlist' | 'map';
type DrawerTab = 'receipts' | 'brief';

interface EntityFormState {
  id?: string;
  name: string;
  category: IntelCategory;
  ticker: string;
  cik: string;
  ein: string;
  lei: string;
  tags: string;
  notes: string;
}

const EMPTY_FORM: EntityFormState = {
  name: '',
  category: 'defense_tech',
  ticker: '',
  cik: '',
  ein: '',
  lei: '',
  tags: '',
  notes: '',
};

function getFallbackBrowserUrl(entity: WatchlistEntity): string {
  const firstSafe = entity.receipts.find((r) => isSafeExternalUrl(r.url));
  if (firstSafe) return firstSafe.url;
  if (entity.cik) {
    const padded = entity.cik.replace(/\D/g, '').padStart(10, '0');
    return `https://www.sec.gov/edgar/browse/?CIK=${encodeURIComponent(padded)}`;
  }
  if (entity.ein) {
    const digits = entity.ein.replace(/\D/g, '');
    return `https://projects.propublica.org/nonprofits/organizations/${encodeURIComponent(digits)}`;
  }
  if (entity.lei) {
    return `https://search.gleif.org/#/record/${encodeURIComponent(entity.lei)}`;
  }
  return `https://www.sec.gov/edgar/search/#/q=${encodeURIComponent(entity.name)}`;
}

// Safe inline markdown formatting (bold + validated http/https links only; zero raw HTML injection)
function renderInlineMarkdown(text: string): ReactNode[] {
  const nodes: ReactNode[] = [];
  const pattern = /(\*\*[^*]+\*\*|\[[^\]]+\]\((https?:\/\/[^\s)]+)\))/g;
  let lastIndex = 0;
  let match: RegExpExecArray | null;
  let key = 0;

  while ((match = pattern.exec(text)) !== null) {
    if (match.index > lastIndex) {
      nodes.push(text.slice(lastIndex, match.index));
    }
    const token = match[0];
    if (token.startsWith('**') && token.endsWith('**')) {
      nodes.push(
        <strong key={`b-${key++}`} className="font-semibold text-slate-100">
          {token.slice(2, -2)}
        </strong>
      );
    } else {
      const linkMatch = token.match(/^\[([^\]]+)\]\((https?:\/\/[^\s)]+)\)$/);
      if (linkMatch && isSafeExternalUrl(linkMatch[2])) {
        nodes.push(
          <a
            key={`a-${key++}`}
            href={linkMatch[2]}
            target="_blank"
            rel="noopener noreferrer"
            className="text-cyan-300 underline decoration-cyan-500/50 hover:text-cyan-200 break-all"
          >
            {linkMatch[1]}
          </a>
        );
      } else {
        nodes.push(token);
      }
    }
    lastIndex = pattern.lastIndex;
  }

  if (lastIndex < text.length) {
    nodes.push(text.slice(lastIndex));
  }
  return nodes;
}

function SafeBriefMarkdown({ content }: { content: string }) {
  const lines = content.replace(/\r\n/g, '\n').split('\n');
  const blocks: ReactNode[] = [];
  let i = 0;

  while (i < lines.length) {
    const line = lines[i];
    const trimmed = line.trim();

    if (!trimmed) {
      i++;
      continue;
    }

    // Markdown table block
    if (trimmed.includes('|') && i + 1 < lines.length && /^\|?[\s:-]+\|[\s|:-]+\|?$/.test(lines[i + 1].trim())) {
      const parseRow = (row: string) =>
        row
          .trim()
          .replace(/^\|/, '')
          .replace(/\|$/, '')
          .split('|')
          .map((c) => c.trim());

      const headers = parseRow(trimmed);
      i += 2;
      const bodyRows: string[][] = [];
      while (i < lines.length && lines[i].trim().includes('|')) {
        bodyRows.push(parseRow(lines[i]));
        i++;
      }

      blocks.push(
        <div key={`tbl-${i}`} className="overflow-x-auto rounded-md border border-slate-800 bg-[#080B10]">
          <table className="w-full text-left border-collapse text-xs">
            <thead>
              <tr className="border-b border-slate-800 bg-[#0F141D]">
                {headers.map((h, hIdx) => (
                  <th
                    key={hIdx}
                    className="px-2.5 py-2 font-mono-tabular text-[10px] uppercase tracking-wider text-slate-400 whitespace-nowrap"
                  >
                    {h}
                  </th>
                ))}
              </tr>
            </thead>
            <tbody className="divide-y divide-slate-800/70">
              {bodyRows.map((row, rIdx) => (
                <tr key={rIdx} className="hover:bg-slate-800/30">
                  {row.map((cell, cIdx) => (
                    <td key={cIdx} className="px-2.5 py-2 text-slate-200 align-top">
                      {renderInlineMarkdown(cell)}
                    </td>
                  ))}
                </tr>
              ))}
            </tbody>
          </table>
        </div>
      );
      continue;
    }

    // Headings
    if (/^###\s+/.test(trimmed)) {
      blocks.push(
        <h4 key={`h3-${i}`} className="pt-2 text-sm font-semibold text-amber-300 tracking-wide">
          {renderInlineMarkdown(trimmed.replace(/^###\s+/, ''))}
        </h4>
      );
      i++;
      continue;
    }
    if (/^##?\s+/.test(trimmed)) {
      blocks.push(
        <h3
          key={`h2-${i}`}
          className="pt-3 pb-1 border-b border-slate-800/90 font-display text-lg font-semibold text-slate-100"
        >
          {renderInlineMarkdown(trimmed.replace(/^##?\s+/, ''))}
        </h3>
      );
      i++;
      continue;
    }

    // Bullet list
    if (/^[-*]\s+/.test(trimmed)) {
      const items: string[] = [];
      while (i < lines.length && /^[-*]\s+/.test(lines[i].trim())) {
        items.push(lines[i].trim().replace(/^[-*]\s+/, ''));
        i++;
      }
      blocks.push(
        <ul key={`ul-${i}`} className="list-disc pl-5 space-y-1 text-xs leading-relaxed text-slate-300">
          {items.map((item, idx) => (
            <li key={idx}>{renderInlineMarkdown(item)}</li>
          ))}
        </ul>
      );
      continue;
    }

    // Numbered list
    if (/^\d+\.\s+/.test(trimmed)) {
      const items: string[] = [];
      while (i < lines.length && /^\d+\.\s+/.test(lines[i].trim())) {
        items.push(lines[i].trim().replace(/^\d+\.\s+/, ''));
        i++;
      }
      blocks.push(
        <ol key={`ol-${i}`} className="list-decimal pl-5 space-y-1 text-xs leading-relaxed text-slate-300">
          {items.map((item, idx) => (
            <li key={idx}>{renderInlineMarkdown(item)}</li>
          ))}
        </ol>
      );
      continue;
    }

    blocks.push(
      <p key={`p-${i}`} className="text-xs leading-relaxed text-slate-300">
        {renderInlineMarkdown(trimmed)}
      </p>
    );
    i++;
  }

  return <div className="space-y-2.5">{blocks}</div>;
}

export function FollowTheMoneyView({
  onOpenBrowser,
  onSendToAi,
  onOpenSettingsIntel,
  onNotice,
}: FollowTheMoneyViewProps) {
  const [subView, setSubView] = useState<SubView>('watchlist');
  const [entities, setEntities] = useState<WatchlistEntity[]>([]);
  const [mapNodes, setMapNodes] = useState<MoneyMapNode[]>([]);
  const [mapEdges, setMapEdges] = useState<MoneyMapEdge[]>([]);
  const [loading, setLoading] = useState(true);
  const [search, setSearch] = useState('');
  const [categoryFilter, setCategoryFilter] = useState<'all' | IntelCategory>('all');
  const [busyEntityId, setBusyEntityId] = useState<string | null>(null);
  const [briefBusyId, setBriefBusyId] = useState<string | null>(null);

  // Dossier & AI Brief Drawer
  const [activeEntityId, setActiveEntityId] = useState<string | null>(null);
  const [drawerTab, setDrawerTab] = useState<DrawerTab>('receipts');
  const [sourceStatusesById, setSourceStatusesById] = useState<Record<string, IntelSourceStatus[]>>({});

  // Add / Edit Entity Modal
  const [modalOpen, setModalOpen] = useState(false);
  const [form, setForm] = useState<EntityFormState>(EMPTY_FORM);
  const [savingForm, setSavingForm] = useState(false);

  const activeEntity = useMemo(
    () => entities.find((e) => e.id === activeEntityId) || null,
    [entities, activeEntityId]
  );

  const loadAll = useCallback(async () => {
    setLoading(true);
    try {
      const [wlRes, mapRes] = await Promise.all([
        fetch('/api/intel/watchlist'),
        fetch('/api/intel/map'),
      ]);
      if (!wlRes.ok) throw new Error('Failed to load entity watchlist.');
      const wlData = await wlRes.json();
      setEntities(Array.isArray(wlData.entities) ? wlData.entities : []);
      if (mapRes.ok) {
        const mapData = await mapRes.json();
        setMapNodes(Array.isArray(mapData.nodes) ? mapData.nodes : []);
        setMapEdges(Array.isArray(mapData.edges) ? mapData.edges : []);
      }
    } catch (err) {
      onNotice('error', err instanceof Error ? err.message : 'Unable to load Follow the Money data.');
    } finally {
      setLoading(false);
    }
  }, [onNotice]);

  useEffect(() => {
    void loadAll();
  }, [loadAll]);

  const refreshMap = useCallback(async () => {
    try {
      const res = await fetch('/api/intel/map');
      if (!res.ok) return;
      const data = await res.json();
      setMapNodes(Array.isArray(data.nodes) ? data.nodes : []);
      setMapEdges(Array.isArray(data.edges) ? data.edges : []);
    } catch {
      // Ignore silent map refresh errors
    }
  }, []);

  const filteredEntities = useMemo(() => {
    const q = search.trim().toLowerCase();
    return entities.filter((e) => {
      if (categoryFilter !== 'all' && e.category !== categoryFilter) return false;
      if (!q) return true;
      return (
        e.name.toLowerCase().includes(q) ||
        (e.ticker || '').toLowerCase().includes(q) ||
        (e.cik || '').toLowerCase().includes(q) ||
        (e.ein || '').toLowerCase().includes(q) ||
        (e.lei || '').toLowerCase().includes(q) ||
        e.notes.toLowerCase().includes(q) ||
        e.tags.some((t) => t.toLowerCase().includes(q))
      );
    });
  }, [entities, search, categoryFilter]);

  const categoryCounts = useMemo(() => {
    const counts: Record<string, number> = { all: entities.length };
    for (const e of entities) {
      counts[e.category] = (counts[e.category] || 0) + 1;
    }
    return counts;
  }, [entities]);

  const handlePullDossier = useCallback(
    async (entity: WatchlistEntity, force = false) => {
      setBusyEntityId(entity.id);
      try {
        const res = await fetch('/api/intel/dossier', {
          method: 'POST',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify({
            entityId: entity.id,
            entityName: entity.name,
            cik: entity.cik || undefined,
            ein: entity.ein || undefined,
            force,
          }),
        });
        const data = (await res.json()) as IntelDossierResult & { error?: string };
        if (!res.ok) {
          onNotice('error', data.error || `Failed to pull receipts for ${entity.name}.`);
          return;
        }
        setSourceStatusesById((prev) => ({ ...prev, [entity.id]: data.sources || [] }));
        if (data.updatedEntity) {
          setEntities((prev) => prev.map((e) => (e.id === entity.id ? data.updatedEntity! : e)));
        } else {
          await loadAll();
        }
        await refreshMap();
        setActiveEntityId(entity.id);
        setDrawerTab('receipts');

        const okSources = (data.sources || []).filter((s) => s.ok).length;
        const totalSources = (data.sources || []).length;
        const revNote =
          data.totals.revolvingDoorCount > 0
            ? ` · ${data.totals.revolvingDoorCount} revolving-door flag(s)`
            : '';
        onNotice(
          okSources === 0 ? 'warn' : 'info',
          `${entity.name}: ${data.receipts.length} receipt(s) from ${okSources}/${totalSources} sources${revNote}.`
        );
      } catch (err) {
        onNotice('error', err instanceof Error ? err.message : 'Primary-source dossier lookup failed.');
      } finally {
        setBusyEntityId(null);
      }
    },
    [loadAll, onNotice, refreshMap]
  );

  const handleGenerateBrief = useCallback(
    async (entity: WatchlistEntity) => {
      setBriefBusyId(entity.id);
      setActiveEntityId(entity.id);
      setDrawerTab('brief');
      try {
        const res = await fetch('/api/intel/brief', {
          method: 'POST',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify({
            entityId: entity.id,
            entityName: entity.name,
            receipts: entity.receipts,
            notes: entity.notes,
          }),
        });
        const data = await res.json();
        if (!res.ok) {
          onNotice('error', data.error || 'AI brief generation failed.');
          return;
        }
        if (data.updatedEntity) {
          setEntities((prev) => prev.map((e) => (e.id === entity.id ? data.updatedEntity : e)));
        } else {
          setEntities((prev) =>
            prev.map((e) =>
              e.id === entity.id
                ? { ...e, aiBrief: data.brief, aiBriefUpdatedAt: data.updatedAt }
                : e
            )
          );
        }
        onNotice('info', `Follow the Money brief ready for ${entity.name}.`);
      } catch (err) {
        onNotice('error', err instanceof Error ? err.message : 'AI brief request failed.');
      } finally {
        setBriefBusyId(null);
      }
    },
    [onNotice]
  );

  const handleOpenAddModal = () => {
    setForm(EMPTY_FORM);
    setModalOpen(true);
  };

  const handleOpenEditModal = (entity: WatchlistEntity) => {
    setForm({
      id: entity.id,
      name: entity.name,
      category: entity.category,
      ticker: entity.ticker || '',
      cik: entity.cik || '',
      ein: entity.ein || '',
      lei: entity.lei || '',
      tags: entity.tags.join(', '),
      notes: entity.notes || '',
    });
    setModalOpen(true);
  };

  const handleSaveForm = async (ev: React.FormEvent) => {
    ev.preventDefault();
    const trimmedName = form.name.trim();
    if (!trimmedName) {
      onNotice('warn', 'Entity name is required.');
      return;
    }
    setSavingForm(true);
    try {
      const payload = {
        name: trimmedName,
        category: form.category,
        ticker: form.ticker.trim(),
        cik: form.cik.trim(),
        ein: form.ein.trim(),
        lei: form.lei.trim(),
        tags: form.tags
          .split(',')
          .map((t) => t.trim())
          .filter(Boolean),
        notes: form.notes.trim(),
      };
      const isEdit = Boolean(form.id);
      const res = await fetch(
        isEdit ? `/api/intel/watchlist/${encodeURIComponent(form.id!)}` : '/api/intel/watchlist',
        {
          method: isEdit ? 'PATCH' : 'POST',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify(payload),
        }
      );
      const data = await res.json();
      if (!res.ok) {
        onNotice('error', data.error || 'Could not save entity.');
        return;
      }
      if (Array.isArray(data.entities)) setEntities(data.entities);
      await refreshMap();
      setModalOpen(false);
      onNotice('info', isEdit ? `Updated "${trimmedName}".` : `Added "${trimmedName}" to watchlist.`);
    } catch (err) {
      onNotice('error', err instanceof Error ? err.message : 'Save failed.');
    } finally {
      setSavingForm(false);
    }
  };

  const handleDeleteEntity = async (entity: WatchlistEntity) => {
    try {
      const res = await fetch(`/api/intel/watchlist/${encodeURIComponent(entity.id)}`, {
        method: 'DELETE',
      });
      const data = await res.json();
      if (!res.ok) {
        onNotice('error', data.error || 'Could not remove entity.');
        return;
      }
      if (Array.isArray(data.entities)) setEntities(data.entities);
      if (activeEntityId === entity.id) setActiveEntityId(null);
      await refreshMap();
      onNotice('info', `Removed "${entity.name}" from watchlist.`);
    } catch (err) {
      onNotice('error', err instanceof Error ? err.message : 'Delete failed.');
    }
  };

  const groupedReceipts = useMemo(() => {
    if (!activeEntity) return [] as Array<{ source: IntelSourceName; items: IntelReceipt[] }>;
    const map = new Map<IntelSourceName, IntelReceipt[]>();
    for (const r of activeEntity.receipts) {
      const arr = map.get(r.source) || [];
      arr.push(r);
      map.set(r.source, arr);
    }
    return Array.from(map.entries()).map(([source, items]) => ({ source, items }));
  }, [activeEntity]);

  const activeStatuses = activeEntity ? sourceStatusesById[activeEntity.id] || [] : [];

  return (
    <div className="h-full w-full flex flex-col overflow-hidden bg-[#090B0E]">
      {/* Compact Module Header */}
      <div className="shrink-0 border-b border-slate-800/90 bg-[#0C0F14]/95 px-3 sm:px-5 py-2.5 flex flex-wrap items-center justify-between gap-2.5">
        <div className="flex items-center gap-3 min-w-0">
          <div className="min-w-0">
            <div className="flex items-baseline gap-2">
              <h1 className="font-display text-xl sm:text-2xl font-bold tracking-wide text-slate-100 whitespace-nowrap">
                Follow the Money
              </h1>
              <span className="font-mono-tabular text-[11px] text-slate-400 whitespace-nowrap hidden sm:inline">
                {entities.length} entities · {mapEdges.length} links
              </span>
            </div>
          </div>

          {/* Sub-view switcher */}
          <div className="flex items-center rounded-md border border-slate-800 bg-[#080B10] p-0.5 shrink-0">
            <button
              type="button"
              onClick={() => setSubView('watchlist')}
              className={`min-h-[34px] px-2.5 sm:px-3 rounded text-xs font-medium inline-flex items-center gap-1.5 transition-colors whitespace-nowrap ${
                subView === 'watchlist'
                  ? 'bg-amber-500 text-slate-950 font-semibold'
                  : 'text-slate-300 hover:text-slate-100'
              }`}
            >
              <Users className="w-3.5 h-3.5" />
              <span>Watchlist</span>
            </button>
            <button
              type="button"
              onClick={() => setSubView('map')}
              className={`min-h-[34px] px-2.5 sm:px-3 rounded text-xs font-medium inline-flex items-center gap-1.5 transition-colors whitespace-nowrap ${
                subView === 'map'
                  ? 'bg-cyan-500 text-slate-950 font-semibold'
                  : 'text-slate-300 hover:text-slate-100'
              }`}
            >
              <Network className="w-3.5 h-3.5" />
              <span>Money Map</span>
            </button>
          </div>
        </div>

        <div className="flex items-center gap-1.5 sm:gap-2">
          <button
            type="button"
            onClick={onOpenSettingsIntel}
            className="min-h-[38px] px-2.5 sm:px-3 rounded-md border border-slate-700 hover:border-cyan-400 bg-[#0D1117] text-xs text-slate-200 inline-flex items-center gap-1.5 whitespace-nowrap"
            title="Configure OpenFEC, LittleSis, SEC User-Agent & cache"
          >
            <Settings className="w-3.5 h-3.5 text-cyan-400" />
            <span className="hidden sm:inline">Intel APIs</span>
          </button>
          <button
            type="button"
            onClick={() => void loadAll()}
            className="min-h-[38px] min-w-[38px] rounded-md border border-slate-700 hover:border-slate-500 bg-[#0D1117] text-slate-300 inline-flex items-center justify-center"
            aria-label="Refresh watchlist and map"
          >
            <RefreshCw className={`w-3.5 h-3.5 ${loading ? 'animate-spin text-amber-400' : ''}`} />
          </button>
          <button
            type="button"
            onClick={handleOpenAddModal}
            className="min-h-[38px] px-3 rounded-md bg-amber-500 hover:bg-amber-400 text-xs font-semibold text-slate-950 inline-flex items-center gap-1.5 whitespace-nowrap"
          >
            <Plus className="w-3.5 h-3.5" />
            <span>Add Entity</span>
          </button>
        </div>
      </div>

      {/* Main Content */}
      {subView === 'map' ? (
        <div className="flex-1 min-h-0 overflow-hidden">
          <MoneyMapView
            nodes={mapNodes}
            edges={mapEdges}
            watchlist={entities}
            busyEntityId={busyEntityId}
            onPullDossier={(entity) => handlePullDossier(entity, false)}
            onGenerateBrief={handleGenerateBrief}
            onOpenBrowser={onOpenBrowser}
            onOpenEntityDossier={(entity) => {
              setActiveEntityId(entity.id);
              setDrawerTab('receipts');
            }}
            onMapUpdated={({ nodes, edges }) => {
              setMapNodes(nodes);
              setMapEdges(edges);
            }}
            onNotice={onNotice}
          />
        </div>
      ) : (
        <div className="flex-1 min-h-0 overflow-y-auto px-3 sm:px-5 py-4 space-y-4">
          {/* Search + Category Filter Strip */}
          <div className="space-y-2.5">
            <div className="relative max-w-xl">
              <Search className="w-4 h-4 text-slate-500 absolute left-3 top-1/2 -translate-y-1/2 pointer-events-none" />
              <input
                type="search"
                value={search}
                onChange={(e) => setSearch(e.target.value)}
                placeholder="Search entity, ticker, CIK, EIN, LEI, or tag..."
                className="w-full min-h-[42px] pl-9 pr-3 rounded-md border border-slate-800 bg-[#0D1117] text-sm text-slate-100 placeholder:text-slate-500 focus:outline-none focus:border-amber-400"
              />
            </div>

            <div className="flex items-center gap-1.5 overflow-x-auto no-scrollbar pb-1">
              <button
                type="button"
                onClick={() => setCategoryFilter('all')}
                className={`min-h-[34px] px-3 rounded-md border text-xs whitespace-nowrap shrink-0 transition-colors ${
                  categoryFilter === 'all'
                    ? 'border-amber-400/80 bg-amber-500/15 text-amber-200 font-semibold'
                    : 'border-slate-800 bg-[#0D1117] text-slate-400 hover:text-slate-200'
                }`}
              >
                All ({categoryCounts.all || 0})
              </button>
              {WATCHLIST_CATEGORIES.filter((cat) => (categoryCounts[cat] || 0) > 0).map((cat) => {
                const meta = CATEGORY_META[cat];
                const active = categoryFilter === cat;
                return (
                  <button
                    key={cat}
                    type="button"
                    onClick={() => setCategoryFilter(cat)}
                    className={`min-h-[34px] px-3 rounded-md border text-xs whitespace-nowrap shrink-0 inline-flex items-center gap-1.5 transition-colors ${
                      active
                        ? 'border-cyan-400/70 bg-cyan-500/15 text-cyan-100 font-semibold'
                        : 'border-slate-800 bg-[#0D1117] text-slate-400 hover:text-slate-200'
                    }`}
                  >
                    <span className={`w-2 h-2 rounded-full ${meta.dotClass}`} />
                    <span>{meta.label}</span>
                    <span className="font-mono-tabular text-[11px] opacity-75">
                      {categoryCounts[cat]}
                    </span>
                  </button>
                );
              })}
            </div>
          </div>

          {/* Watchlist Card Grid */}
          {loading ? (
            <div className="py-16 text-center text-sm font-mono-tabular text-slate-400">
              Loading watchlist &amp; primary-source registry index...
            </div>
          ) : filteredEntities.length === 0 ? (
            <div className="py-16 text-center space-y-2 rounded-lg border border-dashed border-slate-800 bg-[#0C0F14]/50">
              <p className="text-sm text-slate-300">No watchlist entities match your filter.</p>
              <button
                type="button"
                onClick={() => {
                  setSearch('');
                  setCategoryFilter('all');
                }}
                className="text-xs text-cyan-300 hover:underline"
              >
                Clear filters
              </button>
            </div>
          ) : (
            <div className="grid grid-cols-1 md:grid-cols-2 xl:grid-cols-3 gap-3 pb-6">
              {filteredEntities.map((entity) => {
                const cat = CATEGORY_META[entity.category] || CATEGORY_META.other;
                const isBusy = busyEntityId === entity.id;
                const isBriefBusy = briefBusyId === entity.id;
                const revCount = entity.revolvingDoorCount || 0;
                return (
                  <article
                    key={entity.id}
                    className="rounded-lg border border-slate-800/90 bg-[#0D1117]/90 hover:border-slate-700 transition-colors p-3.5 flex flex-col gap-3"
                  >
                    {/* Top Row */}
                    <div className="flex items-start justify-between gap-2">
                      <div className="min-w-0 flex-1 space-y-1">
                        <div className="flex items-center gap-1.5 flex-wrap">
                          <span
                            className={`inline-flex items-center gap-1 px-2 py-0.5 rounded border text-[10px] font-medium ${cat.badgeClass}`}
                          >
                            <span className={`w-1.5 h-1.5 rounded-full ${cat.dotClass}`} />
                            {cat.short}
                          </span>
                          {entity.ticker && (
                            <span className="font-mono-tabular text-[10px] text-amber-300 border border-amber-500/30 bg-amber-500/10 px-1.5 py-0.5 rounded">
                              {entity.ticker}
                            </span>
                          )}
                          {revCount > 0 && (
                            <span className="inline-flex items-center gap-1 font-mono-tabular text-[10px] text-red-300 border border-red-500/40 bg-red-500/15 px-1.5 py-0.5 rounded">
                              <AlertTriangle className="w-2.5 h-2.5" />
                              {revCount} Rev. Door
                            </span>
                          )}
                        </div>
                        <button
                          type="button"
                          onClick={() => {
                            setActiveEntityId(entity.id);
                            setDrawerTab('receipts');
                          }}
                          className="text-left font-display text-lg font-semibold leading-tight text-slate-100 hover:text-amber-300 transition-colors inline-flex items-center gap-1 group"
                        >
                          <span className="truncate">{entity.name}</span>
                          <ChevronRight className="w-4 h-4 text-slate-600 group-hover:text-amber-300 shrink-0" />
                        </button>
                      </div>

                      <div className="flex items-center gap-0.5 shrink-0">
                        <button
                          type="button"
                          onClick={() => handleOpenEditModal(entity)}
                          className="min-h-[36px] min-w-[36px] rounded hover:bg-slate-800 text-slate-400 hover:text-slate-100 inline-flex items-center justify-center"
                          aria-label={`Edit ${entity.name}`}
                        >
                          <Pencil className="w-3.5 h-3.5" />
                        </button>
                        <button
                          type="button"
                          onClick={() => void handleDeleteEntity(entity)}
                          className="min-h-[36px] min-w-[36px] rounded hover:bg-red-950/60 text-slate-400 hover:text-red-300 inline-flex items-center justify-center"
                          aria-label={`Delete ${entity.name}`}
                        >
                          <Trash2 className="w-3.5 h-3.5" />
                        </button>
                      </div>
                    </div>

                    {/* Identifiers */}
                    <div className="flex flex-wrap gap-x-3 gap-y-1 font-mono-tabular text-[11px] text-slate-400">
                      {entity.cik && <span>CIK {entity.cik}</span>}
                      {entity.ein && <span>EIN {entity.ein}</span>}
                      {entity.lei && <span className="truncate max-w-[180px]">LEI {entity.lei}</span>}
                      <span>{entity.receiptCount} receipts</span>
                      {entity.lastPulledAt && (
                        <span className="text-slate-500">
                          pulled {entity.lastPulledAt.slice(0, 10)}
                        </span>
                      )}
                    </div>

                    {/* Dollar KPI Row */}
                    <div className="grid grid-cols-3 gap-1.5 rounded border border-slate-800/80 bg-[#080B10] px-2.5 py-2 text-center">
                      <div>
                        <div className="text-[10px] uppercase tracking-wider text-slate-500">Contracts</div>
                        <div className="font-mono-tabular text-xs font-semibold text-emerald-300">
                          {formatUsdCompact(entity.totalContractsUsd)}
                        </div>
                      </div>
                      <div className="border-x border-slate-800/80">
                        <div className="text-[10px] uppercase tracking-wider text-slate-500">Lobbying</div>
                        <div className="font-mono-tabular text-xs font-semibold text-pink-300">
                          {formatUsdCompact(entity.totalLobbyingUsd)}
                        </div>
                      </div>
                      <div>
                        <div className="text-[10px] uppercase tracking-wider text-slate-500">
                          {entity.totalGrantsOrRevUsd && !entity.totalPacUsd ? '990 Rev' : 'PAC $'}
                        </div>
                        <div className="font-mono-tabular text-xs font-semibold text-cyan-300">
                          {entity.totalGrantsOrRevUsd && !entity.totalPacUsd
                            ? formatUsdCompact(entity.totalGrantsOrRevUsd)
                            : formatUsdCompact(entity.totalPacUsd)}
                        </div>
                      </div>
                    </div>

                    {/* Tags / Notes */}
                    {entity.notes && (
                      <p className="text-xs text-slate-400 line-clamp-2 leading-relaxed">
                        {entity.notes}
                      </p>
                    )}
                    {entity.tags.length > 0 && (
                      <div className="flex flex-wrap gap-1">
                        {entity.tags.slice(0, 4).map((tag) => (
                          <span
                            key={tag}
                            className="text-[10px] font-mono-tabular text-slate-400 bg-slate-800/60 px-1.5 py-0.5 rounded"
                          >
                            #{tag}
                          </span>
                        ))}
                      </div>
                    )}

                    {/* Action Bar */}
                    <div className="mt-auto pt-1 grid grid-cols-3 gap-1.5">
                      <button
                        type="button"
                        disabled={isBusy}
                        onClick={() => void handlePullDossier(entity, false)}
                        className="min-h-[38px] px-2 rounded bg-amber-500/15 hover:bg-amber-500/25 border border-amber-500/40 text-[11px] font-semibold text-amber-200 inline-flex items-center justify-center gap-1 disabled:opacity-50"
                      >
                        <RefreshCw className={`w-3.5 h-3.5 shrink-0 ${isBusy ? 'animate-spin' : ''}`} />
                        <span className="truncate">{isBusy ? 'Pulling...' : 'Receipts'}</span>
                      </button>
                      <button
                        type="button"
                        disabled={isBriefBusy}
                        onClick={() => {
                          if (entity.aiBrief) {
                            setActiveEntityId(entity.id);
                            setDrawerTab('brief');
                          } else {
                            void handleGenerateBrief(entity);
                          }
                        }}
                        className="min-h-[38px] px-2 rounded bg-cyan-500/10 hover:bg-cyan-500/20 border border-cyan-500/35 text-[11px] font-semibold text-cyan-200 inline-flex items-center justify-center gap-1 disabled:opacity-50"
                      >
                        <Sparkles className={`w-3.5 h-3.5 shrink-0 ${isBriefBusy ? 'animate-pulse' : ''}`} />
                        <span className="truncate">{entity.aiBrief ? 'View Brief' : 'AI Brief'}</span>
                      </button>
                      <button
                        type="button"
                        onClick={() => onOpenBrowser(getFallbackBrowserUrl(entity))}
                        className="min-h-[38px] px-2 rounded bg-slate-800/70 hover:bg-slate-700/70 border border-slate-700 text-[11px] font-medium text-slate-200 inline-flex items-center justify-center gap-1"
                        title="Open source filing inside Ultraviolet Browser drawer"
                      >
                        <Globe className="w-3.5 h-3.5 text-cyan-400 shrink-0" />
                        <span className="truncate">Browse</span>
                      </button>
                    </div>
                  </article>
                );
              })}
            </div>
          )}
        </div>
      )}

      {/* Dossier & AI Brief Drawer */}
      {activeEntity && (
        <div className="fixed inset-0 z-40 flex justify-end">
          <div
            className="absolute inset-0 bg-black/65 backdrop-blur-xs"
            onClick={() => setActiveEntityId(null)}
          />
          <aside className="relative z-10 w-full md:w-[560px] h-full bg-[#0C0F14] border-l border-slate-800 flex flex-col shadow-2xl">
            {/* Drawer Header */}
            <div className="shrink-0 px-4 py-3 border-b border-slate-800 flex items-start justify-between gap-3">
              <div className="min-w-0">
                <div className="flex items-center gap-2 flex-wrap">
                  <span
                    className={`inline-flex items-center gap-1 px-2 py-0.5 rounded border text-[10px] font-medium ${
                      (CATEGORY_META[activeEntity.category] || CATEGORY_META.other).badgeClass
                    }`}
                  >
                    {(CATEGORY_META[activeEntity.category] || CATEGORY_META.other).label}
                  </span>
                  {activeEntity.ticker && (
                    <span className="font-mono-tabular text-[10px] text-amber-300">
                      {activeEntity.ticker}
                    </span>
                  )}
                </div>
                <h2 className="font-display text-2xl font-bold text-slate-100 leading-tight mt-0.5 truncate">
                  {activeEntity.name}
                </h2>
                <div className="flex flex-wrap gap-x-3 font-mono-tabular text-[11px] text-slate-400 mt-0.5">
                  {activeEntity.cik && <span>CIK {activeEntity.cik}</span>}
                  {activeEntity.ein && <span>EIN {activeEntity.ein}</span>}
                  {activeEntity.lei && <span>LEI {activeEntity.lei}</span>}
                </div>
              </div>
              <button
                type="button"
                onClick={() => setActiveEntityId(null)}
                className="min-h-[40px] min-w-[40px] rounded-md hover:bg-slate-800 text-slate-400 hover:text-slate-100 inline-flex items-center justify-center shrink-0"
                aria-label="Close dossier drawer"
              >
                <X className="w-5 h-5" />
              </button>
            </div>

            {/* Drawer Actions */}
            <div className="shrink-0 px-4 py-2 border-b border-slate-800/80 bg-[#090B0E] flex flex-wrap items-center justify-between gap-2">
              <div className="flex items-center gap-1">
                <button
                  type="button"
                  onClick={() => setDrawerTab('receipts')}
                  className={`min-h-[34px] px-3 rounded text-xs font-medium inline-flex items-center gap-1.5 ${
                    drawerTab === 'receipts'
                      ? 'bg-slate-800 text-amber-300'
                      : 'text-slate-400 hover:text-slate-200'
                  }`}
                >
                  <FileText className="w-3.5 h-3.5" />
                  <span>Receipts ({activeEntity.receiptCount})</span>
                </button>
                <button
                  type="button"
                  onClick={() => setDrawerTab('brief')}
                  className={`min-h-[34px] px-3 rounded text-xs font-medium inline-flex items-center gap-1.5 ${
                    drawerTab === 'brief'
                      ? 'bg-slate-800 text-cyan-300'
                      : 'text-slate-400 hover:text-slate-200'
                  }`}
                >
                  <Sparkles className="w-3.5 h-3.5" />
                  <span>AI Brief</span>
                </button>
              </div>

              <div className="flex items-center gap-1.5">
                <button
                  type="button"
                  disabled={busyEntityId === activeEntity.id}
                  onClick={() => void handlePullDossier(activeEntity, true)}
                  className="min-h-[34px] px-2.5 rounded border border-amber-500/40 bg-amber-500/10 hover:bg-amber-500/20 text-[11px] font-semibold text-amber-200 inline-flex items-center gap-1 disabled:opacity-50"
                >
                  <RefreshCw
                    className={`w-3 h-3 ${busyEntityId === activeEntity.id ? 'animate-spin' : ''}`}
                  />
                  <span>Force Pull</span>
                </button>
                <button
                  type="button"
                  onClick={() => onOpenBrowser(getFallbackBrowserUrl(activeEntity))}
                  className="min-h-[34px] px-2.5 rounded border border-slate-700 hover:border-cyan-400 text-[11px] text-slate-200 inline-flex items-center gap-1"
                >
                  <Globe className="w-3 h-3 text-cyan-400" />
                  <span>Browser</span>
                </button>
              </div>
            </div>

            {/* Drawer Body */}
            <div className="flex-1 min-h-0 overflow-y-auto p-4 space-y-4">
              {drawerTab === 'receipts' ? (
                <>
                  {/* Source Health Summary (when pulled this session) */}
                  {activeStatuses.length > 0 && (
                    <div className="grid grid-cols-2 sm:grid-cols-3 gap-1.5">
                      {activeStatuses.map((st) => (
                        <div
                          key={st.source}
                          className={`rounded border px-2 py-1.5 text-[11px] flex items-center justify-between gap-1 ${
                            st.ok
                              ? 'border-emerald-500/30 bg-emerald-950/20 text-emerald-200'
                              : 'border-red-500/30 bg-red-950/25 text-red-200'
                          }`}
                          title={st.error || st.note || ''}
                        >
                          <span className="inline-flex items-center gap-1 truncate font-medium">
                            {st.ok ? (
                              st.cached ? (
                                <Clock className="w-3 h-3 text-cyan-300 shrink-0" />
                              ) : (
                                <CheckCircle2 className="w-3 h-3 text-emerald-400 shrink-0" />
                              )
                            ) : (
                              <AlertTriangle className="w-3 h-3 text-red-400 shrink-0" />
                            )}
                            {SOURCE_META[st.source]?.short || st.source}
                          </span>
                          <span className="font-mono-tabular text-[10px] opacity-80">
                            {st.ok ? st.count : 'err'}
                          </span>
                        </div>
                      ))}
                    </div>
                  )}

                  {groupedReceipts.length === 0 ? (
                    <div className="py-12 text-center space-y-3 rounded-lg border border-dashed border-slate-800 bg-[#080B10]">
                      <p className="text-sm text-slate-300">No live primary-source receipts pulled yet.</p>
                      <p className="text-xs text-slate-500 max-w-sm mx-auto">
                        Queries SEC EDGAR, USAspending, ProPublica 990, LittleSis, GLEIF, Senate LDA
                        (revolving door), and OpenFEC concurrently.
                      </p>
                      <button
                        type="button"
                        disabled={busyEntityId === activeEntity.id}
                        onClick={() => void handlePullDossier(activeEntity, false)}
                        className="min-h-[40px] px-4 rounded-md bg-amber-500 hover:bg-amber-400 text-xs font-semibold text-slate-950 inline-flex items-center gap-1.5 disabled:opacity-50"
                      >
                        <RefreshCw
                          className={`w-3.5 h-3.5 ${busyEntityId === activeEntity.id ? 'animate-spin' : ''}`}
                        />
                        <span>Pull Live Receipts</span>
                      </button>
                    </div>
                  ) : (
                    groupedReceipts.map(({ source, items }) => (
                      <section key={source} className="space-y-2">
                        <div className="flex items-center justify-between border-b border-slate-800 pb-1">
                          <h3 className="font-mono-tabular text-[11px] uppercase tracking-wider text-cyan-300 font-semibold">
                            {SOURCE_META[source]?.label || source}
                          </h3>
                          <span className="font-mono-tabular text-[11px] text-slate-500">
                            {items.length} record{items.length === 1 ? '' : 's'}
                          </span>
                        </div>

                        <div className="space-y-2">
                          {items.map((r) => (
                            <div
                              key={r.id}
                              className={`rounded-md border p-3 space-y-1.5 ${
                                r.revolvingDoor
                                  ? 'border-red-500/50 bg-red-950/15'
                                  : 'border-slate-800 bg-[#080B10]'
                              }`}
                            >
                              <div className="flex items-start justify-between gap-2">
                                <div className="text-xs font-semibold text-slate-100 leading-snug">
                                  {r.title}
                                </div>
                                {typeof r.amountUsd === 'number' && r.amountUsd !== 0 && (
                                  <span className="font-mono-tabular text-xs font-semibold text-emerald-300 whitespace-nowrap shrink-0">
                                    {formatUsdExact(r.amountUsd)}
                                  </span>
                                )}
                              </div>

                              <div className="flex flex-wrap items-center gap-2 font-mono-tabular text-[10px] text-slate-400">
                                <span className="uppercase text-slate-300">{r.type}</span>
                                {r.date && <span>{r.date}</span>}
                                {r.counterparty && <span className="text-slate-300">↔ {r.counterparty}</span>}
                                {r.revolvingDoor && (
                                  <span className="inline-flex items-center gap-1 px-1.5 py-0.5 rounded bg-red-500/20 border border-red-500/40 text-red-200 font-semibold">
                                    <AlertTriangle className="w-2.5 h-2.5" />
                                    Revolving Door
                                  </span>
                                )}
                              </div>

                              {r.coveredOfficial && (
                                <p className="text-[11px] text-red-200/90 leading-relaxed">
                                  Formerly covered official: {r.coveredOfficial}
                                </p>
                              )}

                              {r.summary && (
                                <p className="text-[11px] text-slate-400 leading-relaxed">
                                  {r.summary}
                                </p>
                              )}

                              {isSafeExternalUrl(r.url) && (
                                <div className="flex items-center gap-2 pt-1">
                                  <button
                                    type="button"
                                    onClick={() => onOpenBrowser(r.url)}
                                    className="min-h-[30px] px-2.5 rounded border border-cyan-500/35 bg-cyan-500/10 hover:bg-cyan-500/20 text-[11px] text-cyan-200 inline-flex items-center gap-1"
                                  >
                                    <Globe className="w-3 h-3" />
                                    <span>Open in Browser</span>
                                  </button>
                                  <a
                                    href={r.url}
                                    target="_blank"
                                    rel="noopener noreferrer"
                                    className="min-h-[30px] px-2 rounded border border-slate-700 hover:border-slate-500 text-[11px] text-slate-300 inline-flex items-center gap-1"
                                  >
                                    <ExternalLink className="w-3 h-3" />
                                    <span>External</span>
                                  </a>
                                </div>
                              )}
                            </div>
                          ))}
                        </div>
                      </section>
                    ))
                  )}
                </>
              ) : (
                <div className="space-y-4">
                  <div className="flex flex-wrap items-center justify-between gap-2 pb-2 border-b border-slate-800">
                    <div className="text-[11px] font-mono-tabular text-slate-400">
                      {activeEntity.aiBriefUpdatedAt
                        ? `Generated ${new Date(activeEntity.aiBriefUpdatedAt).toLocaleString()}`
                        : 'Uses Follow the Money 6-section preset via LLM Auto-Failover'}
                    </div>
                    <div className="flex items-center gap-1.5">
                      {activeEntity.aiBrief && (
                        <button
                          type="button"
                          onClick={() => {
                            onSendToAi({
                              id: `intel-${activeEntity.id}-${Date.now()}`,
                              kind: 'search',
                              title: `Money Brief: ${activeEntity.name}`,
                              url: getFallbackBrowserUrl(activeEntity),
                              content: activeEntity.aiBrief || '',
                              sourceLabel: 'Follow the Money',
                              capturedAt: new Date().toISOString(),
                            });
                            onNotice('info', `Added ${activeEntity.name} brief to AI Roundtable context.`);
                          }}
                          className="min-h-[34px] px-2.5 rounded border border-slate-700 hover:border-amber-400 text-[11px] text-slate-200 inline-flex items-center gap-1"
                        >
                          <Send className="w-3 h-3 text-amber-400" />
                          <span>Send to AI</span>
                        </button>
                      )}
                      <button
                        type="button"
                        disabled={briefBusyId === activeEntity.id}
                        onClick={() => void handleGenerateBrief(activeEntity)}
                        className="min-h-[34px] px-3 rounded bg-cyan-500 hover:bg-cyan-400 text-[11px] font-semibold text-slate-950 inline-flex items-center gap-1 disabled:opacity-50"
                      >
                        <Sparkles className="w-3 h-3" />
                        <span>
                          {briefBusyId === activeEntity.id
                            ? 'Generating...'
                            : activeEntity.aiBrief
                            ? 'Regenerate Brief'
                            : 'Generate AI Brief'}
                        </span>
                      </button>
                    </div>
                  </div>

                  {briefBusyId === activeEntity.id ? (
                    <div className="py-16 text-center text-sm font-mono-tabular text-cyan-300 animate-pulse">
                      Analyzing {activeEntity.receiptCount} receipts via LLM Auto-Failover...
                    </div>
                  ) : activeEntity.aiBrief ? (
                    <div className="rounded-md border border-slate-800 bg-[#080B10] p-4">
                      <SafeBriefMarkdown content={activeEntity.aiBrief} />
                    </div>
                  ) : (
                    <div className="py-12 text-center space-y-3 rounded-lg border border-dashed border-slate-800 bg-[#080B10] px-4">
                      <p className="text-sm text-slate-300">No Follow the Money brief generated yet.</p>
                      <p className="text-xs text-slate-500 max-w-sm mx-auto">
                        Generates all 6 required sections: Entity &amp; Parent Structure, Top Holders / Funding,
                        Influence Layer, Payout Layer, Receipts Table, and Missing Data / Gaps.
                      </p>
                      <button
                        type="button"
                        onClick={() => void handleGenerateBrief(activeEntity)}
                        className="min-h-[40px] px-4 rounded-md bg-cyan-500 hover:bg-cyan-400 text-xs font-semibold text-slate-950 inline-flex items-center gap-1.5"
                      >
                        <Sparkles className="w-3.5 h-3.5" />
                        <span>Generate AI Brief</span>
                      </button>
                    </div>
                  )}
                </div>
              )}
            </div>
          </aside>
        </div>
      )}

      {/* Add / Edit Watchlist Entity Modal */}
      {modalOpen && (
        <div className="fixed inset-0 z-50 flex items-center justify-center p-3 sm:p-4">
          <div
            className="absolute inset-0 bg-black/75 backdrop-blur-xs"
            onClick={() => setModalOpen(false)}
          />
          <form
            onSubmit={(e) => void handleSaveForm(e)}
            className="relative z-10 w-full max-w-lg max-h-[90dvh] overflow-y-auto rounded-lg border border-slate-700 bg-[#0D1117] shadow-2xl"
          >
            <div className="sticky top-0 z-10 px-4 py-3 border-b border-slate-800 bg-[#0D1117] flex items-center justify-between">
              <h2 className="font-display text-xl font-bold text-slate-100">
                {form.id ? 'Edit Watchlist Entity' : 'Add Watchlist Entity'}
              </h2>
              <button
                type="button"
                onClick={() => setModalOpen(false)}
                className="min-h-[38px] min-w-[38px] rounded hover:bg-slate-800 text-slate-400 hover:text-slate-100 inline-flex items-center justify-center"
                aria-label="Close modal"
              >
                <X className="w-4 h-4" />
              </button>
            </div>

            <div className="p-4 space-y-3 text-xs">
              <label className="block space-y-1">
                <span className="text-slate-300 font-medium">Entity Name *</span>
                <input
                  type="text"
                  required
                  value={form.name}
                  onChange={(e) => setForm((f) => ({ ...f, name: e.target.value }))}
                  placeholder="e.g. Palantir Technologies"
                  className="w-full min-h-[40px] px-3 rounded border border-slate-700 bg-[#080B10] text-slate-100 focus:outline-none focus:border-amber-400"
                />
              </label>

              <div className="grid grid-cols-1 sm:grid-cols-2 gap-3">
                <label className="block space-y-1">
                  <span className="text-slate-300 font-medium">Category</span>
                  <select
                    value={form.category}
                    onChange={(e) =>
                      setForm((f) => ({ ...f, category: e.target.value as IntelCategory }))
                    }
                    className="w-full min-h-[40px] px-2.5 rounded border border-slate-700 bg-[#080B10] text-slate-100 focus:outline-none focus:border-amber-400"
                  >
                    {WATCHLIST_CATEGORIES.map((cat) => (
                      <option key={cat} value={cat}>
                        {CATEGORY_META[cat].label}
                      </option>
                    ))}
                  </select>
                </label>

                <label className="block space-y-1">
                  <span className="text-slate-300 font-medium">Ticker (optional)</span>
                  <input
                    type="text"
                    value={form.ticker}
                    onChange={(e) => setForm((f) => ({ ...f, ticker: e.target.value.toUpperCase() }))}
                    placeholder="PLTR"
                    className="w-full min-h-[40px] px-3 rounded border border-slate-700 bg-[#080B10] text-slate-100 font-mono-tabular focus:outline-none focus:border-amber-400"
                  />
                </label>
              </div>

              <div className="grid grid-cols-1 sm:grid-cols-3 gap-3">
                <label className="block space-y-1">
                  <span className="text-slate-300 font-medium">SEC CIK</span>
                  <input
                    type="text"
                    value={form.cik}
                    onChange={(e) => setForm((f) => ({ ...f, cik: e.target.value }))}
                    placeholder="0001321655"
                    className="w-full min-h-[40px] px-3 rounded border border-slate-700 bg-[#080B10] text-slate-100 font-mono-tabular focus:outline-none focus:border-amber-400"
                  />
                </label>
                <label className="block space-y-1">
                  <span className="text-slate-300 font-medium">IRS EIN (990)</span>
                  <input
                    type="text"
                    value={form.ein}
                    onChange={(e) => setForm((f) => ({ ...f, ein: e.target.value }))}
                    placeholder="56-2618866"
                    className="w-full min-h-[40px] px-3 rounded border border-slate-700 bg-[#080B10] text-slate-100 font-mono-tabular focus:outline-none focus:border-amber-400"
                  />
                </label>
                <label className="block space-y-1">
                  <span className="text-slate-300 font-medium">GLEIF LEI</span>
                  <input
                    type="text"
                    value={form.lei}
                    onChange={(e) => setForm((f) => ({ ...f, lei: e.target.value }))}
                    placeholder="20-char LEI"
                    className="w-full min-h-[40px] px-3 rounded border border-slate-700 bg-[#080B10] text-slate-100 font-mono-tabular focus:outline-none focus:border-amber-400"
                  />
                </label>
              </div>

              <label className="block space-y-1">
                <span className="text-slate-300 font-medium">Tags (comma-separated)</span>
                <input
                  type="text"
                  value={form.tags}
                  onChange={(e) => setForm((f) => ({ ...f, tags: e.target.value }))}
                  placeholder="defense, ai, surveillance"
                  className="w-full min-h-[40px] px-3 rounded border border-slate-700 bg-[#080B10] text-slate-100 focus:outline-none focus:border-amber-400"
                />
              </label>

              <label className="block space-y-1">
                <span className="text-slate-300 font-medium">Investigator Notes</span>
                <textarea
                  rows={3}
                  value={form.notes}
                  onChange={(e) => setForm((f) => ({ ...f, notes: e.target.value }))}
                  placeholder="Research thesis, key subsidiaries, board overlaps to check..."
                  className="w-full px-3 py-2 rounded border border-slate-700 bg-[#080B10] text-slate-100 focus:outline-none focus:border-amber-400"
                />
              </label>
            </div>

            <div className="px-4 py-3 border-t border-slate-800 bg-[#0A0D12] flex items-center justify-end gap-2">
              <button
                type="button"
                onClick={() => setModalOpen(false)}
                className="min-h-[40px] px-4 rounded border border-slate-700 text-xs text-slate-300 hover:text-slate-100"
              >
                Cancel
              </button>
              <button
                type="submit"
                disabled={savingForm}
                className="min-h-[40px] px-4 rounded bg-amber-500 hover:bg-amber-400 text-xs font-semibold text-slate-950 disabled:opacity-50"
              >
                {savingForm ? 'Saving...' : form.id ? 'Save Changes' : 'Add to Watchlist'}
              </button>
            </div>
          </form>
        </div>
      )}
    </div>
  );
}
