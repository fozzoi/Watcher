/* eslint-disable @typescript-eslint/no-require-imports */
import { describe, beforeEach, afterEach, test, expect, jest } from '@jest/globals';

const mockAsyncStorage = new Map<string, string>();
const mockAxiosGet = jest.fn<(...args: any[]) => Promise<any>>();
const mockAxiosPost = jest.fn<(...args: any[]) => Promise<any>>();
const mockDeviceEvents: Array<{ event: string; payload: any }> = [];
let mockUuidCounter = 0;

type SqlRow = { id: string; media_id: number; type: string; data: string; created_at: number };
const mockSavedRows = new Map<string, SqlRow>();

const mockDb = {
  execSync: jest.fn(() => {}),
  runSync: jest.fn((sql: string, params: any[] = []) => {
    if (sql.includes('DELETE FROM saved_items WHERE type = ?')) {
      const targetType = String(params[0]);
      for (const [k, row] of mockSavedRows.entries()) {
        if (row.type === targetType) mockSavedRows.delete(k);
      }
    } else if (sql.includes('DELETE FROM saved_items WHERE id = ?')) {
      mockSavedRows.delete(String(params[0]));
    } else if (sql.trim() === 'DELETE FROM saved_items') {
      mockSavedRows.clear();
    } else if (sql.includes('INSERT OR REPLACE INTO saved_items')) {
      const [id, media_id, type, data, created_at] = params;
      mockSavedRows.set(String(id), { id: String(id), media_id: Number(media_id), type: String(type), data: String(data), created_at: Number(created_at) });
    }
  }),
  getAllSync: jest.fn((sql: string, params: any[] = []) => {
    if (sql.includes('FROM saved_items WHERE type = ? AND media_id = ?')) {
      const [type, mediaId] = params;
      return Array.from(mockSavedRows.values()).filter(r => r.type === String(type) && r.media_id === Number(mediaId));
    }
    if (sql.includes('FROM saved_items WHERE type = ?')) {
      const [type] = params;
      return Array.from(mockSavedRows.values())
        .filter(r => r.type === String(type))
        .sort((a, b) => b.created_at - a.created_at);
    }
    return [];
  }),
  getFirstSync: jest.fn(() => null),
  withTransactionSync: jest.fn((fn: () => void) => fn()),
  prepareSync: jest.fn((sql: string) => ({
    executeSync: (params: any[]) => mockDb.runSync(sql, params),
    finalizeSync: jest.fn(),
  })),
};

jest.mock('expo-sqlite', () => ({
  openDatabaseSync: jest.fn(() => mockDb),
}));

jest.mock('expo-crypto', () => ({
  randomUUID: jest.fn(() => `op-${++mockUuidCounter}`),
}));

jest.mock('@react-native-async-storage/async-storage', () => ({
  __esModule: true,
  default: {
    getItem: jest.fn(async (k: string) => mockAsyncStorage.get(k) ?? null),
    setItem: jest.fn(async (k: string, v: string) => {
      mockAsyncStorage.set(k, v);
    }),
    removeItem: jest.fn(async (k: string) => {
      mockAsyncStorage.delete(k);
    }),
  },
}));

jest.mock('react-native', () => ({
  DeviceEventEmitter: {
    emit: jest.fn((event: string, payload: any) => {
      mockDeviceEvents.push({ event, payload });
    }),
    addListener: jest.fn(() => ({ remove: jest.fn() })),
  },
}));

jest.mock('axios', () => ({
  __esModule: true,
  default: {
    get: (...args: any[]) => mockAxiosGet(...args),
    post: (...args: any[]) => mockAxiosPost(...args),
    create: jest.fn(() => ({
      get: jest.fn(),
      interceptors: { response: { use: jest.fn() } },
    })),
  },
}));

jest.mock('../services/tasteProfile', () => ({
  logTasteEvent: jest.fn(),
  TASTE_WEIGHTS: { COMPLETED_WATCH: 1, DROPPED_EARLY: -1 },
}));

const deferred = <T,>() => {
  let resolve!: (value: T) => void;
  let reject!: (reason?: any) => void;
  const promise = new Promise<T>((res, rej) => {
    resolve = res;
    reject = rej;
  });
  return { promise, resolve, reject };
};

describe('Android cloudSync, database, and progress synchronization', () => {
  beforeEach(() => {
    mockAsyncStorage.clear();
    mockSavedRows.clear();
    mockDeviceEvents.length = 0;
    mockAxiosGet.mockReset();
    mockAxiosPost.mockReset();
    mockUuidCounter = 0;
    jest.useRealTimers();
    jest.resetModules();
  });

  afterEach(() => {
    jest.useRealTimers();
  });

  test('does not poll cloud during startup outside the watchlist route', async () => {
    mockAsyncStorage.set('cloud_auth_token', 'tok-1');
    mockAsyncStorage.set('cloud_auth_user', JSON.stringify({ userId: 'u-1', email: 'a@b.c', name: 'A', picture: '' }));

    const cloudSyncMod = require('../cloudSync') as typeof import('../cloudSync');
    await cloudSyncMod.prepareCloudSessionOnStartup();

    expect(mockAxiosGet).not.toHaveBeenCalled();
    expect(mockAxiosPost).not.toHaveBeenCalled();
  });

  test('preserves concurrent outbox mutation added while another mutation is in flight', async () => {
    mockAsyncStorage.set('cloud_auth_token', 'tok-1');
    mockAsyncStorage.set('cloud_auth_user', JSON.stringify({ userId: 'u-1', email: 'a@b.c', name: 'A', picture: '' }));
    mockAsyncStorage.set('cloud_sync_revision', '4');

    const database = require('../database') as typeof import('../database');
    const cloudSyncMod = require('../cloudSync') as typeof import('../cloudSync');

    database.setCloudOnlyMode(true, { watchlist: [], history: [], favoriteArtists: [] });
    database.setOnSavedItemsChangedListener((m) => cloudSyncMod.queueCloudMutation(m));

    const firstPost = deferred<any>();
    mockAxiosPost
      .mockImplementationOnce(() => firstPost.promise)
      .mockResolvedValueOnce({ status: 200, data: { status: 'mutated', revision: 6 } });

    database.addSavedItem({ id: 101, media_type: 'movie', title: 'Movie 1' }, 'watchlist');
    await new Promise(res => setTimeout(res, 10));
    expect(mockAxiosPost).toHaveBeenCalledTimes(1);

    // Enqueue second edit while the first POST is still awaiting response
    database.addSavedItem({ id: 102, media_type: 'movie', title: 'Movie 2' }, 'watchlist');
    await cloudSyncMod.waitForPendingOutboxWrites();

    firstPost.resolve({ status: 200, data: { status: 'mutated', revision: 5 } });
    await new Promise(res => setTimeout(res, 20));
    await cloudSyncMod.flushCloudOutbox();

    expect(mockAxiosPost).toHaveBeenCalledTimes(2);
    expect(mockAxiosPost.mock.calls[1][1].mutation.item.id).toBe(102);
    expect(JSON.parse(mockAsyncStorage.get('cloud_sync_outbox_v1:u-1') || '[]')).toEqual([]);
    expect(mockAsyncStorage.get('cloud_sync_revision')).toBe('4');
  });

  test('does not overwrite pending local edits when flush fails and pollCloudChanges runs', async () => {
    mockAsyncStorage.set('cloud_auth_token', 'tok-1');
    mockAsyncStorage.set('cloud_auth_user', JSON.stringify({ userId: 'u-1', email: 'a@b.c', name: 'A', picture: '' }));
    mockAsyncStorage.set('cloud_sync_revision', '1');

    const database = require('../database') as typeof import('../database');
    const cloudSyncMod = require('../cloudSync') as typeof import('../cloudSync');

    database.setCloudOnlyMode(true, { watchlist: [], history: [], favoriteArtists: [] });
    database.setOnSavedItemsChangedListener((m) => cloudSyncMod.queueCloudMutation(m));

    mockAxiosPost.mockRejectedValue(new Error('Network offline'));

    database.addSavedItem({ id: 555, media_type: 'movie', title: 'Offline Add' }, 'watchlist');
    await cloudSyncMod.waitForPendingOutboxWrites();
    await new Promise(res => setTimeout(res, 10));

    // Poll should bail before fetching/applying snapshot while outbox still has pending items
    const res = await cloudSyncMod.cloudSync.syncWithCloud();
    expect(res.success).toBe(false);
    expect(mockAxiosGet).not.toHaveBeenCalled();
    expect(database.getSavedItems('watchlist').map(i => i.id)).toEqual([555]);
  });

  test('keeps edits queued without network requests while player sync is paused', async () => {
    mockAsyncStorage.set('cloud_auth_token', 'tok-1');
    mockAsyncStorage.set('cloud_auth_user', JSON.stringify({ userId: 'u-1', email: 'a@b.c', name: 'A', picture: '' }));

    const database = require('../database') as typeof import('../database');
    const cloudSyncMod = require('../cloudSync') as typeof import('../cloudSync');
    database.setCloudOnlyMode(true, { watchlist: [], history: [], favoriteArtists: [] });
    database.setOnSavedItemsChangedListener((mutation) => cloudSyncMod.queueCloudMutation(mutation));
    cloudSyncMod.setCloudSyncAutoFlushPaused(true);

    database.addSavedItem({ id: 556, media_type: 'movie', title: 'Saved during playback' }, 'watchlist');
    await cloudSyncMod.waitForPendingOutboxWrites();
    await new Promise(resolve => setTimeout(resolve, 10));

    expect(mockAxiosPost).not.toHaveBeenCalled();
    expect(JSON.parse(mockAsyncStorage.get('cloud_sync_outbox_v1:u-1') || '[]')).toHaveLength(1);

    cloudSyncMod.setCloudSyncAutoFlushPaused(false);
    mockAxiosPost.mockResolvedValueOnce({ status: 200, data: { status: 'mutated', revision: 1 } });
    await cloudSyncMod.flushCloudOutbox({ ignoreBackoff: true });
    expect(mockAxiosPost).toHaveBeenCalledTimes(1);
    expect(JSON.parse(mockAsyncStorage.get('cloud_sync_outbox_v1:u-1') || '[]')).toEqual([]);
  });

  test('keeps mutations queued through repeated network failures and flushes them after recovery', async () => {
    mockAsyncStorage.set('cloud_auth_token', 'tok-1');
    mockAsyncStorage.set('cloud_auth_user', JSON.stringify({ userId: 'u-1', email: 'a@b.c', name: 'A', picture: '' }));
    mockAsyncStorage.set('cloud_sync_outbox_v1:u-1', JSON.stringify([{
      type: 'favoriteArtists',
      action: 'remove',
      mediaId: 1231,
      operationId: 'offline-remove',
      clientTimestamp: 1,
    }]));

    const cloudSyncMod = require('../cloudSync') as typeof import('../cloudSync');
    mockAxiosPost.mockRejectedValue(new Error('Network offline'));

    for (let attempt = 0; attempt < 4; attempt++) {
      const result = await cloudSyncMod.flushCloudOutbox({ ignoreBackoff: true });
      expect(result.flushed).toBe(false);
      expect(JSON.parse(mockAsyncStorage.get('cloud_sync_outbox_v1:u-1') || '[]')).toHaveLength(1);
    }

    mockAxiosPost.mockResolvedValueOnce({ status: 200, data: { status: 'mutated', revision: 2 } });
    const recovered = await cloudSyncMod.flushCloudOutbox({ ignoreBackoff: true });

    expect(recovered).toMatchObject({ flushed: true, remaining: 0 });
    expect(mockAxiosPost).toHaveBeenCalledTimes(5);
    expect(JSON.parse(mockAsyncStorage.get('cloud_sync_outbox_v1:u-1') || '[]')).toEqual([]);
  });

  test('honors the server retry hint without dropping a rate-limited edit', async () => {
    mockAsyncStorage.set('cloud_auth_token', 'tok-1');
    mockAsyncStorage.set('cloud_auth_user', JSON.stringify({ userId: 'u-1', email: 'a@b.c', name: 'A', picture: '' }));
    mockAsyncStorage.set('cloud_sync_outbox_v1:u-1', JSON.stringify([{
      type: 'favoriteArtists',
      action: 'remove',
      mediaId: 1231,
      operationId: 'rate-limited-remove',
      clientTimestamp: 1,
    }]));

    const cloudSyncMod = require('../cloudSync') as typeof import('../cloudSync');
    mockAxiosPost.mockRejectedValueOnce({
      response: { status: 429, headers: { 'retry-after': '30' }, data: { error: 'Rate limited' } },
    });
    await cloudSyncMod.flushCloudOutbox({ ignoreBackoff: true });

    await cloudSyncMod.flushCloudOutbox();
    expect(mockAxiosPost).toHaveBeenCalledTimes(1);
    expect(JSON.parse(mockAsyncStorage.get('cloud_sync_outbox_v1:u-1') || '[]')).toHaveLength(1);

    mockAxiosPost.mockResolvedValueOnce({ status: 200, data: { status: 'mutated', revision: 2 } });
    await cloudSyncMod.flushCloudOutbox({ ignoreBackoff: true });
    expect(JSON.parse(mockAsyncStorage.get('cloud_sync_outbox_v1:u-1') || '[]')).toEqual([]);
  });

  test('compacts superseded list edits without crossing a clear boundary', async () => {
    mockAsyncStorage.set('cloud_auth_token', 'tok-1');
    mockAsyncStorage.set('cloud_auth_user', JSON.stringify({ userId: 'u-1', email: 'a@b.c', name: 'A', picture: '' }));
    mockAsyncStorage.set('cloud_sync_outbox_v1:u-1', JSON.stringify([
      { type: 'watchlist', action: 'add', item: { id: 11, media_type: 'movie' }, operationId: 'old-11', clientTimestamp: 1 },
      { type: 'watchlist', action: 'add', item: { id: 12, media_type: 'movie' }, operationId: 'old-12', clientTimestamp: 2 },
      { type: 'watchlist', action: 'clear', operationId: 'clear-list', clientTimestamp: 3 },
      { type: 'watchlist', action: 'add', item: { id: 13, media_type: 'movie' }, operationId: 'new-13', clientTimestamp: 4 },
    ]));

    const cloudSyncMod = require('../cloudSync') as typeof import('../cloudSync');
    const firstPost = deferred<any>();
    mockAxiosPost
      .mockImplementationOnce(() => firstPost.promise)
      .mockResolvedValue({ status: 200, data: { status: 'mutated', revision: 1 } });
    cloudSyncMod.queueCloudMutation({
      type: 'watchlist',
      action: 'add',
      item: { id: 14, media_type: 'movie', title: 'After clear' },
    });
    await cloudSyncMod.waitForPendingOutboxWrites();
    await new Promise(res => setTimeout(res, 10));

    const compacted = JSON.parse(mockAsyncStorage.get('cloud_sync_outbox_v1:u-1') || '[]');
    expect(compacted.map((operation: any) => operation.type)).toEqual(['watchlist', 'watchlist', 'watchlist']);
    expect(compacted.map((operation: any) => operation.action)).toEqual(['clear', 'add', 'add']);
    expect(compacted.slice(0, 2).map((operation: any) => operation.operationId)).toEqual(['clear-list', 'new-13']);
    expect(compacted[2].item.id).toBe(14);

    firstPost.resolve({ status: 200, data: { status: 'mutated', revision: 1 } });
    await cloudSyncMod.flushCloudOutbox({ ignoreBackoff: true });
    expect(JSON.parse(mockAsyncStorage.get('cloud_sync_outbox_v1:u-1') || '[]')).toEqual([]);
  });

  test('keeps and warns about pending edits beyond the configured outbox bounds', async () => {
    mockAsyncStorage.set('cloud_auth_token', 'tok-1');
    mockAsyncStorage.set('cloud_auth_user', JSON.stringify({ userId: 'u-1', email: 'a@b.c', name: 'A', picture: '' }));
    const agedAt = Date.now() - 91 * 24 * 60 * 60 * 1000;
    mockAsyncStorage.set('cloud_sync_outbox_v1:u-1', JSON.stringify(
      Array.from({ length: 5000 }, (_, index) => ({
        type: 'watchlist',
        action: 'add',
        item: { id: 10000 + index, media_type: 'movie', title: `Movie ${index}` },
        operationId: `seed-${index}`,
        clientTimestamp: agedAt,
      }))
    ));

    const cloudSyncMod = require('../cloudSync') as typeof import('../cloudSync');
    mockAxiosPost.mockRejectedValue(new Error('Network offline'));
    cloudSyncMod.queueCloudMutation({
      type: 'watchlist',
      action: 'add',
      item: { id: 99999, media_type: 'movie', title: 'Newest item' },
    });
    await cloudSyncMod.waitForPendingOutboxWrites();
    await new Promise(res => setTimeout(res, 10));

    const outbox = JSON.parse(mockAsyncStorage.get('cloud_sync_outbox_v1:u-1') || '[]');
    const warning = mockAsyncStorage.get('cloud_sync_outbox_warning_v1:u-1') || '';
    expect(outbox).toHaveLength(5001);
    expect(warning).toContain('5001 pending edits');
    expect(warning).toContain('oldest edit is 91 days old');
  });

  test('restores cloudItems to SQLite and clears session on HTTP 401', async () => {
    mockAsyncStorage.set('cloud_auth_token', 'expired-tok');
    mockAsyncStorage.set('cloud_auth_user', JSON.stringify({ userId: 'u-1', email: 'a@b.c', name: 'A', picture: '' }));
    mockAsyncStorage.set('cloud_sync_revision', '2');

    const database = require('../database') as typeof import('../database');
    const cloudSyncMod = require('../cloudSync') as typeof import('../cloudSync');

    database.setCloudOnlyMode(true, {
      watchlist: [{ id: 10, media_type: 'movie', title: 'Keep Me' }],
      history: [{ id: 20, media_type: 'collection', name: 'Saga' }],
      favoriteArtists: [],
    });

    mockAxiosGet.mockRejectedValueOnce({ response: { status: 401, data: { error: 'Unauthorized' } } });

    const res = await cloudSyncMod.cloudSync.syncWithCloud();
    expect(res.success).toBe(false);
    expect(mockAsyncStorage.get('cloud_auth_token')).toBeUndefined();
    expect(mockAsyncStorage.get('cloud_auth_user')).toBeUndefined();
    // Items were restored to SQLite cleanly instead of vanishing
    expect(database.getSavedItems('watchlist').map(i => i.id)).toEqual([10]);
    expect(database.getSavedItems('history').map(i => ({ id: i.id, type: i.media_type }))).toEqual([{ id: 20, type: 'collection' }]);
    expect(mockDeviceEvents.some(e => e.event === 'watcher_cloud_auth_changed' && e.payload === null)).toBe(true);
  });

  test('preserves item order on logout and keeps collection separate from movie with same id', () => {
    const database = require('../database') as typeof import('../database');

    database.setCloudOnlyMode(true, {
      watchlist: [
        { id: 10, media_type: 'movie', title: 'Movie 10' },
        { id: 10, media_type: 'collection', name: 'Collection 10' },
      ],
      history: [],
      favoriteArtists: [],
    });

    expect(database.getSavedItems('watchlist')).toHaveLength(2);
    database.setCloudOnlyMode(false);

    const restored = database.getSavedItems('watchlist');
    expect(restored.map(i => `${i.media_type}:${i.id}`)).toEqual(['movie:10', 'collection:10']);
  });

  test('throttles playback ticks, merges progress by updatedAt, syncs removal, and clears @watch_progress on account switch', async () => {
    mockAsyncStorage.set('cloud_auth_token', 'tok-1');
    mockAsyncStorage.set('cloud_auth_user', JSON.stringify({ userId: 'u-1', email: 'a@b.c', name: 'A', picture: '' }));
    mockAsyncStorage.set('cloud_sync_revision', '3');

    const cloudSyncMod = require('../cloudSync') as typeof import('../cloudSync');
    const progressMod = require('../utils/progress') as typeof import('../utils/progress');

    mockAxiosPost.mockResolvedValue({ status: 200, data: { status: 'mutated', revision: 4 } });

    await progressMod.saveProgress({
      tmdbId: 900,
      mediaType: 'tv',
      title: 'Show',
      poster: '/p.jpg',
      lastSeason: 1,
      lastEpisode: 2,
      position: 100,
      duration: 1000,
      updatedAt: 1000,
    });
    // Subsequent ticks within throttle window should coalesce locally rather than firing immediate POSTs
    await progressMod.saveProgress({
      tmdbId: 900,
      mediaType: 'tv',
      title: 'Show',
      poster: '/p.jpg',
      lastSeason: 1,
      lastEpisode: 2,
      position: 150,
      duration: 1000,
      updatedAt: 2000,
    });
    await new Promise(res => setTimeout(res, 15));
    expect(mockAxiosPost).toHaveBeenCalledTimes(1);

    await progressMod.flushPendingCloudProgressSync();
    await new Promise(res => setTimeout(res, 15));
    expect(mockAxiosPost).toHaveBeenCalledTimes(2);
    expect(mockAxiosPost.mock.calls[1][1].mutation.value['900'].position).toBe(150);

    // Remote older watchProgress delta must NOT overwrite newer local position 150
    mockAxiosGet.mockResolvedValueOnce({
      data: {
        status: 'delta',
        revision: 6,
        changes: [
          {
            revision: 6,
            action: 'set',
            type: 'watchProgress',
            value: {
              '900': { tmdbId: 900, mediaType: 'tv', lastSeason: 1, lastEpisode: 2, position: 50, duration: 1000, updatedAt: 500 },
              'tv:900:1:2': { tmdbId: 900, mediaType: 'tv', lastSeason: 1, lastEpisode: 2, position: 50, duration: 1000, updatedAt: 500 },
            },
          },
        ],
      },
    });
    mockAsyncStorage.set('cloud_sync_revision', '5');
    await cloudSyncMod.pollCloudChanges();
    const afterPull = await progressMod.getProgress(900);
    expect(afterPull?.position).toBe(150);

    // removeProgress clears both keys and queues removal mutation
    await progressMod.removeProgress(900);
    await new Promise(res => setTimeout(res, 15));
    expect(mockAsyncStorage.get('@watch_progress')).toBe('{}');
    expect(mockAsyncStorage.get('watch_progress_v1')).toBe('{}');
    expect(mockAxiosPost.mock.calls.at(-1)?.[1].mutation).toMatchObject({
      type: 'watchProgress',
      action: 'remove',
      mediaId: 900,
    });

    // Switching account clears @watch_progress too
    mockAsyncStorage.set('@watch_progress', JSON.stringify({ '900': { position: 150 } }));
    mockAsyncStorage.set('cloud_local_library_owner', 'u-1');
    mockAxiosPost.mockResolvedValueOnce({
      data: { user: { userId: 'u-2', email: 'u2@b.c', name: 'U2', picture: '' }, token: 'tok-2' },
    });
    mockAxiosPost.mockResolvedValueOnce({
      data: { status: 'synced', revision: 1, library: { watchlist: [], history: [], favoriteArtists: [], watchProgress: {} } },
    });
    await cloudSyncMod.cloudSync.loginWithDemo();
    expect(mockAsyncStorage.get('@watch_progress')).toBe('{}');
  });

  test('pollCloudChanges keeps the applied revision when a mutation response contains a newer revision', async () => {
    mockAsyncStorage.set('cloud_auth_token', 'tok-1');
    mockAsyncStorage.set('cloud_auth_user', JSON.stringify({ userId: 'u-1', email: 'a@b.c', name: 'A', picture: '' }));
    mockAsyncStorage.set('cloud_sync_revision', '0');
    mockAsyncStorage.set('cloud_sync_revision_repaired_v1:u-1', 'true');

    const database = require('../database') as typeof import('../database');
    const cloudSyncMod = require('../cloudSync') as typeof import('../cloudSync');

    // Local items exist
    database.setCloudOnlyMode(true, {
      watchlist: [{ id: 888, media_type: 'movie', title: 'Local Movie' }],
      history: [],
      favoriteArtists: [],
    });

    let snapshotCalled = false;
    let deltaQueryReceived: string | null = null;
    mockAxiosGet.mockImplementation((url: string) => {
      if (url.includes('since_revision=')) {
        const u = new URL(url, 'http://localhost');
        deltaQueryReceived = u.searchParams.get('since_revision');
        return Promise.resolve({ data: { status: 'up_to_date', revision: 0, changes: [] } });
      }
      snapshotCalled = true;
      return Promise.resolve({ data: { status: 'ok', revision: 0, library: { watchlist: [] } } });
    });

    await cloudSyncMod.pollCloudChanges();

    expect(snapshotCalled).toBe(false);
    expect(deltaQueryReceived).toBe('0');
    expect(database.getSavedItems('watchlist')).toHaveLength(1);
    expect(database.getSavedItems('watchlist')[0].id).toBe(888);

    // A mutation response can include revisions from other devices that this client has not applied yet.
    mockAxiosPost.mockResolvedValueOnce({
      status: 200,
      data: { status: 'mutated', revision: 9 },
    });
    database.addSavedItem({ id: 889, media_type: 'movie', title: 'Local Movie 2' }, 'watchlist');
    await cloudSyncMod.waitForPendingOutboxWrites();
    await cloudSyncMod.flushCloudOutbox();
    expect(mockAsyncStorage.get('cloud_sync_revision')).toBe('0');
  });

  test('batchRestoreSavedItems restores items in bulk, deduplicates, and allows immediate cloud snapshot sync', async () => {
    mockAsyncStorage.set('cloud_auth_token', 'token-1');
    mockAsyncStorage.set('cloud_auth_user', JSON.stringify({ userId: 'u-1', name: 'User 1' }));

    const database = require('../database') as typeof import('../database');
    const cloudSyncMod = require('../cloudSync') as typeof import('../cloudSync');

    database.setCloudOnlyMode(true, {
      watchlist: [{ id: 10, media_type: 'movie', title: 'Existing Movie' }],
      history: [],
      favoriteArtists: [],
    });

    const result = database.batchRestoreSavedItems({
      watchlist: [
        { id: 10, media_type: 'movie', title: 'Existing Movie (Updated)' },
        { id: 20, media_type: 'movie', title: 'Restored Movie 20' },
        { id: 30, media_type: 'tv', name: 'Restored TV 30' },
      ],
      artist: [{ id: 40, name: 'Restored Actor' }],
      history: [{ id: 50, media_type: 'movie', title: 'Watched Movie' }],
    });

    expect(result.restoredCount).toBe(5);

    const watchlist = database.getSavedItems('watchlist');
    expect(watchlist).toHaveLength(3);
    expect(watchlist.some((i: any) => i.id === 20)).toBe(true);
    expect(watchlist.some((i: any) => i.id === 30)).toBe(true);

    const artists = database.getSavedItems('artist');
    expect(artists).toHaveLength(1);
    expect(artists[0].id).toBe(40);

    const history = database.getSavedItems('history');
    expect(history).toHaveLength(1);
    expect(history[0].id).toBe(50);

    // Queue cloud snapshot merge
    mockAxiosPost.mockResolvedValueOnce({
      status: 200,
      data: { status: 'synced', revision: 12 },
    });

    const flushRes = await cloudSyncMod.queueCloudLibrarySnapshotMerge();
    expect(flushRes.flushed).toBe(true);
    expect(mockAsyncStorage.get('cloud_sync_revision')).toBe('12');
  });

  test('persists detailChats and detailVibes locally, queues coalesced aiChatData mutations, and applies deltas', async () => {
    mockAsyncStorage.set('cloud_auth_token', 'tok-1');
    mockAsyncStorage.set('cloud_auth_user', JSON.stringify({ userId: 'u-1', email: 'a@b.c', name: 'A', picture: '' }));
    mockAsyncStorage.set('cloud_sync_revision', '4');
    mockAsyncStorage.set('cloud_sync_revision_repaired_v1:u-1', 'true');

    const cloudSyncMod = require('../cloudSync') as typeof import('../cloudSync');
    const chatStorageMod = require('../chatStorage') as typeof import('../chatStorage');

    mockAxiosPost.mockResolvedValue({ status: 200, data: { status: 'mutated', revision: 5 } });

    await chatStorageMod.saveDetailChat({
      mediaId: 27205,
      mediaType: 'movie',
      title: 'Inception',
      posterPath: '/inc.jpg',
      messages: [
        { id: 'm1', role: 'user', text: 'Who directed this?', timestamp: 1000 },
        { id: 'm2', role: 'assistant', text: 'Christopher Nolan.', timestamp: 1001 },
      ],
    });
    await chatStorageMod.saveDetailVibe({
      mediaId: 27205,
      mediaType: 'movie',
      title: 'Inception',
      posterPath: '/inc.jpg',
      items: [{ id: 157336, media_type: 'movie', title: 'Interstellar', vote_average: 8.4 }],
    });
    await cloudSyncMod.waitForPendingOutboxWrites();
    await new Promise(res => setTimeout(res, 15));

    const loadedChat = await chatStorageMod.getDetailChat('movie', 27205);
    expect(loadedChat?.messages).toHaveLength(2);
    const loadedVibes = await chatStorageMod.listDetailVibes();
    expect(loadedVibes).toHaveLength(1);
    expect(loadedVibes[0].items[0].title).toBe('Interstellar');

    expect(mockAxiosPost).toHaveBeenCalled();
    expect(mockAxiosPost.mock.calls.some((call: any[]) => call[1]?.mutation?.type === 'aiChatData')).toBe(true);

    // Pull a delta from another device adding vibes for Fight Club
    mockAxiosGet.mockResolvedValueOnce({
      data: {
        status: 'delta',
        revision: 6,
        changes: [
          {
            revision: 6,
            action: 'set',
            type: 'aiChatData',
            value: {
              detailVibes: {
                'movie:550': {
                  key: 'movie:550',
                  mediaId: 550,
                  mediaType: 'movie',
                  title: 'Fight Club',
                  updatedAt: Date.now() + 5000,
                  items: [{ id: 807, media_type: 'movie', title: 'Se7en', vote_average: 8.4 }],
                },
              },
            },
          },
        ],
      },
    });
    mockAsyncStorage.set('cloud_sync_revision', '5');
    await cloudSyncMod.pollCloudChanges();

    const fightClubVibes = await chatStorageMod.getDetailVibe('movie', 550);
    expect(fightClubVibes?.items[0].title).toBe('Se7en');
    expect(mockDeviceEvents.some(e => e.event === 'watcher_ai_chat_synced')).toBe(true);
  });

  test('preserves profile_path and artist metadata when syncing favoriteArtists mutations', async () => {
    mockAsyncStorage.set('cloud_auth_token', 'tok-1');
    mockAsyncStorage.set('cloud_auth_user', JSON.stringify({ userId: 'u-1', email: 'a@b.c', name: 'A', picture: '' }));

    const database = require('../database') as typeof import('../database');
    const cloudSyncMod = require('../cloudSync') as typeof import('../cloudSync');
    database.setCloudOnlyMode(true, { watchlist: [], history: [], favoriteArtists: [] });
    database.setOnSavedItemsChangedListener((mutation) => cloudSyncMod.queueCloudMutation(mutation));

    mockAxiosPost.mockResolvedValueOnce({ status: 200, data: { status: 'mutated', revision: 7 } });

    database.addSavedItem({
      id: 287,
      media_type: 'person',
      name: 'Brad Pitt',
      profile_path: '/brad-pitt.jpg',
      known_for_department: 'Acting',
      popularity: 42.5,
    }, 'artist');

    await cloudSyncMod.waitForPendingOutboxWrites();
    await new Promise(res => setTimeout(res, 15));

    const artistCall = mockAxiosPost.mock.calls.find(
      (call: any[]) => call[1]?.mutation?.type === 'favoriteArtists'
    );
    expect(artistCall).toBeDefined();
    expect(artistCall?.[1]?.mutation?.item).toMatchObject({
      id: 287,
      media_type: 'person',
      name: 'Brad Pitt',
      profile_path: '/brad-pitt.jpg',
      known_for_department: 'Acting',
      popularity: 42.5,
    });
  });

  test('preserves bot roles and rich movie/table/list tiles in synced AI conversations and prefers intact local messages', async () => {
    mockAsyncStorage.set('cloud_auth_token', 'tok-1');
    mockAsyncStorage.set('cloud_auth_user', JSON.stringify({ userId: 'u-1', email: 'a@b.c', name: 'A', picture: '' }));
    mockAsyncStorage.set('cloud_sync_revision_repaired_v1:u-1', 'true');
    mockAsyncStorage.set('cloud_sync_ai_rich_resync_v1:u-1', 'true');

    const database = require('../database') as typeof import('../database');
    const chatStorageMod = require('../chatStorage') as typeof import('../chatStorage');
    const cloudSyncMod = require('../cloudSync') as typeof import('../cloudSync');
    database.setCloudOnlyMode(true, { watchlist: [], history: [], favoriteArtists: [] });

    mockAxiosPost.mockResolvedValue({ status: 200, data: { status: 'mutated', revision: 8 } });

    const richConvo = {
      id: 'convo_1',
      title: 'Best thrillers',
      updatedAt: 5000,
      messages: [
        { id: 'u1', role: 'user', kind: 'text', text: 'Give me thrillers', timestamp: 4900 },
        {
          id: 'b1',
          role: 'bot',
          kind: 'movies',
          text: 'Here are two picks:',
          movies: [
            {
              id: 807,
              media_type: 'movie',
              title: 'Se7en',
              poster_path: '/se7en.jpg',
              release_date: '1995-09-22',
              vote_average: 8.4,
              overview: 'Two detectives hunt a killer.',
              credits: { cast: [{ id: 1, name: 'Bloated array should drop' }] },
            },
          ],
          timestamp: 4950,
        },
        {
          id: 'b2',
          role: 'bot',
          kind: 'table',
          text: '',
          title: 'Compare',
          headers: ['Title', 'Rating'],
          rows: [['Se7en', 8.4]],
          timestamp: 4980,
        },
      ],
    };

    await chatStorageMod.saveConversation(richConvo);
    await cloudSyncMod.waitForPendingOutboxWrites();
    await new Promise(res => setTimeout(res, 15));

    const aiPostCall = mockAxiosPost.mock.calls.find(
      (call: any[]) => call[1]?.mutation?.type === 'aiChatData' && Array.isArray(call[1]?.mutation?.value?.conversations),
    );
    expect(aiPostCall).toBeDefined();
    const sentMsgs = aiPostCall?.[1]?.mutation?.value?.conversations?.[0]?.messages;
    expect(sentMsgs).toHaveLength(3);
    expect(sentMsgs[0].role).toBe('user');
    expect(sentMsgs[1].role).toBe('bot');
    expect(sentMsgs[1].kind).toBe('movies');
    expect(sentMsgs[1].movies[0]).toMatchObject({ id: 807, title: 'Se7en', poster_path: '/se7en.jpg' });
    expect(sentMsgs[1].movies[0].credits).toBeUndefined();
    expect(sentMsgs[2].role).toBe('bot');
    expect(sentMsgs[2].kind).toBe('table');
    expect(sentMsgs[2].headers).toEqual(['Title', 'Rating']);

    // Cloud returns a stripped legacy copy at the same updatedAt; local intact bot+movies must survive and queue repair
    mockAxiosPost.mockClear();
    mockAsyncStorage.set('cloud_sync_revision', '8');
    mockAxiosGet.mockResolvedValueOnce({
      data: {
        status: 'delta',
        revision: 9,
        changes: [
          {
            revision: 9,
            action: 'set',
            type: 'aiChatData',
            value: {
              conversations: [
                {
                  id: 'convo_1',
                  title: 'Best thrillers',
                  updatedAt: 5000,
                  messages: [
                    { id: 'u1', role: 'user', text: 'Give me thrillers', timestamp: 4900 },
                    { id: 'b1', role: 'user', text: 'Here are two picks:', timestamp: 4950 },
                  ],
                },
              ],
            },
          },
        ],
      },
    });

    await cloudSyncMod.pollCloudChanges();
    await cloudSyncMod.waitForPendingOutboxWrites();
    await new Promise(res => setTimeout(res, 20));

    const localAfter = await chatStorageMod.listConversations();
    expect(localAfter[0].messages[1].role).toBe('bot');
    expect(localAfter[0].messages[1].kind).toBe('movies');
    expect(localAfter[0].messages[1].movies[0].title).toBe('Se7en');

    const repairCall = mockAxiosPost.mock.calls.find(
      (call: any[]) => call[1]?.mutation?.type === 'aiChatData' && call[1]?.mutation?.value?.conversations?.[0]?.messages?.[1]?.role === 'bot',
    );
    expect(repairCall).toBeDefined();
  });
});
