export type LibraryDateMode = 'watchlist' | 'history';

export interface LibraryDateSection<T> {
  key: string;
  label: string;
  items: T[];
}

export type WatchlistListEntry<T> =
  | { type: 'header'; key: string; label: string; count: number }
  | { type: 'row'; key: string; items: T[] };

const SHORT_MONTHS = ['Jan', 'Feb', 'Mar', 'Apr', 'May', 'Jun', 'Jul', 'Aug', 'Sept', 'Oct', 'Nov', 'Dec'] as const;
const SHORT_UPPER_MONTHS = ['JAN', 'FEB', 'MAR', 'APR', 'MAY', 'JUN', 'JUL', 'AUG', 'SEPT', 'OCT', 'NOV', 'DEC'] as const;

const MIN_VALID_EPOCH_MS = 946684800000; // 2000-01-01T00:00:00Z

function normalizeTimestamp(raw: unknown): number | null {
  if (raw === null || raw === undefined || raw === '') return null;
  if (typeof raw === 'number') {
    if (!Number.isFinite(raw) || raw <= 0) return null;
    const ms = raw < 1e11 ? raw * 1000 : raw;
    return ms >= MIN_VALID_EPOCH_MS ? ms : null;
  }
  if (typeof raw === 'string') {
    const trimmed = raw.trim();
    if (!trimmed) return null;
    if (/^\d+(\.\d+)?$/.test(trimmed)) {
      return normalizeTimestamp(Number(trimmed));
    }
    const parsed = Date.parse(trimmed);
    return Number.isFinite(parsed) && parsed >= MIN_VALID_EPOCH_MS ? parsed : null;
  }
  return null;
}

export interface LibraryDateFields {
  added_at?: unknown;
  created_at?: unknown;
  updatedAt?: unknown;
  watchedAt?: unknown;
}

export function resolveLibraryTimestamp(item: unknown, mode: LibraryDateMode): number | null {
  if (!item || typeof item !== 'object') return null;
  const record = item as LibraryDateFields;
  const candidates =
    mode === 'history'
      ? [record.watchedAt, record.updatedAt, record.added_at, record.created_at]
      : [record.added_at, record.created_at, record.updatedAt, record.watchedAt];

  for (const candidate of candidates) {
    const ms = normalizeTimestamp(candidate);
    if (ms !== null) return ms;
  }
  return null;
}

export function formatLibraryItemDate(timestampMs: number | null): string | null {
  if (timestampMs === null) return null;
  const d = new Date(timestampMs);
  if (Number.isNaN(d.getTime())) return null;
  return `${d.getDate()} ${SHORT_MONTHS[d.getMonth()]} ${d.getFullYear()}`;
}

export function getLibraryDateBucket(
  timestampMs: number | null,
  referenceNowMs = Date.now()
): { key: string; label: string } {
  if (timestampMs === null) {
    return { key: 'earlier', label: 'EARLIER' };
  }
  const d = new Date(timestampMs);
  if (Number.isNaN(d.getTime())) {
    return { key: 'earlier', label: 'EARLIER' };
  }
  const year = d.getFullYear();
  const monthIdx = d.getMonth();
  const day = d.getDate();
  const monthNum = String(monthIdx + 1).padStart(2, '0');
  const dayNum = String(day).padStart(2, '0');
  const dateText = `${day} ${SHORT_UPPER_MONTHS[monthIdx]} ${year}`;

  const now = new Date(referenceNowMs);
  const startOfToday = new Date(now.getFullYear(), now.getMonth(), now.getDate()).getTime();
  const startOfYesterday = new Date(now.getFullYear(), now.getMonth(), now.getDate() - 1).getTime();
  const startOfItemDay = new Date(year, monthIdx, day).getTime();

  let label = dateText;
  if (startOfItemDay === startOfToday) label = `TODAY · ${dateText}`;
  else if (startOfItemDay === startOfYesterday) label = `YESTERDAY · ${dateText}`;

  return {
    key: `${year}-${monthNum}-${dayNum}`,
    label,
  };
}

export function groupLibraryItemsByDate<T>(
  items: T[],
  mode: LibraryDateMode,
  referenceNowMs = Date.now()
): LibraryDateSection<T>[] {
  const sections: LibraryDateSection<T>[] = [];
  const sectionMap = new Map<string, LibraryDateSection<T>>();

  for (const item of items) {
    const ts = resolveLibraryTimestamp(item, mode);
    const { key, label } = getLibraryDateBucket(ts, referenceNowMs);
    let section = sectionMap.get(key);
    if (!section) {
      section = { key, label, items: [] };
      sectionMap.set(key, section);
      sections.push(section);
    }
    section.items.push(item);
  }

  return sections;
}

export function buildPairedWatchlistEntries<T extends { id?: number | string }>(
  items: T[],
  options: {
    groupByDate: boolean;
    mode: LibraryDateMode;
    tabKey: string | number;
    referenceNowMs?: number;
  }
): WatchlistListEntry<T>[] {
  const pushPairs = (target: WatchlistListEntry<T>[], list: T[], prefix: string) => {
    for (let i = 0; i < list.length; i += 2) {
      const pair = list.slice(i, i + 2);
      const firstId = pair[0]?.id ?? i;
      const secondId = pair[1]?.id ?? 'single';
      target.push({
        type: 'row',
        key: `${options.tabKey}-${prefix}-row-${i}-${firstId}-${secondId}`,
        items: pair,
      });
    }
  };

  if (!options.groupByDate) {
    const entries: WatchlistListEntry<T>[] = [];
    pushPairs(entries, items, 'flat');
    return entries;
  }

  const sections = groupLibraryItemsByDate(items, options.mode, options.referenceNowMs);
  const entries: WatchlistListEntry<T>[] = [];
  for (const section of sections) {
    entries.push({
      type: 'header',
      key: `${options.tabKey}-hdr-${section.key}`,
      label: section.label,
      count: section.items.length,
    });
    pushPairs(entries, section.items, section.key);
  }
  return entries;
}
