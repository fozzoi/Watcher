import React, { useState, useEffect, useCallback, useMemo, useRef } from 'react';
import {
  View,
  Text,
  TouchableOpacity,
  StyleSheet,
  FlatList,
  Modal,
  Pressable,
  ScrollView,
  TextInput,
  Linking,
  Dimensions,
  Platform,
  ToastAndroid,
} from 'react-native';
import { Image } from 'expo-image';
import { Ionicons, Feather, MaterialCommunityIcons } from '@expo/vector-icons';
import * as FileSystem from 'expo-file-system/legacy';
import * as Sharing from 'expo-sharing';
import * as Clipboard from 'expo-clipboard';
import * as Haptics from 'expo-haptics';
import { useRouter } from 'expo-router';
import { useSafeAreaInsets } from 'react-native-safe-area-context';
import { searchTorrents, TorrentResult } from '../../Scraper';
import { getImageUrl } from '../../tmdb';
import { logTasteEvent, TASTE_WEIGHTS } from '../../services/tasteProfile';
import { useAppTheme, shadows, getActiveGlowShadow, palette } from '../../theme';
import { buildInAppTorrentPlayerRoute, enrichMagnetWithTrackers } from '../../utils/torrentStream';
import { LoadingIndicator } from '../shared/LoadingIndicator';

interface MovieTorrentModalProps {
  visible: boolean;
  onClose: () => void;
  title: string;
  year?: string;
  mediaType?: string;
  tmdbId?: number;
  poster?: string;
  genres?: any[];
}

type QualityFilter = 'ALL' | '4K' | '1080p' | '720p';

const QUALITY_FILTERS: { id: QualityFilter; label: string }[] = [
  { id: 'ALL', label: 'All' },
  { id: '4K', label: '4K UHD' },
  { id: '1080p', label: '1080p' },
  { id: '720p', label: '720p' },
];

const { height: SCREEN_HEIGHT } = Dimensions.get('window');

const getQualityInfo = (name: string): { id: QualityFilter; label: string; color: string; bg: string } => {
  const lower = name.toLowerCase();
  if (lower.includes('2160p') || lower.includes('4k')) {
    return { id: '4K', label: '4K UHD', color: '#30D158', bg: 'rgba(48, 209, 88, 0.14)' };
  }
  if (lower.includes('1080p')) {
    return { id: '1080p', label: '1080p FHD', color: '#3B82F6', bg: 'rgba(59, 130, 246, 0.14)' };
  }
  if (lower.includes('720p')) {
    return { id: '720p', label: '720p HD', color: '#FF9F0A', bg: 'rgba(255, 159, 10, 0.14)' };
  }
  return { id: 'ALL', label: 'SD', color: '#9CA3AF', bg: 'rgba(156, 163, 175, 0.14)' };
};

const MovieTorrentModal: React.FC<MovieTorrentModalProps> = ({
  visible,
  onClose,
  title,
  year,
  mediaType,
  tmdbId,
  poster,
  genres,
}) => {
  const router = useRouter();
  const insets = useSafeAreaInsets();
  const { colors, isDark } = useAppTheme();

  const [searchQuery, setSearchQuery] = useState('');
  const [results, setResults] = useState<TorrentResult[]>([]);
  const [qualityFilter, setQualityFilter] = useState<QualityFilter>('ALL');
  const [loading, setLoading] = useState(false);
  const [searchError, setSearchError] = useState<string | null>(null);
  const searchReqIdRef = useRef(0);
  const [downloadingHash, setDownloadingHash] = useState<string | null>(null);
  const [copiedKey, setCopiedKey] = useState<string | null>(null);
  const [toastMessage, setToastMessage] = useState<string | null>(null);

  const posterUrl = poster ? getImageUrl(poster, 'w185') : null;

  const showToast = useCallback((msg: string) => {
    if (Platform.OS === 'android') {
      ToastAndroid.show(msg, ToastAndroid.SHORT);
    } else {
      setToastMessage(msg);
      setTimeout(() => setToastMessage(null), 3000);
    }
  }, []);

  const runSearch = useCallback(async (queryToSearch: string) => {
    const q = queryToSearch.trim();
    if (!q) return;
    const reqId = ++searchReqIdRef.current;
    setLoading(true);
    setSearchError(null);
    try {
      const scraped = await searchTorrents(q);
      if (reqId !== searchReqIdRef.current) return;
      const sorted = (scraped || []).sort((a, b) => (b.seeds || 0) - (a.seeds || 0));
      setResults(sorted);
    } catch {
      if (reqId !== searchReqIdRef.current) return;
      setResults([]);
      setSearchError('Could not reach torrent indexers. Check your connection and try again.');
    } finally {
      if (reqId === searchReqIdRef.current) {
        setLoading(false);
      }
    }
  }, []);

  useEffect(() => {
    if (visible && title) {
      const initialQuery = `${title} ${year || ''}`.trim();
      setSearchQuery(initialQuery);
      setQualityFilter('ALL');
      runSearch(initialQuery);
    } else if (!visible) {
      searchReqIdRef.current += 1;
      setResults([]);
      setSearchError(null);
      setLoading(false);
      setDownloadingHash(null);
      setCopiedKey(null);
    }
  }, [visible, title, year, runSearch]);

  const filteredResults = useMemo(() => {
    if (qualityFilter === 'ALL') return results;
    return results.filter((item) => getQualityInfo(item.name).id === qualityFilter);
  }, [results, qualityFilter]);

  const secondaryPillBg = isDark ? 'rgba(255, 255, 255, 0.08)' : 'rgba(0, 0, 0, 0.05)';
  const cardSurface = isDark ? colors.surfaceContainerHigh : colors.surface;
  const searchSurface = isDark ? colors.surfaceContainerHigh : colors.surfaceContainerLow;

  const handleOpenMagnet = useCallback(async (magnetUrl: string) => {
    void Haptics.impactAsync(Haptics.ImpactFeedbackStyle.Light);
    if (tmdbId) {
      logTasteEvent({
        entity_type: 'download',
        entity_id: tmdbId,
        entity_name: title,
        genres,
        weight: TASTE_WEIGHTS.TORRENT_DOWNLOAD,
      });
    }
    const targetUrl = enrichMagnetWithTrackers(magnetUrl);
    try {
      const supported = await Linking.canOpenURL(targetUrl);
      if (supported) {
        await Linking.openURL(targetUrl);
      } else {
        await Clipboard.setStringAsync(targetUrl);
        showToast('Magnet copied! Open in your torrent client (e.g. Flud).');
      }
    } catch {
      await Clipboard.setStringAsync(targetUrl);
      showToast('Magnet link copied to clipboard!');
    }
  }, [showToast, tmdbId, title, genres]);

  const handleCopyMagnet = useCallback(async (magnetUrl: string, key: string) => {
    void Haptics.selectionAsync();
    await Clipboard.setStringAsync(enrichMagnetWithTrackers(magnetUrl));
    setCopiedKey(key);
    setTimeout(() => setCopiedKey((prev) => (prev === key ? null : prev)), 1600);
    showToast('Magnet link copied to clipboard!');
  }, [showToast]);

  const handleStreamTorrent = useCallback((magnetUrl: string, fileName: string) => {
    void Haptics.impactAsync(Haptics.ImpactFeedbackStyle.Medium);
    const playerRoute = buildInAppTorrentPlayerRoute({
      magnetUrl,
      name: fileName,
      tmdbId,
      mediaType,
      poster,
    });
    if (!playerRoute) {
      showToast('Streaming is only available for magnet links.');
      return;
    }
    if (tmdbId) {
      logTasteEvent({
        entity_type: 'download',
        entity_id: tmdbId,
        entity_name: title,
        genres,
        weight: TASTE_WEIGHTS.TORRENT_DOWNLOAD,
      });
    }
    onClose();
    router.push(playerRoute as any);
  }, [showToast, tmdbId, mediaType, poster, title, genres, onClose, router]);

  const handleShareAsFile = useCallback(async (url: string, fileName: string) => {
    void Haptics.impactAsync(Haptics.ImpactFeedbackStyle.Light);
    if (tmdbId) {
      logTasteEvent({
        entity_type: 'download',
        entity_id: tmdbId,
        entity_name: title,
        genres,
        weight: TASTE_WEIGHTS.TORRENT_DOWNLOAD,
      });
    }
    const match = url.match(/urn:btih:([a-fA-F0-9]{40})/i);
    if (!match) {
      showToast('No valid hash found in magnet link.');
      return;
    }

    const hash = match[1].toUpperCase();
    setDownloadingHash(hash);

    const FS = FileSystem as any;
    try {
      const cleanName = fileName.replace(/[^a-z0-9]/gi, '_').substring(0, 60);
      const fileUri = `${FS.documentDirectory || FS.cacheDirectory}${cleanName}.torrent`;
      const torrentUrl = `https://watcher-api-rho.vercel.app/api/torrent-file?hash=${hash}`;

      const downloadRes = await FS.downloadAsync(torrentUrl, fileUri);
      const fileInfo = await FS.getInfoAsync(fileUri);
      const fileSize = fileInfo.exists ? (fileInfo as any).size ?? 0 : 0;

      if (downloadRes.status !== 200 || fileSize < 40) {
        await FS.deleteAsync(fileUri, { idempotent: true });
        showToast("Not in cache yet. Tap 'Magnet' to open directly.");
        return;
      }

      if (await Sharing.isAvailableAsync()) {
        await Sharing.shareAsync(fileUri, {
          mimeType: 'application/x-bittorrent',
          dialogTitle: 'Share .torrent file',
          UTI: 'com.bittorrent.torrent',
        });
      } else {
        showToast(`Saved torrent file to: ${fileUri}`);
      }
    } catch {
      showToast("Couldn't download .torrent file. Use 'Magnet' instead.");
    } finally {
      setDownloadingHash(null);
    }
  }, [showToast, tmdbId, title, genres]);

  if (!visible) return null;

  return (
    <Modal
      visible={visible}
      animationType="slide"
      transparent
      statusBarTranslucent
      onRequestClose={onClose}
    >
      <View style={styles.modalOverlay}>
        <Pressable style={StyleSheet.absoluteFill} onPress={onClose} />

        <View style={[styles.modalContainer, { backgroundColor: colors.surfaceContainer }]}>
          {/* Grab Handle */}
          <View style={styles.handleRow}>
            <View
              style={[
                styles.handleBar,
                { backgroundColor: isDark ? 'rgba(255, 255, 255, 0.2)' : 'rgba(0, 0, 0, 0.16)' },
              ]}
            />
          </View>

          {/* Header */}
          <View style={styles.header}>
            <View style={styles.headerTitleRow}>
              {posterUrl ? (
                <Image
                  source={{ uri: posterUrl }}
                  style={[styles.headerPoster, { backgroundColor: colors.surfaceContainerHigh }]}
                  contentFit="cover"
                  cachePolicy="memory-disk"
                />
              ) : (
                <View style={[styles.headerIconWrapper, { backgroundColor: colors.badgeBg }]}>
                  <MaterialCommunityIcons name="play-network-outline" size={22} color={colors.primary} />
                </View>
              )}

              <View style={{ flex: 1 }}>
                <Text style={[styles.title, { color: colors.text }]} numberOfLines={1}>
                  Stream &amp; Torrents
                </Text>
                <View style={styles.subtitleRow}>
                  <Text style={[styles.subtitle, { color: colors.textSecondary }]} numberOfLines={1}>
                    {title}
                    {year ? ` (${year})` : ''}
                  </Text>
                  {results.length > 0 && !loading ? (
                    <View style={[styles.countPill, { backgroundColor: colors.badgeBg }]}>
                      <Text style={[styles.countPillText, { color: colors.primary }]}>
                        {filteredResults.length}
                      </Text>
                    </View>
                  ) : null}
                </View>
              </View>

              <TouchableOpacity
                activeOpacity={0.78}
                style={[styles.closeBtn, { backgroundColor: searchSurface }]}
                onPress={onClose}
                accessibilityLabel="Close torrent modal"
              >
                <Ionicons name="close" size={19} color={colors.text} />
              </TouchableOpacity>
            </View>

            {/* Search Input */}
            <View style={[styles.searchBar, { backgroundColor: searchSurface }]}>
              <Ionicons name="search" size={17} color={colors.textSecondary} style={{ marginRight: 8 }} />
              <TextInput
                style={[styles.searchInput, { color: colors.text }]}
                value={searchQuery}
                onChangeText={setSearchQuery}
                onSubmitEditing={() => runSearch(searchQuery)}
                placeholder="Refine query (e.g. 1080p, 4K)…"
                placeholderTextColor={colors.textSecondary}
                returnKeyType="search"
              />
              {loading ? (
                <LoadingIndicator size={18} color={colors.primary} />
              ) : searchQuery ? (
                <View style={styles.searchControls}>
                  <TouchableOpacity
                    activeOpacity={0.7}
                    onPress={() => setSearchQuery('')}
                    hitSlop={{ top: 8, bottom: 8, left: 8, right: 4 }}
                  >
                    <Ionicons name="close-circle" size={18} color={colors.textMuted} />
                  </TouchableOpacity>
                  <TouchableOpacity
                    activeOpacity={0.8}
                    style={[styles.searchGoBtn, { backgroundColor: colors.primary }]}
                    onPress={() => runSearch(searchQuery)}
                  >
                    <Ionicons name="arrow-forward" size={14} color={colors.onPrimary} />
                  </TouchableOpacity>
                </View>
              ) : null}
            </View>

            {/* Quality Filter Chips */}
            {results.length > 0 ? (
              <ScrollView
                horizontal
                showsHorizontalScrollIndicator={false}
                contentContainerStyle={styles.filterRow}
              >
                {QUALITY_FILTERS.map((chip) => {
                  const active = qualityFilter === chip.id;
                  return (
                    <TouchableOpacity
                      key={chip.id}
                      activeOpacity={0.82}
                      onPress={() => {
                        void Haptics.selectionAsync();
                        setQualityFilter(chip.id);
                      }}
                      style={[
                        styles.filterChip,
                        { backgroundColor: active ? colors.primary : searchSurface },
                        active ? getActiveGlowShadow(colors.primary) : shadows.sm,
                      ]}
                    >
                      <Text
                        style={[
                          styles.filterChipText,
                          { color: active ? colors.onPrimary : colors.textSecondary },
                        ]}
                      >
                        {chip.label}
                      </Text>
                    </TouchableOpacity>
                  );
                })}
              </ScrollView>
            ) : null}
          </View>

          {/* Subtle Divider */}
          <View style={[styles.headerDivider, { backgroundColor: colors.divider }]} />

          {/* Toast Notification Banner (iOS / Web fallback) */}
          {toastMessage ? (
            <View style={[styles.toastBanner, { backgroundColor: cardSurface }]}>
              <Ionicons name="checkmark-circle" size={16} color={colors.success} style={{ marginRight: 8 }} />
              <Text style={[styles.toastBannerText, { color: colors.text }]}>{toastMessage}</Text>
            </View>
          ) : null}

          {/* Content */}
          {loading && results.length === 0 ? (
            <View style={styles.centerContainer}>
              <LoadingIndicator size={44} color={colors.primary} />
              <Text style={[styles.loadingText, { color: colors.textSecondary }]}>
                Searching torrent indexers…
              </Text>
            </View>
          ) : filteredResults.length === 0 ? (
            <View style={styles.centerContainer}>
              <View style={[styles.emptyIconCircle, { backgroundColor: searchSurface }]}>
                <MaterialCommunityIcons
                  name={searchError ? 'cloud-off-outline' : 'file-search-outline'}
                  size={34}
                  color={colors.textSecondary}
                />
              </View>
              <Text style={[styles.emptyTitle, { color: colors.text }]}>
                {searchError
                  ? 'Search failed'
                  : results.length > 0
                  ? `No ${qualityFilter} releases`
                  : 'No torrents found'}
              </Text>
              <Text style={[styles.emptySubtitle, { color: colors.textSecondary }]}>
                {searchError
                  ? searchError
                  : results.length > 0
                  ? 'Try switching to All qualities above'
                  : 'Try adjusting your search query above'}
              </Text>
              <TouchableOpacity
                activeOpacity={0.85}
                style={[styles.retryBtn, { backgroundColor: colors.primary }, getActiveGlowShadow(colors.primary)]}
                onPress={() => {
                  if (results.length > 0 && qualityFilter !== 'ALL') {
                    setQualityFilter('ALL');
                  } else {
                    runSearch(searchQuery);
                  }
                }}
              >
                <Ionicons
                  name={results.length > 0 && qualityFilter !== 'ALL' ? 'layers-outline' : 'refresh'}
                  size={16}
                  color={colors.onPrimary}
                  style={{ marginRight: 6 }}
                />
                <Text style={[styles.retryBtnText, { color: colors.onPrimary }]}>
                  {results.length > 0 && qualityFilter !== 'ALL' ? 'Show All Releases' : 'Retry Search'}
                </Text>
              </TouchableOpacity>
            </View>
          ) : (
            <FlatList
              data={filteredResults}
              keyExtractor={(item, index) => `${item.url}-${index}`}
              contentContainerStyle={[
                styles.listContent,
                { paddingBottom: Math.max(insets.bottom, 20) + 18 },
              ]}
              showsVerticalScrollIndicator={false}
              renderItem={({ item, index }) => {
                const quality = getQualityInfo(item.name);
                const seeds = item.seeds || 0;
                let seedColor = palette.red;
                if (seeds > 40) seedColor = palette.green;
                else if (seeds > 10) seedColor = palette.yellow;

                const match = item.url.match(/urn:btih:([a-fA-F0-9]{40})/i);
                const hash = match ? match[1].toUpperCase() : null;
                const itemKey = hash || `${item.url}-${index}`;
                const isDownloadingThis = downloadingHash === hash;
                const isCopied = copiedKey === itemKey;

                return (
                  <View style={[styles.card, { backgroundColor: cardSurface }]}>
                    {/* Top Row: Quality, Indexer & Size */}
                    <View style={styles.cardHeader}>
                      <View style={styles.cardHeaderLeft}>
                        <View style={[styles.qualityBadge, { backgroundColor: quality.bg }]}>
                          <Text style={[styles.qualityText, { color: quality.color }]}>{quality.label}</Text>
                        </View>

                        <View style={[styles.metaChip, { backgroundColor: secondaryPillBg }]}>
                          <MaterialCommunityIcons name="harddisk" size={12} color={colors.textSecondary} />
                          <Text style={[styles.metaChipText, { color: colors.text }]}>{item.size}</Text>
                        </View>
                      </View>

                      {item.source ? (
                        <View style={[styles.metaChip, { backgroundColor: secondaryPillBg }]}>
                          <Text style={[styles.sourceText, { color: colors.textSecondary }]}>{item.source}</Text>
                        </View>
                      ) : null}
                    </View>

                    {/* Release Title */}
                    <Text style={[styles.cardTitle, { color: colors.text }]} numberOfLines={2}>
                      {item.name}
                    </Text>

                    {/* Swarm Health */}
                    <View style={styles.statsRow}>
                      <View style={styles.statPill}>
                        <View style={[styles.seedDot, { backgroundColor: seedColor }]} />
                        <Text style={[styles.statValue, { color: seedColor }]}>{seeds} seeds</Text>
                      </View>
                      <Text style={[styles.statDivider, { color: colors.textMuted }]}>•</Text>
                      <Text style={[styles.statValue, { color: colors.textSecondary }]}>
                        {item.peers || 0} peers
                      </Text>
                    </View>

                    {/* Primary Stream CTA */}
                    <TouchableOpacity
                      activeOpacity={0.88}
                      style={[
                        styles.streamTorrentBtn,
                        { backgroundColor: colors.primary },
                        getActiveGlowShadow(colors.primary),
                      ]}
                      onPress={() => handleStreamTorrent(item.url, item.name)}
                    >
                      <Ionicons name="play" size={16} color={colors.onPrimary} style={{ marginRight: 7 }} />
                      <Text style={[styles.streamTorrentText, { color: colors.onPrimary }]}>
                        Stream in Fullscreen
                      </Text>
                    </TouchableOpacity>

                    {/* Secondary Actions */}
                    <View style={styles.cardActionsRow}>
                      <TouchableOpacity
                        activeOpacity={0.82}
                        style={[styles.secondaryActionBtn, { backgroundColor: secondaryPillBg }]}
                        onPress={() => handleShareAsFile(item.url, item.name)}
                        disabled={isDownloadingThis}
                      >
                        {isDownloadingThis ? (
                          <LoadingIndicator size={15} color={colors.text} />
                        ) : (
                          <>
                            <Feather name="download" size={14} color={colors.text} style={{ marginRight: 6 }} />
                            <Text style={[styles.secondaryActionText, { color: colors.text }]}>.torrent</Text>
                          </>
                        )}
                      </TouchableOpacity>

                      <TouchableOpacity
                        activeOpacity={0.82}
                        style={[styles.secondaryActionBtn, { backgroundColor: secondaryPillBg }]}
                        onPress={() => handleOpenMagnet(item.url)}
                      >
                        <MaterialCommunityIcons
                          name="magnet"
                          size={15}
                          color={colors.primary}
                          style={{ marginRight: 6 }}
                        />
                        <Text style={[styles.secondaryActionText, { color: colors.text }]}>Magnet</Text>
                      </TouchableOpacity>

                      <TouchableOpacity
                        activeOpacity={0.82}
                        style={[
                          styles.copyMagnetBtn,
                          {
                            backgroundColor: isCopied ? 'rgba(48, 209, 88, 0.16)' : secondaryPillBg,
                          },
                        ]}
                        onPress={() => handleCopyMagnet(item.url, itemKey)}
                        accessibilityLabel="Copy magnet link"
                      >
                        <Feather
                          name={isCopied ? 'check' : 'copy'}
                          size={15}
                          color={isCopied ? palette.green : colors.textSecondary}
                        />
                      </TouchableOpacity>
                    </View>
                  </View>
                );
              }}
            />
          )}
        </View>
      </View>
    </Modal>
  );
};

export default React.memo(MovieTorrentModal);

const styles = StyleSheet.create({
  modalOverlay: {
    flex: 1,
    backgroundColor: 'rgba(0, 0, 0, 0.72)',
    justifyContent: 'flex-end',
  },
  modalContainer: {
    height: SCREEN_HEIGHT * 0.88,
    borderTopLeftRadius: 30,
    borderTopRightRadius: 30,
    ...shadows.xl,
  },
  handleRow: {
    alignItems: 'center',
    paddingTop: 10,
    paddingBottom: 6,
  },
  handleBar: {
    width: 38,
    height: 4,
    borderRadius: 2,
  },
  header: {
    paddingHorizontal: 20,
    paddingTop: 6,
    paddingBottom: 12,
  },
  headerTitleRow: {
    flexDirection: 'row',
    alignItems: 'center',
    marginBottom: 14,
    gap: 12,
  },
  headerPoster: {
    width: 44,
    height: 64,
    borderRadius: 10,
    ...shadows.md,
  },
  headerIconWrapper: {
    width: 44,
    height: 44,
    borderRadius: 14,
    alignItems: 'center',
    justifyContent: 'center',
  },
  title: {
    fontSize: 18,
    fontWeight: '800',
    letterSpacing: -0.3,
  },
  subtitleRow: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: 8,
    marginTop: 3,
  },
  subtitle: {
    fontSize: 12.5,
    fontWeight: '500',
    flexShrink: 1,
  },
  countPill: {
    paddingHorizontal: 7,
    paddingVertical: 2,
    borderRadius: 999,
  },
  countPillText: {
    fontSize: 11,
    fontWeight: '700',
  },
  closeBtn: {
    width: 36,
    height: 36,
    borderRadius: 18,
    alignItems: 'center',
    justifyContent: 'center',
    ...shadows.sm,
  },
  searchBar: {
    flexDirection: 'row',
    alignItems: 'center',
    borderRadius: 16,
    paddingHorizontal: 14,
    paddingVertical: Platform.OS === 'ios' ? 11 : 6,
    ...shadows.sm,
  },
  searchInput: {
    flex: 1,
    fontSize: 13.5,
    fontWeight: '500',
  },
  searchControls: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: 8,
  },
  searchGoBtn: {
    width: 26,
    height: 26,
    borderRadius: 13,
    alignItems: 'center',
    justifyContent: 'center',
  },
  filterRow: {
    flexDirection: 'row',
    gap: 8,
    paddingTop: 12,
    paddingBottom: 2,
  },
  filterChip: {
    paddingHorizontal: 13,
    paddingVertical: 7,
    borderRadius: 999,
  },
  filterChipText: {
    fontSize: 12,
    fontWeight: '700',
  },
  headerDivider: {
    height: StyleSheet.hairlineWidth,
  },
  toastBanner: {
    flexDirection: 'row',
    alignItems: 'center',
    paddingVertical: 10,
    paddingHorizontal: 14,
    marginHorizontal: 16,
    marginTop: 10,
    borderRadius: 14,
    ...shadows.md,
  },
  toastBannerText: {
    fontSize: 12.5,
    fontWeight: '600',
    flex: 1,
  },
  centerContainer: {
    flex: 1,
    alignItems: 'center',
    justifyContent: 'center',
    paddingHorizontal: 32,
    paddingBottom: 60,
  },
  loadingText: {
    fontSize: 13.5,
    marginTop: 14,
    fontWeight: '500',
  },
  emptyIconCircle: {
    width: 68,
    height: 68,
    borderRadius: 34,
    alignItems: 'center',
    justifyContent: 'center',
    ...shadows.md,
  },
  emptyTitle: {
    fontSize: 17,
    fontWeight: '700',
    marginTop: 16,
  },
  emptySubtitle: {
    fontSize: 13,
    marginTop: 6,
    textAlign: 'center',
    lineHeight: 19,
  },
  retryBtn: {
    flexDirection: 'row',
    alignItems: 'center',
    paddingHorizontal: 18,
    paddingVertical: 11,
    borderRadius: 999,
    marginTop: 20,
  },
  retryBtnText: {
    fontSize: 13,
    fontWeight: '700',
  },
  listContent: {
    paddingHorizontal: 16,
    paddingTop: 14,
    gap: 12,
  },
  card: {
    borderRadius: 20,
    padding: 15,
    ...shadows.md,
  },
  cardHeader: {
    flexDirection: 'row',
    alignItems: 'center',
    justifyContent: 'space-between',
    marginBottom: 9,
    gap: 8,
  },
  cardHeaderLeft: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: 6,
    flexShrink: 1,
  },
  qualityBadge: {
    paddingHorizontal: 9,
    paddingVertical: 4,
    borderRadius: 8,
  },
  qualityText: {
    fontSize: 10.5,
    fontWeight: '800',
    letterSpacing: 0.4,
  },
  metaChip: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: 5,
    paddingHorizontal: 8,
    paddingVertical: 4,
    borderRadius: 8,
  },
  metaChipText: {
    fontSize: 11,
    fontWeight: '700',
  },
  sourceText: {
    fontSize: 10.5,
    fontWeight: '600',
  },
  cardTitle: {
    fontSize: 14,
    fontWeight: '700',
    lineHeight: 20,
    marginBottom: 8,
    letterSpacing: -0.15,
  },
  statsRow: {
    flexDirection: 'row',
    alignItems: 'center',
    marginBottom: 13,
    gap: 8,
  },
  statPill: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: 6,
  },
  seedDot: {
    width: 7,
    height: 7,
    borderRadius: 3.5,
  },
  statDivider: {
    fontSize: 12,
  },
  statValue: {
    fontSize: 12,
    fontWeight: '600',
  },
  streamTorrentBtn: {
    flexDirection: 'row',
    alignItems: 'center',
    justifyContent: 'center',
    height: 44,
    borderRadius: 14,
    marginBottom: 8,
  },
  streamTorrentText: {
    fontSize: 13.5,
    fontWeight: '700',
    letterSpacing: -0.1,
  },
  cardActionsRow: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: 8,
  },
  secondaryActionBtn: {
    flex: 1,
    height: 38,
    flexDirection: 'row',
    alignItems: 'center',
    justifyContent: 'center',
    borderRadius: 12,
    paddingHorizontal: 10,
    ...shadows.sm,
  },
  secondaryActionText: {
    fontSize: 12,
    fontWeight: '600',
  },
  copyMagnetBtn: {
    width: 40,
    height: 38,
    alignItems: 'center',
    justifyContent: 'center',
    borderRadius: 12,
    ...shadows.sm,
  },
});
