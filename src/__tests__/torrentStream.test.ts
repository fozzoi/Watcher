import { describe, expect, test } from '@jest/globals';
import { enrichMagnetWithTrackers } from '../utils/torrentStream';

describe('torrent magnet helpers', () => {
  test('attaches public UDP trackers to bare magnet links', () => {
    const bareMagnet = 'magnet:?xt=urn:btih:dbe29246edffef157cbbcfe2331acd76963ed106';
    const enriched = enrichMagnetWithTrackers(bareMagnet);

    expect(enriched).toContain('urn:btih:dbe29246edffef157cbbcfe2331acd76963ed106');
    expect(enriched).toContain(encodeURIComponent('udp://tracker.opentrackr.org:1337/announce'));
  });

  test('leaves already-tracked magnets and non-magnet links untouched', () => {
    const trackedMagnet =
      'magnet:?xt=urn:btih:dbe29246edffef157cbbcfe2331acd76963ed106&tr=udp%3A%2F%2Ftracker.opentrackr.org%3A1337%2Fannounce';
    expect(enrichMagnetWithTrackers(trackedMagnet)).toBe(trackedMagnet);
    expect(enrichMagnetWithTrackers('https://example.com/file.torrent')).toBe(
      'https://example.com/file.torrent',
    );
  });
});
