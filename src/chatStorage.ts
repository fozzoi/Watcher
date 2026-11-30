// src/chatStorage.ts
//
// Local persistence for chat history, detail-page chats, detail vibes, and a
// small rolling "memory" of the user's taste. Synced across devices via cloudSync
// when signed in.

import AsyncStorage from '@react-native-async-storage/async-storage';

export const CONVOS_KEY = 'watcher.chat.conversations.v1';
export const MEMORY_KEY = 'watcher.chat.userMemory.v1';
export const AI_NAME_KEY = 'watcher.chat.aiName.v1';
export const DETAIL_CHATS_KEY = 'watcher.detail.chats.v1';
export const DETAIL_VIBES_KEY = 'watcher.detail.vibes.v1';

export const MAX_DETAIL_CHATS = 40;
export const MAX_DETAIL_CHAT_MESSAGES = 30;
export const MAX_DETAIL_CHAT_MESSAGE_CHARS = 2500;
export const MAX_DETAIL_VIBES = 40;
export const MAX_DETAIL_VIBE_ITEMS = 15;

export type StoredMessage = Record<string, any>; // same shape as ChatMessage minus the React-only bits

export type Conversation = {
  id: string;
  title: string;          // derived from the first user message
  messages: StoredMessage[];
  updatedAt: number;
};

export type DetailMediaType = 'movie' | 'tv';

export type DetailChatMessage = {
  id: string;
  role: 'user' | 'assistant';
  text: string;
  timestamp: number;
};

export type DetailChatEntry = {
  key: string;
  mediaId: number;
  mediaType: DetailMediaType;
  title: string;
  posterPath?: string | null;
  messages: DetailChatMessage[];
  updatedAt: number;
  clearedAt?: number;
};

export type DetailVibeItem = {
  id: number;
  media_type: DetailMediaType;
  title: string;
  name: string;
  poster_path: string | null;
  release_date: string | null;
  first_air_date: string | null;
  vote_average: number | null;
  overview: string;
};

export type DetailVibeEntry = {
  key: string;
  mediaId: number;
  mediaType: DetailMediaType;
  title: string;
  posterPath?: string | null;
  items: DetailVibeItem[];
  updatedAt: number;
  clearedAt?: number;
};

export type AiChatSyncPatch = {
  conversations?: Conversation[];
  userMemory?: string;
  aiName?: string;
  detailChats?: Record<string, DetailChatEntry>;
  detailVibes?: Record<string, DetailVibeEntry>;
};

let onAiChatChangedListener: ((patch: AiChatSyncPatch) => void) | null = null;

export function setOnAiChatChangedListener(listener: ((patch: AiChatSyncPatch) => void) | null) {
  onAiChatChangedListener = listener;
}

function notifyAiChatChanged(patch: AiChatSyncPatch) {
  onAiChatChangedListener?.(patch);
}

export function buildDetailMediaKey(mediaType: string | undefined, mediaId: number | string): string {
  const normalizedType: DetailMediaType = mediaType === 'tv' ? 'tv' : 'movie';
  return `${normalizedType}:${Number(mediaId)}`;
}

async function readRecord<T>(key: string): Promise<Record<string, T>> {
  try {
    const raw = await AsyncStorage.getItem(key);
    const parsed = raw ? JSON.parse(raw) : {};
    return parsed && typeof parsed === 'object' && !Array.isArray(parsed) ? parsed : {};
  } catch {
    return {};
  }
}

function capRecordByUpdatedAt<T extends { updatedAt?: number }>(
  record: Record<string, T>,
  maxEntries: number,
): Record<string, T> {
  return Object.fromEntries(
    Object.entries(record)
      .sort(([, a], [, b]) => Number(b?.updatedAt || 0) - Number(a?.updatedAt || 0))
      .slice(0, maxEntries),
  );
}

// ── Conversations ───────────────────────────────────────────────

export async function listConversations(): Promise<Conversation[]> {
  const raw = await AsyncStorage.getItem(CONVOS_KEY);
  const all: Conversation[] = raw ? JSON.parse(raw) : [];
  return all.sort((a, b) => b.updatedAt - a.updatedAt);
}

export async function saveConversation(convo: Conversation): Promise<void> {
  const raw = await AsyncStorage.getItem(CONVOS_KEY);
  const all: Conversation[] = raw ? JSON.parse(raw) : [];
  const idx = all.findIndex((c) => c.id === convo.id);
  if (idx >= 0) all[idx] = convo;
  else all.push(convo);
  await AsyncStorage.setItem(CONVOS_KEY, JSON.stringify(all));
  notifyAiChatChanged({ conversations: [convo] });
}

export async function deleteConversation(id: string): Promise<void> {
  const raw = await AsyncStorage.getItem(CONVOS_KEY);
  const all: Conversation[] = raw ? JSON.parse(raw) : [];
  await AsyncStorage.setItem(CONVOS_KEY, JSON.stringify(all.filter((c) => c.id !== id)));
}

export function titleFromFirstMessage(text: string): string {
  const trimmed = text.trim().replace(/\s+/g, ' ');
  return trimmed.length > 40 ? trimmed.slice(0, 40) + '…' : trimmed || 'New chat';
}

// ── User memory ─────────────────────────────────────────────────
// A short free-text profile ("likes 90s action, loves Tarantino, dislikes
// horror") that gets fed into the system prompt of every new chat.

export async function getUserMemory(): Promise<string> {
  return (await AsyncStorage.getItem(MEMORY_KEY)) ?? '';
}

export async function setUserMemory(memory: string): Promise<void> {
  const trimmed = memory.trim();
  await AsyncStorage.setItem(MEMORY_KEY, trimmed);
  notifyAiChatChanged({ userMemory: trimmed });
}

export async function clearUserMemory(): Promise<void> {
  await AsyncStorage.removeItem(MEMORY_KEY);
  notifyAiChatChanged({ userMemory: '' });
}

// ── AI assistant name ───────────────────────────────────────────
// Let the user pick a custom name for their movie assistant.

export async function getAiName(): Promise<string> {
  return (await AsyncStorage.getItem(AI_NAME_KEY)) ?? '';
}

export async function setAiName(name: string): Promise<void> {
  const trimmed = name.trim();
  await AsyncStorage.setItem(AI_NAME_KEY, trimmed);
  notifyAiChatChanged({ aiName: trimmed || 'Cine' });
}

// ── Details-page Movie/TV AI Chat History ───────────────────────

export async function getDetailChat(
  mediaType: string | undefined,
  mediaId: number | string,
): Promise<DetailChatEntry | null> {
  const idNum = Number(mediaId);
  if (!Number.isFinite(idNum) || idNum <= 0) return null;
  const key = buildDetailMediaKey(mediaType, idNum);
  const all = await readRecord<DetailChatEntry>(DETAIL_CHATS_KEY);
  const entry = all[key];
  return entry && Array.isArray(entry.messages) ? entry : null;
}

export async function listDetailChats(): Promise<DetailChatEntry[]> {
  const all = await readRecord<DetailChatEntry>(DETAIL_CHATS_KEY);
  return Object.values(all)
    .filter((entry) => entry && Array.isArray(entry.messages) && entry.messages.length > 0)
    .sort((a, b) => Number(b.updatedAt || 0) - Number(a.updatedAt || 0));
}

export async function saveDetailChat(params: {
  mediaId: number;
  mediaType?: string;
  title?: string;
  posterPath?: string | null;
  messages: DetailChatMessage[];
}): Promise<DetailChatEntry | null> {
  const idNum = Number(params.mediaId);
  if (!Number.isFinite(idNum) || idNum <= 0) return null;
  const mediaType: DetailMediaType = params.mediaType === 'tv' ? 'tv' : 'movie';
  const key = buildDetailMediaKey(mediaType, idNum);
  const now = Date.now();
  const normalizedMessages: DetailChatMessage[] = (params.messages || [])
    .slice(-MAX_DETAIL_CHAT_MESSAGES)
    .map((m, index) => ({
      id: m.id || `m-${now}-${index}`,
      role: (m.role === 'assistant' ? 'assistant' : 'user') as 'user' | 'assistant',
      text: String(m.text || '').slice(0, MAX_DETAIL_CHAT_MESSAGE_CHARS),
      timestamp: typeof m.timestamp === 'number' ? m.timestamp : now,
    }))
    .filter((m) => m.text.length > 0);

  const entry: DetailChatEntry = {
    key,
    mediaId: idNum,
    mediaType,
    title: String(params.title || '').slice(0, 200),
    posterPath: params.posterPath ? String(params.posterPath).slice(0, 200) : null,
    messages: normalizedMessages,
    updatedAt: now,
  };

  const all = await readRecord<DetailChatEntry>(DETAIL_CHATS_KEY);
  all[key] = entry;
  const capped = capRecordByUpdatedAt(all, MAX_DETAIL_CHATS);
  await AsyncStorage.setItem(DETAIL_CHATS_KEY, JSON.stringify(capped));
  notifyAiChatChanged({ detailChats: { [key]: entry } });
  return entry;
}

export async function clearDetailChat(params: {
  mediaId: number;
  mediaType?: string;
  title?: string;
  posterPath?: string | null;
}): Promise<void> {
  const idNum = Number(params.mediaId);
  if (!Number.isFinite(idNum) || idNum <= 0) return;
  const mediaType: DetailMediaType = params.mediaType === 'tv' ? 'tv' : 'movie';
  const key = buildDetailMediaKey(mediaType, idNum);
  const now = Date.now();
  const entry: DetailChatEntry = {
    key,
    mediaId: idNum,
    mediaType,
    title: String(params.title || '').slice(0, 200),
    posterPath: params.posterPath ? String(params.posterPath).slice(0, 200) : null,
    messages: [],
    updatedAt: now,
    clearedAt: now,
  };
  const all = await readRecord<DetailChatEntry>(DETAIL_CHATS_KEY);
  all[key] = entry;
  const capped = capRecordByUpdatedAt(all, MAX_DETAIL_CHATS);
  await AsyncStorage.setItem(DETAIL_CHATS_KEY, JSON.stringify(capped));
  notifyAiChatChanged({ detailChats: { [key]: entry } });
}

// ── Details-page Vibe Recommendations & History ─────────────────

export function compactVibeItems(items: any[]): DetailVibeItem[] {
  if (!Array.isArray(items)) return [];
  const compact: DetailVibeItem[] = [];
  for (const raw of items.slice(0, MAX_DETAIL_VIBE_ITEMS)) {
    const id = Number(raw?.id);
    if (!Number.isFinite(id) || id <= 0) continue;
    const fallbackType: DetailMediaType = raw?.first_air_date && !raw?.release_date ? 'tv' : 'movie';
    const mediaType: DetailMediaType = raw?.media_type === 'tv' || raw?.media_type === 'movie'
      ? raw.media_type
      : fallbackType;
    compact.push({
      id,
      media_type: mediaType,
      title: String(raw.title || raw.name || '').slice(0, 200),
      name: String(raw.name || raw.title || '').slice(0, 200),
      poster_path: raw.poster_path ? String(raw.poster_path).slice(0, 200) : null,
      release_date: raw.release_date ? String(raw.release_date).slice(0, 30) : null,
      first_air_date: raw.first_air_date ? String(raw.first_air_date).slice(0, 30) : null,
      vote_average: typeof raw.vote_average === 'number' && Number.isFinite(raw.vote_average)
        ? Number(raw.vote_average.toFixed(1))
        : null,
      overview: raw.overview ? String(raw.overview).slice(0, 350) : '',
    });
  }
  return compact;
}

export async function getDetailVibe(
  mediaType: string | undefined,
  mediaId: number | string,
): Promise<DetailVibeEntry | null> {
  const idNum = Number(mediaId);
  if (!Number.isFinite(idNum) || idNum <= 0) return null;
  const key = buildDetailMediaKey(mediaType, idNum);
  const all = await readRecord<DetailVibeEntry>(DETAIL_VIBES_KEY);
  const entry = all[key];
  return entry && Array.isArray(entry.items) && entry.items.length > 0 ? entry : null;
}

export async function listDetailVibes(): Promise<DetailVibeEntry[]> {
  const all = await readRecord<DetailVibeEntry>(DETAIL_VIBES_KEY);
  return Object.values(all)
    .filter((entry) => entry && Array.isArray(entry.items) && entry.items.length > 0)
    .sort((a, b) => Number(b.updatedAt || 0) - Number(a.updatedAt || 0));
}

export async function saveDetailVibe(params: {
  mediaId: number;
  mediaType?: string;
  title?: string;
  posterPath?: string | null;
  items: any[];
}): Promise<DetailVibeEntry | null> {
  const idNum = Number(params.mediaId);
  if (!Number.isFinite(idNum) || idNum <= 0) return null;
  const mediaType: DetailMediaType = params.mediaType === 'tv' ? 'tv' : 'movie';
  const key = buildDetailMediaKey(mediaType, idNum);
  const now = Date.now();
  const compactItems = compactVibeItems(params.items);
  if (compactItems.length === 0) return null;

  const entry: DetailVibeEntry = {
    key,
    mediaId: idNum,
    mediaType,
    title: String(params.title || '').slice(0, 200),
    posterPath: params.posterPath ? String(params.posterPath).slice(0, 200) : null,
    items: compactItems,
    updatedAt: now,
  };

  const all = await readRecord<DetailVibeEntry>(DETAIL_VIBES_KEY);
  all[key] = entry;
  const capped = capRecordByUpdatedAt(all, MAX_DETAIL_VIBES);
  await AsyncStorage.setItem(DETAIL_VIBES_KEY, JSON.stringify(capped));
  notifyAiChatChanged({ detailVibes: { [key]: entry } });
  return entry;
}

export async function clearDetailVibe(params: {
  mediaId: number;
  mediaType?: string;
  title?: string;
  posterPath?: string | null;
}): Promise<void> {
  const idNum = Number(params.mediaId);
  if (!Number.isFinite(idNum) || idNum <= 0) return;
  const mediaType: DetailMediaType = params.mediaType === 'tv' ? 'tv' : 'movie';
  const key = buildDetailMediaKey(mediaType, idNum);
  const now = Date.now();
  const entry: DetailVibeEntry = {
    key,
    mediaId: idNum,
    mediaType,
    title: String(params.title || '').slice(0, 200),
    posterPath: params.posterPath ? String(params.posterPath).slice(0, 200) : null,
    items: [],
    updatedAt: now,
    clearedAt: now,
  };
  const all = await readRecord<DetailVibeEntry>(DETAIL_VIBES_KEY);
  all[key] = entry;
  const capped = capRecordByUpdatedAt(all, MAX_DETAIL_VIBES);
  await AsyncStorage.setItem(DETAIL_VIBES_KEY, JSON.stringify(capped));
  notifyAiChatChanged({ detailVibes: { [key]: entry } });
}
