import * as THREE from 'three';
import { geoAzimuthalEquidistant, geoEquirectangular, geoGraticule, geoPath } from 'd3-geo';
import { feature } from 'topojson-client';
import type { GeometryCollection, Topology } from 'topojson-specification';

export const DEG2RAD = Math.PI / 180;
export const RAD2DEG = 180 / Math.PI;
export const GLOBE_R = 4.2;
export const DISK_R = 7.6;

export type ProjMode = 'wgs84' | 'lambert' | 'azimuthal';

export interface HubCoords {
  name: string;
  lat: number;
  lon: number;
}

export const DEFAULT_HUBS: Record<string, HubCoords> = {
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
  FRA: { name: 'Frankfurt Main', lat: 50.0379, lon: 8.5622 },
  CDG: { name: 'Paris CDG', lat: 49.0097, lon: 2.5479 },
  GVA: { name: 'Geneva Airport', lat: 46.2381, lon: 6.1089 },
  HND: { name: 'Tokyo Haneda', lat: 35.5494, lon: 139.7798 },
  DXB: { name: 'Dubai Intl', lat: 25.2532, lon: 55.3657 },
  SYD: { name: 'Sydney Kingsford', lat: -33.9399, lon: 151.1753 },
  ALW: { name: 'Walla Walla Regional', lat: 46.0949, lon: -118.288 },
};

export const FLIGHT_NETWORK: Array<[string, string]> = [
  ['SAN', 'LHR'],
  ['HND', 'JFK'],
  ['LAX', 'SYD'],
  ['DXB', 'JFK'],
  ['LHR', 'HND'],
  ['ORD', 'DXB'],
  ['SYD', 'DXB'],
  ['SEA', 'LHR'],
  ['ATL', 'LHR'],
  ['FRA', 'LAX'],
];

export function latLonToSphere(lat: number, lon: number, r = GLOBE_R, out = new THREE.Vector3()): THREE.Vector3 {
  const phi = (90 - lat) * DEG2RAD;
  const theta = (lon + 180) * DEG2RAD;
  return out.set(
    -r * Math.sin(phi) * Math.cos(theta),
    r * Math.cos(phi),
    r * Math.sin(phi) * Math.sin(theta)
  );
}

export function latLonToGleason(lat: number, lon: number, yOffset = 0, out = new THREE.Vector3()): THREE.Vector3 {
  const r = ((90 - lat) / 180) * DISK_R;
  const theta = lon * DEG2RAD;
  return out.set(r * Math.sin(theta), yOffset, r * Math.cos(theta));
}

export function latLonToLambert(lat: number, lon: number, unroll = 0, elev = 0, out = new THREE.Vector3()): THREE.Vector3 {
  const clampedLat = Math.max(-45, Math.min(89, lat));
  const coneAngle = 0.62 * (1 - unroll);
  const rho = ((90 - clampedLat) / 135) * 6.9 + elev * 0.14;
  const n = 0.65;
  const theta = lon * DEG2RAD * (n + (1 - n) * unroll * 0.35);
  const x = rho * Math.sin(theta);
  const z = rho * Math.cos(theta);
  const y = (1 - unroll) * (3.2 - rho * Math.cos(coneAngle)) + unroll * elev * 0.14;
  return out.set(x, y, z);
}

export function projectGeoPoint(
  lat: number,
  lon: number,
  elev: number,
  mode: ProjMode,
  gleasonVisible: boolean,
  morphFactor: number,
  unrollFactor: number,
  out = new THREE.Vector3()
): THREE.Vector3 {
  if (morphFactor > 0.001) {
    const a = latLonToSphere(lat, lon, GLOBE_R + elev, new THREE.Vector3());
    const b = latLonToGleason(lat, lon, elev, new THREE.Vector3());
    return out.copy(a).lerp(b, morphFactor);
  }
  if (mode === 'lambert' && !gleasonVisible) {
    return latLonToLambert(lat, lon, unrollFactor, elev, out);
  }
  if (mode === 'azimuthal' || gleasonVisible) {
    return latLonToGleason(lat, lon, elev, out);
  }
  return latLonToSphere(lat, lon, GLOBE_R + elev, out);
}

export function sampleGreatCircle(wp1: HubCoords, wp2: HubCoords, steps = 64): Array<{ lat: number; lon: number }> {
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
    const lon = (((Math.atan2(v.z, -v.x) * RAD2DEG - 180) + 540) % 360) - 180;
    pts.push({ lat, lon });
  }
  return pts;
}

export function sampleRhumbLine(wp1: HubCoords, wp2: HubCoords, steps = 60): Array<{ lat: number; lon: number }> {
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

export function haversineNM(wp1: { lat: number; lon: number }, wp2: { lat: number; lon: number }): number {
  const R_NM = 3440.065;
  const dLat = (wp2.lat - wp1.lat) * DEG2RAD;
  const dLon = (wp2.lon - wp1.lon) * DEG2RAD;
  const a =
    Math.sin(dLat / 2) ** 2 +
    Math.cos(wp1.lat * DEG2RAD) * Math.cos(wp2.lat * DEG2RAD) * Math.sin(dLon / 2) ** 2;
  return 2 * R_NM * Math.asin(Math.sqrt(a));
}

export function rhumbDistanceNM(wp1: HubCoords, wp2: HubCoords): number {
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

export function initialBearing(wp1: HubCoords, wp2: HubCoords): number {
  const lat1 = wp1.lat * DEG2RAD;
  const lat2 = wp2.lat * DEG2RAD;
  const dLon = (wp2.lon - wp1.lon) * DEG2RAD;
  const y = Math.sin(dLon) * Math.cos(lat2);
  const x = Math.cos(lat1) * Math.sin(lat2) - Math.sin(lat1) * Math.cos(lat2) * Math.cos(dLon);
  return (Math.atan2(y, x) * RAD2DEG + 360) % 360;
}

export function extrapolatePosition(
  lat: number,
  lon: number,
  speedKts: number,
  headingDeg: number,
  elapsedSec: number
): { lat: number; lon: number } {
  if (speedKts <= 5 || elapsedSec <= 0) return { lat, lon };
  // Cap dead-reckoning to 45s so stale aircraft never fly off course
  const capped = Math.min(45, elapsedSec);
  const distNm = (speedKts * capped) / 3600;
  const angDist = distNm / 3440.065;
  const brng = headingDeg * DEG2RAD;
  const lat1 = lat * DEG2RAD;
  const lon1 = lon * DEG2RAD;

  const lat2 = Math.asin(
    Math.max(
      -1,
      Math.min(1, Math.sin(lat1) * Math.cos(angDist) + Math.cos(lat1) * Math.sin(angDist) * Math.cos(brng))
    )
  );
  const lon2 =
    lon1 +
    Math.atan2(
      Math.sin(brng) * Math.sin(angDist) * Math.cos(lat1),
      Math.cos(angDist) - Math.sin(lat1) * Math.sin(lat2)
    );
  const outLon = (((lon2 * RAD2DEG) + 540) % 360) - 180;
  return { lat: Math.max(-85, Math.min(85, lat2 * RAD2DEG)), lon: outLon };
}

export function altitudeColor(altFt: number | null, onGround: boolean, selected: boolean, out = new THREE.Color()): THREE.Color {
  if (selected) return out.setHex(0xff3b5c);
  if (onGround) return out.setHex(0x64748b);
  const a = altFt ?? 0;
  if (a >= 30000) return out.setHex(0xfbbf24); // cruise high — warm amber gold
  if (a >= 15000) return out.setHex(0x34d399); // mid climb/desc — emerald
  return out.setHex(0x38bdf8); // low/approach — crisp sky cyan
}

export function findNearestHubCode(lat: number, lon: number, hubMap: Record<string, HubCoords>): string {
  let bestCode = 'LAX';
  let bestDist = Infinity;
  for (const [code, h] of Object.entries(hubMap)) {
    const d = haversineNM({ lat, lon }, h);
    if (d < bestDist) {
      bestDist = d;
      bestCode = code;
    }
  }
  return bestCode;
}

// ============================================================
// HIGH-RESOLUTION PROCEDURAL TEXTURES (ZERO EXTERNAL ASSETS)
// ============================================================

export function createEquirectangularTexture(
  topo: Topology<{ countries: GeometryCollection }>,
  maxAniso: number
): THREE.CanvasTexture {
  const w = 2048;
  const h = 1024;
  const canvas = document.createElement('canvas');
  canvas.width = w;
  canvas.height = h;
  const ctx = canvas.getContext('2d')!;

  // Ocean bathymetry gradient
  const grad = ctx.createLinearGradient(0, 0, 0, h);
  grad.addColorStop(0.0, '#071324');
  grad.addColorStop(0.18, '#081b32');
  grad.addColorStop(0.5, '#0b2540');
  grad.addColorStop(0.82, '#081b32');
  grad.addColorStop(1.0, '#061120');
  ctx.fillStyle = grad;
  ctx.fillRect(0, 0, w, h);

  const countries = feature(topo, topo.objects.countries);
  const proj = geoEquirectangular().fitSize([w, h], { type: 'Sphere' });
  const path = geoPath(proj, ctx);

  // Graticule every 15 degrees
  ctx.beginPath();
  path(geoGraticule().step([15, 15])());
  ctx.strokeStyle = 'rgba(56, 189, 248, 0.12)';
  ctx.lineWidth = 0.9;
  ctx.stroke();

  // Subtle Tropic & Equator bands
  const latLines = [
    { lat: 0, color: 'rgba(34, 211, 238, 0.34)', width: 1.5, dash: [] as number[] },
    { lat: 23.436, color: 'rgba(245, 158, 11, 0.28)', width: 1.1, dash: [6, 6] },
    { lat: -23.436, color: 'rgba(245, 158, 11, 0.28)', width: 1.1, dash: [6, 6] },
    { lat: 66.56, color: 'rgba(148, 163, 184, 0.22)', width: 0.9, dash: [4, 6] },
  ];
  for (const line of latLines) {
    const coords = Array.from({ length: 181 }, (_, i) => [-180 + i * 2, line.lat]);
    ctx.save();
    ctx.setLineDash(line.dash);
    ctx.beginPath();
    path({ type: 'LineString', coordinates: coords });
    ctx.strokeStyle = line.color;
    ctx.lineWidth = line.width;
    ctx.stroke();
    ctx.restore();
  }

  // Coastal shelf glow pass
  ctx.save();
  ctx.beginPath();
  path(countries);
  ctx.strokeStyle = 'rgba(34, 211, 238, 0.22)';
  ctx.lineWidth = 6;
  ctx.stroke();
  ctx.restore();

  // Continent body fill
  const landGrad = ctx.createLinearGradient(0, 0, 0, h);
  landGrad.addColorStop(0, '#1e3a4c');
  landGrad.addColorStop(0.25, '#193b39');
  landGrad.addColorStop(0.5, '#1c463d');
  landGrad.addColorStop(0.75, '#193a38');
  landGrad.addColorStop(1, '#263848');
  ctx.beginPath();
  path(countries);
  ctx.fillStyle = landGrad;
  ctx.fill();

  // Crisp country borders & glowing coastline
  ctx.beginPath();
  path(countries);
  ctx.strokeStyle = 'rgba(94, 234, 212, 0.62)';
  ctx.lineWidth = 1.05;
  ctx.stroke();

  // Subtle amber night-light glow pools around major global hubs
  Object.values(DEFAULT_HUBS).forEach((hub) => {
    const p = proj([hub.lon, hub.lat]);
    if (!p) return;
    const rad = ctx.createRadialGradient(p[0], p[1], 0, p[0], p[1], 22);
    rad.addColorStop(0, 'rgba(251, 191, 36, 0.42)');
    rad.addColorStop(0.45, 'rgba(245, 158, 11, 0.14)');
    rad.addColorStop(1, 'rgba(245, 158, 11, 0)');
    ctx.fillStyle = rad;
    ctx.beginPath();
    ctx.arc(p[0], p[1], 22, 0, Math.PI * 2);
    ctx.fill();
  });

  const tex = new THREE.CanvasTexture(canvas);
  tex.colorSpace = THREE.SRGBColorSpace;
  tex.anisotropy = maxAniso;
  tex.needsUpdate = true;
  return tex;
}

export function createBumpTexture(topo: Topology<{ countries: GeometryCollection }>): THREE.CanvasTexture {
  const w = 1024;
  const h = 512;
  const canvas = document.createElement('canvas');
  canvas.width = w;
  canvas.height = h;
  const ctx = canvas.getContext('2d')!;
  ctx.fillStyle = '#0c0c0c';
  ctx.fillRect(0, 0, w, h);

  const countries = feature(topo, topo.objects.countries);
  const proj = geoEquirectangular().fitSize([w, h], { type: 'Sphere' });
  const path = geoPath(proj, ctx);

  ctx.save();
  ctx.shadowColor = '#ffffff';
  ctx.shadowBlur = 4;
  ctx.beginPath();
  path(countries);
  ctx.fillStyle = '#c8c8c8';
  ctx.fill();
  ctx.restore();

  const tex = new THREE.CanvasTexture(canvas);
  tex.needsUpdate = true;
  return tex;
}

export function createGleasonTexture(
  topo: Topology<{ countries: GeometryCollection }>,
  maxAniso: number
): THREE.CanvasTexture {
  const size = 2048;
  const canvas = document.createElement('canvas');
  canvas.width = size;
  canvas.height = size;
  const ctx = canvas.getContext('2d')!;
  const c = size / 2;
  const rMax = size * 0.455;

  // Outer matte obsidian space surround
  ctx.fillStyle = '#060a10';
  ctx.fillRect(0, 0, size, size);

  // Subtle brass outer compass bezel
  ctx.beginPath();
  ctx.arc(c, c, rMax + 34, 0, Math.PI * 2);
  ctx.fillStyle = '#0d1522';
  ctx.fill();
  ctx.lineWidth = 2;
  ctx.strokeStyle = 'rgba(245, 158, 11, 0.45)';
  ctx.stroke();

  // Inner ocean disk radial bathymetry
  const oceanGrad = ctx.createRadialGradient(c, c, rMax * 0.04, c, c, rMax);
  oceanGrad.addColorStop(0, '#102741');
  oceanGrad.addColorStop(0.5, '#0b1d33');
  oceanGrad.addColorStop(0.88, '#09192b');
  oceanGrad.addColorStop(1, '#122638');
  ctx.beginPath();
  ctx.arc(c, c, rMax, 0, Math.PI * 2);
  ctx.fillStyle = oceanGrad;
  ctx.fill();

  // Antarctic outer ice-wall bevel ring
  ctx.beginPath();
  ctx.arc(c, c, rMax, 0, Math.PI * 2);
  ctx.lineWidth = 14;
  ctx.strokeStyle = 'rgba(203, 213, 225, 0.62)';
  ctx.stroke();

  // 24 Hour / Longitude Meridian spokes + outer compass ticks
  for (let i = 0; i < 72; i++) {
    const deg = i * 5;
    const ang = deg * DEG2RAD;
    const isMajor = deg % 15 === 0;
    const isCardinal = deg % 90 === 0;
    if (isMajor) {
      ctx.beginPath();
      ctx.moveTo(c, c);
      ctx.lineTo(c + Math.sin(ang) * rMax, c + Math.cos(ang) * rMax);
      ctx.strokeStyle = isCardinal ? 'rgba(245, 158, 11, 0.34)' : 'rgba(245, 158, 11, 0.16)';
      ctx.lineWidth = isCardinal ? 1.8 : 1.0;
      ctx.stroke();
    }
    // Outer bezel tick
    const tIn = rMax + 9;
    const tOut = isMajor ? rMax + 26 : rMax + 17;
    ctx.beginPath();
    ctx.moveTo(c + Math.sin(ang) * tIn, c + Math.cos(ang) * tIn);
    ctx.lineTo(c + Math.sin(ang) * tOut, c + Math.cos(ang) * tOut);
    ctx.strokeStyle = isMajor ? 'rgba(251, 191, 36, 0.72)' : 'rgba(148, 163, 184, 0.32)';
    ctx.lineWidth = isMajor ? 2.0 : 1.0;
    ctx.stroke();

    // Longitude degree labels every 30 deg
    if (deg % 30 === 0) {
      const lonLabel = deg === 0 ? '0°' : deg === 180 ? '180°' : deg < 180 ? `${deg}°E` : `${360 - deg}°W`;
      ctx.save();
      ctx.translate(c + Math.sin(ang) * (rMax + 52), c + Math.cos(ang) * (rMax + 52));
      ctx.font = '600 22px monospace';
      ctx.fillStyle = 'rgba(251, 191, 36, 0.85)';
      ctx.textAlign = 'center';
      ctx.textBaseline = 'middle';
      ctx.fillText(lonLabel, 0, 0);
      ctx.restore();
    }
  }

  // Concentric latitude circles every 15 degrees
  for (let lat = -75; lat <= 75; lat += 15) {
    const frac = (90 - lat) / 180;
    ctx.beginPath();
    ctx.arc(c, c, rMax * frac, 0, Math.PI * 2);
    ctx.strokeStyle = 'rgba(56, 189, 248, 0.14)';
    ctx.lineWidth = 1.0;
    ctx.stroke();
  }

  // Highlighted Tropics of Cancer, Equator, and Capricorn
  [
    { frac: (90 - 23.436) / 180, color: 'rgba(245, 158, 11, 0.62)', width: 2.2, dash: [12, 8] },
    { frac: 0.5, color: 'rgba(34, 211, 238, 0.72)', width: 2.8, dash: [] as number[] },
    { frac: (90 + 23.436) / 180, color: 'rgba(245, 158, 11, 0.62)', width: 2.2, dash: [12, 8] },
  ].forEach((ring) => {
    ctx.save();
    ctx.setLineDash(ring.dash);
    ctx.beginPath();
    ctx.arc(c, c, rMax * ring.frac, 0, Math.PI * 2);
    ctx.strokeStyle = ring.color;
    ctx.lineWidth = ring.width;
    ctx.stroke();
    ctx.restore();
  });

  // Azimuthal Equidistant land projection (North Pole center)
  const countries = feature(topo, topo.objects.countries);
  const proj = geoAzimuthalEquidistant()
    .rotate([0, -90])
    .translate([c, c])
    .scale(rMax / Math.PI)
    .clipAngle(179);
  const path = geoPath(proj, ctx);

  // Subtle shelf glow
  ctx.save();
  ctx.beginPath();
  path(countries);
  ctx.strokeStyle = 'rgba(251, 191, 36, 0.22)';
  ctx.lineWidth = 7;
  ctx.stroke();
  ctx.restore();

  // Landmass fill
  ctx.beginPath();
  path(countries);
  ctx.fillStyle = '#1f4e3f';
  ctx.fill();
  ctx.strokeStyle = '#fbbf24';
  ctx.lineWidth = 1.6;
  ctx.stroke();

  // Hub night-light glow pools on Gleason
  Object.values(DEFAULT_HUBS).forEach((hub) => {
    const p = proj([hub.lon, hub.lat]);
    if (!p) return;
    const rad = ctx.createRadialGradient(p[0], p[1], 0, p[0], p[1], 18);
    rad.addColorStop(0, 'rgba(34, 211, 238, 0.5)');
    rad.addColorStop(0.5, 'rgba(34, 211, 238, 0.14)');
    rad.addColorStop(1, 'rgba(34, 211, 238, 0)');
    ctx.fillStyle = rad;
    ctx.beginPath();
    ctx.arc(p[0], p[1], 18, 0, Math.PI * 2);
    ctx.fill();
  });

  // North pole compass emblem
  ctx.beginPath();
  ctx.arc(c, c, 9, 0, Math.PI * 2);
  ctx.fillStyle = '#fbbf24';
  ctx.fill();

  const tex = new THREE.CanvasTexture(canvas);
  tex.colorSpace = THREE.SRGBColorSpace;
  tex.anisotropy = maxAniso;
  tex.needsUpdate = true;
  return tex;
}

// ============================================================
// PROCEDURAL 3D GEOMETRIES & ATMOSPHERE
// ============================================================

/**
 * Custom beveled swept-wing jet silhouette pointing toward +Z, flat on XZ plane.
 */
export function createAircraftGeometry(): THREE.BufferGeometry {
  const s = new THREE.Shape();
  // Drawn in XY plane (Y = forward nose, X = wingspan), then rotated flat onto XZ (+Z forward)
  s.moveTo(0, 0.17); // Nose tip
  s.quadraticCurveTo(0.024, 0.12, 0.022, 0.03); // Forward fuselage
  s.lineTo(0.16, -0.055); // Right wing leading edge
  s.lineTo(0.16, -0.09); // Right wingtip
  s.lineTo(0.022, -0.035); // Right wing root trailing
  s.lineTo(0.018, -0.105); // Aft fuselage
  s.lineTo(0.072, -0.145); // Right horizontal tail
  s.lineTo(0.068, -0.168); // Right tail tip
  s.lineTo(0.012, -0.145); // Tail cone
  s.lineTo(0, -0.162); // Exhaust center
  s.lineTo(-0.012, -0.145);
  s.lineTo(-0.068, -0.168); // Left tail tip
  s.lineTo(-0.072, -0.145);
  s.lineTo(-0.018, -0.105);
  s.lineTo(-0.022, -0.035);
  s.lineTo(-0.16, -0.09); // Left wingtip
  s.lineTo(-0.16, -0.055);
  s.lineTo(-0.022, 0.03);
  s.quadraticCurveTo(-0.024, 0.12, 0, 0.17);

  const geo = new THREE.ExtrudeGeometry(s, {
    depth: 0.018,
    bevelEnabled: true,
    bevelThickness: 0.008,
    bevelSize: 0.006,
    bevelSegments: 2,
  });
  geo.center();
  // Rotate so shape's +Y nose points along +Z and flat wings lie on XZ plane
  geo.rotateX(Math.PI / 2);
  geo.computeVertexNormals();
  return geo;
}

export function createAtmosphereMaterial(): THREE.ShaderMaterial {
  return new THREE.ShaderMaterial({
    uniforms: {
      glowColor: { value: new THREE.Color(0x38bdf8) },
    },
    vertexShader: `
      varying vec3 vNormal;
      varying vec3 vViewDir;
      void main() {
        vec4 mvPosition = modelViewMatrix * vec4(position, 1.0);
        vNormal = normalize(normalMatrix * normal);
        vViewDir = normalize(-mvPosition.xyz);
        gl_Position = projectionMatrix * mvPosition;
      }
    `,
    fragmentShader: `
      uniform vec3 glowColor;
      varying vec3 vNormal;
      varying vec3 vViewDir;
      void main() {
        float rim = clamp(0.68 - dot(vNormal, vViewDir), 0.0, 1.0);
        float intensity = pow(rim, 3.0) * 0.85;
        gl_FragColor = vec4(glowColor, intensity);
      }
    `,
    side: THREE.BackSide,
    blending: THREE.AdditiveBlending,
    transparent: true,
    depthWrite: false,
  });
}

export function createStarfield(count = 1400): THREE.Points {
  const positions = new Float32Array(count * 3);
  const colors = new Float32Array(count * 3);
  const col = new THREE.Color();
  for (let i = 0; i < count; i++) {
    const r = 48 + Math.random() * 68;
    const u = Math.random();
    const v = Math.random();
    const theta = u * 2 * Math.PI;
    const phi = Math.acos(2 * v - 1);
    positions[i * 3] = r * Math.sin(phi) * Math.cos(theta);
    positions[i * 3 + 1] = r * Math.cos(phi);
    positions[i * 3 + 2] = r * Math.sin(phi) * Math.sin(theta);

    const tone = Math.random();
    if (tone < 0.18) col.setHex(0xfde68a); // warm subtle gold star
    else if (tone < 0.45) col.setHex(0xbae6fd); // cool blue star
    else col.setHex(0xe2e8f0);
    const bright = 0.35 + Math.random() * 0.65;
    colors[i * 3] = col.r * bright;
    colors[i * 3 + 1] = col.g * bright;
    colors[i * 3 + 2] = col.b * bright;
  }
  const geo = new THREE.BufferGeometry();
  geo.setAttribute('position', new THREE.BufferAttribute(positions, 3));
  geo.setAttribute('color', new THREE.BufferAttribute(colors, 3));
  const mat = new THREE.PointsMaterial({
    size: 0.24,
    vertexColors: true,
    transparent: true,
    opacity: 0.78,
    sizeAttenuation: true,
    depthWrite: false,
  });
  return new THREE.Points(geo, mat);
}
