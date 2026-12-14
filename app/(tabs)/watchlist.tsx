import React, { useState, useEffect, useRef, useCallback, useMemo } from 'react';
import {
  View,
  TouchableOpacity,
  Dimensions,
  StyleSheet,
  Text,
  StatusBar,
  Modal,
  TextInput,
  ScrollView,
  DeviceEventEmitter,
  Pressable,
  PanResponder,
  Platform,
  RefreshControl,
} from 'react-native';
import {
  Host,
  ModalBottomSheet,
  RNHostView,
} from '@expo/ui/jetpack-compose';
import { LegendList } from '@legendapp/list/react-native';
import { Image } from 'expo-image';
import AsyncStorage from '@react-native-async-storage/async-storage';
import { withApiAuth } from '../../src/apiAuth';
import {
  getSavedItems,
  addSavedItem,
  removeSavedItem,
  clearSavedItems,
  subscribeToSavedItemsChanges,
} from '../../src/database';
import { syncSavedStore } from '../../src/state/savedState';
import { pollCloudChangesIfStale, pollCloudChangesWithResult, cloudSync } from '../../src/cloudSync';
import { LoadingIndicator } from '../../src/components/shared/LoadingIndicator';
import { getImageUrl, getPersonDetails, getPersonImages, searchTMDB, GLOBAL_CONFIG, setGlobalConfig } from '../../src/tmdb';
import { isAdultContent } from '../../src/contentSafety';
import { GENRE_OPTIONS } from '../../src/userPreferences';
import {
  buildPairedWatchlistEntries,
  formatLibraryItemDate,
  resolveLibraryTimestamp,
  type WatchlistListEntry,
} from '../../src/utils/libraryDates';
import { useRouter, useFocusEffect } from 'expo-router';
import { useSafeAreaInsets } from 'react-native-safe-area-context';
import { MaterialIcons, Ionicons, Feather } from '@expo/vector-icons';
import { ThemedDialog, DialogButton } from '../../src/components/shared/ThemedDialog';
import { LinearGradient } from 'expo-linear-gradient';
import { useAppTheme, shadows, palette } from '../../src/theme';
import { warmPaletteForMedia } from '../../src/utils/colorExtractor';
import Animated, {
  useSharedValue,
  useAnimatedStyle,
  withSpring,
  withTiming,
  FadeInDown,
  FadeInRight,
  FadeInLeft,
} from 'react-native-reanimated';
import * as DocumentPicker from 'expo-document-picker';
import * as ImagePicker from 'expo-image-picker';
import axios from 'axios';

const { width, height: SCREEN_HEIGHT } = Dimensions.get('window');
const CARD_WIDTH = (width - 48) / 2;
const TAB_WIDTH = width - 148;
const TAB_ITEM_WIDTH = (TAB_WIDTH - 4) / 3;

type SortOption = 'default' | 'rating' | 'year' | 'title';
type FilterMediaType = 'all' | 'movie' | 'tv' | 'collection';

const WatchlistCard = React.memo(({
  item,
  activeTab,
  onRemove,
  onPress,
}: {
  item: any;
  activeTab: number;
  onRemove: (id: number, type: 'watchlist' | 'artist' | 'history') => void;
  onPress: (item: any) => void;
}) => {
  const isArtist = activeTab === 1;
  const { colors } = useAppTheme();
  const imagePath = !isArtist
    ? (item.poster_path || item.backdrop_path || null)
    : (item.profile_path || item.poster_path || null);
  const imageUrl = imagePath ? getImageUrl(imagePath, 'w342') : null;

  const title = !isArtist ? item.title || item.name : item.name;
  const subtitle = !isArtist ? '' : item.known_for_department || 'Artist';
  const itemType = activeTab === 0 ? 'watchlist' : activeTab === 1 ? 'artist' : 'history';
  const entryDateLabel = !isArtist
    ? formatLibraryItemDate(resolveLibraryTimestamp(item, activeTab === 2 ? 'history' : 'watchlist'))
    : null;
  const releaseYear = !isArtist && (item.release_date || item.first_air_date)
    ? String(item.release_date || item.first_air_date).slice(0, 4)
    : null;
  const mediaDateSubtext = !isArtist
    ? [releaseYear, entryDateLabel].filter(Boolean).join(' • ')
    : null;

  return (
    <View style={styles.cardWrapper}>
      <Pressable
        onPress={() => onPress(item)}
        style={({ pressed }) => [styles.cardContainer, { backgroundColor: colors.surfaceContainer }, pressed && { opacity: 0.85 }]}
      >
        {imageUrl ? (
          <Image
            source={{ uri: imageUrl }}
            style={[styles.cardImage, { backgroundColor: colors.surfaceContainerHigh }]}
            contentFit="cover"
            recyclingKey={`${itemType}-${item.id}-${imageUrl}`}
            cachePolicy="disk"
          />
        ) : (
          <View style={[styles.cardImage, { backgroundColor: colors.surfaceContainerHigh, justifyContent: 'center', alignItems: 'center' }]}>
            <Ionicons name={isArtist ? 'person' : 'film-outline'} size={38} color={colors.textSecondary} />
          </View>
        )}
        <LinearGradient colors={['transparent', 'rgba(21, 23, 21, 0.8)']} style={styles.cardGradient} />
        <View style={styles.cardContent}>
          <Text style={styles.cardTitle} numberOfLines={2}>{title}</Text>
          {subtitle ? (
            <Text style={styles.cardSubtitle} numberOfLines={1}>{subtitle}</Text>
          ) : mediaDateSubtext ? (
            <Text style={styles.cardDateSubtitle} numberOfLines={1}>{mediaDateSubtext}</Text>
          ) : null}
        </View>

        <Pressable
          style={({ pressed }) => [styles.unsaveButton, pressed && { opacity: 0.6 }]}
          onPress={() => onRemove(item.id, itemType)}
          hitSlop={{ top: 10, bottom: 10, left: 10, right: 10 }}
        >
          <View style={styles.unsaveCircle}>
            <Ionicons name="close" size={15} color="#FFF" />
          </View>
        </Pressable>
      </Pressable>
    </View>
  );
}, (prevProps, nextProps) => {
  return prevProps.item.id === nextProps.item.id &&
    prevProps.item.profile_path === nextProps.item.profile_path &&
    prevProps.item.poster_path === nextProps.item.poster_path &&
    prevProps.item.known_for_department === nextProps.item.known_for_department &&
    prevProps.item.title === nextProps.item.title &&
    prevProps.item.name === nextProps.item.name &&
    prevProps.item.added_at === nextProps.item.added_at &&
    prevProps.item.watchedAt === nextProps.item.watchedAt &&
    prevProps.item.created_at === nextProps.item.created_at &&
    prevProps.activeTab === nextProps.activeTab;
});

/* =========================================================================
   MEMOIZED SUB-COMPONENTS (Isolated Micro-rendering)
   ========================================================================= */

interface WatchlistHeaderTabsProps {
  activeTab: number;
  animatedTabStyle: any;
  animatedHeaderStyle: any;
  animatedGradientStyle: any;
  insetsTop: number;
  count: number;
  isSearchOpen: boolean;
  searchQuery: string;
  onTabChange: (index: number) => void;
  onToggleSearch: () => void;
  onChangeSearchQuery: (text: string) => void;
  onOpenOptions: () => void;
}

const WatchlistHeaderTabs = React.memo(({
  activeTab,
  animatedTabStyle,
  animatedHeaderStyle,
  animatedGradientStyle,
  insetsTop,
  count,
  isSearchOpen,
  searchQuery,
  onTabChange,
  onToggleSearch,
  onChangeSearchQuery,
  onOpenOptions,
}: WatchlistHeaderTabsProps) => {
  const { colors, isDark } = useAppTheme();

  return (
    <View
      style={{ position: 'absolute', top: 0, left: 0, right: 0, paddingTop: insetsTop + 2, zIndex: 100 }}
      pointerEvents="box-none"
    >
      <Animated.View
        style={[{ position: 'absolute', top: 0, left: 0, right: 0 }, animatedGradientStyle]}
        pointerEvents="none"
      >
        <LinearGradient
          colors={
            isDark
              ? ['#121212', 'rgba(18, 18, 18, 0.94)', 'rgba(18, 18, 18, 0.72)', 'transparent']
              : [colors.background, colors.background, `${colors.background}B8`, 'transparent']
          }
          locations={[0, 0.48, 0.78, 1]}
          style={StyleSheet.absoluteFill}
        />
      </Animated.View>

      <Animated.View style={[styles.headerContainer, animatedHeaderStyle]} pointerEvents="box-none">
        <View style={styles.headerTitleRow}>
          <Text style={[styles.header, { color: colors.text }]}>My Library</Text>
          <View style={[styles.countBadge, { backgroundColor: colors.surfaceContainer }]}>
            <Text style={[styles.countBadgeText, { color: colors.textSecondary }]}>{count}</Text>
          </View>
        </View>
      </Animated.View>

      {/* Tabs */}
      <View style={styles.tabWrapper}>
        <TouchableOpacity
          activeOpacity={0.8}
          onPress={onToggleSearch}
          style={[
            styles.headerIconButton,
            { backgroundColor: isSearchOpen ? colors.primary : colors.surfaceContainer },
          ]}
        >
          <Ionicons name={isSearchOpen ? 'close' : 'search'} size={18} color={isSearchOpen ? colors.onPrimary : colors.text} />
        </TouchableOpacity>

        <View style={[styles.tabContainer, { backgroundColor: colors.surfaceContainer }]}>
          <Animated.View style={[styles.activePill, animatedTabStyle, { backgroundColor: colors.primary }]} />
          <TouchableOpacity activeOpacity={0.95} style={styles.tabButton} onPress={() => onTabChange(0)}>
            <Text style={[styles.tabText, { color: activeTab === 0 ? colors.onPrimary : colors.textSecondary }]}>Watchlist</Text>
          </TouchableOpacity>

          <TouchableOpacity activeOpacity={0.95} style={styles.tabButton} onPress={() => onTabChange(1)}>
            <Text style={[styles.tabText, { color: activeTab === 1 ? colors.onPrimary : colors.textSecondary }]}>Artists</Text>
          </TouchableOpacity>

          <TouchableOpacity activeOpacity={0.95} style={styles.tabButton} onPress={() => onTabChange(2)}>
            <Text style={[styles.tabText, { color: activeTab === 2 ? colors.onPrimary : colors.textSecondary }]}>Watched</Text>
          </TouchableOpacity>
        </View>

        <TouchableOpacity
          activeOpacity={0.8}
          onPress={onOpenOptions}
          style={[styles.headerIconButton, { backgroundColor: colors.surfaceContainer }]}
        >
          <Feather name="more-vertical" size={20} color={colors.text} />
        </TouchableOpacity>
      </View>

      {/* Search Bar */}
      {isSearchOpen && (
        <Animated.View entering={FadeInDown.duration(200)} style={[styles.searchBarContainer, { backgroundColor: colors.surfaceContainer }]}>
          <Ionicons name="search" size={16} color={colors.textSecondary} style={{ marginLeft: 14 }} />
          <TextInput
            style={[styles.searchInput, { color: colors.text }]}
            placeholder="Search library..."
            placeholderTextColor={colors.textSecondary}
            value={searchQuery}
            onChangeText={onChangeSearchQuery}
            returnKeyType="search"
            autoFocus
            autoCapitalize="none"
            autoCorrect={false}
          />
          {searchQuery ? (
            <TouchableOpacity onPress={() => onChangeSearchQuery('')} style={{ padding: 8, marginRight: 4 }}>
              <Ionicons name="close-circle" size={18} color={colors.textSecondary} />
            </TouchableOpacity>
          ) : null}
        </Animated.View>
      )}
    </View>
  );
});

interface WatchlistFilterDockProps {
  activeTab: number;
  bottomInset: number;
  animatedFilterStyle: any;
  sortBy: SortOption;
  sortDirection: 'desc' | 'asc';
  isByDateActive: boolean;
  selectedMediaType: FilterMediaType;
  selectedGenreIds: number[];
  onOpenSort: () => void;
  onToggleByDate: () => void;
  onSelectMediaType: (type: FilterMediaType) => void;
  onToggleGenre: (id: number) => void;
}

const WatchlistFilterDock = React.memo(({
  activeTab,
  bottomInset,
  animatedFilterStyle,
  sortBy,
  sortDirection,
  isByDateActive,
  selectedMediaType,
  selectedGenreIds,
  onOpenSort,
  onToggleByDate,
  onSelectMediaType,
  onToggleGenre,
}: WatchlistFilterDockProps) => {
  const { colors } = useAppTheme();
  const scrollRef = useRef<any>(null);
  const scrollXRef = useRef(0);
  const scrollByStep = useCallback((direction: -1 | 1) => {
    const nextX = Math.max(0, scrollXRef.current + direction * 240);
    scrollRef.current?.scrollTo({ x: nextX, animated: true });
    scrollXRef.current = nextX;
  }, []);
  if (activeTab !== 0 && activeTab !== 2) return null;

  return (
    <Animated.View
      style={[
        styles.filterSection,
        {
          bottom: bottomInset + 95,
          backgroundColor: colors.surfaceContainer,
          borderWidth: 1,
          borderColor: colors.border,
        },
        Platform.OS === 'web' && styles.filterSectionWebRow,
        animatedFilterStyle,
      ]}
      collapsable={false}
    >
      {Platform.OS === 'web' && (
        <TouchableOpacity
          activeOpacity={0.75}
          onPress={() => scrollByStep(-1)}
          accessibilityLabel="Scroll genres left"
          style={[styles.filterWebArrowBtn, { borderColor: colors.border }]}
        >
          <Ionicons name="chevron-back" size={16} color={colors.text} />
        </TouchableOpacity>
      )}
      <ScrollView
        ref={scrollRef}
        horizontal
        showsHorizontalScrollIndicator={false}
        style={Platform.OS === 'web' ? { flex: 1, minWidth: 0, marginHorizontal: 4 } : { marginHorizontal: 12 }}
        contentContainerStyle={styles.filterScrollContent}
        onScroll={(e) => {
          scrollXRef.current = e.nativeEvent.contentOffset.x;
        }}
        scrollEventThrottle={32}
      >
        <TouchableOpacity
          activeOpacity={0.8}
          style={[
            styles.filterChip,
            sortBy !== 'default' && { backgroundColor: colors.primary },
          ]}
          onPress={onOpenSort}
        >
          <MaterialIcons name="sort" size={16} color={sortBy !== 'default' ? colors.onPrimary : colors.textSecondary} />
          <Text style={[styles.filterChipText, { color: colors.textSecondary }, sortBy !== 'default' && { color: colors.onPrimary }]}>
            {sortBy === 'default'
              ? 'Sort'
              : sortBy === 'rating'
              ? `Rating (${sortDirection.toUpperCase()})`
              : sortBy === 'year'
              ? `Year (${sortDirection.toUpperCase()})`
              : `Title (${sortDirection.toUpperCase()})`}
          </Text>
        </TouchableOpacity>

        <TouchableOpacity
          activeOpacity={0.8}
          style={[
            styles.filterChip,
            isByDateActive && { backgroundColor: colors.primary },
          ]}
          onPress={onToggleByDate}
        >
          <Ionicons
            name="calendar-outline"
            size={14}
            color={isByDateActive ? colors.onPrimary : colors.textSecondary}
          />
          <Text style={[styles.filterChipText, { color: colors.textSecondary }, isByDateActive && { color: colors.onPrimary }]}>
            By Date
          </Text>
        </TouchableOpacity>

        <View style={[styles.chipDivider, { backgroundColor: colors.divider }]} />

        <TouchableOpacity
          activeOpacity={0.8}
          style={[styles.filterChip, selectedMediaType === 'all' && { backgroundColor: colors.primary }]}
          onPress={() => onSelectMediaType('all')}
        >
          <Text style={[styles.filterChipText, { color: colors.textSecondary }, selectedMediaType === 'all' && { color: colors.onPrimary }]}>
            All
          </Text>
        </TouchableOpacity>

        <TouchableOpacity
          activeOpacity={0.8}
          style={[styles.filterChip, selectedMediaType === 'movie' && { backgroundColor: colors.primary }]}
          onPress={() => onSelectMediaType(selectedMediaType === 'movie' ? 'all' : 'movie')}
        >
          <Ionicons
            name="film-outline"
            size={14}
            color={selectedMediaType === 'movie' ? colors.onPrimary : colors.textSecondary}
          />
          <Text style={[styles.filterChipText, { color: colors.textSecondary }, selectedMediaType === 'movie' && { color: colors.onPrimary }]}>
            Movies
          </Text>
        </TouchableOpacity>

        <TouchableOpacity
          activeOpacity={0.8}
          style={[styles.filterChip, selectedMediaType === 'tv' && { backgroundColor: colors.primary }]}
          onPress={() => onSelectMediaType(selectedMediaType === 'tv' ? 'all' : 'tv')}
        >
          <Ionicons
            name="tv-outline"
            size={14}
            color={selectedMediaType === 'tv' ? colors.onPrimary : colors.textSecondary}
          />
          <Text style={[styles.filterChipText, { color: colors.textSecondary }, selectedMediaType === 'tv' && { color: colors.onPrimary }]}>
            Series
          </Text>
        </TouchableOpacity>

        <TouchableOpacity
          activeOpacity={0.8}
          style={[styles.filterChip, selectedMediaType === 'collection' && { backgroundColor: colors.primary }]}
          onPress={() => onSelectMediaType(selectedMediaType === 'collection' ? 'all' : 'collection')}
        >
          <Ionicons
            name="albums-outline"
            size={14}
            color={selectedMediaType === 'collection' ? colors.onPrimary : colors.textSecondary}
          />
          <Text style={[styles.filterChipText, { color: colors.textSecondary }, selectedMediaType === 'collection' && { color: colors.onPrimary }]}>
            Collections
          </Text>
        </TouchableOpacity>

        <View style={[styles.chipDivider, { backgroundColor: colors.divider }]} />

        {GENRE_OPTIONS.map((g) => {
          const isSelected = selectedGenreIds.includes(g.id);
          return (
            <TouchableOpacity
              key={g.id}
              activeOpacity={0.8}
              style={[styles.filterChip, isSelected && { backgroundColor: colors.primary }]}
              onPress={() => onToggleGenre(g.id)}
            >
              <Text style={{ fontSize: 13 }}>{g.emoji}</Text>
              <Text style={[styles.filterChipText, { color: colors.textSecondary }, isSelected && { color: colors.onPrimary }]}>
                {g.label}
              </Text>
              {isSelected && <Ionicons name="close" size={14} color={colors.onPrimary} />}
            </TouchableOpacity>
          );
        })}
      </ScrollView>
      {Platform.OS === 'web' && (
        <TouchableOpacity
          activeOpacity={0.75}
          onPress={() => scrollByStep(1)}
          accessibilityLabel="Scroll genres right"
          style={[styles.filterWebArrowBtn, { borderColor: colors.border }]}
        >
          <Ionicons name="chevron-forward" size={16} color={colors.text} />
        </TouchableOpacity>
      )}
    </Animated.View>
  );
});

/* =========================================================================
   MAIN WATCHLIST PAGE
   ========================================================================= */

const WatchListPage = () => {
  const insets = useSafeAreaInsets();
  const router = useRouter();
  const { colors, isDark } = useAppTheme();

  const [activeTab, setActiveTab] = useState(0);
  const activeTabRef = useRef(activeTab);
  activeTabRef.current = activeTab;
  const [slideDirection, setSlideDirection] = useState<'forward' | 'backward'>('forward');

  const [watchlist, setWatchlist] = useState<any[]>([]);
  const [artists, setArtists] = useState<any[]>([]);
  const attemptedArtistImageLookups = useRef(new Set<number>());
  const [watched, setWatched] = useState<any[]>([]);
  const [nsfwFilterEnabled, setNsfwFilterEnabled] = useState(GLOBAL_CONFIG.nsfwFilterEnabled);
  const [loading, setLoading] = useState(true);

  const [isSearchOpen, setIsSearchOpen] = useState(false);
  const [searchQuery, setSearchQuery] = useState('');
  const [selectedMediaType, setSelectedMediaType] = useState<FilterMediaType>('all');
  const [selectedGenreIds, setSelectedGenreIds] = useState<number[]>([]);

  const headerTranslateYAnim = useSharedValue(0);
  const headerOpacityAnim = useSharedValue(1);
  const searchBarAnim = useSharedValue(0);

  useEffect(() => {
    searchBarAnim.value = withTiming(isSearchOpen ? 1 : 0, { duration: 220 });
  }, [isSearchOpen, searchBarAnim]);

  const animatedHeaderStyle = useAnimatedStyle(() => ({
    opacity: headerOpacityAnim.value,
    transform: [{ translateY: headerTranslateYAnim.value }],
  }));

  const animatedSearchSpacerStyle = useAnimatedStyle(() => ({
    height: searchBarAnim.value * 56,
  }));

  const animatedTopGradientStyle = useAnimatedStyle(() => ({
    height: insets.top + 132 + searchBarAnim.value * 58,
  }));

  const [sortBy, setSortBy] = useState<SortOption>('default');
  const [sortDirection, setSortDirection] = useState<'desc' | 'asc'>('desc');
  const [groupByDate, setGroupByDate] = useState(true);

  const [isOptionsMenuOpen, setIsOptionsMenuOpen] = useState(false);
  const [isImportModalOpen, setIsImportModalOpen] = useState(false);
  const [isSortModalOpen, setIsSortModalOpen] = useState(false);
  const [isLinkModalVisible, setIsLinkModalVisible] = useState(false);
  const [syncLinkInput, setSyncLinkInput] = useState('');
  const [syncing, setSyncing] = useState(false);
  const [syncProgress, setSyncProgress] = useState('');

  const [importSummary, setImportSummary] = useState<{
    visible: boolean;
    total: number;
    added: number;
    existing: number;
    missed: string[];
  }>({ visible: false, total: 0, added: 0, existing: 0, missed: [] });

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

  const showDialog = useCallback((config: {
    title: string;
    message?: string;
    type?: 'info' | 'success' | 'warning' | 'danger';
    buttons?: DialogButton[];
    iconName?: string;
  }) => {
    setDialogConfig({ ...config, visible: true });
  }, []);

  const tabPosition = useSharedValue(0);
  const filterTranslateY = useSharedValue(0);
  const filterOpacity = useSharedValue(1);
  const filterScale = useSharedValue(1);
  const scrollTimeout = useRef<any>(null);

  const animatedFilterStyle = useAnimatedStyle(() => ({
    transform: [{ translateY: filterTranslateY.value }, { scale: filterScale.value }],
    opacity: filterOpacity.value,
  }));

  const flatListRef = useRef<any>(null);

  useEffect(() => {
    let active = true;
    AsyncStorage.getItem('settings_nsfw').then((raw) => {
      if (active && raw !== null) {
        const enabled = JSON.parse(raw) === true;
        setNsfwFilterEnabled(enabled);
        setGlobalConfig('nsfwFilterEnabled', enabled);
      }
    }).catch(() => {});
    const settingListener = DeviceEventEmitter.addListener('watcher_nsfw_setting_changed', (enabled: boolean) => {
      setNsfwFilterEnabled(enabled);
      setGlobalConfig('nsfwFilterEnabled', enabled);
    });
    return () => { active = false; settingListener.remove(); };
  }, []);

  const loadData = useCallback(async () => {
    try {
      setWatchlist(getSavedItems('watchlist'));
      setArtists(getSavedItems('artist'));
      setWatched(getSavedItems('history'));
      runDailyAutoSync();
    } catch (error) {
      console.error('Failed to load library data', error);
    } finally {
      setLoading(false);
    }
  }, []);

  const [isPullRefreshing, setIsPullRefreshing] = useState(false);

  const handlePullToRefresh = useCallback(async () => {
    setIsPullRefreshing(true);
    try {
      console.log('[Watchlist] Pull to refresh: syncing with cloud...');
      const user = await cloudSync.getAuthUser();
      if (user) {
        const syncRes = await pollCloudChangesWithResult({ ignoreBackoff: true });
        console.log('[Watchlist] Cloud sync finished:', syncRes);
      }
      await loadData();
    } catch (error) {
      console.warn('[Watchlist] Pull to refresh sync error:', error);
    } finally {
      setIsPullRefreshing(false);
    }
  }, [loadData]);

  useFocusEffect(
    useCallback(() => {
      loadData();
      void pollCloudChangesIfStale(10000);
    }, [loadData])
  );

  useEffect(() => subscribeToSavedItemsChanges((type) => {
    if (type === 'watchlist') setWatchlist(getSavedItems('watchlist'));
    else if (type === 'artist') setArtists(getSavedItems('artist'));
    else if (type === 'history') setWatched(getSavedItems('history'));
  }), []);

  useEffect(() => {
    if (activeTab !== 1) return;

    const pending = artists
      .filter((artist) => {
        const id = Number(artist?.id);
        if (artist?.profile_path || artist?.poster_path || !Number.isInteger(id) || id <= 0 || attemptedArtistImageLookups.current.has(id)) {
          return false;
        }
        attemptedArtistImageLookups.current.add(id);
        return true;
      })
      .slice(0, 24);
    if (pending.length === 0) return;

    let cancelled = false;
    const inFlightIds = new Set(pending.map((artist) => Number(artist.id)));
    const resolveImages = async () => {
      const details = await Promise.allSettled(pending.map((artist) =>
        getPersonDetails(Number(artist.id), { priority: 'high', throwOnError: true }),
      ));
      if (cancelled) return;
      const unresolved: { artist: any; detailsError?: unknown }[] = [];

      details.forEach((result, index) => {
        const artist = pending[index];
        const id = Number(artist.id);
        if (result.status === 'fulfilled' && result.value?.profile_path) {
          inFlightIds.delete(id);
          const savedArtist = getSavedItems('artist').find((item) => Number(item.id) === id);
          if (savedArtist && !savedArtist.profile_path) {
            addSavedItem({
              ...savedArtist,
              profile_path: result.value.profile_path,
              known_for_department: savedArtist.known_for_department || result.value.known_for_department,
            }, 'artist');
          }
        } else {
          unresolved.push({ artist, detailsError: result.status === 'rejected' ? result.reason : undefined });
        }
      });

      if (unresolved.length === 0) return;

      // Profile photos are conditional on the detail response; batch all of
      // those fallback image requests together as a second API round trip.
      const images = await Promise.allSettled(unresolved.map(({ artist }) =>
        getPersonImages(Number(artist.id), { priority: 'high', throwOnError: true }),
      ));
      if (cancelled) return;
      images.forEach((result, index) => {
        const { artist, detailsError } = unresolved[index];
        const id = Number(artist.id);
        inFlightIds.delete(id);
        if (result.status === 'rejected') {
          console.warn(`[Watchlist] Failed to load TMDB profile image for person ${id}:`, result.reason);
          attemptedArtistImageLookups.current.delete(id);
          return;
        }
        const profilePath = result.value.find((image) => image.file_path)?.file_path || null;
        if (profilePath) {
          const savedArtist = getSavedItems('artist').find((item) => Number(item.id) === id);
          if (savedArtist && !savedArtist.profile_path) {
            addSavedItem({ ...savedArtist, profile_path: profilePath }, 'artist');
          }
        } else if (detailsError) {
          console.warn(`[Watchlist] Could not resolve TMDB profile image for person ${id}:`, detailsError);
          attemptedArtistImageLookups.current.delete(id);
        }
      });
    };

    void resolveImages().catch((error) => console.warn('[Watchlist] TMDB artist image lookup failed:', error));
    return () => {
      cancelled = true;
      inFlightIds.forEach((id) => attemptedArtistImageLookups.current.delete(id));
    };
  }, [activeTab, artists]);

  const runDailyAutoSync = async () => {
    try {
      const url = await AsyncStorage.getItem('sync_url');
      if (!url) return;
      const lastSync = await AsyncStorage.getItem('last_sync_date');
      const today = new Date().toDateString();
      if (lastSync !== today) {
        await triggerExtraction('extract_url', { url }, true);
        await AsyncStorage.setItem('last_sync_date', today);
      }
    } catch (e) {}
  };

  const handleSyncMovies = async (titles: { title: string, year: string | null }[]) => {
    let addedCount = 0;
    let existingCount = 0;
    let missedTitles: string[] = [];

    const currentList = getSavedItems('watchlist');

    setSyncProgress(`Checking ${titles.length} titles on TMDB...`);
    const searchResults = await Promise.allSettled(titles.map(({ title }) => searchTMDB(title)));
    searchResults.forEach((result, index) => {
      const match = result.status === 'fulfilled' ? result.value.find((item) => item.poster_path) : null;
      if (match) {
        const exists = currentList.some((item: any) => item.id === match.id);
        if (!exists) {
          currentList.unshift(match);
          addedCount++;
        } else {
          existingCount++;
        }
      } else {
        missedTitles.push(titles[index].title);
      }
    });

    currentList.forEach((item: any) => addSavedItem(item, 'watchlist'));
    setWatchlist(currentList);
    syncSavedStore();
    setSyncProgress('');
    return { addedCount, existingCount, missedTitles };
  };

  const triggerExtraction = async (action: string, payload: any, silent = false) => {
    setIsImportModalOpen(false);
    if (!silent) {
      setSyncing(true);
      setSyncProgress('Extracting titles...');
    }
    try {
      const response = await axios.post(
        'https://watcher-api-rho.vercel.app/api/gemini',
        {
          action,
          ...payload,
          customApiKey: GLOBAL_CONFIG.customApiKey,
        },
        await withApiAuth({ timeout: 25000 }),
      );

      if (response.data.results && response.data.results.length > 0) {
        const { addedCount, existingCount, missedTitles } = await handleSyncMovies(response.data.results);
        if (!silent) {
          setImportSummary({
            visible: true,
            total: response.data.results.length,
            added: addedCount,
            existing: existingCount,
            missed: missedTitles,
          });
        }
      } else {
        if (!silent) showDialog({ title: "No movies found", message: "Could not find any readable titles.", type: "warning" });
      }
    } catch (e: any) {
      if (!silent) showDialog({ title: "Sync Failed", message: e.response?.data?.error || e.message || "Failed to sync movies.", type: "danger" });
    } finally {
      if (!silent) {
        setSyncing(false);
        setSyncProgress('');
      }
    }
  };

  const handleAddLink = async () => {
    setIsImportModalOpen(false);
    try {
      const savedUrl = await AsyncStorage.getItem('sync_url');
      setSyncLinkInput(savedUrl || '');
    } catch (e) {}
    setIsLinkModalVisible(true);
  };

  const handleSaveAndSyncLink = async () => {
    const trimmedUrl = syncLinkInput.trim();
    if (!trimmedUrl) {
      showDialog({ title: "Error", message: "Please enter a valid URL.", type: "warning" });
      return;
    }
    setIsLinkModalVisible(false);
    try {
      await AsyncStorage.setItem('sync_url', trimmedUrl);
      triggerExtraction('extract_url', { url: trimmedUrl });
    } catch (e) {}
  };

  const extractMoviesFromText = (text: string) => {
    const lines = text.split('\n');
    const results: { title: string, year: string | null }[] = [];
    const yearRegex = /(?:\s*\(?(\d{4})\)?\s*)$/;

    for (let line of lines) {
      let cleanLine = line.trim();
      if (!cleanLine) continue;

      cleanLine = cleanLine.replace(/^[\d\.\-\*]+\s*/, '');
      const match = cleanLine.match(yearRegex);
      let year = null;
      let title = cleanLine;

      if (match) {
        year = match[1];
        title = cleanLine.replace(yearRegex, '').trim();
        title = title.replace(/[\,\-]\s*$/, '').trim();
      }

      if (title) results.push({ title, year });
    }
    return results;
  };

  const handleImportFile = async () => {
    setIsImportModalOpen(false);
    try {
      const result = await DocumentPicker.getDocumentAsync({
        type: '*/*',
        copyToCacheDirectory: true,
      });

      if (result.canceled || !result.assets || result.assets.length === 0) return;

      const fileUri = result.assets[0].uri;
      const response = await fetch(fileUri);
      let text = await response.text();

      if (text.length > 50000) text = text.substring(0, 50000);

      setSyncing(true);
      setSyncProgress('Analyzing file...');

      let extractedMovies: Array<{ title: string; year: string | null }> = [];

      try {
        const parsedJson = JSON.parse(text);
        if (Array.isArray(parsedJson)) {
          extractedMovies = parsedJson.map((item: any) => ({
            title: typeof item === 'string' ? item : item.title || item.name || '',
            year: item.year ? String(item.year) : null,
          })).filter((item: any) => item.title !== '');
        } else if (parsedJson.watchlist && Array.isArray(parsedJson.watchlist)) {
          extractedMovies = parsedJson.watchlist.map((item: any) => ({
            title: typeof item === 'string' ? item : item.title || item.name || '',
            year: item.year ? String(item.year) : null,
          })).filter((item: any) => item.title !== '');
        } else if (parsedJson.title || parsedJson.name) {
          extractedMovies = [{
            title: parsedJson.title || parsedJson.name,
            year: parsedJson.year ? String(parsedJson.year) : null,
          }];
        }
      } catch (jsonError) {
        extractedMovies = extractMoviesFromText(text);
      }

      if (extractedMovies.length === 0) {
        setSyncing(false);
        showDialog({ title: "No movies found", message: "Could not find readable movie titles.", type: "warning" });
        return;
      }

      const currentWatchlist = getSavedItems('watchlist');
      let addedCount = 0;
      let existingCount = 0;
      const missedTitles: string[] = [];

      setSyncProgress(`Matching ${extractedMovies.length} titles on TMDB...`);
      const searchResults = await Promise.allSettled(extractedMovies.map(({ title }) => searchTMDB(title)));
      searchResults.forEach((result, index) => {
        const searchData = result.status === 'fulfilled' ? result.value : [];
        const topResult = Array.isArray(searchData) ? searchData[0] : (searchData as any)?.results?.[0];
        if (topResult) {
          const alreadyExists = currentWatchlist.some((item: any) => item.id === topResult.id);
          if (!alreadyExists) {
            currentWatchlist.unshift(topResult);
            addedCount++;
          } else {
            existingCount++;
          }
        } else {
          missedTitles.push(extractedMovies[index].title);
        }
      });

      if (addedCount > 0) {
        currentWatchlist.forEach((item: any) => addSavedItem(item, 'watchlist'));
        setWatchlist(currentWatchlist);
        syncSavedStore();
      }

      if (addedCount > 0 || existingCount > 0 || missedTitles.length > 0) {
        setImportSummary({
          visible: true,
          total: extractedMovies.length,
          added: addedCount,
          existing: existingCount,
          missed: missedTitles,
        });
      }
      setSyncing(false);
      setSyncProgress('');
    } catch (e: any) {
      showDialog({ title: "Error Details", message: e.message || "Unknown error occurred.", type: "danger" });
      setSyncing(false);
      setSyncProgress('');
    }
  };

  const handleImportImage = async () => {
    setIsImportModalOpen(false);
    try {
      const result = await ImagePicker.launchImageLibraryAsync({
        mediaTypes: ['images'],
        base64: true,
        quality: 0.8,
      });

      if (result.canceled || !result.assets[0] || !result.assets[0].base64) return;

      triggerExtraction('extract_image', {
        imageBase64: result.assets[0].base64,
        mimeType: result.assets[0].mimeType || 'image/jpeg',
      });
    } catch (e) {
      showDialog({ title: "Error", message: "Failed to read image.", type: "danger" });
    }
  };

  const handleTabChange = useCallback((index: number) => {
    if (activeTabRef.current === index) return;
    setSlideDirection(index > activeTabRef.current ? 'forward' : 'backward');
    setActiveTab(index);
    tabPosition.value = withSpring(index * TAB_ITEM_WIDTH, { damping: 15, stiffness: 120 });
    // Instantly resets scroll position to top on tab switch
    try {
      flatListRef.current?.scrollToOffset?.({ offset: 0, animated: false });
    } catch {}
  }, [tabPosition]);

  const animatedTabStyle = useAnimatedStyle(() => ({
    transform: [{ translateX: tabPosition.value }],
  }));

  // PanResponder to detect Left and Right swipes across the content area to switch tabs
  const panResponder = useMemo(
    () =>
      PanResponder.create({
        onStartShouldSetPanResponder: () => false,
        onMoveShouldSetPanResponder: (_, gesture) => {
          // Dominant horizontal swipe (> 1.6x vertical) and distance > 18px
          return Math.abs(gesture.dx) > 18 && Math.abs(gesture.dx) > Math.abs(gesture.dy) * 1.6;
        },
        onPanResponderRelease: (_, gesture) => {
          const isSwipeLeft = gesture.dx < -35 && (gesture.vx < -0.15 || gesture.dx < -60);
          const isSwipeRight = gesture.dx > 35 && (gesture.vx > 0.15 || gesture.dx > 60);

          if (isSwipeLeft && activeTabRef.current < 2) {
            handleTabChange(activeTabRef.current + 1);
          } else if (isSwipeRight && activeTabRef.current > 0) {
            handleTabChange(activeTabRef.current - 1);
          }
        },
      }),
    [handleTabChange]
  );

  const handleRemove = useCallback((id: number, type: 'watchlist' | 'artist' | 'history') => {
    if (type === 'watchlist') {
      setWatchlist(prev => prev.filter(item => item.id !== id));
      removeSavedItem(id, 'watchlist');
    } else if (type === 'artist') {
      setArtists(prev => prev.filter(item => item.id !== id));
      removeSavedItem(id, 'artist');
    } else if (type === 'history') {
      setWatched(prev => prev.filter(item => item.id !== id));
      removeSavedItem(id, 'history');
    }
    syncSavedStore();
  }, []);

  const handleClearAll = () => {
    setIsOptionsMenuOpen(false);
    const tabName = activeTab === 0 ? "Watchlist" : activeTab === 1 ? "Favorite Artists" : "Watch History";
    showDialog({
      title: `Clear ${tabName}`,
      message: `Are you sure you want to delete all items from your ${tabName}? This cannot be undone.`,
      type: 'danger',
      buttons: [
        { text: "Cancel", style: "cancel" },
        {
          text: "Clear All",
          style: "destructive",
          onPress: async () => {
            if (activeTab === 0) { setWatchlist([]); clearSavedItems('watchlist'); }
            if (activeTab === 1) { setArtists([]); clearSavedItems('artist'); }
            if (activeTab === 2) { setWatched([]); clearSavedItems('history'); }
            syncSavedStore();
          },
        },
      ],
    });
  };

  // Two-stage memoization to prevent cross-tab recalculation overhead
  const rawCurrentList = useMemo(() => {
    if (activeTab === 0) {
      return nsfwFilterEnabled ? watchlist.filter(item => !isAdultContent(item)) : watchlist;
    }
    if (activeTab === 1) {
      return artists;
    }
    return watched;
  }, [activeTab, watchlist, artists, watched, nsfwFilterEnabled]);

  const filteredCurrentList = useMemo(() => {
    let list = rawCurrentList;

    if (searchQuery.trim()) {
      const q = searchQuery.toLowerCase().trim();
      list = list.filter((item: any) => {
        const title = (item.title || item.name || '').toLowerCase();
        return title.includes(q);
      });
    }

    if (activeTab === 0 || activeTab === 2) {
      if (selectedMediaType === 'movie') {
        list = list.filter((item: any) => item.media_type === 'movie' || (!item.first_air_date && item.media_type !== 'collection' && item.media_type !== 'tv'));
      } else if (selectedMediaType === 'tv') {
        list = list.filter((item: any) => item.media_type === 'tv' || item.first_air_date);
      } else if (selectedMediaType === 'collection') {
        list = list.filter((item: any) => item.media_type === 'collection');
      }

      if (selectedGenreIds.length > 0) {
        list = list.filter(item => {
          if (item.genre_ids && Array.isArray(item.genre_ids)) {
            return selectedGenreIds.some(id => item.genre_ids.includes(id));
          }
          if (item.genres && Array.isArray(item.genres)) {
            return selectedGenreIds.some(id => item.genres.some((g: any) => g.id === id));
          }
          return false;
        });
      }
    }

    if (sortBy === 'default') {
      const mode = activeTab === 2 ? 'history' : 'watchlist';
      const hasTimestamps = list.some((item: any) => resolveLibraryTimestamp(item, mode) !== null);
      if (hasTimestamps) {
        return [...list].sort((a: any, b: any) => {
          const tA = resolveLibraryTimestamp(a, mode) ?? 0;
          const tB = resolveLibraryTimestamp(b, mode) ?? 0;
          if (tA && tB && tA !== tB) {
            return sortDirection === 'asc' ? tA - tB : tB - tA;
          }
          if (tA && !tB) return sortDirection === 'asc' ? 1 : -1;
          if (!tA && tB) return sortDirection === 'asc' ? -1 : 1;
          return 0;
        });
      }
      return sortDirection === 'asc' ? [...list].reverse() : list;
    }

    return [...list].sort((a, b) => {
      if (sortBy === 'year') {
        const yearA = new Date(a.release_date || a.first_air_date || 0).getFullYear();
        const yearB = new Date(b.release_date || b.first_air_date || 0).getFullYear();
        return sortDirection === 'desc' ? yearB - yearA : yearA - yearB;
      }
      if (sortBy === 'rating') {
        const ratingA = a.vote_average || 0;
        const ratingB = b.vote_average || 0;
        return sortDirection === 'desc' ? ratingB - ratingA : ratingA - ratingB;
      }
      if (sortBy === 'title') {
        const titleA = (a.title || a.name || '').toLowerCase();
        const titleB = (b.title || b.name || '').toLowerCase();
        return sortDirection === 'desc'
          ? titleB.localeCompare(titleA)
          : titleA.localeCompare(titleB);
      }
      return 0;
    });
  }, [rawCurrentList, activeTab, searchQuery, selectedMediaType, selectedGenreIds, sortBy, sortDirection]);

  const handleCardPress = useCallback((item: any) => {
    if (activeTab === 1 || item.profile_path !== undefined || item.known_for_department) {
      warmPaletteForMedia(item);
      router.push(`/cast/${item.id}`);
    } else if (item.media_type === 'collection') {
      warmPaletteForMedia(item);
      router.push(`/collection/${item.id}?name=${encodeURIComponent(item.name)}`);
    } else if (item.media_type === 'movie' || item.media_type === 'tv' || item.title || item.name) {
      warmPaletteForMedia(item);
      const mType = item.media_type || (item.first_air_date || item.number_of_seasons ? 'tv' : 'movie');
      router.push({
        pathname: `/movie/${item.id}`,
        params: {
          media_type: mType,
          title: item.title || item.name || '',
          poster_path: item.poster_path || '',
          backdrop_path: item.backdrop_path || '',
          overview: item.overview || '',
          release_date: item.release_date || item.first_air_date || '',
          vote_average: item.vote_average ? String(item.vote_average) : '',
        },
      });
    }
  }, [router, activeTab]);

  const shouldGroupByDate = (activeTab === 0 || activeTab === 2) && sortBy === 'default' && groupByDate;
  const listEntries = useMemo(() => {
    return buildPairedWatchlistEntries(filteredCurrentList, {
      groupByDate: shouldGroupByDate,
      mode: activeTab === 2 ? 'history' : 'watchlist',
      tabKey: activeTab,
    });
  }, [filteredCurrentList, shouldGroupByDate, activeTab]);

  const handleToggleByDate = useCallback(() => {
    if (sortBy !== 'default') {
      setSortBy('default');
      setGroupByDate(true);
    } else {
      setGroupByDate((prev) => !prev);
    }
  }, [sortBy]);

  const renderEntry = useCallback(({ item: entry }: { item: WatchlistListEntry<any> }) => {
    if (entry.type === 'header') {
      return (
        <View style={styles.monthHeaderRow}>
          <Text style={[styles.monthHeaderText, { color: colors.textSecondary }]}>
            {entry.label}
          </Text>
          <View style={[styles.monthHeaderRule, { backgroundColor: colors.divider }]} />
          <Text style={[styles.monthHeaderCount, { color: colors.textSecondary }]}>
            {entry.count}
          </Text>
        </View>
      );
    }

    return (
      <View style={styles.pairRow}>
        {entry.items.map((cardItem) => (
          <WatchlistCard
            key={`${activeTab}-${cardItem.id}`}
            item={cardItem}
            activeTab={activeTab}
            onRemove={handleRemove}
            onPress={handleCardPress}
          />
        ))}
      </View>
    );
  }, [activeTab, handleRemove, handleCardPress, colors.divider, colors.textSecondary]);

  const renderGroupByDateToggle = () => {
    if (activeTab !== 0 && activeTab !== 2) return null;
    return (
      <TouchableOpacity
        activeOpacity={0.8}
        style={styles.sheetItem}
        onPress={handleToggleByDate}
      >
        <View style={[styles.sheetIconCircle, { backgroundColor: shouldGroupByDate ? colors.primary + '20' : colors.surfaceContainerHigh }]}>
          <Feather name="calendar" size={18} color={shouldGroupByDate ? colors.primary : colors.textSecondary} />
        </View>
        <View style={{ flex: 1 }}>
          <Text style={[styles.sheetItemTitle, { color: shouldGroupByDate ? colors.primary : colors.text }, shouldGroupByDate && { fontFamily: 'GoogleSansFlex-Bold' }]}>
            Group by Date
          </Text>
          <Text style={[styles.sheetItemSub, { color: colors.textSecondary }]}>
            Section titles by day added or watched
          </Text>
        </View>
        {shouldGroupByDate && <Ionicons name="checkmark" size={20} color={colors.primary} />}
      </TouchableOpacity>
    );
  };

  const handleScroll = useCallback((e: any) => {
    const y = e.nativeEvent.contentOffset.y;
    DeviceEventEmitter.emit('exploreScroll', y);

    if (y <= 0 && headerOpacityAnim.value !== 1) {
      headerTranslateYAnim.value = withTiming(0, { duration: 150 });
      headerOpacityAnim.value = withTiming(1, { duration: 150 });
    } else if (y > 20 && headerOpacityAnim.value !== 0) {
      headerTranslateYAnim.value = withTiming(-10, { duration: 250 });
      headerOpacityAnim.value = withTiming(0, { duration: 250 });
    }

    if (y > 30) {
      if (filterTranslateY.value !== 60) {
        filterTranslateY.value = withTiming(60, { duration: 250 });
        filterOpacity.value = withTiming(0, { duration: 250 });
        filterScale.value = withTiming(0.9, { duration: 250 });
      }
      if (scrollTimeout.current) clearTimeout(scrollTimeout.current);
      scrollTimeout.current = setTimeout(() => {
        filterTranslateY.value = withTiming(0, { duration: 250 });
        filterOpacity.value = withTiming(1, { duration: 250 });
        filterScale.value = withTiming(1, { duration: 250 });
      }, 1500);
    } else {
      if (filterTranslateY.value !== 0) {
        filterTranslateY.value = withTiming(0, { duration: 200 });
        filterOpacity.value = withTiming(1, { duration: 200 });
        filterScale.value = withTiming(1, { duration: 200 });
      }
      if (scrollTimeout.current) clearTimeout(scrollTimeout.current);
    }
  }, [filterOpacity, filterScale, filterTranslateY, headerOpacityAnim, headerTranslateYAnim]);

  const toggleGenre = useCallback((id: number) => {
    setSelectedGenreIds((prev) => (prev.includes(id) ? prev.filter((gid) => gid !== id) : [...prev, id]));
  }, []);

  return (
    <View style={[styles.container, { backgroundColor: colors.background }]}>
      <StatusBar translucent barStyle={isDark ? "light-content" : "dark-content"} backgroundColor="transparent" />

      {/* ── SYNC PROGRESS BANNER ── */}
      {syncing && (
        <View style={styles.syncHubContainer}>
          <View style={[styles.syncingOverlay, { backgroundColor: colors.surfaceContainer }]}>
            <LoadingIndicator size="small" color={colors.primary} />
            <Text style={[styles.syncingText, { color: colors.text }]}>{syncProgress}</Text>
          </View>
        </View>
      )}

      {/* ── MAIN CONTENT LIST WRAPPER WITH HORIZONTAL SWIPE GESTURE ── */}
      <View style={{ flex: 1 }} {...panResponder.panHandlers}>
        <Animated.View
          key={activeTab}
          entering={slideDirection === 'forward' ? FadeInRight.duration(220) : FadeInLeft.duration(220)}
          style={{ flex: 1 }}
        >
          {loading && !syncing ? (
            <View style={styles.loadingContainer}>
              <LoadingIndicator animating={true} size="large" color={colors.primary} />
            </View>
          ) : !syncing && filteredCurrentList.length === 0 ? (
            <ScrollView
              contentContainerStyle={[
                styles.emptyContainer,
                { paddingTop: insets.top + (isSearchOpen ? 184 : 130), flexGrow: 1 },
              ]}
              showsVerticalScrollIndicator={false}
              refreshControl={
                <RefreshControl
                  refreshing={isPullRefreshing}
                  onRefresh={handlePullToRefresh}
                  colors={[colors.primary]}
                  progressBackgroundColor={colors.surfaceContainer}
                  progressViewOffset={insets.top + 60}
                />
              }
            >
              <View style={[styles.emptyIconCircle, { backgroundColor: colors.primaryContainer }]}>
                {activeTab === 0 ? (
                  <MaterialIcons name="movie-filter" size={38} color={colors.primary} />
                ) : activeTab === 1 ? (
                  <Ionicons name="people" size={38} color={colors.primary} />
                ) : (
                  <Feather name="check-circle" size={38} color={colors.primary} />
                )}
              </View>
              <Text style={[styles.emptyText, { color: colors.text }]}>
                {searchQuery || selectedGenreIds.length > 0 || selectedMediaType !== 'all'
                  ? "No matching items found"
                  : activeTab === 0
                    ? "Watchlist Empty"
                    : activeTab === 1
                      ? "No Favorite Artists"
                      : "Nothing Watched Yet"
                }
              </Text>
              <Text style={[styles.emptySubtext, { color: colors.textSecondary }]}>
                {searchQuery || selectedGenreIds.length > 0 || selectedMediaType !== 'all'
                  ? "Try adjusting your search or clearing active filters."
                  : activeTab === 0
                    ? "Tap the bookmark icon on any movie or TV show to save it here."
                    : activeTab === 1
                      ? "Favorite cast & directors to easily track their filmographies."
                      : "Titles you finish or mark as watched will appear in this history."
                }
              </Text>
              {activeTab === 0 && !searchQuery && (
                <TouchableOpacity
                  activeOpacity={0.85}
                  style={styles.emptyActionButton}
                  onPress={() => setIsImportModalOpen(true)}
                >
                  <Feather name="download-cloud" size={16} color={colors.onPrimary} />
                  <Text style={styles.emptyActionText}>Import Existing Watchlist</Text>
                </TouchableOpacity>
              )}
            </ScrollView>
          ) : (
            <LegendList
              ref={flatListRef}
              data={listEntries}
              keyExtractor={(entry) => entry.key}
              getItemType={(entry) => entry.type}
              renderItem={renderEntry}
              recycleItems={true}
              estimatedItemSize={CARD_WIDTH * 1.45}
              drawDistance={SCREEN_HEIGHT}
              ListHeaderComponent={<Animated.View style={animatedSearchSpacerStyle} />}
              contentContainerStyle={[styles.listContent, { paddingTop: insets.top + 116 }]}
              showsVerticalScrollIndicator={false}
              scrollEventThrottle={32}
              onScroll={handleScroll}
              refreshControl={
                <RefreshControl
                  refreshing={isPullRefreshing}
                  onRefresh={handlePullToRefresh}
                  colors={[colors.primary]}
                  progressBackgroundColor={colors.surfaceContainer}
                  progressViewOffset={insets.top + 60}
                />
              }
            />
          )}
        </Animated.View>
      </View>

      {/* ── TOP HEADER OVERLAY (ISOLATED MEMOIZED COMPONENT) ── */}
      <WatchlistHeaderTabs
        activeTab={activeTab}
        animatedTabStyle={animatedTabStyle}
        animatedHeaderStyle={animatedHeaderStyle}
        animatedGradientStyle={animatedTopGradientStyle}
        insetsTop={insets.top}
        count={filteredCurrentList.length}
        isSearchOpen={isSearchOpen}
        searchQuery={searchQuery}
        onTabChange={handleTabChange}
        onToggleSearch={() => {
          setIsSearchOpen((prev) => !prev);
          if (isSearchOpen) setSearchQuery('');
        }}
        onChangeSearchQuery={setSearchQuery}
        onOpenOptions={() => setIsOptionsMenuOpen(true)}
      />

      {/* ── SOLID BOTTOM FILTER DOCK (ISOLATED MEMOIZED COMPONENT) ── */}
      <WatchlistFilterDock
        activeTab={activeTab}
        bottomInset={insets.bottom}
        animatedFilterStyle={animatedFilterStyle}
        sortBy={sortBy}
        sortDirection={sortDirection}
        isByDateActive={shouldGroupByDate}
        selectedMediaType={selectedMediaType}
        selectedGenreIds={selectedGenreIds}
        onOpenSort={() => setIsSortModalOpen(true)}
        onToggleByDate={handleToggleByDate}
        onSelectMediaType={setSelectedMediaType}
        onToggleGenre={toggleGenre}
      />

      {/* ── OPTIONS MODAL (Jetpack Compose on Android, Modal on iOS) ── */}
      {Platform.OS === 'android' && isOptionsMenuOpen && (
        <Host colorScheme={isDark ? 'dark' : 'light'} style={StyleSheet.absoluteFill} pointerEvents="none">
          <ModalBottomSheet
            onDismissRequest={() => setIsOptionsMenuOpen(false)}
            skipPartiallyExpanded={true}
            showDragHandle={true}
            sheetGesturesEnabled={true}
            containerColor={colors.surfaceContainer}
          >
            <RNHostView matchContents>
              <View style={{ width }}>
                <View style={styles.optionsContent}>
                  <Text style={[styles.sheetTitle, { color: colors.text }]}>Library Options</Text>

                  <TouchableOpacity
                    activeOpacity={0.8}
                    style={styles.sheetItem}
                    onPress={() => {
                      setIsOptionsMenuOpen(false);
                      router.push('/onboarding');
                    }}
                  >
                    <View style={[styles.sheetIconCircle, { backgroundColor: colors.primary + '20' }]}>
                      <Ionicons name="sparkles" size={18} color={colors.primary} />
                    </View>
                    <View style={{ flex: 1 }}>
                      <Text style={[styles.sheetItemTitle, { color: colors.text }]}>Change Content Preferences</Text>
                      <Text style={[styles.sheetItemSub, { color: colors.textSecondary }]}>Update languages, genres, and favorite actors</Text>
                    </View>
                    <Feather name="chevron-right" size={18} color={colors.textSecondary} />
                  </TouchableOpacity>

                  <TouchableOpacity
                    activeOpacity={0.8}
                    style={styles.sheetItem}
                    onPress={() => {
                      setIsOptionsMenuOpen(false);
                      router.push('/stats');
                    }}
                  >
                    <View style={[styles.sheetIconCircle, { backgroundColor: 'rgba(48,209,88,0.15)' }]}>
                      <Ionicons name="bar-chart" size={18} color="#30D158" />
                    </View>
                    <View style={{ flex: 1 }}>
                      <Text style={[styles.sheetItemTitle, { color: colors.text }]}>View Library Insights</Text>
                      <Text style={[styles.sheetItemSub, { color: colors.textSecondary }]}>Explore viewing stats, watch time & breakdown</Text>
                    </View>
                    <Feather name="chevron-right" size={18} color={colors.textSecondary} />
                  </TouchableOpacity>

                  <TouchableOpacity
                    activeOpacity={0.8}
                    style={styles.sheetItem}
                    onPress={() => {
                      setIsOptionsMenuOpen(false);
                      setIsSortModalOpen(true);
                    }}
                  >
                    <View style={[styles.sheetIconCircle, { backgroundColor: 'rgba(255,214,10,0.15)' }]}>
                      <MaterialIcons name="sort" size={18} color="#FFD60A" />
                    </View>
                    <View style={{ flex: 1 }}>
                      <Text style={[styles.sheetItemTitle, { color: colors.text }]}>Sort & Arrange</Text>
                      <Text style={[styles.sheetItemSub, { color: colors.textSecondary }]}>Sort by rating, release date, or title</Text>
                    </View>
                    <Feather name="chevron-right" size={18} color={colors.textSecondary} />
                  </TouchableOpacity>

                  <TouchableOpacity
                    activeOpacity={0.8}
                    style={styles.sheetItem}
                    onPress={() => {
                      setIsOptionsMenuOpen(false);
                      setIsImportModalOpen(true);
                    }}
                  >
                    <View style={[styles.sheetIconCircle, { backgroundColor: 'rgba(10,132,255,0.15)' }]}>
                      <Feather name="download-cloud" size={18} color="#0A84FF" />
                    </View>
                    <View style={{ flex: 1 }}>
                      <Text style={[styles.sheetItemTitle, { color: colors.text }]}>Import Watchlist</Text>
                      <Text style={[styles.sheetItemSub, { color: colors.textSecondary }]}>Import from Trakt, Letterboxd, or TMDB</Text>
                    </View>
                    <Feather name="chevron-right" size={18} color={colors.textSecondary} />
                  </TouchableOpacity>

                  <View style={[styles.sheetDivider, { backgroundColor: colors.border }]} />

                  <TouchableOpacity
                    activeOpacity={0.8}
                    style={styles.sheetItem}
                    onPress={() => {
                      setIsOptionsMenuOpen(false);
                      handleClearAll();
                    }}
                  >
                    <View style={[styles.sheetIconCircle, { backgroundColor: colors.error + '20' }]}>
                      <Feather name="trash-2" size={18} color={colors.error} />
                    </View>
                    <View style={{ flex: 1 }}>
                      <Text style={[styles.sheetItemTitle, { color: colors.error }]}>Clear All Items</Text>
                      <Text style={[styles.sheetItemSub, { color: colors.textSecondary }]}>Delete all titles from this list</Text>
                    </View>
                  </TouchableOpacity>
                </View>
              </View>
            </RNHostView>
          </ModalBottomSheet>
        </Host>
      )}

      {Platform.OS !== 'android' && (
        <Modal visible={isOptionsMenuOpen} transparent={true} animationType="fade" onRequestClose={() => setIsOptionsMenuOpen(false)}>
          <View style={[styles.modalOverlay, { backgroundColor: colors.overlay }]}>
            <TouchableOpacity style={styles.modalOverlayDismiss} activeOpacity={1} onPress={() => setIsOptionsMenuOpen(false)} />
            <View style={[styles.optionsSheetContainer, { backgroundColor: colors.surfaceContainer }]}>
              <View style={[styles.sheetHandle, { backgroundColor: colors.border }]} />
              <Text style={[styles.sheetTitle, { color: colors.text }]}>Library Options</Text>

              <TouchableOpacity
                activeOpacity={0.8}
                style={styles.sheetItem}
                onPress={() => {
                  setIsOptionsMenuOpen(false);
                  router.push('/onboarding');
                }}
              >
                <View style={[styles.sheetIconCircle, { backgroundColor: colors.primary + '20' }]}>
                  <Ionicons name="sparkles" size={18} color={colors.primary} />
                </View>
                <View style={{ flex: 1 }}>
                  <Text style={[styles.sheetItemTitle, { color: colors.text }]}>Change Content Preferences</Text>
                  <Text style={[styles.sheetItemSub, { color: colors.textSecondary }]}>Update languages, genres, and favorite actors</Text>
                </View>
                <Feather name="chevron-right" size={18} color={colors.textSecondary} />
              </TouchableOpacity>

              <TouchableOpacity
                activeOpacity={0.8}
                style={styles.sheetItem}
                onPress={() => {
                  setIsOptionsMenuOpen(false);
                  router.push('/stats');
                }}
              >
                <View style={[styles.sheetIconCircle, { backgroundColor: 'rgba(48,209,88,0.15)' }]}>
                  <Ionicons name="bar-chart" size={18} color="#30D158" />
                </View>
                <View style={{ flex: 1 }}>
                  <Text style={[styles.sheetItemTitle, { color: colors.text }]}>View Library Insights</Text>
                  <Text style={[styles.sheetItemSub, { color: colors.textSecondary }]}>Explore viewing stats, watch time & breakdown</Text>
                </View>
                <Feather name="chevron-right" size={18} color={colors.textSecondary} />
              </TouchableOpacity>

              <TouchableOpacity
                activeOpacity={0.8}
                style={styles.sheetItem}
                onPress={() => {
                  setIsOptionsMenuOpen(false);
                  setIsSortModalOpen(true);
                }}
              >
                <View style={[styles.sheetIconCircle, { backgroundColor: 'rgba(255,214,10,0.15)' }]}>
                  <MaterialIcons name="sort" size={18} color="#FFD60A" />
                </View>
                <View style={{ flex: 1 }}>
                  <Text style={[styles.sheetItemTitle, { color: colors.text }]}>Sort & Arrange</Text>
                  <Text style={[styles.sheetItemSub, { color: colors.textSecondary }]}>Sort by rating, release date, or title</Text>
                </View>
                <Feather name="chevron-right" size={18} color={colors.textSecondary} />
              </TouchableOpacity>

              <TouchableOpacity
                activeOpacity={0.8}
                style={styles.sheetItem}
                onPress={() => {
                  setIsOptionsMenuOpen(false);
                  setIsImportModalOpen(true);
                }}
              >
                <View style={[styles.sheetIconCircle, { backgroundColor: 'rgba(10,132,255,0.15)' }]}>
                  <Feather name="download-cloud" size={18} color="#0A84FF" />
                </View>
                <View style={{ flex: 1 }}>
                  <Text style={[styles.sheetItemTitle, { color: colors.text }]}>Import Watchlist</Text>
                  <Text style={[styles.sheetItemSub, { color: colors.textSecondary }]}>Import from Trakt, Letterboxd, or TMDB</Text>
                </View>
                <Feather name="chevron-right" size={18} color={colors.textSecondary} />
              </TouchableOpacity>

              <View style={[styles.sheetDivider, { backgroundColor: colors.border }]} />

              <TouchableOpacity
                activeOpacity={0.8}
                style={styles.sheetItem}
                onPress={() => {
                  setIsOptionsMenuOpen(false);
                  handleClearAll();
                }}
              >
                <View style={[styles.sheetIconCircle, { backgroundColor: colors.error + '20' }]}>
                  <Feather name="trash-2" size={18} color={colors.error} />
                </View>
                <View style={{ flex: 1 }}>
                  <Text style={[styles.sheetItemTitle, { color: colors.error }]}>Clear All Items</Text>
                  <Text style={[styles.sheetItemSub, { color: colors.textSecondary }]}>Delete all titles from this list</Text>
                </View>
              </TouchableOpacity>
            </View>
          </View>
        </Modal>
      )}

      {/* ── SORT MODAL (Jetpack Compose on Android, Modal on iOS) ── */}
      {Platform.OS === 'android' && isSortModalOpen && (
        <Host colorScheme={isDark ? 'dark' : 'light'} style={StyleSheet.absoluteFill} pointerEvents="none">
          <ModalBottomSheet
            onDismissRequest={() => setIsSortModalOpen(false)}
            skipPartiallyExpanded={true}
            showDragHandle={true}
            sheetGesturesEnabled={true}
            containerColor={colors.surfaceContainer}
          >
            <RNHostView matchContents>
              <View style={{ width }}>
                <View style={styles.optionsContent}>
                  <Text style={[styles.sheetTitle, { color: colors.text }]}>Sort Library</Text>

                  {[
                    { key: 'default', label: 'Date Added (Default)', icon: 'clock' },
                    { key: 'rating', label: 'Rating', icon: 'star' },
                    { key: 'year', label: 'Release Year', icon: 'calendar' },
                    { key: 'title', label: 'Title (Alphabetical)', icon: 'type' },
                  ].map(item => {
                    const isSelected = sortBy === item.key;
                    return (
                      <TouchableOpacity
                        key={item.key}
                        activeOpacity={0.8}
                        style={styles.sheetItem}
                        onPress={() => {
                          setSortBy(item.key as SortOption);
                          setIsSortModalOpen(false);
                        }}
                      >
                        <View style={[styles.sheetIconCircle, { backgroundColor: isSelected ? colors.primary + '20' : colors.surfaceContainerHigh }]}>
                          <Feather name={item.icon as any} size={18} color={isSelected ? colors.primary : colors.textSecondary} />
                        </View>
                        <Text style={[styles.sheetItemTitle, { flex: 1, color: isSelected ? colors.primary : colors.text }, isSelected && { fontFamily: 'GoogleSansFlex-Bold' }]}>
                          {item.label}
                        </Text>
                        {isSelected && <Ionicons name="checkmark" size={20} color={colors.primary} />}
                      </TouchableOpacity>
                    );
                  })}

                  <View style={[styles.sheetDivider, { backgroundColor: colors.border }]} />
                  {renderGroupByDateToggle()}

                  <View style={styles.directionRow}>
                    <Text style={[styles.directionLabel, { color: colors.textSecondary }]}>Sort Order:</Text>
                    <View style={styles.directionButtons}>
                      <TouchableOpacity
                        activeOpacity={0.8}
                        style={[styles.directionBtn, { backgroundColor: sortDirection === 'desc' ? colors.primary : colors.surfaceContainerHigh }]}
                        onPress={() => setSortDirection('desc')}
                      >
                        <Text style={[styles.directionBtnText, { color: sortDirection === 'desc' ? colors.onPrimary : colors.textSecondary }]}>Descending ↓</Text>
                      </TouchableOpacity>
                      <TouchableOpacity
                        activeOpacity={0.8}
                        style={[styles.directionBtn, { backgroundColor: sortDirection === 'asc' ? colors.primary : colors.surfaceContainerHigh }]}
                        onPress={() => setSortDirection('asc')}
                      >
                        <Text style={[styles.directionBtnText, { color: sortDirection === 'asc' ? colors.onPrimary : colors.textSecondary }]}>Ascending ↑</Text>
                      </TouchableOpacity>
                    </View>
                  </View>
                </View>
              </View>
            </RNHostView>
          </ModalBottomSheet>
        </Host>
      )}

      {Platform.OS !== 'android' && (
        <Modal visible={isSortModalOpen} transparent={true} animationType="fade" onRequestClose={() => setIsSortModalOpen(false)}>
          <View style={[styles.modalOverlay, { backgroundColor: colors.overlay }]}>
            <TouchableOpacity style={styles.modalOverlayDismiss} activeOpacity={1} onPress={() => setIsSortModalOpen(false)} />
            <View style={[styles.optionsSheetContainer, { backgroundColor: colors.surfaceContainer }]}>
              <View style={[styles.sheetHandle, { backgroundColor: colors.border }]} />
              <Text style={[styles.sheetTitle, { color: colors.text }]}>Sort Library</Text>

              {[
                { key: 'default', label: 'Date Added (Default)', icon: 'clock' },
                { key: 'rating', label: 'Rating', icon: 'star' },
                { key: 'year', label: 'Release Year', icon: 'calendar' },
                { key: 'title', label: 'Title (Alphabetical)', icon: 'type' },
              ].map(item => {
                const isSelected = sortBy === item.key;
                return (
                  <TouchableOpacity
                    key={item.key}
                    activeOpacity={0.8}
                    style={styles.sheetItem}
                    onPress={() => {
                      setSortBy(item.key as SortOption);
                      setIsSortModalOpen(false);
                    }}
                  >
                    <View style={[styles.sheetIconCircle, { backgroundColor: isSelected ? colors.primary + '20' : colors.surfaceContainerHigh }]}>
                      <Feather name={item.icon as any} size={18} color={isSelected ? colors.primary : colors.textSecondary} />
                    </View>
                    <Text style={[styles.sheetItemTitle, { flex: 1, color: isSelected ? colors.primary : colors.text }, isSelected && { fontFamily: 'GoogleSansFlex-Bold' }]}>
                      {item.label}
                    </Text>
                    {isSelected && <Ionicons name="checkmark" size={20} color={colors.primary} />}
                  </TouchableOpacity>
                );
              })}

              <View style={[styles.sheetDivider, { backgroundColor: colors.border }]} />
              {renderGroupByDateToggle()}

              <View style={styles.directionRow}>
                <Text style={[styles.directionLabel, { color: colors.textSecondary }]}>Sort Order:</Text>
                <View style={styles.directionButtons}>
                  <TouchableOpacity
                    activeOpacity={0.8}
                    style={[styles.directionBtn, { backgroundColor: sortDirection === 'desc' ? colors.primary : colors.surfaceContainerHigh }]}
                    onPress={() => setSortDirection('desc')}
                  >
                    <Text style={[styles.directionBtnText, { color: sortDirection === 'desc' ? colors.onPrimary : colors.textSecondary }]}>Descending ↓</Text>
                  </TouchableOpacity>
                  <TouchableOpacity
                    activeOpacity={0.8}
                    style={[styles.directionBtn, { backgroundColor: sortDirection === 'asc' ? colors.primary : colors.surfaceContainerHigh }]}
                    onPress={() => setSortDirection('asc')}
                  >
                    <Text style={[styles.directionBtnText, { color: sortDirection === 'asc' ? colors.onPrimary : colors.textSecondary }]}>Ascending ↑</Text>
                  </TouchableOpacity>
                </View>
              </View>
            </View>
          </View>
        </Modal>
      )}

      {/* ── IMPORT MODAL (Jetpack Compose on Android, Modal on iOS) ── */}
      {Platform.OS === 'android' && isImportModalOpen && (
        <Host colorScheme={isDark ? 'dark' : 'light'} style={StyleSheet.absoluteFill} pointerEvents="none">
          <ModalBottomSheet
            onDismissRequest={() => setIsImportModalOpen(false)}
            skipPartiallyExpanded={true}
            showDragHandle={true}
            sheetGesturesEnabled={true}
            containerColor={colors.surfaceContainer}
          >
            <RNHostView matchContents>
              <View style={{ width }}>
                <View style={styles.optionsContent}>
                  <Text style={[styles.sheetTitle, { color: colors.text }]}>Import Watchlist</Text>

                  <TouchableOpacity
                    activeOpacity={0.8}
                    style={styles.sheetItem}
                    onPress={() => {
                      setIsImportModalOpen(false);
                      handleAddLink();
                    }}
                  >
                    <View style={[styles.sheetIconCircle, { backgroundColor: `${palette.blue}26` }]}>
                      <MaterialIcons name="link" size={20} color={palette.blue} />
                    </View>
                    <View style={{ flex: 1 }}>
                      <Text style={[styles.sheetItemTitle, { color: colors.text }]}>Sync Google Watchlist Link</Text>
                      <Text style={[styles.sheetItemSub, { color: colors.textSecondary }]}>Auto-syncs daily from your public collection URL</Text>
                    </View>
                    <Feather name="chevron-right" size={18} color={colors.textSecondary} />
                  </TouchableOpacity>

                  <TouchableOpacity
                    activeOpacity={0.8}
                    style={styles.sheetItem}
                    onPress={() => {
                      setIsImportModalOpen(false);
                      handleImportFile();
                    }}
                  >
                    <View style={[styles.sheetIconCircle, { backgroundColor: 'rgba(48,209,88,0.15)' }]}>
                      <Ionicons name="document-text-outline" size={20} color="#30D158" />
                    </View>
                    <View style={{ flex: 1 }}>
                      <Text style={[styles.sheetItemTitle, { color: colors.text }]}>Import Text or JSON File</Text>
                      <Text style={[styles.sheetItemSub, { color: colors.textSecondary }]}>Load from Letterboxd, IMDb export, or notes file</Text>
                    </View>
                    <Feather name="chevron-right" size={18} color={colors.textSecondary} />
                  </TouchableOpacity>

                  <TouchableOpacity
                    activeOpacity={0.8}
                    style={styles.sheetItem}
                    onPress={() => {
                      setIsImportModalOpen(false);
                      handleImportImage();
                    }}
                  >
                    <View style={[styles.sheetIconCircle, { backgroundColor: 'rgba(255,149,0,0.15)' }]}>
                      <Feather name="image" size={18} color="#FF9500" />
                    </View>
                    <View style={{ flex: 1 }}>
                      <Text style={[styles.sheetItemTitle, { color: colors.text }]}>Scan Screenshot with AI</Text>
                      <Text style={[styles.sheetItemSub, { color: colors.textSecondary }]}>Extract movie titles directly from a photo</Text>
                    </View>
                    <Feather name="chevron-right" size={18} color={colors.textSecondary} />
                  </TouchableOpacity>
                </View>
              </View>
            </RNHostView>
          </ModalBottomSheet>
        </Host>
      )}

      {Platform.OS !== 'android' && (
        <Modal visible={isImportModalOpen} transparent={true} animationType="fade" onRequestClose={() => setIsImportModalOpen(false)}>
          <View style={[styles.modalOverlay, { backgroundColor: colors.overlay }]}>
            <TouchableOpacity style={styles.modalOverlayDismiss} activeOpacity={1} onPress={() => setIsImportModalOpen(false)} />
            <View style={[styles.optionsSheetContainer, { backgroundColor: colors.surfaceContainer }]}>
              <View style={[styles.sheetHandle, { backgroundColor: colors.border }]} />
              <Text style={[styles.sheetTitle, { color: colors.text }]}>Import Watchlist</Text>

              <TouchableOpacity
                activeOpacity={0.8}
                style={styles.sheetItem}
                onPress={() => {
                  setIsImportModalOpen(false);
                  handleAddLink();
                }}
              >
                <View style={[styles.sheetIconCircle, { backgroundColor: `${palette.blue}26` }]}>
                  <MaterialIcons name="link" size={20} color={palette.blue} />
                </View>
                <View style={{ flex: 1 }}>
                  <Text style={[styles.sheetItemTitle, { color: colors.text }]}>Sync Google Watchlist Link</Text>
                  <Text style={[styles.sheetItemSub, { color: colors.textSecondary }]}>Auto-syncs daily from your public collection URL</Text>
                </View>
                <Feather name="chevron-right" size={18} color={colors.textSecondary} />
              </TouchableOpacity>

              <TouchableOpacity
                activeOpacity={0.8}
                style={styles.sheetItem}
                onPress={() => {
                  setIsImportModalOpen(false);
                  handleImportFile();
                }}
              >
                <View style={[styles.sheetIconCircle, { backgroundColor: 'rgba(48,209,88,0.15)' }]}>
                  <Ionicons name="document-text-outline" size={20} color="#30D158" />
                </View>
                <View style={{ flex: 1 }}>
                  <Text style={[styles.sheetItemTitle, { color: colors.text }]}>Import Text or JSON File</Text>
                  <Text style={[styles.sheetItemSub, { color: colors.textSecondary }]}>Load from Letterboxd, IMDb export, or notes file</Text>
                </View>
                <Feather name="chevron-right" size={18} color={colors.textSecondary} />
              </TouchableOpacity>

              <TouchableOpacity
                activeOpacity={0.8}
                style={styles.sheetItem}
                onPress={() => {
                  setIsImportModalOpen(false);
                  handleImportImage();
                }}
              >
                <View style={[styles.sheetIconCircle, { backgroundColor: 'rgba(255,149,0,0.15)' }]}>
                  <Feather name="image" size={18} color="#FF9500" />
                </View>
                <View style={{ flex: 1 }}>
                  <Text style={[styles.sheetItemTitle, { color: colors.text }]}>Scan Screenshot with AI</Text>
                  <Text style={[styles.sheetItemSub, { color: colors.textSecondary }]}>Extract movie titles directly from a photo</Text>
                </View>
                <Feather name="chevron-right" size={18} color={colors.textSecondary} />
              </TouchableOpacity>
            </View>
          </View>
        </Modal>
      )}

      {/* URL Link Modal */}
      <Modal visible={isLinkModalVisible} transparent={true} animationType="fade" onRequestClose={() => setIsLinkModalVisible(false)}>
        <View style={[styles.modalOverlay, { backgroundColor: colors.overlay }]}>
          <TouchableOpacity style={styles.modalOverlayDismiss} activeOpacity={0.95} onPress={() => setIsLinkModalVisible(false)} />
          <View style={[styles.modalContentContainer, { backgroundColor: colors.surfaceContainer }]}>
            <View style={styles.modalContent}>
              <Text style={[styles.modalTitle, { color: colors.text }]}>Google Watchlist Link</Text>
              <Text style={[styles.modalSubtitle, { color: colors.textSecondary }]}>Paste your public Google Collection/Watchlist URL to sync daily:</Text>
              <TextInput
                style={[styles.modalInput, { backgroundColor: colors.surfaceContainerHigh, color: colors.text }]}
                placeholder="Paste URL here..."
                placeholderTextColor={colors.textSecondary}
                value={syncLinkInput}
                onChangeText={setSyncLinkInput}
                autoFocus={true}
                keyboardType="url"
                autoCapitalize="none"
                autoCorrect={false}
              />
              <View style={styles.modalButtonsRow}>
                <TouchableOpacity activeOpacity={0.95} style={[styles.modalButton, { backgroundColor: colors.surfaceContainerHigh }]} onPress={() => setIsLinkModalVisible(false)}>
                  <Text style={[styles.modalCancelButtonText, { color: colors.textSecondary }]}>Cancel</Text>
                </TouchableOpacity>
                <TouchableOpacity activeOpacity={0.95} style={[styles.modalButton, { backgroundColor: colors.primary }]} onPress={handleSaveAndSyncLink}>
                  <Text style={[styles.modalSyncButtonText, { color: colors.onPrimary }]}>Sync Now</Text>
                </TouchableOpacity>
              </View>
            </View>
          </View>
        </View>
      </Modal>

      {/* IMPORT RESULTS MODAL */}
      <Modal visible={importSummary.visible} transparent={true} animationType="fade">
        <View style={[styles.modalOverlay, { backgroundColor: colors.overlay }]}>
          <View style={[styles.modalContentContainer, { backgroundColor: colors.surfaceContainer }]}>
            <View style={styles.modalContent}>
              <View style={styles.resultsHeaderRow}>
                <Feather name="check-circle" size={24} color={colors.success} />
                <Text style={[styles.modalTitle, { color: colors.text }]}>Import Complete</Text>
              </View>

              <View style={[styles.statsContainer, { backgroundColor: colors.surfaceContainerHigh }]}>
                <Text style={[styles.statText, { color: colors.textSecondary }]}>Found: <Text style={{ color: colors.text }}>{importSummary.total}</Text></Text>
                <Text style={[styles.statText, { color: colors.textSecondary }]}>Added: <Text style={{ color: colors.success }}>{importSummary.added}</Text></Text>
                <Text style={[styles.statText, { color: colors.textSecondary }]}>Already Saved: <Text style={{ color: colors.textSecondary }}>{importSummary.existing}</Text></Text>
              </View>

              {importSummary.missed.length > 0 && (
                <View style={[styles.missedContainer, { backgroundColor: colors.error + '18' }]}>
                  <Text style={[styles.missedTitle, { color: colors.error }]}>Could not find ({importSummary.missed.length}):</Text>
                  <ScrollView style={styles.missedScroll} nestedScrollEnabled={true}>
                    {importSummary.missed.map((title, idx) => (
                      <Text key={idx} style={[styles.missedText, { color: colors.text }]}>• {title}</Text>
                    ))}
                  </ScrollView>
                </View>
              )}

              <TouchableOpacity
                activeOpacity={0.95}
                style={[styles.modalButton, { width: '100%', marginTop: 20, backgroundColor: colors.primary }]}
                onPress={() => setImportSummary({ ...importSummary, visible: false })}
              >
                <Text style={[styles.modalSyncButtonText, { color: colors.onPrimary }]}>Dismiss</Text>
              </TouchableOpacity>
            </View>
          </View>
        </View>
      </Modal>

      {/* Confirmation & Alerts */}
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
};

const styles = StyleSheet.create({
  container: { flex: 1, backgroundColor: '#121212' },

  // Header
  headerContainer: {
    paddingHorizontal: 16,
    paddingBottom: 4,
    overflow: 'hidden',
  },
  headerTitleRow: { flexDirection: 'row', justifyContent: 'center', alignItems: 'center', gap: 8, marginBottom: 8 },
  header: { color: '#FFF', fontSize: 26, fontFamily: 'GoogleSansFlex-Bold', letterSpacing: -0.5 },
  countBadge: { backgroundColor: '#1C1C1E', paddingHorizontal: 8, paddingVertical: 2, borderRadius: 10 },
  countBadgeText: { color: '#888', fontSize: 13, fontFamily: 'GoogleSansFlex-Bold' },
  headerIconButton: {
    width: 44,
    height: 44,
    borderRadius: 22,
    backgroundColor: '#1C1C1E',
    justifyContent: 'center',
    alignItems: 'center',
  },
  headerIconButtonActive: {
    backgroundColor: '#E50914',
  },

  // Search Bar (Solid & Borderless)
  searchBarContainer: {
    flexDirection: 'row',
    alignItems: 'center',
    marginHorizontal: 16,
    marginBottom: 8,
    borderRadius: 22,
    backgroundColor: '#1C1C1E',
    height: 44,
    ...shadows.md,
  },
  searchInput: {
    flex: 1,
    color: '#FFF',
    fontSize: 14,
    fontFamily: 'GoogleSansFlex-Regular',
    paddingVertical: 10,
    paddingHorizontal: 10,
  },

  // Tabs (Solid & Borderless)
  tabWrapper: {
    flexDirection: 'row',
    alignItems: 'center',
    justifyContent: 'space-between',
    paddingHorizontal: 16,
    marginBottom: 6,
    gap: 8,
  },
  tabContainer: {
    flexDirection: 'row',
    width: TAB_WIDTH,
    height: 44,
    borderRadius: 22,
    backgroundColor: '#1C1C1E',
    position: 'relative',
    overflow: 'hidden',
  },
  activePill: {
    position: 'absolute',
    width: TAB_ITEM_WIDTH,
    top: 2,
    bottom: 2,
    left: 2,
    backgroundColor: '#E50914',
    borderRadius: 20,
  },
  tabButton: { flex: 1, justifyContent: 'center', alignItems: 'center', zIndex: 1 },
  tabText: { color: '#888', fontFamily: 'GoogleSansFlex-Medium', fontSize: 13 },
  activeTabText: { color: '#FFF', fontFamily: 'GoogleSansFlex-Bold' },

  // Filters (Solid Dock, Borderless)
  filterSection: {
    position: 'absolute',
    left: 0,
    right: 0,
    height: 44,
    marginHorizontal: 16,
    borderRadius: 22,
    ...shadows.lg,
    justifyContent: 'center',
  },
  filterSectionWebRow: {
    flexDirection: 'row',
    alignItems: 'center',
    paddingHorizontal: 6,
  },
  filterWebArrowBtn: {
    width: 30,
    height: 30,
    borderRadius: 15,
    borderWidth: StyleSheet.hairlineWidth,
    alignItems: 'center',
    justifyContent: 'center',
  },
  filterScrollContent: { alignItems: 'center', gap: 6 },
  filterChip: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: 6,
    backgroundColor: 'transparent',
    paddingHorizontal: 14,
    paddingVertical: 8,
    borderRadius: 22,
  },
  filterChipActive: {
    backgroundColor: '#E50914',
  },
  filterChipText: {
    color: '#A0A0A0',
    fontSize: 13,
    fontFamily: 'GoogleSansFlex-Medium',
  },
  filterChipTextActive: {
    color: '#FFF',
    fontFamily: 'GoogleSansFlex-Bold',
  },
  chipDivider: {
    width: 1,
    height: 16,
    backgroundColor: 'rgba(255,255,255,0.1)',
    marginHorizontal: 2,
  },

  // Sync Progress
  syncHubContainer: { paddingHorizontal: 16, marginBottom: 15 },
  syncingOverlay: {
    flexDirection: 'row',
    alignItems: 'center',
    justifyContent: 'center',
    backgroundColor: '#1C1C1E',
    paddingVertical: 10,
    borderRadius: 10,
    gap: 10,
  },
  syncingText: { color: '#FFF', fontSize: 13, fontFamily: 'GoogleSansFlex-Medium' },

  // Grid
  listContent: { paddingHorizontal: 16, paddingBottom: 110 },
  pairRow: { flexDirection: 'row', justifyContent: 'space-between' },
  monthHeaderRow: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: 10,
    paddingHorizontal: 6,
    marginTop: 12,
    marginBottom: 12,
  },
  monthHeaderText: {
    fontSize: 12,
    fontFamily: 'GoogleSansFlex-Bold',
    letterSpacing: 1.4,
    textTransform: 'uppercase',
  },
  monthHeaderRule: {
    flex: 1,
    height: StyleSheet.hairlineWidth,
    opacity: 0.7,
  },
  monthHeaderCount: {
    fontSize: 11,
    fontFamily: 'GoogleSansFlex-Medium',
    opacity: 0.75,
  },
  cardWrapper: { width: CARD_WIDTH, marginBottom: 16, marginHorizontal: 5 },
  cardDateSubtitle: {
    color: 'rgba(255, 255, 255, 0.78)',
    fontSize: 11,
    fontFamily: 'GoogleSansFlex-Medium',
    marginTop: 3,
  },
  cardContainer: {
    borderRadius: 14,
    overflow: 'hidden',
    height: CARD_WIDTH * 1.5,
    position: 'relative',
  },
  cardImage: { width: '100%', height: '100%' },
  cardGradient: { position: 'absolute', left: 0, right: 0, bottom: -5, height: '30%', zIndex: 1 },
  cardContent: { position: 'absolute', bottom: 0, left: 0, right: 0, padding: 8, zIndex: 2 },
  cardTitle: { color: '#FFF', fontSize: 12, fontFamily: 'GoogleSansFlex-Bold', marginBottom: 2 },
  cardSubtitle: { color: '#FFD60A', fontSize: 10, fontFamily: 'GoogleSansFlex-Medium' },
  unsaveButton: { position: 'absolute', top: 6, right: 6, zIndex: 10, borderRadius: 15 },
  unsaveCircle: {
    width: 26,
    height: 26,
    borderRadius: 13,
    justifyContent: 'center',
    alignItems: 'center',
    backgroundColor: 'rgba(0,0,0,0.6)',
  },

  // Empty State
  loadingContainer: { flex: 1, justifyContent: 'center', alignItems: 'center' },
  emptyContainer: { flex: 1, justifyContent: 'center', alignItems: 'center', paddingHorizontal: 32 },
  emptyIconCircle: {
    width: 76,
    height: 76,
    borderRadius: 38,
    backgroundColor: 'rgba(229,9,20,0.1)',
    justifyContent: 'center',
    alignItems: 'center',
    marginBottom: 16,
  },
  emptyText: { color: '#FFF', fontSize: 18, fontFamily: 'GoogleSansFlex-Bold', marginBottom: 6, textAlign: 'center' },
  emptySubtext: { color: '#777', fontSize: 13, fontFamily: 'GoogleSansFlex-Regular', textAlign: 'center', lineHeight: 18, marginBottom: 20 },
  emptyActionButton: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: 8,
    backgroundColor: '#E50914',
    paddingHorizontal: 18,
    paddingVertical: 10,
    borderRadius: 22,
  },
  emptyActionText: { color: '#FFF', fontSize: 13, fontFamily: 'GoogleSansFlex-Bold' },

  // Bottom Sheets & Modals (Borderless)
  modalOverlay: { flex: 1, justifyContent: 'flex-end' },
  modalOverlayDismiss: { ...StyleSheet.absoluteFill },
  optionsSheetContainer: {
    borderTopLeftRadius: 28,
    borderTopRightRadius: 28,
    paddingBottom: 36,
  },
  optionsContent: {
    paddingHorizontal: 20,
    paddingTop: 8,
    paddingBottom: 28,
  },
  sheetHandle: { width: 36, height: 4, borderRadius: 2, alignSelf: 'center', marginBottom: 16 },
  sheetTitle: { fontSize: 18, fontFamily: 'GoogleSansFlex-Bold', marginBottom: 16 },
  sheetItem: { flexDirection: 'row', alignItems: 'center', gap: 14, paddingVertical: 12 },
  sheetIconCircle: { width: 38, height: 38, borderRadius: 19, justifyContent: 'center', alignItems: 'center' },
  sheetItemTitle: { fontSize: 15, fontFamily: 'GoogleSansFlex-Medium' },
  sheetItemSub: { fontSize: 12, fontFamily: 'GoogleSansFlex-Regular', marginTop: 2 },
  sheetDivider: { height: 1, marginVertical: 8 },

  directionRow: { flexDirection: 'row', alignItems: 'center', justifyContent: 'space-between', marginTop: 8 },
  directionLabel: { fontSize: 13, fontFamily: 'GoogleSansFlex-Medium' },
  directionButtons: { flexDirection: 'row', gap: 8 },
  directionBtn: { paddingHorizontal: 12, paddingVertical: 6, borderRadius: 14 },
  directionBtnText: { fontSize: 12, fontFamily: 'GoogleSansFlex-Medium' },

  // Link & Summary Modal
  modalContentContainer: {
    width: '88%',
    alignSelf: 'center',
    marginBottom: 'auto',
    marginTop: 'auto',
    borderRadius: 20,
    overflow: 'hidden',
  },
  modalContent: { padding: 24, alignItems: 'center' },
  modalTitle: { fontSize: 18, fontFamily: 'GoogleSansFlex-Bold', marginBottom: 8 },
  modalSubtitle: { fontSize: 13, fontFamily: 'GoogleSansFlex-Regular', textAlign: 'center', marginBottom: 20, lineHeight: 18 },
  modalInput: {
    width: '100%',
    borderRadius: 12,
    paddingHorizontal: 16,
    paddingVertical: 12,
    fontSize: 14,
    fontFamily: 'GoogleSansFlex-Regular',
    marginBottom: 20,
  },
  modalButtonsRow: { flexDirection: 'row', width: '100%', gap: 12 },
  modalButton: { flex: 1, paddingVertical: 12, borderRadius: 12, alignItems: 'center', justifyContent: 'center' },
  modalCancelButtonText: { fontSize: 14, fontFamily: 'GoogleSansFlex-Medium' },
  modalSyncButtonText: { fontSize: 14, fontFamily: 'GoogleSansFlex-Medium' },

  resultsHeaderRow: { flexDirection: 'row', alignItems: 'center', gap: 8, marginBottom: 15 },
  statsContainer: { width: '100%', borderRadius: 12, padding: 15, marginBottom: 15 },
  statText: { fontSize: 14, fontFamily: 'GoogleSansFlex-Medium', marginBottom: 4 },
  missedContainer: { width: '100%', borderRadius: 12, padding: 12 },
  missedTitle: { fontSize: 13, fontFamily: 'GoogleSansFlex-Bold', marginBottom: 8 },
  missedScroll: { maxHeight: 120 },
  missedText: { fontSize: 12, fontFamily: 'GoogleSansFlex-Regular', marginBottom: 4 },
});

export default WatchListPage;
