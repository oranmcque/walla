import { execFile } from 'node:child_process';
import crypto from 'node:crypto';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { promisify } from 'node:util';
import { Readability } from '@mozilla/readability';
import * as cheerio from 'cheerio';
import { JSDOM, VirtualConsole } from 'jsdom';
import type { BrowserSettings, BrowserUserAgentMode, GrabbedPageResult } from '../src/types';
import { assertSafeUrl, readResponseTextCapped, safeFetch } from './urlSafety';

const execFileAsync = promisify(execFile);

const USER_AGENTS: Record<BrowserUserAgentMode, string> = {
  default:
    'Mozilla/5.0 (X11; Linux x86_64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/131.0.0.0 Safari/537.36',
  desktop_chrome:
    'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/132.0.0.0 Safari/537.36',
  minimal_reader: 'WallaWallaResearchReader/1.0 (+bare-metal)',
  mobile_safari:
    'Mozilla/5.0 (iPhone; CPU iPhone OS 18_0 like Mac OS X) AppleWebKit/605.1.15 (KHTML, like Gecko) Version/18.0 Mobile/15E148 Safari/604.1',
};

function stripTimestamps(text: string): string {
  return text.replace(/^\[\d{2}:\d{2}(?::\d{2})?\]\s*/gm, '');
}

export function extractYouTubeVideoId(rawUrl: string): string | null {
  try {
    const u = new URL(rawUrl.trim());
    const host = u.hostname.toLowerCase().replace(/^www\./, '').replace(/^m\./, '');
    let candidate: string | null = null;
    if (host === 'youtu.be') {
      candidate = u.pathname.split('/').filter(Boolean)[0] || null;
    } else if (host === 'youtube.com' || host === 'youtube-nocookie.com') {
      if (u.pathname === '/watch') {
        candidate = u.searchParams.get('v');
      } else if (u.pathname.startsWith('/shorts/') || u.pathname.startsWith('/embed/') || u.pathname.startsWith('/live/')) {
        candidate = u.pathname.split('/')[2] || null;
      }
    }
    if (candidate && /^[a-zA-Z0-9_-]{11}$/.test(candidate)) {
      return candidate;
    }
    return null;
  } catch {
    return null;
  }
}

function formatTimestamp(seconds: number): string {
  const s = Math.max(0, Math.floor(seconds));
  const h = Math.floor(s / 3600);
  const m = Math.floor((s % 3600) / 60);
  const sec = s % 60;
  if (h > 0) {
    return `${String(h).padStart(2, '0')}:${String(m).padStart(2, '0')}:${String(sec).padStart(2, '0')}`;
  }
  return `${String(m).padStart(2, '0')}:${String(sec).padStart(2, '0')}`;
}

function decodeHtmlEntities(input: string): string {
  return input
    .replace(/&amp;/g, '&')
    .replace(/&lt;/g, '<')
    .replace(/&gt;/g, '>')
    .replace(/&quot;/g, '"')
    .replace(/&#39;/g, "'")
    .replace(/&#(\d+);/g, (_m, n) => String.fromCharCode(Number(n)))
    .replace(/&#x([0-9a-fA-F]+);/g, (_m, h) => String.fromCharCode(parseInt(h, 16)));
}

function parseJson3Transcript(raw: string): string {
  const data = JSON.parse(raw) as {
    events?: Array<{ tStartMs?: number; segs?: Array<{ utf8?: string }> }>;
  };
  const lines: string[] = [];
  for (const ev of data.events || []) {
    const text = (ev.segs || [])
      .map((s) => s.utf8 || '')
      .join('')
      .replace(/\s+/g, ' ')
      .trim();
    if (!text) continue;
    const ts = formatTimestamp((ev.tStartMs || 0) / 1000);
    lines.push(`[${ts}] ${text}`);
  }
  return lines.join('\n');
}

function parseVttTranscript(raw: string): string {
  const lines = raw.split(/\r?\n/);
  const out: string[] = [];
  let currentTs = '';
  let lastText = '';
  for (const line of lines) {
    const t = line.trim();
    if (!t || t === 'WEBVTT' || t.startsWith('Kind:') || t.startsWith('Language:')) continue;
    const tsMatch = t.match(/^(\d{2}:)?(\d{2}:\d{2})[.,]\d{3}\s*-->/);
    if (tsMatch) {
      currentTs = `${tsMatch[1] || ''}${tsMatch[2]}`;
      continue;
    }
    const clean = decodeHtmlEntities(t.replace(/<[^>]+>/g, '')).replace(/\s+/g, ' ').trim();
    if (!clean || clean === lastText) continue;
    lastText = clean;
    out.push(currentTs ? `[${currentTs}] ${clean}` : clean);
  }
  return out.join('\n');
}

function parseXmlCaptionTranscript(raw: string): string {
  const out: string[] = [];
  const regex = /<text[^>]*start="([^"]+)"[^>]*>([\s\S]*?)<\/text>/g;
  let match: RegExpExecArray | null;
  while ((match = regex.exec(raw)) !== null) {
    const startSec = Number.parseFloat(match[1]);
    const txt = decodeHtmlEntities(match[2].replace(/<[^>]+>/g, ''))
      .replace(/\s+/g, ' ')
      .trim();
    if (!txt) continue;
    out.push(`[${formatTimestamp(Number.isFinite(startSec) ? startSec : 0)}] ${txt}`);
  }
  return out.join('\n');
}

async function tryYtDlpTranscript(videoId: string): Promise<{
  title: string;
  channel: string;
  durationSec?: number;
  transcript: string;
} | null> {
  const canonicalUrl = `https://www.youtube.com/watch?v=${videoId}`;
  const tmpDir = path.join(os.tmpdir(), `ww-yt-${crypto.randomUUID()}`);
  fs.mkdirSync(tmpDir, { recursive: true });
  try {
    const { stdout } = await execFileAsync(
      'yt-dlp',
      [
        '--no-playlist',
        '--skip-download',
        '--write-auto-subs',
        '--write-subs',
        '--sub-langs',
        'en,en-US,en-GB,en.*',
        '--sub-format',
        'json3/vtt',
        '--print',
        '%(title)s\n%(uploader)s\n%(duration)s',
        '-o',
        path.join(tmpDir, 'sub.%(ext)s'),
        '--',
        canonicalUrl,
      ],
      { timeout: 25000, maxBuffer: 2 * 1024 * 1024 }
    );

    const [titleLine, channelLine, durLine] = stdout.split(/\r?\n/);
    const files = fs.readdirSync(tmpDir);
    const json3File = files.find((f) => f.endsWith('.json3'));
    const vttFile = files.find((f) => f.endsWith('.vtt'));
    let transcript = '';
    if (json3File) {
      transcript = parseJson3Transcript(fs.readFileSync(path.join(tmpDir, json3File), 'utf8'));
    } else if (vttFile) {
      transcript = parseVttTranscript(fs.readFileSync(path.join(tmpDir, vttFile), 'utf8'));
    }

    if (!transcript) return null;
    const durNum = Number(durLine);
    return {
      title: (titleLine || `YouTube ${videoId}`).trim(),
      channel: (channelLine || '').trim(),
      durationSec: Number.isFinite(durNum) ? durNum : undefined,
      transcript,
    };
  } catch {
    return null;
  } finally {
    try {
      fs.rmSync(tmpDir, { recursive: true, force: true });
    } catch {
      // Ignore cleanup failure
    }
  }
}

function extractBalancedJson(source: string, marker: string): Record<string, unknown> | null {
  const idx = source.indexOf(marker);
  if (idx === -1) return null;
  const start = source.indexOf('{', idx + marker.length);
  if (start === -1) return null;
  let depth = 0;
  let inString = false;
  let escaped = false;
  for (let i = start; i < source.length && i < start + 600_000; i++) {
    const ch = source[i];
    if (inString) {
      if (escaped) escaped = false;
      else if (ch === '\\') escaped = true;
      else if (ch === '"') inString = false;
      continue;
    }
    if (ch === '"') inString = true;
    else if (ch === '{') depth++;
    else if (ch === '}') {
      depth--;
      if (depth === 0) {
        try {
          return JSON.parse(source.slice(start, i + 1)) as Record<string, unknown>;
        } catch {
          return null;
        }
      }
    }
  }
  return null;
}

async function grabYouTube(
  videoId: string,
  originalUrl: string,
  opts: { ua: string; maxChars: number; includeTimestamps: boolean }
): Promise<GrabbedPageResult> {
  const canonicalUrl = `https://www.youtube.com/watch?v=${videoId}`;

  // 1) Prefer yt-dlp on bare-metal VPS host if installed
  const ytdlpResult = await tryYtDlpTranscript(videoId);
  if (ytdlpResult) {
    const raw = opts.includeTimestamps ? ytdlpResult.transcript : stripTimestamps(ytdlpResult.transcript);
    const text = raw.slice(0, opts.maxChars);
    return {
      url: canonicalUrl,
      kind: 'youtube',
      title: ytdlpResult.title,
      byline: ytdlpResult.channel || undefined,
      siteName: 'YouTube',
      durationSec: ytdlpResult.durationSec,
      excerpt: text.slice(0, 280).replace(/\s+/g, ' '),
      text,
      source: 'yt-dlp',
      charCount: text.length,
    };
  }

  // 2) Lightweight watch-page player caption parser (works without yt-dlp)
  const { response } = await safeFetch(
    canonicalUrl,
    {
      headers: {
        'User-Agent': opts.ua,
        'Accept-Language': 'en-US,en;q=0.9',
        Accept: 'text/html,application/xhtml+xml',
      },
    },
    { timeoutMs: 15000 }
  );
  if (!response.ok) {
    throw new Error(`YouTube returned HTTP ${response.status} while fetching video page.`);
  }
  const html = await readResponseTextCapped(response, 3 * 1024 * 1024);
  const playerResponse = extractBalancedJson(html, 'ytInitialPlayerResponse =') as {
    videoDetails?: {
      title?: string;
      author?: string;
      lengthSeconds?: string;
      shortDescription?: string;
    };
    captions?: {
      playerCaptionsTracklistRenderer?: {
        captionTracks?: Array<{
          baseUrl?: string;
          languageCode?: string;
          kind?: string;
          name?: { simpleText?: string };
        }>;
      };
    };
  } | null;

  const $ = cheerio.load(html);
  const fallbackTitle = $('meta[property="og:title"]').attr('content') || $('title').text().trim() || `YouTube (${videoId})`;
  const title = playerResponse?.videoDetails?.title || fallbackTitle;
  const byline = playerResponse?.videoDetails?.author || $('link[itemprop="name"]').attr('content') || undefined;
  const durationSec = playerResponse?.videoDetails?.lengthSeconds
    ? Number(playerResponse.videoDetails.lengthSeconds)
    : undefined;
  const description =
    playerResponse?.videoDetails?.shortDescription ||
    $('meta[property="og:description"]').attr('content') ||
    '';

  const tracks = playerResponse?.captions?.playerCaptionsTracklistRenderer?.captionTracks || [];
  const chosenTrack =
    tracks.find((t) => t.languageCode === 'en' && t.kind !== 'asr') ||
    tracks.find((t) => t.languageCode?.startsWith('en')) ||
    tracks[0];

  if (chosenTrack?.baseUrl) {
    try {
      const capUrl = new URL(chosenTrack.baseUrl);
      if (capUrl.hostname.endsWith('youtube.com') || capUrl.hostname.endsWith('google.com')) {
        capUrl.searchParams.set('fmt', 'json3');
        const { response: capRes } = await safeFetch(
          capUrl.toString(),
          { headers: { 'User-Agent': opts.ua } },
          { timeoutMs: 12000 }
        );
        if (capRes.ok) {
          const capRaw = await readResponseTextCapped(capRes, 2 * 1024 * 1024);
          let transcript = '';
          if (capRaw.trim().startsWith('{')) {
            transcript = parseJson3Transcript(capRaw);
          } else {
            transcript = parseXmlCaptionTranscript(capRaw);
          }
          if (transcript) {
            const formatted = opts.includeTimestamps ? transcript : stripTimestamps(transcript);
            const text = formatted.slice(0, opts.maxChars);
            return {
              url: canonicalUrl,
              kind: 'youtube',
              title,
              byline,
              siteName: 'YouTube',
              durationSec: Number.isFinite(durationSec) ? durationSec : undefined,
              excerpt: text.slice(0, 280).replace(/\s+/g, ' '),
              text,
              source: 'captions',
              charCount: text.length,
            };
          }
        }
      }
    } catch {
      // Fall through to metadata description
    }
  }

  const metaText = [
    title,
    byline ? `Channel: ${byline}` : '',
    `URL: ${originalUrl}`,
    '',
    description ? `Description:\n${description}` : 'No caption track was available for this video.',
    '',
    '(Tip: Install yt-dlp on your VPS host for automatic fallback subtitle extraction.)',
  ]
    .filter(Boolean)
    .join('\n')
    .slice(0, 40_000);

  return {
    url: canonicalUrl,
    kind: 'youtube',
    title,
    byline,
    siteName: 'YouTube',
    durationSec: Number.isFinite(durationSec) ? durationSec : undefined,
    excerpt: (description || metaText).slice(0, 280).replace(/\s+/g, ' '),
    text: metaText,
    source: 'metadata',
    charCount: metaText.length,
  };
}

export async function grabUrlContent(
  rawUrl: string,
  browserSettings?: Partial<BrowserSettings>
): Promise<GrabbedPageResult> {
  const safeUrl = await assertSafeUrl(rawUrl);
  const urlStr = safeUrl.toString();
  const maxChars = Math.max(1000, Math.min(100_000, Number(browserSettings?.maxContextChars || 18000)));
  const includeTimestamps = browserSettings?.includeYoutubeTimestamps !== false;
  const ua = USER_AGENTS[browserSettings?.userAgentMode || 'desktop_chrome'] || USER_AGENTS.default;

  const ytId = extractYouTubeVideoId(urlStr);
  if (ytId) {
    return grabYouTube(ytId, urlStr, { ua, maxChars, includeTimestamps });
  }

  const { response, finalUrl } = await safeFetch(
    urlStr,
    {
      headers: {
        'User-Agent': ua,
        Accept: 'text/html,application/xhtml+xml,text/plain;q=0.9,*/*;q=0.5',
        'Accept-Language': 'en-US,en;q=0.9',
      },
    },
    { timeoutMs: 15000 }
  );

  if (!response.ok) {
    throw new Error(`Target site returned HTTP ${response.status} (${response.statusText || 'error'}).`);
  }

  const contentType = (response.headers.get('content-type') || '').toLowerCase();
  const bodyText = await readResponseTextCapped(response, 4 * 1024 * 1024);

  if (contentType.includes('text/plain') || contentType.includes('application/json')) {
    const clean = bodyText.trim().slice(0, maxChars);
    return {
      url: finalUrl,
      kind: 'page',
      title: new URL(finalUrl).pathname.split('/').filter(Boolean).pop() || finalUrl,
      siteName: new URL(finalUrl).hostname,
      excerpt: clean.slice(0, 280).replace(/\s+/g, ' '),
      text: clean,
      source: 'plain',
      charCount: clean.length,
    };
  }

  // Primary extraction: Mozilla Readability + JSDOM
  try {
    const vc = new VirtualConsole();
    const dom = new JSDOM(bodyText, { url: finalUrl, virtualConsole: vc });
    const reader = new Readability(dom.window.document);
    const parsed = reader.parse();
    const cleanText = (parsed?.textContent || '').replace(/[ \t]+\n/g, '\n').replace(/\n{3,}/g, '\n\n').trim();
    if (parsed && cleanText.length >= 160) {
      const clipped = cleanText.slice(0, maxChars);
      return {
        url: finalUrl,
        kind: 'page',
        title: parsed.title || new URL(finalUrl).hostname,
        byline: parsed.byline || undefined,
        siteName: parsed.siteName || new URL(finalUrl).hostname,
        excerpt: (parsed.excerpt || clipped.slice(0, 280)).replace(/\s+/g, ' ').trim(),
        text: clipped,
        source: 'readability',
        charCount: clipped.length,
      };
    }
  } catch {
    // Fall through to Cheerio fallback
  }

  // Fallback extraction: Cheerio
  const $ = cheerio.load(bodyText);
  $('script, style, noscript, iframe, svg, nav, footer, aside, form, button').remove();
  const title =
    $('meta[property="og:title"]').attr('content') ||
    $('title').text().trim() ||
    $('h1').first().text().trim() ||
    new URL(finalUrl).hostname;
  const siteName = $('meta[property="og:site_name"]').attr('content') || new URL(finalUrl).hostname;
  const excerpt =
    $('meta[name="description"]').attr('content') ||
    $('meta[property="og:description"]').attr('content') ||
    '';

  const text = $('body')
    .text()
    .replace(/\r/g, '')
    .replace(/[ \t]+/g, ' ')
    .replace(/\n{3,}/g, '\n\n')
    .split('\n')
    .map((l) => l.trim())
    .filter((l) => l.length > 0)
    .join('\n')
    .slice(0, maxChars);

  return {
    url: finalUrl,
    kind: 'page',
    title,
    siteName,
    excerpt: (excerpt || text.slice(0, 280)).replace(/\s+/g, ' ').trim(),
    text,
    source: 'cheerio',
    charCount: text.length,
  };
}
