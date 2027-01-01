export type NodeKind = 'person' | 'org' | 'event' | 'receipt' | 'note' | 'claim' | 'flight';
export type NodeStatus = 'confirmed' | 'draft' | 'flagged' | 'archived';
export type EdgeStatus = 'confirmed' | 'draft' | 'cut';
export type AgentKind = 'harvester' | 'connector' | 'auditor' | 'flight_correlator' | 'roundtable';

export type AiProviderId = 'gemini' | 'groq' | 'openrouter' | 'deepseek' | 'nanogpt' | 'custom';
export type StorageMode = 'local' | 'hetzner_mount' | 'webdav' | 's3';

export type RoutingStrategy = 'strict_priority' | 'round_robin' | 'random_healthy';
export type DailyQuotaCooldownMode = 'hours' | 'midnight_local';
export type LlmKeyHealthStatus =
  | 'active'
  | 'cooldown'
  | 'disabled'
  | 'auth_error'
  | 'quota_cap'
  | 'error'
  | 'untested';

export type BrowserUserAgentMode = 'default' | 'desktop_chrome' | 'minimal_reader' | 'mobile_safari';
export type SearchFreshness = 'any' | 'day' | 'week' | 'month' | 'year';

export interface AgentModelConfig {
  provider: AiProviderId;
  model: string;
}

export interface RoundtableParticipant {
  id: string;
  name: string;
  role: string;
  provider: AiProviderId;
  model: string;
}

export interface AppSettings {
  storageMode: StorageMode;
  vaultMountPath: string;
  maxUploadMb: number;
  providers: {
    gemini: { defaultModel: string };
    groq?: { baseUrl: string; defaultModel: string };
    openrouter?: { baseUrl: string; defaultModel: string };
    deepseek: { baseUrl: string; defaultModel: string };
    nanogpt: { baseUrl: string; defaultModel: string };
    custom: { baseUrl: string; defaultModel: string };
  };
  agents: {
    harvester: AgentModelConfig;
    connector: AgentModelConfig;
    auditor: AgentModelConfig;
    flight_correlator: AgentModelConfig;
  };
  roundtable: {
    enabled: boolean;
    rounds: number;
    participants: RoundtableParticipant[];
    synthesizer: AgentModelConfig;
  };
}

export interface LlmFailoverSettings {
  strategy: RoutingStrategy;
  autoFallback: boolean;
  maxRetries: number;
  timeoutSec: number;
  rateLimitCooldownSec: number;
  dailyQuotaMode: DailyQuotaCooldownMode;
  dailyQuotaCooldownHours: number;
  serverErrorCooldownSec: number;
  stickySession: boolean;
  autoSwitchNotifications: boolean;
  pinnedKeyId: string | null;
}

export interface LlmGenerationParams {
  temperature: number;
  maxOutputTokens: number;
  topP: number;
  streamResponses: boolean;
  systemPromptOverride: string;
}

export interface BrowserSettings {
  homeUrl: string;
  maxContextChars: number;
  includeYoutubeTimestamps: boolean;
  userAgentMode: BrowserUserAgentMode;
}

export interface LlmApiKeyPublic {
  id: string;
  provider: AiProviderId;
  label: string;
  maskedKey: string;
  hasKey: boolean;
  model: string;
  baseUrl: string;
  useKeygate?: boolean;
  authHeader?: string;
  enabled: boolean;
  priority: number;
  cooldownOverrideSec: number | null;
  maxRpm: number | null;
  dailyLimit: number | null;
  status: LlmKeyHealthStatus;
  lastError?: string;
  lastLatencyMs: number | null;
  lastTestedAt?: string;
  cooldownUntil: number | null;
  requestsToday: number;
  errorsToday: number;
  isEnvFallback?: boolean;
}

export interface LlmSwitchEvent {
  fromLabel: string;
  toLabel: string;
  provider: AiProviderId;
  reason: string;
  timestamp: string;
}

export interface LlmConfigPublic {
  configPath: string;
  failover: LlmFailoverSettings;
  tuning: LlmGenerationParams;
  browser: BrowserSettings;
  keys: LlmApiKeyPublic[];
  providerMeta: Record<
    AiProviderId,
    { label: string; defaultBaseUrl: string; envVar: string; envConfigured: boolean; suggestedModels: string[] }
  >;
  lastSwitchEvent: LlmSwitchEvent | null;
}

export interface LlmLiveStatus {
  activeKeyId: string | null;
  activeProvider: AiProviderId | null;
  activeKeyLabel: string;
  activeModel: string;
  healthyBackups: number;
  totalEnabled: number;
  strategy: RoutingStrategy;
  autoFallback: boolean;
  pinnedKeyId: string | null;
  availableKeys: Array<{
    id: string;
    provider: AiProviderId;
    label: string;
    model: string;
    status: LlmKeyHealthStatus;
    cooldownUntil: number | null;
    isEnvFallback?: boolean;
  }>;
  lastSwitchEvent: LlmSwitchEvent | null;
}

export interface ProviderStatus {
  id: AiProviderId;
  label: string;
  configured: boolean;
  envVarName: string;
  baseUrl: string;
  defaultModel: string;
  suggestedModels: string[];
}

export interface StorageStatus {
  mode: StorageMode;
  activePath: string;
  accessible: boolean;
  writable: boolean;
  freeBytes: number | null;
  totalBytes: number | null;
  webdavConfigured: boolean;
  s3Configured: boolean;
  envHints: string[];
  message: string;
}

export interface RoundtableMessage {
  round: number;
  participantId: string;
  name: string;
  role: string;
  provider: AiProviderId;
  model: string;
  content: string;
  timestamp: string;
  error?: boolean;
}

export interface RoundtableProposedLead {
  type: 'node' | 'edge';
  title?: string;
  kind?: NodeKind;
  summary?: string;
  source_id?: string;
  target_id?: string;
  label?: string;
  reason?: string;
}

export interface RoundtableRun {
  id: string;
  topic: string;
  target_node_id: string | null;
  rounds: number;
  participants: RoundtableParticipant[];
  transcript: RoundtableMessage[];
  synthesis: string;
  proposed_leads: RoundtableProposedLead[];
  status: 'completed' | 'error';
  created_at: string;
}

export interface ScoreBreakdown {
  timing: {
    score: number;
    max: number;
    notes: string[];
    overlaps: Array<{ nodeId: string; title: string; hoursApart: number }>;
  };
  echo: {
    score: number;
    max: number;
    notes: string[];
    matches: Array<{ nodeId: string; title: string; sharedPhrases: string[] }>;
  };
  flip: {
    score: number;
    max: number;
    notes: string[];
    revisions: number;
    hashChanged: boolean;
  };
  graph: {
    score: number;
    max: number;
    notes: string[];
    degree: number;
    minHopsToHub: number | null;
  };
}

export interface VaultFile {
  id: string;
  original_name: string;
  stored_name: string;
  mime_type: string;
  size_bytes: number;
  sha256_hash: string;
  prev_sha256_hash: string | null;
  version_count: number;
  extracted_text: string;
  storage_dir: string;
  created_at: string;
}

export interface NodeRevision {
  id: string;
  node_id: string;
  sha256_hash: string;
  snapshot_text: string;
  diff_note: string;
  created_at: string;
}

export interface WallNode {
  id: string;
  title: string;
  kind: NodeKind;
  body: string;
  summary: string;
  x: number;
  y: number;
  z_index: number;
  status: NodeStatus;
  source_url: string;
  event_date: string;
  sha256_hash: string;
  prev_sha256_hash: string | null;
  hash_changed: number;
  vault_file_id: string | null;
  vault_file?: VaultFile | null;
  entities: string[];
  claims: string[];
  signal_score: number;
  score_timing: number;
  score_echo: number;
  score_flip: number;
  score_graph: number;
  score_breakdown: ScoreBreakdown;
  created_by_agent: string | null;
  created_at: string;
  updated_at: string;
}

export interface WallEdge {
  id: string;
  source_id: string;
  target_id: string;
  label: string;
  status: EdgeStatus;
  agent_reason: string;
  weight: number;
  created_by_agent: string | null;
  created_at: string;
}

export interface AgentRun {
  id: string;
  agent: AgentKind;
  status: 'completed' | 'error';
  target_id: string | null;
  summary: string;
  findings: Record<string, unknown>;
  created_at: string;
}

export interface FlightLog {
  id: string;
  callsign: string;
  tail_number: string;
  operator: string;
  origin_code: string;
  dest_code: string;
  origin_name: string;
  dest_name: string;
  origin_lat: number;
  origin_lon: number;
  dest_lat: number;
  dest_lon: number;
  departure_date: string;
  arrival_date: string;
  altitude_ft: number;
  notes: string;
  correlated_node_ids: string[];
  source_vault_file_id: string | null;
  created_at: string;
}

export interface FlightCorrelation {
  flightId: string;
  callsign: string;
  tailNumber: string;
  route: string;
  departureDate: string;
  matchedNodes: Array<{
    nodeId: string;
    title: string;
    kind: NodeKind;
    signalScore: number;
    reason: string;
    hoursApart: number | null;
    matchType: 'timing' | 'entity' | 'location';
  }>;
}

export interface SearchHit {
  id: string;
  title: string;
  kind: NodeKind;
  status: NodeStatus;
  signal_score: number;
  event_date: string;
  snippet: string;
  vault_file_id: string | null;
  hit_type: 'node' | 'flight';
  x?: number;
  y?: number;
}

export interface WorkspaceStats {
  nodes: number;
  draftNodes: number;
  highSignalNodes: number;
  flaggedNodes: number;
  edges: number;
  confirmedEdges: number;
  draftEdges: number;
  vaultFiles: number;
  vaultBytes: number;
  flights: number;
  dbSizeBytes: number;
  vaultDir: string;
  dbPath: string;
}

export interface AirportHub {
  code: string;
  name: string;
  lat: number;
  lon: number;
}

export interface WorkspaceSnapshot {
  nodes: WallNode[];
  edges: WallEdge[];
  vaultFiles: VaultFile[];
  agentRuns: AgentRun[];
  flights: FlightLog[];
  roundtableRuns: RoundtableRun[];
  stats: WorkspaceStats;
}

export type SearchProviderId = 'tavily' | 'brave' | 'serper' | 'exa' | 'perplexity' | 'searxng';

export interface SearchTuningSettings {
  maxResults: number;
  safeSearch: boolean;
  freshness: SearchFreshness;
  autoFeedTopN: number;
}

export interface SearchApiKeyPublic {
  id: string;
  label: string;
  maskedKey: string;
  hasKey: boolean;
  enabled: boolean;
  priority: number;
  baseUrl?: string;
  useKeygate?: boolean;
  authHeader?: string;
  cooldownOverrideSec: number | null;
  lastStatus?: 'ok' | 'rate_limited' | 'auth_error' | 'error';
  lastError?: string;
  lastLatencyMs: number | null;
  lastTestedAt?: string;
  cooldownUntil: number | null;
  cooldownActive?: boolean;
  requestsToday: number;
  errorsToday: number;
}

export interface SearchProviderConfigPublic {
  id: SearchProviderId;
  label: string;
  description: string;
  envVar: string;
  envConfigured: boolean;
  requiresBaseUrl?: boolean;
  keyOptional?: boolean;
  enabled: boolean;
  baseUrl: string;
  defaultBaseUrl: string;
  useKeygate?: boolean;
  authHeader?: string;
  keys: SearchApiKeyPublic[];
}

export interface SearchConfigPublic {
  providerOrder: SearchProviderId[];
  providers: Record<SearchProviderId, SearchProviderConfigPublic>;
  tuning: SearchTuningSettings;
  configPath: string;
}

export interface WebSearchResult {
  title: string;
  url: string;
  snippet: string;
  sourceProvider: SearchProviderId;
}

export interface WebSearchResponse {
  query: string;
  results: WebSearchResult[];
  usedProvider: SearchProviderId;
  usedKeyLabel: string;
  fallbackTriggered: boolean;
  attempts: Array<{
    provider: SearchProviderId;
    keyLabel: string;
    status: 'ok' | 'rate_limited' | 'auth_error' | 'error';
    error?: string;
  }>;
}

export interface GrabbedPageResult {
  url: string;
  kind: 'page' | 'youtube';
  title: string;
  byline?: string;
  siteName?: string;
  durationSec?: number;
  excerpt: string;
  text: string;
  source: 'readability' | 'cheerio' | 'plain' | 'yt-dlp' | 'captions' | 'metadata';
  charCount: number;
}

export interface AiContextItem {
  id: string;
  kind: 'page' | 'youtube' | 'search';
  title: string;
  url: string;
  content: string;
  sourceLabel?: string;
  capturedAt: string;
}

export type NewsFeedType = 'newsapi_org' | 'thenewsapi' | 'rss' | 'custom_json';
export type NewsFeedStatus = 'ok' | 'auth_error' | 'rate_limited' | 'error' | 'untested';
export type NewsWallLayoutMode = 'grid' | 'columns' | 'compact';

export interface NewsFeedPublic {
  id: string;
  name: string;
  type: NewsFeedType;
  enabled: boolean;
  priority: number;
  endpointUrl: string;
  defaultEndpointUrl?: string;
  useKeygate?: boolean;
  authHeader?: string;
  maskedKey: string;
  hasKey: boolean;
  isEnvFallback?: boolean;
  query: string;
  category: string;
  country: string;
  language: string;
  limit: number;
  refreshIntervalMin: number;
  detailLevel: 1 | 2 | 3;
  priorityWeight: number;
  status: NewsFeedStatus;
  lastError?: string;
  lastFetchedAt: string | null;
  lastLatencyMs: number | null;
  articleCount: number;
  requestsToday: number;
}

export interface NewsWallSettings {
  autoRefreshEnabled: boolean;
  layoutMode: NewsWallLayoutMode;
  defaultDetailLevel: 1 | 2 | 3;
}

export interface NewsWallConfigPublic {
  configPath: string;
  feeds: NewsFeedPublic[];
  wallSettings: NewsWallSettings;
}

export interface NewsArticle {
  id: string;
  feedId: string;
  feedName: string;
  feedType: NewsFeedType;
  title: string;
  description: string;
  content: string;
  url: string;
  imageUrl: string;
  sourceName: string;
  author: string;
  publishedAt: string;
  category: string;
  language: string;
  priorityWeight: number;
}

export interface NewsFeedFetchSummary {
  feedId: string;
  name: string;
  type: NewsFeedType;
  status: NewsFeedStatus;
  count: number;
  lastFetchedAt: string | null;
  lastLatencyMs: number | null;
  cached: boolean;
  error?: string;
}

export interface NewsWallArticlesResponse {
  articles: NewsArticle[];
  feedSummaries: NewsFeedFetchSummary[];
  fetchedAt: string;
}

// ============================================================
// FOLLOW THE MONEY (INTEL APIs, WATCHLIST & CONNECTION MAP)
// ============================================================

export type IntelCategory =
  | 'asset_manager'
  | 'banking'
  | 'policy'
  | 'foundation'
  | 'defense_tech'
  | 'gov_agency'
  | 'politician'
  | 'lobbying_firm'
  | 'parent_org'
  | 'other';

export type IntelEdgeType =
  | 'owns_13f'
  | 'federal_contract'
  | 'grant_990'
  | 'lobbying_spend'
  | 'pac_donation'
  | 'revolving_door'
  | 'board_overlap'
  | 'parent_subsidiary';

export type IntelSourceName =
  | 'sec_edgar'
  | 'usaspending'
  | 'propublica_990'
  | 'littlesis'
  | 'gleif'
  | 'senate_lda'
  | 'openfec'
  | 'manual';

export interface IntelReceipt {
  id: string;
  source: IntelSourceName;
  type: string;
  title: string;
  counterparty?: string;
  amountUsd?: number | null;
  date?: string;
  url: string;
  summary?: string;
  revolvingDoor?: boolean;
  coveredOfficial?: string;
  billsOrAgencies?: string[];
  cycle?: string;
  filingId?: string;
}

export interface WatchlistEntity {
  id: string;
  name: string;
  category: IntelCategory;
  ticker?: string;
  cik?: string;
  ein?: string;
  lei?: string;
  jurisdiction?: string;
  tags: string[];
  notes: string;
  isBaseline?: boolean;
  lastPulledAt?: string | null;
  receiptCount: number;
  receipts: IntelReceipt[];
  totalContractsUsd?: number;
  totalLobbyingUsd?: number;
  totalGrantsOrRevUsd?: number;
  totalPacUsd?: number;
  revolvingDoorCount?: number;
  aiBrief?: string;
  aiBriefUpdatedAt?: string | null;
  createdAt: string;
  updatedAt: string;
}

export interface MoneyMapNode {
  id: string;
  label: string;
  category: IntelCategory;
  inWatchlist: boolean;
  watchlistId?: string;
  cik?: string;
  ein?: string;
  lei?: string;
  receiptCount: number;
  revolvingDoorCount?: number;
  totalAmountUsd?: number;
}

export interface MoneyMapEdge {
  id: string;
  sourceId: string;
  sourceLabel: string;
  targetId: string;
  targetLabel: string;
  type: IntelEdgeType;
  amountUsd?: number | null;
  date?: string;
  summary?: string;
  billOrCommittee?: string;
  filingType?: string;
  source: IntelSourceName;
  url: string;
  revolvingDoor?: boolean;
  manual?: boolean;
  createdAt: string;
}

export interface IntelSourceStatus {
  source: IntelSourceName;
  ok: boolean;
  count: number;
  cached: boolean;
  latencyMs: number;
  error?: string;
  note?: string;
}

export interface IntelDossierResult {
  entityName: string;
  resolvedCik?: string;
  resolvedEin?: string;
  resolvedLei?: string;
  jurisdiction?: string;
  fetchedAt: string;
  sources: IntelSourceStatus[];
  receipts: IntelReceipt[];
  discoveredNodes: MoneyMapNode[];
  discoveredEdges: MoneyMapEdge[];
  totals: {
    contractsUsd: number;
    lobbyingUsd: number;
    pacUsd: number;
    nonprofitRevUsd: number;
    revolvingDoorCount: number;
  };
  updatedEntity?: WatchlistEntity;
}

export interface GatewayConfigPublic {
  configPath: string;
  enabled: boolean;
  baseUrl: string;
  hasApiKey: boolean;
  maskedKey: string;
  authHeader: string;
  authPrefix: string;
  queryParamKey: string;
  allowPrivateHost: boolean;
  envConfigured: boolean;
  lastTestedAt: string | null;
  lastTestOk: boolean | null;
  lastTestStatus: number | null;
  lastLatencyMs: number | null;
  lastTestError?: string;
}

export interface IntelConnectorConfigPublic {
  id: Exclude<IntelSourceName, 'manual'>;
  label: string;
  enabled: boolean;
  endpointUrl: string;
  defaultEndpointUrl: string;
  secondaryUrl?: string;
  defaultSecondaryUrl?: string;
  hasApiKey: boolean;
  maskedKey: string;
  authHeader: string;
  useKeygate: boolean;
  requiresKey: boolean;
  note: string;
}

export interface IntelConfigPublic {
  configPath: string;
  watchlistPath: string;
  edgesPath: string;
  cachePath: string;
  secUserAgent: string;
  cacheTtlMinutes: number;
  openFec: {
    hasCustomKey: boolean;
    maskedKey: string;
    usingDemoKey: boolean;
    envConfigured: boolean;
  };
  littleSis: {
    hasCustomKey: boolean;
    maskedKey: string;
    envConfigured: boolean;
  };
  connectors: IntelConnectorConfigPublic[];
  cacheEntries: number;
}

// ============================================================
// OPENSKY NETWORK & LIVE ADS-B FLIGHT RADAR
// ============================================================

export type OpenSkyAuthMode = 'anonymous' | 'basic' | 'oauth2';
export type OpenSkyRegionId =
  | 'global'
  | 'north_america'
  | 'europe'
  | 'socal'
  | 'northeast'
  | 'pnw'
  | 'pacific';

export interface LiveAircraft {
  hex: string;
  callsign: string;
  originCountry?: string;
  registration?: string;
  aircraftType?: string;
  lat: number;
  lon: number;
  altFt: number | null;
  onGround: boolean;
  speedKts: number;
  heading: number;
  verticalRateFpm: number | null;
  squawk?: string;
  category?: string;
  emergency?: string;
  lastContact: number;
  source: 'opensky' | 'adsb_lol';
}

export interface OpenSkyLiveResponse {
  time: number;
  count: number;
  totalSeen: number;
  source: 'opensky' | 'adsb_lol';
  fallbackUsed: boolean;
  fallbackReason?: string;
  region: OpenSkyRegionId;
  cached: boolean;
  pollIntervalSec: number;
  aircraft: LiveAircraft[];
}

export interface HistoricalAircraftLeg {
  icao24: string;
  callsign: string;
  firstSeen: number;
  lastSeen: number;
  estDepartureAirport: string | null;
  estArrivalAirport: string | null;
  estDepartureAirportHorizDistance: number | null;
  estArrivalAirportHorizDistance: number | null;
}

export interface AircraftTrackWaypoint {
  time: number;
  lat: number;
  lon: number;
  altFt: number | null;
  heading: number | null;
  onGround: boolean;
}

export interface AircraftTrackResponse {
  icao24: string;
  callsign: string;
  startTime: number;
  endTime: number;
  path: AircraftTrackWaypoint[];
  source: 'opensky';
  cached: boolean;
}

export interface OpenSkyConfigPublic {
  configPath: string;
  enabled: boolean;
  baseUrl: string;
  defaultBaseUrl: string;
  tokenUrl: string;
  defaultTokenUrl: string;
  fallbackBaseUrl: string;
  defaultFallbackBaseUrl: string;
  useFallback: boolean;
  authMode: OpenSkyAuthMode;
  username: string;
  hasPassword: boolean;
  maskedPassword: string;
  clientId: string;
  hasClientSecret: boolean;
  maskedClientSecret: string;
  useKeygate: boolean;
  authHeader: string;
  pollIntervalSec: number;
  maxAircraft: number;
  envConfigured: boolean;
  effectiveAuthMode: OpenSkyAuthMode;
  lastTestedAt: string | null;
  lastOpenSkyOk: boolean | null;
  lastOpenSkyStatus: number | null;
  lastOpenSkyError?: string;
  lastFallbackOk: boolean | null;
  lastFallbackStatus: number | null;
  lastLatencyMs: number | null;
}

