import type { IntelCategory, IntelEdgeType, IntelSourceName } from '../types';

export const CATEGORY_META: Record<
  IntelCategory,
  { label: string; short: string; color: string; dotClass: string; badgeClass: string }
> = {
  asset_manager: {
    label: 'Asset Managers',
    short: 'Asset Mgr',
    color: '#F59E0B',
    dotClass: 'bg-amber-400',
    badgeClass: 'text-amber-300 border-amber-500/40 bg-amber-500/10',
  },
  banking: {
    label: 'Banking & Dynasties',
    short: 'Banking',
    color: '#22D3EE',
    dotClass: 'bg-cyan-400',
    badgeClass: 'text-cyan-300 border-cyan-500/40 bg-cyan-500/10',
  },
  policy: {
    label: 'Policy & Think Tanks',
    short: 'Policy',
    color: '#A78BFA',
    dotClass: 'bg-violet-400',
    badgeClass: 'text-violet-300 border-violet-500/40 bg-violet-500/10',
  },
  foundation: {
    label: 'Foundations (990)',
    short: 'Foundation',
    color: '#34D399',
    dotClass: 'bg-emerald-400',
    badgeClass: 'text-emerald-300 border-emerald-500/40 bg-emerald-500/10',
  },
  defense_tech: {
    label: 'Defense / Data / Tech',
    short: 'Def / Tech',
    color: '#F87171',
    dotClass: 'bg-red-400',
    badgeClass: 'text-red-300 border-red-500/40 bg-red-500/10',
  },
  gov_agency: {
    label: 'Federal Agencies',
    short: 'Agency',
    color: '#60A5FA',
    dotClass: 'bg-blue-400',
    badgeClass: 'text-blue-300 border-blue-500/40 bg-blue-500/10',
  },
  politician: {
    label: 'Politicians / PACs',
    short: 'PAC / Pol',
    color: '#FB923C',
    dotClass: 'bg-orange-400',
    badgeClass: 'text-orange-300 border-orange-500/40 bg-orange-500/10',
  },
  lobbying_firm: {
    label: 'Lobbying Firms',
    short: 'Lobbying',
    color: '#F472B6',
    dotClass: 'bg-pink-400',
    badgeClass: 'text-pink-300 border-pink-500/40 bg-pink-500/10',
  },
  parent_org: {
    label: 'Parent Entities (GLEIF)',
    short: 'Parent',
    color: '#FACC15',
    dotClass: 'bg-yellow-400',
    badgeClass: 'text-yellow-300 border-yellow-500/40 bg-yellow-500/10',
  },
  other: {
    label: 'Discovered / Other',
    short: 'Other',
    color: '#94A3B8',
    dotClass: 'bg-slate-400',
    badgeClass: 'text-slate-300 border-slate-600/60 bg-slate-700/20',
  },
};

export const EDGE_TYPE_META: Record<
  IntelEdgeType,
  { label: string; short: string; color: string; dashed?: boolean }
> = {
  owns_13f: { label: 'Owns / 13F Share', short: '13F Share', color: '#F59E0B' },
  federal_contract: { label: 'Federal Contract', short: 'Contract', color: '#34D399' },
  grant_990: { label: '990 Grant', short: '990 Grant', color: '#22D3EE' },
  lobbying_spend: { label: 'Lobbying Spend', short: 'Lobbying', color: '#F472B6' },
  pac_donation: { label: 'PAC / Campaign Donation', short: 'PAC $', color: '#FB923C' },
  revolving_door: { label: 'Revolving Door', short: 'Rev. Door', color: '#EF4444', dashed: true },
  board_overlap: { label: 'Board Overlap', short: 'Board', color: '#A78BFA', dashed: true },
  parent_subsidiary: { label: 'Parent / Subsidiary', short: 'Parent', color: '#FACC15' },
};

export const SOURCE_META: Record<IntelSourceName, { label: string; short: string }> = {
  sec_edgar: { label: 'SEC EDGAR', short: 'SEC' },
  usaspending: { label: 'USAspending', short: 'USA$' },
  propublica_990: { label: 'ProPublica 990', short: '990' },
  littlesis: { label: 'LittleSis', short: 'LS' },
  gleif: { label: 'GLEIF LEI', short: 'GLEIF' },
  senate_lda: { label: 'Senate LDA', short: 'LDA' },
  openfec: { label: 'OpenFEC', short: 'FEC' },
  manual: { label: 'Manual Receipt', short: 'MAN' },
};

export const WATCHLIST_CATEGORIES: IntelCategory[] = [
  'asset_manager',
  'banking',
  'policy',
  'foundation',
  'defense_tech',
  'gov_agency',
  'politician',
  'lobbying_firm',
  'parent_org',
  'other',
];

export const EDGE_TYPES: IntelEdgeType[] = [
  'owns_13f',
  'federal_contract',
  'grant_990',
  'lobbying_spend',
  'pac_donation',
  'revolving_door',
  'board_overlap',
  'parent_subsidiary',
];

export function formatUsdCompact(amount?: number | null): string {
  if (typeof amount !== 'number' || !Number.isFinite(amount) || amount === 0) return '—';
  const abs = Math.abs(amount);
  const sign = amount < 0 ? '-' : '';
  if (abs >= 1_000_000_000) return `${sign}$${(abs / 1_000_000_000).toFixed(2)}B`;
  if (abs >= 1_000_000) return `${sign}$${(abs / 1_000_000).toFixed(1)}M`;
  if (abs >= 1_000) return `${sign}$${(abs / 1_000).toFixed(0)}K`;
  return `${sign}$${Math.round(abs).toLocaleString()}`;
}

export function formatUsdExact(amount?: number | null): string {
  if (typeof amount !== 'number' || !Number.isFinite(amount)) return '—';
  return `$${Math.round(amount).toLocaleString()}`;
}

export function isSafeExternalUrl(url?: string): boolean {
  if (!url) return false;
  try {
    const parsed = new URL(url);
    return parsed.protocol === 'http:' || parsed.protocol === 'https:';
  } catch {
    return false;
  }
}
