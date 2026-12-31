import dns from 'node:dns/promises';
import net from 'node:net';

const BLOCKED_HOSTS = new Set([
  'localhost',
  'localhost.localdomain',
  'metadata.google.internal',
  'metadata',
  '169.254.169.254',
  '0.0.0.0',
  '::1',
]);

function isMetadataIp(ip: string): boolean {
  const norm = ip.toLowerCase().replace(/^::ffff:/, '');
  if (norm === '169.254.169.254') return true;
  if (norm.startsWith('169.254.')) return true;
  return false;
}

function isPrivateOrReservedIpv4(ip: string): boolean {
  const parts = ip.split('.').map(Number);
  if (parts.length !== 4 || parts.some((n) => !Number.isInteger(n) || n < 0 || n > 255)) {
    return true;
  }
  const [a, b] = parts;
  if (a === 0) return true; // 0.0.0.0/8
  if (a === 10) return true; // 10.0.0.0/8
  if (a === 100 && b >= 64 && b <= 127) return true; // 100.64.0.0/10 CGNAT
  if (a === 127) return true; // 127.0.0.0/8 loopback
  if (a === 169 && b === 254) return true; // 169.254.0.0/16 link-local
  if (a === 172 && b >= 16 && b <= 31) return true; // 172.16.0.0/12
  if (a === 192 && b === 168) return true; // 192.168.0.0/16
  if (a >= 224) return true; // multicast / reserved
  return false;
}

function isPrivateOrReservedIp(ip: string): boolean {
  const raw = ip.toLowerCase().trim();
  if (raw.startsWith('::ffff:')) {
    const mapped = raw.slice(7);
    if (net.isIPv4(mapped)) return isPrivateOrReservedIpv4(mapped);
  }
  if (net.isIPv4(raw)) return isPrivateOrReservedIpv4(raw);
  if (net.isIPv6(raw)) {
    if (raw === '::' || raw === '::1') return true;
    if (raw.startsWith('fc') || raw.startsWith('fd')) return true; // ULA fc00::/7
    if (raw.startsWith('fe8') || raw.startsWith('fe9') || raw.startsWith('fea') || raw.startsWith('feb')) {
      return true; // fe80::/10 link-local
    }
    if (raw.startsWith('ff')) return true; // multicast
    return false;
  }
  return true;
}

export interface SafeUrlOptions {
  allowPrivate?: boolean;
}

export async function assertSafeUrl(rawUrl: string, options: SafeUrlOptions = {}): Promise<URL> {
  if (!rawUrl || typeof rawUrl !== 'string') {
    throw new Error('A valid http or https URL is required.');
  }
  let parsed: URL;
  try {
    parsed = new URL(rawUrl.trim());
  } catch {
    throw new Error('Invalid URL format.');
  }

  if (parsed.protocol !== 'http:' && parsed.protocol !== 'https:') {
    throw new Error('Only http:// and https:// URLs are allowed.');
  }

  const host = parsed.hostname.toLowerCase().replace(/^\[|\]$/g, '');
  if (!host) throw new Error('URL hostname is missing.');

  if (host === 'metadata.google.internal' || host === '169.254.169.254' || host.startsWith('169.254.')) {
    throw new Error('Access to cloud metadata endpoints is blocked.');
  }

  if (!options.allowPrivate) {
    if (BLOCKED_HOSTS.has(host) || host.endsWith('.local') || host.endsWith('.internal')) {
      throw new Error('Access to local or internal hostnames is blocked.');
    }
    if (net.isIP(host)) {
      if (isPrivateOrReservedIp(host)) {
        throw new Error('Access to private or loopback IP addresses is blocked.');
      }
      return parsed;
    }
    let resolved: Array<{ address: string }>;
    try {
      resolved = await dns.lookup(host, { all: true });
    } catch {
      throw new Error(`Could not resolve hostname "${host}".`);
    }
    if (!resolved.length) {
      throw new Error(`No DNS records found for "${host}".`);
    }
    for (const rec of resolved) {
      if (isPrivateOrReservedIp(rec.address)) {
        throw new Error(`Blocked private IP resolution for "${host}".`);
      }
    }
  } else if (net.isIP(host) && isMetadataIp(host)) {
    throw new Error('Access to cloud metadata IP addresses is blocked.');
  }

  return parsed;
}

export async function safeFetch(
  rawUrl: string,
  init: RequestInit = {},
  options: SafeUrlOptions & { maxRedirects?: number; timeoutMs?: number } = {}
): Promise<{ response: Response; finalUrl: string }> {
  const maxRedirects = options.maxRedirects ?? 4;
  const timeoutMs = options.timeoutMs ?? 15000;
  let currentUrl = (await assertSafeUrl(rawUrl, options)).toString();

  for (let hop = 0; hop <= maxRedirects; hop++) {
    const controller = new AbortController();
    const timer = setTimeout(() => controller.abort(), timeoutMs);
    try {
      const response = await fetch(currentUrl, {
        ...init,
        redirect: 'manual',
        signal: init.signal ?? controller.signal,
      });

      if (response.status >= 300 && response.status < 400) {
        const location = response.headers.get('location');
        if (!location) return { response, finalUrl: currentUrl };
        if (hop === maxRedirects) {
          throw new Error('Too many redirects.');
        }
        const nextUrl = new URL(location, currentUrl).toString();
        currentUrl = (await assertSafeUrl(nextUrl, options)).toString();
        continue;
      }

      return { response, finalUrl: currentUrl };
    } finally {
      clearTimeout(timer);
    }
  }

  throw new Error('Redirect limit exceeded.');
}

export async function readResponseTextCapped(response: Response, maxBytes = 4 * 1024 * 1024): Promise<string> {
  if (!response.body) return '';
  const reader = response.body.getReader();
  const chunks: Uint8Array[] = [];
  let total = 0;
  try {
    while (true) {
      const { done, value } = await reader.read();
      if (done) break;
      if (!value) continue;
      total += value.byteLength;
      if (total > maxBytes) {
        chunks.push(value.subarray(0, value.byteLength - (total - maxBytes)));
        await reader.cancel();
        break;
      }
      chunks.push(value);
    }
  } finally {
    reader.releaseLock();
  }
  return new TextDecoder('utf-8', { fatal: false }).decode(Buffer.concat(chunks));
}
