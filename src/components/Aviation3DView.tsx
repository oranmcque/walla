import { useCallback, useEffect, useMemo, useRef, useState, type FormEvent } from 'react';
import * as THREE from 'three';
import { OrbitControls } from 'three/examples/jsm/controls/OrbitControls.js';
import { RoomEnvironment } from 'three/examples/jsm/environments/RoomEnvironment.js';
import type { GeometryCollection, Topology } from 'topojson-specification';
import worldAtlasRaw from 'world-atlas/countries-110m.json';
import {
  BookmarkPlus,
  ChevronDown,
  ChevronUp,
  ExternalLink,
  History,
  PanelRightClose,
  PanelRightOpen,
  Plane,
  Play,
  Plus,
  Radar,
  RefreshCw,
  Route,
  Search,
  Settings,
  Sparkles,
  Trash2,
  Upload,
  X,
} from 'lucide-react';
import type {
  AircraftTrackResponse,
  AirportHub,
  FlightCorrelation,
  FlightLog,
  HistoricalAircraftLeg,
  LiveAircraft,
  OpenSkyLiveResponse,
  OpenSkyRegionId,
} from '../types';
import {
  DEFAULT_HUBS,
  DEG2RAD,
  DISK_R,
  FLIGHT_NETWORK,
  GLOBE_R,
  altitudeColor,
  createAircraftGeometry,
  createAtmosphereMaterial,
  createBumpTexture,
  createEquirectangularTexture,
  createGleasonTexture,
  createStarfield,
  extrapolatePosition,
  findNearestHubCode,
  haversineNM,
  initialBearing,
  latLonToGleason,
  latLonToLambert,
  latLonToSphere,
  rhumbDistanceNM,
  sampleGreatCircle,
  sampleRhumbLine,
  type HubCoords,
  type ProjMode,
} from './aviationMath';

const MAX_AIRCRAFT = 600;

const REGION_OPTIONS: Array<{ id: OpenSkyRegionId; label: string }> = [
  { id: 'global', label: 'Global Hubs' },
  { id: 'north_america', label: 'North America' },
  { id: 'europe', label: 'Europe' },
  { id: 'socal', label: 'SoCal / LAX' },
  { id: 'northeast', label: 'Northeast / NYC' },
  { id: 'pnw', label: 'Pacific NW / ALW' },
  { id: 'pacific', label: 'Pacific Rim' },
];

// Module-scope scratch math objects to eliminate per-frame GC allocations
const _vA = new THREE.Vector3();
const _vB = new THREE.Vector3();
const _p = new THREE.Vector3();
const _pFwd = new THREE.Vector3();
const _pUp = new THREE.Vector3();
const _fwd = new THREE.Vector3();
const _up = new THREE.Vector3();
const _right = new THREE.Vector3();
const _scaleVec = new THREE.Vector3();
const _quat = new THREE.Quaternion();
const _basis = new THREE.Matrix4();
const _instanceMat = new THREE.Matrix4();
const _tmpColor = new THREE.Color();
const _ringUp = new THREE.Vector3(0, 0, 1);
const _originPos = new THREE.Vector3();
const _pointerNdc = new THREE.Vector2();
const _raycaster = new THREE.Raycaster();

function projectGeoTo(
  lat: number,
  lon: number,
  elev: number,
  mode: ProjMode,
  gleasonVisible: boolean,
  morphFactor: number,
  unrollFactor: number,
  out: THREE.Vector3
): THREE.Vector3 {
  if (morphFactor > 0.001) {
    latLonToSphere(lat, lon, GLOBE_R + elev, _vA);
    latLonToGleason(lat, lon, elev, _vB);
    return out.copy(_vA).lerp(_vB, morphFactor);
  }
  if (mode === 'lambert' && !gleasonVisible) {
    return latLonToLambert(lat, lon, unrollFactor, elev, out);
  }
  if (mode === 'azimuthal' || gleasonVisible) {
    return latLonToGleason(lat, lon, elev, out);
  }
  return latLonToSphere(lat, lon, GLOBE_R + elev, out);
}

function formatUtcTimestamp(unixSec: number): string {
  if (!unixSec) return '—';
  return new Date(unixSec * 1000).toISOString().slice(0, 16).replace('T', ' ') + 'Z';
}

function aircraftElevation(ac: LiveAircraft): number {
  if (ac.onGround || ac.altFt === null || ac.altFt <= 200) return 0.06;
  return 0.08 + Math.min(0.46, (Math.max(0, ac.altFt) / 45000) * 0.42);
}

interface Aviation3DViewProps {
  flights: FlightLog[];
  hubs: AirportHub[];
  onRefreshFlights: () => Promise<void>;
  onJumpToNode: (nodeId: string) => void;
  onRunAiCorrelate: () => Promise<void>;
  onOpenAviationSettings?: () => void;
  busyAgent: string | null;
}

export function Aviation3DView({
  flights,
  hubs,
  onRefreshFlights,
  onJumpToNode,
  onRunAiCorrelate,
  onOpenAviationSettings,
  busyAgent,
}: Aviation3DViewProps) {
  const mountRef = useRef<HTMLDivElement | null>(null);
  const [mode, setMode] = useState<ProjMode>('wgs84');
  const [gleasonVisible, setGleasonVisible] = useState(false);
  const [gleasonOpacity, setGleasonOpacity] = useState(1.0);
  const [morphFactor, setMorphFactor] = useState(0);
  const [unrollFactor, setUnrollFactor] = useState(0);
  const [reliefScale, setReliefScale] = useState(1.0);
  const [showLive, setShowLive] = useState(true);
  const [showTracks, setShowTracks] = useState(true);
  const [showNetwork, setShowNetwork] = useState(true);
  const [showFlightLogs, setShowFlightLogs] = useState(true);
  const [showAirports, setShowAirports] = useState(true);
  const [originCode, setOriginCode] = useState('SAN');
  const [destCode, setDestCode] = useState('GVA');
  const [plottedRoutes, setPlottedRoutes] = useState<Array<[string, string]>>([]);
  const [dockCollapsed, setDockCollapsed] = useState(() =>
    typeof window !== 'undefined' ? window.innerWidth < 768 : false
  );
  const [drawerOpen, setDrawerOpen] = useState(() =>
    typeof window !== 'undefined' ? window.innerWidth >= 1024 : true
  );
  const [drawerTab, setDrawerTab] = useState<'radar' | 'logs'>('radar');
  const [selectedFlightId, setSelectedFlightId] = useState<string | null>(null);
  const [correlations, setCorrelations] = useState<FlightCorrelation[]>([]);
  const [contextLost, setContextLost] = useState(false);

  // Live Radar state (OpenSky Network + adsb.lol failover)
  const [liveEnabled, setLiveEnabled] = useState(true);
  const [region, setRegion] = useState<OpenSkyRegionId>('global');
  const [sourcePref, setSourcePref] = useState<'auto' | 'opensky' | 'adsb_lol'>('auto');
  const [liveAircraft, setLiveAircraft] = useState<LiveAircraft[]>([]);
  const [liveMeta, setLiveMeta] = useState<{
    source: 'opensky' | 'adsb_lol' | null;
    fallbackUsed: boolean;
    fallbackReason?: string;
    totalSeen: number;
    time: number;
    pollIntervalSec: number;
    cached: boolean;
  }>({
    source: null,
    fallbackUsed: false,
    totalSeen: 0,
    time: 0,
    pollIntervalSec: 15,
    cached: false,
  });
  const [liveLoading, setLiveLoading] = useState(false);
  const [liveError, setLiveError] = useState<string | null>(null);
  const [radarSearch, setRadarSearch] = useState('');
  const [selectedHex, setSelectedHex] = useState<string | null>(null);
  const [hoveredAc, setHoveredAc] = useState<{
    ac: LiveAircraft;
    x: number;
    y: number;
  } | null>(null);

  // Selected aircraft track & historical legs
  const [activeTrack, setActiveTrack] = useState<AircraftTrackResponse | null>(null);
  const [trackLoading, setTrackLoading] = useState(false);
  const [trackError, setTrackError] = useState<string | null>(null);
  const [historicalLegs, setHistoricalLegs] = useState<HistoricalAircraftLeg[] | null>(null);
  const [legsLoading, setLegsLoading] = useState(false);
  const [legsError, setLegsError] = useState<string | null>(null);
  const [saveFeedback, setSaveFeedback] = useState<string | null>(null);

  // Add flight form state
  const [showAddFlight, setShowAddFlight] = useState(false);
  const [newCallsign, setNewCallsign] = useState('');
  const [newTail, setNewTail] = useState('');
  const [newOperator, setNewOperator] = useState('');
  const [newOrigin, setNewOrigin] = useState('SAN');
  const [newDest, setNewDest] = useState('GVA');
  const [newDate, setNewDate] = useState('2026-03-16T05:15');
  const [newNotes, setNewNotes] = useState('');
  const [flightStatusMsg, setFlightStatusMsg] = useState<string | null>(null);

  const hubMap = useMemo(() => {
    const m: Record<string, HubCoords> = { ...DEFAULT_HUBS };
    for (const h of hubs) {
      m[h.code] = { name: h.name, lat: h.lat, lon: h.lon };
    }
    return m;
  }, [hubs]);

  // Fetch live correlations for SQLite logs
  useEffect(() => {
    fetch('/api/flights')
      .then((r) => (r.ok ? r.json() : { correlations: [] }))
      .then((d) => setCorrelations(d.correlations || []))
      .catch(() => setCorrelations([]));
  }, [flights]);

  const corrMap = useMemo(() => {
    const map = new Map<string, FlightCorrelation>();
    for (const c of correlations) map.set(c.flightId, c);
    return map;
  }, [correlations]);

  // Filter live aircraft for radar list
  const filteredAircraft = useMemo(() => {
    const q = radarSearch.trim().toLowerCase();
    const list = q
      ? liveAircraft.filter(
          (a) =>
            a.callsign.toLowerCase().includes(q) ||
            a.hex.toLowerCase().includes(q) ||
            (a.registration || '').toLowerCase().includes(q) ||
            (a.aircraftType || '').toLowerCase().includes(q) ||
            (a.originCountry || '').toLowerCase().includes(q)
        )
      : liveAircraft;
    return [...list].sort((a, b) => (b.altFt ?? 0) - (a.altFt ?? 0));
  }, [liveAircraft, radarSearch]);

  const selectedAircraft = useMemo(
    () => (selectedHex ? liveAircraft.find((a) => a.hex === selectedHex) ?? null : null),
    [liveAircraft, selectedHex]
  );

  // Live poll timestamp for dead-reckoning interpolation
  const lastPollPerfRef = useRef<number>(typeof performance !== 'undefined' ? performance.now() : 0);

  const fetchLiveFlights = useCallback(
    async (force = false, signal?: AbortSignal) => {
      setLiveLoading(true);
      try {
        const params = new URLSearchParams({ region, source: sourcePref });
        if (force) params.set('force', '1');
        const res = await fetch(`/api/flights/opensky?${params.toString()}`, { signal });
        const data = (await res.json()) as OpenSkyLiveResponse & { error?: string };
        if (!res.ok) {
          setLiveError(data.error || `Radar request failed (${res.status})`);
          return;
        }
        setLiveError(null);
        setLiveAircraft(Array.isArray(data.aircraft) ? data.aircraft : []);
        setLiveMeta({
          source: data.source,
          fallbackUsed: Boolean(data.fallbackUsed),
          fallbackReason: data.fallbackReason,
          totalSeen: data.totalSeen ?? data.count ?? 0,
          time: data.time ?? Math.floor(Date.now() / 1000),
          pollIntervalSec: Math.max(10, Math.min(120, data.pollIntervalSec || 15)),
          cached: Boolean(data.cached),
        });
        lastPollPerfRef.current = performance.now();
      } catch (err) {
        if ((err as { name?: string }).name === 'AbortError') return;
        setLiveError(err instanceof Error ? err.message : 'Unable to reach flight radar endpoint.');
      } finally {
        setLiveLoading(false);
      }
    },
    [region, sourcePref]
  );

  useEffect(() => {
    if (!liveEnabled) return;
    const ctrl = new AbortController();
    void fetchLiveFlights(false, ctrl.signal);
    const intervalMs = Math.max(10, Math.min(120, liveMeta.pollIntervalSec || 15)) * 1000;
    const timer = window.setInterval(() => {
      void fetchLiveFlights(false);
    }, intervalMs);
    return () => {
      ctrl.abort();
      window.clearInterval(timer);
    };
  }, [liveEnabled, region, sourcePref, liveMeta.pollIntervalSec, fetchLiveFlights]);

  // Reset track/legs when switching selected aircraft
  useEffect(() => {
    setActiveTrack(null);
    setTrackError(null);
    setHistoricalLegs(null);
    setLegsError(null);
    setSaveFeedback(null);
  }, [selectedHex]);

  const handleLoadTrack = async (icao24: string) => {
    setTrackLoading(true);
    setTrackError(null);
    try {
      const res = await fetch(`/api/flights/opensky/track?icao24=${encodeURIComponent(icao24)}`);
      const data = await res.json();
      if (!res.ok) {
        setTrackError(data.error || 'Could not load OpenSky track breadcrumbs.');
        return;
      }
      if (!data.path || data.path.length === 0) {
        setTrackError('No active waypoint track returned for this airframe.');
        return;
      }
      setActiveTrack(data as AircraftTrackResponse);
      setShowTracks(true);
    } catch (err) {
      setTrackError(err instanceof Error ? err.message : 'Track request failed.');
    } finally {
      setTrackLoading(false);
    }
  };

  const handleLoadRecentLegs = async (icao24: string) => {
    setLegsLoading(true);
    setLegsError(null);
    try {
      const res = await fetch(
        `/api/flights/opensky/aircraft?icao24=${encodeURIComponent(icao24)}&hours=48`
      );
      const data = await res.json();
      if (!res.ok) {
        setLegsError(data.error || 'Historical legs require OpenSky account credentials.');
        return;
      }
      setHistoricalLegs(Array.isArray(data.flights) ? data.flights : []);
    } catch (err) {
      setLegsError(err instanceof Error ? err.message : 'Historical legs request failed.');
    } finally {
      setLegsLoading(false);
    }
  };

  const handleSaveAircraftToLog = async (ac: LiveAircraft) => {
    setSaveFeedback(null);
    let origin = findNearestHubCode(ac.lat, ac.lon, hubMap);
    let dest = origin;
    if (activeTrack && activeTrack.path.length >= 2) {
      const first = activeTrack.path[0];
      const last = activeTrack.path[activeTrack.path.length - 1];
      origin = findNearestHubCode(first.lat, first.lon, hubMap);
      dest = findNearestHubCode(last.lat, last.lon, hubMap);
    } else {
      // Pick nearest distinct hub along reverse track for clean great-circle arc display
      const projDest = extrapolatePosition(ac.lat, ac.lon, Math.max(300, ac.speedKts), ac.heading, 45 * 60);
      dest = findNearestHubCode(projDest.lat, projDest.lon, hubMap);
      if (dest === origin) {
        const alt = Object.keys(hubMap).find((k) => k !== origin);
        if (alt) dest = alt;
      }
    }

    const res = await fetch('/api/flights', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({
        callsign: ac.callsign || ac.hex.toUpperCase(),
        tail_number: ac.registration || ac.hex.toUpperCase(),
        operator: [ac.originCountry, ac.aircraftType].filter(Boolean).join(' · ') || ac.source.toUpperCase(),
        origin_code: origin,
        dest_code: dest,
        departure_date: new Date(ac.lastContact ? ac.lastContact * 1000 : Date.now()).toISOString(),
        altitude_ft: ac.altFt ?? 0,
        notes: `Captured from ${ac.source === 'opensky' ? 'OpenSky Network' : 'adsb.lol'} (${ac.hex.toUpperCase()}) at ${ac.lat.toFixed(3)}, ${ac.lon.toFixed(3)}, ${ac.speedKts} kts, hdg ${Math.round(ac.heading)}°${ac.squawk ? `, squawk ${ac.squawk}` : ''}.`,
      }),
    });
    const data = await res.json();
    if (!res.ok) {
      setSaveFeedback(data.error || 'Could not save flight log.');
      return;
    }
    setSaveFeedback(`Saved ${ac.callsign || ac.hex.toUpperCase()} (${origin} → ${dest}) to SQLite logs.`);
    await onRefreshFlights();
  };

  // Mutable ref holding scene state so React updates never rebuild WebGL
  const stateRef = useRef({
    mode,
    gleasonVisible,
    gleasonOpacity,
    morphFactor,
    unrollFactor,
    reliefScale,
    showLive,
    showTracks,
    showNetwork,
    showFlightLogs,
    showAirports,
    originCode,
    destCode,
    plottedRoutes,
    flights,
    selectedFlightId,
    liveAircraft,
    selectedHex,
    activeTrack,
    hubMap,
    animatingMorph: false,
    morphDir: 1,
  });

  const sceneApiRef = useRef<{
    rebuildRoutes: () => void;
    updateVisibility: () => void;
    updateMorph: () => void;
    updateLiveAircraft: () => void;
    startMorphAnim: () => void;
    focusGeo: (lat: number, lon: number) => void;
  } | null>(null);

  useEffect(() => {
    const s = stateRef.current;
    s.mode = mode;
    s.gleasonVisible = gleasonVisible;
    s.gleasonOpacity = gleasonOpacity;
    s.morphFactor = morphFactor;
    s.unrollFactor = unrollFactor;
    s.reliefScale = reliefScale;
    s.showLive = showLive;
    s.showTracks = showTracks;
    s.showNetwork = showNetwork;
    s.showFlightLogs = showFlightLogs;
    s.showAirports = showAirports;
    s.originCode = originCode;
    s.destCode = destCode;
    s.plottedRoutes = plottedRoutes;
    s.flights = flights;
    s.selectedFlightId = selectedFlightId;
    s.liveAircraft = liveAircraft;
    s.selectedHex = selectedHex;
    s.activeTrack = activeTrack;
    s.hubMap = hubMap;

    sceneApiRef.current?.updateVisibility();
    sceneApiRef.current?.updateMorph();
    sceneApiRef.current?.rebuildRoutes();
    sceneApiRef.current?.updateLiveAircraft();
  }, [
    mode,
    gleasonVisible,
    gleasonOpacity,
    morphFactor,
    unrollFactor,
    reliefScale,
    showLive,
    showTracks,
    showNetwork,
    showFlightLogs,
    showAirports,
    originCode,
    destCode,
    plottedRoutes,
    flights,
    selectedFlightId,
    liveAircraft,
    selectedHex,
    activeTrack,
    hubMap,
  ]);

  // Telemetry metrics for selected route comparator
  const routeStats = useMemo(() => {
    const wp1 = hubMap[originCode];
    const wp2 = hubMap[destCode];
    if (!wp1 || !wp2) return null;
    const gc = haversineNM(wp1, wp2);
    const rh = rhumbDistanceNM(wp1, wp2);
    const brg = initialBearing(wp1, wp2);
    return {
      gc: Math.round(gc),
      rh: Math.round(rh),
      diff: Math.max(0, Math.round(rh - gc)),
      brg: brg.toFixed(1),
    };
  }, [hubMap, originCode, destCode]);

  // Initialize Three.js Scene once
  useEffect(() => {
    const container = mountRef.current;
    if (!container) return;

    const isSoftwareGl = (() => {
      const probe = document.createElement('canvas').getContext('webgl2');
      if (!probe) return true;
      const ext = probe.getExtension('WEBGL_debug_renderer_info');
      const param = ext ? ext.UNMASKED_RENDERER_WEBGL : probe.RENDERER;
      const gpu = String(probe.getParameter(param));
      probe.getExtension('WEBGL_lose_context')?.loseContext();
      return /SwiftShader|llvmpipe|softpipe|Software|Basic Render/i.test(gpu);
    })();

    const scene = new THREE.Scene();
    scene.background = new THREE.Color(0x060a10);
    scene.fog = new THREE.FogExp2(0x060a10, 0.009);

    const w = Math.max(1, container.clientWidth);
    const h = Math.max(1, container.clientHeight);
    const camera = new THREE.PerspectiveCamera(45, w / h, 0.1, 240);
    camera.position.set(1.8, 6.0, 12.6);

    const renderer = new THREE.WebGLRenderer({
      antialias: !isSoftwareGl,
      powerPreference: 'high-performance',
    });
    renderer.outputColorSpace = THREE.SRGBColorSpace;
    renderer.toneMapping = THREE.ACESFilmicToneMapping;
    renderer.toneMappingExposure = 1.12;
    renderer.setPixelRatio(isSoftwareGl ? 1 : Math.min(window.devicePixelRatio || 1, 2));
    renderer.setSize(w, h);
    container.appendChild(renderer.domElement);

    const handleLost = (e: Event) => {
      e.preventDefault();
      setContextLost(true);
    };
    const handleRestored = () => setContextLost(false);
    renderer.domElement.addEventListener('webglcontextlost', handleLost);
    renderer.domElement.addEventListener('webglcontextrestored', handleRestored);

    const pmrem = new THREE.PMREMGenerator(renderer);
    const envTex = pmrem.fromScene(new RoomEnvironment(), 0.04).texture;
    scene.environment = envTex;
    pmrem.dispose();

    const controls = new OrbitControls(camera, renderer.domElement);
    controls.enableDamping = !isSoftwareGl;
    controls.dampingFactor = 0.06;
    controls.minDistance = 5.0;
    controls.maxDistance = 38;

    // Warm key + cool hemisphere + crisp cyan rim lighting
    scene.add(new THREE.HemisphereLight(0xc8e4ff, 0x0b1220, 0.92));
    const keyLight = new THREE.DirectionalLight(0xfff2de, 1.25);
    keyLight.position.set(14, 16, 12);
    scene.add(keyLight);
    const rimLight = new THREE.DirectionalLight(0x38bdf8, 0.55);
    rimLight.position.set(-14, -4, -12);
    scene.add(rimLight);

    // Background starfield
    const stars = createStarfield(1400);
    scene.add(stars);

    // High-resolution procedural offline textures from bundled world-atlas TopoJSON
    const maxAniso = renderer.capabilities.getMaxAnisotropy();
    const topo = worldAtlasRaw as unknown as Topology<{ countries: GeometryCollection }>;
    const equirectTex = createEquirectangularTexture(topo, maxAniso);
    const bumpTex = createBumpTexture(topo);
    const gleasonTex = createGleasonTexture(topo, maxAniso);

    const groups = {
      wgs84: new THREE.Group(),
      lambert: new THREE.Group(),
      azimuthal: new THREE.Group(),
      gleason: new THREE.Group(),
      morph: new THREE.Group(),
      route: new THREE.Group(),
      live: new THREE.Group(),
      track: new THREE.Group(),
    };
    Object.values(groups).forEach((g) => scene.add(g));

    // 1. WGS 84 Globe + GLSL Fresnel Atmosphere + Equatorial Brass Gimbal Ring + GPS Satellites
    const wgsMat = new THREE.MeshStandardMaterial({
      map: equirectTex,
      bumpMap: bumpTex,
      bumpScale: 0.085,
      roughness: 0.62,
      metalness: 0.16,
    });
    const wgsMesh = new THREE.Mesh(new THREE.SphereGeometry(GLOBE_R, 96, 64), wgsMat);
    groups.wgs84.add(wgsMesh);

    const atmoMat = createAtmosphereMaterial();
    const atmoMesh = new THREE.Mesh(new THREE.SphereGeometry(GLOBE_R * 1.078, 64, 48), atmoMat);
    groups.wgs84.add(atmoMesh);

    const gimbalGeo = new THREE.RingGeometry(GLOBE_R * 1.15, GLOBE_R * 1.158, 128);
    gimbalGeo.rotateX(-Math.PI / 2);
    const gimbalMat = new THREE.MeshBasicMaterial({
      color: 0xf59e0b,
      transparent: true,
      opacity: 0.18,
      side: THREE.DoubleSide,
      depthWrite: false,
    });
    groups.wgs84.add(new THREE.Mesh(gimbalGeo, gimbalMat));

    const satellites: Array<{ mesh: THREE.Mesh; radius: number; speed: number; phase: number; inc: number }> = [];
    const satBeams: THREE.Line[] = [];
    const satGeo = new THREE.BoxGeometry(0.14, 0.055, 0.055);
    const satMat = new THREE.MeshStandardMaterial({
      color: 0x38bdf8,
      emissive: 0x0ea5e9,
      emissiveIntensity: 0.6,
      metalness: 0.7,
      roughness: 0.25,
    });
    for (let i = 0; i < 6; i++) {
      const m = new THREE.Mesh(satGeo, satMat);
      groups.wgs84.add(m);
      satellites.push({
        mesh: m,
        radius: GLOBE_R + 1.4 + (i % 2) * 0.38,
        speed: 0.2 + (i % 3) * 0.055,
        phase: (i / 6) * Math.PI * 2,
        inc: (i % 2 === 0 ? 55 : -55) * DEG2RAD,
      });
      const beamGeo = new THREE.BufferGeometry().setFromPoints([new THREE.Vector3(), new THREE.Vector3()]);
      const beam = new THREE.Line(
        beamGeo,
        new THREE.LineBasicMaterial({ color: 0x38bdf8, transparent: true, opacity: 0.16 })
      );
      satBeams.push(beam);
      groups.wgs84.add(beam);
    }

    // 2. Lambert Cone
    const lambertMat = new THREE.MeshStandardMaterial({
      map: equirectTex,
      side: THREE.DoubleSide,
      transparent: true,
      opacity: 0.94,
      roughness: 0.68,
    });
    const lambertMesh = new THREE.Mesh(new THREE.CylinderGeometry(0.8, 6.2, 5.2, 96, 1, true), lambertMat);
    lambertMesh.position.y = 0.6;
    groups.lambert.add(lambertMesh);

    // 3. Azimuthal Polar Disk
    const azGeo = new THREE.CircleGeometry(DISK_R * 1.07, 128);
    azGeo.rotateX(-Math.PI / 2);
    const azMesh = new THREE.Mesh(
      azGeo,
      new THREE.MeshStandardMaterial({ map: gleasonTex, side: THREE.DoubleSide, roughness: 0.7, metalness: 0.12 })
    );
    groups.azimuthal.add(azMesh);

    // 4. Gleason 1892 Disk Overlay
    const glGeo = new THREE.CircleGeometry(DISK_R * 1.07, 128);
    glGeo.rotateX(-Math.PI / 2);
    const gleasonMat = new THREE.MeshStandardMaterial({
      map: gleasonTex,
      bumpMap: bumpTex,
      bumpScale: 0.06,
      side: THREE.DoubleSide,
      transparent: true,
      opacity: 1.0,
      roughness: 0.68,
      metalness: 0.16,
    });
    const gleasonMesh = new THREE.Mesh(glGeo, gleasonMat);
    gleasonMesh.position.y = 0.015;
    groups.gleason.add(gleasonMesh);

    // 5. Morph Surface (WGS 84 Globe -> Flat Gleason Disk)
    const morphGeo = new THREE.PlaneGeometry(1, 1, 72, 40);
    const morphMesh = new THREE.Mesh(
      morphGeo,
      new THREE.MeshStandardMaterial({ map: equirectTex, side: THREE.DoubleSide, roughness: 0.66 })
    );
    groups.morph.add(morphMesh);

    // 6. Live Aircraft InstancedMesh + Velocity Leader Lines + Altitude Drop Stems + Selected Beacon Ring
    const planeGeo = createAircraftGeometry();
    const planeMat = new THREE.MeshStandardMaterial({
      color: 0xffffff,
      emissive: 0x111827,
      metalness: 0.35,
      roughness: 0.32,
    });
    const aircraftMesh = new THREE.InstancedMesh(planeGeo, planeMat, MAX_AIRCRAFT);
    aircraftMesh.count = 0;
    aircraftMesh.frustumCulled = false;
    groups.live.add(aircraftMesh);

    const leaderPositions = new Float32Array(MAX_AIRCRAFT * 2 * 3);
    const leaderGeo = new THREE.BufferGeometry();
    const leaderAttr = new THREE.BufferAttribute(leaderPositions, 3);
    leaderAttr.setUsage(THREE.DynamicDrawUsage);
    leaderGeo.setAttribute('position', leaderAttr);
    const leaderLines = new THREE.LineSegments(
      leaderGeo,
      new THREE.LineBasicMaterial({ color: 0x38bdf8, transparent: true, opacity: 0.55 })
    );
    leaderLines.frustumCulled = false;
    groups.live.add(leaderLines);

    const stemPositions = new Float32Array(MAX_AIRCRAFT * 2 * 3);
    const stemGeo = new THREE.BufferGeometry();
    const stemAttr = new THREE.BufferAttribute(stemPositions, 3);
    stemAttr.setUsage(THREE.DynamicDrawUsage);
    stemGeo.setAttribute('position', stemAttr);
    const stemLines = new THREE.LineSegments(
      stemGeo,
      new THREE.LineBasicMaterial({ color: 0x94a3b8, transparent: true, opacity: 0.28 })
    );
    stemLines.frustumCulled = false;
    groups.live.add(stemLines);

    const beaconGeo = new THREE.RingGeometry(0.19, 0.26, 36);
    const beaconMat = new THREE.MeshBasicMaterial({
      color: 0xff3b5c,
      side: THREE.DoubleSide,
      transparent: true,
      opacity: 0.9,
      depthWrite: false,
    });
    const beaconRing = new THREE.Mesh(beaconGeo, beaconMat);
    beaconRing.visible = false;
    groups.live.add(beaconRing);

    const clearGroup = (g: THREE.Group) => {
      while (g.children.length > 0) {
        const obj = g.children[0] as THREE.Mesh | THREE.Line;
        if (obj.geometry) obj.geometry.dispose();
        if (obj.material) {
          if (Array.isArray(obj.material)) obj.material.forEach((m) => m.dispose());
          else obj.material.dispose();
        }
        g.remove(obj);
      }
    };

    const projectArcPoints = (pts: Array<{ lat: number; lon: number }>, baseElev: number, maxArcScale = 1.0) => {
      const s = stateRef.current;
      const n = pts.length;
      if (n < 2) {
        return pts.map((pt) =>
          projectGeoTo(pt.lat, pt.lon, baseElev, s.mode, s.gleasonVisible, s.morphFactor, s.unrollFactor, new THREE.Vector3())
        );
      }
      const flatWeight = s.gleasonVisible || s.mode === 'azimuthal' ? 1 : s.morphFactor;
      const pStart = projectGeoTo(pts[0].lat, pts[0].lon, 0, s.mode, s.gleasonVisible, s.morphFactor, s.unrollFactor, _vA);
      const pEnd = projectGeoTo(pts[n - 1].lat, pts[n - 1].lon, 0, s.mode, s.gleasonVisible, s.morphFactor, s.unrollFactor, _vB);
      const chord = pStart.distanceTo(pEnd);
      const peakArc = Math.min(2.2, Math.max(0.28, chord * 0.16)) * maxArcScale * flatWeight;
      return pts.map((pt, i) => {
        const t = i / (n - 1);
        const arcLift = Math.sin(t * Math.PI) * peakArc;
        return projectGeoTo(
          pt.lat,
          pt.lon,
          baseElev + arcLift,
          s.mode,
          s.gleasonVisible,
          s.morphFactor,
          s.unrollFactor,
          new THREE.Vector3()
        );
      });
    };

    const updateMorph = () => {
      const s = stateRef.current;
      const pos = morphMesh.geometry.attributes.position as THREE.BufferAttribute;
      const uv = morphMesh.geometry.attributes.uv as THREE.BufferAttribute;
      for (let i = 0; i < pos.count; i++) {
        const lon = uv.getX(i) * 360 - 180;
        const lat = uv.getY(i) * 180 - 90;
        latLonToSphere(lat, lon, GLOBE_R, _vA);
        latLonToGleason(lat, lon, 0, _vB);
        _vA.lerp(_vB, s.morphFactor);
        pos.setXYZ(i, _vA.x, _vA.y, _vA.z);
      }
      pos.needsUpdate = true;
      morphMesh.geometry.computeVertexNormals();
    };

    const updateVisibility = () => {
      const s = stateRef.current;
      const useMorph = s.morphFactor > 0.001;
      groups.morph.visible = useMorph;
      if (useMorph) {
        groups.wgs84.visible = false;
        groups.lambert.visible = false;
        groups.azimuthal.visible = false;
        groups.gleason.visible = s.gleasonVisible && s.morphFactor > 0.95;
      } else {
        groups.wgs84.visible = s.mode === 'wgs84' && !s.gleasonVisible;
        groups.lambert.visible = s.mode === 'lambert' && !s.gleasonVisible;
        groups.azimuthal.visible = s.mode === 'azimuthal' && !s.gleasonVisible;
        groups.gleason.visible = s.gleasonVisible;
      }
      groups.live.visible = s.showLive;
      groups.track.visible = s.showTracks;
      gleasonMat.opacity = s.gleasonOpacity;
      wgsMat.bumpScale = 0.085 * s.reliefScale;
      gleasonMat.bumpScale = 0.06 * s.reliefScale;
    };

    const rebuildRoutes = () => {
      const s = stateRef.current;
      clearGroup(groups.route);
      clearGroup(groups.track);

      // Major hub markers
      if (s.showAirports) {
        const hubGeo = new THREE.SphereGeometry(0.08, 12, 12);
        Object.entries(s.hubMap).forEach(([code, info]) => {
          const isSel = code === s.originCode || code === s.destCode;
          const m = new THREE.Mesh(
            hubGeo,
            new THREE.MeshBasicMaterial({ color: isSel ? 0xf59e0b : 0x22d3ee })
          );
          projectGeoTo(info.lat, info.lon, 0.055, s.mode, s.gleasonVisible, s.morphFactor, s.unrollFactor, m.position);
          groups.route.add(m);
        });
      }

      // Reference aviation network
      if (s.showNetwork) {
        FLIGHT_NETWORK.forEach(([from, to]) => {
          const a = s.hubMap[from];
          const b = s.hubMap[to];
          if (!a || !b) return;
          const pts = projectArcPoints(sampleGreatCircle(a, b, 40), 0.07, 0.85);
          groups.route.add(
            new THREE.Line(
              new THREE.BufferGeometry().setFromPoints(pts),
              new THREE.LineBasicMaterial({ color: 0x38bdf8, transparent: true, opacity: 0.22 })
            )
          );
        });
      }

      // Historical correlated flight logs from SQLite
      if (s.showFlightLogs) {
        s.flights.forEach((f) => {
          const isSel = f.id === s.selectedFlightId;
          const pts = projectArcPoints(
            sampleGreatCircle(
              { name: f.origin_name, lat: f.origin_lat, lon: f.origin_lon },
              { name: f.dest_name, lat: f.dest_lat, lon: f.dest_lon },
              56
            ),
            isSel ? 0.24 : 0.15,
            isSel ? 1.25 : 1.0
          );
          groups.route.add(
            new THREE.Line(
              new THREE.BufferGeometry().setFromPoints(pts),
              new THREE.LineBasicMaterial({
                color: isSel ? 0xef4444 : 0xf43f5e,
                transparent: true,
                opacity: isSel ? 1.0 : 0.72,
              })
            )
          );
        });
      }

      // Custom plotted comparator arcs
      s.plottedRoutes.forEach(([from, to]) => {
        const a = s.hubMap[from];
        const b = s.hubMap[to];
        if (!a || !b) return;
        const pts = projectArcPoints(sampleGreatCircle(a, b, 56), 0.12, 1.0);
        groups.route.add(
          new THREE.Line(
            new THREE.BufferGeometry().setFromPoints(pts),
            new THREE.LineBasicMaterial({ color: 0x10b981, transparent: true, opacity: 0.9 })
          )
        );
      });

      // Active comparator pair (Great Circle cyan vs Rhumb amber)
      const wp1 = s.hubMap[s.originCode];
      const wp2 = s.hubMap[s.destCode];
      if (wp1 && wp2) {
        const gcPts = projectArcPoints(sampleGreatCircle(wp1, wp2, 64), 0.19, 1.15);
        groups.route.add(
          new THREE.Line(
            new THREE.BufferGeometry().setFromPoints(gcPts),
            new THREE.LineBasicMaterial({ color: 0x22d3ee })
          )
        );
        const rhPts = projectArcPoints(sampleRhumbLine(wp1, wp2, 56), 0.16, 0.78);
        groups.route.add(
          new THREE.Line(
            new THREE.BufferGeometry().setFromPoints(rhPts),
            new THREE.LineBasicMaterial({ color: 0xf59e0b })
          )
        );
      }

      // OpenSky Historical Track Breadcrumbs
      if (s.showTracks && s.activeTrack && s.activeTrack.path.length > 1) {
        const pathPts = s.activeTrack.path.map((wp) => {
          const elev = wp.onGround || wp.altFt === null ? 0.06 : 0.08 + Math.min(0.46, (wp.altFt / 45000) * 0.42);
          return projectGeoTo(wp.lat, wp.lon, elev, s.mode, s.gleasonVisible, s.morphFactor, s.unrollFactor, new THREE.Vector3());
        });
        groups.track.add(
          new THREE.Line(
            new THREE.BufferGeometry().setFromPoints(pathPts),
            new THREE.LineBasicMaterial({ color: 0xfbbf24 })
          )
        );
        const dotGeo = new THREE.SphereGeometry(0.045, 8, 8);
        const dotMat = new THREE.MeshBasicMaterial({ color: 0x38bdf8 });
        const step = Math.max(1, Math.floor(pathPts.length / 24));
        for (let i = 0; i < pathPts.length; i += step) {
          const dm = new THREE.Mesh(dotGeo, dotMat);
          dm.position.copy(pathPts[i]);
          groups.track.add(dm);
        }
      }
    };

    const updateLiveAircraft = () => {
      const s = stateRef.current;
      if (!s.showLive) {
        aircraftMesh.count = 0;
        beaconRing.visible = false;
        leaderGeo.setDrawRange(0, 0);
        stemGeo.setDrawRange(0, 0);
        return;
      }

      const elapsedSec = Math.max(0, (performance.now() - lastPollPerfRef.current) / 1000);
      const count = Math.min(MAX_AIRCRAFT, s.liveAircraft.length);
      aircraftMesh.count = count;
      let selectedFound = false;

      for (let i = 0; i < count; i++) {
        const ac = s.liveAircraft[i];
        const isSel = ac.hex === s.selectedHex;
        const posLL = extrapolatePosition(ac.lat, ac.lon, ac.speedKts, ac.heading, elapsedSec);
        const elev = aircraftElevation(ac);
        const fwdLL = extrapolatePosition(posLL.lat, posLL.lon, 900, ac.heading, 120); // small heading step

        projectGeoTo(posLL.lat, posLL.lon, elev, s.mode, s.gleasonVisible, s.morphFactor, s.unrollFactor, _p);
        projectGeoTo(fwdLL.lat, fwdLL.lon, elev, s.mode, s.gleasonVisible, s.morphFactor, s.unrollFactor, _pFwd);
        projectGeoTo(posLL.lat, posLL.lon, elev + 0.08, s.mode, s.gleasonVisible, s.morphFactor, s.unrollFactor, _pUp);

        _fwd.subVectors(_pFwd, _p);
        if (_fwd.lengthSq() < 1e-8) _fwd.set(0, 0, 1);
        else _fwd.normalize();

        _up.subVectors(_pUp, _p);
        if (_up.lengthSq() < 1e-8) _up.set(0, 1, 0);
        else _up.normalize();

        _right.crossVectors(_up, _fwd);
        if (_right.lengthSq() < 1e-8) _right.set(1, 0, 0);
        else _right.normalize();
        _fwd.crossVectors(_right, _up).normalize();

        _basis.makeBasis(_right, _up, _fwd);
        _quat.setFromRotationMatrix(_basis);
        const sc = isSel ? 1.55 : ac.onGround ? 0.65 : 0.92;
        _scaleVec.set(sc, sc, sc);
        _instanceMat.compose(_p, _quat, _scaleVec);
        aircraftMesh.setMatrixAt(i, _instanceMat);

        altitudeColor(ac.altFt, ac.onGround, isSel, _tmpColor);
        aircraftMesh.setColorAt(i, _tmpColor);

        // Velocity leader line (2 min projection ahead)
        const leadLen = ac.onGround ? 0.0 : Math.min(0.45, Math.max(0.08, (ac.speedKts / 500) * 0.28));
        const li = i * 6;
        leaderPositions[li] = _p.x;
        leaderPositions[li + 1] = _p.y;
        leaderPositions[li + 2] = _p.z;
        leaderPositions[li + 3] = _p.x + _fwd.x * leadLen;
        leaderPositions[li + 4] = _p.y + _fwd.y * leadLen;
        leaderPositions[li + 5] = _p.z + _fwd.z * leadLen;

        // Altitude drop stem down to map surface
        projectGeoTo(posLL.lat, posLL.lon, 0.01, s.mode, s.gleasonVisible, s.morphFactor, s.unrollFactor, _vA);
        stemPositions[li] = _p.x;
        stemPositions[li + 1] = _p.y;
        stemPositions[li + 2] = _p.z;
        stemPositions[li + 3] = _vA.x;
        stemPositions[li + 4] = _vA.y;
        stemPositions[li + 5] = _vA.z;

        if (isSel) {
          selectedFound = true;
          beaconRing.visible = true;
          beaconRing.position.copy(_p);
          beaconRing.quaternion.setFromUnitVectors(_ringUp, _up);
        }
      }

      if (!selectedFound) beaconRing.visible = false;
      aircraftMesh.instanceMatrix.needsUpdate = true;
      if (aircraftMesh.instanceColor) aircraftMesh.instanceColor.needsUpdate = true;
      leaderGeo.setDrawRange(0, count * 2);
      leaderAttr.needsUpdate = true;
      stemGeo.setDrawRange(0, count * 2);
      stemAttr.needsUpdate = true;
    };

    const focusGeo = (lat: number, lon: number) => {
      const s = stateRef.current;
      projectGeoTo(lat, lon, 0, s.mode, s.gleasonVisible, s.morphFactor, s.unrollFactor, _vA);
      if (s.gleasonVisible || s.mode === 'azimuthal' || s.morphFactor > 0.7) {
        controls.target.set(_vA.x, 0, _vA.z);
        camera.position.set(_vA.x + 1.8, 7.5, _vA.z + 6.5);
      } else {
        controls.target.set(0, 0, 0);
        const dir = _vA.clone().normalize();
        camera.position.copy(dir.multiplyScalar(10.8));
      }
      controls.update();
    };

    // Pointer interaction for raycasting live aircraft (distinguish click vs orbit drag)
    let downX = 0;
    let downY = 0;
    const onPointerDown = (e: PointerEvent) => {
      downX = e.clientX;
      downY = e.clientY;
    };
    const onPointerMove = (e: PointerEvent) => {
      if (!stateRef.current.showLive || aircraftMesh.count === 0) {
        setHoveredAc(null);
        return;
      }
      const rect = renderer.domElement.getBoundingClientRect();
      _pointerNdc.x = ((e.clientX - rect.left) / rect.width) * 2 - 1;
      _pointerNdc.y = -((e.clientY - rect.top) / rect.height) * 2 + 1;
      _raycaster.setFromCamera(_pointerNdc, camera);
      const hits = _raycaster.intersectObject(aircraftMesh, false);
      if (hits.length > 0 && hits[0].instanceId !== undefined) {
        const ac = stateRef.current.liveAircraft[hits[0].instanceId];
        if (ac) {
          renderer.domElement.style.cursor = 'pointer';
          setHoveredAc({ ac, x: e.clientX - rect.left, y: e.clientY - rect.top });
          return;
        }
      }
      renderer.domElement.style.cursor = 'grab';
      setHoveredAc(null);
    };
    const onPointerUp = (e: PointerEvent) => {
      const moved = Math.hypot(e.clientX - downX, e.clientY - downY);
      if (moved > 6 || !stateRef.current.showLive || aircraftMesh.count === 0) return;
      const rect = renderer.domElement.getBoundingClientRect();
      _pointerNdc.x = ((e.clientX - rect.left) / rect.width) * 2 - 1;
      _pointerNdc.y = -((e.clientY - rect.top) / rect.height) * 2 + 1;
      _raycaster.setFromCamera(_pointerNdc, camera);
      const hits = _raycaster.intersectObject(aircraftMesh, false);
      if (hits.length > 0 && hits[0].instanceId !== undefined) {
        const ac = stateRef.current.liveAircraft[hits[0].instanceId];
        if (ac) {
          setSelectedHex(ac.hex);
          setDrawerTab('radar');
          setDrawerOpen(true);
        }
      }
    };

    renderer.domElement.addEventListener('pointerdown', onPointerDown);
    renderer.domElement.addEventListener('pointermove', onPointerMove);
    renderer.domElement.addEventListener('pointerup', onPointerUp);

    sceneApiRef.current = {
      rebuildRoutes,
      updateVisibility,
      updateMorph,
      updateLiveAircraft,
      focusGeo,
      startMorphAnim: () => {
        stateRef.current.morphDir = stateRef.current.morphFactor >= 0.99 ? -1 : 1;
        stateRef.current.animatingMorph = true;
      },
    };

    updateVisibility();
    updateMorph();
    rebuildRoutes();
    updateLiveAircraft();

    if (!isSoftwareGl) {
      renderer.compile(scene, camera);
    }

    const onResize = () => {
      if (!container) return;
      const rw = Math.max(1, container.clientWidth);
      const rh = Math.max(1, container.clientHeight);
      camera.aspect = rw / rh;
      camera.updateProjectionMatrix();
      renderer.setSize(rw, rh);
    };
    const ro = new ResizeObserver(onResize);
    ro.observe(container);

    let frameId = 0;
    let disposed = false;

    function afterDraw(cb: () => void) {
      const gl = renderer.getContext() as WebGL2RenderingContext;
      const sync = gl.fenceSync?.(gl.SYNC_GPU_COMMANDS_COMPLETE, 0);
      gl.flush();
      const poll = () => {
        if (disposed) return;
        const status = sync ? gl.getSyncParameter(sync, gl.SYNC_STATUS) : gl.ALREADY_SIGNALED;
        if (status === gl.UNSIGNALED) {
          frameId = window.setTimeout(poll, 5);
        } else {
          if (sync) gl.deleteSync(sync);
          frameId = window.setTimeout(cb, 80);
        }
      };
      frameId = window.setTimeout(poll, 5);
    }

    const clock = new THREE.Clock();
    const tick = () => {
      if (disposed) return;
      const dt = Math.min(0.1, clock.getDelta());
      const t = clock.elapsedTime;
      const s = stateRef.current;

      if (s.animatingMorph) {
        const next = Math.max(0, Math.min(1, s.morphFactor + s.morphDir * dt * 0.65));
        s.morphFactor = next;
        setMorphFactor(next);
        updateVisibility();
        updateMorph();
        rebuildRoutes();
        if (next === 0 || next === 1) s.animatingMorph = false;
      }

      if (s.mode === 'wgs84' && s.morphFactor < 0.001 && !s.gleasonVisible) {
        const wp = s.hubMap[s.originCode];
        if (wp) latLonToSphere(wp.lat, wp.lon, GLOBE_R, _originPos);
        else _originPos.set(0, GLOBE_R, 0);
        satellites.forEach((sat, idx) => {
          const ang = t * sat.speed + sat.phase;
          sat.mesh.position.set(
            Math.cos(ang) * sat.radius,
            Math.sin(ang) * Math.sin(sat.inc) * sat.radius,
            Math.sin(ang) * Math.cos(sat.inc) * sat.radius
          );
          const pos = satBeams[idx].geometry.attributes.position as THREE.BufferAttribute;
          pos.setXYZ(0, sat.mesh.position.x, sat.mesh.position.y, sat.mesh.position.z);
          pos.setXYZ(1, _originPos.x, _originPos.y, _originPos.z);
          pos.needsUpdate = true;
        });
      }

      // Smooth dead-reckoning aircraft motion every frame
      if (s.showLive && s.liveAircraft.length > 0) {
        updateLiveAircraft();
      }

      controls.update();
      renderer.render(scene, camera);

      if (isSoftwareGl) afterDraw(tick);
      else frameId = requestAnimationFrame(tick);
    };
    tick();

    return () => {
      disposed = true;
      cancelAnimationFrame(frameId);
      clearTimeout(frameId);
      ro.disconnect();
      renderer.domElement.removeEventListener('pointerdown', onPointerDown);
      renderer.domElement.removeEventListener('pointermove', onPointerMove);
      renderer.domElement.removeEventListener('pointerup', onPointerUp);
      renderer.domElement.removeEventListener('webglcontextlost', handleLost);
      renderer.domElement.removeEventListener('webglcontextrestored', handleRestored);
      clearGroup(groups.route);
      clearGroup(groups.track);
      planeGeo.dispose();
      planeMat.dispose();
      leaderGeo.dispose();
      (leaderLines.material as THREE.Material).dispose();
      stemGeo.dispose();
      (stemLines.material as THREE.Material).dispose();
      beaconGeo.dispose();
      beaconMat.dispose();
      atmoMat.dispose();
      gimbalGeo.dispose();
      gimbalMat.dispose();
      satGeo.dispose();
      satMat.dispose();
      stars.geometry.dispose();
      (stars.material as THREE.Material).dispose();
      controls.dispose();
      equirectTex.dispose();
      bumpTex.dispose();
      gleasonTex.dispose();
      envTex.dispose();
      renderer.dispose();
      if (renderer.domElement.parentNode === container) {
        container.removeChild(renderer.domElement);
      }
      sceneApiRef.current = null;
    };
  }, []);

  const handleAddFlight = async (e: FormEvent) => {
    e.preventDefault();
    setFlightStatusMsg(null);
    const res = await fetch('/api/flights', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({
        callsign: newCallsign.trim(),
        tail_number: newTail.trim() || newCallsign.trim(),
        operator: newOperator.trim(),
        origin_code: newOrigin,
        dest_code: newDest,
        departure_date: newDate ? new Date(newDate).toISOString() : new Date().toISOString(),
        notes: newNotes.trim(),
      }),
    });
    const data = await res.json();
    if (!res.ok) {
      setFlightStatusMsg(data.error || 'Could not log flight.');
      return;
    }
    setNewCallsign('');
    setNewTail('');
    setNewOperator('');
    setNewNotes('');
    setShowAddFlight(false);
    await onRefreshFlights();
  };

  const handleImportCsv = async (file: File) => {
    const csv = await file.text();
    const res = await fetch('/api/flights/import', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ csv }),
    });
    const data = await res.json();
    if (!res.ok) {
      setFlightStatusMsg(data.error || 'CSV import failed.');
      return;
    }
    setFlightStatusMsg(`Imported ${data.imported} flight logs (${data.skipped} skipped unknown airports).`);
    await onRefreshFlights();
  };

  const handleDeleteFlight = async (id: string) => {
    await fetch(`/api/flights/${encodeURIComponent(id)}`, { method: 'DELETE' });
    if (selectedFlightId === id) setSelectedFlightId(null);
    await onRefreshFlights();
  };

  const handleSpawnFlightCard = async (id: string) => {
    const res = await fetch(`/api/flights/${encodeURIComponent(id)}/spawn-card`, { method: 'POST' });
    const data = await res.json();
    if (res.ok && data.nodeId) {
      await onRefreshFlights();
      onJumpToNode(data.nodeId);
    }
  };

  const sortedHubCodes = useMemo(() => Object.keys(hubMap).sort(), [hubMap]);

  return (
    <div className="relative flex h-full w-full overflow-hidden bg-[#060A10]">
      {/* 3D Canvas Viewport */}
      <div className="relative flex-1 h-full overflow-hidden">
        <div ref={mountRef} className="w-full h-full" />

        {contextLost && (
          <div className="absolute inset-0 z-30 flex items-center justify-center bg-[#060A10]/95 text-sm text-amber-300">
            WebGL rendering context interrupted — reload to restore the 3D viewport.
          </div>
        )}

        {/* Hover Aircraft Tooltip */}
        {hoveredAc && (
          <div
            className="pointer-events-none absolute z-30 rounded border border-cyan-500/50 bg-[#0A0E16]/95 px-2.5 py-1.5 text-[11px] font-mono-tabular text-slate-100 shadow-lg"
            style={{
              left: Math.min(hoveredAc.x + 14, 520),
              top: Math.max(12, hoveredAc.y - 52),
            }}
          >
            <div className="font-semibold text-cyan-300">
              {hoveredAc.ac.callsign || hoveredAc.ac.hex.toUpperCase()}
              {hoveredAc.ac.aircraftType ? ` · ${hoveredAc.ac.aircraftType}` : ''}
            </div>
            <div className="text-slate-300">
              {hoveredAc.ac.onGround ? 'GND' : `${(hoveredAc.ac.altFt ?? 0).toLocaleString()} ft`} ·{' '}
              {hoveredAc.ac.speedKts} kts · {Math.round(hoveredAc.ac.heading)}°
            </div>
          </div>
        )}

        {/* Top-left Projection Spec Header (hidden on narrow mobile) */}
        <div className="hidden md:block absolute top-3 left-3 z-20 rounded-md border border-cyan-500/30 bg-[#0A0E16]/95 px-3.5 py-2">
          <div className="font-display text-lg font-bold tracking-wider text-cyan-300 leading-none">
            Flight Radar &amp; Projections
          </div>
          <div className="text-[11px] font-mono-tabular text-slate-400 mt-0.5 flex items-center gap-2">
            <span>WGS 84 · Lambert · Gleason 1892</span>
            {liveMeta.source && (
              <span className="text-amber-300">
                · {liveAircraft.length} live ({liveMeta.source === 'opensky' ? 'OpenSky' : 'adsb.lol'})
              </span>
            )}
          </div>
        </div>

        {/* Top-right projection switcher + drawer toggle */}
        <div className="absolute top-2.5 left-2.5 right-2.5 md:left-auto md:top-3 md:right-3 z-20 flex items-center justify-between md:justify-end gap-1.5">
          <div className="flex items-center gap-1 rounded-md border border-slate-800 bg-[#0A0E16]/95 p-1 overflow-x-auto no-scrollbar max-w-[calc(100%-48px)] md:max-w-none">
            {(
              [
                ['wgs84', 'WGS 84'],
                ['lambert', 'Lambert'],
                ['azimuthal', 'Azimuthal'],
              ] as const
            ).map(([k, label]) => (
              <button
                key={k}
                type="button"
                onClick={() => {
                  setGleasonVisible(false);
                  setMorphFactor(0);
                  setMode(k);
                }}
                className={`px-2.5 py-1.5 md:py-1 rounded text-xs font-medium transition-colors whitespace-nowrap shrink-0 ${
                  mode === k && !gleasonVisible
                    ? 'bg-cyan-500/25 text-cyan-200 border border-cyan-400/60'
                    : 'text-slate-300 hover:bg-slate-800'
                }`}
              >
                {label}
              </button>
            ))}
            <button
              type="button"
              onClick={() => setGleasonVisible((v) => !v)}
              className={`px-2.5 py-1.5 md:py-1 rounded text-xs font-medium transition-colors whitespace-nowrap shrink-0 ${
                gleasonVisible
                  ? 'bg-amber-500/25 text-amber-200 border border-amber-400/60'
                  : 'text-amber-300/90 hover:bg-slate-800'
              }`}
            >
              Gleason
            </button>
          </div>

          <button
            type="button"
            onClick={() => setDrawerOpen((v) => !v)}
            className="min-h-[40px] min-w-[40px] md:min-h-0 md:min-w-0 inline-flex items-center justify-center p-2 rounded-md border border-slate-800 bg-[#0A0E16]/95 text-slate-300 hover:text-cyan-300 shrink-0"
            aria-label={drawerOpen ? 'Hide flight radar panel' : 'Show flight radar panel'}
          >
            {drawerOpen ? <PanelRightClose className="w-4 h-4" /> : <PanelRightOpen className="w-4 h-4" />}
          </button>
        </div>

        {/* Collapsible Bottom Control Dock (Zero Center Occlusion) */}
        <div
          className={`absolute left-1/2 -translate-x-1/2 z-20 transition-transform duration-200 max-w-[94%] w-[920px] ${
            dockCollapsed ? 'bottom-0 translate-y-[calc(100%-34px)]' : 'bottom-3 translate-y-0'
          }`}
        >
          <div className="flex justify-center">
            <button
              type="button"
              onClick={() => setDockCollapsed((v) => !v)}
              className="inline-flex items-center gap-1 rounded-t-md border border-b-0 border-slate-700/80 bg-[#0A0E16]/95 px-3 py-1 text-[11px] font-medium text-slate-300 hover:text-cyan-200"
            >
              {dockCollapsed ? <ChevronUp className="w-3.5 h-3.5" /> : <ChevronDown className="w-3.5 h-3.5" />}
              {dockCollapsed ? 'Show Map Controls' : 'Hide Map Controls'}
            </button>
          </div>

          <div className="rounded-md border border-slate-700/80 bg-[#0A0E16]/95 px-4 py-3 space-y-3 text-xs">
            <div className="grid grid-cols-1 md:grid-cols-3 gap-4 items-center">
              {/* Morph & Lambert controls */}
              <div className="space-y-1.5">
                <div className="flex justify-between text-[11px] font-mono-tabular text-cyan-300">
                  <span>Globe → Gleason Morph</span>
                  <span>{Math.round(morphFactor * 100)}%</span>
                </div>
                <div className="flex items-center gap-2">
                  <input
                    type="range"
                    min={0}
                    max={1}
                    step={0.01}
                    value={morphFactor}
                    onChange={(e) => {
                      stateRef.current.animatingMorph = false;
                      setMorphFactor(parseFloat(e.target.value));
                    }}
                    className="flex-1 accent-cyan-400"
                  />
                  <button
                    type="button"
                    onClick={() => sceneApiRef.current?.startMorphAnim()}
                    className="inline-flex items-center gap-1 px-2 py-1 rounded border border-cyan-500/40 bg-cyan-500/15 text-[11px] text-cyan-200 whitespace-nowrap"
                  >
                    <Play className="w-3 h-3" />
                    Morph
                  </button>
                </div>
                {mode === 'lambert' && (
                  <div className="flex items-center gap-2 pt-1">
                    <span className="text-[11px] text-amber-300 whitespace-nowrap">Unroll Cone</span>
                    <input
                      type="range"
                      min={0}
                      max={1}
                      step={0.01}
                      value={unrollFactor}
                      onChange={(e) => setUnrollFactor(parseFloat(e.target.value))}
                      className="flex-1 accent-amber-400"
                    />
                  </div>
                )}
              </div>

              {/* Overlay, relief & layers */}
              <div className="space-y-1.5">
                <div className="flex justify-between text-[11px] font-mono-tabular text-slate-300">
                  <span>Gleason Opacity / Relief</span>
                  <span>
                    {Math.round(gleasonOpacity * 100)}% · {reliefScale.toFixed(1)}x
                  </span>
                </div>
                <div className="flex items-center gap-2">
                  <input
                    type="range"
                    min={0}
                    max={1}
                    step={0.05}
                    value={gleasonOpacity}
                    onChange={(e) => setGleasonOpacity(parseFloat(e.target.value))}
                    className="flex-1 accent-amber-400"
                  />
                  <input
                    type="range"
                    min={0}
                    max={2.5}
                    step={0.1}
                    value={reliefScale}
                    onChange={(e) => setReliefScale(parseFloat(e.target.value))}
                    className="w-24 accent-cyan-400"
                  />
                </div>
                <div className="flex items-center flex-wrap gap-1.5 pt-0.5">
                  <button
                    type="button"
                    onClick={() => setShowLive((v) => !v)}
                    className={`px-2 py-0.5 rounded text-[11px] border ${
                      showLive ? 'border-amber-500/50 bg-amber-500/15 text-amber-200' : 'border-slate-700 text-slate-400'
                    }`}
                  >
                    Live
                  </button>
                  <button
                    type="button"
                    onClick={() => setShowTracks((v) => !v)}
                    className={`px-2 py-0.5 rounded text-[11px] border ${
                      showTracks ? 'border-sky-500/50 bg-sky-500/15 text-sky-200' : 'border-slate-700 text-slate-400'
                    }`}
                  >
                    Tracks
                  </button>
                  <button
                    type="button"
                    onClick={() => setShowFlightLogs((v) => !v)}
                    className={`px-2 py-0.5 rounded text-[11px] border ${
                      showFlightLogs ? 'border-red-500/50 bg-red-500/15 text-red-200' : 'border-slate-700 text-slate-400'
                    }`}
                  >
                    Logs
                  </button>
                  <button
                    type="button"
                    onClick={() => setShowNetwork((v) => !v)}
                    className={`px-2 py-0.5 rounded text-[11px] border ${
                      showNetwork ? 'border-cyan-500/50 bg-cyan-500/15 text-cyan-200' : 'border-slate-700 text-slate-400'
                    }`}
                  >
                    Network
                  </button>
                  <button
                    type="button"
                    onClick={() => setShowAirports((v) => !v)}
                    className={`px-2 py-0.5 rounded text-[11px] border ${
                      showAirports ? 'border-emerald-500/50 bg-emerald-500/15 text-emerald-200' : 'border-slate-700 text-slate-400'
                    }`}
                  >
                    Hubs
                  </button>
                </div>
              </div>

              {/* Great Circle vs Rhumb Comparator */}
              <div className="space-y-1.5">
                <div className="flex items-center gap-1.5">
                  <select
                    value={originCode}
                    onChange={(e) => setOriginCode(e.target.value)}
                    className="flex-1 bg-[#080A0D] border border-slate-700 rounded px-2 py-1 text-[11px] text-slate-200"
                  >
                    {sortedHubCodes.map((c) => (
                      <option key={c} value={c}>
                        {c}
                      </option>
                    ))}
                  </select>
                  <span className="text-slate-500">→</span>
                  <select
                    value={destCode}
                    onChange={(e) => setDestCode(e.target.value)}
                    className="flex-1 bg-[#080A0D] border border-slate-700 rounded px-2 py-1 text-[11px] text-slate-200"
                  >
                    {sortedHubCodes.map((c) => (
                      <option key={c} value={c}>
                        {c}
                      </option>
                    ))}
                  </select>
                  <button
                    type="button"
                    onClick={() => {
                      if (originCode !== destCode) {
                        setPlottedRoutes((prev) =>
                          prev.some(([a, b]) => a === originCode && b === destCode)
                            ? prev
                            : [...prev, [originCode, destCode]]
                        );
                      }
                    }}
                    className="px-2 py-1 rounded border border-emerald-500/50 bg-emerald-500/15 text-[11px] text-emerald-200 whitespace-nowrap"
                  >
                    + Arc
                  </button>
                  {plottedRoutes.length > 0 && (
                    <button
                      type="button"
                      onClick={() => setPlottedRoutes([])}
                      className="px-2 py-1 rounded border border-slate-700 text-[11px] text-slate-400 hover:text-amber-300"
                    >
                      Clear
                    </button>
                  )}
                </div>
                {routeStats && (
                  <div className="flex items-center justify-between text-[11px] font-mono-tabular text-slate-300">
                    <span className="text-cyan-300">GC {routeStats.gc.toLocaleString()} NM</span>
                    <span className="text-amber-300">Rhumb {routeStats.rh.toLocaleString()} NM</span>
                    <span className="text-emerald-300">-{routeStats.diff} NM</span>
                    <span className="text-slate-400">{routeStats.brg}°</span>
                  </div>
                )}
              </div>
            </div>
          </div>
        </div>
      </div>

      {/* Right-hand Live Radar + Historical Travel Logs Drawer */}
      {drawerOpen && (
        <aside className="fixed inset-0 z-50 w-full lg:static lg:w-[376px] shrink-0 h-full border-l border-slate-800/80 bg-[#0D1117] flex flex-col overflow-hidden pb-safe">
          {/* Drawer Header & Tabs */}
          <div className="px-3.5 pt-3 pb-2 border-b border-slate-800/80 space-y-2.5">
            <div className="flex items-center justify-between gap-2">
              <div className="min-w-0">
                <h2 className="font-display text-lg font-semibold tracking-wide text-slate-100 truncate">
                  Aviation Intelligence
                </h2>
                <p className="text-[11px] font-mono-tabular text-slate-400">
                  {drawerTab === 'radar'
                    ? `${liveAircraft.length} tracked · ${liveMeta.source === 'opensky' ? 'OpenSky Network' : liveMeta.source === 'adsb_lol' ? 'adsb.lol fallback' : 'Connecting'}`
                    : `${flights.length} archived logs linked against wall`}
                </p>
              </div>
              <div className="flex items-center gap-1 shrink-0">
                {onOpenAviationSettings && (
                  <button
                    type="button"
                    onClick={onOpenAviationSettings}
                    className="min-h-[36px] min-w-[36px] lg:min-h-0 lg:min-w-0 inline-flex items-center justify-center p-1.5 rounded border border-slate-700 hover:border-cyan-400 text-slate-300 hover:text-cyan-200"
                    title="OpenSky & Radar Settings"
                    aria-label="OpenSky & Radar Settings"
                  >
                    <Settings className="w-3.5 h-3.5" />
                  </button>
                )}
                <button
                  type="button"
                  onClick={() => setDrawerOpen(false)}
                  className="lg:hidden min-h-[36px] min-w-[36px] inline-flex items-center justify-center p-1.5 rounded text-slate-400 hover:text-slate-100"
                  aria-label="Close flight panel"
                >
                  <X className="w-5 h-5" />
                </button>
              </div>
            </div>

            <div className="grid grid-cols-2 gap-1 rounded-md border border-slate-800 bg-[#080A0D] p-1">
              <button
                type="button"
                onClick={() => setDrawerTab('radar')}
                className={`inline-flex items-center justify-center gap-1.5 rounded px-2.5 py-1.5 text-xs font-medium transition-colors ${
                  drawerTab === 'radar'
                    ? 'bg-cyan-500/20 text-cyan-200 border border-cyan-500/40'
                    : 'text-slate-400 hover:text-slate-200'
                }`}
              >
                <Radar className="w-3.5 h-3.5" />
                Live Radar
              </button>
              <button
                type="button"
                onClick={() => setDrawerTab('logs')}
                className={`inline-flex items-center justify-center gap-1.5 rounded px-2.5 py-1.5 text-xs font-medium transition-colors ${
                  drawerTab === 'logs'
                    ? 'bg-amber-500/20 text-amber-200 border border-amber-500/40'
                    : 'text-slate-400 hover:text-slate-200'
                }`}
              >
                <Route className="w-3.5 h-3.5" />
                Flight Logs ({flights.length})
              </button>
            </div>
          </div>

          {drawerTab === 'radar' ? (
            <div className="flex-1 flex flex-col overflow-hidden">
              {/* Radar Controls */}
              <div className="p-3 border-b border-slate-800/80 space-y-2 text-xs">
                <div className="flex items-center gap-1.5">
                  <select
                    value={region}
                    onChange={(e) => setRegion(e.target.value as OpenSkyRegionId)}
                    className="flex-1 rounded border border-slate-700 bg-[#080A0D] px-2 py-1.5 text-xs text-slate-200"
                    aria-label="Radar region"
                  >
                    {REGION_OPTIONS.map((r) => (
                      <option key={r.id} value={r.id}>
                        {r.label}
                      </option>
                    ))}
                  </select>
                  <select
                    value={sourcePref}
                    onChange={(e) => setSourcePref(e.target.value as 'auto' | 'opensky' | 'adsb_lol')}
                    className="w-28 rounded border border-slate-700 bg-[#080A0D] px-2 py-1.5 text-xs text-slate-200"
                    aria-label="Radar data source"
                  >
                    <option value="auto">Auto</option>
                    <option value="opensky">OpenSky</option>
                    <option value="adsb_lol">adsb.lol</option>
                  </select>
                  <button
                    type="button"
                    onClick={() => void fetchLiveFlights(true)}
                    disabled={liveLoading}
                    className="inline-flex items-center justify-center rounded border border-slate-700 bg-[#10141A] p-1.5 text-slate-200 hover:border-cyan-400 disabled:opacity-50"
                    title="Refresh live aircraft"
                    aria-label="Refresh live aircraft"
                  >
                    <RefreshCw className={`w-3.5 h-3.5 ${liveLoading ? 'animate-spin' : ''}`} />
                  </button>
                </div>

                <div className="flex items-center justify-between gap-2">
                  <div className="relative flex-1">
                    <Search className="w-3.5 h-3.5 text-slate-500 absolute left-2.5 top-1/2 -translate-y-1/2" />
                    <input
                      value={radarSearch}
                      onChange={(e) => setRadarSearch(e.target.value)}
                      placeholder="Callsign, hex, reg, type..."
                      className="w-full rounded border border-slate-700 bg-[#080A0D] pl-8 pr-2 py-1 text-xs text-slate-200 placeholder:text-slate-500"
                    />
                  </div>
                  <button
                    type="button"
                    onClick={() => setLiveEnabled((v) => !v)}
                    className={`px-2 py-1 rounded border text-[11px] font-medium whitespace-nowrap ${
                      liveEnabled
                        ? 'border-emerald-500/50 bg-emerald-500/15 text-emerald-200'
                        : 'border-slate-700 text-slate-400'
                    }`}
                  >
                    {liveEnabled ? 'Auto ON' : 'Paused'}
                  </button>
                </div>

                {/* Altitude legend */}
                <div className="flex items-center justify-between text-[10px] font-mono-tabular text-slate-400 pt-0.5">
                  <span className="inline-flex items-center gap-1">
                    <span className="inline-block w-2 h-2 rounded-sm bg-amber-400" />
                    30k+ ft
                  </span>
                  <span className="inline-flex items-center gap-1">
                    <span className="inline-block w-2 h-2 rounded-sm bg-emerald-400" />
                    15–30k
                  </span>
                  <span className="inline-flex items-center gap-1">
                    <span className="inline-block w-2 h-2 rounded-sm bg-sky-400" />
                    &lt;15k
                  </span>
                  <span className="inline-flex items-center gap-1">
                    <span className="inline-block w-2 h-2 rounded-sm bg-slate-500" />
                    GND
                  </span>
                </div>

                {liveMeta.fallbackUsed && liveMeta.fallbackReason && (
                  <div className="rounded border border-amber-500/30 bg-amber-950/30 px-2.5 py-1.5 text-[11px] text-amber-200 leading-snug">
                    OpenSky unreachable ({liveMeta.fallbackReason}). Showing live adsb.lol feed.
                  </div>
                )}

                {liveError && (
                  <div className="rounded border border-red-500/40 bg-red-950/30 px-2.5 py-1.5 text-[11px] text-red-200 leading-snug">
                    {liveError}
                  </div>
                )}
              </div>

              {/* Scrollable Inspector + Aircraft List */}
              <div className="flex-1 overflow-y-auto p-3 space-y-2.5">
                {selectedAircraft && (
                  <div className="rounded-md border border-rose-500/60 bg-[#151118] p-3 space-y-2.5 text-xs">
                    <div className="flex items-start justify-between gap-2">
                      <div className="min-w-0">
                        <div className="flex items-center gap-1.5 font-mono-tabular text-sm font-semibold text-slate-100">
                          <Plane className="w-3.5 h-3.5 text-rose-400 shrink-0" />
                          <span>{selectedAircraft.callsign || selectedAircraft.hex.toUpperCase()}</span>
                          {selectedAircraft.emergency && selectedAircraft.emergency !== 'none' && (
                            <span className="rounded bg-red-500/20 border border-red-500/50 px-1.5 py-0.5 text-[10px] text-red-300">
                              EMERG {selectedAircraft.emergency}
                            </span>
                          )}
                        </div>
                        <div className="text-[11px] font-mono-tabular text-slate-400">
                          HEX {selectedAircraft.hex.toUpperCase()}
                          {selectedAircraft.registration ? ` · ${selectedAircraft.registration}` : ''}
                          {selectedAircraft.aircraftType ? ` · ${selectedAircraft.aircraftType}` : ''}
                        </div>
                      </div>
                      <button
                        type="button"
                        onClick={() => setSelectedHex(null)}
                        className="p-1 text-slate-400 hover:text-slate-100"
                        aria-label="Clear selected aircraft"
                      >
                        <X className="w-3.5 h-3.5" />
                      </button>
                    </div>

                    <div className="grid grid-cols-3 gap-1.5 text-[11px] font-mono-tabular">
                      <div className="rounded bg-[#0A0D12] border border-slate-800 px-2 py-1">
                        <div className="text-[10px] text-slate-500">ALT</div>
                        <div className="text-amber-300">
                          {selectedAircraft.onGround ? 'GND' : `${(selectedAircraft.altFt ?? 0).toLocaleString()} ft`}
                        </div>
                      </div>
                      <div className="rounded bg-[#0A0D12] border border-slate-800 px-2 py-1">
                        <div className="text-[10px] text-slate-500">SPD</div>
                        <div className="text-cyan-300">{selectedAircraft.speedKts} kts</div>
                      </div>
                      <div className="rounded bg-[#0A0D12] border border-slate-800 px-2 py-1">
                        <div className="text-[10px] text-slate-500">HDG</div>
                        <div className="text-emerald-300">{Math.round(selectedAircraft.heading)}°</div>
                      </div>
                      <div className="rounded bg-[#0A0D12] border border-slate-800 px-2 py-1">
                        <div className="text-[10px] text-slate-500">V/S</div>
                        <div className="text-slate-200">
                          {selectedAircraft.verticalRateFpm !== null ? `${selectedAircraft.verticalRateFpm} fpm` : '—'}
                        </div>
                      </div>
                      <div className="rounded bg-[#0A0D12] border border-slate-800 px-2 py-1">
                        <div className="text-[10px] text-slate-500">SQWK</div>
                        <div className="text-slate-200">{selectedAircraft.squawk || '—'}</div>
                      </div>
                      <div className="rounded bg-[#0A0D12] border border-slate-800 px-2 py-1">
                        <div className="text-[10px] text-slate-500">SRC</div>
                        <div className="text-slate-200">
                          {selectedAircraft.source === 'opensky' ? 'OpenSky' : 'adsb.lol'}
                        </div>
                      </div>
                    </div>

                    <div className="flex items-center justify-between text-[11px] font-mono-tabular text-slate-400">
                      <span>
                        {selectedAircraft.lat.toFixed(3)}, {selectedAircraft.lon.toFixed(3)}
                      </span>
                      <button
                        type="button"
                        onClick={() => sceneApiRef.current?.focusGeo(selectedAircraft.lat, selectedAircraft.lon)}
                        className="text-cyan-300 hover:text-cyan-200 underline underline-offset-2"
                      >
                        Center Camera
                      </button>
                    </div>

                    <div className="grid grid-cols-3 gap-1.5 pt-1">
                      <button
                        type="button"
                        disabled={trackLoading}
                        onClick={() => void handleLoadTrack(selectedAircraft.hex)}
                        className="inline-flex items-center justify-center gap-1 rounded border border-cyan-500/40 bg-cyan-500/15 px-2 py-1.5 text-[11px] font-medium text-cyan-200 hover:bg-cyan-500/25 disabled:opacity-50"
                      >
                        <Route className="w-3 h-3" />
                        {trackLoading ? 'Loading' : 'Track'}
                      </button>
                      <button
                        type="button"
                        disabled={legsLoading}
                        onClick={() => void handleLoadRecentLegs(selectedAircraft.hex)}
                        className="inline-flex items-center justify-center gap-1 rounded border border-amber-500/40 bg-amber-500/15 px-2 py-1.5 text-[11px] font-medium text-amber-200 hover:bg-amber-500/25 disabled:opacity-50"
                      >
                        <History className="w-3 h-3" />
                        {legsLoading ? 'Loading' : '48h Legs'}
                      </button>
                      <button
                        type="button"
                        onClick={() => void handleSaveAircraftToLog(selectedAircraft)}
                        className="inline-flex items-center justify-center gap-1 rounded border border-emerald-500/40 bg-emerald-500/15 px-2 py-1.5 text-[11px] font-medium text-emerald-200 hover:bg-emerald-500/25"
                      >
                        <BookmarkPlus className="w-3 h-3" />
                        Save Log
                      </button>
                    </div>

                    {saveFeedback && <p className="text-[11px] text-emerald-300">{saveFeedback}</p>}
                    {trackError && <p className="text-[11px] text-amber-300">{trackError}</p>}
                    {legsError && <p className="text-[11px] text-amber-300">{legsError}</p>}

                    {activeTrack && (
                      <div className="rounded border border-cyan-500/30 bg-[#0A0D12] px-2.5 py-1.5 text-[11px] font-mono-tabular text-cyan-200 flex items-center justify-between">
                        <span>Track plotted: {activeTrack.path.length} waypoints</span>
                        <button
                          type="button"
                          onClick={() => setActiveTrack(null)}
                          className="text-slate-400 hover:text-slate-200"
                        >
                          Clear
                        </button>
                      </div>
                    )}

                    {historicalLegs && (
                      <div className="rounded border border-slate-800 bg-[#0A0D12] p-2 space-y-1.5">
                        <div className="text-[10px] font-mono-tabular text-slate-400 uppercase tracking-wider">
                          Recent OpenSky Legs ({historicalLegs.length})
                        </div>
                        {historicalLegs.length === 0 ? (
                          <p className="text-[11px] text-slate-500">No historical legs recorded in the last 48h.</p>
                        ) : (
                          historicalLegs.slice(0, 6).map((leg, idx) => (
                            <div
                              key={`${leg.icao24}-${leg.firstSeen}-${idx}`}
                              className="flex items-center justify-between text-[11px] font-mono-tabular border-t border-slate-800/70 pt-1"
                            >
                              <span className="text-amber-300">
                                {leg.estDepartureAirport || '????'} → {leg.estArrivalAirport || '????'}
                              </span>
                              <span className="text-slate-500">{formatUtcTimestamp(leg.firstSeen)}</span>
                            </div>
                          ))
                        )}
                      </div>
                    )}
                  </div>
                )}

                {filteredAircraft.length === 0 ? (
                  <div className="py-8 text-center text-xs text-slate-500">
                    {liveLoading ? 'Fetching live radar vectors...' : 'No matching aircraft in view.'}
                  </div>
                ) : (
                  filteredAircraft.slice(0, 150).map((ac) => {
                    const isSel = ac.hex === selectedHex;
                    return (
                      <button
                        key={ac.hex}
                        type="button"
                        onClick={() => {
                          setSelectedHex(ac.hex);
                          sceneApiRef.current?.focusGeo(ac.lat, ac.lon);
                        }}
                        className={`w-full text-left rounded-md border px-2.5 py-2 transition-colors ${
                          isSel
                            ? 'border-rose-500/70 bg-[#171217]'
                            : 'border-slate-800 bg-[#11151C] hover:border-slate-600'
                        }`}
                      >
                        <div className="flex items-center justify-between gap-2 text-xs font-mono-tabular">
                          <span className="font-semibold text-slate-100 truncate">
                            {ac.callsign || ac.hex.toUpperCase()}
                            {ac.aircraftType ? (
                              <span className="text-slate-500 font-normal"> · {ac.aircraftType}</span>
                            ) : null}
                          </span>
                          <span className={ac.onGround ? 'text-slate-500' : (ac.altFt ?? 0) >= 30000 ? 'text-amber-300' : (ac.altFt ?? 0) >= 15000 ? 'text-emerald-300' : 'text-sky-300'}>
                            {ac.onGround ? 'GND' : `${Math.round((ac.altFt ?? 0) / 100)} FL`}
                          </span>
                        </div>
                        <div className="flex items-center justify-between text-[11px] font-mono-tabular text-slate-500 mt-0.5">
                          <span className="truncate">
                            {ac.hex.toUpperCase()}
                            {ac.registration ? ` · ${ac.registration}` : ''}
                            {ac.originCountry ? ` · ${ac.originCountry}` : ''}
                          </span>
                          <span className="shrink-0">
                            {ac.speedKts}kt · {Math.round(ac.heading)}°
                          </span>
                        </div>
                      </button>
                    );
                  })
                )}
              </div>
            </div>
          ) : (
            <div className="flex-1 flex flex-col overflow-hidden">
              <div className="p-3 border-b border-slate-800/80 space-y-2">
                <div className="flex items-center gap-1.5">
                  <button
                    type="button"
                    disabled={busyAgent !== null}
                    onClick={() => void onRunAiCorrelate()}
                    className="flex-1 inline-flex items-center justify-center gap-1.5 px-3 py-2 rounded-md bg-cyan-500/20 hover:bg-cyan-500/30 border border-cyan-400/50 text-xs font-semibold text-cyan-200 disabled:opacity-50 transition-colors"
                  >
                    <Sparkles className="w-3.5 h-3.5" />
                    {busyAgent === 'flight_correlator' ? 'Correlating...' : 'Correlate Logs with Wall'}
                  </button>
                  <button
                    type="button"
                    onClick={() => setShowAddFlight((v) => !v)}
                    className="inline-flex items-center justify-center p-2 rounded border border-slate-700 hover:border-cyan-400 text-slate-200"
                    title="Add Flight Log"
                    aria-label="Add Flight Log"
                  >
                    <Plus className="w-3.5 h-3.5" />
                  </button>
                  <label
                    className="inline-flex items-center justify-center p-2 rounded border border-slate-700 hover:border-amber-400 text-slate-200 cursor-pointer"
                    title="Import CSV Flight Logs"
                  >
                    <Upload className="w-3.5 h-3.5" />
                    <input
                      type="file"
                      accept=".csv,text/csv"
                      className="sr-only"
                      onChange={(e) => {
                        const f = e.target.files?.[0];
                        if (f) void handleImportCsv(f);
                      }}
                    />
                  </label>
                </div>
                {flightStatusMsg && <p className="text-[11px] text-amber-300">{flightStatusMsg}</p>}
              </div>

              <div className="flex-1 overflow-y-auto p-3 space-y-3">
                {showAddFlight && (
                  <form
                    onSubmit={handleAddFlight}
                    className="rounded-md border border-slate-700 bg-[#080A0D] p-3 space-y-2 text-xs"
                  >
                    <div className="grid grid-cols-2 gap-2">
                      <input
                        required
                        placeholder="Callsign (N784ML)"
                        value={newCallsign}
                        onChange={(e) => setNewCallsign(e.target.value)}
                        className="rounded border border-slate-700 bg-[#10141A] px-2 py-1.5 text-xs text-slate-100"
                      />
                      <input
                        placeholder="Tail Number"
                        value={newTail}
                        onChange={(e) => setNewTail(e.target.value)}
                        className="rounded border border-slate-700 bg-[#10141A] px-2 py-1.5 text-xs text-slate-100"
                      />
                    </div>
                    <input
                      placeholder="Operator / Charter"
                      value={newOperator}
                      onChange={(e) => setNewOperator(e.target.value)}
                      className="w-full rounded border border-slate-700 bg-[#10141A] px-2 py-1.5 text-xs text-slate-100"
                    />
                    <div className="grid grid-cols-2 gap-2">
                      <select
                        value={newOrigin}
                        onChange={(e) => setNewOrigin(e.target.value)}
                        className="rounded border border-slate-700 bg-[#10141A] px-2 py-1.5 text-xs text-slate-100"
                      >
                        {sortedHubCodes.map((c) => (
                          <option key={c} value={c}>
                            From {c}
                          </option>
                        ))}
                      </select>
                      <select
                        value={newDest}
                        onChange={(e) => setNewDest(e.target.value)}
                        className="rounded border border-slate-700 bg-[#10141A] px-2 py-1.5 text-xs text-slate-100"
                      >
                        {sortedHubCodes.map((c) => (
                          <option key={c} value={c}>
                            To {c}
                          </option>
                        ))}
                      </select>
                    </div>
                    <input
                      type="datetime-local"
                      value={newDate}
                      onChange={(e) => setNewDate(e.target.value)}
                      className="w-full rounded border border-slate-700 bg-[#10141A] px-2 py-1.5 text-xs text-slate-100"
                    />
                    <textarea
                      rows={2}
                      placeholder="Notes (passengers, filing overlap, ramp observation)..."
                      value={newNotes}
                      onChange={(e) => setNewNotes(e.target.value)}
                      className="w-full rounded border border-slate-700 bg-[#10141A] px-2 py-1.5 text-xs text-slate-100"
                    />
                    <div className="flex justify-end gap-2">
                      <button
                        type="button"
                        onClick={() => setShowAddFlight(false)}
                        className="px-2.5 py-1 text-slate-400 hover:text-slate-200"
                      >
                        Cancel
                      </button>
                      <button
                        type="submit"
                        className="px-3 py-1 rounded bg-amber-500 hover:bg-amber-400 text-slate-950 font-semibold"
                      >
                        Log Flight
                      </button>
                    </div>
                  </form>
                )}

                {flights.map((f) => {
                  const isSelected = f.id === selectedFlightId;
                  const corr = corrMap.get(f.id);
                  const matchCount = corr?.matchedNodes.length ?? 0;

                  return (
                    <div
                      key={f.id}
                      onClick={() => {
                        setSelectedFlightId(f.id);
                        setOriginCode(f.origin_code);
                        setDestCode(f.dest_code);
                      }}
                      className={`rounded-md border p-3 space-y-2 cursor-pointer transition-colors ${
                        isSelected
                          ? 'border-red-500/70 bg-[#171217]'
                          : 'border-slate-800 bg-[#11151C] hover:border-slate-600'
                      }`}
                    >
                      <div className="flex items-start justify-between gap-2">
                        <div className="min-w-0">
                          <div className="font-mono-tabular text-xs font-semibold text-slate-100">
                            {f.callsign} · {f.origin_code} → {f.dest_code}
                          </div>
                          <div className="text-[11px] font-mono-tabular text-slate-400 truncate">
                            {f.departure_date.slice(0, 16).replace('T', ' ')}Z · {f.operator || f.tail_number}
                          </div>
                        </div>
                        <button
                          type="button"
                          onClick={(e) => {
                            e.stopPropagation();
                            void handleDeleteFlight(f.id);
                          }}
                          className="p-1 text-slate-500 hover:text-red-400 shrink-0"
                          aria-label={`Delete flight ${f.callsign}`}
                        >
                          <Trash2 className="w-3.5 h-3.5" />
                        </button>
                      </div>

                      {f.notes && <p className="text-xs text-slate-400 leading-snug">{f.notes}</p>}

                      {/* Correlated Investigation Cards */}
                      <div className="pt-2 border-t border-slate-800/80 space-y-1.5">
                        <div className="flex items-center justify-between text-[11px] font-mono-tabular">
                          <span className={matchCount > 0 ? 'text-amber-300' : 'text-slate-500'}>
                            {matchCount} wall correlation{matchCount === 1 ? '' : 's'}
                          </span>
                          <button
                            type="button"
                            onClick={(e) => {
                              e.stopPropagation();
                              void handleSpawnFlightCard(f.id);
                            }}
                            className="text-cyan-300 hover:text-cyan-200 underline underline-offset-2"
                          >
                            Pin to Wall
                          </button>
                        </div>

                        {isSelected && corr && corr.matchedNodes.length > 0 && (
                          <div className="space-y-1.5 pt-1">
                            {corr.matchedNodes.map((m) => (
                              <div
                                key={m.nodeId}
                                className="rounded border border-slate-800 bg-[#0A0D12] p-2 text-[11px] space-y-0.5"
                              >
                                <div className="flex items-center justify-between gap-2">
                                  <button
                                    type="button"
                                    onClick={(e) => {
                                      e.stopPropagation();
                                      onJumpToNode(m.nodeId);
                                    }}
                                    className="inline-flex items-center gap-1 text-slate-200 hover:text-cyan-300 font-medium truncate"
                                  >
                                    <span className="truncate">{m.title}</span>
                                    <ExternalLink className="w-3 h-3 shrink-0" />
                                  </button>
                                  <span className="font-mono-tabular text-amber-300 shrink-0">
                                    {m.signalScore.toFixed(1)}
                                  </span>
                                </div>
                                <div className="text-slate-500 leading-snug">{m.reason}</div>
                              </div>
                            ))}
                          </div>
                        )}
                      </div>
                    </div>
                  );
                })}
              </div>
            </div>
          )}
        </aside>
      )}
    </div>
  );
}
