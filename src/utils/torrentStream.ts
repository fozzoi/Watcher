// src/utils/torrentStream.ts

const PUBLIC_TRACKERS = [
  'udp://tracker.opentrackr.org:1337/announce',
  'udp://open.stealth.si:80/announce',
  'udp://tracker.torrent.eu.org:451/announce',
  'udp://exodus.desync.com:6969/announce',
  'udp://tracker.bittor.pw:1337/announce',
  'udp://public.popcorn-tracker.org:6969/announce',
];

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
