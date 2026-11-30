// src/utils/torrentStream.ts
import { Linking, Platform } from 'react-native';
import * as WebBrowser from 'expo-web-browser';
import { parseSafeTorrentPlayerUrl } from './playerStream';

export { parseSafeTorrentPlayerUrl };

const PUBLIC_TRACKERS = [
  'udp://tracker.opentrackr.org:1337/announce',
  'udp://open.stealth.si:80/announce',
  'udp://tracker.torrent.eu.org:451/announce',
  'udp://exodus.desync.com:6969/announce',
  'udp://tracker.bittor.pw:1337/announce',
  'udp://public.popcorn-tracker.org:6969/announce',
];

const WEBTORRENT_TRACKERS = [
  'wss://wstracker.online',
  'wss://asdxwqw.com',
  'wss://tracker.openwebtorrent.com',
  'wss://tracker.webtorrent.dev',
];

export const UTORRENT_LITE_PLAYER_URL = 'https://lite.utorrent.com/player';

function appendMissingTrackers(magnet: string, trackersToEnsure: string[]): string {
  const existing = new Set<string>();
  const matches = magnet.matchAll(/[?&]tr=([^&]+)/gi);
  for (const m of matches) {
    try {
      existing.add(decodeURIComponent(m[1]).toLowerCase());
    } catch {
      existing.add(m[1].toLowerCase());
    }
  }

  const additions = trackersToEnsure.filter((tr) => !existing.has(tr.toLowerCase()));
  if (additions.length === 0) return magnet;
  const separator = magnet.includes('?') ? '&' : '?';
  const encoded = additions.map((tr) => `tr=${encodeURIComponent(tr)}`).join('&');
  return `${magnet}${separator}${encoded}`;
}

/** Ensure bare magnets (such as TPB results) have public UDP trackers attached. */
export function enrichMagnetWithTrackers(url: string): string {
  const trimmed = url.trim();
  if (!trimmed.toLowerCase().startsWith('magnet:?')) return trimmed;
  if (trimmed.includes('&tr=') || trimmed.includes('?tr=')) return trimmed;
  return appendMissingTrackers(trimmed, PUBLIC_TRACKERS);
}

function encodeBase64Ascii(input: string): string {
  const alphabet = 'ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz0123456789+/';
  let output = '';
  for (let i = 0; i < input.length; i += 3) {
    const b1 = input.charCodeAt(i) & 0xff;
    const hasB2 = i + 1 < input.length;
    const hasB3 = i + 2 < input.length;
    const b2 = hasB2 ? input.charCodeAt(i + 1) & 0xff : 0;
    const b3 = hasB3 ? input.charCodeAt(i + 2) & 0xff : 0;
    const triplet = (b1 << 16) | (b2 << 8) | b3;
    output += alphabet[(triplet >> 18) & 0x3f];
    output += alphabet[(triplet >> 12) & 0x3f];
    output += hasB2 ? alphabet[(triplet >> 6) & 0x3f] : '=';
    output += hasB3 ? alphabet[triplet & 0x3f] : '=';
  }
  return output;
}

/**
 * Build a µTorrent Lite WebTorrent player URL (`https://lite.utorrent.com/player?m=<base64>&i=0`).
 * Appends public UDP trackers (if none present) and WebSocket (`wss://`) trackers required by
 * browser WebTorrent peers, then normalizes to ASCII before base64 encoding for `atob()`.
 */
export function buildTorrentStreamUrl(
  magnetUrl: string,
  fallbackName?: string,
  fileIndex: number = 0
): string | null {
  const trimmed = magnetUrl.trim();
  if (!trimmed.toLowerCase().startsWith('magnet:?')) return null;

  let enriched = enrichMagnetWithTrackers(trimmed);
  if (fallbackName && !/[?&]dn=/i.test(enriched)) {
    enriched = `${enriched}&dn=${encodeURIComponent(fallbackName)}`;
  }
  enriched = appendMissingTrackers(enriched, WEBTORRENT_TRACKERS);

  const asciiMagnet = enriched.replace(/[^\x00-\x7F]+/g, (segment) => encodeURIComponent(segment));
  const encodedMagnet = encodeBase64Ascii(asciiMagnet);
  return `${UTORRENT_LITE_PLAYER_URL}?m=${encodeURIComponent(encodedMagnet)}&i=${encodeURIComponent(String(fileIndex))}`;
}

export interface InAppTorrentPlayerRouteOptions {
  magnetUrl: string;
  name?: string;
  tmdbId?: number;
  mediaType?: string;
  poster?: string;
}

/** Build the Expo Router `/player` URL for fullscreen in-app torrent streaming. */
export function buildInAppTorrentPlayerRoute({
  magnetUrl,
  name,
  tmdbId,
  mediaType,
  poster,
}: InAppTorrentPlayerRouteOptions): string | null {
  const streamUrl = buildTorrentStreamUrl(magnetUrl, name);
  const safeStreamUrl = parseSafeTorrentPlayerUrl(streamUrl);
  if (!safeStreamUrl) return null;

  const safeId = tmdbId && Number.isFinite(tmdbId) && tmdbId > 0 ? String(tmdbId) : '0';
  const safeType = mediaType === 'tv' ? 'tv' : 'movie';
  const safeTitle = name?.trim() || 'Torrent Stream';

  return (
    `/player?id=${encodeURIComponent(safeId)}` +
    `&media_type=${encodeURIComponent(safeType)}` +
    `&title=${encodeURIComponent(safeTitle)}` +
    `&poster=${encodeURIComponent(poster || '')}` +
    `&torrentUrl=${encodeURIComponent(safeStreamUrl)}`
  );
}

export interface OpenTorrentStreamOptions {
  magnetUrl: string;
  name?: string;
  toolbarColor?: string;
  controlsColor?: string;
}

/** Open the magnet stream in Chrome Custom Tabs / system browser as a fallback option. */
export async function openTorrentStream({
  magnetUrl,
  name,
  toolbarColor = '#0A0A0E',
  controlsColor = '#FFFFFF',
}: OpenTorrentStreamOptions): Promise<boolean> {
  const streamUrl = buildTorrentStreamUrl(magnetUrl, name);
  if (!streamUrl) return false;

  if (Platform.OS === 'web' && typeof window !== 'undefined') {
    const popup = window.open(streamUrl, '_blank', 'noopener,noreferrer');
    if (popup) return true;
  }

  try {
    await WebBrowser.openBrowserAsync(streamUrl, {
      toolbarColor,
      controlsColor,
      showTitle: true,
      enableBarCollapsing: true,
    });
    return true;
  } catch {
    await Linking.openURL(streamUrl);
    return true;
  }
}
