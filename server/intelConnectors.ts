import crypto from 'node:crypto';
import type {
  IntelDossierResult,
  IntelReceipt,
  IntelSourceName,
  IntelSourceStatus,
  MoneyMapEdge,
  MoneyMapNode,
  WatchlistEntity,
} from '../src/types';
import { getAppSettings } from './db';
import { FOLLOW_THE_MONEY_SYSTEM_PROMPT } from './intelPresets';
import { applyAuthCredentials } from './gatewayConfig';
import {
  type IntelConnectorId,
  getCachedValue,
  getConnectorRuntimeConfig,
  getEffectiveLittleSisKey,
  getEffectiveOpenFecKey,
  loadIntelConfig,
  loadWatchlist,
  mergeDiscoveredGraph,
  setCachedValue,
  slugifyEntityId,
  updateWatchlistEntity,
} from './intelStore';
import { callLlm } from './llmRouter';
import { readResponseTextCapped, safeFetch } from './urlSafety';

function makeReceiptId(source: IntelSourceName, key: string): string {
  return `${source}-${crypto.createHash('sha1').update(key).digest('hex').slice(0, 12)}`;
}

function safeHttpUrl(raw: unknown): string {
  if (typeof raw !== 'string') return '';
  const s = raw.trim();
  if (!s) return '';
  try {
    const u = new URL(s);
    return u.protocol === 'http:' || u.protocol === 'https:' ? u.toString() : '';
  } catch {
    return '';
  }
}

function numOrNull(v: unknown): number | null {
  if (typeof v === 'number' && Number.isFinite(v)) return v;
  if (typeof v === 'string') {
    const parsed = Number(v.replace(/[$,\s]/g, ''));
    return Number.isFinite(parsed) ? parsed : null;
  }
  return null;
}

async function fetchJsonWithTimeout<T>(
  url: string,
  init: RequestInit = {},
  timeoutMs = 11_000,
  retries = 1,
  connectorId?: IntelConnectorId
): Promise<T> {
  const conn = connectorId ? getConnectorRuntimeConfig(connectorId) : undefined;
  if (conn && !conn.enabled) {
    throw new Error(`Connector "${connectorId}" is disabled in Settings → Intel / Money APIs.`);
  }

  const parsedUrl = new URL(url);
  const headers: Record<string, string> = {};
  if (init.headers) {
    if (init.headers instanceof Headers) {
      init.headers.forEach((v, k) => {
        headers[k] = v;
      });
    } else if (Array.isArray(init.headers)) {
      for (const [k, v] of init.headers) headers[k] = v;
    } else {
      Object.assign(headers, init.headers);
    }
  }

  let allowPrivate = false;
  if (conn) {
    const authRes = applyAuthCredentials({
      headers,
      url: parsedUrl,
      apiKey: conn.apiKey || '',
      authHeader: conn.authHeader || '',
      useKeygate: conn.useKeygate,
      defaultHeaderName: connectorId === 'littlesis' ? 'Authorization' : undefined,
      defaultHeaderPrefix: connectorId === 'littlesis' ? 'Bearer ' : undefined,
    });
    allowPrivate = authRes.allowPrivate || Boolean(conn.useKeygate);
  }

  const finalUrl = parsedUrl.toString();
  const finalInit: RequestInit = { ...init, headers };

  let lastErr: unknown = null;
  for (let attempt = 0; attempt <= retries; attempt++) {
    try {
      const { response } = await safeFetch(finalUrl, finalInit, { timeoutMs, maxRedirects: 3, allowPrivate });
      if (response.status === 429 && attempt < retries) {
        await new Promise((r) => setTimeout(r, 900));
        continue;
      }
      if (!response.ok) {
        const body = await readResponseTextCapped(response, 800).catch(() => '');
        throw new Error(`HTTP ${response.status}${body ? `: ${body.slice(0, 160)}` : ''}`);
      }
      const text = await readResponseTextCapped(response, 3 * 1024 * 1024);
      const trimmed = text.trim();
      if (!trimmed.startsWith('{') && !trimmed.startsWith('[')) {
        throw new Error('Upstream returned non-JSON response (possible rate limit or challenge page).');
      }
      return JSON.parse(trimmed) as T;
    } catch (err) {
      lastErr = err;
      if (attempt < retries && /timeout|abort|429/i.test(String(err))) {
        await new Promise((r) => setTimeout(r, 500));
        continue;
      }
      break;
    }
  }
  throw lastErr instanceof Error ? lastErr : new Error(String(lastErr || 'Request failed.'));
}

function secHeaders(): Record<string, string> {
  const ua = loadIntelConfig().secUserAgent || 'ResearchEngine/1.0 (contact@example.com)';
  return {
    'User-Agent': ua,
    Accept: 'application/json',
  };
}

function padCik(raw: string): string {
  const digits = raw.replace(/\D/g, '');
  if (!digits) return '';
  return digits.padStart(10, '0');
}

// ============================================================
// 1. SEC EDGAR (NO API KEY — custom User-Agent required)
// ============================================================
export interface SecSearchResult {
  cik: string;
  ticker: string;
  title: string;
  edgarUrl: string;
}

export async function searchSecEntities(query: string, force = false): Promise<{
  results: SecSearchResult[];
  cached: boolean;
}> {
  const q = query.trim();
  if (!q) return { results: [], cached: false };
  const tickerCacheKey = 'sec:company_tickers';

  let allTickers = force ? null : getCachedValue<Array<{ cik_str: number; ticker: string; title: string }>>(tickerCacheKey);
  let cached = Boolean(allTickers);

  if (!allTickers) {
    const secConn = getConnectorRuntimeConfig('sec_edgar');
    const tickersUrl = (secConn.secondaryUrl || 'https://www.sec.gov/files/company_tickers.json').trim();
    const raw = await fetchJsonWithTimeout<Record<string, { cik_str: number; ticker: string; title: string }>>(
      tickersUrl,
      { headers: secHeaders() },
      12_000,
      1,
      'sec_edgar'
    );
    allTickers = Object.values(raw || {});
    setCachedValue(tickerCacheKey, allTickers, 1440); // 24h cache
    cached = false;
  }

  const lower = q.toLowerCase();
  const digitsOnly = q.replace(/\D/g, '');
  const scored: Array<{ score: number; item: SecSearchResult }> = [];

  for (const row of allTickers) {
    const title = String(row.title || '');
    const ticker = String(row.ticker || '');
    const cik = padCik(String(row.cik_str || ''));
    const tLow = title.toLowerCase();
    const tkLow = ticker.toLowerCase();

    let score = 0;
    if (tkLow === lower) score = 100;
    else if (digitsOnly && cik === padCik(digitsOnly)) score = 95;
    else if (tLow === lower) score = 90;
    else if (tLow.startsWith(lower)) score = 75;
    else if (tLow.includes(lower)) score = 60;
    else if (tkLow.includes(lower) && lower.length >= 2) score = 40;
    if (score > 0) {
      scored.push({
        score,
        item: {
          cik,
          ticker,
          title,
          edgarUrl: `https://www.sec.gov/edgar/browse/?CIK=${cik}`,
        },
      });
    }
  }

  scored.sort((a, b) => b.score - a.score || a.item.title.length - b.item.title.length);
  return { results: scored.slice(0, 12).map((s) => s.item), cached };
}

export async function getSecFilings(cikRaw: string, force = false): Promise<{
  cik: string;
  entityName: string;
  tickers: string[];
  sicDescription: string;
  filings: IntelReceipt[];
  cached: boolean;
}> {
  const cik = padCik(cikRaw);
  if (!cik || cik.length !== 10) {
    throw new Error('A valid numeric CIK is required.');
  }
  const cacheKey = `sec:filings:${cik}`;
  if (!force) {
    const hit = getCachedValue<{
      cik: string;
      entityName: string;
      tickers: string[];
      sicDescription: string;
      filings: IntelReceipt[];
    }>(cacheKey);
    if (hit) return { ...hit, cached: true };
  }

  const data = await fetchJsonWithTimeout<{
    name?: string;
    tickers?: string[];
    sicDescription?: string;
    filings?: {
      recent?: {
        form?: string[];
        filingDate?: string[];
        accessionNumber?: string[];
        primaryDocument?: string[];
        primaryDocDescription?: string[];
      };
    };
  }>(`${getConnectorRuntimeConfig('sec_edgar').endpointUrl.replace(/\/+$/, '')}/CIK${cik}.json`, { headers: secHeaders() }, 12_000, 1, 'sec_edgar');

  const recent = data.filings?.recent;
  const targetForms = new Set(['10-K', '10-K/A', 'DEF 14A', 'DEFA14A', '13F-HR', '13F-HR/A', 'SC 13G', 'SC 13D']);
  const filings: IntelReceipt[] = [];
  const numericCik = String(Number(cik));

  if (recent?.form && recent.filingDate && recent.accessionNumber) {
    for (let i = 0; i < recent.form.length && filings.length < 18; i++) {
      const form = String(recent.form[i] || '').toUpperCase();
      if (!targetForms.has(form)) continue;
      const date = String(recent.filingDate[i] || '');
      const accession = String(recent.accessionNumber[i] || '');
      const accNoDash = accession.replace(/-/g, '');
      const primaryDoc = String(recent.primaryDocument?.[i] || '');
      const docUrl = primaryDoc
        ? `https://www.sec.gov/Archives/edgar/data/${numericCik}/${accNoDash}/${primaryDoc}`
        : `https://www.sec.gov/edgar/browse/?CIK=${cik}`;
      const desc = String(recent.primaryDocDescription?.[i] || '').trim();
      const label =
        form.startsWith('10-K')
          ? 'Annual Report (10-K)'
          : form.startsWith('DEF')
          ? 'Proxy / Board & Exec Comp (DEF 14A)'
          : form.startsWith('13F')
          ? 'Institutional Holdings (13F-HR)'
          : `Beneficial Ownership (${form})`;

      filings.push({
        id: makeReceiptId('sec_edgar', `${cik}:${accession}`),
        source: 'sec_edgar',
        type: form,
        title: `${data.name || cik} — ${label}`,
        date,
        url: safeHttpUrl(docUrl) || `https://www.sec.gov/edgar/browse/?CIK=${cik}`,
        filingId: accession,
        summary: desc || `${form} filing submitted ${date} (CIK ${cik})`,
      });
    }
  }

  const payload = {
    cik,
    entityName: data.name || cik,
    tickers: Array.isArray(data.tickers) ? data.tickers : [],
    sicDescription: data.sicDescription || '',
    filings,
  };
  setCachedValue(cacheKey, payload);
  return { ...payload, cached: false };
}

// ============================================================
// 2. USASPENDING (NO API KEY — Federal Contracts & Grants)
// ============================================================
export async function searchFederalContracts(recipientName: string, force = false): Promise<{
  awards: IntelReceipt[];
  cached: boolean;
}> {
  const q = recipientName.trim();
  if (!q) return { awards: [], cached: false };
  const cacheKey = `usaspending:${q.toLowerCase()}`;
  if (!force) {
    const hit = getCachedValue<IntelReceipt[]>(cacheKey);
    if (hit) return { awards: hit, cached: true };
  }

  const queryGroup = async (codes: string[], limit: number) => {
    const payload = {
      fields: [
        'Award ID',
        'Recipient Name',
        'Start Date',
        'End Date',
        'Award Amount',
        'Awarding Agency',
        'Awarding Sub Agency',
        'Award Type',
        'Description',
        'generated_internal_id',
      ],
      filters: {
        recipient_search_text: [q],
        award_type_codes: codes,
        time_period: [{ start_date: '2020-01-01', end_date: '2027-12-31' }],
      },
      limit,
      page: 1,
      sort: 'Award Amount',
      order: 'desc',
      subawards: false,
    };
    const res = await fetchJsonWithTimeout<{
      results?: Array<Record<string, unknown>>;
    }>(
      getConnectorRuntimeConfig('usaspending').endpointUrl,
      {
        method: 'POST',
        headers: { 'Content-Type': 'application/json', Accept: 'application/json' },
        body: JSON.stringify(payload),
      },
      12_000,
      1,
      'usaspending'
    );
    return res.results || [];
  };

  const [contractsRes, grantsRes] = await Promise.allSettled([
    queryGroup(['A', 'B', 'C', 'D'], 10),
    queryGroup(['02', '03', '04', '05'], 6),
  ]);

  if (contractsRes.status === 'rejected' && grantsRes.status === 'rejected') {
    throw contractsRes.reason instanceof Error
      ? contractsRes.reason
      : new Error('USAspending API unavailable.');
  }

  const combinedRows = [
    ...(contractsRes.status === 'fulfilled' ? contractsRes.value : []),
    ...(grantsRes.status === 'fulfilled' ? grantsRes.value : []),
  ].sort((a, b) => (numOrNull(b['Award Amount']) || 0) - (numOrNull(a['Award Amount']) || 0));

  const awards: IntelReceipt[] = combinedRows.slice(0, 12).map((r) => {
    const awardId = String(r['Award ID'] || '');
    const genId = String(r['generated_internal_id'] || '');
    const agency = String(r['Awarding Agency'] || 'U.S. Federal Agency');
    const subAgency = String(r['Awarding Sub Agency'] || '').trim();
    const amount = numOrNull(r['Award Amount']);
    const startDate = String(r['Start Date'] || '').slice(0, 10);
    const desc = String(r['Description'] || '').trim();
    const awardType = String(r['Award Type'] || 'Federal Award');
    const recipient = String(r['Recipient Name'] || q);
    const url = genId
      ? `https://www.usaspending.gov/award/${encodeURIComponent(genId)}`
      : `https://www.usaspending.gov/search?hash=${encodeURIComponent(awardId || q)}`;

    return {
      id: makeReceiptId('usaspending', genId || `${awardId}:${recipient}:${amount}`),
      source: 'usaspending',
      type: awardType,
      title: `${agency}${subAgency && subAgency !== agency ? ` (${subAgency})` : ''} → ${recipient}`,
      counterparty: agency,
      amountUsd: amount,
      date: startDate,
      url: safeHttpUrl(url),
      filingId: awardId,
      summary: desc ? desc.slice(0, 260) : `${awardType} awarded by ${agency}`,
    };
  });

  setCachedValue(cacheKey, awards);
  return { awards, cached: false };
}

// ============================================================
// 3. PROPUBLICA NONPROFIT EXPLORER (NO API KEY — IRS Form 990)
// ============================================================
export async function searchNonprofits(query: string, einHint?: string, force = false): Promise<{
  filings: IntelReceipt[];
  resolvedEin?: string;
  cached: boolean;
}> {
  const cleanEin = (einHint || '').replace(/\D/g, '');
  const q = query.trim();
  const cacheKey = `propublica:${cleanEin || q.toLowerCase()}`;
  if (!force) {
    const hit = getCachedValue<{ filings: IntelReceipt[]; resolvedEin?: string }>(cacheKey);
    if (hit) return { ...hit, cached: true };
  }

  let targetEin = cleanEin;
  const searchOrgs: Array<{ ein: number | string; name: string; city?: string; state?: string; ntee_code?: string }> = [];

  const ppBase = getConnectorRuntimeConfig('propublica_990').endpointUrl.replace(/\/+$/, '');
  if (!targetEin && q) {
    const res = await fetchJsonWithTimeout<{
      organizations?: Array<{ ein: number | string; name: string; city?: string; state?: string; ntee_code?: string }>;
    }>(
      `${ppBase}/search.json?q=${encodeURIComponent(q)}`,
      { headers: { Accept: 'application/json' } },
      10_000,
      1,
      'propublica_990'
    );
    const list = res.organizations || [];
    searchOrgs.push(...list.slice(0, 6));
    if (list[0]?.ein) targetEin = String(list[0].ein).replace(/\D/g, '');
  }

  const filings: IntelReceipt[] = [];

  if (targetEin) {
    const detail = await fetchJsonWithTimeout<{
      organization?: { ein?: number; name?: string; city?: string; state?: string; ntee_code?: string; asset_amount?: number; income_amount?: number; revenue_amount?: number };
      filings_with_data?: Array<{
        tax_prd_yr?: number;
        tax_prd?: number;
        totrevenue?: number;
        totassetsend?: number;
        totfuncexpns?: number;
        pdf_url?: string;
        formtype?: number;
      }>;
    }>(
      `${ppBase}/organizations/${encodeURIComponent(targetEin)}.json`,
      { headers: { Accept: 'application/json' } },
      10_000,
      1,
      'propublica_990'
    ).catch(() => null);

    if (detail?.organization) {
      const org = detail.organization;
      const orgUrl = `https://projects.propublica.org/nonprofits/organizations/${targetEin}`;
      const rows = (detail.filings_with_data || []).slice(0, 5);
      if (rows.length > 0) {
        for (const f of rows) {
          const yr = f.tax_prd_yr || String(f.tax_prd || '').slice(0, 4);
          const formLabel = f.formtype === 2 ? 'Form 990-PF' : f.formtype === 1 ? 'Form 990-EZ' : 'Form 990';
          const rev = numOrNull(f.totrevenue);
          const assets = numOrNull(f.totassetsend);
          filings.push({
            id: makeReceiptId('propublica_990', `${targetEin}:${yr}:${formLabel}`),
            source: 'propublica_990',
            type: formLabel,
            title: `${org.name || q} — ${formLabel} (${yr})`,
            counterparty: org.name || q,
            amountUsd: rev ?? assets,
            date: yr ? `${yr}-12-31` : '',
            url: safeHttpUrl(f.pdf_url) || orgUrl,
            filingId: `EIN ${targetEin}`,
            summary: `EIN ${targetEin} · Revenue: ${rev !== null ? `$${rev.toLocaleString()}` : 'n/a'} · End Assets: ${assets !== null ? `$${assets.toLocaleString()}` : 'n/a'} · ${org.city || ''}${org.state ? `, ${org.state}` : ''}`,
          });
        }
      } else {
        filings.push({
          id: makeReceiptId('propublica_990', `${targetEin}:org`),
          source: 'propublica_990',
          type: 'Form 990 Org',
          title: `${org.name || q} (EIN ${targetEin})`,
          amountUsd: numOrNull(org.revenue_amount ?? org.asset_amount),
          date: '',
          url: orgUrl,
          filingId: `EIN ${targetEin}`,
          summary: `Total Assets: ${org.asset_amount ? `$${Number(org.asset_amount).toLocaleString()}` : 'n/a'} · Revenue: ${org.revenue_amount ? `$${Number(org.revenue_amount).toLocaleString()}` : 'n/a'}`,
        });
      }
    }
  }

  // Add secondary matches from search so user can inspect related foundations
  for (const org of searchOrgs.slice(1, 5)) {
    const ein = String(org.ein || '').replace(/\D/g, '');
    if (!ein || ein === targetEin) continue;
    filings.push({
      id: makeReceiptId('propublica_990', `match:${ein}`),
      source: 'propublica_990',
      type: 'Nonprofit Match',
      title: `${org.name} (EIN ${ein})`,
      url: `https://projects.propublica.org/nonprofits/organizations/${ein}`,
      filingId: `EIN ${ein}`,
      summary: `${org.city || ''}${org.state ? `, ${org.state}` : ''}${org.ntee_code ? ` · NTEE ${org.ntee_code}` : ''}`,
    });
  }

  const out = { filings, resolvedEin: targetEin || undefined };
  setCachedValue(cacheKey, out);
  return { ...out, cached: false };
}

// ============================================================
// 4. LITTLESIS (Power-mapping relationships — optional API key)
// ============================================================
export async function searchLittleSis(query: string, force = false): Promise<{
  receipts: IntelReceipt[];
  discoveredEdges: MoneyMapEdge[];
  discoveredNodes: MoneyMapNode[];
  cached: boolean;
}> {
  const q = query.trim();
  if (!q) return { receipts: [], discoveredEdges: [], discoveredNodes: [], cached: false };
  const cacheKey = `littlesis:${q.toLowerCase()}`;
  if (!force) {
    const hit = getCachedValue<{
      receipts: IntelReceipt[];
      discoveredEdges: MoneyMapEdge[];
      discoveredNodes: MoneyMapNode[];
    }>(cacheKey);
    if (hit) return { ...hit, cached: true };
  }

  const apiKey = getEffectiveLittleSisKey();
  const headers: Record<string, string> = {
    Accept: 'application/json',
    'User-Agent': loadIntelConfig().secUserAgent || 'ResearchEngine/1.0 (contact@example.com)',
  };
  if (apiKey) headers['Authorization'] = `Bearer ${apiKey}`;

  const lsBase = getConnectorRuntimeConfig('littlesis').endpointUrl.replace(/\/+$/, '');
  const data = await fetchJsonWithTimeout<{
    data?: Array<{
      id: number | string;
      attributes?: {
        name?: string;
        blurb?: string;
        primary_ext?: string;
        links?: { self?: string };
      };
      links?: { self?: string };
    }>;
  }>(
    `${lsBase}/entities/search?q=${encodeURIComponent(q)}&num=5`,
    { headers },
    10_000,
    0,
    'littlesis'
  );

  const receipts: IntelReceipt[] = [];
  const discoveredEdges: MoneyMapEdge[] = [];
  const discoveredNodes: MoneyMapNode[] = [];
  const entities = data.data || [];

  for (const ent of entities.slice(0, 3)) {
    const id = String(ent.id);
    const name = String(ent.attributes?.name || q);
    const blurb = String(ent.attributes?.blurb || '').trim();
    const url = safeHttpUrl(ent.links?.self) || `https://littlesis.org/entities/${encodeURIComponent(id)}`;
    receipts.push({
      id: makeReceiptId('littlesis', `ent:${id}`),
      source: 'littlesis',
      type: ent.attributes?.primary_ext || 'Entity',
      title: `LittleSis: ${name}`,
      url,
      filingId: `LS-${id}`,
      summary: blurb || 'Power-mapping profile in LittleSis database.',
    });
  }

  // Pull relationships for top match
  if (entities[0]?.id) {
    const primaryId = String(entities[0].id);
    const primaryName = String(entities[0].attributes?.name || q);
    const rels = await fetchJsonWithTimeout<{
      data?: Array<{
        id: number | string;
        attributes?: {
          category_id?: number;
          description1?: string;
          description2?: string;
          amount?: number | null;
          start_date?: string | null;
          entity1_id?: number;
          entity2_id?: number;
        };
      }>;
      included?: Array<{
        id: number | string;
        attributes?: { name?: string; primary_ext?: string };
      }>;
    }>(
      `${lsBase}/entities/${encodeURIComponent(primaryId)}/relationships?num=10`,
      { headers },
      9_000,
      0,
      'littlesis'
    ).catch(() => null);

    const incMap = new Map<string, string>();
    for (const inc of rels?.included || []) {
      incMap.set(String(inc.id), String(inc.attributes?.name || `Entity ${inc.id}`));
    }

    for (const rel of (rels?.data || []).slice(0, 8)) {
      const attr = rel.attributes || {};
      const otherId = String(attr.entity1_id) === primaryId ? String(attr.entity2_id) : String(attr.entity1_id);
      const otherName = incMap.get(otherId) || `LittleSis Entity #${otherId}`;
      const cat = attr.category_id;
      const edgeType =
        cat === 1 || cat === 3
          ? 'board_overlap'
          : cat === 5
          ? 'pac_donation'
          : cat === 10
          ? 'owns_13f'
          : cat === 11
          ? 'parent_subsidiary'
          : 'board_overlap';
      const desc = attr.description1 || attr.description2 || 'LittleSis relationship';
      const relUrl = `https://littlesis.org/relationships/${encodeURIComponent(String(rel.id))}`;
      const amt = numOrNull(attr.amount);

      receipts.push({
        id: makeReceiptId('littlesis', `rel:${rel.id}`),
        source: 'littlesis',
        type: 'Relationship',
        title: `${primaryName} ↔ ${otherName} (${desc})`,
        counterparty: otherName,
        amountUsd: amt,
        date: attr.start_date ? String(attr.start_date).slice(0, 10) : '',
        url: relUrl,
        filingId: `LS-REL-${rel.id}`,
        summary: desc,
      });

      const targetSlug = slugifyEntityId(otherName);
      discoveredNodes.push({
        id: targetSlug,
        label: otherName,
        category: 'other',
        inWatchlist: false,
        receiptCount: 1,
      });
      discoveredEdges.push({
        id: makeReceiptId('littlesis', `edge:${rel.id}`),
        sourceId: slugifyEntityId(primaryName),
        sourceLabel: primaryName,
        targetId: targetSlug,
        targetLabel: otherName,
        type: edgeType,
        amountUsd: amt,
        date: attr.start_date ? String(attr.start_date).slice(0, 10) : undefined,
        summary: desc,
        filingType: 'LittleSis',
        source: 'littlesis',
        url: relUrl,
        createdAt: new Date().toISOString(),
      });
    }
  }

  const out = { receipts, discoveredEdges, discoveredNodes };
  setCachedValue(cacheKey, out);
  return { ...out, cached: false };
}

// ============================================================
// 5. GLEIF CORPORATE REGISTRY (NO API KEY — LEI & Parent Chain)
// ============================================================
export async function searchGleif(query: string, force = false): Promise<{
  receipts: IntelReceipt[];
  resolvedLei?: string;
  jurisdiction?: string;
  discoveredNodes: MoneyMapNode[];
  discoveredEdges: MoneyMapEdge[];
  cached: boolean;
}> {
  const q = query.trim();
  if (!q) return { receipts: [], discoveredNodes: [], discoveredEdges: [], cached: false };
  const cacheKey = `gleif:${q.toLowerCase()}`;
  if (!force) {
    const hit = getCachedValue<{
      receipts: IntelReceipt[];
      resolvedLei?: string;
      jurisdiction?: string;
      discoveredNodes: MoneyMapNode[];
      discoveredEdges: MoneyMapEdge[];
    }>(cacheKey);
    if (hit) return { ...hit, cached: true };
  }

  const data = await fetchJsonWithTimeout<{
    data?: Array<{
      id: string;
      attributes?: {
        lei?: string;
        entity?: {
          legalName?: { name?: string };
          jurisdiction?: string;
          status?: string;
          legalAddress?: { city?: string; country?: string };
        };
      };
      relationships?: {
        'direct-parent'?: { links?: { 'lei-record'?: string; related?: string } };
        'ultimate-parent'?: { links?: { 'lei-record'?: string; related?: string } };
      };
    }>;
  }>(
    `${getConnectorRuntimeConfig('gleif').endpointUrl.replace(/\/+$/, '')}?filter[entity.legalName]=${encodeURIComponent(q)}&page[size]=5`,
    { headers: { Accept: 'application/vnd.api+json' } },
    11_000,
    1,
    'gleif'
  );

  const receipts: IntelReceipt[] = [];
  const discoveredNodes: MoneyMapNode[] = [];
  const discoveredEdges: MoneyMapEdge[] = [];
  let resolvedLei: string | undefined;
  let jurisdiction: string | undefined;

  const records = data.data || [];
  for (const rec of records.slice(0, 4)) {
    const lei = rec.attributes?.lei || rec.id;
    const legalName = rec.attributes?.entity?.legalName?.name || q;
    const jur = rec.attributes?.entity?.jurisdiction || '';
    const status = rec.attributes?.entity?.status || '';
    const city = rec.attributes?.entity?.legalAddress?.city || '';
    const country = rec.attributes?.entity?.legalAddress?.country || '';
    const url = `https://search.gleif.org/#/record/${encodeURIComponent(lei)}`;

    if (!resolvedLei) {
      resolvedLei = lei;
      jurisdiction = jur || country || undefined;
    }

    receipts.push({
      id: makeReceiptId('gleif', lei),
      source: 'gleif',
      type: 'LEI Record',
      title: `${legalName} (LEI ${lei})`,
      url,
      filingId: lei,
      summary: `Jurisdiction: ${jur || 'n/a'} · Status: ${status || 'n/a'} · HQ: ${city}${country ? `, ${country}` : ''}`,
    });

    // Follow direct / ultimate parent for top hit only to stay polite on rate limits
    if (rec === records[0]) {
      for (const relKey of ['direct-parent', 'ultimate-parent'] as const) {
        const link = rec.relationships?.[relKey]?.links?.['lei-record'];
        if (!link) continue;
        try {
          const parentResp = await fetchJsonWithTimeout<{
            data?: { id?: string; attributes?: { lei?: string; entity?: { legalName?: { name?: string }; jurisdiction?: string } } };
          }>(link, { headers: { Accept: 'application/vnd.api+json' } }, 8_000, 0);
          const pName = parentResp.data?.attributes?.entity?.legalName?.name;
          const pLei = parentResp.data?.attributes?.lei || parentResp.data?.id;
          if (pName && pLei && pLei !== lei) {
            const pUrl = `https://search.gleif.org/#/record/${encodeURIComponent(pLei)}`;
            const roleLabel = relKey === 'ultimate-parent' ? 'Ultimate Parent' : 'Direct Parent';
            receipts.push({
              id: makeReceiptId('gleif', `${lei}:${relKey}:${pLei}`),
              source: 'gleif',
              type: roleLabel,
              title: `${roleLabel}: ${pName} (LEI ${pLei})`,
              counterparty: pName,
              url: pUrl,
              filingId: pLei,
              summary: `${roleLabel} of ${legalName} registered in ${parentResp.data?.attributes?.entity?.jurisdiction || 'n/a'}`,
            });
            const pId = slugifyEntityId(pName);
            discoveredNodes.push({
              id: pId,
              label: pName,
              category: 'parent_org',
              inWatchlist: false,
              lei: pLei,
              receiptCount: 1,
            });
            discoveredEdges.push({
              id: makeReceiptId('gleif', `edge:${pLei}:${lei}`),
              sourceId: pId,
              sourceLabel: pName,
              targetId: slugifyEntityId(q),
              targetLabel: q,
              type: 'parent_subsidiary',
              summary: `${roleLabel} chain verified via GLEIF LEI (${pLei})`,
              filingType: roleLabel,
              source: 'gleif',
              url: pUrl,
              createdAt: new Date().toISOString(),
            });
          }
        } catch {
          // Graceful skip if reporting exception or private parent
        }
      }
    }
  }

  const out = { receipts, resolvedLei, jurisdiction, discoveredNodes, discoveredEdges };
  setCachedValue(cacheKey, out);
  return { ...out, cached: false };
}

// ============================================================
// 6. SENATE LDA LOBBYING DISCLOSURES (NO API KEY — LD-1/LD-2 + Revolving Door)
// ============================================================
export async function searchSenateLobbying(query: string, force = false): Promise<{
  receipts: IntelReceipt[];
  discoveredNodes: MoneyMapNode[];
  discoveredEdges: MoneyMapEdge[];
  revolvingDoorCount: number;
  cached: boolean;
}> {
  const q = query.trim();
  if (!q) return { receipts: [], discoveredNodes: [], discoveredEdges: [], revolvingDoorCount: 0, cached: false };
  const cacheKey = `lda:${q.toLowerCase()}`;
  if (!force) {
    const hit = getCachedValue<{
      receipts: IntelReceipt[];
      discoveredNodes: MoneyMapNode[];
      discoveredEdges: MoneyMapEdge[];
      revolvingDoorCount: number;
    }>(cacheKey);
    if (hit) return { ...hit, cached: true };
  }

  const params = new URLSearchParams({
    client_name: q,
    ordering: '-dt_posted',
    page_size: '10',
  });

  const data = await fetchJsonWithTimeout<{
    results?: Array<{
      filing_uuid?: string;
      filing_type?: string;
      filing_type_display?: string;
      filing_year?: number;
      filing_period_display?: string;
      income?: string | number | null;
      expenses?: string | number | null;
      dt_posted?: string;
      filing_document_url?: string;
      registrant?: { name?: string };
      client?: { name?: string };
      lobbying_activities?: Array<{
        general_issue_code_display?: string;
        description?: string;
        government_entities?: Array<{ name?: string }>;
        lobbyists?: Array<{
          lobbyist?: { first_name?: string; last_name?: string };
          covered_position?: string | null;
        }>;
      }>;
    }>;
  }>(
    `${getConnectorRuntimeConfig('senate_lda').endpointUrl.replace(/\/+$/, '')}/?${params.toString()}`,
    { headers: { Accept: 'application/json' } },
    12_000,
    1,
    'senate_lda'
  );

  const receipts: IntelReceipt[] = [];
  const discoveredNodes: MoneyMapNode[] = [];
  const discoveredEdges: MoneyMapEdge[] = [];
  const entitySlug = slugifyEntityId(q);
  let revolvingDoorCount = 0;

  for (const f of data.results || []) {
    const uuid = String(f.filing_uuid || '');
    const fType = String(f.filing_type_display || f.filing_type || 'LD-2');
    const firm = String(f.registrant?.name || 'Lobbying Registrant').trim();
    const client = String(f.client?.name || q).trim();
    const amount = numOrNull(f.expenses) ?? numOrNull(f.income);
    const posted = String(f.dt_posted || '').slice(0, 10);
    const period = String(f.filing_period_display || f.filing_year || '');
    const docUrl =
      safeHttpUrl(f.filing_document_url) ||
      (uuid ? `https://lda.senate.gov/filings/public/filing/${encodeURIComponent(uuid)}/print/` : 'https://lda.senate.gov/filings/public/filing/search/');

    const agencies = new Set<string>();
    const issues: string[] = [];
    const coveredOfficials: string[] = [];

    for (const act of f.lobbying_activities || []) {
      if (act.general_issue_code_display) issues.push(act.general_issue_code_display);
      for (const ge of act.government_entities || []) {
        if (ge.name) agencies.add(ge.name);
      }
      for (const lob of act.lobbyists || []) {
        const cov = String(lob.covered_position || '').trim();
        if (cov) {
          const fullName = `${lob.lobbyist?.first_name || ''} ${lob.lobbyist?.last_name || ''}`.trim() || 'Lobbyist';
          coveredOfficials.push(`${fullName} — ex-${cov}`);
        }
      }
    }

    const hasRevolvingDoor = coveredOfficials.length > 0;
    if (hasRevolvingDoor) revolvingDoorCount += coveredOfficials.length;
    const agencyList = Array.from(agencies).slice(0, 6);
    const issueSummary = Array.from(new Set(issues)).slice(0, 4).join(', ');
    const summaryParts = [
      period ? `${period} ${f.filing_year || ''}`.trim() : '',
      issueSummary ? `Issues: ${issueSummary}` : '',
      agencyList.length ? `Targeted: ${agencyList.join(', ')}` : '',
      hasRevolvingDoor ? `REVOLVING DOOR: ${coveredOfficials.slice(0, 2).join('; ')}` : '',
    ].filter(Boolean);

    receipts.push({
      id: makeReceiptId('senate_lda', uuid || `${firm}:${client}:${posted}:${amount}`),
      source: 'senate_lda',
      type: fType,
      title: `${client} → ${firm} (${fType}${period ? ` · ${period}` : ''})`,
      counterparty: firm,
      amountUsd: amount,
      date: posted,
      url: docUrl,
      filingId: uuid,
      summary: summaryParts.join(' | ').slice(0, 380),
      revolvingDoor: hasRevolvingDoor,
      coveredOfficial: hasRevolvingDoor ? coveredOfficials.slice(0, 3).join('; ') : undefined,
      billsOrAgencies: agencyList,
    });

    if (firm && firm.toLowerCase() !== client.toLowerCase()) {
      const firmId = slugifyEntityId(firm);
      discoveredNodes.push({
        id: firmId,
        label: firm,
        category: 'lobbying_firm',
        inWatchlist: false,
        receiptCount: 1,
        revolvingDoorCount: hasRevolvingDoor ? coveredOfficials.length : 0,
      });
      discoveredEdges.push({
        id: makeReceiptId('senate_lda', `edge:${entitySlug}:${firmId}:${uuid}`),
        sourceId: entitySlug,
        sourceLabel: q,
        targetId: firmId,
        targetLabel: firm,
        type: 'lobbying_spend',
        amountUsd: amount,
        date: posted,
        summary: summaryParts.join(' | ').slice(0, 240),
        billOrCommittee: agencyList.join(', ') || issueSummary || undefined,
        filingType: fType,
        source: 'senate_lda',
        url: docUrl,
        revolvingDoor: hasRevolvingDoor,
        createdAt: new Date().toISOString(),
      });

      if (hasRevolvingDoor) {
        const revTargets = agencyList.length ? agencyList.slice(0, 2) : ['U.S. Congress / Federal Agencies'];
        for (const ag of revTargets) {
          const agId = slugifyEntityId(ag);
          discoveredNodes.push({
            id: agId,
            label: ag,
            category: 'gov_agency',
            inWatchlist: false,
            receiptCount: 1,
          });
          discoveredEdges.push({
            id: makeReceiptId('senate_lda', `rev:${firmId}:${agId}:${uuid}`),
            sourceId: agId,
            sourceLabel: ag,
            targetId: firmId,
            targetLabel: firm,
            type: 'revolving_door',
            date: posted,
            summary: `Formerly covered official: ${coveredOfficials.slice(0, 2).join('; ')}`,
            billOrCommittee: ag,
            filingType: 'LDA Covered Official',
            source: 'senate_lda',
            url: docUrl,
            revolvingDoor: true,
            createdAt: new Date().toISOString(),
          });
        }
      }
    }
  }

  const out = { receipts, discoveredNodes, discoveredEdges, revolvingDoorCount };
  setCachedValue(cacheKey, out);
  return { ...out, cached: false };
}

// ============================================================
// 7. OPENFEC CAMPAIGN FINANCE (Optional Key, defaults to DEMO_KEY)
// ============================================================
export async function searchOpenFec(query: string, force = false): Promise<{
  receipts: IntelReceipt[];
  discoveredNodes: MoneyMapNode[];
  discoveredEdges: MoneyMapEdge[];
  usingDemoKey: boolean;
  cached: boolean;
}> {
  const q = query.trim();
  const { key: apiKey, isDemo } = getEffectiveOpenFecKey();
  if (!q) return { receipts: [], discoveredNodes: [], discoveredEdges: [], usingDemoKey: isDemo, cached: false };
  const cacheKey = `openfec:${q.toLowerCase()}`;
  if (!force) {
    const hit = getCachedValue<{
      receipts: IntelReceipt[];
      discoveredNodes: MoneyMapNode[];
      discoveredEdges: MoneyMapEdge[];
    }>(cacheKey);
    if (hit) return { ...hit, usingDemoKey: isDemo, cached: true };
  }

  const fecCfg = getConnectorRuntimeConfig('openfec');
  const fecBase = fecCfg.endpointUrl.replace(/\/+$/, '');
  const skipQueryApiKey = Boolean(fecCfg.useKeygate || fecCfg.authHeader);
  const effectiveIsDemo = skipQueryApiKey ? false : isDemo;

  const commParams = new URLSearchParams({
    q,
    per_page: '5',
    sort: '-receipts',
  });
  if (!skipQueryApiKey) {
    commParams.set('api_key', apiKey);
  }

  const data = await fetchJsonWithTimeout<{
    results?: Array<{
      committee_id?: string;
      name?: string;
      committee_type_full?: string;
      designation_full?: string;
      cycles?: number[];
      party_full?: string;
    }>;
  }>(`${fecBase}/committees/?${commParams.toString()}`, {}, 11_000, 1, 'openfec');

  const receipts: IntelReceipt[] = [];
  const discoveredNodes: MoneyMapNode[] = [];
  const discoveredEdges: MoneyMapEdge[] = [];
  const entitySlug = slugifyEntityId(q);

  const comms = data.results || [];
  for (const c of comms.slice(0, 3)) {
    const cid = String(c.committee_id || '');
    const cname = String(c.name || q);
    const cycles = (c.cycles || []).slice(-3);
    const fecUrl = cid ? `https://www.fec.gov/data/committee/${encodeURIComponent(cid)}/` : 'https://www.fec.gov/data/';
    receipts.push({
      id: makeReceiptId('openfec', `comm:${cid}`),
      source: 'openfec',
      type: c.committee_type_full || 'PAC / Committee',
      title: `${cname} (${cid})`,
      counterparty: cname,
      url: fecUrl,
      filingId: cid,
      cycle: cycles.length ? String(cycles[cycles.length - 1]) : undefined,
      summary: `${c.designation_full || c.committee_type_full || 'Committee'} · Cycles: ${cycles.join(', ') || 'n/a'}`,
    });
  }

  // Pull top disbursements (recipient politicians/committees) for top PAC
  if (comms[0]?.committee_id) {
    const topCid = String(comms[0].committee_id);
    const topName = String(comms[0].name || q);
    const disbParams = new URLSearchParams({
      committee_id: topCid,
      per_page: '8',
      sort: '-disbursement_amount',
    });
    if (!skipQueryApiKey) {
      disbParams.set('api_key', apiKey);
    }
    const disb = await fetchJsonWithTimeout<{
      results?: Array<{
        recipient_name?: string;
        recipient_committee_id?: string;
        disbursement_amount?: number;
        disbursement_date?: string;
        two_year_transaction_period?: number;
        disbursement_description?: string;
        pdf_url?: string;
      }>;
    }>(`${fecBase}/schedules/schedule_b/?${disbParams.toString()}`, {}, 10_000, 0, 'openfec').catch(() => null);

    for (const row of disb?.results || []) {
      const recip = String(row.recipient_name || 'Recipient Committee').trim();
      const amt = numOrNull(row.disbursement_amount);
      const dt = String(row.disbursement_date || '').slice(0, 10);
      const cycle = row.two_year_transaction_period ? String(row.two_year_transaction_period) : undefined;
      const url =
        safeHttpUrl(row.pdf_url) ||
        (row.recipient_committee_id
          ? `https://www.fec.gov/data/committee/${encodeURIComponent(row.recipient_committee_id)}/`
          : `https://www.fec.gov/data/committee/${encodeURIComponent(topCid)}/`);

      receipts.push({
        id: makeReceiptId('openfec', `disb:${topCid}:${recip}:${dt}:${amt}`),
        source: 'openfec',
        type: 'PAC Disbursement (Sch. B)',
        title: `${topName} → ${recip}`,
        counterparty: recip,
        amountUsd: amt,
        date: dt,
        cycle,
        url,
        filingId: topCid,
        summary: row.disbursement_description || `Cycle ${cycle || 'n/a'} PAC disbursement from ${topCid}`,
      });

      const rSlug = slugifyEntityId(recip);
      discoveredNodes.push({
        id: rSlug,
        label: recip,
        category: 'politician',
        inWatchlist: false,
        receiptCount: 1,
      });
      discoveredEdges.push({
        id: makeReceiptId('openfec', `edge:${entitySlug}:${rSlug}:${dt}:${amt}`),
        sourceId: entitySlug,
        sourceLabel: q,
        targetId: rSlug,
        targetLabel: recip,
        type: 'pac_donation',
        amountUsd: amt,
        date: dt || undefined,
        summary: row.disbursement_description || `${topName} (${topCid}) cycle ${cycle || ''}`.trim(),
        billOrCommittee: topName,
        filingType: 'FEC Sch. B',
        source: 'openfec',
        url,
        createdAt: new Date().toISOString(),
      });
    }
  }

  const out = { receipts, discoveredNodes, discoveredEdges };
  setCachedValue(cacheKey, out);
  return { ...out, usingDemoKey: effectiveIsDemo, cached: false };
}

// ============================================================
// 8. UNIFIED DOSSIER LOOKUP (Concurrent with graceful fallback)
// ============================================================
export async function buildEntityDossier(input: {
  entityName: string;
  entityId?: string;
  cik?: string;
  ein?: string;
  force?: boolean;
}): Promise<IntelDossierResult> {
  const entityName = input.entityName.trim();
  if (!entityName) throw new Error('entityName is required.');

  const force = Boolean(input.force);
  const sources: IntelSourceStatus[] = [];
  const receipts: IntelReceipt[] = [];
  const discoveredNodes: MoneyMapNode[] = [];
  const discoveredEdges: MoneyMapEdge[] = [];

  let resolvedCik = input.cik ? padCik(input.cik) : '';
  let resolvedEin = input.ein ? input.ein.replace(/\D/g, '') : '';
  let resolvedLei: string | undefined;
  let jurisdiction: string | undefined;
  let revolvingDoorCount = 0;

  const timed = async <T>(source: IntelSourceName, fn: () => Promise<T>, onOk: (val: T) => { count: number; cached: boolean; note?: string }) => {
    const start = Date.now();
    try {
      const val = await fn();
      const meta = onOk(val);
      sources.push({
        source,
        ok: true,
        count: meta.count,
        cached: meta.cached,
        latencyMs: Date.now() - start,
        note: meta.note,
      });
    } catch (err) {
      sources.push({
        source,
        ok: false,
        count: 0,
        cached: false,
        latencyMs: Date.now() - start,
        error: err instanceof Error ? err.message.slice(0, 180) : String(err).slice(0, 180),
      });
    }
  };

  await Promise.allSettled([
    timed(
      'sec_edgar',
      async () => {
        let cik = resolvedCik;
        let searchCached = false;
        if (!cik) {
          const hit = await searchSecEntities(entityName, force);
          searchCached = hit.cached;
          if (hit.results[0]?.cik) cik = hit.results[0].cik;
        }
        if (!cik) return { cik: '', filings: [] as IntelReceipt[], cached: searchCached, note: 'No public SEC CIK match' };
        const res = await getSecFilings(cik, force);
        return { cik: res.cik, filings: res.filings, cached: res.cached };
      },
      (val) => {
        if (val.cik) resolvedCik = val.cik;
        receipts.push(...val.filings);
        return { count: val.filings.length, cached: val.cached, note: val.note };
      }
    ),
    timed(
      'usaspending',
      () => searchFederalContracts(entityName, force),
      (val) => {
        receipts.push(...val.awards);
        return { count: val.awards.length, cached: val.cached };
      }
    ),
    timed(
      'propublica_990',
      () => searchNonprofits(entityName, resolvedEin, force),
      (val) => {
        if (val.resolvedEin && !resolvedEin) resolvedEin = val.resolvedEin;
        receipts.push(...val.filings);
        return { count: val.filings.length, cached: val.cached };
      }
    ),
    timed(
      'littlesis',
      () => searchLittleSis(entityName, force),
      (val) => {
        receipts.push(...val.receipts);
        discoveredNodes.push(...val.discoveredNodes);
        discoveredEdges.push(...val.discoveredEdges);
        return { count: val.receipts.length, cached: val.cached };
      }
    ),
    timed(
      'gleif',
      () => searchGleif(entityName, force),
      (val) => {
        if (val.resolvedLei) resolvedLei = val.resolvedLei;
        if (val.jurisdiction) jurisdiction = val.jurisdiction;
        receipts.push(...val.receipts);
        discoveredNodes.push(...val.discoveredNodes);
        discoveredEdges.push(...val.discoveredEdges);
        return { count: val.receipts.length, cached: val.cached };
      }
    ),
    timed(
      'senate_lda',
      () => searchSenateLobbying(entityName, force),
      (val) => {
        receipts.push(...val.receipts);
        discoveredNodes.push(...val.discoveredNodes);
        discoveredEdges.push(...val.discoveredEdges);
        revolvingDoorCount += val.revolvingDoorCount;
        return {
          count: val.receipts.length,
          cached: val.cached,
          note: val.revolvingDoorCount > 0 ? `${val.revolvingDoorCount} covered official(s)` : undefined,
        };
      }
    ),
    timed(
      'openfec',
      () => searchOpenFec(entityName, force),
      (val) => {
        receipts.push(...val.receipts);
        discoveredNodes.push(...val.discoveredNodes);
        discoveredEdges.push(...val.discoveredEdges);
        return {
          count: val.receipts.length,
          cached: val.cached,
          note: val.usingDemoKey ? 'DEMO_KEY' : undefined,
        };
      }
    ),
  ]);

  const contractsUsd = receipts
    .filter((r) => r.source === 'usaspending' && typeof r.amountUsd === 'number')
    .reduce((acc, r) => acc + (r.amountUsd || 0), 0);
  const lobbyingUsd = receipts
    .filter((r) => r.source === 'senate_lda' && typeof r.amountUsd === 'number')
    .reduce((acc, r) => acc + (r.amountUsd || 0), 0);
  const pacUsd = receipts
    .filter((r) => r.source === 'openfec' && typeof r.amountUsd === 'number')
    .reduce((acc, r) => acc + (r.amountUsd || 0), 0);
  const nonprofitRevUsd = receipts
    .filter((r) => r.source === 'propublica_990' && typeof r.amountUsd === 'number')
    .slice(0, 1)
    .reduce((acc, r) => acc + (r.amountUsd || 0), 0);

  const fetchedAt = new Date().toISOString();
  mergeDiscoveredGraph(discoveredNodes, discoveredEdges);

  let updatedEntity: WatchlistEntity | undefined;
  const targetId = input.entityId || loadWatchlist().find((e) => e.name.toLowerCase() === entityName.toLowerCase())?.id;
  if (targetId) {
    const updated = updateWatchlistEntity(targetId, {
      ...(resolvedCik ? { cik: resolvedCik } : {}),
      ...(resolvedEin ? { ein: resolvedEin } : {}),
      ...(resolvedLei ? { lei: resolvedLei } : {}),
      ...(jurisdiction ? { jurisdiction } : {}),
      receipts,
      lastPulledAt: fetchedAt,
      totalContractsUsd: contractsUsd,
      totalLobbyingUsd: lobbyingUsd,
      totalPacUsd: pacUsd,
      totalGrantsOrRevUsd: nonprofitRevUsd,
      revolvingDoorCount,
    });
    if (updated) updatedEntity = updated;
  }

  return {
    entityName,
    resolvedCik: resolvedCik || undefined,
    resolvedEin: resolvedEin || undefined,
    resolvedLei,
    jurisdiction,
    fetchedAt,
    sources,
    receipts,
    discoveredNodes,
    discoveredEdges,
    totals: {
      contractsUsd,
      lobbyingUsd,
      pacUsd,
      nonprofitRevUsd,
      revolvingDoorCount,
    },
    updatedEntity,
  };
}

// ============================================================
// 9. FOLLOW THE MONEY AI BRIEF (Uses Existing LLM Auto-Failover)
// ============================================================
export async function generateFollowTheMoneyBrief(input: {
  entityId?: string;
  entityName: string;
  receipts: IntelReceipt[];
  notes?: string;
}): Promise<{ brief: string; updatedAt: string; updatedEntity?: WatchlistEntity }> {
  const settings = getAppSettings();
  const receiptDigest = input.receipts.slice(0, 45).map((r, i) => {
    const parts = [
      `[${i + 1}] source=${r.source}`,
      `type=${r.type}`,
      `title=${r.title}`,
      r.counterparty ? `counterparty=${r.counterparty}` : '',
      typeof r.amountUsd === 'number' ? `amount_usd=${r.amountUsd}` : '',
      r.date ? `date=${r.date}` : '',
      r.revolvingDoor ? `REVOLVING_DOOR=${r.coveredOfficial || 'YES'}` : '',
      r.summary ? `details=${r.summary}` : '',
      r.url ? `url=${r.url}` : '',
    ].filter(Boolean);
    return parts.join(' | ');
  });

  const prompt = [
    `ENTITY: ${input.entityName}`,
    input.notes ? `INVESTIGATOR NOTES: ${input.notes}` : '',
    `PRIMARY-SOURCE RECEIPTS COUNT: ${input.receipts.length}`,
    '',
    receiptDigest.length > 0
      ? `RAW RECEIPTS:\n${receiptDigest.join('\n')}`
      : 'RAW RECEIPTS: None attached yet. Explicitly flag all sections as missing data requiring live API pulls.',
    '',
    'Produce the complete Follow the Money brief using the 6 required markdown sections. Do not invent any figures not present in RAW RECEIPTS.',
  ]
    .filter((l) => l !== '')
    .join('\n');

  const brief = await callLlm(
    {
      provider: settings.agents.auditor.provider || 'gemini',
      model: settings.agents.auditor.model || 'gemini-helium',
      systemInstruction: FOLLOW_THE_MONEY_SYSTEM_PROMPT,
      prompt,
      sessionId: `intel-brief-${slugifyEntityId(input.entityName)}`,
    },
    settings
  );

  const updatedAt = new Date().toISOString();
  let updatedEntity: WatchlistEntity | undefined;
  if (input.entityId) {
    const u = updateWatchlistEntity(input.entityId, {
      aiBrief: brief,
      aiBriefUpdatedAt: updatedAt,
    });
    if (u) updatedEntity = u;
  }

  return { brief, updatedAt, updatedEntity };
}
