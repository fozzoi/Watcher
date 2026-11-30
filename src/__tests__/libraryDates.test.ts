import { describe, expect, test } from '@jest/globals';
import {
  buildPairedWatchlistEntries,
  formatLibraryItemDate,
  groupLibraryItemsByDate,
  resolveLibraryTimestamp,
} from '../utils/libraryDates';

describe('libraryDates', () => {
  test('prefers watchedAt for history and added_at for watchlist', () => {
    const item = {
      id: 1,
      added_at: new Date(2026, 7, 1, 12, 0, 0).getTime(), // 1 Aug 2026
      watchedAt: new Date(2026, 8, 25, 12, 0, 0).getTime(), // 25 Sept 2026
    };

    const watchlistTs = resolveLibraryTimestamp(item, 'watchlist');
    const historyTs = resolveLibraryTimestamp(item, 'history');

    expect(formatLibraryItemDate(watchlistTs)).toBe('1 Aug 2026');
    expect(formatLibraryItemDate(historyTs)).toBe('25 Sept 2026');
  });

  test('groups items into distinct day buckets (even within the same month) with TODAY, YESTERDAY, and EARLIER', () => {
    const refNow = new Date(2026, 11, 1, 15, 0, 0).getTime(); // 1 Dec 2026
    const todayItem = { id: 1, title: 'Today Movie', watchedAt: new Date(2026, 11, 1, 9, 30, 0).getTime() };
    const yesterdayItem = { id: 2, title: 'Yesterday Movie', watchedAt: new Date(2026, 10, 30, 21, 0, 0).getTime() };
    const sept25Item = { id: 10, title: 'Avengers: Endgame', watchedAt: new Date(2026, 8, 25, 10, 0).getTime() };
    const sept18Item = { id: 11, title: 'Dune', watchedAt: new Date(2026, 8, 18, 10, 0).getTime() };
    const legacyItem = { id: 12, title: 'Legacy Title' };

    const sections = groupLibraryItemsByDate(
      [todayItem, yesterdayItem, sept25Item, sept18Item, legacyItem],
      'history',
      refNow
    );
    expect(sections.map((s) => s.label)).toEqual([
      'TODAY · 1 DEC 2026',
      'YESTERDAY · 30 NOV 2026',
      '25 SEPT 2026',
      '18 SEPT 2026',
      'EARLIER',
    ]);
    expect(sections[0].items).toHaveLength(1);
    expect(sections[2].items).toHaveLength(1);
    expect(sections[3].items).toHaveLength(1);
    expect(sections[4].items[0].id).toBe(12);
  });

  test('builds paired 2-column rows under day headers for Android LegendList', () => {
    const refNow = new Date(2026, 11, 1, 15, 0, 0).getTime();
    const items = [
      { id: 1, added_at: new Date(2026, 8, 25, 18, 0).getTime() },
      { id: 2, added_at: new Date(2026, 8, 25, 12, 0).getTime() },
      { id: 3, added_at: new Date(2026, 8, 25, 9, 0).getTime() },
      { id: 4, added_at: new Date(2026, 7, 2, 10, 0).getTime() },
    ];

    const entries = buildPairedWatchlistEntries(items, {
      groupByDate: true,
      mode: 'watchlist',
      tabKey: 0,
      referenceNowMs: refNow,
    });

    expect(entries.map((e) => e.type)).toEqual(['header', 'row', 'row', 'header', 'row']);
    expect(entries[0]).toMatchObject({ type: 'header', label: '25 SEPT 2026', count: 3 });
    expect(entries[1]).toMatchObject({ type: 'row' });
    if (entries[1].type === 'row') {
      expect(entries[1].items).toHaveLength(2);
    }
    if (entries[2].type === 'row') {
      expect(entries[2].items).toHaveLength(1);
    }

    const flat = buildPairedWatchlistEntries(items, {
      groupByDate: false,
      mode: 'watchlist',
      tabKey: 0,
      referenceNowMs: refNow,
    });
    expect(flat.map((e) => e.type)).toEqual(['row', 'row']);
  });
});
