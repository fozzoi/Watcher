import AsyncStorage from '@react-native-async-storage/async-storage';
import axios from 'axios';
import * as Crypto from 'expo-crypto';
import { DeviceEventEmitter } from 'react-native';
import { getSavedItems, addSavedItem, removeSavedItem, clearSavedItems, setCloudOnlyMode, SavedItemsMutation, setOnSavedItemsChangedListener, addSavedItemsChangeListener } from './database';
import {
  AiChatSyncPatch,
  CONVOS_KEY,
  DETAIL_CHATS_KEY,
  DETAIL_VIBES_KEY,
  MAX_DETAIL_CHATS,
  MAX_DETAIL_CHAT_MESSAGE_CHARS,
  MAX_DETAIL_CHAT_MESSAGES,
  MAX_DETAIL_VIBES,
  MEMORY_KEY,
  AI_NAME_KEY,
  compactVibeItems,
  conversationRichnessScore,
  mergeAiConversationLists,
  messageHasRichPayload,
  sanitizeAiConversationsForSync,
  setOnAiChatChangedListener,
} from './chatStorage';
import { GLOBAL_CONFIG, setGlobalConfig } from './tmdb';
import { invalidateApiAuthCache } from './apiAuth';

const AUTH_API_BASE = 'https://watcher-api-rho.vercel.app';

function formatAxiosError(error: any): string {
  if (!error) return 'Unknown error';
  if (error.code === 'ECONNABORTED' || (typeof error.message === 'string' && error.message.toLowerCase().includes('timeout'))) {
    const timeout = error.config?.timeout ? `${error.config.timeout}ms` : 'configured timeout';
    return `Network timeout (${timeout} exceeded contacting server)`;
  }
  if (error.response) {
    const status = error.response.status;
    const serverErr = error.response.data?.error || error.response.data?.message;
    return serverErr ? `Server error (${status}): ${serverErr}` : `HTTP ${status} (${error.response.statusText || 'Error'})`;
  }
  if (error.message === 'Network Error') {
    return 'Network unreachable. Please check your internet connection or server status.';
  }
  if (error.request && !error.response) {
    return `No response from server (${error.code || error.message || 'connection failed'})`;
  }
  return error.message || 'Sync failed';
}

function logSync(tag: string, message: string, meta?: any) {
  const prefix = `[CloudSync:${tag}]`;
  if (meta !== undefined) {
    console.log(`${prefix} ${message}`, meta);
  } else {
    console.log(`${prefix} ${message}`);
  }
}

function warnSync(tag: string, message: string, meta?: any) {
  const prefix = `[CloudSync:${tag}]`;
  if (meta !== undefined) {
    console.warn(`${prefix} ${message}`, meta);
  } else {
    console.warn(`${prefix} ${message}`);
  }
}

function errorSync(tag: string, message: string, meta?: any) {
  const prefix = `[CloudSync:${tag}]`;
  if (meta !== undefined) {
    console.error(`${prefix} ${message}`, meta);
  } else {
    console.error(`${prefix} ${message}`);
  }
}

function sanitizeDetailRecordForSync<T extends Record<string, any>>(
  rawRecord: any,
  kind: 'detailChats' | 'detailVibes',
  maxEntries: number,
): Record<string, T> | undefined {
  if (!rawRecord || typeof rawRecord !== 'object' || Array.isArray(rawRecord)) return undefined;
  const entries: [string, any][] = [];
  for (const [rawKey, entry] of Object.entries(rawRecord as Record<string, any>)) {
    if (!entry || typeof entry !== 'object') continue;
    const mediaId = Number(entry.mediaId ?? entry.id ?? rawKey.split(':')[1]);
    if (!Number.isFinite(mediaId) || mediaId <= 0) continue;
    const mediaType = entry.mediaType === 'tv' || rawKey.startsWith('tv:') ? 'tv' : 'movie';
    const key = `${mediaType}:${mediaId}`;
    const updatedAt = typeof entry.updatedAt === 'number' ? entry.updatedAt : Date.now();
    const clearedAt = typeof entry.clearedAt === 'number' && entry.clearedAt > 0 ? entry.clearedAt : undefined;
    if (kind === 'detailChats') {
      const messages = Array.isArray(entry.messages)
        ? entry.messages.slice(-MAX_DETAIL_CHAT_MESSAGES).map((m: any, i: number) => ({
            id: typeof m?.id === 'string' && m.id ? m.id.slice(0, 64) : `m-${updatedAt}-${i}`,
            role: m?.role === 'assistant' || m?.role === 'model' || m?.role === 'bot' ? 'assistant' : 'user',
            text: String(m?.text || '').slice(0, MAX_DETAIL_CHAT_MESSAGE_CHARS),
            timestamp: typeof m?.timestamp === 'number' ? m.timestamp : updatedAt,
          })).filter((m: any) => m.text.length > 0)
        : [];
      if (messages.length === 0 && !clearedAt) continue;
      entries.push([
        key,
        {
          key,
          mediaId,
          mediaType,
          title: String(entry.title || '').slice(0, 200),
          posterPath: entry.posterPath ? String(entry.posterPath).slice(0, 200) : null,
          updatedAt,
          ...(clearedAt ? { clearedAt } : {}),
          messages,
        },
      ]);
    } else {
      const items = compactVibeItems(entry.items);
      if (items.length === 0 && !clearedAt) continue;
      entries.push([
        key,
        {
          key,
          mediaId,
          mediaType,
          title: String(entry.title || '').slice(0, 200),
          posterPath: entry.posterPath ? String(entry.posterPath).slice(0, 200) : null,
          updatedAt,
          ...(clearedAt ? { clearedAt } : {}),
          items,
        },
      ]);
    }
  }
  entries.sort(([, a], [, b]) => Number(b.updatedAt || 0) - Number(a.updatedAt || 0));
  return Object.fromEntries(entries.slice(0, maxEntries)) as Record<string, T>;
}

function mergeRecordByUpdatedAt(
  localMap: Record<string, any> | undefined,
  remoteMap: Record<string, any> | undefined,
  maxEntries: number,
) {
  const merged = new Map<string, any>();
  for (const [k, v] of Object.entries(localMap || {})) {
    if (v) merged.set(k, v);
  }
  for (const [k, v] of Object.entries(remoteMap || {})) {
    if (!v) continue;
    const prev = merged.get(k);
    if (!prev || Number(v.updatedAt || 0) >= Number(prev.updatedAt || 0)) {
      merged.set(k, v);
    }
  }
  return Object.fromEntries(
    Array.from(merged.entries())
      .sort(([, a], [, b]) => Number(b?.updatedAt || 0) - Number(a?.updatedAt || 0))
      .slice(0, maxEntries),
  );
}

function mergeAiChatPatches(prev: any, next: any) {
  const prevObj = prev && typeof prev === 'object' ? prev : {};
  const nextObj = next && typeof next === 'object' ? next : {};
  const result: Record<string, any> = { ...prevObj };

  if (Array.isArray(nextObj.conversations)) {
    result.conversations = mergeAiConversationLists(prevObj.conversations || [], nextObj.conversations).merged;
  }
  if (typeof nextObj.userMemory === 'string') result.userMemory = nextObj.userMemory;
  if (typeof nextObj.aiName === 'string') result.aiName = nextObj.aiName;
  if (nextObj.detailChats && typeof nextObj.detailChats === 'object') {
    result.detailChats = mergeRecordByUpdatedAt(prevObj.detailChats, nextObj.detailChats, MAX_DETAIL_CHATS);
  }
  if (nextObj.detailVibes && typeof nextObj.detailVibes === 'object') {
    result.detailVibes = mergeRecordByUpdatedAt(prevObj.detailVibes, nextObj.detailVibes, MAX_DETAIL_VIBES);
  }
  return result;
}

export function sanitizeAiChatForSync(chatData: any) {
  if (!chatData || typeof chatData !== 'object') return undefined;
  const out: Record<string, any> = {};
  if (Array.isArray(chatData.conversations)) {
    out.conversations = sanitizeAiConversationsForSync(chatData.conversations);
  }
  if (typeof chatData.userMemory === 'string') {
    out.userMemory = chatData.userMemory.slice(0, 8000);
  }
  if (typeof chatData.aiName === 'string') {
    out.aiName = chatData.aiName.slice(0, 50) || 'Cine';
  }
  const detailChats = sanitizeDetailRecordForSync(chatData.detailChats, 'detailChats', MAX_DETAIL_CHATS);
  if (detailChats !== undefined) out.detailChats = detailChats;
  const detailVibes = sanitizeDetailRecordForSync(chatData.detailVibes, 'detailVibes', MAX_DETAIL_VIBES);
  if (detailVibes !== undefined) out.detailVibes = detailVibes;
  return Object.keys(out).length > 0 ? out : undefined;
}

const queuedAiRepairSignatures = new Set<string>();

function queueAiRepairIfNeeded(repairedConversations: any[]) {
  if (!Array.isArray(repairedConversations) || repairedConversations.length === 0) return;
  if (applyingRemoteChanges || cloudMutationQueuePaused) return;
  const unsent = repairedConversations.filter((c) => {
    const sig = `${c.id}:${Number(c.updatedAt || 0)}:${conversationRichnessScore(c)}`;
    if (queuedAiRepairSignatures.has(sig)) return false;
    queuedAiRepairSignatures.add(sig);
    return true;
  });
  if (unsent.length > 0) {
    queueCloudValue('aiChatData', { conversations: unsent });
  }
}

async function applyIncomingAiChatData(
  incoming: any,
  { resetIfNull = false } = {},
): Promise<{ repairedConversations: any[] }> {
  if (incoming === null) {
    if (resetIfNull) {
      await AsyncStorage.setItem(CONVOS_KEY, JSON.stringify([]));
      await AsyncStorage.setItem(MEMORY_KEY, '');
      await AsyncStorage.setItem(AI_NAME_KEY, 'Cine');
      await AsyncStorage.setItem(DETAIL_CHATS_KEY, JSON.stringify({}));
      await AsyncStorage.setItem(DETAIL_VIBES_KEY, JSON.stringify({}));
      DeviceEventEmitter.emit('watcher_ai_chat_synced', { reset: true });
    }
    return { repairedConversations: [] };
  }
  if (!incoming || typeof incoming !== 'object') return { repairedConversations: [] };

  let repairedConversations: any[] = [];
  if (Array.isArray(incoming.conversations)) {
    const localConvos = await readJsonStorage<any[]>(CONVOS_KEY, []);
    const { merged, repaired } = mergeAiConversationLists(localConvos, incoming.conversations);
    repairedConversations = repaired;
    await AsyncStorage.setItem(CONVOS_KEY, JSON.stringify(merged));
  }
  if (typeof incoming.userMemory === 'string') {
    await AsyncStorage.setItem(MEMORY_KEY, incoming.userMemory);
  }
  if (typeof incoming.aiName === 'string' && incoming.aiName.trim()) {
    await AsyncStorage.setItem(AI_NAME_KEY, incoming.aiName.trim());
  }
  if (incoming.detailChats && typeof incoming.detailChats === 'object') {
    const localChats = await readJsonStorage<Record<string, any>>(DETAIL_CHATS_KEY, {});
    const mergedChats = mergeRecordByUpdatedAt(
      localChats,
      sanitizeDetailRecordForSync(incoming.detailChats, 'detailChats', MAX_DETAIL_CHATS),
      MAX_DETAIL_CHATS,
    );
    await AsyncStorage.setItem(DETAIL_CHATS_KEY, JSON.stringify(mergedChats));
  }
  if (incoming.detailVibes && typeof incoming.detailVibes === 'object') {
    const localVibes = await readJsonStorage<Record<string, any>>(DETAIL_VIBES_KEY, {});
    const mergedVibes = mergeRecordByUpdatedAt(
      localVibes,
      sanitizeDetailRecordForSync(incoming.detailVibes, 'detailVibes', MAX_DETAIL_VIBES),
      MAX_DETAIL_VIBES,
    );
    await AsyncStorage.setItem(DETAIL_VIBES_KEY, JSON.stringify(mergedVibes));
  }
  DeviceEventEmitter.emit('watcher_ai_chat_synced', incoming);
  return { repairedConversations };
}

let applyingRemoteChanges = false;
let cloudMutationQueuePaused = false;
let cloudSyncAutoFlushPaused = false;
let outboxLock: Promise<unknown> = Promise.resolve();
let inFlightFlushPromise: Promise<FlushResult> | null = null;
let inFlightPollPromise: Promise<PollResult> | null = null;
let inFlightOperationId: string | null = null;
let initialMergeInFlight = false;
let retryDelay = 1000;
let retryAfter = 0;
let pollRetryDelay = 5000;
let pollRetryAfter = 0;
let lastPollAt = 0;
let lastFlushedSnapshotMergeTime = 0;

/**
 * Cached sign-in state. Every read/write of `cloud_auth_user` happens in this
 * file, so once the boot-time session check has resolved we can answer
 * "is this device signed in?" without touching storage on every local library
 * edit, and bail out of cloud work before any network I/O.
 * `undefined` = not resolved yet, `null` = signed out, object = signed in.
 */
let cachedAuthUser: MobileUserProfile | null | undefined;

async function getKnownAuthUser(): Promise<MobileUserProfile | null> {
  if (cachedAuthUser !== undefined) return cachedAuthUser;
  return cloudSync.getAuthUser();
}

const outboxKey = (userId: string) => `cloud_sync_outbox_v1:${userId}`;
const outboxWarningKey = (userId: string) => `cloud_sync_outbox_warning_v1:${userId}`;
const snapshotCacheKey = (userId: string) => `cloud_library_snapshot_v1:${userId}`;
const revisionRepairKey = (userId: string) => `cloud_sync_revision_repaired_v1:${userId}`;
const aiRichResyncKey = (userId: string) => `cloud_sync_ai_rich_resync_v1:${userId}`;
const MAX_OUTBOX_OPERATIONS = 5000;
const MAX_OUTBOX_AGE_MS = 90 * 24 * 60 * 60 * 1000;
// Keep a lightweight revision/delta check running while the app is active.
// 60s is frequent enough for "another device changed something" and keeps the
// sync endpoint's read budget comfortable on a device left open all day.
export const CLOUD_SYNC_WATCHLIST_POLL_INTERVAL_MS = 60 * 1000;

export function setCloudSyncAutoFlushPaused(paused: boolean) {
  cloudSyncAutoFlushPaused = paused;
}

type FlushResult = { flushed: boolean; remaining: number; error?: string };
type PollResult = { ok: boolean; updated?: boolean; error?: string };

function compactPendingOperations(outbox: any[], protectedOperationId: string | null): any[] {
  const compacted: Array<{ operation: any; listType?: string; epoch?: number; active: boolean; protected: boolean }> = [];
  const epochs: Record<string, number> = {};
  const latestByKey = new Map<string, number>();
  const listTypes = ['watchlist', 'history', 'favoriteArtists', 'savedCollections'];

  for (const operation of outbox) {
    const type = operation?.type;
    const protectedOperation = operation?.operationId === protectedOperationId;
    if (!listTypes.includes(type) || protectedOperation) {
      compacted.push({ operation, active: true, protected: protectedOperation });
      continue;
    }

    const epoch = epochs[type] || 0;
    if (operation.action === 'clear') {
      epochs[type] = epoch + 1;
      compacted.push({ operation, listType: type, epoch: epoch + 1, active: true, protected: false });
      continue;
    }
    if (operation.action !== 'add' && operation.action !== 'remove') {
      compacted.push({ operation, listType: type, epoch, active: true, protected: false });
      continue;
    }

    const item = operation.item;
    const id = operation.action === 'remove' ? operation.mediaId : (item?.id ?? item?.media_id);
    if (id === undefined || id === null) {
      compacted.push({ operation, listType: type, epoch, active: true, protected: false });
      continue;
    }
    const mediaType = type === 'watchlist' || type === 'history'
      ? (operation.mediaType || (item ? (item.media_type || (item.first_air_date && !item.release_date ? 'tv' : 'movie')) : ''))
      : '';
    const key = `${type}:${epoch}:${mediaType}:${String(id)}`;
    const previousIndex = latestByKey.get(key);
    if (previousIndex !== undefined) compacted[previousIndex].active = false;
    latestByKey.set(key, compacted.length);
    compacted.push({ operation, listType: type, epoch, active: true, protected: false });
  }

  return compacted
    .filter((entry) => entry.protected || !entry.listType || (entry.active && entry.epoch === (epochs[entry.listType] || 0)))
    .map((entry) => entry.operation);
}

async function updateOutboxWarning(userId: string, outbox: any[]) {
  try {
    const oldestTimestamp = outbox.reduce((oldest, operation) => {
      const timestamp = Number(operation?.clientTimestamp || operation?.createdAt || 0);
      return timestamp > 0 && (oldest === 0 || timestamp < oldest) ? timestamp : oldest;
    }, 0);
    const ageDays = oldestTimestamp ? Math.floor((Date.now() - oldestTimestamp) / 86400000) : 0;
    const warnings: string[] = [];
    if (outbox.length > MAX_OUTBOX_OPERATIONS) {
      warnings.push(`${outbox.length} pending edits (limit ${MAX_OUTBOX_OPERATIONS})`);
    }
    if (oldestTimestamp && Date.now() - oldestTimestamp >= MAX_OUTBOX_AGE_MS) {
      warnings.push(`oldest edit is ${ageDays} days old`);
    }
    const warning = warnings.length
      ? `Cloud sync has ${warnings.join(' and ')}. Your local library is preserved; connect and sync to clear the backlog.`
      : null;
    const key = outboxWarningKey(userId);
    const previous = await AsyncStorage.getItem(key);
    if (warning === previous) return;
    if (warning) await AsyncStorage.setItem(key, warning);
    else await AsyncStorage.removeItem(key);
    DeviceEventEmitter.emit('watcher_cloud_sync_warning', warning);
  } catch (error) {
    console.warn('[CloudSync:Outbox] Could not update pending-edit warning:', error);
  }
}

function withOutboxLock<T>(fn: () => Promise<T>): Promise<T> {
  const run = outboxLock.then(fn, fn);
  outboxLock = run.catch(() => undefined);
  return run;
}

async function readOutboxRaw(userId: string): Promise<any[]> {
  try {
    const raw = await AsyncStorage.getItem(outboxKey(userId));
    const parsed = raw ? JSON.parse(raw) : [];
    return Array.isArray(parsed) ? parsed : [];
  } catch {
    return [];
  }
}

async function writeOutboxRaw(userId: string, outbox: any[]): Promise<void> {
  const compacted = compactPendingOperations(outbox, inFlightOperationId);
  await AsyncStorage.setItem(outboxKey(userId), JSON.stringify(compacted));
  await updateOutboxWarning(userId, compacted);
}

function mergeWatchProgressMaps(localProg: Record<string, any>, remoteProg: Record<string, any>) {
  const merged = { ...(localProg || {}) };
  for (const [k, v] of Object.entries(remoteProg || {})) {
    if (!v || typeof v !== 'object') continue;
    const localVal = merged[k];
    const rTime = Number((v as any).updatedAt || (v as any).timestamp || 0);
    const lTime = Number(localVal?.updatedAt || localVal?.timestamp || 0);
    if (!localVal || rTime >= lTime) {
      merged[k] = v;
    }
  }
  return merged;
}

function removeWatchProgressEntries(localProg: Record<string, any>, mediaId: number) {
  const next = { ...(localProg || {}) };
  const targetId = Number(mediaId);
  const idPrefix = String(targetId);
  for (const [key, val] of Object.entries(next)) {
    if (
      key === idPrefix ||
      key.startsWith(`movie:${idPrefix}`) ||
      key.startsWith(`tv:${idPrefix}:`) ||
      Number((val as any)?.tmdbId) === targetId
    ) {
      delete next[key];
    }
  }
  return next;
}

async function writeSnapshotCache(library: any, userId?: string) {
  const owner = userId ? { userId } : await cloudSync.getAuthUser();
  if (!owner?.userId) return;
  const snapshot = {
    watchlist: Array.isArray(library?.watchlist) ? library.watchlist : [],
    history: Array.isArray(library?.history) ? library.history : [],
    favoriteArtists: Array.isArray(library?.favoriteArtists) ? library.favoriteArtists : [],
    preferences: library?.preferences && typeof library.preferences === 'object' ? library.preferences : {},
  };
  await AsyncStorage.setItem(snapshotCacheKey(owner.userId), JSON.stringify(snapshot));
}

async function persistCurrentSnapshotCache(userId?: string) {
  try {
    await writeSnapshotCache({
      watchlist: getSavedItems('watchlist'),
      history: getSavedItems('history'),
      favoriteArtists: getSavedItems('artist'),
      preferences: { nsfwFilterEnabled: GLOBAL_CONFIG.nsfwFilterEnabled },
    }, userId);
  } catch (error) {
    console.warn('Could not persist snapshot cache:', error);
  }
}

async function applyNsfwPreference(value: unknown) {
  if (typeof value !== 'boolean') return;
  await AsyncStorage.setItem('settings_nsfw', JSON.stringify(value));
  setGlobalConfig('nsfwFilterEnabled', value);
  DeviceEventEmitter.emit('watcher_nsfw_setting_changed', value);
}

async function readSnapshotCache(userId: string): Promise<any | null> {
  try {
    const raw = await AsyncStorage.getItem(snapshotCacheKey(userId));
    const cached = raw ? JSON.parse(raw) : null;
    if (!cached || !Array.isArray(cached.watchlist) || !Array.isArray(cached.history) || !Array.isArray(cached.favoriteArtists)) return null;
    return cached;
  } catch { return null; }
}

async function handleExpiredSession() {
  const user = await cloudSync.getAuthUser();
  // Restore in-memory cloud library to SQLite first so nothing is lost locally.
  setCloudOnlyMode(false);
  if (user?.userId) {
    await AsyncStorage.setItem('cloud_local_library_owner', user.userId);
  }
  await Promise.all([
    AsyncStorage.removeItem('cloud_auth_token'),
    AsyncStorage.removeItem('cloud_auth_user'),
    AsyncStorage.removeItem('last_cloud_sync_time'),
  ]);
  cachedAuthUser = null;
  retryAfter = 0;
  retryDelay = 1000;
  pollRetryAfter = 0;
  pollRetryDelay = 5000;
  invalidateApiAuthCache();
  DeviceEventEmitter.emit('watcher_cloud_auth_changed', null);
}

async function prepareLocalLibraryForAccount(userId: string) {
  const owner = await AsyncStorage.getItem('cloud_local_library_owner');
  if (owner && owner !== userId) {
    applyingRemoteChanges = true;
    try {
      setCloudOnlyMode(false);
      clearSavedItems('watchlist', false);
      clearSavedItems('history', false);
      clearSavedItems('artist', false);
      for (const key of [
        'savedCollections',
        '@watch_progress',
        'watch_progress_v1',
        CONVOS_KEY,
        MEMORY_KEY,
        AI_NAME_KEY,
        DETAIL_CHATS_KEY,
        DETAIL_VIBES_KEY,
      ]) {
        await AsyncStorage.removeItem(key);
      }
      await AsyncStorage.removeItem('cloud_sync_revision');
    } finally { applyingRemoteChanges = false; }
  }
  await AsyncStorage.setItem('cloud_local_library_owner', userId);
}

function compactMediaItemForSync(raw: any, opType?: string) {
  if (!raw || typeof raw !== 'object') return raw;
  const id = Number(raw.id ?? raw.media_id);
  if (!Number.isFinite(id) || id <= 0) return raw;
  const isArtist =
    opType === 'favoriteArtists' ||
    opType === 'artist' ||
    raw.media_type === 'person' ||
    raw.profile_path !== undefined ||
    raw.known_for_department !== undefined;
  if (isArtist) {
    return {
      id,
      media_type: 'person',
      name: String(raw.name || raw.title || '').slice(0, 300),
      title: String(raw.title || raw.name || '').slice(0, 300),
      profile_path: raw.profile_path ? String(raw.profile_path).slice(0, 200) : null,
      poster_path: raw.poster_path ? String(raw.poster_path).slice(0, 200) : null,
      known_for_department: raw.known_for_department ? String(raw.known_for_department).slice(0, 80) : undefined,
      popularity: typeof raw.popularity === 'number' ? Number(raw.popularity.toFixed(1)) : undefined,
      added_at: raw.added_at || raw.created_at || Date.now(),
      created_at: raw.created_at || raw.added_at || Date.now(),
    };
  }
  const fallbackType = raw.first_air_date && !raw.release_date ? 'tv' : 'movie';
  return {
    id,
    media_type: raw.media_type || fallbackType,
    title: String(raw.title || raw.name || '').slice(0, 300),
    name: String(raw.name || raw.title || '').slice(0, 300),
    poster_path: raw.poster_path ? String(raw.poster_path).slice(0, 200) : null,
    backdrop_path: raw.backdrop_path ? String(raw.backdrop_path).slice(0, 200) : null,
    release_date: raw.release_date ? String(raw.release_date).slice(0, 30) : null,
    first_air_date: raw.first_air_date ? String(raw.first_air_date).slice(0, 30) : null,
    vote_average: typeof raw.vote_average === 'number' ? Number(raw.vote_average.toFixed(1)) : null,
    genre_ids: Array.isArray(raw.genre_ids) ? raw.genre_ids.slice(0, 10).map(Number).filter(Number.isFinite) : [],
    overview: raw.overview ? String(raw.overview).slice(0, 600) : '',
    runtime: typeof raw.runtime === 'number' ? raw.runtime : null,
    added_at: raw.added_at || raw.created_at || Date.now(),
    created_at: raw.created_at || raw.added_at || Date.now(),
    watchedAt: typeof raw.watchedAt === 'number' ? raw.watchedAt : undefined,
    statusUpdatedAt: typeof raw.statusUpdatedAt === 'number' ? raw.statusUpdatedAt : undefined,
  };
}

async function enqueueCloudOperation(operation: any): Promise<void> {
  try {
    const user = await getKnownAuthUser();
    if (!user) {
      console.warn(`[CloudSync:Outbox] Cannot queue mutation (${operation?.type}:${operation?.action}): User is NOT signed in. Items will sync when signed in.`);
      return;
    }
    await withOutboxLock(async () => {
      const outbox = await readOutboxRaw(user.userId);
      const nextOp = { ...operation, operationId: Crypto.randomUUID(), clientTimestamp: Date.now() };
      if (nextOp.item && typeof nextOp.item === 'object') {
        nextOp.item = compactMediaItemForSync(nextOp.item, nextOp.type);
      }

      // Coalesce pending non-in-flight librarySnapshotMerge so multiple restores/merges don't queue multiple full payloads
      if (nextOp.type === 'librarySnapshotMerge') {
        const idx = outbox.findIndex(
          (op: any) =>
            op &&
            op.type === 'librarySnapshotMerge' &&
            op.operationId !== inFlightOperationId
        );
        if (idx >= 0) {
          outbox[idx] = nextOp;
          await writeOutboxRaw(user.userId, outbox);
          await persistCurrentSnapshotCache(user.userId);
          console.log(`[CloudSync:Outbox] Replaced pending librarySnapshotMerge for user ${user.userId}. Outbox count: ${outbox.length}`);
          return;
        }
      }

      // Coalesce pending non-in-flight watchProgress/preferences set operations so
      // playback ticks never flood the outbox or hit server rate limits.
      if (nextOp.action === 'set' && (nextOp.type === 'watchProgress' || nextOp.type === 'preferences' || nextOp.type === 'aiChatData')) {
        const idx = outbox.findIndex(
          (op: any) =>
            op &&
            op.type === nextOp.type &&
            op.action === 'set' &&
            op.operationId !== inFlightOperationId
        );
        if (idx >= 0) {
          const prev = outbox[idx];
          const mergedValue = nextOp.type === 'watchProgress'
            ? mergeWatchProgressMaps(prev.value || {}, nextOp.value || {})
            : nextOp.type === 'aiChatData'
              ? mergeAiChatPatches(prev.value || {}, nextOp.value || {})
              : { ...(prev.value || {}), ...(nextOp.value || {}) };
          outbox[idx] = {
            ...nextOp,
            value: mergedValue,
          };
          await writeOutboxRaw(user.userId, outbox);
          await persistCurrentSnapshotCache(user.userId);
          console.log(`[CloudSync:Outbox] Coalesced ${nextOp.type}:set for user ${user.userId}. Outbox count: ${outbox.length}`);
          return;
        }
      }

      outbox.push(nextOp);
      await writeOutboxRaw(user.userId, outbox);
      await persistCurrentSnapshotCache(user.userId);
      console.log(`[CloudSync:Outbox] Queued ${nextOp.type}:${nextOp.action} id=${nextOp.mediaId ?? nextOp.item?.id ?? 'none'} opId=${nextOp.operationId} for user ${user.userId}. Outbox count: ${outbox.length}`);
    });
    if (!cloudSyncAutoFlushPaused) void flushCloudOutbox();
  } catch (error: any) {
    console.warn('[CloudSync:Outbox] Could not queue cloud edit:', error?.message);
  }
}

export async function flushCloudOutbox(options?: { ignoreBackoff?: boolean }): Promise<FlushResult> {
  if (inFlightFlushPromise) {
    return inFlightFlushPromise;
  }
  const ignoreBackoff = options?.ignoreBackoff === true;
  if (!ignoreBackoff && Date.now() < retryAfter) {
    const user = await cloudSync.getAuthUser();
    const remaining = user ? (await readOutboxRaw(user.userId)).length : 0;
    logSync('Outbox', `Backoff active (${Math.max(0, retryAfter - Date.now())}ms remaining), skipping flush`);
    return { flushed: remaining === 0, remaining };
  }

  const run = async (): Promise<FlushResult> => {
    const [user, token] = await Promise.all([cloudSync.getAuthUser(), cloudSync.getAuthToken()]);
    if (!user || !token) {
      warnSync('Outbox', 'Cannot flush: user not signed in');
      return { flushed: false, remaining: 0, error: 'Not signed in' };
    }

    let lastError: string | undefined;
    try {
      while (true) {
        if (cloudSyncAutoFlushPaused) {
          const remaining = await withOutboxLock(async () => (await readOutboxRaw(user.userId)).length);
          return { flushed: remaining === 0, remaining };
        }

        const operation = await withOutboxLock(async () => {
          const outbox = await readOutboxRaw(user.userId);
          let modified = false;
          const sanitizedOutbox: any[] = [];
          for (const op of outbox) {
            if (!op || !op.type || op.type === 'tasteTelemetry') {
              modified = true;
              continue;
            }
            // Auto-compact any oversized pending snapshot merges (e.g. from restored backups)
            if (op.type === 'librarySnapshotMerge' && op.value?.aiChatData) {
              const beforeLen = JSON.stringify(op.value.aiChatData).length;
              const compacted = sanitizeAiChatForSync(op.value.aiChatData);
              const afterLen = JSON.stringify(compacted).length;
              if (afterLen < beforeLen) {
                op.value.aiChatData = compacted;
                logSync('Outbox', `Auto-compacted oversized snapshot merge ${op.operationId} (chat data: ${(beforeLen / 1024).toFixed(1)} KB -> ${(afterLen / 1024).toFixed(1)} KB)`);
                modified = true;
              }
            }
            sanitizedOutbox.push(op);
          }

          // Prioritize granular item mutations (watchlist, history, artists, progress, preferences)
          // ahead of heavy library snapshot merges so single-item adds/removals upload immediately!
          sanitizedOutbox.sort((a, b) => {
            const aIsSnapshot = a.type === 'librarySnapshotMerge';
            const bIsSnapshot = b.type === 'librarySnapshotMerge';
            if (aIsSnapshot && !bIsSnapshot) return 1;
            if (!aIsSnapshot && bIsSnapshot) return -1;
            return (a.clientTimestamp || 0) - (b.clientTimestamp || 0);
          });

          if (modified) {
            await writeOutboxRaw(user.userId, sanitizedOutbox);
          }
          return sanitizedOutbox[0] || null;
        });

        if (!operation) {
          retryAfter = 0;
          retryDelay = 1000;
          return { flushed: true, remaining: 0 };
        }

        inFlightOperationId = operation.operationId;
        const opStart = Date.now();
        try {
          if (operation.item && typeof operation.item === 'object') {
            operation.item = compactMediaItemForSync(operation.item, operation.type);
          }
          const isSnapshotMerge = operation.type === 'librarySnapshotMerge' && operation.action === 'merge';
          const requestBody = isSnapshotMerge
            ? { ...(operation.value || {}), mode: 'merge' }
            : { action: 'mutate', mutation: operation };
          // API mutations can take >20s during observed Mongo latency; keep
          // the idempotent operation in flight long enough to receive its ack.
          const timeout = 45000;
          const bodySizeKb = (JSON.stringify(requestBody).length / 1024).toFixed(1);
          logSync('Outbox', `Flushing op type=${operation.type} action=${operation.action} mediaId=${operation.mediaId ?? operation.item?.id ?? 'none'} opId=${operation.operationId} (~${bodySizeKb} KB, timeout ${timeout}ms)...`);

          const response = await axios.post(`${AUTH_API_BASE}/api/sync`, requestBody, {
            headers: { Authorization: `Bearer ${token}` },
            timeout,
          });

          logSync('Outbox', `SUCCESS opId=${operation.operationId} in ${Date.now() - opStart}ms: status=${response.data?.status} rev=${response.data?.revision ?? '?'}`);

          await withOutboxLock(async () => {
            const current = await readOutboxRaw(user.userId);
            const next = current.filter((op: any) => op?.operationId !== operation.operationId);
            await writeOutboxRaw(user.userId, next);
          });

          if (isSnapshotMerge) {
            lastFlushedSnapshotMergeTime = Date.now();
            if (response.data?.revision) {
              await AsyncStorage.setItem('cloud_sync_revision', String(response.data.revision));
            }
            if (response.data?.library) {
              await applyCloudLibrary(response.data.library, Number(response.data.revision || 0));
            }
          }

          // Keep the last applied revision unchanged. This mutation's revision may
          // follow edits from another device, and jumping to it would skip those
          // deltas (including server side effects such as history removing watchlist items).

          retryAfter = 0;
          retryDelay = 1000;
        } catch (error: any) {
          const status = error?.response?.status;
          const elapsed = Date.now() - opStart;
          const formattedErr = formatAxiosError(error);

          if (status === 400) {
            warnSync('Outbox', `Dropping invalid mutation (${status}) after ${elapsed}ms: ${formattedErr}`, { type: operation?.type, data: error?.response?.data });
            await withOutboxLock(async () => {
              const current = await readOutboxRaw(user.userId);
              const next = current.filter((op: any) => op?.operationId !== operation.operationId);
              await writeOutboxRaw(user.userId, next);
            });
            continue;
          }
          if (status === 401) {
            warnSync('Outbox', `Session expired (401) after ${elapsed}ms; handling sign out`);
            await handleExpiredSession();
            return { flushed: false, remaining: 0, error: 'Session expired. Please sign in again.' };
          }

          const failCount = (operation.failures || 0) + 1;
          await withOutboxLock(async () => {
            const current = await readOutboxRaw(user.userId);
            const target = current.find((op: any) => op?.operationId === operation.operationId);
            if (target) target.failures = failCount;
            await writeOutboxRaw(user.userId, current);
          });

          const retryAfterSeconds = Number(error?.response?.headers?.['retry-after']);
          const retryInMs = status === 429 && Number.isFinite(retryAfterSeconds) && retryAfterSeconds > 0
            ? Math.max(5000, retryAfterSeconds * 1000)
            : Math.max(5000, retryDelay);
          retryAfter = Date.now() + retryInMs;
          retryDelay = Math.min(30000, Math.max(retryDelay * 2, retryInMs));
          lastError = formattedErr;
          warnSync('Outbox', `Failed to flush edit after ${elapsed}ms (attempt ${failCount}; keeping it queued, retry in ${retryInMs / 1000}s): ${formattedErr}`, {
            status,
            code: error?.code,
            details: error?.response?.data,
          });
          const remaining = await withOutboxLock(async () => (await readOutboxRaw(user.userId)).length);
          return { flushed: false, remaining, error: lastError };
        } finally {
          inFlightOperationId = null;
        }
      }
    } finally {
      inFlightOperationId = null;
      await persistCurrentSnapshotCache(user.userId);
    }
  };

  const runPromise = run();
  inFlightFlushPromise = runPromise;
  try {
    return await runPromise;
  } finally {
    if (inFlightFlushPromise === runPromise) inFlightFlushPromise = null;
  }
}

const apiType = (type: SavedItemsMutation['type']) => type === 'artist' ? 'favoriteArtists' : type;

export const queueCloudMutation = (mutation: SavedItemsMutation) => {
  console.log(`[CloudSync:Queue] queueCloudMutation: type=${mutation.type} action=${mutation.action} id=${mutation.item?.id ?? mutation.mediaId ?? 'none'} (applyingRemoteChanges=${applyingRemoteChanges}, paused=${cloudMutationQueuePaused})`);
  if (applyingRemoteChanges || cloudMutationQueuePaused) {
    console.log(`[CloudSync:Queue] Mutation skipped (applyingRemoteChanges=${applyingRemoteChanges}, paused=${cloudMutationQueuePaused})`);
    return;
  }
  void enqueueCloudOperation({ ...mutation, type: apiType(mutation.type) });
};

export async function withCloudMutationQueuePaused<T>(fn: () => Promise<T> | T): Promise<T> {
  const wasPaused = cloudMutationQueuePaused;
  cloudMutationQueuePaused = true;
  try {
    return await fn();
  } finally {
    cloudMutationQueuePaused = wasPaused;
  }
}

async function readJsonStorage<T>(key: string, fallback: T): Promise<T> {
  try {
    const raw = await AsyncStorage.getItem(key);
    return raw ? JSON.parse(raw) as T : fallback;
  } catch {
    return fallback;
  }
}

/** Persist a full-library merge as one durable outbox operation for backup restore. */
export async function queueCloudLibrarySnapshotMerge(): Promise<FlushResult> {
  const user = await cloudSync.getAuthUser();
  if (!user) return { flushed: true, remaining: 0 };

  const [watchProgress, savedCollections, nsfwFilter, conversations, userMemory, aiName, detailChats, detailVibes] = await Promise.all([
    readJsonStorage<Record<string, any>>('@watch_progress', await readJsonStorage('watch_progress_v1', {})),
    readJsonStorage<any[]>('savedCollections', []),
    readJsonStorage<boolean>('settings_nsfw', GLOBAL_CONFIG.nsfwFilterEnabled),
    readJsonStorage<any[]>(CONVOS_KEY, []),
    AsyncStorage.getItem(MEMORY_KEY),
    AsyncStorage.getItem(AI_NAME_KEY),
    readJsonStorage<Record<string, any>>(DETAIL_CHATS_KEY, {}),
    readJsonStorage<Record<string, any>>(DETAIL_VIBES_KEY, {}),
  ]);
  const payload = {
    watchlist: getSavedItems('watchlist'),
    history: getSavedItems('history'),
    favoriteArtists: getSavedItems('artist'),
    savedCollections: Array.isArray(savedCollections) ? savedCollections : [],
    watchProgress: watchProgress && typeof watchProgress === 'object' ? watchProgress : {},
    preferences: { nsfwFilterEnabled: typeof nsfwFilter === 'boolean' ? nsfwFilter : GLOBAL_CONFIG.nsfwFilterEnabled },
    aiChatData: sanitizeAiChatForSync({
      conversations: Array.isArray(conversations) ? conversations : [],
      userMemory: userMemory || '',
      aiName: aiName || 'Cine',
      detailChats,
      detailVibes,
    }),
    baseRevision: Number((await AsyncStorage.getItem('cloud_sync_revision')) || 0),
  };

  await enqueueCloudOperation({ type: 'librarySnapshotMerge', action: 'merge', value: payload });
  await waitForPendingOutboxWrites();
  return flushCloudOutbox({ ignoreBackoff: true });
}

// Permanently wire database and AI chat mutations to cloud sync queue
setOnSavedItemsChangedListener(queueCloudMutation);
setOnAiChatChangedListener((patch: AiChatSyncPatch) => {
  queueCloudValue('aiChatData', patch);
});

export const queueCloudValue = (type: 'preferences' | 'watchProgress' | 'aiChatData', value: any) => {
  if (applyingRemoteChanges) return;
  void enqueueCloudOperation({
    type,
    action: 'set',
    value: type === 'aiChatData' ? sanitizeAiChatForSync(value) : value,
  });
};

export const queueCloudProgressRemoval = (mediaId: number) => {
  if (applyingRemoteChanges || !Number.isFinite(Number(mediaId))) return;
  void enqueueCloudOperation({ type: 'watchProgress', action: 'remove', mediaId: Number(mediaId) });
};

export async function waitForPendingOutboxWrites(): Promise<void> {
  await outboxLock;
}

async function applyCloudLibrary(library: any, revision: number) {
  setCloudOnlyMode(true, library);
  await applyNsfwPreference(library?.preferences?.nsfwFilterEnabled);
  if (library?.watchProgress && typeof library.watchProgress === 'object') {
    const localRaw = (await AsyncStorage.getItem('@watch_progress')) || (await AsyncStorage.getItem('watch_progress_v1'));
    const localProg = localRaw ? JSON.parse(localRaw) : {};
    const mergedProg = mergeWatchProgressMaps(localProg, library.watchProgress);
    const progJson = JSON.stringify(mergedProg);
    await AsyncStorage.setItem('@watch_progress', progJson);
    await AsyncStorage.setItem('watch_progress_v1', progJson);
    DeviceEventEmitter.emit('watcher_watch_progress_changed', mergedProg);
  } else {
    const emptyJson = JSON.stringify({});
    await AsyncStorage.setItem('@watch_progress', emptyJson);
    await AsyncStorage.setItem('watch_progress_v1', emptyJson);
    DeviceEventEmitter.emit('watcher_watch_progress_changed', {});
  }
  await AsyncStorage.setItem('savedCollections', JSON.stringify(Array.isArray(library?.savedCollections) ? library.savedCollections : []));
  const aiRes = await applyIncomingAiChatData(library?.aiChatData, { resetIfNull: true });
  queueAiRepairIfNeeded(aiRes.repairedConversations);
  await AsyncStorage.setItem('cloud_sync_revision', String(revision));
  await writeSnapshotCache(library);
}

export async function prepareCloudSessionOnStartup(): Promise<void> {
  const [token, user] = await Promise.all([cloudSync.getAuthToken(), cloudSync.getAuthUser()]);
  if (!token || !user) return;
  const cachedLibrary = await readSnapshotCache(user.userId);
  if (cachedLibrary) {
    setCloudOnlyMode(true, cachedLibrary);
    await applyNsfwPreference(cachedLibrary.preferences?.nsfwFilterEnabled);
  }
}

async function repairIntactLocalAiChatsOnce(userId: string) {
  const resyncKey = aiRichResyncKey(userId);
  if (await AsyncStorage.getItem(resyncKey) !== null) return;
  try {
    const localConvos = await readJsonStorage<any[]>(CONVOS_KEY, []);
    const intact = Array.isArray(localConvos)
      ? localConvos.filter((c) => Array.isArray(c?.messages) && c.messages.some(
          (m: any) => (m?.role && m.role !== 'user') || messageHasRichPayload(m),
        ))
      : [];
    if (intact.length > 0 && !applyingRemoteChanges && !cloudMutationQueuePaused) {
      const sanitized = sanitizeAiConversationsForSync(intact);
      if (sanitized.length > 0) {
        await enqueueCloudOperation({
          type: 'aiChatData',
          action: 'set',
          value: { conversations: sanitized },
        });
      }
    }
    await AsyncStorage.setItem(resyncKey, 'true');
  } catch (err) {
    warnSync('Poll', 'Could not enqueue one-time AI chat rich resync', err);
  }
}

export async function pollCloudChangesWithResult(options?: { ignoreBackoff?: boolean }): Promise<PollResult> {
  if (initialMergeInFlight) {
    logSync('Poll', 'Bailing: initial library merge is already in flight');
    return { ok: false, error: 'Initial library merge is already running' };
  }
  if (!options?.ignoreBackoff && Date.now() < pollRetryAfter) {
    return { ok: false, error: 'Cloud sync is backing off after a recent network failure.' };
  }
  if (inFlightPollPromise) return inFlightPollPromise;
  // Boot-time session check already resolved to "signed out": don't touch storage
  // or the network for a cloud sync this device cannot perform.
  if (cachedAuthUser === null) {
    return { ok: false, error: 'Sign in to sync your library' };
  }

  const run = async (): Promise<PollResult> => {
    const pollStart = Date.now();
    try {
      const [token, user] = await Promise.all([cloudSync.getAuthToken(), cloudSync.getAuthUser()]);
      if (!token || !user) {
        logSync('Poll', 'Bailing: not signed in');
        return { ok: false, error: 'Sign in to sync your library' };
      }

      await repairIntactLocalAiChatsOnce(user.userId);

      // Pull deltas while an upload is retrying. Waiting for a large or slow
      // outbox here starves cross-device updates. Full snapshots still wait for
      // the outbox so they cannot replace unsynced local edits.
      const outboxFlushPromise = (async (): Promise<FlushResult> => {
        await waitForPendingOutboxWrites();
        return flushCloudOutbox({ ignoreBackoff: options?.ignoreBackoff });
      })().then((result) => {
        if (!result.flushed || result.remaining > 0) {
          warnSync('Poll', `Outbox has ${result.remaining} pending edits that could not be uploaded`, result.error);
        }
        return result;
      }).catch((error: any) => ({ flushed: false, remaining: -1, error: error?.message || 'Could not upload local edits yet' }));

      // Earlier clients advanced this checkpoint on upload and could skip edits
      // from other devices. Rebuild this account's local view once from the cloud.
      const repairKey = revisionRepairKey(user.userId);
      if (await AsyncStorage.getItem(repairKey) === null) {
        logSync('Poll', `Running one-time revision repair for user ${user.userId}`);
        await AsyncStorage.removeItem('cloud_sync_revision');
        await AsyncStorage.setItem(repairKey, 'true');
      }

      const savedRevision = await AsyncStorage.getItem('cloud_sync_revision');
      logSync('Poll', `Checking cloud changes... localRev=${savedRevision ?? 'none'}`);

      if (savedRevision === null) {
        const flushResult = await outboxFlushPromise;
        if (!flushResult.flushed || flushResult.remaining > 0) {
          return { ok: false, error: flushResult.error || 'Waiting to upload local edits before the first cloud snapshot' };
        }
        logSync('Poll', 'Local revision is null; fetching full snapshot...');
        setCloudOnlyMode(true);
        const snapStart = Date.now();
        const snapshot = await axios.get(`${AUTH_API_BASE}/api/sync`, {
          headers: { Authorization: `Bearer ${token}` },
          timeout: 45000,
        });
        if (snapshot.data?.library) {
          const lib = snapshot.data.library;
          logSync('Poll', `Full snapshot received in ${Date.now() - snapStart}ms: rev=${snapshot.data.revision} watchlist=${lib.watchlist?.length ?? 0} history=${lib.history?.length ?? 0}`);
          await applyCloudLibrary(snapshot.data.library, Number(snapshot.data.revision || 0));
          markCloudPollSucceeded();
          return { ok: true, updated: true };
        }
        return { ok: false, error: 'Cloud response did not include a library' };
      }

      const revision = Number(savedRevision || 0);
      const deltaStart = Date.now();
      const response = await axios.get(`${AUTH_API_BASE}/api/sync?since_revision=${revision}`, {
        headers: { Authorization: `Bearer ${token}` },
        timeout: 25000,
      });
      const nextRevision = Number(response.data?.revision || 0);
      logSync('Poll', `Delta GET in ${Date.now() - deltaStart}ms: server rev=${nextRevision} status=${response.data?.status}`);

      if (!nextRevision || nextRevision <= revision) {
        logSync('Poll', `Up to date (local rev=${revision}, server rev=${nextRevision}) in ${Date.now() - pollStart}ms`);
        markCloudPollSucceeded();
        return { ok: true, updated: false };
      }

      const changes = response.data?.changes;
      const completeDelta = Array.isArray(changes) && changes.length > 0 &&
        changes.length === nextRevision - revision &&
        changes.every((change: any, index: number) =>
          change.revision === revision + index + 1 &&
          change.action !== 'snapshot' &&
          (
            (['watchlist', 'history', 'favoriteArtists', 'savedCollections'].includes(change.type) && ['add', 'remove', 'clear'].includes(change.action)) ||
            (change.type === 'watchProgress' && ['set', 'remove'].includes(change.action)) ||
            (change.type === 'preferences' && change.action === 'set') ||
            (change.type === 'aiChatData' && ['set', 'clear'].includes(change.action))
          )
        );
      if (response.data?.status === 'delta' && completeDelta) {
        logSync('Poll', `Applying ${changes.length} delta mutations (rev ${revision + 1}..${nextRevision})...`);
        applyingRemoteChanges = true;
        try {
          let savedCollections: any[] | null = null;
          for (const change of changes) {
            if (change.type === 'savedCollections') {
              if (savedCollections === null) {
                const raw = await AsyncStorage.getItem('savedCollections');
                try { savedCollections = raw ? JSON.parse(raw) : []; } catch { savedCollections = []; }
                if (!Array.isArray(savedCollections)) savedCollections = [];
              }
              if (change.action === 'clear') savedCollections = [];
              else if (change.action === 'remove') {
                savedCollections = savedCollections.filter((item: any) => Number(item?.id ?? item?.media_id) !== Number(change.mediaId));
              } else if (change.action === 'add' && change.item) {
                savedCollections = [change.item, ...savedCollections.filter((item: any) => Number(item?.id ?? item?.media_id) !== Number(change.item.id))];
              }
              continue;
            }
            const type = (change.type === 'favoriteArtists' ? 'artist' : change.type) as 'watchlist' | 'history' | 'artist';
            if (!['watchlist', 'history', 'artist'].includes(type)) continue;
            if (change.action === 'clear') clearSavedItems(type);
            else if (change.action === 'remove') removeSavedItem(Number(change.mediaId), type, type === 'artist' ? undefined : change.mediaType);
            else if (change.action === 'add' && change.item) {
              addSavedItem(change.item, type);
              if (type === 'history' && change.removesMatchingWatchlistItem) {
                const mediaType = change.item.media_type === 'tv'
                  ? 'tv'
                  : change.item.media_type === 'collection'
                  ? 'collection'
                  : 'movie';
                const match = getSavedItems('watchlist').find((item: any) => {
                  const itemType = item.media_type === 'tv' ? 'tv' : item.media_type === 'collection' ? 'collection' : 'movie';
                  return Number(item.id) === Number(change.item.id) && itemType === mediaType;
                });
                if (match) removeSavedItem(Number(change.item.id), 'watchlist', mediaType);
              }
            }
          }
          if (savedCollections !== null) {
            await AsyncStorage.setItem('savedCollections', JSON.stringify(savedCollections));
          }
        } finally { applyingRemoteChanges = false; }

        for (const change of changes) {
          if (change.action === 'set' && change.type === 'watchProgress' && change.value) {
            const localRaw = (await AsyncStorage.getItem('@watch_progress')) || (await AsyncStorage.getItem('watch_progress_v1'));
            const localProg = localRaw ? JSON.parse(localRaw) : {};
            const mergedProg = mergeWatchProgressMaps(localProg, change.value);
            const progJson = JSON.stringify(mergedProg);
            await AsyncStorage.setItem('@watch_progress', progJson);
            await AsyncStorage.setItem('watch_progress_v1', progJson);
            DeviceEventEmitter.emit('watcher_watch_progress_changed', mergedProg);
          } else if (change.action === 'remove' && change.type === 'watchProgress' && Number.isFinite(Number(change.mediaId))) {
            const localRaw = (await AsyncStorage.getItem('@watch_progress')) || (await AsyncStorage.getItem('watch_progress_v1'));
            const localProg = localRaw ? JSON.parse(localRaw) : {};
            const nextProg = removeWatchProgressEntries(localProg, Number(change.mediaId));
            const progJson = JSON.stringify(nextProg);
            await AsyncStorage.setItem('@watch_progress', progJson);
            await AsyncStorage.setItem('watch_progress_v1', progJson);
            DeviceEventEmitter.emit('watcher_watch_progress_changed', nextProg);
          }
          if (change.action === 'set' && change.type === 'preferences') await applyNsfwPreference(change.value?.nsfwFilterEnabled);
          if (change.type === 'aiChatData') {
            if (change.action === 'clear') await applyIncomingAiChatData(null, { resetIfNull: true });
            else if (change.action === 'set' && change.value) {
              const aiRes = await applyIncomingAiChatData(change.value);
              queueAiRepairIfNeeded(aiRes.repairedConversations);
            }
          }
        }
        await AsyncStorage.setItem('cloud_sync_revision', String(nextRevision));
        await persistCurrentSnapshotCache(user.userId);
        markCloudPollSucceeded();
        logSync('Poll', `Delta applied successfully (rev=${nextRevision}) in ${Date.now() - pollStart}ms`);
        return { ok: true, updated: true };
      }

      logSync('Poll', 'Delta incomplete or fell through; downloading full snapshot...');
      const flushResult = await outboxFlushPromise;
      if (!flushResult.flushed || flushResult.remaining > 0) {
        return { ok: false, error: flushResult.error || 'Waiting to upload local edits before refreshing the cloud snapshot' };
      }
      const snapStart = Date.now();
      const snapshot = await axios.get(`${AUTH_API_BASE}/api/sync`, {
        headers: { Authorization: `Bearer ${token}` },
        timeout: 45000,
      });
      if (snapshot.data?.library) {
        const lib = snapshot.data.library;
        logSync('Poll', `Full snapshot applied in ${Date.now() - snapStart}ms: rev=${snapshot.data.revision || nextRevision} watchlist=${lib.watchlist?.length ?? 0} history=${lib.history?.length ?? 0}`);
        await applyCloudLibrary(snapshot.data.library, Number(snapshot.data.revision || nextRevision));
        markCloudPollSucceeded();
        return { ok: true, updated: true };
      }
      return { ok: false, error: 'Cloud response did not include a library' };
    } catch (error: any) {
      const elapsed = Date.now() - pollStart;
      const formattedErr = formatAxiosError(error);
      if (error?.response?.status === 401) {
        warnSync('Poll', `Session expired (401) after ${elapsed}ms; handling sign out`);
        await handleExpiredSession();
        return { ok: false, error: 'Session expired. Please sign in again.' };
      }
      const retryAfterSeconds = Number(error?.response?.headers?.['retry-after']);
      const delay = error?.response?.status === 429 && Number.isFinite(retryAfterSeconds) && retryAfterSeconds > 0
        ? retryAfterSeconds * 1000
        : pollRetryDelay;
      pollRetryAfter = Date.now() + delay;
      pollRetryDelay = Math.min(60000, Math.max(5000, delay * 2));
      warnSync('Poll', `Poll failed after ${elapsed}ms: ${formattedErr}`, {
        status: error?.response?.status,
        code: error?.code,
        message: error?.message,
      });
      return { ok: false, error: formattedErr };
    }
  };

  const runPromise = run();
  inFlightPollPromise = runPromise;
  try {
    return await runPromise;
  } finally {
    if (inFlightPollPromise === runPromise) inFlightPollPromise = null;
  }
}

function markCloudPollSucceeded() {
  lastPollAt = Date.now();
  pollRetryAfter = 0;
  pollRetryDelay = 5000;
}

export async function pollCloudChanges(): Promise<void> {
  await pollCloudChangesWithResult();
}

export async function pollCloudChangesIfStale(maxAgeMs = 15000): Promise<void> {
  if (Date.now() - lastPollAt < maxAgeMs) return;
  await pollCloudChangesWithResult();
}

export interface MobileUserProfile {
  userId: string;
  email: string;
  name: string;
  picture: string;
}

export const cloudSync = {
  /**
   * Get currently authenticated user if logged in
   */
  async getAuthUser(): Promise<MobileUserProfile | null> {
    try {
      const userStr = await AsyncStorage.getItem('cloud_auth_user');
      const user = userStr ? JSON.parse(userStr) : null;
      cachedAuthUser = user;
      return user;
    } catch {
      return null;
    }
  },

  /**
   * Get active session token
   */
  async getAuthToken(): Promise<string | null> {
    try {
      return await AsyncStorage.getItem('cloud_auth_token');
    } catch {
      return null;
    }
  },

  /**
   * Sign in with Google Token or Credentials
   */
  async loginWithGoogle(idToken?: string, accessToken?: string): Promise<{ success: boolean; user?: MobileUserProfile; error?: string }> {
    const loginStart = Date.now();
    try {
      logSync('Auth', 'Initiating Google mobile login...');
      const response = await axios.post(`${AUTH_API_BASE}/api/auth`, {
        idToken,
        accessToken,
      }, { timeout: 25000 });

      const { user, token } = response.data;
      if (!user || !token) throw new Error('Invalid response from auth server');
      logSync('Auth', `Google login success in ${Date.now() - loginStart}ms for userId=${user.userId}`);
      await prepareLocalLibraryForAccount(user.userId);

      await Promise.all([
        AsyncStorage.setItem('cloud_auth_token', token),
        AsyncStorage.setItem('cloud_auth_user', JSON.stringify(user)),
      ]);
      cachedAuthUser = user;
      invalidateApiAuthCache();
      DeviceEventEmitter.emit('watcher_cloud_auth_changed', user);

      // Immediate sync upon login
      await this.mergeLocalWithCloud();

      return { success: true, user };
    } catch (err: any) {
      const formattedErr = formatAxiosError(err);
      errorSync('Auth', `Google mobile login failed in ${Date.now() - loginStart}ms: ${formattedErr}`, err?.response?.data || err.message);
      return { success: false, error: formattedErr };
    }
  },

  /**
   * 1-Click Demo / Test Account Sign-In
   */
  async loginWithDemo(): Promise<{ success: boolean; user?: MobileUserProfile; error?: string }> {
    const loginStart = Date.now();
    try {
      logSync('Auth', 'Initiating Demo account login...');
      const response = await axios.post(`${AUTH_API_BASE}/api/auth`, {
        action: 'demo',
      }, { timeout: 25000 });

      const { user, token } = response.data;
      if (!user || !token) throw new Error('Invalid response from auth server');
      logSync('Auth', `Demo login success in ${Date.now() - loginStart}ms for userId=${user.userId}`);
      await prepareLocalLibraryForAccount(user.userId);

      await Promise.all([
        AsyncStorage.setItem('cloud_auth_token', token),
        AsyncStorage.setItem('cloud_auth_user', JSON.stringify(user)),
      ]);
      cachedAuthUser = user;
      invalidateApiAuthCache();
      DeviceEventEmitter.emit('watcher_cloud_auth_changed', user);

      await this.mergeLocalWithCloud();

      return { success: true, user };
    } catch (err: any) {
      const formattedErr = formatAxiosError(err);
      errorSync('Auth', `Demo mobile login failed in ${Date.now() - loginStart}ms: ${formattedErr}`, err?.response?.data || err.message);
      return { success: false, error: formattedErr };
    }
  },

  /**
   * Sign out
   */
  async logout(): Promise<void> {
    const user = await this.getAuthUser();
    logSync('Auth', `Logging out user ${user?.userId || 'unknown'}`);
    try {
      await this.syncWithCloud();
    } catch {
      // Allow signing out cleanly even while offline; local items are restored below.
    }
    setCloudOnlyMode(false);
    if (user?.userId) await AsyncStorage.setItem('cloud_local_library_owner', user.userId);
    await Promise.all([
      AsyncStorage.removeItem('cloud_auth_token'),
      AsyncStorage.removeItem('cloud_auth_user'),
      AsyncStorage.removeItem('last_cloud_sync_time'),
    ]);
    cachedAuthUser = null;
    invalidateApiAuthCache();
    DeviceEventEmitter.emit('watcher_cloud_auth_changed', null);
  },

  /**
   * Full bi-directional sync with cloud
   */
  async mergeLocalWithCloud(): Promise<{ success: boolean; error?: string; message?: string }> {
    const mergeStart = Date.now();
    const token = await this.getAuthToken();
    if (!token) {
      warnSync('Merge', 'Bailing: not signed in');
      return { success: false, error: 'Sign in to sync your library' };
    }
    if (initialMergeInFlight) {
      warnSync('Merge', 'Bailing: merge already in flight');
      return { success: false, error: 'Initial library merge is already running' };
    }
    initialMergeInFlight = true;

    try {
      const preMergeStart = Date.now();
      await waitForPendingOutboxWrites();
      logSync('Merge', 'Flushing outbox before snapshot merge...');
      await flushCloudOutbox({ ignoreBackoff: true });

      // If a full snapshot merge was already completed and applied during outbox flush, skip redundant upload
      if (lastFlushedSnapshotMergeTime >= preMergeStart) {
        logSync('Merge', 'Full snapshot merge was already completed and applied during outbox flush; skipping redundant upload');
        return {
          success: true,
          message: 'Cloud library synchronized',
        };
      }

      const knownRevision = Number((await AsyncStorage.getItem('cloud_sync_revision')) || 0);
      if (knownRevision > 0) {
        logSync('Merge', `Checking delta since rev=${knownRevision}...`);
        const delta = await axios.get(`${AUTH_API_BASE}/api/sync?since_revision=${knownRevision}`, {
          headers: { Authorization: `Bearer ${token}` },
          timeout: 25000,
        });
        if (Array.isArray(delta.data?.changes) && delta.data.changes.some((change: any) => change.action === 'clear' && !change.type)) {
          logSync('Merge', 'Clear action detected in delta; fetching clean cloud snapshot...');
          const snapshot = await axios.get(`${AUTH_API_BASE}/api/sync`, {
            headers: { Authorization: `Bearer ${token}` },
            timeout: 45000,
          });
          if (snapshot.data?.library) {
            await applyCloudLibrary(snapshot.data.library, Number(snapshot.data.revision || delta.data.revision || 0));
            return { success: true, message: 'Cloud library reset applied' };
          }
        }
      }

      // 1. Gather local SQLite items and watch progress
      const localWatchlist = getSavedItems('watchlist') || [];
      const localHistory = getSavedItems('history') || [];
      const localArtists = getSavedItems('artist') || [];
      const localProgressRaw = (await AsyncStorage.getItem('@watch_progress')) || (await AsyncStorage.getItem('watch_progress_v1'));
      const localProgress = localProgressRaw ? JSON.parse(localProgressRaw) : {};
      const savedNsfwRaw = await AsyncStorage.getItem('settings_nsfw');

      const convStr = await AsyncStorage.getItem(CONVOS_KEY);
      const memStr = await AsyncStorage.getItem(MEMORY_KEY);
      const aiNameStr = await AsyncStorage.getItem(AI_NAME_KEY);
      const [detailChats, detailVibes] = await Promise.all([
        readJsonStorage<Record<string, any>>(DETAIL_CHATS_KEY, {}),
        readJsonStorage<Record<string, any>>(DETAIL_VIBES_KEY, {}),
      ]);

      const payload: Record<string, any> = {
        watchlist: localWatchlist,
        history: localHistory,
        favoriteArtists: localArtists,
        watchProgress: localProgress,
        aiChatData: sanitizeAiChatForSync({
          conversations: convStr ? JSON.parse(convStr) : [],
          userMemory: memStr || '',
          aiName: aiNameStr || 'Cine',
          detailChats,
          detailVibes,
        }),
        mode: 'merge',
        baseRevision: Number((await AsyncStorage.getItem('cloud_sync_revision')) || 0),
      };
      if (savedNsfwRaw !== null) {
        try {
          payload.preferences = { nsfwFilterEnabled: JSON.parse(savedNsfwRaw) === true };
        } catch {}
      }

      const payloadKb = (JSON.stringify(payload).length / 1024).toFixed(1);
      logSync('Merge', `Uploading full local library (~${payloadKb} KB): watchlist=${localWatchlist.length}, history=${localHistory.length}, artists=${localArtists.length}, progress=${Object.keys(localProgress).length}...`);

      // 2. Post to cloud sync endpoint with retry
      let response: any;
      for (let attempt = 0; attempt < 4; attempt++) {
        try {
          const attemptStart = Date.now();
          response = await axios.post(`${AUTH_API_BASE}/api/sync`, payload, {
            headers: { 'Content-Type': 'application/json', Authorization: `Bearer ${token}` },
            timeout: 45000,
          });
          logSync('Merge', `POST snapshot attempt ${attempt + 1} succeeded in ${Date.now() - attemptStart}ms`);
          break;
        } catch (error: any) {
          const formattedErr = formatAxiosError(error);
          warnSync('Merge', `POST snapshot attempt ${attempt + 1} failed: ${formattedErr}`, { status: error?.response?.status, code: error?.code });
          if (error?.response?.status !== 409 || attempt === 3) throw error;
          await new Promise(resolve => setTimeout(resolve, 200 * (attempt + 1)));
        }
      }

      const merged = response.data?.library;
      if (!merged) {
        throw new Error('Sync response did not contain library data');
      }

      logSync('Merge', `Applying merged library (revision ${response.data?.revision}): watchlist=${merged.watchlist?.length ?? 0}, history=${merged.history?.length ?? 0}`);
      await applyCloudLibrary(merged, Number(response.data?.revision || 0));
      await AsyncStorage.setItem('last_cloud_sync_time', new Date().toISOString());
      markCloudPollSucceeded();

      logSync('Merge', `Full merge completed successfully in ${Date.now() - mergeStart}ms`);
      return {
        success: true,
        message: `Synced ${merged.watchlist?.length || 0} watchlist, ${merged.history?.length || 0} history items`
      };
    } catch (err: any) {
      const elapsed = Date.now() - mergeStart;
      const formattedErr = formatAxiosError(err);
      if (err?.response?.status === 401) {
        warnSync('Merge', `Session expired (401) after ${elapsed}ms; handling sign out`);
        await handleExpiredSession();
      }
      errorSync('Merge', `Full merge failed after ${elapsed}ms: ${formattedErr}`, {
        status: err?.response?.status,
        code: err?.code,
        message: err?.message,
      });
      return { success: false, error: formattedErr };
    } finally {
      initialMergeInFlight = false;
    }
  },

  async syncWithCloud(): Promise<{ success: boolean; error?: string; message?: string }> {
    const syncStart = Date.now();
    logSync('Sync', 'Triggering syncWithCloud...');
    const token = await this.getAuthToken();
    if (!token) return { success: false, error: 'Sign in to sync your library' };
    const result = await pollCloudChangesWithResult({ ignoreBackoff: true });
    if (!result.ok) {
      warnSync('Sync', `syncWithCloud failed in ${Date.now() - syncStart}ms: ${result.error}`);
      return { success: false, error: result.error || 'Sync failed' };
    }
    await AsyncStorage.setItem('last_cloud_sync_time', new Date().toISOString());
    logSync('Sync', `syncWithCloud finished in ${Date.now() - syncStart}ms (updated=${result.updated})`);
    return {
      success: true,
      message: result.updated ? 'Synced latest cloud updates' : 'Cloud library is up to date',
    };
  },
};
