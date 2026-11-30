import { describe, expect, jest, test } from '@jest/globals';
import {
  buildInAppTorrentPlayerRoute,
  buildTorrentStreamUrl,
  enrichMagnetWithTrackers,
  parseSafeTorrentPlayerUrl,
} from '../utils/torrentStream';

jest.mock('expo-web-browser', () => ({
  openBrowserAsync: jest.fn(async () => ({ type: 'opened' })),
}));

describe('torrentStream', () => {
  test('builds lite.utorrent.com player URL with WebSocket and UDP trackers', () => {
    const bareMagnet = 'magnet:?xt=urn:btih:dbe29246edffef157cbbcfe2331acd76963ed106';
    const url = buildTorrentStreamUrl(bareMagnet, 'Oldboy (2003)');

    expect(url).not.toBeNull();
    const parsed = new URL(url!);
    expect(parsed.origin + parsed.pathname).toBe('https://lite.utorrent.com/player');
    expect(parsed.searchParams.get('i')).toBe('0');

    const decodedMagnet = atob(parsed.searchParams.get('m')!);
    expect(decodedMagnet).toContain('urn:btih:dbe29246edffef157cbbcfe2331acd76963ed106');
    expect(decodedMagnet).toContain('&dn=Oldboy%20(2003)');
    expect(decodedMagnet).toContain(encodeURIComponent('wss://wstracker.online'));
    expect(decodedMagnet).toContain(encodeURIComponent('wss://asdxwqw.com'));
    expect(decodedMagnet).toContain(encodeURIComponent('udp://tracker.opentrackr.org:1337/announce'));
  });

  test('appends wss trackers without duplicating already-present trackers', () => {
    const withWss =
      'magnet:?xt=urn:btih:dbe29246edffef157cbbcfe2331acd76963ed106&dn=Oldboy&tr=udp%3A%2F%2Ftracker.opentrackr.org%3A1337%2Fannounce&tr=wss%3A%2F%2Fwstracker.online';
    const url = buildTorrentStreamUrl(withWss);
    const parsed = new URL(url!);
    const decodedMagnet = atob(parsed.searchParams.get('m')!);

    const wsTrackerMatches = decodedMagnet.match(/wstracker\.online/gi);
    expect(wsTrackerMatches).toHaveLength(1);
    expect(decodedMagnet).toContain(encodeURIComponent('wss://asdxwqw.com'));
  });

  test('normalizes non-ASCII magnet text so window.atob() remains valid', () => {
    const unicodeMagnet = 'magnet:?xt=urn:btih:0123456789abcdef0123456789abcdef01234567&dn=Amélie';
    const url = buildTorrentStreamUrl(unicodeMagnet);
    const parsed = new URL(url!);
    const m = parsed.searchParams.get('m')!;
    const decodedByAtob = atob(m);

    expect(decodedByAtob).toContain('Am%C3%A9lie');
  });

  test('returns null for non-magnet links and leaves enrichMagnetWithTrackers unchanged', () => {
    expect(buildTorrentStreamUrl('https://example.com/file.torrent')).toBeNull();
    expect(enrichMagnetWithTrackers('https://example.com/file.torrent')).toBe(
      'https://example.com/file.torrent'
    );
  });

  test('validates torrent player URLs strictly for lite.utorrent.com /player', () => {
    const valid = 'https://lite.utorrent.com/player?m=abc&i=0';
    expect(parseSafeTorrentPlayerUrl(valid)).toBe(valid);
    expect(parseSafeTorrentPlayerUrl('http://lite.utorrent.com/player?m=abc&i=0')).toBeNull();
    expect(parseSafeTorrentPlayerUrl('https://evil.example/player?m=abc')).toBeNull();
    expect(parseSafeTorrentPlayerUrl('https://lite.utorrent.com/faq')).toBeNull();
    expect(parseSafeTorrentPlayerUrl('javascript:alert(1)')).toBeNull();
  });

  test('builds in-app fullscreen player route for valid magnets', () => {
    const route = buildInAppTorrentPlayerRoute({
      magnetUrl: 'magnet:?xt=urn:btih:dbe29246edffef157cbbcfe2331acd76963ed106',
      name: 'Oldboy',
      tmdbId: 670,
      mediaType: 'movie',
    });

    expect(route).not.toBeNull();
    expect(route!).toContain('/player?');
    expect(route!).toContain('id=670');
    expect(route!).toContain('media_type=movie');
    expect(route!).toContain('title=Oldboy');
    expect(route!).toContain('torrentUrl=https%3A%2F%2Flite.utorrent.com%2Fplayer');
  });
});
