import React, { useEffect, useState, useMemo, useRef } from 'react';
import { 
  View, 
  Text, 
  StyleSheet, 
  Dimensions, 
  FlatList, 
  Image, 
  TouchableOpacity,
  ScrollView,
  Linking,
  StatusBar 
} from 'react-native';
import { LoadingIndicator } from '../src/components/shared/LoadingIndicator';
import { MediaImage } from '../src/components/shared/MediaFallback';
import { SafeAreaView, useSafeAreaInsets } from 'react-native-safe-area-context';
import { useRouter, useLocalSearchParams } from 'expo-router';
import { Ionicons, MaterialIcons, Feather } from '@expo/vector-icons';
import { hasSavedItem, addSavedItem, removeSavedItem } from '../src/database';
import { toggleWatchlistGlobal } from '../src/state/savedState';
import { 
  fetchMoreContentByType, 
  getImageUrl, 
  getMediaDetails, 
  getSimilarMedia,
  getSeasonEpisodes,
  TMDBCastMember 
} from '../src/tmdb';

import { LinearGradient } from 'expo-linear-gradient'; 
import Animated, {
  useSharedValue,
  useAnimatedStyle,
  withTiming,
  withRepeat,
  withSequence,
  Easing,
  interpolate,
} from 'react-native-reanimated';
import { useAppTheme, shadows, getActiveGlowShadow, palette } from '../src/theme';
import { warmPaletteForMedia } from '../src/utils/colorExtractor';

const { width, height } = Dimensions.get('window');

// --- IMAGE SIZE CONSTANTS for clarity and performance ---
const IMAGE_SIZES = {
  THUMBNAIL: 'w154',    
  POSTER_DETAIL: 'w780', 
  PROFILE: 'w185',      
  STILL: 'w300',        
  BLURRED_BG: 'original', 
};
// --------------------------------------------------------

// --- SKELETON ANIMATION COMPONENTS ---

const SHIMMER_WIDTH = width * 0.7; // Width of the shimmering gradient

const SkeletonShimmer = ({ children, containerStyle = {} }: any) => {
  const { isDark } = useAppTheme();
  const shimmer = useSharedValue(-SHIMMER_WIDTH);

  useEffect(() => {
    shimmer.value = withRepeat(
      withTiming(width + SHIMMER_WIDTH, { duration: 1500, easing: Easing.linear }),
      -1,
      false
    );
  }, []);

  const animatedStyle = useAnimatedStyle(() => {
    return {
      transform: [{ translateX: shimmer.value }],
    };
  });

  return (
    <View style={[styles.skeletonShimmerContainer, containerStyle]}>
      {children}
      <Animated.View style={[StyleSheet.absoluteFill, animatedStyle]}>
        <LinearGradient
          colors={isDark ? ['rgba(255, 255, 255, 0.05)', 'rgba(255, 255, 255, 0.18)', 'rgba(255, 255, 255, 0.05)'] : ['rgba(0, 0, 0, 0.04)', 'rgba(0, 0, 0, 0.10)', 'rgba(0, 0, 0, 0.04)']}
          start={{ x: 0, y: 0.5 }}
          end={{ x: 1, y: 0.5 }}
          // style={styles.skeletonShimmerGradient}
        />
      </Animated.View>
    </View>
  );
};

// 1. Corrected Skeleton Header (Single Shimmer Instance)
const SkeletonHeader = () => {
  const { isDark } = useAppTheme();
  const placeholderColor = isDark ? 'rgba(255, 255, 255, 0.15)' : 'rgba(0, 0, 0, 0.08)';
  return (
  <View style={styles.headerContainer}>
    <SkeletonShimmer containerStyle={styles.skeletonPosterImageContainer}>
      {/* Placeholder within the shimmer boundary */}
      <View style={[styles.skeletonPosterImage, { backgroundColor: placeholderColor }]} />
    </SkeletonShimmer>

    <View style={styles.headerInfo}>
      <SkeletonShimmer containerStyle={{ borderRadius: 4, width: '100%', height: 24, marginBottom: 8 }}>
        <View style={[styles.skeletonLine, { width: '80%', height: 24, backgroundColor: placeholderColor }]} />
      </SkeletonShimmer>

      <SkeletonShimmer containerStyle={{ borderRadius: 4, width: '100%', height: 16 }}>
        <View style={[styles.skeletonLine, { width: '50%', height: 16, backgroundColor: placeholderColor }]} />
      </SkeletonShimmer>
      
      <View style={styles.metaRow}>
        <SkeletonShimmer containerStyle={[styles.skeletonChipContainer, { backgroundColor: placeholderColor }]}><View style={[styles.skeletonChip, { backgroundColor: placeholderColor }]} /></SkeletonShimmer>
        <SkeletonShimmer containerStyle={[styles.skeletonChipContainer, { backgroundColor: placeholderColor }]}><View style={[styles.skeletonChip, { backgroundColor: placeholderColor }]} /></SkeletonShimmer>
        <SkeletonShimmer containerStyle={[styles.skeletonChipContainer, { backgroundColor: placeholderColor }]}><View style={[styles.skeletonChip, { backgroundColor: placeholderColor }]} /></SkeletonShimmer>
      </View>
      
      <View style={styles.heroActionRow}>
        <SkeletonShimmer containerStyle={[styles.skeletonHeroIcon, { backgroundColor: placeholderColor }]}><View style={[styles.skeletonHeroIconPlaceholder, { backgroundColor: placeholderColor }]} /></SkeletonShimmer>
        <SkeletonShimmer containerStyle={[styles.skeletonHeroIcon, { backgroundColor: placeholderColor }]}><View style={[styles.skeletonHeroIconPlaceholder, { backgroundColor: placeholderColor }]} /></SkeletonShimmer>
        <SkeletonShimmer containerStyle={[styles.skeletonHeroIcon, { backgroundColor: placeholderColor }]}><View style={[styles.skeletonHeroIconPlaceholder, { backgroundColor: placeholderColor }]} /></SkeletonShimmer>
      </View>
    </View>
  </View>
  );
};

// 2. Corrected Skeleton Section (Shimmer applied to each item, which is standard for lists)
const SkeletonSection = ({ numItems = 6, itemWidth = width * 0.25, itemHeight = width * 0.34 + 30 }) => {
  const { isDark } = useAppTheme();
  const placeholderColor = isDark ? 'rgba(255, 255, 255, 0.15)' : 'rgba(0, 0, 0, 0.08)';
  return (
  <View style={styles.section}>
    <SkeletonShimmer containerStyle={{ borderRadius: 4, width: '40%', height: 20, marginBottom: 12 }}>
      <View style={[styles.skeletonLine, { width: '100%', height: 20, backgroundColor: placeholderColor }]} />
    </SkeletonShimmer>
    
    <ScrollView horizontal showsHorizontalScrollIndicator={false} style={{ marginHorizontal: -18 }} contentContainerStyle={{ paddingHorizontal: 18 }}>
      {Array(numItems).fill(0).map((_, index) => (
        <View key={index} style={[styles.skeletonItem, { width: itemWidth, height: itemHeight }]}>
          <SkeletonShimmer containerStyle={[styles.skeletonItemShimmer, { backgroundColor: placeholderColor }]}>
            <View style={[styles.skeletonImagePlaceholder, { width: '100%', height: itemWidth * 1.4, backgroundColor: placeholderColor }]} />
          </SkeletonShimmer>
          
          <SkeletonShimmer containerStyle={{ borderRadius: 4, width: '100%', height: 12, marginTop: 6 }}>
            <View style={[styles.skeletonLine, { width: '80%', height: 12, backgroundColor: placeholderColor }]} />
          </SkeletonShimmer>
          
          <SkeletonShimmer containerStyle={{ borderRadius: 4, width: '100%', height: 10, marginTop: 4 }}>
            <View style={[styles.skeletonLine, { width: '60%', height: 10, backgroundColor: placeholderColor }]} />
          </SkeletonShimmer>
        </View>
      ))}
    </ScrollView>
  </View>
  );
};

const SkeletonDetails = () => {
  const { isDark } = useAppTheme();
  const placeholderColor = isDark ? 'rgba(255, 255, 255, 0.15)' : 'rgba(0, 0, 0, 0.08)';
  return (
  <View style={styles.detailsContent}>
    <SkeletonHeader />
    
    {/* Overview section */}
    <View style={styles.section}>
      <SkeletonShimmer containerStyle={{ borderRadius: 4, width: '50%', height: 20, marginBottom: 12 }}>
        <View style={[styles.skeletonLine, { width: '100%', height: 20, backgroundColor: placeholderColor }]} />
      </SkeletonShimmer>
      
      {/* Overview text lines */}
      {[1, 2, 3].map((i) => (
        <SkeletonShimmer key={i} containerStyle={{ borderRadius: 4, width: i === 3 ? '80%' : '100%', height: 14, marginBottom: 6 }}>
          <View style={[styles.skeletonLine, { width: '100%', height: 14, backgroundColor: placeholderColor }]} />
        </SkeletonShimmer>
      ))}
    </View>
    
    {/* Cast section */}
    <SkeletonSection numItems={5} /> 
    
    {/* Similar section */}
    <SkeletonSection numItems={5} itemWidth={width * 0.28} itemHeight={width * 0.42 + 30}/> 
  </View>
  );
};

// --------------------------------------------------------

const ListDetails = ({ route }: any) => {
  const router = useRouter();
  const { colors, isDark } = useAppTheme();
  const { contentType = 'trending', title, initialSelectedMovie } = useLocalSearchParams();
  const initialMovies = route?.params?.movies || [];
  
  const insets = useSafeAreaInsets();
  
  const [movies, setMovies] = useState<any[]>(initialMovies || []);
  const [selectedMovie, setSelectedMovie] = useState<any>(null);
  const [isLoading, setIsLoading] = useState(!initialMovies || initialMovies.length === 0);
  const [loadError, setLoadError] = useState<string | null>(null);
  const [similarMovies, setSimilarMovies] = useState<any[]>([]);
  const [isSimilarLoading, setIsSimilarLoading] = useState(false);
  const [isInWatchlist, setIsInWatchlist] = useState(false);
  const [selectedSeason, setSelectedSeason] = useState<any>(null);
  const [episodes, setEpisodes] = useState<any[]>([]);
  const [loadingEpisodes, setLoadingEpisodes] = useState(false);
  const [episodesError, setEpisodesError] = useState<string | null>(null);
  
  const [bgPoster, setBgPoster] = useState<any>(null);
  
  const mainScrollViewRef = useRef<any>(null);
  const moviePressReqRef = useRef(0);
  const episodeReqRef = useRef(0);
  const similarReqRef = useRef(0);
  const lastTargetMovieRef = useRef<any>(null);

  const scale = useSharedValue(1);
  const animatedBgStyle = useAnimatedStyle(() => {
    return {
      transform: [{ scale: scale.value }],
    };
  });

  useEffect(() => {
    scale.value = withRepeat(
      withSequence(
        withTiming(1.15, { duration: 15000, easing: Easing.inOut(Easing.ease) }),
        withTiming(1, { duration: 15000, easing: Easing.inOut(Easing.ease) })
      ),
      -1, true
    );

    const firstMovie = initialSelectedMovie || initialMovies?.[0];
    if (firstMovie) {
      setBgPoster(firstMovie.poster_path); 
      handleMoviePress(firstMovie);
    } else if (!initialMovies || initialMovies.length === 0) {
      loadMovies(); 
    }

    return () => {
      moviePressReqRef.current += 1;
      episodeReqRef.current += 1;
      similarReqRef.current += 1;
    };
  }, [initialSelectedMovie]); 

  const loadMovies = async () => {
    const reqId = ++moviePressReqRef.current;
    setIsLoading(true);
    setLoadError(null);
    lastTargetMovieRef.current = null;
    try {
      const typeStr = Array.isArray(contentType) ? contentType[0] : contentType;
      const data = await fetchMoreContentByType(typeStr, 1, {
        priority: 'high',
        throwOnError: true,
      });
      if (reqId !== moviePressReqRef.current) return;
      setMovies(data);
      if (data.length > 0) {
        setBgPoster(data[0].poster_path);
        await handleMoviePress(data[0]);
      } else {
        setIsLoading(false);
      }
    } catch (error) {
      if (reqId !== moviePressReqRef.current) return;
      console.error('Failed to fetch movies:', error);
      setLoadError('Could not load titles. Check your connection and try again.');
      setIsLoading(false);
    }
  };

  const fetchSimilarMovies = async (movieId: any, mediaType: any) => {
    const reqId = ++similarReqRef.current;
    setIsSimilarLoading(true);
    try {
      const media = await getSimilarMedia(movieId, mediaType, 1, { priority: 'high' });
      if (reqId === similarReqRef.current) {
        setSimilarMovies(media);
      }
    } catch (error) {
      console.error('Failed to fetch similar movies:', error);
    } finally {
      if (reqId === similarReqRef.current) {
        setIsSimilarLoading(false);
      }
    }
  };

  const handleMoviePress = async (movie: any) => {
    const reqId = ++moviePressReqRef.current;
    episodeReqRef.current += 1;
    similarReqRef.current += 1;
    lastTargetMovieRef.current = movie;
    setSelectedMovie(null);
    setSelectedSeason(null);
    setEpisodes([]);
    setEpisodesError(null);
    setSimilarMovies([]);
    setLoadError(null);
    setIsLoading(true);

    // Scroll to top
    mainScrollViewRef.current?.scrollTo({ y: 0, animated: false });

    try {
      const mType = movie.media_type || (movie.first_air_date ? 'tv' : 'movie');
      const details = await getMediaDetails(movie.id, mType, 'US', { priority: 'high' });
      if (reqId !== moviePressReqRef.current) return;

      setBgPoster(details.poster_path);
      setSelectedMovie(details);

      if (details) {
        fetchSimilarMovies(details.id, details.media_type);
        checkIfInWatchlist(details);

        if (details.media_type === 'tv' && details.seasons && details.seasons.length > 0) {
          const validSeasons = details.seasons.filter((s: any) => s.season_number > 0);
          const firstSeason = validSeasons[0] || details.seasons[0];
          if (firstSeason) {
            handleSeasonSelect(firstSeason.season_number, details.id);
          }
        }
      }
    } catch (error) {
      if (reqId !== moviePressReqRef.current) return;
      console.error('Failed to fetch movie details:', error);
      setLoadError('Could not load details. Check your connection and try again.');
    } finally {
      if (reqId === moviePressReqRef.current) {
        setIsLoading(false);
      }
    }
  };

  const checkIfInWatchlist = (movieDetails: any) => {
    if (!movieDetails) return;
    setIsInWatchlist(hasSavedItem(movieDetails.id, 'watchlist'));
  };

  const toggleWatchlist = () => {
    if (!selectedMovie) return;
    const willExist = !hasSavedItem(selectedMovie.id, 'watchlist');
    setIsInWatchlist(willExist);
    toggleWatchlistGlobal(selectedMovie);
  };

  const openTelegramSearch = () => {
    if (!selectedMovie) return;
    const title = selectedMovie.title || selectedMovie.name;
    const date = selectedMovie.release_date || selectedMovie.first_air_date;
    const year = date ? date.substring(0, 4) : '';
    const message = encodeURIComponent(`${title} ${year}`);
    
    const telegramLink = `tg://msg?text=${message}`;
    Linking.openURL(telegramLink).catch(err => {
      const webLink = `https://t.me/share/url?text=${message}`;
      Linking.openURL(webLink);
    });
  };
  
  const openTorrentSearch = () => {
    if (!selectedMovie) return;
    const mType = selectedMovie.media_type || (selectedMovie.first_air_date ? 'tv' : 'movie');
    router.push(`/search?prefillQuery=${encodeURIComponent(`${selectedMovie.title || selectedMovie.name}`)}&fromMovieId=${selectedMovie.id}&fromMediaType=${mType}`);
  };

  const handleSeasonSelect = async (seasonNumber: any, movieIdOverride?: number) => {
    const targetMovieId = movieIdOverride ?? selectedMovie?.id;
    if (!targetMovieId) return;
    const reqId = ++episodeReqRef.current;
    setSelectedSeason(seasonNumber);
    setEpisodesError(null);
    setLoadingEpisodes(true);
    try {
      const seasonEpisodes = await getSeasonEpisodes(targetMovieId, seasonNumber, { priority: 'high' });
      if (reqId === episodeReqRef.current) {
        setEpisodes(seasonEpisodes);
      }
    } catch (error) {
      if (reqId === episodeReqRef.current) {
        console.error('Failed to fetch episodes:', error);
        setEpisodes([]);
        setEpisodesError("Couldn't load episodes.");
      }
    } finally {
      if (reqId === episodeReqRef.current) {
        setLoadingEpisodes(false);
      }
    }
  };

  const renderMovieCard = ({ item }: any) => (
    <TouchableOpacity activeOpacity={0.95} 
      style={styles.movieCard}
      onPress={() => handleMoviePress(item)}
    >
      <MediaImage
        path={item.poster_path}
        size={IMAGE_SIZES.THUMBNAIL}
        variant={item.media_type === 'tv' ? 'tv' : 'poster'}
        label={item.title || item.name}
        showLabel
        style={[styles.cardImage, { backgroundColor: colors.surfaceContainerHigh }, selectedMovie?.id === item.id && [styles.selectedMovieCard, { backgroundColor: colors.primaryContainer, borderColor: colors.primary, ...getActiveGlowShadow(colors.primary) }]] as any}
      />
      <Text style={[styles.cardTitle, { color: colors.text, fontSize: 12 }]} numberOfLines={2}>
        {item.title || item.name}
      </Text>
      <View style={styles.ratingRow}>
        <Ionicons name="star" size={12} color={palette.yellow} />
        <Text style={[styles.rating, { color: colors.textSecondary }]}>
          {typeof item.vote_average === 'number' ? item.vote_average.toFixed(1) : 'NR'}
        </Text>
      </View>
    </TouchableOpacity>
    
  );

  // Render Movie Details Section
  const renderMovieDetails = () => {
    const castData: TMDBCastMember[] = selectedMovie.cast || [];
    
    return (
      <View style={styles.detailsContent}> 
        {/* Movie Header */}
        <View style={styles.headerContainer}>
          <MediaImage
            path={selectedMovie.poster_path}
            size={IMAGE_SIZES.POSTER_DETAIL}
            variant={selectedMovie.media_type === 'tv' ? 'tv' : 'poster'}
            label={selectedMovie.title || selectedMovie.name}
            showLabel
            style={[styles.posterImage, { backgroundColor: colors.surfaceContainerHigh }] as any}
          />
          <View style={styles.headerInfo}>
            <Text style={[styles.movieTitle, { color: colors.text }]}>
              {selectedMovie.title || selectedMovie.name}
            </Text>
            
            <View style={styles.metaRow}>
              <View style={[styles.metaChip, { backgroundColor: colors.surfaceContainer, borderColor: colors.border }]}>
                <Ionicons name="star" size={14} color={palette.yellow} />
                <Text style={[styles.metaText, { color: colors.text }]}>
                  {typeof selectedMovie.vote_average === 'number' ? selectedMovie.vote_average.toFixed(1) : 'NR'}
                </Text>
              </View>
              <View style={[styles.metaChip, { backgroundColor: colors.surfaceContainer, borderColor: colors.border }]}>
                <Text style={[styles.metaText, { color: colors.text }]}>
                  {(selectedMovie.release_date || selectedMovie.first_air_date)?.split('-')[0] || 'N/A'}
                </Text>
              </View>
              {selectedMovie.certification && (
                <View style={[styles.metaChip, { backgroundColor: colors.surfaceContainer, borderColor: colors.border }]}>
                  <Text style={[styles.metaText, { color: colors.text }]}>{selectedMovie.certification}</Text>
                </View>
              )}
              <View style={[styles.metaChip, { backgroundColor: colors.surfaceContainer, borderColor: colors.border }]}>
                <Text style={[styles.metaText, { color: colors.text }]}>{selectedMovie.media_type === 'movie' ? 'Movie' : 'TV Show'}</Text>
              </View>
            </View>
            
            <View style={styles.heroActionRow}>
              <TouchableOpacity activeOpacity={0.95} style={[styles.heroIcon, { backgroundColor: colors.surfaceContainerHigh, borderColor: colors.border }]} onPress={openTelegramSearch}>
                <Ionicons name="paper-plane-outline" size={20} color={colors.text} />
              </TouchableOpacity>
              <TouchableOpacity activeOpacity={0.95} style={[styles.heroIcon, { backgroundColor: colors.surfaceContainerHigh, borderColor: colors.border }]} onPress={openTorrentSearch}>
                <Feather name="download" size={20} color={colors.text} />
              </TouchableOpacity>
              <TouchableOpacity activeOpacity={0.95} style={[styles.heroIcon, { backgroundColor: colors.surfaceContainerHigh, borderColor: colors.border }]} onPress={toggleWatchlist}>
                <MaterialIcons 
                  name={isInWatchlist ? "bookmark" : "bookmark-outline"} 
                  size={20} 
                  color={isInWatchlist ? colors.primary : colors.text} 
                />
              </TouchableOpacity>
            </View>

          </View>
        </View>
        
        {/* Overview Section */}
        <View style={styles.section}>
          <Text style={[styles.sectionTitle, { color: colors.text }]}>Overview</Text>
          <Text style={[styles.overviewText, { color: colors.textSecondary }]}>{selectedMovie.overview}</Text>
        </View>

        {/* Director Section */}
        {selectedMovie.media_type === 'movie' && selectedMovie.director && (
          <View style={styles.section}>
            <Text style={[styles.sectionTitle, { color: colors.text }]}>Director</Text>
            <TouchableOpacity activeOpacity={0.95} 
              style={[styles.directorContainer, { backgroundColor: colors.surfaceContainer, borderColor: colors.border }]}
              onPress={() => {
                warmPaletteForMedia(selectedMovie.director);
                router.push(`/cast/${selectedMovie.director.id}`);
              }}
            >
              <Text style={[styles.directorName, { color: colors.text }]}>{selectedMovie.director.name}</Text>
              <Feather name="chevron-right" size={20} color={colors.primary} />
            </TouchableOpacity>
          </View>
        )}

        {/* Cast Section */}
        {castData.length > 0 && (
          <View style={styles.section}>
            <Text style={[styles.sectionTitle, { color: colors.text }]}>Cast</Text>
            <FlatList
              horizontal
              style={{ marginHorizontal: -18 }}
              data={castData.slice(0, 6)} 
              keyExtractor={(item) => `cast-${item.id}`} 
              renderItem={({ item }) => ( 
                <TouchableOpacity activeOpacity={0.95} 
                  style={styles.castItem}
                  onPress={() => {
                    warmPaletteForMedia(item);
                    router.push(`/cast/${item.id}`);
                  }}
                >
                  <MediaImage
                    path={item.profile_path}
                    size={IMAGE_SIZES.PROFILE}
                    variant="person"
                    label={item.name}
                    style={[styles.castImage, { backgroundColor: colors.surfaceContainer }] as any}
                  />
                  <Text style={[styles.castName, { color: colors.text }]} numberOfLines={1}>{item.name}</Text>
                  <Text style={[styles.characterName, { color: colors.textSecondary }]} numberOfLines={1}>{item.character}</Text>
                </TouchableOpacity>
              )}
              showsHorizontalScrollIndicator={false}
              contentContainerStyle={{ paddingHorizontal: 18 }}
              nestedScrollEnabled={true} 
            />
          </View>
        )}

        {/* Add Seasons Section for TV Shows */}
        {selectedMovie.media_type === 'tv' && selectedMovie.seasons && (
          <View style={styles.section}>
            <Text style={[styles.sectionTitle, { color: colors.text }]}>Seasons</Text>
            <ScrollView 
              horizontal 
              showsHorizontalScrollIndicator={false}
              style={styles.seasonTabsContainer}
              contentContainerStyle={{ paddingHorizontal: 18 }}
              nestedScrollEnabled={true} 
            >
              {(selectedMovie.seasons.filter((s: any) => s.season_number > 0).length > 0
                ? selectedMovie.seasons.filter((s: any) => s.season_number > 0)
                : selectedMovie.seasons
              ).map((season: any) => (
                <TouchableOpacity activeOpacity={0.95}
                  key={`season-${season.id}`}
                  style={[
                    styles.seasonTab,
                    { backgroundColor: colors.surfaceContainer, borderColor: colors.border, borderRadius: 22 },
                    selectedSeason === season.season_number && [styles.seasonTabActive, { backgroundColor: colors.primaryContainer, borderColor: colors.primary }]
                  ]}
                  onPress={() => handleSeasonSelect(season.season_number)}
                >
                  <Text style={[
                    styles.seasonTabText,
                    { color: colors.textSecondary },
                    selectedSeason === season.season_number && [styles.seasonTabTextActive, { color: colors.primary }]
                  ]}>
                    {season.name}
                  </Text>
                </TouchableOpacity>
              ))}
            </ScrollView>

            {/* Episodes Section */}
            {selectedSeason !== null && ( 
              <View style={styles.episodesContainer}>
                {loadingEpisodes ? (
                  <LoadingIndicator size="large" color={colors.primary} />
                ) : episodesError ? (
                  <View style={{ alignItems: 'center', paddingVertical: 16, gap: 8 }}>
                    <Text style={{ color: colors.textSecondary, fontSize: 13 }}>{episodesError}</Text>
                    <TouchableOpacity
                      style={{ flexDirection: 'row', alignItems: 'center', gap: 6, backgroundColor: colors.primary, paddingHorizontal: 16, paddingVertical: 8, borderRadius: 18 }}
                      onPress={() => handleSeasonSelect(selectedSeason)}
                      activeOpacity={0.8}
                    >
                      <Ionicons name="refresh" size={14} color={colors.onPrimary} />
                      <Text style={{ color: colors.onPrimary, fontSize: 13, fontWeight: '700' }}>Retry</Text>
                    </TouchableOpacity>
                  </View>
                ) : (
                  episodes.map((episode) => (
                    <View key={`episode-${episode.id}`} style={[styles.episodeCard, { backgroundColor: colors.surfaceContainer, borderColor: colors.border }]}>
                      <MediaImage
                        path={episode.still_path}
                        size={IMAGE_SIZES.STILL}
                        variant="still"
                        iconSize={20}
                        style={[styles.episodeImage, { backgroundColor: colors.surfaceContainerHigh }] as any}
                      />
                      <View style={styles.episodeContent}>
                        <Text style={[styles.episodeTitle, { color: colors.text }]}>
                          {episode.episode_number}. {episode.name}
                        </Text>
                        <Text style={[styles.episodeOverview, { color: colors.textSecondary }]} numberOfLines={2}>
                          {episode.overview || 'No description available.'}
                        </Text>
                      </View>
                    </View>
                  ))
                )}
              </View>
            )}
          </View>
        )}

        {/* Similar Movies Section */}
        {renderSimilarMoviesSection()}
      </View>
    );
  };

  const renderSimilarMoviesSection = () => (
    <View style={styles.section}>
      <View style={styles.sectionHeader}>
        <Text style={[styles.sectionTitle, { color: colors.text }]}>Similar Movies</Text>
        {similarMovies.length > 0 && (
          <TouchableOpacity activeOpacity={0.95} onPress={() => router.push({
            pathname: '/similarmovies',
            params: { 
              id: selectedMovie?.id,
              type: selectedMovie?.media_type || 'movie',
              name: selectedMovie?.title || selectedMovie?.name
            }
          })}>
            <Text style={[styles.viewAll, { color: colors.primary }]}>View All</Text>
          </TouchableOpacity>
        )}
      </View>
      
      {isSimilarLoading ? (
        // Use the corrected SkeletonSection for similar media
        <SkeletonSection numItems={5} itemWidth={width * 0.28} itemHeight={width * 0.42 + 30}/>
      ) : similarMovies.length > 0 ? (
        <FlatList
          horizontal
          style={{ marginHorizontal: -18 }}
          data={similarMovies.slice(0, 10)}
          keyExtractor={(item) => `similar-${item.id}`}
          showsHorizontalScrollIndicator={false}
          contentContainerStyle={{ paddingHorizontal: 18 }}
          renderItem={({ item }) => (
            <TouchableOpacity activeOpacity={0.95} 
              style={styles.similarItem}
              onPress={() => handleMoviePress(item)}
            >
              <MediaImage
                path={item.poster_path}
                size={IMAGE_SIZES.THUMBNAIL}
                variant={item.media_type === 'tv' ? 'tv' : 'poster'}
                label={item.title || item.name}
                showLabel
                style={[styles.similarImage, { backgroundColor: colors.surfaceContainerHigh }] as any}
              />
              <Text style={[styles.similarTitle, { color: colors.text }]} numberOfLines={2}>
                {item.title || item.name}
              </Text>
              <View style={styles.ratingRow}>
                <Ionicons name="star" size={12} color={palette.yellow} />
                <Text style={[styles.rating, { color: colors.textSecondary }]}>
                  {typeof item.vote_average === 'number' ? item.vote_average.toFixed(1) : 'NR'}
                </Text>
              </View>
            </TouchableOpacity>
          )}
          nestedScrollEnabled={true} 
        />
      ) : (
        <Text style={[styles.noSimilarText, { color: colors.textSecondary }]}>No similar titles found</Text>
      )}
    </View>
  );

  return (
    <View style={[styles.baseContainer, { backgroundColor: colors.background }]}>
      <StatusBar translucent backgroundColor="transparent" barStyle={isDark ? "light-content" : "dark-content"} />

      {/* Animated Blurred Background */}
      <View style={styles.animatedBgContainer}>
        {bgPoster ? (
          <Animated.Image
            source={{ uri: getImageUrl(bgPoster, IMAGE_SIZES.BLURRED_BG) }}
            style={[styles.blurredBackground, animatedBgStyle]}
            blurRadius={50}
          />
        ) : null}
      </View>
      <View style={[styles.backgroundOverlay, { backgroundColor: isDark ? 'rgba(0, 0, 0, 0.75)' : 'rgba(255, 255, 255, 0.85)' }]} />

      <SafeAreaView style={styles.safeArea} edges={['top']}>
        <ScrollView 
          ref={mainScrollViewRef}
          style={styles.container}
          contentContainerStyle={[styles.detailsScrollContent,]}
          showsVerticalScrollIndicator={false}
        >
          {/* List Title */}
          <View style={styles.listTitleContainer}>
            <Text style={[styles.listTitle, { color: colors.text }]}>{title}</Text>
          </View>
          
          {/* Movie List (No skeleton needed here since initialMovies are passed immediately) */}
          <View style={styles.listSection}>
            <FlatList
              horizontal
              style={{ marginHorizontal: -16 }}
              data={movies}
              renderItem={renderMovieCard}
              keyExtractor={(item) => `movie-${item.id}`}
              showsHorizontalScrollIndicator={false}
              contentContainerStyle={[styles.listContent, { paddingLeft: 16 }]}
              onScrollToIndexFailed={() => {}}
              nestedScrollEnabled={true} 
            />
          </View>

          {/* Details Section */}
          <View style={[styles.contentSheet, { backgroundColor: isDark ? 'rgba(20, 20, 24, 0.7)' : 'rgba(255, 255, 255, 0.7)' }]}> 
            {isLoading ? (
              // --- RENDER SKELETON UI WHEN LOADING ---
              <SkeletonDetails />
            ) : selectedMovie ? (
              renderMovieDetails()
            ) : (
              <View style={{ alignItems: 'center', paddingVertical: 48, paddingHorizontal: 24, gap: 10 }}>
                <Ionicons name="cloud-offline-outline" size={40} color={colors.textSecondary} />
                <Text style={{ color: colors.text, fontSize: 17, fontWeight: '700', textAlign: 'center' }}>
                  {loadError ? 'Could not load content' : 'No titles available'}
                </Text>
                <Text style={{ color: colors.textSecondary, fontSize: 14, textAlign: 'center' }}>
                  {loadError || 'No movies or shows were found for this list.'}
                </Text>
                <TouchableOpacity
                  style={{ flexDirection: 'row', alignItems: 'center', gap: 6, backgroundColor: colors.primary, paddingHorizontal: 20, paddingVertical: 10, borderRadius: 22, marginTop: 6 }}
                  onPress={() => {
                    if (lastTargetMovieRef.current) {
                      handleMoviePress(lastTargetMovieRef.current);
                    } else {
                      loadMovies();
                    }
                  }}
                  activeOpacity={0.8}
                >
                  <Ionicons name="refresh" size={16} color={colors.onPrimary} />
                  <Text style={{ color: colors.onPrimary, fontSize: 14, fontWeight: '700' }}>Retry</Text>
                </TouchableOpacity>
              </View>
            )}
          </View>
        </ScrollView>
      </SafeAreaView>
    </View>
  );
};

// --- UPDATED STYLES FOR SKELETON ANIMATION ---
const styles = StyleSheet.create({
  // ... (Base Styles kept)
  baseContainer: {
    flex: 1,
    backgroundColor: '#141414',
  },
  animatedBgContainer: {
    ...StyleSheet.absoluteFill,
    overflow: 'hidden',
  },
  blurredBackground: {
    width: '100%',
    height: '100%',
  },
  backgroundOverlay: {
    ...StyleSheet.absoluteFill,
    backgroundColor: 'rgba(20, 20, 20, 0.75)', 
  },
  safeArea: {
    flex: 1,
    backgroundColor: 'transparent',
  },
  container: {
    flex: 1,
    backgroundColor: 'transparent',
  },
  listTitleContainer: {
    paddingHorizontal: 16,
    paddingBottom: 12,
    backgroundColor: 'transparent',
    zIndex: 2,
    paddingTop: 30,
  },
  listSection: {
    paddingHorizontal: 16,
    paddingBottom: 16,
    backgroundColor: 'transparent',
    height: width * 0.60, 
    zIndex: 2,

  },
  listTitle: {
    fontSize: 20, 
    fontWeight: 'bold',
    fontFamily: 'GoogleSansFlex-Bold',
    color: '#fff',
    marginBottom: 8,
    zIndex: 3,
  },
  listContent: {
    paddingRight: 20,
  },
  movieCard: {
    width: width * 0.28,
    marginRight: 12,
    padding: 4,
    borderRadius: 8,
  },
  selectedMovieCard: {
    borderWidth: 2,
  },
  cardImage: {
    width: '100%',
    height: width * 0.42,
    borderRadius: 14,
    backgroundColor: '#2a2a2a',
  },
  cardTitle: {
    fontSize: 10,
    color: '#fff',
    marginTop: 6,
    fontWeight: '600',
    fontFamily: 'GoogleSansFlex-Medium',
  },
  ratingRow: {
    flexDirection: 'row',
    alignItems: 'center',
    marginTop: 4,
  },
  rating: {
    fontSize: 12,
    color: '#ccc',
    marginLeft: 4,
    fontWeight: '500',
    fontFamily: 'GoogleSansFlex-Medium',
  },
  detailsScrollContent: {
    // paddingBottom set dynamically
  },
  contentSheet: {
    backgroundColor: 'rgba(0, 0, 0, 0.41)', 
    borderTopLeftRadius: 24,
    borderTopRightRadius: 24,
    paddingTop: 24, 
    marginTop: 0, 
    zIndex: 3, 
  },
  detailsContent: {
    paddingHorizontal: 18, 
    paddingBottom: 70,
    
  },
  loadingContainer: { 
    height: 300,
    justifyContent: 'center',
    alignItems: 'center',
    backgroundColor: 'transparent', 
  },
  loadingText: { 
    color: '#aaa',
    fontSize: 16,
    fontFamily: 'GoogleSansFlex-Regular',
    marginTop: 12,
  },
  headerContainer: {
    flexDirection: 'row',
    marginBottom: 16,
  },
  posterImage: {
    width: width * 0.35,
    height: width * 0.52,
    borderRadius: 14,
    backgroundColor: '#2a2a2a',
    ...shadows.md,
  },
  headerInfo: {
    flex: 1,
    paddingLeft: 16,
    justifyContent: 'flex-start',
  },
  movieTitle: {
    fontSize: 22,
    fontWeight: 'bold',
    fontFamily: 'GoogleSansFlex-Bold',
    color: '#fff',
    flexWrap: 'wrap',
    lineHeight: 28,
  },
  metaRow: {
    flexDirection: 'row',
    alignItems: 'center',
    flexWrap: 'wrap', 
    marginTop: 12,
  },
  metaChip: {
    flexDirection: 'row',
    alignItems: 'center',
    borderRadius: 8,
    paddingHorizontal: 10,
    paddingVertical: 6,
    marginRight: 8,
    marginBottom: 8,
    backgroundColor: 'rgba(255, 255, 255, 0.1)', 
    borderWidth: 1,
    borderColor: 'rgba(255, 255, 255, 0.15)',
  },
  metaText: {
    fontSize: 13,
    color: '#fff',
    marginLeft: 4,
    fontWeight: '600',
    fontFamily: 'GoogleSansFlex-Medium',
  },
  heroActionRow: {
    flexDirection: 'row',
    alignItems: 'center',
    marginTop: 16, 
  },
  heroIcon: {
    width: 46,
    height: 46,
    borderRadius: 23,
    justifyContent: 'center',
    alignItems: 'center',
    marginRight: 12,
    backgroundColor: 'rgba(255, 255, 255, 0.15)',
    borderWidth: 1,
    borderColor: 'rgba(255, 255, 255, 0.2)',
  },
  section: {
    marginTop: 24, 
  },
  sectionTitle: {
    fontSize: 20,
    fontWeight: '800',
    letterSpacing: -0.3,
    fontFamily: 'GoogleSansFlex-Bold',
    color: '#fff',
    marginBottom: 12,
  },
  overviewText: {
    fontSize: 15,
    color: '#ddd',
    fontFamily: 'GoogleSansFlex-Regular',
    lineHeight: 22,
  },
  castItem: {
    width: width * 0.25,
    marginRight: 12,
  },
  castImage: {
    width: width * 0.25,
    height: width * 0.34,
    borderRadius: 10,
    backgroundColor: '#2a2a2a',
  },
  castName: {
    fontSize: 14,
    color: '#fff',
    fontWeight: '600',
    fontFamily: 'GoogleSansFlex-Medium',
    marginTop: 6,
  },
  characterName: {
    fontSize: 12,
    color: '#aaa',
    fontFamily: 'GoogleSansFlex-Regular',
    marginTop: 2,
  },
  similarItem: {
    width: width * 0.28,
    marginRight: 12,
    marginBlockEnd: 82,
  },
  similarImage: {
    width: width * 0.28,
    height: width * 0.42,
    borderRadius: 14,
    backgroundColor: '#2a2a2a',
  },
  similarTitle: {
    fontSize: 13,
    color: '#fff',
    fontWeight: '600',
    fontFamily: 'GoogleSansFlex-Medium',
    marginTop: 6,
  },
  sectionHeader: {
    flexDirection: 'row',
    justifyContent: 'space-between',
    alignItems: 'center',
    marginBottom: 12,
  },
  noSimilarText: {
    color: '#888',
    fontSize: 14,
    fontFamily: 'GoogleSansFlex-Regular',
    textAlign: 'center',
    padding: 20,
  },
  viewAll: {
    fontWeight: '700',
    fontFamily: 'GoogleSansFlex-Bold',
    fontSize: 15,
  },
  seasonTabsContainer: {
    marginVertical: 8,
    marginHorizontal: -18,
  },
  seasonTab: {
    paddingHorizontal: 20,
    paddingVertical: 10,
    marginRight: 10,
    borderRadius: 20,
    backgroundColor: 'rgba(255, 255, 255, 0.1)',
    borderWidth: 1,
    borderColor: 'rgba(255, 255, 255, 0.15)',
  },
  seasonTabActive: {
    borderWidth: 2,
  },
  seasonTabText: {
    color: '#ccc',
    fontSize: 14,
    fontWeight: '600',
    fontFamily: 'GoogleSansFlex-Medium',
  },
  seasonTabTextActive: {
    fontWeight: '700',
    fontFamily: 'GoogleSansFlex-Bold',
  },
  episodesContainer: {
    marginTop: 16,
  },
  episodeCard: {
    flexDirection: 'row',
    backgroundColor: 'rgba(255, 255, 255, 0.08)',
    borderRadius: 10,
    marginBottom: 12,
    overflow: 'hidden',
    borderWidth: 1,
    borderColor: 'rgba(255, 255, 255, 0.1)',
  },
  episodeImage: {
    width: 120,
    height: 68,
    backgroundColor: '#1a1a1a',
  },
  episodeContent: {
    flex: 1,
    padding: 10,
    justifyContent: 'center',
  },
  episodeTitle: {
    color: '#fff',
    fontSize: 14,
    fontWeight: 'bold',
    fontFamily: 'GoogleSansFlex-Bold',
    marginBottom: 4,
  },
  episodeOverview: {
    color: '#bbb',
    fontSize: 12,
    fontFamily: 'GoogleSansFlex-Regular',
    lineHeight: 16,
  },
  directorContainer: {
    flexDirection: 'row',
    alignItems: 'center',
    justifyContent: 'space-between',
    backgroundColor: 'rgba(255, 255, 255, 0.08)',
    padding: 14,
    borderRadius: 10,
    borderWidth: 1,
    borderColor: 'rgba(255, 255, 255, 0.1)',
  },
  directorName: {
    fontSize: 16,
    color: '#fff',
    fontWeight: '600',
    fontFamily: 'GoogleSansFlex-Medium',
  },

  // --- SKELETON SPECIFIC STYLES ---

  // Shimmer container - must have borderRadius and overflow: 'hidden'
  skeletonShimmerContainer: {
    overflow: 'hidden',
    backgroundColor: 'transparent',
    // We remove the background color here because the placeholder element will handle it
  },
  skeletonShimmerGradient: {
    flex: 1,
    width: SHIMMER_WIDTH, 
  },
  // Placeholder for any rectangular content (text lines, titles)
  skeletonLine: {
    backgroundColor: 'rgba(255, 255, 255, 0.15)',
    borderRadius: 4,
    overflow: 'hidden',
  },
  // Container for the poster image (needs explicit dimensions/border)
  skeletonPosterImageContainer: {
    width: width * 0.35,
    height: width * 0.52,
    borderRadius: 10,
    overflow: 'hidden',
  },
  // Placeholder inside the poster image shimmer container
  skeletonPosterImage: {
    width: '100%',
    height: '100%',
    backgroundColor: 'rgba(255, 255, 255, 0.15)',
  },
  skeletonChipContainer: {
    width: 60,
    height: 20,
    borderRadius: 8,
    marginRight: 8,
    marginBottom: 8,
    overflow: 'hidden',
    backgroundColor: 'rgba(255, 255, 255, 0.15)',
  },
  skeletonChip: {
    width: '100%',
    height: '100%',
    backgroundColor: 'rgba(255, 255, 255, 0.15)',
  },
  skeletonHeroIcon: {
    width: 46,
    height: 46,
    borderRadius: 23,
    marginRight: 12,
    overflow: 'hidden',
    backgroundColor: 'rgba(255, 255, 255, 0.15)',
  },
  skeletonHeroIconPlaceholder: {
    width: '100%',
    height: '100%',
    backgroundColor: 'rgba(255, 255, 255, 0.15)',
  },
  skeletonItem: {
    marginRight: 12,
    // No background here, handled by shimmer container
  },
  skeletonItemShimmer: {
    borderRadius: 10,
    overflow: 'hidden',
    backgroundColor: 'rgba(255, 255, 255, 0.15)',
    width: '100%',
    height: 'auto', // Let content define height
  },
  skeletonImagePlaceholder: {
    borderRadius: 10,
    backgroundColor: 'rgba(255, 255, 255, 0.15)',
    overflow: 'hidden',
  }
});

export default ListDetails;
