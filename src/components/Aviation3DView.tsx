import { useEffect, useMemo, useRef, useState, type FormEvent } from 'react';
import * as THREE from 'three';
import { OrbitControls } from 'three/examples/jsm/controls/OrbitControls.js';
import { RoomEnvironment } from 'three/examples/jsm/environments/RoomEnvironment.js';
import { geoAzimuthalEquidistant, geoEquirectangular, geoGraticule10, geoPath } from 'd3-geo';
import { feature } from 'topojson-client';
import type { Topology, GeometryCollection } from 'topojson-specification';
import worldAtlasRaw from 'world-atlas/countries-110m.json';
import {
  ChevronDown,
  ChevronUp,
  ExternalLink,
  PanelRightClose,
  PanelRightOpen,
  Play,
  Plus,
  Sparkles,
  Trash2,
  Upload,
  X,
} from 'lucide-react';
import type { AirportHub, FlightCorrelation, FlightLog } from '../types';

const DEG2RAD = Math.PI / 180;
const RAD2DEG = 180 / Math.PI;
const GLOBE_R = 4.2;
const DISK_R = 7.4;

type ProjMode = 'wgs84' | 'lambert' | 'azimuthal';

interface HubCoords {
  name: string;
  lat: number;
  lon: number;
}

const DEFAULT_HUBS: Record<string, HubCoords> = {
  SAN: { name: 'San Diego Intl', lat: 32.7338, lon: -117.1933 },
  LAX: { name: 'Los Angeles Intl', lat: 33.9416, lon: -118.4085 },
  JFK: { name: 'New York JFK', lat: 40.6413, lon: -73.7781 },
  TEB: { name: 'Teterboro Exec', lat: 40.8501, lon: -74.0608 },
  ORD: { name: 'Chicago O’Hare', lat: 41.9742, lon: -87.9073 },
  ATL: { name: 'Atlanta Hartsfield', lat: 33.6407, lon: -84.4277 },
  DFW: { name: 'Dallas/Fort Worth', lat: 32.8998, lon: -97.0403 },
  DEN: { name: 'Denver Intl', lat: 39.8561, lon: -104.6737 },
  SEA: { name: 'Seattle-Tacoma', lat: 47.4502, lon: -122.3088 },
  LHR: { name: 'London Heathrow', lat: 51.47, lon: -0.4543 },
  GVA: { name: 'Geneva Airport', lat: 46.2381, lon: 6.1089 },
  HND: { name: 'Tokyo Haneda', lat: 35.5494, lon: 139.7798 },
  DXB: { name: 'Dubai Intl', lat: 25.2532, lon: 55.3657 },
  SYD: { name: 'Sydney Kingsford', lat: -33.9399, lon: 151.1753 },
  ALW: { name: 'Walla Walla Regional', lat: 46.0949, lon: -118.288 },
};

const FLIGHT_NETWORK: Array<[string, string]> = [
  ['SAN', 'LHR'],
  ['HND', 'JFK'],
  ['LAX', 'SYD'],
  ['DXB', 'JFK'],
  ['LHR', 'HND'],
  ['ORD', 'DXB'],
  ['SYD', 'DXB'],
  ['SEA', 'LHR'],
  ['ATL', 'LHR'],
];

function latLonToSphere(lat: number, lon: number, r = GLOBE_R): THREE.Vector3 {
  const phi = (90 - lat) * DEG2RAD;
  const theta = (lon + 180) * DEG2RAD;
  return new THREE.Vector3(
    -r * Math.sin(phi) * Math.cos(theta),
    r * Math.cos(phi),
    r * Math.sin(phi) * Math.sin(theta)
  );
}

function latLonToGleason(lat: number, lon: number, yOffset = 0): THREE.Vector3 {
  const r = ((90 - lat) / 180) * DISK_R;
  const theta = lon * DEG2RAD;
  return new THREE.Vector3(r * Math.sin(theta), yOffset, r * Math.cos(theta));
}

function latLonToLambert(lat: number, lon: number, unroll = 0, elev = 0): THREE.Vector3 {
  const clampedLat = Math.max(-45, Math.min(89, lat));
  const coneAngle = 0.62 * (1 - unroll);
  const rho = ((90 - clampedLat) / 135) * 6.8 + elev * 0.15;
  const n = 0.65;
  const theta = lon * DEG2RAD * (n + (1 - n) * unroll * 0.35);
  const x = rho * Math.sin(theta);
  const z = rho * Math.cos(theta);
  const y = (1 - unroll) * (3.2 - rho * Math.cos(coneAngle)) + unroll * elev * 0.15;
  return new THREE.Vector3(x, y, z);
}

function sampleGreatCircle(wp1: HubCoords, wp2: HubCoords, steps = 64): Array<{ lat: number; lon: number }> {
  const v1 = latLonToSphere(wp1.lat, wp1.lon, 1).normalize();
  const v2 = latLonToSphere(wp2.lat, wp2.lon, 1).normalize();
  const omega = Math.acos(Math.max(-1, Math.min(1, v1.dot(v2))));
  const pts: Array<{ lat: number; lon: number }> = [];
  for (let i = 0; i <= steps; i++) {
    const t = i / steps;
    const v =
      omega < 1e-4
        ? v1.clone()
        : v1
            .clone()
            .multiplyScalar(Math.sin((1 - t) * omega) / Math.sin(omega))
            .add(v2.clone().multiplyScalar(Math.sin(t * omega) / Math.sin(omega)))
            .normalize();
    const lat = Math.asin(Math.max(-1, Math.min(1, v.y))) * RAD2DEG;
    const lon = ((((Math.atan2(v.z, -v.x) * RAD2DEG - 180) + 540) % 360) - 180);
    pts.push({ lat, lon });
  }
  return pts;
}

function sampleRhumbLine(wp1: HubCoords, wp2: HubCoords, steps = 60): Array<{ lat: number; lon: number }> {
  const pts: Array<{ lat: number; lon: number }> = [];
  let dLon = wp2.lon - wp1.lon;
  if (dLon > 180) dLon -= 360;
  if (dLon < -180) dLon += 360;
  for (let i = 0; i <= steps; i++) {
    const t = i / steps;
    pts.push({
      lat: wp1.lat + (wp2.lat - wp1.lat) * t,
      lon: wp1.lon + dLon * t,
    });
  }
  return pts;
}

function haversineNM(wp1: HubCoords, wp2: HubCoords): number {
  const R_NM = 3440.065;
  const dLat = (wp2.lat - wp1.lat) * DEG2RAD;
  const dLon = (wp2.lon - wp1.lon) * DEG2RAD;
  const a =
    Math.sin(dLat / 2) ** 2 +
    Math.cos(wp1.lat * DEG2RAD) * Math.cos(wp2.lat * DEG2RAD) * Math.sin(dLon / 2) ** 2;
  return 2 * R_NM * Math.asin(Math.sqrt(a));
}

function rhumbDistanceNM(wp1: HubCoords, wp2: HubCoords): number {
  const R_NM = 3440.065;
  const lat1 = wp1.lat * DEG2RAD;
  const lat2 = wp2.lat * DEG2RAD;
  const dLat = lat2 - lat1;
  let dLon = Math.abs(wp2.lon - wp1.lon) * DEG2RAD;
  if (dLon > Math.PI) dLon = 2 * Math.PI - dLon;
  const dPsi = Math.log(Math.tan(Math.PI / 4 + lat2 / 2) / Math.tan(Math.PI / 4 + lat1 / 2));
  const q = Math.abs(dPsi) > 1e-10 ? dLat / dPsi : Math.cos(lat1);
  return Math.sqrt(dLat * dLat + q * q * dLon * dLon) * R_NM;
}

function initialBearing(wp1: HubCoords, wp2: HubCoords): number {
  const lat1 = wp1.lat * DEG2RAD;
  const lat2 = wp2.lat * DEG2RAD;
  const dLon = (wp2.lon - wp1.lon) * DEG2RAD;
  const y = Math.sin(dLon) * Math.cos(lat2);
  const x = Math.cos(lat1) * Math.sin(lat2) - Math.sin(lat1) * Math.cos(lat2) * Math.cos(dLon);
  return (Math.atan2(y, x) * RAD2DEG + 360) % 360;
}

function createEquirectangularTexture(topo: Topology<{ countries: GeometryCollection }>, maxAniso: number): THREE.CanvasTexture {
  const w = 1024;
  const h = 512;
  const canvas = document.createElement('canvas');
  canvas.width = w;
  canvas.height = h;
  const ctx = canvas.getContext('2d')!;

  const grad = ctx.createLinearGradient(0, 0, 0, h);
  grad.addColorStop(0, '#071426');
  grad.addColorStop(0.5, '#092238');
  grad.addColorStop(1, '#061221');
  ctx.fillStyle = grad;
  ctx.fillRect(0, 0, w, h);

  const countries = feature(topo, topo.objects.countries);
  const proj = geoEquirectangular().fitSize([w, h], { type: 'Sphere' });
  const path = geoPath(proj, ctx);

  ctx.beginPath();
  path(geoGraticule10());
  ctx.strokeStyle = 'rgba(34,211,238,0.14)';
  ctx.lineWidth = 0.7;
  ctx.stroke();

  ctx.beginPath();
  path(countries);
  ctx.fillStyle = '#1b473a';
  ctx.fill();
  ctx.strokeStyle = '#38bdf8';
  ctx.lineWidth = 0.85;
  ctx.stroke();

  const tex = new THREE.CanvasTexture(canvas);
  tex.colorSpace = THREE.SRGBColorSpace;
  tex.anisotropy = maxAniso;
  tex.needsUpdate = true;
  return tex;
}

function createBumpTexture(topo: Topology<{ countries: GeometryCollection }>): THREE.CanvasTexture {
  const w = 512;
  const h = 256;
  const canvas = document.createElement('canvas');
  canvas.width = w;
  canvas.height = h;
  const ctx = canvas.getContext('2d')!;
  ctx.fillStyle = '#101010';
  ctx.fillRect(0, 0, w, h);

  const countries = feature(topo, topo.objects.countries);
  const proj = geoEquirectangular().fitSize([w, h], { type: 'Sphere' });
  const path = geoPath(proj, ctx);
  ctx.beginPath();
  path(countries);
  ctx.fillStyle = '#c4c4c4';
  ctx.fill();

  const tex = new THREE.CanvasTexture(canvas);
  tex.needsUpdate = true;
  return tex;
}

function createGleasonTexture(topo: Topology<{ countries: GeometryCollection }>, maxAniso: number): THREE.CanvasTexture {
  const size = 1024;
  const canvas = document.createElement('canvas');
  canvas.width = size;
  canvas.height = size;
  const ctx = canvas.getContext('2d')!;
  const c = size / 2;
  const rMax = size * 0.48;

  ctx.fillStyle = '#081320';
  ctx.fillRect(0, 0, size, size);

  ctx.beginPath();
  ctx.arc(c, c, rMax, 0, Math.PI * 2);
  ctx.fillStyle = '#0b1e30';
  ctx.fill();
  ctx.lineWidth = 10;
  ctx.strokeStyle = 'rgba(226, 232, 240, 0.72)';
  ctx.stroke();

  for (let i = 0; i < 24; i++) {
    const ang = (i / 24) * Math.PI * 2;
    ctx.beginPath();
    ctx.moveTo(c, c);
    ctx.lineTo(c + Math.cos(ang) * rMax, c + Math.sin(ang) * rMax);
    ctx.strokeStyle = 'rgba(245, 158, 11, 0.25)';
    ctx.lineWidth = 1;
    ctx.stroke();
  }

  [
    { frac: (90 - 23.4) / 180, color: 'rgba(245,158,11,0.52)' },
    { frac: 0.5, color: 'rgba(34,211,238,0.62)' },
    { frac: (90 + 23.4) / 180, color: 'rgba(245,158,11,0.52)' },
  ].forEach((ring) => {
    ctx.beginPath();
    ctx.arc(c, c, rMax * ring.frac, 0, Math.PI * 2);
    ctx.strokeStyle = ring.color;
    ctx.lineWidth = 1.6;
    ctx.stroke();
  });

  const countries = feature(topo, topo.objects.countries);
  const proj = geoAzimuthalEquidistant()
    .rotate([0, -90])
    .translate([c, c])
    .scale(rMax / Math.PI)
    .clipAngle(179);
  const path = geoPath(proj, ctx);

  ctx.beginPath();
  path(countries);
  ctx.fillStyle = '#245843';
  ctx.fill();
  ctx.strokeStyle = '#fbbf24';
  ctx.lineWidth = 1.05;
  ctx.stroke();

  const tex = new THREE.CanvasTexture(canvas);
  tex.colorSpace = THREE.SRGBColorSpace;
  tex.anisotropy = maxAniso;
  tex.needsUpdate = true;
  return tex;
}

interface Aviation3DViewProps {
  flights: FlightLog[];
  hubs: AirportHub[];
  onRefreshFlights: () => Promise<void>;
  onJumpToNode: (nodeId: string) => void;
  onRunAiCorrelate: () => Promise<void>;
  busyAgent: string | null;
}

export function Aviation3DView({
  flights,
  hubs,
  onRefreshFlights,
  onJumpToNode,
  onRunAiCorrelate,
  busyAgent,
}: Aviation3DViewProps) {
  const mountRef = useRef<HTMLDivElement | null>(null);
  const [mode, setMode] = useState<ProjMode>('wgs84');
  const [gleasonVisible, setGleasonVisible] = useState(false);
  const [gleasonOpacity, setGleasonOpacity] = useState(1.0);
  const [morphFactor, setMorphFactor] = useState(0);
  const [unrollFactor, setUnrollFactor] = useState(0);
  const [reliefScale, setReliefScale] = useState(1.0);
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
  const [selectedFlightId, setSelectedFlightId] = useState<string | null>(null);
  const [correlations, setCorrelations] = useState<FlightCorrelation[]>([]);
  const [contextLost, setContextLost] = useState(false);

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

  // Fetch live correlations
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

  // Mutable ref holding scene state so React state changes never rebuild WebGL
  const stateRef = useRef({
    mode,
    gleasonVisible,
    gleasonOpacity,
    morphFactor,
    unrollFactor,
    reliefScale,
    showNetwork,
    showFlightLogs,
    showAirports,
    originCode,
    destCode,
    plottedRoutes,
    flights,
    selectedFlightId,
    hubMap,
    animatingMorph: false,
    morphDir: 1,
  });

  const sceneApiRef = useRef<{
    rebuildRoutes: () => void;
    updateVisibility: () => void;
    updateMorph: () => void;
    startMorphAnim: () => void;
  } | null>(null);

  useEffect(() => {
    const s = stateRef.current;
    s.mode = mode;
    s.gleasonVisible = gleasonVisible;
    s.gleasonOpacity = gleasonOpacity;
    s.morphFactor = morphFactor;
    s.unrollFactor = unrollFactor;
    s.reliefScale = reliefScale;
    s.showNetwork = showNetwork;
    s.showFlightLogs = showFlightLogs;
    s.showAirports = showAirports;
    s.originCode = originCode;
    s.destCode = destCode;
    s.plottedRoutes = plottedRoutes;
    s.flights = flights;
    s.selectedFlightId = selectedFlightId;
    s.hubMap = hubMap;

    sceneApiRef.current?.updateVisibility();
    sceneApiRef.current?.updateMorph();
    sceneApiRef.current?.rebuildRoutes();
  }, [
    mode,
    gleasonVisible,
    gleasonOpacity,
    morphFactor,
    unrollFactor,
    reliefScale,
    showNetwork,
    showFlightLogs,
    showAirports,
    originCode,
    destCode,
    plottedRoutes,
    flights,
    selectedFlightId,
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
    scene.background = new THREE.Color(0x070a10);
    scene.fog = new THREE.FogExp2(0x070a10, 0.014);

    const w = Math.max(1, container.clientWidth);
    const h = Math.max(1, container.clientHeight);
    const camera = new THREE.PerspectiveCamera(45, w / h, 0.1, 200);
    camera.position.set(0, 6.2, 13.8);

    const renderer = new THREE.WebGLRenderer({
      antialias: !isSoftwareGl,
      powerPreference: 'high-performance',
    });
    renderer.outputColorSpace = THREE.SRGBColorSpace;
    renderer.toneMapping = THREE.ACESFilmicToneMapping;
    renderer.toneMappingExposure = 1.08;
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

    // Mandatory studio environment map via RoomEnvironment
    const pmrem = new THREE.PMREMGenerator(renderer);
    const envTex = pmrem.fromScene(new RoomEnvironment(), 0.04).texture;
    scene.environment = envTex;
    pmrem.dispose();

    const controls = new OrbitControls(camera, renderer.domElement);
    controls.enableDamping = !isSoftwareGl;
    controls.dampingFactor = 0.06;
    controls.minDistance = 5.4;
    controls.maxDistance = 36;

    // Warm key + cool hemisphere lighting rig
    scene.add(new THREE.HemisphereLight(0xbde0ff, 0x0b111c, 0.85));
    const keyLight = new THREE.DirectionalLight(0xfff1dc, 1.15);
    keyLight.position.set(12, 16, 10);
    scene.add(keyLight);
    const rimLight = new THREE.DirectionalLight(0x22d3ee, 0.4);
    rimLight.position.set(-14, -6, -12);
    scene.add(rimLight);

    // Procedural offline textures directly from bundled world-atlas TopoJSON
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
    };
    Object.values(groups).forEach((g) => scene.add(g));

    // 1. WGS 84 Globe + Atmosphere + Orbiting GPS Satellites
    const wgsMat = new THREE.MeshStandardMaterial({
      map: equirectTex,
      bumpMap: bumpTex,
      bumpScale: 0.08,
      roughness: 0.68,
      metalness: 0.14,
    });
    const wgsMesh = new THREE.Mesh(new THREE.SphereGeometry(GLOBE_R, 72, 48), wgsMat);
    groups.wgs84.add(wgsMesh);

    const atmoMesh = new THREE.Mesh(
      new THREE.SphereGeometry(GLOBE_R * 1.038, 48, 32),
      new THREE.MeshBasicMaterial({
        color: 0x22d3ee,
        transparent: true,
        opacity: 0.075,
        side: THREE.BackSide,
      })
    );
    groups.wgs84.add(atmoMesh);

    const satellites: Array<{ mesh: THREE.Mesh; radius: number; speed: number; phase: number; inc: number }> = [];
    const satBeams: THREE.Line[] = [];
    const satGeo = new THREE.BoxGeometry(0.16, 0.07, 0.07);
    const satMat = new THREE.MeshBasicMaterial({ color: 0x22d3ee });
    for (let i = 0; i < 6; i++) {
      const m = new THREE.Mesh(satGeo, satMat);
      groups.wgs84.add(m);
      satellites.push({
        mesh: m,
        radius: GLOBE_R + 1.35 + (i % 2) * 0.4,
        speed: 0.25 + (i % 3) * 0.07,
        phase: (i / 6) * Math.PI * 2,
        inc: (i % 2 === 0 ? 55 : -55) * DEG2RAD,
      });
      const beamGeo = new THREE.BufferGeometry().setFromPoints([new THREE.Vector3(), new THREE.Vector3()]);
      const beam = new THREE.Line(
        beamGeo,
        new THREE.LineBasicMaterial({ color: 0x22d3ee, transparent: true, opacity: 0.24 })
      );
      satBeams.push(beam);
      groups.wgs84.add(beam);
    }

    // 2. Lambert Cone
    const lambertMat = new THREE.MeshStandardMaterial({
      map: equirectTex,
      side: THREE.DoubleSide,
      transparent: true,
      opacity: 0.92,
      roughness: 0.72,
    });
    const lambertMesh = new THREE.Mesh(new THREE.CylinderGeometry(0.8, 6.2, 5.2, 72, 1, true), lambertMat);
    lambertMesh.position.y = 0.6;
    groups.lambert.add(lambertMesh);

    // 3. Azimuthal Polar Disk
    const azGeo = new THREE.CircleGeometry(DISK_R, 96);
    azGeo.rotateX(-Math.PI / 2);
    const azMesh = new THREE.Mesh(
      azGeo,
      new THREE.MeshStandardMaterial({ map: gleasonTex, side: THREE.DoubleSide, roughness: 0.75 })
    );
    groups.azimuthal.add(azMesh);

    // 4. Gleason 1892 Overlay
    const glGeo = new THREE.CircleGeometry(DISK_R, 96);
    glGeo.rotateX(-Math.PI / 2);
    const gleasonMat = new THREE.MeshStandardMaterial({
      map: gleasonTex,
      bumpMap: bumpTex,
      bumpScale: 0.06,
      side: THREE.DoubleSide,
      transparent: true,
      opacity: 1.0,
      roughness: 0.72,
    });
    const gleasonMesh = new THREE.Mesh(glGeo, gleasonMat);
    gleasonMesh.position.y = 0.02;
    groups.gleason.add(gleasonMesh);

    // 5. Morph Surface (WGS 84 Globe -> Flat Gleason Disk)
    const morphGeo = new THREE.PlaneGeometry(1, 1, 64, 32);
    const morphMesh = new THREE.Mesh(
      morphGeo,
      new THREE.MeshStandardMaterial({ map: equirectTex, side: THREE.DoubleSide, roughness: 0.7 })
    );
    groups.morph.add(morphMesh);

    const projectPoint = (lat: number, lon: number, elev = 0): THREE.Vector3 => {
      const s = stateRef.current;
      if (s.morphFactor > 0.001) {
        return latLonToSphere(lat, lon, GLOBE_R + elev).lerp(latLonToGleason(lat, lon, elev), s.morphFactor);
      }
      if (s.mode === 'lambert') return latLonToLambert(lat, lon, s.unrollFactor, elev);
      if (s.mode === 'azimuthal' || s.gleasonVisible) return latLonToGleason(lat, lon, elev);
      return latLonToSphere(lat, lon, GLOBE_R + elev);
    };

    const projectArcPoints = (pts: Array<{ lat: number; lon: number }>, baseElev: number, maxArcScale = 1.0) => {
      const s = stateRef.current;
      const n = pts.length;
      if (n < 2) return pts.map((pt) => projectPoint(pt.lat, pt.lon, baseElev));
      const flatWeight = s.gleasonVisible || s.mode === 'azimuthal' ? 1 : s.morphFactor;
      const chord = projectPoint(pts[0].lat, pts[0].lon, 0).distanceTo(
        projectPoint(pts[n - 1].lat, pts[n - 1].lon, 0)
      );
      const peakArc = Math.min(2.2, Math.max(0.28, chord * 0.16)) * maxArcScale * flatWeight;
      return pts.map((pt, i) => {
        const t = i / (n - 1);
        const arcLift = Math.sin(t * Math.PI) * peakArc;
        return projectPoint(pt.lat, pt.lon, baseElev + arcLift);
      });
    };

    const updateMorph = () => {
      const s = stateRef.current;
      const pos = morphMesh.geometry.attributes.position as THREE.BufferAttribute;
      const uv = morphMesh.geometry.attributes.uv as THREE.BufferAttribute;
      for (let i = 0; i < pos.count; i++) {
        const lon = uv.getX(i) * 360 - 180;
        const lat = uv.getY(i) * 180 - 90;
        const p = latLonToSphere(lat, lon, GLOBE_R).lerp(latLonToGleason(lat, lon, 0), s.morphFactor);
        pos.setXYZ(i, p.x, p.y, p.z);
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
      gleasonMat.opacity = s.gleasonOpacity;
      wgsMat.bumpScale = 0.08 * s.reliefScale;
      gleasonMat.bumpScale = 0.06 * s.reliefScale;
    };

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

    const rebuildRoutes = () => {
      const s = stateRef.current;
      clearGroup(groups.route);

      // Major hub markers
      if (s.showAirports) {
        const hubGeo = new THREE.SphereGeometry(0.085, 12, 12);
        Object.entries(s.hubMap).forEach(([code, info]) => {
          const isSel = code === s.originCode || code === s.destCode;
          const m = new THREE.Mesh(
            hubGeo,
            new THREE.MeshBasicMaterial({ color: isSel ? 0xf59e0b : 0x22d3ee })
          );
          m.position.copy(projectPoint(info.lat, info.lon, 0.06));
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
              new THREE.LineBasicMaterial({ color: 0x38bdf8, transparent: true, opacity: 0.25 })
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
            isSel ? 0.22 : 0.14,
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
        const gcPts = projectArcPoints(sampleGreatCircle(wp1, wp2, 64), 0.18, 1.15);
        groups.route.add(
          new THREE.Line(
            new THREE.BufferGeometry().setFromPoints(gcPts),
            new THREE.LineBasicMaterial({ color: 0x22d3ee })
          )
        );
        const rhPts = projectArcPoints(sampleRhumbLine(wp1, wp2, 56), 0.15, 0.78);
        groups.route.add(
          new THREE.Line(
            new THREE.BufferGeometry().setFromPoints(rhPts),
            new THREE.LineBasicMaterial({ color: 0xf59e0b })
          )
        );
      }
    };

    sceneApiRef.current = {
      rebuildRoutes,
      updateVisibility,
      updateMorph,
      startMorphAnim: () => {
        stateRef.current.morphDir = stateRef.current.morphFactor >= 0.99 ? -1 : 1;
        stateRef.current.animatingMorph = true;
      },
    };

    updateVisibility();
    updateMorph();
    rebuildRoutes();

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

    // Pre-allocated vector to avoid per-frame GC
    const _originPos = new THREE.Vector3();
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
        if (wp) _originPos.copy(latLonToSphere(wp.lat, wp.lon, GLOBE_R));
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
      renderer.domElement.removeEventListener('webglcontextlost', handleLost);
      renderer.domElement.removeEventListener('webglcontextrestored', handleRestored);
      clearGroup(groups.route);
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
    <div className="relative flex h-full w-full overflow-hidden bg-[#070A10]">
      {/* 3D Canvas Viewport */}
      <div className="relative flex-1 h-full overflow-hidden">
        <div ref={mountRef} className="w-full h-full" />

        {contextLost && (
          <div className="absolute inset-0 z-30 flex items-center justify-center bg-[#070A10]/90 text-sm text-amber-300">
            WebGL rendering context interrupted — reload to restore the 3D viewport.
          </div>
        )}

        {/* Top-left Projection Spec Header (hidden on narrow mobile to avoid HUD collision) */}
        <div className="hidden md:block absolute top-3 left-3 z-20 rounded-md border border-cyan-500/30 bg-[#0A0E16]/90 px-3.5 py-2">
          <div className="font-display text-lg font-bold tracking-wider text-cyan-300 leading-none">
            Flight Path Projections
          </div>
          <div className="text-[11px] font-mono-tabular text-slate-400 mt-0.5">
            WGS 84 · Lambert Cone · Gleason 1892
          </div>
        </div>

        {/* Top-right projection switcher + drawer toggle */}
        <div className="absolute top-2.5 left-2.5 right-2.5 md:left-auto md:top-3 md:right-3 z-20 flex items-center justify-between md:justify-end gap-1.5">
          <div className="flex items-center gap-1 rounded-md border border-slate-800 bg-[#0A0E16]/92 p-1 overflow-x-auto no-scrollbar max-w-[calc(100%-48px)] md:max-w-none">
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
            className="min-h-[40px] min-w-[40px] md:min-h-0 md:min-w-0 inline-flex items-center justify-center p-2 rounded-md border border-slate-800 bg-[#0A0E16]/92 text-slate-300 hover:text-cyan-300 shrink-0"
            aria-label={drawerOpen ? 'Hide flight correlation panel' : 'Show flight correlation panel'}
          >
            {drawerOpen ? <PanelRightClose className="w-4 h-4" /> : <PanelRightOpen className="w-4 h-4" />}
          </button>
        </div>

        {/* Collapsible Bottom Control Dock (Zero Center Occlusion) */}
        <div
          className={`absolute left-1/2 -translate-x-1/2 z-20 transition-transform duration-200 max-w-[94%] w-[900px] ${
            dockCollapsed ? 'bottom-0 translate-y-[calc(100%-34px)]' : 'bottom-3 translate-y-0'
          }`}
        >
          <div className="flex justify-center">
            <button
              type="button"
              onClick={() => setDockCollapsed((v) => !v)}
              className="inline-flex items-center gap-1 rounded-t-md border border-b-0 border-slate-700/80 bg-[#0A0E16]/94 px-3 py-1 text-[11px] font-medium text-slate-300 hover:text-cyan-200"
            >
              {dockCollapsed ? <ChevronUp className="w-3.5 h-3.5" /> : <ChevronDown className="w-3.5 h-3.5" />}
              {dockCollapsed ? 'Show Map Controls' : 'Hide Map Controls'}
            </button>
          </div>

          <div className="rounded-md border border-slate-700/80 bg-[#0A0E16]/94 px-4 py-3 space-y-3 text-xs">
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

              {/* Overlay & relief */}
              <div className="space-y-1.5">
                <div className="flex justify-between text-[11px] font-mono-tabular text-slate-300">
                  <span>Gleason Opacity / Relief</span>
                  <span>{Math.round(gleasonOpacity * 100)}% · {reliefScale.toFixed(1)}x</span>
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
                <div className="flex items-center gap-1.5 pt-0.5">
                  <button
                    type="button"
                    onClick={() => setShowFlightLogs((v) => !v)}
                    className={`px-2 py-0.5 rounded text-[11px] border ${
                      showFlightLogs ? 'border-red-500/50 bg-red-500/15 text-red-200' : 'border-slate-700 text-slate-400'
                    }`}
                  >
                    Logs: {showFlightLogs ? 'ON' : 'OFF'}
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
                      <option key={c} value={c}>{c}</option>
                    ))}
                  </select>
                  <span className="text-slate-500">→</span>
                  <select
                    value={destCode}
                    onChange={(e) => setDestCode(e.target.value)}
                    className="flex-1 bg-[#080A0D] border border-slate-700 rounded px-2 py-1 text-[11px] text-slate-200"
                  >
                    {sortedHubCodes.map((c) => (
                      <option key={c} value={c}>{c}</option>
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

      {/* Right-hand Historical Travel Logs & Wall Correlation Drawer */}
      {drawerOpen && (
        <aside className="fixed inset-0 z-50 w-full lg:static lg:w-[360px] shrink-0 h-full border-l border-slate-800/80 bg-[#0D1117] flex flex-col overflow-hidden pb-safe">
          <div className="px-4 py-3 border-b border-slate-800/80 flex items-center justify-between gap-2">
            <div className="min-w-0">
              <h2 className="font-display text-lg font-semibold tracking-wide text-slate-100 truncate">
                Flight Log Correlation
              </h2>
              <p className="text-[11px] font-mono-tabular text-slate-400">
                {flights.length} archived logs linked against wall
              </p>
            </div>
            <div className="flex items-center gap-1 shrink-0">
              <button
                type="button"
                onClick={() => setShowAddFlight((v) => !v)}
                className="min-h-[38px] min-w-[38px] lg:min-h-0 lg:min-w-0 inline-flex items-center justify-center p-1.5 rounded border border-slate-700 hover:border-cyan-400 text-slate-200"
                title="Add Flight Log"
                aria-label="Add Flight Log"
              >
                <Plus className="w-3.5 h-3.5" />
              </button>
              <label
                className="min-h-[38px] min-w-[38px] lg:min-h-0 lg:min-w-0 inline-flex items-center justify-center p-1.5 rounded border border-slate-700 hover:border-amber-400 text-slate-200 cursor-pointer"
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
              <button
                type="button"
                onClick={() => setDrawerOpen(false)}
                className="lg:hidden min-h-[38px] min-w-[38px] inline-flex items-center justify-center p-1.5 rounded text-slate-400 hover:text-slate-100"
                aria-label="Close flight log drawer"
              >
                <X className="w-5 h-5" />
              </button>
            </div>
          </div>

          <div className="p-3 border-b border-slate-800/80">
            <button
              type="button"
              disabled={busyAgent !== null}
              onClick={() => void onRunAiCorrelate()}
              className="w-full inline-flex items-center justify-center gap-1.5 px-3 py-2 rounded-md bg-cyan-500/20 hover:bg-cyan-500/30 border border-cyan-400/50 text-xs font-semibold text-cyan-200 disabled:opacity-50 transition-colors"
            >
              <Sparkles className="w-3.5 h-3.5" />
              {busyAgent === 'flight_correlator' ? 'Correlating Logs...' : 'Correlate Logs with Wall'}
            </button>
            {flightStatusMsg && (
              <p className="mt-2 text-[11px] text-amber-300">{flightStatusMsg}</p>
            )}
          </div>

          <div className="flex-1 overflow-y-auto p-3 space-y-3">
            {showAddFlight && (
              <form onSubmit={handleAddFlight} className="rounded-md border border-slate-700 bg-[#080A0D] p-3 space-y-2 text-xs">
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
                    {sortedHubCodes.map((c) => <option key={c} value={c}>From {c}</option>)}
                  </select>
                  <select
                    value={newDest}
                    onChange={(e) => setNewDest(e.target.value)}
                    className="rounded border border-slate-700 bg-[#10141A] px-2 py-1.5 text-xs text-slate-100"
                  >
                    {sortedHubCodes.map((c) => <option key={c} value={c}>To {c}</option>)}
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
        </aside>
      )}
    </div>
  );
}
