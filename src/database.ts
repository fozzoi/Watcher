import * as SQLite from 'expo-sqlite';
import AsyncStorage from '@react-native-async-storage/async-storage';

// Open the database synchronously
const db = SQLite.openDatabaseSync('watcher.db');

export type SavedItemType = 'watchlist' | 'history' | 'artist';
const savedItemsUiListeners = new Set<(type: SavedItemType) => void>();
let cloudOnlyMode = false;
const cloudItems: Record<SavedItemType, any[]> = { watchlist: [], history: [], artist: [] };

const normalizeMediaType = (item: any): 'movie' | 'tv' | 'collection' => {
  if (item?.media_type === 'tv') return 'tv';
  if (item?.media_type === 'collection') return 'collection';
  if (item?.media_type === 'movie') return 'movie';
  return item?.first_air_date && !item?.release_date ? 'tv' : 'movie';
};

const itemRowId = (item: any, type: SavedItemType) => {
  const id = String(item?.id ?? item?.media_id ?? '');
  if (type === 'artist') return `${type}_${id}`;
  return `${type}_${normalizeMediaType(item)}_${id}`;
};

export const subscribeToSavedItemsChanges = (listener: (type: SavedItemType) => void) => {
  savedItemsUiListeners.add(listener);
  return () => { savedItemsUiListeners.delete(listener); };
};

const notifySavedItemsUiListeners = (type: SavedItemType) => {
  for (const listener of savedItemsUiListeners) {
    try { listener(type); } catch (error) { console.warn('Saved item UI refresh listener failed:', error); }
  }
};

export const initDb = () => {
  try {
    // Enable Write-Ahead Logging (WAL) and performance optimizations for mobile SQLite
    db.execSync(`
      PRAGMA journal_mode = WAL;
      PRAGMA synchronous = NORMAL;
      PRAGMA cache_size = -64000;
      PRAGMA temp_store = MEMORY;
    `);

    db.execSync(`
      CREATE TABLE IF NOT EXISTS saved_items (
        id TEXT PRIMARY KEY,
        media_id INTEGER NOT NULL,
        type TEXT NOT NULL,
        data TEXT NOT NULL,
        created_at INTEGER NOT NULL
      );
      CREATE INDEX IF NOT EXISTS idx_type ON saved_items(type);

      CREATE TABLE IF NOT EXISTS ai_embeddings (
        media_id INTEGER PRIMARY KEY,
        embedding TEXT NOT NULL
      );

      CREATE TABLE IF NOT EXISTS user_taste_events (
        id INTEGER PRIMARY KEY AUTOINCREMENT,
        entity_type TEXT NOT NULL,
        entity_id TEXT NOT NULL,
        entity_name TEXT,
        genres TEXT,
        keywords TEXT,
        weight REAL NOT NULL,
        timestamp INTEGER NOT NULL
      );
      CREATE INDEX IF NOT EXISTS idx_taste_timestamp ON user_taste_events(timestamp);

      CREATE TABLE IF NOT EXISTS for_you_cache (
        shelf_id TEXT PRIMARY KEY,
        title TEXT NOT NULL,
        subtitle TEXT,
        items_json TEXT NOT NULL,
        sort_order INTEGER NOT NULL DEFAULT 0,
        updated_at INTEGER NOT NULL
      );
      CREATE INDEX IF NOT EXISTS idx_foryou_sort ON for_you_cache(sort_order);

      CREATE TABLE IF NOT EXISTS explore_content_cache (
        genre_id INTEGER PRIMARY KEY,
        data_json TEXT NOT NULL,
        updated_at INTEGER NOT NULL
      );

      CREATE TABLE IF NOT EXISTS tmdb_response_cache (
        cache_key TEXT PRIMARY KEY,
        data_json TEXT NOT NULL,
        updated_at INTEGER NOT NULL
      );
      CREATE INDEX IF NOT EXISTS idx_tmdb_cache_updated ON tmdb_response_cache(updated_at);

      CREATE TABLE IF NOT EXISTS media_cast_cache (
        media_key TEXT PRIMARY KEY,
        media_id INTEGER NOT NULL,
        media_type TEXT NOT NULL,
        cast_json TEXT NOT NULL,
        updated_at INTEGER NOT NULL
      );
      CREATE INDEX IF NOT EXISTS idx_cast_media ON media_cast_cache(media_id, media_type);
    `);
    tmdbCacheTableEnsured = true;
    exploreCacheTableEnsured = true;
    castCacheTableEnsured = true;
  } catch (error) {
    console.error('Failed to initialize SQLite database:', error);
    throw error;
  }
};

/** Keep signed-in library data in memory; SQLite remains the signed-out store. */
export const setCloudOnlyMode = (enabled: boolean, library?: any) => {
  if (enabled) {
    cloudOnlyMode = true;
    if (library) {
      cloudItems.watchlist = Array.isArray(library.watchlist) ? [...library.watchlist] : [];
      cloudItems.history = Array.isArray(library.history) ? [...library.history] : [];
      cloudItems.artist = Array.isArray(library.favoriteArtists) ? [...library.favoriteArtists] : [];
      notifySavedItemsUiListeners('watchlist');
      notifySavedItemsUiListeners('history');
      notifySavedItemsUiListeners('artist');
      try { db.runSync('DELETE FROM saved_items'); } catch (error) { console.warn('Could not clear signed-in SQLite cache:', error); }
    }
    return;
  }
  if (!cloudOnlyMode) return;
  cloudOnlyMode = false;
  try {
    const baseTime = Date.now();
    db.withTransactionSync(() => {
      db.runSync('DELETE FROM saved_items');
      const stmt = db.prepareSync('INSERT OR REPLACE INTO saved_items (id, media_id, type, data, created_at) VALUES (?, ?, ?, ?, ?)');
      for (const type of ['watchlist', 'history', 'artist'] as const) {
        cloudItems[type].forEach((item, index) => {
          const mediaId = Number(item?.id ?? item?.media_id);
          if (Number.isFinite(mediaId)) stmt.executeSync([itemRowId(item, type), mediaId, type, JSON.stringify(item), baseTime - index]);
        });
      }
      stmt.finalizeSync();
    });
  } catch (error) { console.error('Could not restore the signed-out library:', error); }
  cloudItems.watchlist = [];
  cloudItems.history = [];
  cloudItems.artist = [];
  notifySavedItemsUiListeners('watchlist');
  notifySavedItemsUiListeners('history');
  notifySavedItemsUiListeners('artist');
};

/**
 * Migrate old AsyncStorage lists to SQLite safely.
 * Only runs once on app startup.
 */
export const performMigration = async () => {
  try {
    const isMigrated = await AsyncStorage.getItem('sqlite_migrated_v1');
    if (isMigrated === 'true') return;

    console.log('Starting SQLite migration from AsyncStorage...');

    const keys: { key: string; type: SavedItemType }[] = [
      { key: 'watchlist', type: 'watchlist' },
      { key: 'history', type: 'history' },
      { key: 'favoriteArtists', type: 'artist' },
    ];

    let totalMigrated = 0;

    for (const { key, type } of keys) {
      const stored = await AsyncStorage.getItem(key);
      if (stored) {
        const items = JSON.parse(stored);
        if (Array.isArray(items)) {
          // Wrap in a transaction for speed
          db.withTransactionSync(() => {
            const stmt = db.prepareSync('INSERT OR REPLACE INTO saved_items (id, media_id, type, data, created_at) VALUES (?, ?, ?, ?, ?)');
            items.forEach((item, index) => {
              // Ensure we have an ID
              const mediaId = item.id;
              if (mediaId !== undefined) {
                const rowId = itemRowId(item, type);
                // Keep original sorting by using Date.now() + index (so older items have lower timestamps if list was chronological)
                // Actually AsyncStorage is stored in order of addition usually.
                // Reversing index to simulate older items first
                const timestamp = Date.now() - ((items.length - index) * 1000);
                stmt.executeSync([rowId, mediaId, type, JSON.stringify(item), timestamp]);
                totalMigrated++;
              }
            });
            stmt.finalizeSync();
          });
        }
      }
    }

    console.log(`Migration complete! Successfully migrated ${totalMigrated} items to SQLite.`);
    
    // Mark as migrated so we never run this again
    await AsyncStorage.setItem('sqlite_migrated_v1', 'true');
  } catch (error) {
    console.error('SQLite Migration failed:', error);
  }
};

/**
 * Get all items of a specific type.
 * Returns an array of parsed objects.
 */
export const getSavedItems = (type: SavedItemType): any[] => {
  if (cloudOnlyMode) return [...cloudItems[type]];
  try {
    // We order by created_at DESC (newest first)
    const result = db.getAllSync<{ data: string }>('SELECT data FROM saved_items WHERE type = ? ORDER BY created_at DESC', [type]);
    const seen = new Set<string>();
    return result.map(row => JSON.parse(row.data)).filter(item => {
      const key = itemRowId(item, type);
      if (seen.has(key)) return false;
      seen.add(key);
      return true;
    });
  } catch (error) {
    console.error(`Failed to get ${type}:`, error);
    return [];
  }
};

/**
 * Check if a specific item exists in a specific list.
 */
export const hasSavedItem = (mediaId: number, type: SavedItemType): boolean => {
  if (cloudOnlyMode) return cloudItems[type].some(item => Number(item?.id ?? item?.media_id) === Number(mediaId));
  try {
    const result = db.getAllSync<{ data: string }>('SELECT data FROM saved_items WHERE type = ? AND media_id = ?', [type, Number(mediaId)]);
    return result.length > 0;
  } catch (error) {
    return false;
  }
};

export type SavedItemsMutation = { type: SavedItemType; action: 'add' | 'remove' | 'clear'; item?: any; mediaId?: number; mediaType?: 'movie' | 'tv' | 'collection' };
let onSavedItemsChangedCallback: ((mutation: SavedItemsMutation) => void) | null = null;
const savedItemsChangeListeners = new Set<(mutation: SavedItemsMutation) => void>();

export const addSavedItemsChangeListener = (callback: (mutation: SavedItemsMutation) => void) => {
  savedItemsChangeListeners.add(callback);
  return () => { savedItemsChangeListeners.delete(callback); };
};

export const setOnSavedItemsChangedListener = (callback: ((mutation: SavedItemsMutation) => void) | null) => {
  onSavedItemsChangedCallback = callback;
};

// Kept for callers using the old name. Library changes now include history and artists.
export const setOnWatchlistChangedListener = setOnSavedItemsChangedListener;

const notifySavedItemsChanged = (mutation: SavedItemsMutation) => {
  notifySavedItemsUiListeners(mutation.type);
  console.log(`[Database:Mutation] notifySavedItemsChanged: type=${mutation.type} action=${mutation.action} id=${mutation.item?.id ?? mutation.mediaId ?? 'none'}`);
  if (onSavedItemsChangedCallback) {
    try {
      onSavedItemsChangedCallback(mutation);
    } catch (e) {
      console.error('Error in onSavedItemsChangedCallback:', e);
    }
  }
  for (const listener of savedItemsChangeListeners) {
    try {
      listener(mutation);
    } catch (e) {
      console.error('Error in saved items change listener:', e);
    }
  }
};

/**
 * Add or update an item in a specific list.
 */
export const addSavedItem = (item: any, type: SavedItemType) => {
  if (!item || item.id === undefined) return;
  const now = Date.now();
  const stampedItem = {
    ...item,
    id: Number(item.id),
    added_at: item.added_at || item.created_at || now,
    created_at: item.created_at || item.added_at || now,
    ...(type === 'history'
      ? { watchedAt: item.watchedAt || item.added_at || item.created_at || now }
      : {}),
  };
  console.log(`[Database] addSavedItem type=${type} id=${stampedItem.id} title="${stampedItem.title || stampedItem.name || 'unnamed'}" (cloudOnlyMode=${cloudOnlyMode})`);
  if (cloudOnlyMode) {
    const rowId = itemRowId(stampedItem, type);
    cloudItems[type] = [stampedItem, ...cloudItems[type].filter(existing => itemRowId(existing, type) !== rowId)];
    notifySavedItemsChanged({ type, action: 'add', item: stampedItem });
    return;
  }
  try {
    const rowId = itemRowId(stampedItem, type);
    db.runSync(
      'INSERT OR REPLACE INTO saved_items (id, media_id, type, data, created_at) VALUES (?, ?, ?, ?, ?)',
      [rowId, Number(stampedItem.id), type, JSON.stringify(stampedItem), stampedItem.created_at]
    );
    notifySavedItemsChanged({ type, action: 'add', item: stampedItem });
  } catch (error) {
    console.error(`Failed to add item to ${type}:`, error);
  }
};

/**
 * Remove an item from a specific list.
 */
export const removeSavedItem = (mediaId: number, type: SavedItemType, mediaType?: 'movie' | 'tv' | 'collection') => {
  console.log(`[Database] removeSavedItem type=${type} mediaId=${mediaId} mediaType=${mediaType || 'any'} (cloudOnlyMode=${cloudOnlyMode})`);
  if (cloudOnlyMode) {
    const removed = cloudItems[type].filter(item =>
      Number(item?.id ?? item?.media_id) === Number(mediaId) &&
      (type === 'artist' || !mediaType || normalizeMediaType(item) === mediaType)
    );
    cloudItems[type] = cloudItems[type].filter(item => !removed.includes(item));
    const resolvedMediaType = type === 'artist' ? undefined : (mediaType || (removed[0] ? normalizeMediaType(removed[0]) : undefined));
    notifySavedItemsChanged({ type, action: 'remove', mediaId, mediaType: resolvedMediaType });
    return;
  }
  try {
    const existing = db.getAllSync<{ id: string; data: string }>('SELECT id, data FROM saved_items WHERE type = ? AND media_id = ?', [type, Number(mediaId)]);
    const removed = existing.filter(row => {
      if (type === 'artist' || !mediaType) return true;
      const item = JSON.parse(row.data);
      return normalizeMediaType(item) === mediaType;
    });
    if (!mediaType && type !== 'artist' && removed[0]) mediaType = normalizeMediaType(JSON.parse(removed[0].data));
    for (const row of removed) db.runSync('DELETE FROM saved_items WHERE id = ?', [row.id]);
    notifySavedItemsChanged({ type, action: 'remove', mediaId, mediaType: type === 'artist' ? undefined : mediaType });
  } catch (error) {
    console.error(`Failed to remove item from ${type}:`, error);
  }
};

/**
 * Clear an entire list.
 */
export const clearSavedItems = (type: SavedItemType, notify = true) => {
  if (cloudOnlyMode) {
    cloudItems[type] = [];
    if (notify) notifySavedItemsChanged({ type, action: 'clear' });
    return;
  }
  try {
    db.runSync('DELETE FROM saved_items WHERE type = ?', [type]);
    if (notify) notifySavedItemsChanged({ type, action: 'clear' });
  } catch (error) {
    console.error(`Failed to clear ${type}:`, error);
  }
};

/**
 * Batch restore saved items across watchlist, artist, and history without freezing the JS thread.
 * Uses a single fast SQLite transaction and bulk deduplication instead of 1,000+ individual disk writes.
 */
export const batchRestoreSavedItems = (itemsByType: {
  watchlist?: any[];
  artist?: any[];
  history?: any[];
}): { restoredCount: number } => {
  let restoredCount = 0;
  const now = Date.now();
  const types: SavedItemType[] = ['watchlist', 'artist', 'history'];

  const processed: Record<SavedItemType, any[]> = {
    watchlist: [],
    artist: [],
    history: [],
  };

  for (const type of types) {
    const list = itemsByType[type];
    if (Array.isArray(list)) {
      for (const raw of list) {
        if (!raw || raw.id === undefined) continue;
        const stamped = {
          ...raw,
          id: Number(raw.id),
          added_at: raw.added_at || raw.created_at || now,
          created_at: raw.created_at || raw.added_at || now,
        };
        processed[type].push(stamped);
        restoredCount++;
      }
    }
  }

  // 1. If in cloudOnlyMode, batch-merge in-memory cloudItems with Map deduplication
  if (cloudOnlyMode) {
    for (const type of types) {
      if (processed[type].length > 0) {
        const existingMap = new Map<string, any>();
        for (const item of cloudItems[type]) {
          existingMap.set(itemRowId(item, type), item);
        }
        for (const item of processed[type]) {
          existingMap.set(itemRowId(item, type), item);
        }
        cloudItems[type] = Array.from(existingMap.values());
      }
    }
  }

  // 2. Always persist into SQLite inside a single fast transaction
  try {
    db.withTransactionSync(() => {
      const stmt = db.prepareSync(
        'INSERT OR REPLACE INTO saved_items (id, media_id, type, data, created_at) VALUES (?, ?, ?, ?, ?)'
      );
      try {
        for (const type of types) {
          for (const item of processed[type]) {
            const rowId = itemRowId(item, type);
            stmt.executeSync([rowId, Number(item.id), type, JSON.stringify(item), item.created_at]);
          }
        }
      } finally {
        stmt.finalizeSync();
      }
    });
  } catch (error) {
    console.error('Failed to batch restore saved items to SQLite:', error);
  }

  // 3. Notify UI listeners once per non-empty type
  for (const type of types) {
    if (processed[type].length > 0) {
      notifySavedItemsUiListeners(type);
    }
  }

  console.log(`[Database] batchRestoreSavedItems: restored ${restoredCount} items across watchlist/artist/history in single transaction (cloudOnlyMode=${cloudOnlyMode})`);
  return { restoredCount };
};

/**
 * Save an AI embedding for a media item.
 */
export const saveAiEmbedding = (mediaId: number, embeddingArray: number[]) => {
  try {
    const stmt = db.prepareSync('INSERT OR REPLACE INTO ai_embeddings (media_id, embedding) VALUES (?, ?)');
    stmt.executeSync([mediaId, JSON.stringify(embeddingArray)]);
    stmt.finalizeSync();
  } catch (error) {
    console.error('Failed to save AI embedding:', error);
  }
};

/**
 * Get all AI embeddings.
 * Returns an array of objects { media_id: number, embedding: number[] }.
 */
export const getAllAiEmbeddings = (): { media_id: number, embedding: number[] }[] => {
  try {
    const result = db.getAllSync<{ media_id: number, embedding: string }>('SELECT media_id, embedding FROM ai_embeddings');
    return result.map(row => ({
      media_id: row.media_id,
      embedding: JSON.parse(row.embedding)
    }));
  } catch (error) {
    console.error('Failed to get AI embeddings:', error);
    return [];
  }
};

export const getAiEmbedding = (mediaId: number): number[] | null => {
  try {
    const result = db.getFirstSync<{ embedding: string }>('SELECT embedding FROM ai_embeddings WHERE media_id = ?', [mediaId]);
    return result ? JSON.parse(result.embedding) : null;
  } catch (error) {
    return null;
  }
};

export const insertAiEmbedding = saveAiEmbedding;

/**
 * Delete embeddings for media that is no longer in the watchlist.
 *
 * `validMediaIds` must be the *complete* current watchlist, because anything
 * missing from it is treated as orphaned. Callers should skip the call when the
 * watchlist is empty: an empty list usually means the cloud snapshot has not
 * arrived yet, not that the user removed everything.
 *
 * Returns the number of rows deleted.
 */
export const pruneAiEmbeddings = (validMediaIds: number[]): number => {
  try {
    const valid = new Set(validMediaIds.map(id => Number(id)));
    if (valid.size === 0) return 0;

    const rows = db.getAllSync<{ media_id: number }>('SELECT media_id FROM ai_embeddings');
    const orphans = rows
      .map(row => Number(row.media_id))
      .filter(mediaId => !valid.has(mediaId));
    if (orphans.length === 0) return 0;

    // Chunked so the statement stays under SQLite's bound-variable limit.
    const deleteChunkSize = 400;
    for (let i = 0; i < orphans.length; i += deleteChunkSize) {
      const chunk = orphans.slice(i, i + deleteChunkSize);
      db.runSync(
        `DELETE FROM ai_embeddings WHERE media_id IN (${chunk.map(() => '?').join(', ')})`,
        chunk
      );
    }

    console.log(`[Database] pruneAiEmbeddings: removed ${orphans.length} orphaned embedding(s)`);
    return orphans.length;
  } catch (error) {
    console.error('Failed to prune AI embeddings:', error);
    return 0;
  }
};

// ==========================================
// USER TASTE EVENTS & FOR-YOU SHELF CACHE
// ==========================================

export interface TasteEventRecord {
  id?: number;
  entity_type: string;
  entity_id: string;
  entity_name?: string | null;
  genres?: string | null;
  keywords?: string | null;
  weight: number;
  timestamp: number;
}

export interface ForYouShelfRecord {
  shelf_id: string;
  title: string;
  subtitle?: string | null;
  items_json: string;
  sort_order: number;
  updated_at: number;
}

export const insertTasteEvent = (event: Omit<TasteEventRecord, 'id'>) => {
  try {
    db.runSync(
      'INSERT INTO user_taste_events (entity_type, entity_id, entity_name, genres, keywords, weight, timestamp) VALUES (?, ?, ?, ?, ?, ?, ?)',
      [
        event.entity_type,
        String(event.entity_id),
        event.entity_name || null,
        event.genres || null,
        event.keywords || null,
        event.weight,
        event.timestamp || Date.now(),
      ]
    );
  } catch (error) {
    console.warn('Failed to insert taste event:', error);
  }
};

export const getRecentTasteEvents = (limit: number = 300, sinceTimestamp?: number): TasteEventRecord[] => {
  try {
    const minTimestamp = sinceTimestamp ?? (Date.now() - 60 * 86400000); // Default to last 60 days
    const rows = db.getAllSync<TasteEventRecord>(
      'SELECT id, entity_type, entity_id, entity_name, genres, keywords, weight, timestamp FROM user_taste_events WHERE timestamp >= ? ORDER BY timestamp DESC LIMIT ?',
      [minTimestamp, limit]
    );
    return rows;
  } catch (error) {
    console.warn('Failed to get recent taste events:', error);
    return [];
  }
};

export const restoreTasteEvents = (events: TasteEventRecord[]) => {
  if (!Array.isArray(events) || events.length === 0) return;
  try {
    const existing = db.getAllSync<{ entity_type: string; entity_id: string; timestamp: number }>(
      'SELECT entity_type, entity_id, timestamp FROM user_taste_events ORDER BY timestamp DESC LIMIT 1000'
    );
    const existingKeys = new Set(existing.map((e) => `${e.entity_type}:${e.entity_id}:${e.timestamp}`));

    db.withTransactionSync(() => {
      const stmt = db.prepareSync(
        'INSERT INTO user_taste_events (entity_type, entity_id, entity_name, genres, keywords, weight, timestamp) VALUES (?, ?, ?, ?, ?, ?, ?)'
      );
      for (const ev of events) {
        if (!ev || !ev.entity_type || !ev.entity_id) continue;
        const key = `${ev.entity_type}:${ev.entity_id}:${ev.timestamp}`;
        if (existingKeys.has(key)) continue;
        existingKeys.add(key);

        stmt.executeSync([
          ev.entity_type,
          String(ev.entity_id),
          ev.entity_name || null,
          ev.genres || null,
          ev.keywords || null,
          Number(ev.weight) || 1.0,
          Number(ev.timestamp) || Date.now(),
        ]);
      }
      stmt.finalizeSync();
    });
  } catch (error) {
    console.warn('Failed to restore taste events:', error);
  }
};

export const pruneOldTasteEvents = (maxAgeDays: number = 60) => {
  try {
    const threshold = Date.now() - (maxAgeDays * 86400000);
    db.runSync('DELETE FROM user_taste_events WHERE timestamp < ?', [threshold]);
  } catch (error) {
    console.warn('Failed to prune old taste events:', error);
  }
};

export const saveForYouShelves = (
  shelves: { shelf_id?: string; shelfId?: string; title: string; subtitle?: string | null; items: any[]; sort_order?: number; sortOrder?: number }[]
) => {
  try {
    const now = Date.now();
    db.withTransactionSync(() => {
      db.runSync('DELETE FROM for_you_cache');
      const stmt = db.prepareSync(
        'INSERT OR REPLACE INTO for_you_cache (shelf_id, title, subtitle, items_json, sort_order, updated_at) VALUES (?, ?, ?, ?, ?, ?)'
      );
      shelves.forEach((s, idx) => {
        const id = s.shelfId || s.shelf_id || `shelf-${idx}`;
        const order = s.sortOrder ?? s.sort_order ?? idx;
        stmt.executeSync([
          id,
          s.title,
          s.subtitle || null,
          JSON.stringify(s.items || []),
          order,
          now,
        ]);
      });
      stmt.finalizeSync();
    });
  } catch (error) {
    console.error('Failed to save for_you_cache:', error);
  }
};

export const getForYouCachedShelves = (): {
  shelfId: string;
  title: string;
  subtitle?: string | null;
  items: any[];
  sortOrder: number;
  updatedAt: number;
}[] => {
  try {
    const rows = db.getAllSync<ForYouShelfRecord>(
      'SELECT shelf_id, title, subtitle, items_json, sort_order, updated_at FROM for_you_cache ORDER BY sort_order ASC'
    );
    return rows.map((r) => ({
      shelfId: r.shelf_id,
      title: r.title,
      subtitle: r.subtitle,
      items: JSON.parse(r.items_json || '[]'),
      sortOrder: r.sort_order,
      updatedAt: r.updated_at,
    }));
  } catch (error) {
    console.error('Failed to get for_you_cache:', error);
    return [];
  }
};

export const getForYouCacheLastUpdated = (): number => {
  try {
    const row = db.getFirstSync<{ max_time: number | null }>(
      'SELECT MAX(updated_at) AS max_time FROM for_you_cache'
    );
    return row?.max_time || 0;
  } catch {
    return 0;
  }
};

export const clearForYouCache = () => {
  try {
    db.runSync('DELETE FROM for_you_cache');
  } catch (error) {
    console.error('Failed to clear for_you_cache:', error);
  }
};

let exploreCacheTableEnsured = false;
let tmdbCacheTableEnsured = false;
let memoryExploreCache: Record<number, { data: any; updatedAt: number }> = {};

const ensureExploreCacheTable = () => {
  if (exploreCacheTableEnsured) return;
  db.execSync(`
    CREATE TABLE IF NOT EXISTS explore_content_cache (
      genre_id INTEGER PRIMARY KEY,
      data_json TEXT NOT NULL,
      updated_at INTEGER NOT NULL
    );
  `);
  exploreCacheTableEnsured = true;
};

const ensureTmdbCacheTable = () => {
  if (tmdbCacheTableEnsured) return;
  db.execSync(`
    CREATE TABLE IF NOT EXISTS tmdb_response_cache (
      cache_key TEXT PRIMARY KEY,
      data_json TEXT NOT NULL,
      updated_at INTEGER NOT NULL
    );
    CREATE INDEX IF NOT EXISTS idx_tmdb_cache_updated ON tmdb_response_cache(updated_at);
  `);
  tmdbCacheTableEnsured = true;
};

export const saveExploreContentCacheSync = (genreId: number, data: any) => {
  try {
    ensureExploreCacheTable();
    const now = Date.now();
    memoryExploreCache[genreId] = { data, updatedAt: now };
    db.runSync(
      'INSERT OR REPLACE INTO explore_content_cache (genre_id, data_json, updated_at) VALUES (?, ?, ?)',
      [genreId, JSON.stringify(data), now]
    );
  } catch (error) {
    console.error('Failed to save explore_content_cache:', error);
  }
};

export const getExploreContentCacheEntrySync = (
  genreId: number = 0
): { data: any; updatedAt: number } | null => {
  try {
    if (memoryExploreCache[genreId]) {
      return memoryExploreCache[genreId];
    }
    ensureExploreCacheTable();
    const row = db.getFirstSync<{ data_json: string; updated_at: number }>(
      'SELECT data_json, updated_at FROM explore_content_cache WHERE genre_id = ?',
      [genreId]
    );
    if (row?.data_json) {
      try {
        const parsed = JSON.parse(row.data_json);
        const entry = { data: parsed, updatedAt: Number(row.updated_at) || 0 };
        memoryExploreCache[genreId] = entry;
        return entry;
      } catch {
        delete memoryExploreCache[genreId];
        db.runSync('DELETE FROM explore_content_cache WHERE genre_id = ?', [genreId]);
        return null;
      }
    }
    return null;
  } catch (error) {
    console.error('Failed to get explore_content_cache:', error);
    return null;
  }
};

export const getExploreContentCacheSync = (genreId: number = 0): any | null => {
  return getExploreContentCacheEntrySync(genreId)?.data ?? null;
};

export const clearExploreCache = () => {
  try {
    memoryExploreCache = {};
    ensureExploreCacheTable();
    db.runSync('DELETE FROM explore_content_cache');
  } catch (error) {
    console.error('Failed to clear explore_content_cache:', error);
  }
};

const MAX_PERSISTENT_TMDB_ENTRIES = 400;
const MAX_PERSISTENT_TMDB_AGE_MS = 1000 * 60 * 60 * 24 * 14; // 14 days
let tmdbCacheWritesSincePrune = 0;

export const getTmdbResponseCacheSync = (
  cacheKey: string
): { data: any; updatedAt: number } | null => {
  try {
    ensureTmdbCacheTable();
    const row = db.getFirstSync<{ data_json: string; updated_at: number }>(
      'SELECT data_json, updated_at FROM tmdb_response_cache WHERE cache_key = ?',
      [cacheKey]
    );
    if (!row?.data_json) return null;
    try {
      const parsed = JSON.parse(row.data_json);
      return { data: parsed, updatedAt: Number(row.updated_at) || 0 };
    } catch {
      db.runSync('DELETE FROM tmdb_response_cache WHERE cache_key = ?', [cacheKey]);
      return null;
    }
  } catch (error) {
    console.warn('Failed to read tmdb_response_cache:', error);
    return null;
  }
};

export const saveTmdbResponseCacheSync = (cacheKey: string, data: any) => {
  if (data === undefined || data === null) return;
  try {
    ensureTmdbCacheTable();
    const now = Date.now();
    db.runSync(
      'INSERT OR REPLACE INTO tmdb_response_cache (cache_key, data_json, updated_at) VALUES (?, ?, ?)',
      [cacheKey, JSON.stringify(data), now]
    );

    tmdbCacheWritesSincePrune++;
    if (tmdbCacheWritesSincePrune >= 20) {
      tmdbCacheWritesSincePrune = 0;
      const cutoff = now - MAX_PERSISTENT_TMDB_AGE_MS;
      db.runSync('DELETE FROM tmdb_response_cache WHERE updated_at < ?', [cutoff]);
      db.runSync(
        `DELETE FROM tmdb_response_cache WHERE cache_key NOT IN (
          SELECT cache_key FROM tmdb_response_cache ORDER BY updated_at DESC LIMIT ?
        )`,
        [MAX_PERSISTENT_TMDB_ENTRIES]
      );
    }
  } catch (error) {
    console.warn('Failed to write tmdb_response_cache:', error);
  }
};

export const clearTmdbResponseCacheSync = (keyPrefix: string = '') => {
  try {
    ensureTmdbCacheTable();
    if (!keyPrefix) {
      db.runSync('DELETE FROM tmdb_response_cache');
    } else {
      const escaped = keyPrefix.replace(/[\\%_]/g, '\\$&');
      db.runSync("DELETE FROM tmdb_response_cache WHERE cache_key LIKE ? ESCAPE '\\'", [`${escaped}%`]);
    }
  } catch (error) {
    console.warn('Failed to clear tmdb_response_cache:', error);
  }
};

export type CompactCastActor = {
  id: number;
  name: string;
  profile_path: string | null;
};

let castCacheTableEnsured = false;
export const ensureCastCacheTable = () => {
  if (castCacheTableEnsured) return;
  try {
    db.execSync(`
      CREATE TABLE IF NOT EXISTS media_cast_cache (
        media_key TEXT PRIMARY KEY,
        media_id INTEGER NOT NULL,
        media_type TEXT NOT NULL,
        cast_json TEXT NOT NULL,
        updated_at INTEGER NOT NULL
      );
      CREATE INDEX IF NOT EXISTS idx_cast_media ON media_cast_cache(media_id, media_type);
    `);
    castCacheTableEnsured = true;
  } catch (e) {
    console.warn('Failed to ensure media_cast_cache table:', e);
  }
};

export const saveMediaCastCacheSync = (
  mediaId: number,
  mediaType: string,
  rawCast: any[]
) => {
  if (!mediaId || !Array.isArray(rawCast) || rawCast.length === 0) return;
  try {
    ensureCastCacheTable();
    const normalizedType = mediaType === 'tv' ? 'tv' : 'movie';
    const mediaKey = `${normalizedType}_${mediaId}`;
    const compact: CompactCastActor[] = rawCast.slice(0, 4).map((c: any) => ({
      id: Number(c.id),
      name: String(c.name || '').trim(),
      profile_path: c.profile_path || null,
    })).filter((c: CompactCastActor) => c.name);

    if (compact.length === 0) return;

    db.runSync(
      'INSERT OR REPLACE INTO media_cast_cache (media_key, media_id, media_type, cast_json, updated_at) VALUES (?, ?, ?, ?, ?)',
      [mediaKey, mediaId, normalizedType, JSON.stringify(compact), Date.now()]
    );
  } catch (error) {
    console.warn('Failed to save media_cast_cache:', error);
  }
};

export const batchSaveMediaCastCacheSync = (
  items: Array<{ mediaId: number; mediaType: string; rawCast: any[] }>
) => {
  if (!items || items.length === 0) return;
  try {
    ensureCastCacheTable();
    const now = Date.now();
    db.withTransactionSync(() => {
      const stmt = db.prepareSync(
        'INSERT OR REPLACE INTO media_cast_cache (media_key, media_id, media_type, cast_json, updated_at) VALUES (?, ?, ?, ?, ?)'
      );
      for (const item of items) {
        if (!item.mediaId || !Array.isArray(item.rawCast) || item.rawCast.length === 0) continue;
        const normalizedType = item.mediaType === 'tv' ? 'tv' : 'movie';
        const mediaKey = `${normalizedType}_${item.mediaId}`;
        const compact: CompactCastActor[] = item.rawCast.slice(0, 4).map((c: any) => ({
          id: Number(c.id),
          name: String(c.name || '').trim(),
          profile_path: c.profile_path || null,
        })).filter((c: CompactCastActor) => c.name);

        if (compact.length > 0) {
          stmt.executeSync([mediaKey, item.mediaId, normalizedType, JSON.stringify(compact), now]);
        }
      }
      stmt.finalizeSync();
    });
  } catch (error) {
    console.warn('Failed to batch save media_cast_cache:', error);
  }
};

export const getAllMediaCastCacheSync = (): Record<string, CompactCastActor[]> => {
  const result: Record<string, CompactCastActor[]> = {};
  try {
    ensureCastCacheTable();
    const rows = db.getAllSync<{ media_key: string; cast_json: string }>(
      'SELECT media_key, cast_json FROM media_cast_cache'
    );
    for (const r of rows) {
      if (r?.media_key && r?.cast_json) {
        try {
          result[r.media_key] = JSON.parse(r.cast_json);
        } catch {}
      }
    }

    // If cache is brand new, scan tmdb_response_cache for existing cast responses to seed immediately
    if (Object.keys(result).length === 0) {
      const tmdbRows = db.getAllSync<{ cache_key: string; data_json: string }>(
        "SELECT cache_key, data_json FROM tmdb_response_cache WHERE cache_key LIKE '/movie/%' OR cache_key LIKE '/tv/%' LIMIT 300"
      );
      const toBatch: Array<{ mediaId: number; mediaType: string; rawCast: any[] }> = [];
      for (const row of tmdbRows) {
        const match = row.cache_key.match(/^\/(movie|tv)\/(\d+)/);
        if (!match) continue;
        try {
          const parsed = JSON.parse(row.data_json);
          const cast = parsed?.credits?.cast || parsed?.cast;
          if (Array.isArray(cast) && cast.length > 0) {
            const mediaType = match[1];
            const mediaId = Number(match[2]);
            const mediaKey = `${mediaType}_${mediaId}`;
            const compact: CompactCastActor[] = cast.slice(0, 4).map((c: any) => ({
              id: Number(c.id),
              name: String(c.name || '').trim(),
              profile_path: c.profile_path || null,
            })).filter((c: CompactCastActor) => c.name);

            if (compact.length > 0) {
              result[mediaKey] = compact;
              toBatch.push({ mediaId, mediaType, rawCast: cast });
            }
          }
        } catch {}
      }
      if (toBatch.length > 0) {
        batchSaveMediaCastCacheSync(toBatch);
      }
    }
  } catch (error) {
    console.warn('Failed to get media_cast_cache:', error);
  }
  return result;
};
