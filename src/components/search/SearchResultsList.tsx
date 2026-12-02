import React, { memo } from 'react';
import { View, Text, ScrollView, FlatList, TouchableOpacity, Image, StyleSheet, DeviceEventEmitter } from 'react-native';
import { useRouter } from 'expo-router';
import { useSelector } from '@legendapp/state/react';
import { savedStore$ } from '../../state/savedState';
import MovieCard from '../shared/MovieCard';
import { MediaImage } from '../shared/MediaFallback';
import { HORIZONTAL_MARGIN } from '../explore/ExploreConstants';
import { logTasteEvent, TASTE_WEIGHTS } from '../../services/tasteProfile';
import { useAppTheme } from '../../theme';
import { warmPaletteForMedia } from '../../utils/colorExtractor';

interface SearchResultsListProps {
  peopleResults: any[];
  tmdbResults: any[];
  savedIds?: Set<number>;
  toggleWatchlist: (item: any) => void;
}

const SearchResultsList = memo(({ peopleResults = [], tmdbResults = [], savedIds: propSavedIds, toggleWatchlist }: SearchResultsListProps) => {
  const router = useRouter();
  const { colors } = useAppTheme();
  const collections = (tmdbResults || []).filter(r => r.media_type === 'collection');
  const movies = (tmdbResults || []).filter(r => r.media_type !== 'collection');
  const isShrunkRef = React.useRef(false);

  // Reactively track watchlist status so search results immediately show active watchlist state
  // and re-render reactively when an item is added or removed.
  const reactiveSavedIds = useSelector(() => savedStore$.savedIds.get());
  const effectiveSavedIds = propSavedIds || reactiveSavedIds;

  const handleScroll = (e: any) => {
    const y = e.nativeEvent.contentOffset.y;
    const isShrunk = y > 50;
    if (isShrunk !== isShrunkRef.current) {
      isShrunkRef.current = isShrunk;
      DeviceEventEmitter.emit('exploreScroll', y);
    }
  };

  return (
    <View style={styles.absoluteContainer}>
      <ScrollView 
        contentContainerStyle={styles.searchScrollContent} 
        keyboardShouldPersistTaps="handled"
        keyboardDismissMode="on-drag"
        showsVerticalScrollIndicator={false}
        showsHorizontalScrollIndicator={false}
        scrollEventThrottle={32}
        onScroll={handleScroll}
      >
        {peopleResults.length > 0 && (
          <View style={{ marginBottom: 24 }}>
            <Text style={[styles.searchHeading, { color: colors.text }]}>People</Text>
            <FlatList
              horizontal 
              style={{ marginHorizontal: -HORIZONTAL_MARGIN }}
              data={peopleResults} 
              keyExtractor={item => `person-${item.id}`} 
              showsHorizontalScrollIndicator={false} 
              decelerationRate="fast"
              snapToInterval={106} // 90 width + 16 margin
              snapToAlignment="start"
              contentContainerStyle={{ paddingHorizontal: HORIZONTAL_MARGIN }}
              keyboardDismissMode="on-drag"
              renderItem={({ item }) => (
                <TouchableOpacity
                  activeOpacity={0.95}
                  style={styles.personItem}
                  onPress={() => {
                    logTasteEvent({
                      entity_type: 'cast',
                      entity_id: item.id,
                      entity_name: item.name,
                      weight: TASTE_WEIGHTS.SEARCH_CLICK,
                    });
                    warmPaletteForMedia(item);
                    router.push(`/cast/${item.id}`);
                  }}
                >
                  <MediaImage
                    path={item.profile_path}
                    size="w185"
                    variant="person"
                    label={item.name}
                    style={[styles.personImage, { backgroundColor: colors.surfaceContainerHigh }] as any}
                  />
                  <Text style={[styles.personName, { color: colors.text }]} numberOfLines={1}>{item.name}</Text>
                </TouchableOpacity>
              )}
            />
          </View>
        )}

        {collections.length > 0 && (
          <View style={{ marginBottom: 24 }}>
            <Text style={[styles.searchHeading, { color: colors.text }]}>Collections</Text>
            <FlatList
              horizontal 
              style={{ marginHorizontal: -HORIZONTAL_MARGIN }}
              data={collections} 
              keyExtractor={item => `collection-${item.id}`} 
              showsHorizontalScrollIndicator={false} 
              decelerationRate="fast"
              snapToInterval={172} // Chip width 160 + 12 gap
              snapToAlignment="start"
              contentContainerStyle={{ paddingHorizontal: HORIZONTAL_MARGIN }}
              keyboardDismissMode="on-drag"
              renderItem={({ item }) => (
                <TouchableOpacity 
                  activeOpacity={0.95} 
                  style={[styles.collectionChip, { marginRight: 12, backgroundColor: colors.surfaceContainer, borderWidth: 0 }]} 
                  onPress={() => router.push(`/collection/${item.id}`)}
                >
                  <MediaImage
                    path={item.poster_path}
                    size="w92"
                    variant="poster"
                    compact
                    style={[styles.collectionChipImage, { backgroundColor: colors.surfaceContainerHigh }] as any}
                  />
                  <Text style={[styles.collectionChipText, { color: colors.text }]} numberOfLines={2}>{item.name || item.title}</Text>
                </TouchableOpacity>
              )}
            />
          </View>
        )}

        {movies.length > 0 && (
          <>
            <Text style={[styles.searchHeading, { color: colors.text }]}>Movies & Shows</Text>
            <View style={styles.searchResultsGrid}>
              {movies.map((result: any) => {
                const isAdded = effectiveSavedIds ? effectiveSavedIds.has(Number(result.id ?? result.media_id)) : false;
                return (
                  <MovieCard
                    key={result.id}
                    item={result}
                    isSearchMode={true}
                    isAdded={isAdded}
                    toggleWatchlist={toggleWatchlist}
                  onPress={() => {
                    const mType = result.media_type || (result.first_air_date ? 'tv' : 'movie');
                    logTasteEvent({
                      entity_type: mType,
                      entity_id: result.id,
                      entity_name: result.title || result.name,
                      genres: result.genre_ids,
                      weight: TASTE_WEIGHTS.SEARCH_CLICK,
                    });
                    warmPaletteForMedia(result);
                    router.push({
                      pathname: `/movie/${result.id}`,
                      params: {
                        media_type: mType,
                        title: result.title || result.name || '',
                        poster_path: result.poster_path || '',
                        backdrop_path: result.backdrop_path || '',
                        overview: result.overview || '',
                        release_date: result.release_date || result.first_air_date || '',
                        vote_average: result.vote_average ? String(result.vote_average) : '',
                      },
                    });
                  }}
                />
              );
            })}
          </View>
          </>
        )}
      </ScrollView>
    </View>
  );
});

export default SearchResultsList;

const styles = StyleSheet.create({
  absoluteContainer: { position: 'absolute', top: 0, left: 0, right: 0, bottom: 0, backgroundColor: 'transparent', zIndex: 20 },
  searchScrollContent: { paddingTop: 100, paddingBottom: 80, paddingHorizontal: HORIZONTAL_MARGIN },
  searchHeading: { color: '#FFFFFF', fontSize: 20, fontWeight: '700', marginBottom: 16, marginLeft: 4 },
  searchResultsGrid: { flexDirection: 'row', flexWrap: 'wrap', justifyContent: 'space-between' },
  personItem: { width: 90, marginRight: 16, alignItems: 'center' },
  personImage: { width: 80, height: 80, borderRadius: 40, backgroundColor: '#222', marginBottom: 8 },
  personName: { color: '#FFFFFF', fontSize: 13, fontWeight: '400', textAlign: 'center' },
  collectionChip: { 
    width: 160, 
    flexDirection: 'row', 
    alignItems: 'center', 
    backgroundColor: '#1E1E1E', 
    borderRadius: 12, 
    paddingRight: 12, 
    overflow: 'hidden', 
    borderWidth: 1, 
    borderColor: 'rgba(255,255,255,0.08)' 
  },
  collectionChipImage: { 
    width: 50, 
    height: 50, 
    backgroundColor: '#333' 
  },
  collectionChipText: { 
    flex: 1, 
    color: '#E0E0E0', 
    fontSize: 13, 
    fontWeight: '500', 
    marginLeft: 10 
  },
});
