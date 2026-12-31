export interface HubInfo {
  name: string;
  lat: number;
  lon: number;
  region?: string;
}

export const GLOBAL_HUBS: Record<string, HubInfo> = {
  SAN: { name: 'San Diego Intl', lat: 32.7338, lon: -117.1933, region: 'US-CA' },
  LAX: { name: 'Los Angeles Intl', lat: 33.9416, lon: -118.4085, region: 'US-CA' },
  SFO: { name: 'San Francisco Intl', lat: 37.6213, lon: -122.379, region: 'US-CA' },
  SEA: { name: 'Seattle-Tacoma Intl', lat: 47.4502, lon: -122.3088, region: 'US-WA' },
  LAS: { name: 'Harry Reid Intl', lat: 36.084, lon: -115.1537, region: 'US-NV' },
  DEN: { name: 'Denver Intl', lat: 39.8561, lon: -104.6737, region: 'US-CO' },
  DFW: { name: 'Dallas/Fort Worth', lat: 32.8998, lon: -97.0403, region: 'US-TX' },
  ORD: { name: 'Chicago O’Hare', lat: 41.9742, lon: -87.9073, region: 'US-IL' },
  ATL: { name: 'Atlanta Hartsfield', lat: 33.6407, lon: -84.4277, region: 'US-GA' },
  MIA: { name: 'Miami Intl', lat: 25.7959, lon: -80.287, region: 'US-FL' },
  IAD: { name: 'Washington Dulles', lat: 38.9531, lon: -77.4565, region: 'US-DC' },
  DCA: { name: 'Reagan National', lat: 38.8512, lon: -77.0402, region: 'US-DC' },
  TEB: { name: 'Teterboro Exec', lat: 40.8501, lon: -74.0608, region: 'US-NJ' },
  JFK: { name: 'New York JFK', lat: 40.6413, lon: -73.7781, region: 'US-NY' },
  BOS: { name: 'Boston Logan', lat: 42.3656, lon: -71.0096, region: 'US-MA' },
  LHR: { name: 'London Heathrow', lat: 51.47, lon: -0.4543, region: 'UK' },
  LTN: { name: 'London Luton', lat: 51.8747, lon: -0.3683, region: 'UK' },
  CDG: { name: 'Paris Charles de Gaulle', lat: 49.0097, lon: 2.5479, region: 'FR' },
  GVA: { name: 'Geneva Airport', lat: 46.2381, lon: 6.1089, region: 'CH' },
  ZRH: { name: 'Zurich Airport', lat: 47.4647, lon: 8.5492, region: 'CH' },
  FRA: { name: 'Frankfurt Airport', lat: 50.0379, lon: 8.5622, region: 'DE' },
  HEL: { name: 'Helsinki Vantaa', lat: 60.3172, lon: 24.9633, region: 'FI' },
  IST: { name: 'Istanbul Airport', lat: 41.2753, lon: 28.7519, region: 'TR' },
  DXB: { name: 'Dubai Intl', lat: 25.2532, lon: 55.3657, region: 'AE' },
  SIN: { name: 'Singapore Changi', lat: 1.3644, lon: 103.9915, region: 'SG' },
  HND: { name: 'Tokyo Haneda', lat: 35.5494, lon: 139.7798, region: 'JP' },
  SYD: { name: 'Sydney Kingsford', lat: -33.9399, lon: 151.1753, region: 'AU' },
  ANC: { name: 'Anchorage Intl', lat: 61.1743, lon: -149.9963, region: 'US-AK' },
  NAS: { name: 'Nassau Lynden Pindling', lat: 25.039, lon: -77.4662, region: 'BS' },
  STT: { name: 'St. Thomas Cyril E. King', lat: 18.3373, lon: -64.9734, region: 'VI' },
  KEF: { name: 'Reykjavik Keflavik', lat: 63.985, lon: -22.6056, region: 'IS' },
  TLV: { name: 'Tel Aviv Ben Gurion', lat: 32.0055, lon: 34.8854, region: 'IL' },
  NRT: { name: 'Tokyo Narita', lat: 35.772, lon: 140.3929, region: 'JP' },
  BGI: { name: 'Barbados Grantley Adams', lat: 13.0746, lon: -59.4925, region: 'BB' },
  ALW: { name: 'Walla Walla Regional', lat: 46.0949, lon: -118.288, region: 'US-WA' },
};

export function lookupHub(code: string): HubInfo | null {
  const clean = (code || '').trim().toUpperCase();
  return GLOBAL_HUBS[clean] ?? null;
}
