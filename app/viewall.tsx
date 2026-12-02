import React, { useEffect, useState, useRef } from 'react';
import { 
  View, 
  Text, 
  StyleSheet, 
  TouchableOpacity, 
  Image, 
  StatusBar,
  Modal,
  ScrollView
} from 'react-native';
import { LoadingIndicator } from '../src/components/shared/LoadingIndicator';
import { MediaImage } from '../src/components/shared/MediaFallback';
import { useRouter, useLocalSearchParams } from 'expo-router';
import { LegendList } from '@legendapp/list/react-native';
import { TMDBResult, getDiscoverMedia, fetchMoreContentByType } from '../src/tmdb';
import { Ionicons, Feather } from '@expo/vector-icons';
import { ShimmerBlock } from '../src/components/shared/Shimmer';
import { useAppTheme } from '../src/theme';
import { warmPaletteForMedia } from '../src/utils/colorExtractor';
import { LANGUAGE_OPTIONS } from '../src/userPreferences';

const ViewAllPage = () => {
  const router = useRouter();
  const { colors, isDark } = useAppTheme();
  const { title: paramTitle, type: paramType, data: paramData, genreId: paramGenreId, lang: paramLang } = useLocalSearchParams();
  
  const title = paramTitle as string;
  const rawType = (paramType as string) || 'trendingmovies';
  const lang = paramLang as string | undefined;
  const type = rawType === 'lang' ? (lang && lang !== 'all' ? `lang-movies-${lang}` : 'world-cinema') : rawType;
  const data = (() => {
    if (!paramData) return [];
    try {
      const parsed = JSON.parse(paramData as string);
      return Array.isArray(parsed) ? parsed : [];
    } catch {
      return [];
    }
  })();
  const genreId = paramGenreId ? parseInt(paramGenreId as string) : undefined;

  const [movies, setMovies] = useState<TMDBResult[]>(data || []);
  const [isLoading, setIsLoading] = useState(!data || data.length === 0);
  const [page, setPage] = useState(1);
  const [isLoadingMore, setIsLoadingMore] = useState(false);
  const [hasMore, setHasMore] = useState(true);
  const [error, setError] = useState<string | null>(null);
  const [loadMoreError, setLoadMoreError] = useState(false);
  const fetchReqIdRef = useRef(0);

  // --- FILTER STATE ---
  const [showFilters, setShowFilters] = useState(false);
  const [filters, setFilters] = useState({
    genreId: genreId || null,
    year: '',
    language: lang && lang !== 'all' ? lang : '',
    rating: 0,
  });

  const years = ['2026', '2025', '2024', '2023', '2022', '2021', '2020', '2019', '2015', '2010'];
  const languages = LANGUAGE_OPTIONS.map((l) => ({ code: l.code, name: l.label }));
  const ratings = [9, 8, 7, 6, 5];

  // --- FETCHING LOGIC ---
  const fetchContent = async (pageNum: number, currentFilters: typeof filters, isReset: boolean = false) => {
    const reqId = ++fetchReqIdRef.current;
    if (isReset) {
      setIsLoading(true);
      setError(null);
      setLoadMoreError(false);
    } else {
      setIsLoadingMore(true);
      setLoadMoreError(false);
    }

    try {
      const hasCustomFilters = currentFilters.year || currentFilters.language || currentFilters.rating > 0;
      let results: TMDBResult[] = [];

      if (hasCustomFilters) {
        // If filtering, use the Discover API and pass 'type' as the baseCategory
        const baseMediaType = type.toLowerCase().includes('tv') || type.toLowerCase().includes('shows') ? 'tv' : 'movie';
        results = await getDiscoverMedia(baseMediaType, pageNum, currentFilters, type, {
          priority: 'high',
          throwOnError: true,
        });
      } else {
        // If NO filters, fetch the exact category endpoint to keep pagination relevant
        const fetchType = currentFilters.genreId ? `genre/${currentFilters.genreId}` : type;
        results = await fetchMoreContentByType(fetchType, pageNum, {
          priority: 'high',
          throwOnError: true,
        });
      }

      if (reqId !== fetchReqIdRef.current) return;

      if (results.length === 0) {
        if (isReset) setMovies([]);
        setHasMore(false);
      } else {
        // Filter out duplicates before adding to state
        setMovies(prev => {
          if (isReset) return results;
          const existingIds = new Set(prev.map(m => m.id));
          const newUniqueMovies = results.filter(m => !existingIds.has(m.id));
          return [...prev, ...newUniqueMovies];
        });
        setPage(pageNum);
        setHasMore(true);
      }
    } catch (err) {
      if (reqId !== fetchReqIdRef.current) return;
      console.error("Failed to fetch movies:", err);
      if (isReset) {
        setError('Could not load titles. Check your connection and try again.');
      } else {
        setLoadMoreError(true);
      }
    } finally {
      if (reqId === fetchReqIdRef.current) {
        setIsLoading(false);
        setIsLoadingMore(false);
      }
    }
  };

  useEffect(() => {
    if (!data || data.length === 0) {
      fetchContent(1, filters, true);
    } else {
      setPage(1);
      setHasMore(true);
      if (data.length < 20) {
        fetchContent(1, filters, false);
      }
    }
    return () => {
      fetchReqIdRef.current += 1;
    };
  }, []);

  const loadMoreMovies = () => {
    if (isLoading || isLoadingMore || !hasMore || loadMoreError) return;
    fetchContent(page + 1, filters, false);
  };

  const applyFilters = () => {
    setShowFilters(false);
    setMovies([]); 
    fetchContent(1, filters, true); 
  };

  const resetFilters = () => {
    const defaultFilters = { genreId: genreId || null, year: '', language: '', rating: 0 };
    setFilters(defaultFilters);
    setShowFilters(false);
    setMovies([]);
    fetchContent(1, defaultFilters, true);
  };

  // --- RENDERERS ---
  const renderMovieCard = ({ item }: { item: TMDBResult }) => (
    <TouchableOpacity activeOpacity={0.95}
      style={styles.cardContainer}
      onPress={() => {
        warmPaletteForMedia(item);
        if ((item.media_type as string) === 'collection' || (item as any).collection_id) {
          const colId = (item as any).collection_id || item.id;
          const colName = item.title || item.name || '';
          router.push(`/collection/${colId}?name=${encodeURIComponent(colName)}&title=${encodeURIComponent(colName)}`);
          return;
        }
        const mType = item.media_type || (item.first_air_date ? 'tv' : 'movie');
        router.push(`/movie/${item.id}?media_type=${mType}`);
      }}
    >
      <MediaImage
        path={item.poster_path}
        size="w342"
        variant={item.media_type === 'tv' ? 'tv' : 'poster'}
        label={item.title || item.name}
        showLabel
        style={[styles.cardImage, { backgroundColor: colors.surfaceContainer }] as any}
      />
      <View style={styles.ratingBadge}>
         <Ionicons name="star" size={10} color="#FFD700" />
         <Text style={styles.ratingText}>{item.vote_average?.toFixed(1) || 'NR'}</Text>
      </View>
      <Text style={[styles.cardTitle, { color: colors.text }]} numberOfLines={1}>
        {item.title || item.name}
      </Text>
    </TouchableOpacity>
  );

  const renderFooter = () => {
    if (loadMoreError) {
      return (
        <View style={styles.footerLoading}>
          <Text style={[styles.footerErrorText, { color: colors.textSecondary }]}>
            Failed to load more titles
          </Text>
          <TouchableOpacity
            style={[styles.retryButton, { backgroundColor: colors.primary }]}
            onPress={() => fetchContent(page + 1, filters, false)}
            activeOpacity={0.8}
          >
            <Ionicons name="refresh" size={14} color={colors.onPrimary} />
            <Text style={[styles.retryText, { color: colors.onPrimary }]}>Retry</Text>
          </TouchableOpacity>
        </View>
      );
    }
    if (!isLoadingMore) return <View style={{ height: 40 }} />;
    return (
      <View style={styles.footerLoading}>
        <LoadingIndicator size="small" color={colors.primary} />
      </View>
    );
  };

  return (
    <View style={[styles.container, { backgroundColor: colors.background }]}>
      <StatusBar translucent backgroundColor="transparent" barStyle={isDark ? "light-content" : "dark-content"} />

      {/* Header */}
      <View style={[styles.header, { backgroundColor: colors.surfaceContainer, borderBottomColor: colors.border }]}>
        <TouchableOpacity activeOpacity={0.95} onPress={() => router.back()} style={styles.backButton}>
          <Ionicons name="arrow-back" size={24} color={colors.text} />
        </TouchableOpacity>
        <Text style={[styles.title, { color: colors.text }]} numberOfLines={1}>{title}</Text>
        
        {/* Filter Button */}
        <TouchableOpacity
          activeOpacity={0.95}
          onPress={() => setShowFilters(true)}
          style={[styles.filterButton, { backgroundColor: colors.surfaceContainerHigh }]}
        >
          <Feather
            name="sliders"
            size={20}
            color={filters.year || filters.language || filters.rating ? colors.primary : colors.text}
          />
        </TouchableOpacity>
      </View>

      {/* Content */}
      {isLoading ? (
        <ScrollView contentContainerStyle={styles.listContent} showsVerticalScrollIndicator={false}>
          <View style={{ flexDirection: 'row', flexWrap: 'wrap' }}>
            {[1, 2, 3, 4, 5, 6, 7, 8, 9].map((i) => (
              <View key={i} style={styles.cardContainer}>
                <ShimmerBlock width="100%" height={150} borderRadius={8} />
                <ShimmerBlock width="80%" height={12} style={{ marginTop: 6 }} />
              </View>
            ))}
          </View>
        </ScrollView>
      ) : error && movies.length === 0 ? (
        <View style={styles.emptyState}>
          <Ionicons name="cloud-offline-outline" size={44} color={colors.textSecondary} />
          <Text style={[styles.emptyTitle, { color: colors.text }]}>Could not load titles</Text>
          <Text style={[styles.emptySubtitle, { color: colors.textSecondary }]}>{error}</Text>
          <TouchableOpacity
            style={[styles.retryButton, { backgroundColor: colors.primary }]}
            onPress={() => fetchContent(1, filters, true)}
            activeOpacity={0.8}
          >
            <Ionicons name="refresh" size={16} color={colors.onPrimary} />
            <Text style={[styles.retryText, { color: colors.onPrimary }]}>Retry</Text>
          </TouchableOpacity>
        </View>
      ) : movies.length === 0 ? (
        <View style={styles.emptyState}>
          <Ionicons name="film-outline" size={44} color={colors.textSecondary} />
          <Text style={[styles.emptyTitle, { color: colors.text }]}>No titles found</Text>
          <Text style={[styles.emptySubtitle, { color: colors.textSecondary }]}>
            Try adjusting or resetting your filters.
          </Text>
          {(filters.year || filters.language || filters.rating > 0) && (
            <TouchableOpacity
              style={[styles.retryButton, { backgroundColor: colors.primary }]}
              onPress={resetFilters}
              activeOpacity={0.8}
            >
              <Text style={[styles.retryText, { color: colors.onPrimary }]}>Reset Filters</Text>
            </TouchableOpacity>
          )}
        </View>
      ) : (
        <LegendList
          data={movies}
          renderItem={renderMovieCard}
          keyExtractor={(item, index) => `${item.id}-${index}`}
          numColumns={3}
          recycleItems={true}
          estimatedItemSize={200}
          contentContainerStyle={styles.listContent}
          onEndReached={loadMoreMovies}
          onEndReachedThreshold={0.5}
          ListFooterComponent={renderFooter}
        />
      )}

      {/* FILTER MODAL */}
      <Modal visible={showFilters} animationType="slide" transparent={true}>
        {/* Plain scrim: an RN Modal renders in its own window on Android, so a
            BlurView here has no BlurTargetView to sample and would silently do
            nothing (it only tinted the overlay). */}
        <View
          style={[
            styles.modalOverlay,
            { backgroundColor: isDark ? 'rgba(0, 0, 0, 0.66)' : 'rgba(255, 255, 255, 0.66)' },
          ]}
        >
          <View style={[styles.modalContent, { backgroundColor: colors.surfaceContainer }]}>
            <View style={styles.modalHeader}>
              <Text style={[styles.modalTitle, { color: colors.text }]}>Filters</Text>
              <TouchableOpacity activeOpacity={0.95} onPress={() => setShowFilters(false)}>
                <Ionicons name="close" size={24} color={colors.text} />
              </TouchableOpacity>
            </View>

            <ScrollView showsVerticalScrollIndicator={false} contentContainerStyle={{ gap: 20 }}>
              {/* Year Filter */}
              <View>
                <Text style={[styles.filterSectionTitle, { color: colors.textSecondary }]}>Release Year</Text>
                <ScrollView horizontal showsHorizontalScrollIndicator={false} style={{ marginHorizontal: -24 }} contentContainerStyle={[styles.filterRow, { paddingHorizontal: 24 }]}>
                  {years.map(y => (
                    <TouchableOpacity activeOpacity={0.95} 
                      key={y} 
                      style={[
                        styles.filterChip,
                        { backgroundColor: colors.surfaceContainerHigh, borderColor: colors.border },
                        filters.year === y && { backgroundColor: colors.primary, borderColor: colors.primary }
                      ]}
                      onPress={() => setFilters({...filters, year: filters.year === y ? '' : y})}
                    >
                      <Text style={[
                        styles.filterChipText,
                        { color: colors.text },
                        filters.year === y && { color: colors.onPrimary, fontWeight: 'bold' }
                      ]}>{y}</Text>
                    </TouchableOpacity>
                  ))}
                </ScrollView>
              </View>

              {/* Language Filter */}
              <View>
                <Text style={[styles.filterSectionTitle, { color: colors.textSecondary }]}>Language</Text>
                <ScrollView horizontal showsHorizontalScrollIndicator={false} style={{ marginHorizontal: -24 }} contentContainerStyle={[styles.filterRow, { paddingHorizontal: 24 }]}>
                  {languages.map(lang => (
                    <TouchableOpacity activeOpacity={0.95} 
                      key={lang.code} 
                      style={[
                        styles.filterChip,
                        { backgroundColor: colors.surfaceContainerHigh, borderColor: colors.border },
                        filters.language === lang.code && { backgroundColor: colors.primary, borderColor: colors.primary }
                      ]}
                      onPress={() => setFilters({...filters, language: filters.language === lang.code ? '' : lang.code})}
                    >
                      <Text style={[
                        styles.filterChipText,
                        { color: colors.text },
                        filters.language === lang.code && { color: colors.onPrimary, fontWeight: 'bold' }
                      ]}>{lang.name}</Text>
                    </TouchableOpacity>
                  ))}
                </ScrollView>
              </View>

              {/* Rating Filter */}
              <View>
                <Text style={[styles.filterSectionTitle, { color: colors.textSecondary }]}>Minimum Rating</Text>
                <ScrollView horizontal showsHorizontalScrollIndicator={false} style={{ marginHorizontal: -24 }} contentContainerStyle={[styles.filterRow, { paddingHorizontal: 24 }]}>
                  {ratings.map(r => (
                    <TouchableOpacity activeOpacity={0.95} 
                      key={r} 
                      style={[
                        styles.filterChip,
                        { backgroundColor: colors.surfaceContainerHigh, borderColor: colors.border },
                        filters.rating === r && { backgroundColor: colors.primary, borderColor: colors.primary }
                      ]}
                      onPress={() => setFilters({...filters, rating: filters.rating === r ? 0 : r})}
                    >
                      <View style={{flexDirection: 'row', alignItems: 'center', gap: 4}}>
                         <Ionicons name="star" size={14} color={filters.rating === r ? colors.onPrimary : '#FFD700'} />
                         <Text style={[
                           styles.filterChipText,
                           { color: colors.text },
                           filters.rating === r && { color: colors.onPrimary, fontWeight: 'bold' }
                         ]}>{r}+</Text>
                      </View>
                    </TouchableOpacity>
                  ))}
                </ScrollView>
              </View>
            </ScrollView>

            <View style={[styles.modalFooter, { borderTopColor: colors.border }]}>
              <TouchableOpacity
                activeOpacity={0.95}
                style={[styles.resetButton, { backgroundColor: colors.surfaceContainerHigh }]}
                onPress={resetFilters}
              >
                <Text style={[styles.resetText, { color: colors.text }]}>Reset</Text>
              </TouchableOpacity>
              <TouchableOpacity
                activeOpacity={0.95}
                style={[styles.applyButton, { backgroundColor: colors.primary }]}
                onPress={applyFilters}
              >
                <Text style={[styles.applyText, { color: colors.onPrimary }]}>Apply Filters</Text>
              </TouchableOpacity>
            </View>
          </View>
        </View>
      </Modal>
    </View>
  );
};

const styles = StyleSheet.create({
  container: { flex: 1, backgroundColor: '#141414' },
  header: { flexDirection: 'row', alignItems: 'center', paddingTop: (StatusBar.currentHeight || 0) + 10, paddingBottom: 15, paddingHorizontal: 16, backgroundColor: 'rgba(20, 20, 20, 0.95)', borderBottomWidth: 1, borderBottomColor: 'rgba(255, 255, 255, 0.1)' },
  backButton: { marginRight: 16 },
  title: { flex: 1, color: 'white', fontSize: 20, fontWeight: 'bold' },
  filterButton: { padding: 8, backgroundColor: 'rgba(255,255,255,0.1)', borderRadius: 8 },
  loadingContainer: { flex: 1, justifyContent: 'center', alignItems: 'center' },
  listContent: { paddingHorizontal: 8, paddingTop: 16, paddingBottom: 40 },
  cardContainer: { flex: 1 / 3, padding: 6 },
  cardImage: { width: '100%', aspectRatio: 2 / 3, borderRadius: 8, backgroundColor: '#222' },
  ratingBadge: { position: 'absolute', top: 10, right: 10, backgroundColor: 'rgba(0,0,0,0.8)', paddingHorizontal: 4, paddingVertical: 2, borderRadius: 4, flexDirection: 'row', alignItems: 'center', gap: 2 },
  ratingText: { color: '#FFF', fontSize: 10, fontWeight: 'bold' },
  cardTitle: { color: '#E5E5E5', fontSize: 12, marginTop: 6 },
  footerLoading: { paddingVertical: 20, justifyContent: 'center', alignItems: 'center' },
  modalOverlay: { flex: 1, justifyContent: 'flex-end' },
  modalContent: { backgroundColor: '#1A1A1A', borderTopLeftRadius: 24, borderTopRightRadius: 24, padding: 24, maxHeight: '80%' },
  modalHeader: { flexDirection: 'row', justifyContent: 'space-between', alignItems: 'center', marginBottom: 24 },
  modalTitle: { color: 'white', fontSize: 22, fontWeight: 'bold' },
  filterSectionTitle: { color: '#AAA', fontSize: 14, marginBottom: 10, fontWeight: '600' },
  filterRow: { gap: 10, paddingBottom: 8 },
  filterChip: { paddingHorizontal: 16, paddingVertical: 8, borderRadius: 20, backgroundColor: '#2A2A2A', borderWidth: 1, borderColor: '#333' },
  filterChipActive: { backgroundColor: 'white', borderColor: 'white' },
  filterChipText: { color: '#DDD', fontSize: 14 },
  filterChipTextActive: { color: '#000', fontWeight: 'bold' },
  modalFooter: { flexDirection: 'row', gap: 12, marginTop: 24, paddingTop: 16, borderTopWidth: 1, borderTopColor: '#333' },
  resetButton: { flex: 1, paddingVertical: 14, borderRadius: 12, backgroundColor: '#2A2A2A', alignItems: 'center' },
  resetText: { color: 'white', fontSize: 16, fontWeight: 'bold' },
  applyButton: { flex: 2, paddingVertical: 14, borderRadius: 12, backgroundColor: '#E50914', alignItems: 'center' },
  applyText: { color: 'white', fontSize: 16, fontWeight: 'bold' },
  emptyState: { flex: 1, justifyContent: 'center', alignItems: 'center', paddingHorizontal: 32, gap: 8 },
  emptyTitle: { fontSize: 18, fontWeight: '700', textAlign: 'center', marginTop: 4 },
  emptySubtitle: { fontSize: 14, textAlign: 'center', lineHeight: 20, marginBottom: 8 },
  footerErrorText: { fontSize: 13, marginBottom: 8 },
  retryButton: { flexDirection: 'row', alignItems: 'center', gap: 6, paddingHorizontal: 20, paddingVertical: 10, borderRadius: 22 },
  retryText: { fontSize: 14, fontWeight: '700' },
});

export default ViewAllPage;
