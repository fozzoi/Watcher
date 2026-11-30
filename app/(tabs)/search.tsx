import React, { useState, useEffect, useCallback } from "react";
import { 
  View, StyleSheet, Linking, StatusBar, 
  ScrollView, TouchableOpacity, TextInput, 
  Keyboard, Text, BackHandler,
  LayoutAnimation, Platform, UIManager, Dimensions,
  ToastAndroid, DeviceEventEmitter
} from "react-native";
import { useRouter, useLocalSearchParams, useFocusEffect } from 'expo-router';
import { LinearGradient } from 'expo-linear-gradient';

// Legacy import for Expo 50+ (fixes deprecation warning)
import * as FileSystem from "expo-file-system/legacy";
import * as Sharing from "expo-sharing"; 
import * as Clipboard from "expo-clipboard";
import AsyncStorage from "@react-native-async-storage/async-storage";
import { Ionicons, MaterialIcons, Feather, MaterialCommunityIcons } from "@expo/vector-icons";
import { searchTorrents } from '../../src/Scraper';
import { buildInAppTorrentPlayerRoute, enrichMagnetWithTrackers } from '../../src/utils/torrentStream';
import Animated, { FadeInUp } from 'react-native-reanimated';
import { useSafeAreaInsets } from 'react-native-safe-area-context';
import { ThemedDialog, DialogButton } from '../../src/components/shared/ThemedDialog';
import { useAppTheme, shadows, palette } from '../../src/theme';
import { LoadingIndicator } from '../../src/components/shared/LoadingIndicator';
import {
  Host,
  DockedSearchBar,
  Text as ComposeText,
  CircularProgressIndicator,
} from '@expo/ui/jetpack-compose';
import { size } from '@expo/ui/jetpack-compose/modifiers';



const { width } = Dimensions.get('window');

interface Result {
  id: number | string;
  name: string;
  size: string;
  source: string;
  url: string; 
  seeds?: number;
  peers?: number;
}

const AnimatedScrollView = Animated.createAnimatedComponent(ScrollView);

export default function Index() {
  const router = useRouter();
  const { prefillQuery, fromMovieId, fromMediaType } = useLocalSearchParams<{
    prefillQuery?: string;
    fromMovieId?: string;
    fromMediaType?: string;
  }>();
  const insets = useSafeAreaInsets();
  const { colors, isDark } = useAppTheme();
  
  const [searchQuery, setSearchQuery] = useState<string>("");
  const [results, setResults] = useState<Result[]>([]);
  const [loading, setLoading] = useState<boolean>(false);
  const [showMore, setShowMore] = useState(false);
  const [hasSearched, setHasSearched] = useState(false);
  const [downloadingFile, setDownloadingFile] = useState(false);
  const [downloadingHash, setDownloadingHash] = useState<string | null>(null);

  // Themed Dialog State
  const [dialogConfig, setDialogConfig] = useState<{
    visible: boolean;
    title: string;
    message?: string;
    type?: 'info' | 'success' | 'warning' | 'danger';
    buttons?: DialogButton[];
    iconName?: string;
  }>({
    visible: false,
    title: '',
  });

  const showDialog = (config: {
    title: string;
    message?: string;
    type?: 'info' | 'success' | 'warning' | 'danger';
    buttons?: DialogButton[];
    iconName?: string;
  }) => {
    setDialogConfig({ ...config, visible: true });
  };

  const handleGoBack = useCallback(() => {
    Keyboard.dismiss();
    setSearchQuery('');
    setResults([]);
    setHasSearched(false);

    if (router.canGoBack()) {
      router.back();
    } else {
      router.replace('/(tabs)');
    }
  }, [router]);

  // --- HELPERS ---
  const getQualityInfo = (name: string): { label: string; color: string; bg: string } => {
    const lower = name.toLowerCase();
    if (lower.includes('2160p') || lower.includes('4k')) {
      return { label: '4K UHD', color: '#22C55E', bg: 'rgba(34, 197, 94, 0.15)' };
    }
    if (lower.includes('1080p')) {
      return { label: '1080p FHD', color: '#3B82F6', bg: 'rgba(59, 130, 246, 0.15)' };
    }
    if (lower.includes('720p')) {
      return { label: '720p HD', color: '#F97316', bg: 'rgba(249, 115, 22, 0.15)' };
    }
    return { label: 'SD', color: '#9CA3AF', bg: 'rgba(156, 163, 175, 0.15)' };
  };

  const handleCopyMagnet = async (magnetUrl: string) => {
    await Clipboard.setStringAsync(enrichMagnetWithTrackers(magnetUrl));
    if (Platform.OS === 'android') {
      ToastAndroid.show('Magnet link copied to clipboard!', ToastAndroid.SHORT);
    } else {
      showDialog({ title: 'Copied', message: 'Magnet link copied to clipboard!', type: 'success' });
    }
  };

  const handleOpenMagnet = async (magnetUrl: string) => {
    const targetUrl = enrichMagnetWithTrackers(magnetUrl);
    try {
      const supported = await Linking.canOpenURL(targetUrl);
      if (supported) {
        await Linking.openURL(targetUrl);
      } else {
        await Clipboard.setStringAsync(targetUrl);
        if (Platform.OS === 'android') {
          ToastAndroid.show('Magnet copied! Please install a torrent client like Flud.', ToastAndroid.LONG);
        } else {
          showDialog({
            title: 'No App Found',
            message: 'Please install a torrent client like Flud or LibreTorrent to open magnet links.',
            type: 'warning',
          });
        }
      }
    } catch {
      await Clipboard.setStringAsync(targetUrl);
      showDialog({ title: 'Copied', message: 'Magnet link copied to clipboard!', type: 'success' });
    }
  };

  const handleStreamTorrent = (magnetUrl: string, name: string) => {
    const playerRoute = buildInAppTorrentPlayerRoute({
      magnetUrl,
      name,
    });
    if (!playerRoute) {
      showDialog({
        title: 'Cannot Stream',
        message: 'Streaming is only available for valid magnet links.',
        type: 'warning',
      });
      return;
    }
    router.push(playerRoute as any);
  };

  useEffect(() => {
    if (prefillQuery && typeof prefillQuery === 'string') {
      setSearchQuery(prefillQuery); 
      handleSearch(prefillQuery); 
    }
  }, [prefillQuery]);

  const configureAnimation = () => {
    LayoutAnimation.configureNext(LayoutAnimation.Presets.easeInEaseOut);
  };

  const handleSearch = async (query: string = searchQuery) => {
    if (!query.trim()) return;
    Keyboard.dismiss();
    configureAnimation();
    setHasSearched(true);
    setLoading(true);
    setResults([]); 
    
    // --- NEW: Save to History ---
    try {
      const jsonValue = await AsyncStorage.getItem("searchHistory");
      let currentHistory = jsonValue ? JSON.parse(jsonValue) : [];
      // Remove duplicate if it already exists to move it to the top
      currentHistory = currentHistory.filter((item: any) => item.query.toLowerCase() !== query.trim().toLowerCase());
      // Append new search (your history.tsx reverses this array later)
      currentHistory.push({ query: query.trim(), date: new Date().toISOString() });
      await AsyncStorage.setItem("searchHistory", JSON.stringify(currentHistory));
    } catch (e) {
      console.log("History save error:", e);
    }
    // ----------------------------

    try {
      const scrapedResults = await searchTorrents(query);
      const sortedResults = scrapedResults.sort((a, b) => (b.seeds || 0) - (a.seeds || 0));
      setResults(sortedResults);
    } catch (error: any) {
      if (error.message && error.message.includes("NSFW")) {
        showDialog({ title: "Content Blocked", message: error.message, type: "danger" });
      } else {
        showDialog({ title: "Search Unavailable", message: error.message || "Failed to fetch search results.", type: "danger" });
      }
    } finally {
      setLoading(false);
    }
  };

  const handleClear = () => {
      configureAnimation();
      setSearchQuery('');
      setResults([]);
      setHasSearched(false);
      Keyboard.dismiss();
  };

  // --- SMART FILE DOWNLOADER (.torrent) ---
  const handleShareAsFile = async (url: string, fileName: string) => {
    const match = url.match(/urn:btih:([a-fA-F0-9]{40})/i);
    if (!match) {
      showDialog({ title: "Error", message: "No valid hash found in this magnet link.", type: "danger" });
      return;
    }

    const hash = match[1].toUpperCase();
    setDownloadingHash(hash);
    setDownloadingFile(true);
    try {
      const cleanName = fileName.replace(/[^a-z0-9]/gi, '_').substring(0, 60);
      const FS = FileSystem as any;
      const fileUri = `${FS.documentDirectory || FS.cacheDirectory}${cleanName}.torrent`;

      // Hit YOUR Vercel backend — it handles the cache fetching server-side
      const torrentUrl = `https://watcher-api-rho.vercel.app/api/torrent-file?hash=${hash}`;

      const downloadRes = await FS.downloadAsync(torrentUrl, fileUri);

      // Validate: real .torrent must be > 40 bytes
      const fileInfo = await FS.getInfoAsync(fileUri);
      const fileSize = fileInfo.exists ? (fileInfo as any).size ?? 0 : 0;

      if (downloadRes.status !== 200 || fileSize < 40) {
        await FS.deleteAsync(fileUri, { idempotent: true });
        showDialog({
          title: "Not in Cache",
          message: "This torrent isn't cached yet. Tap 'Magnet' to open directly in your torrent client.",
          type: "warning",
        });
        return;
      }

      // Share the real .torrent file
      if (await Sharing.isAvailableAsync()) {
        await Sharing.shareAsync(fileUri, {
          mimeType: 'application/x-bittorrent',
          dialogTitle: 'Share .torrent file',
          UTI: 'com.bittorrent.torrent',
        });
      } else {
        showDialog({ title: "Saved", message: `Torrent saved to: ${fileUri}`, type: "success" });
      }

    } catch (error) {
      showDialog({ title: "Error", message: "Failed to fetch torrent file. Try 'Magnet' instead.", type: "danger" });
    } finally {
      setDownloadingHash(null);
      setDownloadingFile(false);
    }
  };

  const renderResults = () => {
    const visibleResults = showMore ? results : results.slice(0, 5);
    
    return visibleResults.map((item, index) => {
      const quality = getQualityInfo(item.name);
      const seedsCount = item.seeds || 0;
      let seedColor = colors.primary; 
      if (seedsCount > 40) seedColor = palette.green;
      else if (seedsCount > 10) seedColor = palette.yellow;

      const match = item.url.match(/urn:btih:([a-fA-F0-9]{40})/i);
      const hash = match ? match[1].toUpperCase() : null;
      const isDownloadingThis = downloadingHash === hash;

      return (
        <Animated.View key={index} entering={FadeInUp.delay(index * 60).springify()} style={[styles.card, { backgroundColor: colors.surfaceContainer, borderColor: colors.border }]}>
          {/* Top Row: Quality badge & Source */}
          <View style={styles.cardHeader}>
            <View style={[styles.qualityBadge, { backgroundColor: quality.bg, borderColor: quality.color + '40' }]}>
              <Text style={[styles.qualityText, { color: quality.color }]}>{quality.label}</Text>
            </View>
            {item.source ? (
              <View style={[styles.sourceBadge, { backgroundColor: colors.surfaceContainerHigh }]}>
                <Text style={[styles.sourceText, { color: colors.textMuted }]}>{item.source}</Text>
              </View>
            ) : null}
          </View>

          {/* Torrent Title */}
          <Text style={[styles.cardTitle, { color: colors.text }]} numberOfLines={2}>
            {item.name}
          </Text>

          {/* Stats Row */}
          <View style={styles.statsRow}>
            <View style={styles.statPill}>
              <Feather name="arrow-up" size={12} color={seedColor} />
              <Text style={[styles.statValue, { color: seedColor }]}>{seedsCount} Seeds</Text>
            </View>

            <View style={styles.statPill}>
              <Feather name="arrow-down" size={12} color={colors.textSecondary} />
              <Text style={[styles.statValue, { color: colors.textSecondary }]}>{item.peers || 0} Peers</Text>
            </View>

            <View style={[styles.dotSeparator, { backgroundColor: colors.border }]} />

            <View style={styles.statPill}>
              <MaterialCommunityIcons name="harddisk" size={12} color={colors.textMuted} />
              <Text style={[styles.sizeText, { color: colors.text }]}>{item.size}</Text>
            </View>
          </View>

          {/* Primary Stream Torrent Button */}
          <TouchableOpacity
            activeOpacity={0.88}
            style={[styles.streamTorrentBtn, { backgroundColor: colors.primary }]}
            onPress={() => handleStreamTorrent(item.url, item.name)}
          >
            <Ionicons name="play" size={15} color="#FFF" style={{ marginRight: 6 }} />
            <Text style={styles.streamTorrentText}>Stream Torrent</Text>
          </TouchableOpacity>

          {/* Action Buttons Row */}
          <View style={styles.cardActionsRow}>
            {/* Share .torrent file button */}
            <TouchableOpacity
              activeOpacity={0.85}
              style={[styles.shareFileBtn, { backgroundColor: colors.surfaceContainerHigh, borderColor: colors.border }]}
              onPress={() => handleShareAsFile(item.url, item.name)}
              disabled={isDownloadingThis}
            >
              {isDownloadingThis ? (
                <LoadingIndicator size={18} color={colors.text} />
              ) : (
                <>
                  <Feather name="share-2" size={15} color={colors.text} style={{ marginRight: 6 }} />
                  <Text style={[styles.shareFileText, { color: colors.text }]}>Share .torrent</Text>
                </>
              )}
            </TouchableOpacity>

            {/* Copy Magnet Link Icon Button */}
            <TouchableOpacity
              activeOpacity={0.85}
              style={[styles.copyMagnetBtn, { backgroundColor: colors.surfaceContainerHigh, borderColor: colors.border }]}
              onPress={() => handleCopyMagnet(item.url)}
            >
              <Feather name="copy" size={15} color={colors.textMuted} />
            </TouchableOpacity>

            {/* Open Magnet Button */}
            <TouchableOpacity
              activeOpacity={0.88}
              style={[styles.openMagnetBtn, { backgroundColor: colors.surfaceContainerHigh, borderColor: colors.border }]}
              onPress={() => handleOpenMagnet(item.url)}
            >
              <MaterialCommunityIcons name="magnet" size={16} color={colors.primary} style={{ marginRight: 6 }} />
              <Text style={[styles.openMagnetText, { color: colors.text }]}>Magnet</Text>
            </TouchableOpacity>
          </View>
        </Animated.View>
      );
    });
  };

  return (
    <View style={[styles.container, { backgroundColor: colors.background }]}>
      <StatusBar translucent barStyle={isDark ? "light-content" : "dark-content"} backgroundColor="transparent" />
      <LinearGradient colors={isDark ? ['#0F0F0F', colors.background] : [colors.surfaceVariant, colors.background]} style={StyleSheet.absoluteFill} />

      <View style={[
          styles.contentWrapper,
          !hasSearched 
            // IDLE STATE: Center vertically, but add bottom padding to push it UP visually
            ? { justifyContent: 'center', paddingBottom: 150 } 
            // ACTIVE STATE: Only use top inset, moving it very close to top
            : { paddingTop: insets.top }
      ]}>

        {!hasSearched && (
            <View style={styles.brandContainer}>
                <MaterialCommunityIcons name="magnet-on" size={60} color={colors.primary} style={{ marginBottom: 16 }} />
                <Text style={[styles.brandTitle, { color: colors.text }]}>Torrent Search</Text>
                <TouchableOpacity activeOpacity={0.95} 
                    onPress={() => router.push("/history")}
                    style={[styles.historyPill, { backgroundColor: colors.surfaceContainer, borderColor: colors.border }]}
                >
                    <MaterialIcons name="history" size={16} color={colors.textSecondary} />
                    <Text style={{ color: colors.textSecondary, fontSize: 12, fontWeight: '600' }}>History</Text>
                </TouchableOpacity>
            </View>
        )}

        <View style={[styles.searchSection, hasSearched && styles.searchSectionActive]}>
            {Platform.OS === 'android' ? (
                <Host colorScheme={isDark ? 'dark' : 'light'} matchContents style={{ width: '100%' }}>
                    <DockedSearchBar onQueryChange={setSearchQuery}>
                        <DockedSearchBar.Placeholder>
                            <ComposeText style={{ fontSize: 14 }}>
                                Search movies, shows, anime...
                            </ComposeText>
                        </DockedSearchBar.Placeholder>
                    </DockedSearchBar>
                </Host>
            ) : (
                <View style={[styles.inputWrapper, { backgroundColor: colors.surfaceContainer, borderColor: isDark ? colors.outlineVariant : 'rgba(0, 0, 0, 0.08)', borderWidth: StyleSheet.hairlineWidth }]}>
                    {prefillQuery || fromMovieId ? (
                        <TouchableOpacity activeOpacity={0.7} onPress={handleGoBack} style={{ paddingLeft: 14, paddingRight: 4 }} hitSlop={{ top: 10, bottom: 10, left: 10, right: 10 }}>
                            <Ionicons name="arrow-back" size={22} color={colors.text} />
                        </TouchableOpacity>
                    ) : (
                        <Ionicons name="search" size={20} color={colors.textSecondary} style={{ marginLeft: 16 }} />
                    )}
                    <TextInput
                        style={[styles.input, { color: colors.text }]}
                        placeholder="Search movies, shows, anime..."
                        placeholderTextColor={colors.textSecondary}
                        value={searchQuery}
                        onChangeText={setSearchQuery}
                        onSubmitEditing={() => handleSearch()}
                        returnKeyType="search"
                        keyboardAppearance={isDark ? 'dark' : 'light'}
                    />
                    {searchQuery.length > 0 && (
                        <TouchableOpacity activeOpacity={0.95} onPress={handleClear} style={{ padding: 10 }}>
                            <Ionicons name="close-circle" size={18} color={colors.textSecondary} />
                        </TouchableOpacity>
                    )}
                </View>
            )}
        </View>

        {hasSearched && (
            <ScrollView 
                contentContainerStyle={styles.scrollContent} 
                showsVerticalScrollIndicator={false}
                keyboardDismissMode="on-drag"
                scrollEventThrottle={16}
                onScroll={(e) => {
                    const y = e.nativeEvent.contentOffset.y;
                    DeviceEventEmitter.emit('exploreScroll', y);
                }}
            >
                <View style={styles.resultsHeader}>
                     <Text style={[styles.resultsTitle, { color: colors.text }]}>{loading ? 'Searching...' : `${results.length} Results`}</Text>
                     <TouchableOpacity activeOpacity={0.95} style={styles.historyIconBtn} onPress={() => router.push("/history")}>
                        <MaterialIcons name="history" size={24} color={colors.textSecondary} />
                     </TouchableOpacity>
                </View>

                {loading ? (
                    <View style={styles.loaderContainer}>
                        <LoadingIndicator size={44} color={colors.primary} />
                        <Text style={[styles.loadingText, { color: colors.textSecondary }]}>Scraping sources...</Text>
                    </View>
                ) : (
                    <View style={{ gap: 16 }}>
                        {results.length > 0 ? renderResults() : (
                            <View style={styles.emptyState}>
                                <Text style={[styles.emptyText, { color: colors.textSecondary }]}>No results found.</Text>
                            </View>
                        )}
                        
                        {results.length > 5 && (
                            <TouchableOpacity activeOpacity={0.95} onPress={() => setShowMore(!showMore)} style={styles.showMoreBtn}>
                                <Text style={[styles.showMoreText, { color: colors.textSecondary }]}>{showMore ? "Show Less" : "Show More Results"}</Text>
                                <Feather name={showMore ? "chevron-up" : "chevron-down"} size={16} color={colors.textSecondary} />
                            </TouchableOpacity>
                        )}
                    </View>
                )}
            </ScrollView>
        )}

      </View>

      {/* ── Themed Dialog & Alert ── */}
      <ThemedDialog
        visible={dialogConfig.visible}
        title={dialogConfig.title}
        message={dialogConfig.message}
        type={dialogConfig.type}
        buttons={dialogConfig.buttons}
        iconName={dialogConfig.iconName}
        onClose={() => setDialogConfig(prev => ({ ...prev, visible: false }))}
      />
    </View>
  );
}

const styles = StyleSheet.create({
  container: { flex: 1, backgroundColor: '#000' },
  contentWrapper: { flex: 1, width: '100%' },
  brandContainer: { alignItems: 'center', marginBottom: 40 },
  brandTitle: { fontSize: 28, fontWeight: 'bold', marginBottom: 20 },
  historyPill: { 
      flexDirection: 'row', alignItems: 'center', gap: 6,
      backgroundColor: '#1A1A1A', paddingHorizontal: 16, paddingVertical: 8,
      borderRadius: 20, borderWidth: 1, borderColor: '#333'
  },
  searchSection: { width: '100%', paddingHorizontal: 20 },
  searchSectionActive: { marginBottom: 10 }, 
  inputWrapper: {
    flexDirection: 'row',
    alignItems: 'center',
    width: '100%',
    height: 52,
    borderRadius: 26,
    ...shadows.md,
  },
  input: { flex: 1, color: 'white', paddingHorizontal: 12, fontSize: 16 },
  scrollContent: { paddingHorizontal: 16, paddingBottom: 100 },
  resultsHeader: { 
      flexDirection: 'row', justifyContent: 'space-between', alignItems: 'center', 
      marginBottom: 16, marginTop: 10 
  },
  resultsTitle: { color: 'white', fontSize: 18, fontFamily: 'GoogleSansFlex-Bold' },
  historyIconBtn: { padding: 4 },
  card: {
    backgroundColor: '#151518',
    borderRadius: 14,
    padding: 14,
    borderWidth: 1,
    borderColor: '#282832',
    marginBottom: 14,
  },
  cardHeader: {
    flexDirection: 'row',
    alignItems: 'center',
    justifyContent: 'space-between',
    marginBottom: 8,
  },
  qualityBadge: {
    paddingHorizontal: 8,
    paddingVertical: 3,
    borderRadius: 6,
    borderWidth: 1,
  },
  qualityText: {
    fontSize: 10.5,
    fontWeight: '800',
    letterSpacing: 0.4,
  },
  sourceBadge: {
    backgroundColor: '#1E1E24',
    paddingHorizontal: 8,
    paddingVertical: 3,
    borderRadius: 6,
  },
  sourceText: {
    color: '#A8A8B6',
    fontSize: 10.5,
    fontWeight: '600',
  },
  cardTitle: {
    color: '#FAFAFA',
    fontSize: 13.5,
    fontWeight: '600',
    lineHeight: 18,
    marginBottom: 10,
  },
  statsRow: {
    flexDirection: 'row',
    alignItems: 'center',
    marginBottom: 14,
    gap: 8,
  },
  statPill: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: 4,
  },
  statValue: {
    fontSize: 11.5,
    fontWeight: '600',
    color: '#A8A8B6',
  },
  dotSeparator: {
    width: 3,
    height: 3,
    borderRadius: 1.5,
    backgroundColor: '#555',
  },
  sizeText: {
    color: '#FAFAFA',
    fontSize: 11.5,
    fontWeight: '700',
  },
  streamTorrentBtn: {
    flexDirection: 'row',
    alignItems: 'center',
    justifyContent: 'center',
    paddingVertical: 10,
    paddingHorizontal: 14,
    borderRadius: 12,
    marginBottom: 8,
  },
  streamTorrentText: {
    color: '#FFF',
    fontSize: 13,
    fontWeight: '700',
  },
  cardActionsRow: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: 8,
  },
  shareFileBtn: {
    flex: 1,
    flexDirection: 'row',
    alignItems: 'center',
    justifyContent: 'center',
    backgroundColor: '#1E1E24',
    paddingVertical: 9,
    paddingHorizontal: 12,
    borderRadius: 12,
    borderWidth: 1,
    borderColor: '#282832',
  },
  shareFileText: {
    color: '#E5E5EB',
    fontSize: 12,
    fontWeight: '600',
  },
  copyMagnetBtn: {
    width: 38,
    height: 38,
    alignItems: 'center',
    justifyContent: 'center',
    backgroundColor: '#1E1E24',
    borderRadius: 12,
    borderWidth: 1,
    borderColor: '#282832',
  },
  openMagnetBtn: {
    flex: 1,
    flexDirection: 'row',
    alignItems: 'center',
    justifyContent: 'center',
    paddingVertical: 9,
    paddingHorizontal: 12,
    borderRadius: 12,
    borderWidth: 1,
  },
  openMagnetText: {
    color: '#FFF',
    fontSize: 12,
    fontWeight: '700',
  },
  loaderContainer: { marginTop: 50, alignItems: 'center' },
  loadingText: { color: '#666', marginTop: 16 },
  emptyState: { alignItems: 'center', marginTop: 50 },
  emptyText: { color: '#666', fontSize: 16 },
  showMoreBtn: { flexDirection: 'row', justifyContent: 'center', alignItems: 'center', padding: 20, gap: 8 },
  showMoreText: { color: '#888', fontWeight: '600' },
});