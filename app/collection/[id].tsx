import React, { useEffect, useState, useCallback, useRef } from 'react';
import {
  View,
  StyleSheet,
  TouchableOpacity,
  StatusBar,
  FlatList,
  Platform,
  ToastAndroid,
} from 'react-native';
import { Image } from 'expo-image';
import { Text } from 'react-native-paper';
import { useRouter, useLocalSearchParams, useFocusEffect } from 'expo-router';
import { Ionicons, Feather } from '@expo/vector-icons';
import { LinearGradient } from 'expo-linear-gradient';
import { BlurTargetView } from 'expo-blur';
import { GradientBlur } from '../../src/components/shared/GradientBlur';
import { hasSavedItem, addSavedItem, removeSavedItem, subscribeToSavedItemsChanges } from '../../src/database';
import { savedStore$, syncSavedStore, toggleWatchlistGlobal } from '../../src/state/savedState';
import { useSelector } from '@legendapp/state/react';
import {
  getCollectionDetails,
  getImageUrl,
  TMDBCollectionDetails,
  TMDBResult,
} from '../../src/tmdb';
import { ShimmerBlock } from '../../src/components/shared/Shimmer';
import { MediaFallback, MediaImage } from '../../src/components/shared/MediaFallback';
import { useAppTheme, ACCENT_COLOR } from '../../src/theme';
import {
  useImagePalette,
  warmPalette,
  warmPaletteForMedia,
  AMBIENT_PENDING_BG,
  AMBIENT_PENDING_BG_LIGHT,
} from '../../src/utils/colorExtractor';

const TOP_BAR_PADDING = (StatusBar.currentHeight || 44) + 8;

const C = {
  bg: '#0A0A0B',
  surface: '#141416',
  surface2: '#1C1C20',
  border: 'rgba(255,255,255,0.06)',
  borderStrong: 'rgba(255,255,255,0.12)',
  white: '#FAFAFA',
  text: '#E8E8EA',
  muted: '#7A7A82',
  mutedSoft: '#9B9BA3',
  gold: '#FFD60A',
  accent: '#C9A9FF',
};

// --- SHIMMER COMPONENTS ---

const MovieCardShimmer = ({ isAmbientActive, isDark }: { isAmbientActive?: boolean; isDark?: boolean }) => {
  const { colors } = useAppTheme();
  return (
    <View
      style={[
        styles.movieCard,
        {
          backgroundColor: isAmbientActive
            ? 'rgba(255, 255, 255, 0.06)'
            : colors.surfaceContainer,
          borderColor: isAmbientActive
            ? 'rgba(255, 255, 255, 0.08)'
            : colors.border,
        },
      ]}
    >
      <ShimmerBlock width={100} height={150} borderRadius={12} />
      <View style={{ flex: 1, gap: 8, paddingVertical: 4 }}>
        <ShimmerBlock width="65%" height={16} />
        <ShimmerBlock width="30%" height={12} />
        <ShimmerBlock width="100%" height={12} />
        <ShimmerBlock width="80%" height={12} />
      </View>
    </View>
  );
};

// --- MAIN COMPONENT ---

const CollectionDetails = () => {
  const router = useRouter();
  const { colors, isDark, ambientTheming, useMaterialYou } = useAppTheme();
  const { id, name, title } = useLocalSearchParams();
  const collectionId = Number(id);
  const collectionName = (name as string) || (title as string) || '';

  const watchedIds = useSelector(() => savedStore$.watchedIds.get());
  const [collection, setCollection] = useState<TMDBCollectionDetails | null>(null);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState<string | null>(null);
  const fetchReqIdRef = useRef(0);
  const topBlurTarget = useRef<any>(null);
  const [isInWatchlist, setIsInWatchlist] = useState(false);
  const [isWatched, setIsWatched] = useState(false);

  const heroBackdropUrl = collection?.backdrop_path
    ? getImageUrl(collection.backdrop_path, 'w780')
    : collection?.poster_path
    ? getImageUrl(collection.poster_path, 'w780')
    : null;

  const { palette, failed: paletteFailed } = useImagePalette(ambientTheming ? heroBackdropUrl : null);

  const palettePending = Boolean(ambientTheming && heroBackdropUrl && !palette && !paletteFailed);
  const isAmbientActive = Boolean(ambientTheming && (palette?.pastelDark || palettePending));

  // Ambient mode keeps the rich cinematic dark palette across both dark and light system themes
  const detailsBg = isAmbientActive
    ? (palette?.pastelDark || AMBIENT_PENDING_BG)
    : colors.background;

  const heroGradientColors: readonly [string, string, ...string[]] = isAmbientActive
    ? (palette?.gradient || ['transparent', 'rgba(255,255,255,0.08)', detailsBg])
    : (isDark
        ? ['rgba(10,10,11,0.1)', 'transparent', detailsBg]
        : ['rgba(255,255,255,0.1)', 'transparent', detailsBg]);

  const checkStatus = useCallback((col: TMDBCollectionDetails) => {
    const inWatchlist = hasSavedItem(col.id, 'watchlist');
    setIsInWatchlist(inWatchlist);

    const parts = col.parts || [];
    if (parts.length > 0) {
      const allPartsWatched = parts.every((p) => hasSavedItem(p.id, 'history'));
      if (allPartsWatched) {
        if (!hasSavedItem(col.id, 'history')) {
          addSavedItem(col, 'history');
          if (inWatchlist) {
            removeSavedItem(col.id, 'watchlist');
            setIsInWatchlist(false);
          }
          syncSavedStore();
        }
        setIsWatched(true);
      } else {
        if (hasSavedItem(col.id, 'history')) {
          removeSavedItem(col.id, 'history');
          syncSavedStore();
        }
        setIsWatched(false);
      }
    } else {
      setIsWatched(hasSavedItem(col.id, 'history'));
    }
  }, []);

  const fetchCollection = useCallback(async () => {
    const reqId = ++fetchReqIdRef.current;
    if (!collectionId || isNaN(collectionId)) {
      setCollection(null);
      setError('Invalid collection.');
      setLoading(false);
      return;
    }

    setLoading(true);
    setError(null);
    try {
      const data = await getCollectionDetails(collectionId, {
        priority: 'high',
        throwOnError: true,
      });
      if (reqId !== fetchReqIdRef.current) return;
      setCollection(data);
      if (data) {
        checkStatus(data);
      } else {
        setError('Collection not found.');
      }
    } catch (err) {
      if (reqId !== fetchReqIdRef.current) return;
      console.error('Error fetching collection details:', err);
      setError('Could not load collection details. Check your connection and try again.');
    } finally {
      if (reqId === fetchReqIdRef.current) {
        setLoading(false);
      }
    }
  }, [collectionId, checkStatus]);

  useEffect(() => {
    fetchCollection();
    return () => {
      fetchReqIdRef.current += 1;
    };
  }, [fetchCollection]);

  useEffect(() => {
    const unsub = subscribeToSavedItemsChanges(() => {
      if (collection) checkStatus(collection);
    });
    return unsub;
  }, [collection, checkStatus]);

  useFocusEffect(
    useCallback(() => {
      if (collection) {
        checkStatus(collection);
      }
    }, [collection, checkStatus])
  );

  const sortedParts = collection?.parts
    ? [...collection.parts].sort((a, b) => {
        const dateA = a.release_date || '';
        const dateB = b.release_date || '';
        return dateA.localeCompare(dateB);
      })
    : [];

  const handleMoviePress = (movie: TMDBResult) => {
    warmPaletteForMedia(movie);
    router.push(`/movie/${movie.id}?media_type=${movie.media_type || 'movie'}`);
  };

  const toggleWatchlist = () => {
    if (!collection) return;
    toggleWatchlistGlobal(collection);
  };

  const toggleWatched = () => {
    if (!collection) return;
    const exists = hasSavedItem(collection.id, 'history');
    if (exists) {
      // Un-marking collection: remove collection and all its parts from history
      removeSavedItem(collection.id, 'history');
      if (collection.parts) {
        collection.parts.forEach((part) => {
          removeSavedItem(part.id, 'history');
        });
      }
      setIsWatched(false);
      if (Platform.OS === 'android') {
        ToastAndroid.show(`${collection.name} unmarked as watched`, ToastAndroid.SHORT);
      }
    } else {
      // Marking collection as watched: add collection & all its parts to history
      addSavedItem(collection, 'history');
      if (hasSavedItem(collection.id, 'watchlist')) {
        removeSavedItem(collection.id, 'watchlist');
        setIsInWatchlist(false);
      }
      if (collection.parts) {
        collection.parts.forEach((part) => {
          addSavedItem(part, 'history');
          if (hasSavedItem(part.id, 'watchlist')) {
            removeSavedItem(part.id, 'watchlist');
          }
        });
      }
      setIsWatched(true);
      if (Platform.OS === 'android') {
        ToastAndroid.show(`Marked all ${collection.parts?.length || 0} movies as watched!`, ToastAndroid.SHORT);
      }
    }
    syncSavedStore();
  };

  const renderMovieItem = ({ item }: { item: TMDBResult }) => {
    const year = item.release_date?.split('-')[0] || '';
    const isItemWatched = watchedIds ? watchedIds.has(item.id) : hasSavedItem(item.id, 'history');
    return (
      <TouchableOpacity
        style={[
          styles.movieCard,
          {
            backgroundColor: isAmbientActive
              ? 'rgba(255, 255, 255, 0.06)'
              : colors.surfaceContainer,
            borderColor: isAmbientActive
              ? 'rgba(255, 255, 255, 0.08)'
              : colors.border,
          },
          isAmbientActive ? { elevation: 0, shadowOpacity: 0 } : null,
        ]}
        onPress={() => handleMoviePress(item)}
        activeOpacity={0.95}
      >
        <MediaImage
          path={item.poster_path}
          size="w185"
          variant="poster"
          label={item.title || item.name}
          showLabel
          isAmbientActive={isAmbientActive}
          style={[
            styles.moviePoster,
            {
              backgroundColor: isAmbientActive
                ? 'rgba(255, 255, 255, 0.08)'
                : colors.surfaceContainerHigh,
            },
          ]}
        />
        <View style={styles.movieInfo}>
          <Text
            style={[
              styles.movieTitle,
              { color: isAmbientActive ? '#FFFFFF' : colors.text },
            ]}
            numberOfLines={2}
          >
            {item.title || item.name}
          </Text>
          <View style={styles.metaRow}>
            {year ? (
              <Text
                style={[
                  styles.movieYear,
                  { color: isAmbientActive ? 'rgba(255, 255, 255, 0.70)' : colors.textSecondary },
                ]}
              >
                {year}
              </Text>
            ) : null}
            {item.vote_average > 0 && (
              <View style={styles.ratingRow}>
                <Ionicons name="star" size={11} color={C.gold} />
                <Text
                  style={[
                    styles.ratingText,
                    { color: isAmbientActive ? 'rgba(255, 255, 255, 0.70)' : colors.textSecondary },
                  ]}
                >
                  {item.vote_average.toFixed(1)}
                </Text>
              </View>
            )}
            {isItemWatched && (
              <View
                style={[
                  styles.partWatchedBadge,
                  {
                    backgroundColor: isAmbientActive
                      ? 'rgba(74, 222, 128, 0.16)'
                      : 'rgba(74, 222, 128, 0.15)',
                    borderColor: isAmbientActive
                      ? 'rgba(74, 222, 128, 0.35)'
                      : 'rgba(74, 222, 128, 0.25)',
                  },
                ]}
              >
                <Ionicons name="checkmark-circle" size={11} color={isDark ? "#4ADE80" : "#16A34A"} />
                <Text style={[styles.partWatchedText, { color: isDark ? "#4ADE80" : "#16A34A" }]}>Watched</Text>
              </View>
            )}
          </View>
          {item.overview ? (
            <Text
              style={[
                styles.movieOverview,
                { color: isAmbientActive ? 'rgba(255, 255, 255, 0.70)' : colors.textSecondary },
              ]}
              numberOfLines={3}
            >
              {item.overview}
            </Text>
          ) : null}
        </View>
      </TouchableOpacity>
    );
  };

  const renderHeader = () => (
    <>
      {/* Backdrop */}
      <View style={[styles.backdropContainer, { backgroundColor: detailsBg }]}>
        {heroBackdropUrl ? (
          <Image
            source={{
              uri: heroBackdropUrl,
            }}
            style={styles.backdropImage}
            contentFit="cover"
            cachePolicy="disk"
            priority="high"
            onLoad={() => {
              if (!palette && !paletteFailed && heroBackdropUrl) {
                warmPalette(heroBackdropUrl);
              }
            }}
          />
        ) : (
          <MediaFallback
            variant="backdrop"
            label={collection?.name || collectionName}
            isAmbientActive={isAmbientActive}
            style={styles.backdropImage}
          />
        )}
        <LinearGradient
          colors={heroGradientColors}
          locations={[0, 0.45, 1]}
          style={StyleSheet.absoluteFill}
        />
      </View>

      {/* Content */}
      <View style={[styles.contentContainer, { backgroundColor: detailsBg }]}>
        <Text
          style={[
            styles.eyebrow,
            { color: isAmbientActive ? 'rgba(255, 255, 255, 0.70)' : colors.textSecondary },
          ]}
        >
          COLLECTION
        </Text>
        <Text
          style={[
            styles.collectionTitle,
            { color: isAmbientActive ? '#FFFFFF' : colors.text },
          ]}
        >
          {collection?.name || collectionName}
        </Text>
        {collection?.overview ? (
          <Text
            style={[
              styles.collectionOverview,
              { color: isAmbientActive ? 'rgba(255, 255, 255, 0.88)' : colors.text },
            ]}
          >
            {collection.overview}
          </Text>
        ) : null}

        <View
          style={[
            styles.countPill,
            {
              backgroundColor: isAmbientActive
                ? 'rgba(255, 255, 255, 0.12)'
                : colors.badgeBg,
              borderColor: isAmbientActive
                ? 'rgba(255, 255, 255, 0.18)'
                : colors.border,
            },
          ]}
        >
          <Ionicons
            name="film-outline"
            size={13}
            color={isAmbientActive ? '#FFFFFF' : (useMaterialYou ? colors.primary : ACCENT_COLOR)}
          />
          <Text
            style={[
              styles.countText,
              { color: isAmbientActive ? '#FFFFFF' : (useMaterialYou ? colors.primary : ACCENT_COLOR) },
            ]}
          >
            {sortedParts.length} {sortedParts.length === 1 ? 'Film' : 'Films'}
          </Text>
        </View>

        <View style={styles.actionsRow}>
          <TouchableOpacity
            activeOpacity={0.9}
            style={[
              styles.actionBtn,
              {
                backgroundColor: isAmbientActive
                  ? 'rgba(255, 255, 255, 0.08)'
                  : colors.surfaceContainer,
                borderColor: isAmbientActive
                  ? 'transparent'
                  : colors.border,
              },
              isInWatchlist && {
                backgroundColor: isAmbientActive
                  ? 'rgba(255, 255, 255, 0.20)'
                  : (useMaterialYou ? colors.primary : ACCENT_COLOR),
                borderColor: 'transparent',
              },
              isAmbientActive ? { elevation: 0, shadowOpacity: 0 } : null,
            ]}
            onPress={toggleWatchlist}
          >
            <Feather
              name={isInWatchlist ? "check" : "bookmark"}
              size={18}
              color={
                isInWatchlist
                  ? (isAmbientActive ? '#FFFFFF' : (useMaterialYou ? colors.onPrimary : '#FFFFFF'))
                  : (isAmbientActive ? '#FFFFFF' : colors.text)
              }
            />
            <Text
              style={[
                styles.actionBtnText,
                {
                  color: isInWatchlist
                    ? (isAmbientActive ? '#FFFFFF' : (useMaterialYou ? colors.onPrimary : '#FFFFFF'))
                    : (isAmbientActive ? '#FFFFFF' : colors.text),
                  fontWeight: isInWatchlist ? '700' : '600',
                },
              ]}
            >
              {isInWatchlist ? "Saved" : "Save"}
            </Text>
          </TouchableOpacity>

          <TouchableOpacity
            activeOpacity={0.9}
            style={[
              styles.actionBtn,
              {
                backgroundColor: isAmbientActive
                  ? 'rgba(255, 255, 255, 0.08)'
                  : colors.surfaceContainer,
                borderColor: isAmbientActive
                  ? 'transparent'
                  : colors.border,
              },
              isWatched && {
                backgroundColor: isAmbientActive
                  ? 'rgba(255, 255, 255, 0.20)'
                  : (useMaterialYou ? colors.primary : ACCENT_COLOR),
                borderColor: 'transparent',
              },
              isAmbientActive ? { elevation: 0, shadowOpacity: 0 } : null,
            ]}
            onPress={toggleWatched}
          >
            <Feather
              name={isWatched ? "check-circle" : "eye"}
              size={18}
              color={
                isWatched
                  ? (isAmbientActive ? '#FFFFFF' : (useMaterialYou ? colors.onPrimary : '#FFFFFF'))
                  : (isAmbientActive ? '#FFFFFF' : colors.text)
              }
            />
            <Text
              style={[
                styles.actionBtnText,
                {
                  color: isWatched
                    ? (isAmbientActive ? '#FFFFFF' : (useMaterialYou ? colors.onPrimary : '#FFFFFF'))
                    : (isAmbientActive ? '#FFFFFF' : colors.text),
                  fontWeight: isWatched ? '700' : '600',
                },
              ]}
            >
              {isWatched ? "Watched" : "Mark Watched"}
            </Text>
          </TouchableOpacity>
        </View>
      </View>
    </>
  );

  const renderEmpty = () => {
    if (loading) return null;
    if (error) {
      return (
        <View style={styles.emptyContainer}>
          <Ionicons name="cloud-offline-outline" size={40} color={colors.textSecondary} />
          <Text style={[styles.emptyText, { color: isAmbientActive ? '#FFFFFF' : colors.text, fontWeight: '700', marginTop: 10 }]}>
            Collection unavailable
          </Text>
          <Text style={[styles.emptyText, { color: colors.textSecondary, marginTop: 4 }]}>
            {error}
          </Text>
          <TouchableOpacity
            style={[styles.retryButton, { backgroundColor: useMaterialYou ? colors.primary : ACCENT_COLOR }]}
            onPress={fetchCollection}
            activeOpacity={0.8}
          >
            <Ionicons name="refresh" size={16} color="#FFF" />
            <Text style={[styles.retryButtonText, { color: '#FFF' }]}>Retry</Text>
          </TouchableOpacity>
        </View>
      );
    }
    return (
      <View style={styles.emptyContainer}>
        <Text style={[styles.emptyText, { color: colors.textSecondary }]}>No movies found in this collection.</Text>
      </View>
    );
  };

  return (
    <View style={[styles.root, { backgroundColor: detailsBg }]}>
      <StatusBar translucent backgroundColor="transparent" barStyle={isAmbientActive || isDark ? "light-content" : "dark-content"} />

      {/* Hero + scrolling content are the blur source for the coloured status-bar edge */}
      <BlurTargetView ref={topBlurTarget} style={styles.fill} collapsable={false}>
        {loading ? (
          <FlatList
            data={[]}
            renderItem={() => null}
            ListHeaderComponent={() => (
              <>
                <View style={[styles.backdropContainer, { backgroundColor: detailsBg }]}>
                  <ShimmerBlock width="100%" height="100%" borderRadius={0} />
                </View>
                <View style={[styles.contentContainer, { backgroundColor: detailsBg }]}>
                  <ShimmerBlock width={80} height={12} style={{ marginBottom: 10 }} />
                  <ShimmerBlock width="70%" height={28} style={{ marginBottom: 12 }} />
                  <ShimmerBlock width="100%" height={14} style={{ marginBottom: 6 }} />
                  <ShimmerBlock width="85%" height={14} style={{ marginBottom: 20 }} />
                </View>
                <View style={{ paddingHorizontal: 20 }}>
                  {[1, 2, 3, 4].map((i) => (
                    <MovieCardShimmer key={i} isAmbientActive={isAmbientActive} isDark={isDark} />
                  ))}
                </View>
              </>
            )}
            showsVerticalScrollIndicator={false}
          />
        ) : error && !collection ? (
          <View style={styles.errorScreen}>
            <Ionicons name="cloud-offline-outline" size={44} color={colors.textSecondary} />
            <Text style={[styles.emptyText, { color: isAmbientActive ? '#FFFFFF' : colors.text, fontWeight: '700', fontSize: 18, marginTop: 10 }]}>
              Collection unavailable
            </Text>
            <Text style={[styles.emptyText, { color: colors.textSecondary, marginTop: 4 }]}>
              {error}
            </Text>
            <TouchableOpacity
              style={[styles.retryButton, { backgroundColor: useMaterialYou ? colors.primary : ACCENT_COLOR }]}
              onPress={fetchCollection}
              activeOpacity={0.8}
            >
              <Ionicons name="refresh" size={16} color="#FFF" />
              <Text style={[styles.retryButtonText, { color: '#FFF' }]}>Retry</Text>
            </TouchableOpacity>
          </View>
        ) : (
          <FlatList
            data={sortedParts}
            extraData={watchedIds}
            keyExtractor={(item) => String(item.id)}
            renderItem={renderMovieItem}
            ListHeaderComponent={renderHeader}
            ListEmptyComponent={renderEmpty}
            showsVerticalScrollIndicator={false}
            contentContainerStyle={styles.listContent}
            ItemSeparatorComponent={() => <View style={styles.separator} />}
          />
        )}
      </BlurTargetView>

      {/* Coloured status-bar edge: palette tint plus real blur over the hero */}
      <GradientBlur
        position="top"
        height={TOP_BAR_PADDING + 56}
        intensity={55}
        color={detailsBg}
        blurTarget={topBlurTarget}
        tint={isAmbientActive || isDark ? 'dark' : 'light'}
      />

      {/* Back button HUD */}
      <View style={[styles.topBar, { paddingTop: TOP_BAR_PADDING }]}>
        <TouchableOpacity
          onPress={() => router.back()}
          style={styles.glassBtn}
          activeOpacity={0.95}
        >
          <Ionicons name="chevron-back" size={22} color="#FFF" />
        </TouchableOpacity>
      </View>
    </View>
  );
};

const styles = StyleSheet.create({
  root: {
    flex: 1,
    backgroundColor: C.bg,
  },
  fill: {
    flex: 1,
  },

  topBar: {
    position: 'absolute',
    top: 0,
    left: 0,
    right: 0,
    flexDirection: 'row',
    justifyContent: 'flex-start',
    paddingHorizontal: 16,
    zIndex: 100,
  },
  glassBtn: {
    width: 38,
    height: 38,
    borderRadius: 19,
    backgroundColor: 'rgba(0,0,0,0.45)',
    borderWidth: 1,
    borderColor: 'rgba(255,255,255,0.08)',
    justifyContent: 'center',
    alignItems: 'center',
  },

  backdropContainer: {
    height: 280,
    overflow: 'hidden',
  },
  backdropImage: {
    width: '100%',
    height: '100%',
  },

  contentContainer: {
    marginTop: -40,
    backgroundColor: C.bg,
    borderTopLeftRadius: 32,
    borderTopRightRadius: 32,
    paddingHorizontal: 20,
    paddingTop: 24,
    paddingBottom: 20,
  },

  eyebrow: {
    color: C.mutedSoft,
    fontSize: 11,
    letterSpacing: 2,
    fontWeight: '700',
    marginBottom: 8,
  },
  collectionTitle: {
    fontSize: 26,
    fontWeight: '800',
    color: C.white,
    lineHeight: 32,
    letterSpacing: -0.4,
    marginBottom: 12,
  },
  collectionOverview: {
    color: C.text,
    fontSize: 14.5,
    lineHeight: 23,
    marginBottom: 16,
  },
  countPill: {
    alignSelf: 'flex-start',
    flexDirection: 'row',
    alignItems: 'center',
    gap: 6,
    backgroundColor: 'rgba(201,169,255,0.10)',
    borderWidth: 1,
    borderColor: 'rgba(201,169,255,0.28)',
    paddingHorizontal: 12,
    paddingVertical: 6,
    borderRadius: 100,
    marginBottom: 8,
  },
  countText: {
    color: C.accent,
    fontSize: 12,
    fontWeight: '700',
  },

  actionsRow: {
    flexDirection: 'row',
    gap: 12,
    marginTop: 8,
  },
  actionBtn: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: 8,
    backgroundColor: C.surface2,
    paddingHorizontal: 16,
    paddingVertical: 10,
    borderRadius: 12,
    borderWidth: 1,
    borderColor: C.border,
  },
  actionBtnActive: {
    backgroundColor: C.white,
    borderColor: C.white,
  },
  actionBtnText: {
    color: C.white,
    fontSize: 14,
    fontWeight: '600',
  },

  listContent: {
    paddingBottom: 140,
  },

  movieCard: {
    flexDirection: 'row',
    gap: 14,
    marginHorizontal: 20,
    padding: 12,
    borderRadius: 16,
    backgroundColor: C.surface,
    borderWidth: 1,
    borderColor: C.border,
  },
  moviePoster: {
    width: 100,
    height: 150,
    borderRadius: 12,
    backgroundColor: C.surface2,
  },
  movieInfo: {
    flex: 1,
    justifyContent: 'center',
    gap: 4,
  },
  movieTitle: {
    color: C.white,
    fontSize: 16,
    fontWeight: '700',
    lineHeight: 21,
  },
  movieYear: {
    color: C.mutedSoft,
    fontSize: 12.5,
    fontWeight: '500',
  },
  metaRow: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: 8,
    flexWrap: 'wrap',
    marginTop: 2,
  },
  partWatchedBadge: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: 3,
    backgroundColor: 'rgba(74, 222, 128, 0.12)',
    paddingHorizontal: 6,
    paddingVertical: 2,
    borderRadius: 6,
    borderWidth: 1,
    borderColor: 'rgba(74, 222, 128, 0.25)',
  },
  partWatchedText: {
    color: '#4ADE80',
    fontSize: 10.5,
    fontWeight: '700',
  },
  ratingRow: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: 4,
  },
  ratingText: {
    color: C.mutedSoft,
    fontSize: 12,
    fontWeight: '600',
  },
  movieOverview: {
    color: C.muted,
    fontSize: 12,
    lineHeight: 17,
    marginTop: 4,
  },

  separator: {
    height: 10,
  },

  emptyContainer: {
    alignItems: 'center',
    justifyContent: 'center',
    padding: 40,
  },
  errorScreen: {
    flex: 1,
    alignItems: 'center',
    justifyContent: 'center',
    paddingHorizontal: 32,
  },
  emptyText: {
    color: C.muted,
    fontSize: 14,
    textAlign: 'center',
  },
  retryButton: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: 8,
    marginTop: 14,
    paddingHorizontal: 20,
    paddingVertical: 10,
    borderRadius: 22,
  },
  retryButtonText: {
    fontSize: 14,
    fontWeight: '700',
  },
});

export default CollectionDetails;
