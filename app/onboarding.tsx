import React, { useState, useEffect, useRef, useCallback } from 'react';
import {
  View,
  Text,
  StyleSheet,
  TouchableOpacity,
  FlatList,
  TextInput,
  Dimensions,
  ScrollView,
  StatusBar,
} from 'react-native';
import { LoadingIndicator } from '../src/components/shared/LoadingIndicator';
import { MediaImage } from '../src/components/shared/MediaFallback';
import { useRouter } from 'expo-router';
import { useSafeAreaInsets } from 'react-native-safe-area-context';
import { LinearGradient } from 'expo-linear-gradient';
import { Ionicons } from '@expo/vector-icons';
import * as Haptics from 'expo-haptics';
import Animated, {
  FadeInDown,
  FadeIn,
} from 'react-native-reanimated';
import {
  LANGUAGE_OPTIONS,
  GENRE_OPTIONS,
  completeOnboarding,
  getUserPreferences,
  FavoriteActor,
} from '../src/userPreferences';
import { getTrendingPeople, searchPeople } from '../src/tmdb';
import { clearExploreCache } from '../src/database';
import AsyncStorage from '@react-native-async-storage/async-storage';
import { useAppTheme } from '../src/theme';

const { width } = Dimensions.get('window');
const STEP_COUNT = 3;
const ACTOR_CARD_GAP = 10;
const ACTOR_CARD_WIDTH = (width - 40 - ACTOR_CARD_GAP * 2) / 3;

// ─────────────────────────────────────────────────────────────────────────────
// Step Indicator
// ─────────────────────────────────────────────────────────────────────────────
const StepDots = ({ current }: { current: number }) => {
  const { colors } = useAppTheme();
  return (
    <View style={styles.dotsRow}>
      {Array.from({ length: STEP_COUNT }).map((_, i) => (
        <View
          key={i}
          style={[
            styles.dot,
            { backgroundColor: 'rgba(255,255,255,0.16)' },
            i === current && { backgroundColor: colors.primary, width: 26 },
          ]}
        />
      ))}
    </View>
  );
};

// ─────────────────────────────────────────────────────────────────────────────
// Step 1 — Languages
// ─────────────────────────────────────────────────────────────────────────────
const LanguageStep = ({
  selected,
  onToggle,
  onSelectAll,
}: {
  selected: string[];
  onToggle: (code: string) => void;
  onSelectAll: () => void;
}) => {
  const { colors } = useAppTheme();
  const allSelected = selected.length === LANGUAGE_OPTIONS.length;

  return (
    <View style={{ flex: 1 }}>
      <Animated.Text entering={FadeInDown.delay(60).springify()} style={[styles.stepTitle, { color: colors.text }]}>
        What languages do you enjoy?
      </Animated.Text>
      <Animated.View entering={FadeInDown.delay(110).springify()} style={styles.subActionRow}>
        <Text style={[styles.stepSubInline, { color: colors.textSecondary }]}>
          {selected.length} selected · Personalises Explore
        </Text>
        <TouchableOpacity
          activeOpacity={0.8}
          onPress={() => {
            Haptics.selectionAsync();
            onSelectAll();
          }}
          style={[styles.selectAllBtn, { borderColor: `${colors.primary}66`, backgroundColor: `${colors.primary}1A` }]}
        >
          <Ionicons name={allSelected ? 'close-circle-outline' : 'checkmark-done-outline'} size={14} color={colors.primary} />
          <Text style={[styles.selectAllText, { color: colors.primary }]}>
            {allSelected ? 'Clear' : 'Select All'}
          </Text>
        </TouchableOpacity>
      </Animated.View>

      <ScrollView showsVerticalScrollIndicator={false} contentContainerStyle={styles.chipGrid}>
        {LANGUAGE_OPTIONS.map((lang, i) => {
          const active = selected.includes(lang.code);
          return (
            <Animated.View key={lang.code} entering={FadeInDown.delay(120 + i * 24).springify()}>
              <TouchableOpacity
                activeOpacity={0.85}
                onPress={() => {
                  Haptics.selectionAsync();
                  onToggle(lang.code);
                }}
                style={[
                  styles.langChip,
                  { backgroundColor: colors.surfaceContainer, borderColor: colors.border },
                  active && { backgroundColor: `${colors.primary}1C`, borderColor: colors.primary },
                ]}
              >
                <Text style={styles.chipFlag}>{lang.flag}</Text>
                <View style={{ flex: 1 }}>
                  <Text style={[styles.chipLang, { color: colors.text }, active && { color: colors.primary, fontWeight: '700' }]}>
                    {lang.label}
                  </Text>
                  <Text style={[styles.chipIndustry, { color: colors.textSecondary }, active && { color: colors.primary }]}>
                    {lang.industry}
                  </Text>
                </View>
                {active && <Ionicons name="checkmark-circle" size={20} color={colors.primary} />}
              </TouchableOpacity>
            </Animated.View>
          );
        })}
      </ScrollView>
    </View>
  );
};

// ─────────────────────────────────────────────────────────────────────────────
// Step 2 — Genres
// ─────────────────────────────────────────────────────────────────────────────
const GenreStep = ({
  selected,
  onToggle,
  onSelectAll,
}: {
  selected: number[];
  onToggle: (id: number) => void;
  onSelectAll: () => void;
}) => {
  const { colors } = useAppTheme();
  const allSelected = selected.length === GENRE_OPTIONS.length;

  return (
    <View style={{ flex: 1 }}>
      <Animated.Text entering={FadeInDown.delay(60).springify()} style={[styles.stepTitle, { color: colors.text }]}>
        What genres do you love?
      </Animated.Text>
      <Animated.View entering={FadeInDown.delay(110).springify()} style={styles.subActionRow}>
        <Text style={[styles.stepSubInline, { color: colors.textSecondary }]}>
          {selected.length} selected · Shapes AI &amp; rails
        </Text>
        <TouchableOpacity
          activeOpacity={0.8}
          onPress={() => {
            Haptics.selectionAsync();
            onSelectAll();
          }}
          style={[styles.selectAllBtn, { borderColor: `${colors.primary}66`, backgroundColor: `${colors.primary}1A` }]}
        >
          <Ionicons name={allSelected ? 'close-circle-outline' : 'checkmark-done-outline'} size={14} color={colors.primary} />
          <Text style={[styles.selectAllText, { color: colors.primary }]}>
            {allSelected ? 'Clear' : 'Select All'}
          </Text>
        </TouchableOpacity>
      </Animated.View>

      <ScrollView showsVerticalScrollIndicator={false} contentContainerStyle={styles.genreGrid}>
        {GENRE_OPTIONS.map((genre, i) => {
          const active = selected.includes(genre.id);
          return (
            <Animated.View key={genre.id} entering={FadeInDown.delay(120 + i * 18).springify()}>
              <TouchableOpacity
                activeOpacity={0.85}
                onPress={() => {
                  Haptics.selectionAsync();
                  onToggle(genre.id);
                }}
                style={[
                  styles.genreChip,
                  { backgroundColor: colors.surfaceContainer, borderColor: colors.border },
                  active && { backgroundColor: `${colors.primary}20`, borderColor: colors.primary },
                ]}
              >
                <Text style={styles.genreEmoji}>{genre.emoji}</Text>
                <Text style={[styles.genreLabel, { color: colors.text }, active && { color: colors.primary, fontWeight: '700' }]}>
                  {genre.label}
                </Text>
              </TouchableOpacity>
            </Animated.View>
          );
        })}
      </ScrollView>
    </View>
  );
};

// ─────────────────────────────────────────────────────────────────────────────
// Step 3 — Favourite Actors (Trending Grid + Search + Select All)
// ─────────────────────────────────────────────────────────────────────────────
const ActorStep = ({
  selected,
  onToggle,
  onSelectVisible,
}: {
  selected: FavoriteActor[];
  onToggle: (actor: FavoriteActor) => void;
  onSelectVisible: (actors: FavoriteActor[]) => void;
}) => {
  const { colors } = useAppTheme();
  const [query, setQuery] = useState('');
  const [results, setResults] = useState<any[]>([]);
  const [trending, setTrending] = useState<any[]>([]);
  const [loading, setLoading] = useState(false);
  const [trendingLoading, setTrendingLoading] = useState(true);
  const debounceRef = useRef<any>(null);

  useEffect(() => {
    let alive = true;
    getTrendingPeople(1)
      .then((people) => {
        if (alive) setTrending(people.slice(0, 24));
      })
      .catch(() => {})
      .finally(() => {
        if (alive) setTrendingLoading(false);
      });
    return () => {
      alive = false;
    };
  }, []);

  const handleSearch = useCallback((text: string) => {
    setQuery(text);
    if (debounceRef.current) clearTimeout(debounceRef.current);
    if (!text.trim()) {
      setResults([]);
      return;
    }
    debounceRef.current = setTimeout(async () => {
      setLoading(true);
      try {
        const res = await searchPeople(text, 1);
        setResults(res.filter((p) => p.profile_path));
      } catch {
        setResults([]);
      }
      setLoading(false);
    }, 350);
  }, []);

  const displayList = query.trim() ? results : trending;
  const isSelected = (id: number) => selected.some((a) => a.id === id);
  const allVisibleSelected = displayList.length > 0 && displayList.every((a) => isSelected(a.id));

  return (
    <View style={{ flex: 1 }}>
      <Animated.Text entering={FadeInDown.delay(60).springify()} style={[styles.stepTitle, { color: colors.text }]}>
        Pick favourite actors
      </Animated.Text>
      <Animated.View entering={FadeInDown.delay(110).springify()} style={styles.subActionRow}>
        <Text style={[styles.stepSubInline, { color: colors.textSecondary }]}>
          {query.trim() ? 'Search results' : 'Trending actors & actresses'}
        </Text>
        {displayList.length > 0 && (
          <TouchableOpacity
            activeOpacity={0.8}
            onPress={() => {
              Haptics.selectionAsync();
              onSelectVisible(
                displayList.map((a) => ({ id: a.id, name: a.name, profile_path: a.profile_path })),
              );
            }}
            style={[styles.selectAllBtn, { borderColor: `${colors.primary}66`, backgroundColor: `${colors.primary}1A` }]}
          >
            <Ionicons name={allVisibleSelected ? 'close-circle-outline' : 'checkmark-done-outline'} size={14} color={colors.primary} />
            <Text style={[styles.selectAllText, { color: colors.primary }]}>
              {allVisibleSelected ? 'Clear' : 'Select All'}
            </Text>
          </TouchableOpacity>
        )}
      </Animated.View>

      {/* Search bar */}
      <Animated.View entering={FadeInDown.delay(150).springify()} style={[styles.actorSearch, { backgroundColor: colors.surfaceContainer, borderColor: colors.border }]}>
        <Ionicons name="search" size={16} color={colors.textSecondary} />
        <TextInput
          style={[styles.actorSearchInput, { color: colors.text }]}
          placeholder="Search actors, actresses, directors..."
          placeholderTextColor={colors.textSecondary}
          value={query}
          onChangeText={handleSearch}
          returnKeyType="search"
        />
        {query.length > 0 && (
          <TouchableOpacity onPress={() => handleSearch('')} hitSlop={8}>
            <Ionicons name="close-circle" size={16} color={colors.textSecondary} />
          </TouchableOpacity>
        )}
        {(loading || (!query.trim() && trendingLoading)) && (
          <LoadingIndicator size="small" color={colors.primary} />
        )}
      </Animated.View>

      {/* Selected actors strip */}
      {selected.length > 0 && (
        <ScrollView
          horizontal
          showsHorizontalScrollIndicator={false}
          style={styles.selectedRow}
          contentContainerStyle={{ paddingHorizontal: 20, gap: 10 }}
        >
          {selected.map((actor) => (
            <TouchableOpacity
              key={actor.id}
              onPress={() => {
                Haptics.selectionAsync();
                onToggle(actor);
              }}
              style={styles.selectedActor}
            >
              <MediaImage
                path={actor.profile_path}
                size="w92"
                variant="person"
                label={actor.name}
                compact
                style={[styles.selectedActorImg, { borderColor: colors.primary }] as any}
                fallbackStyle={[styles.selectedActorImg, { borderColor: colors.primary }]}
              />
              <View style={[styles.selectedActorBadge, { backgroundColor: colors.primary }]}>
                <Ionicons name="close" size={10} color="#fff" />
              </View>
              <Text style={[styles.selectedActorName, { color: colors.textSecondary }]} numberOfLines={1}>
                {actor.name.split(' ')[0]}
              </Text>
            </TouchableOpacity>
          ))}
        </ScrollView>
      )}

      {/* Trending / Search 3-Column Grid */}
      <FlatList
        data={displayList}
        numColumns={3}
        keyExtractor={(item) => String(item.id)}
        columnWrapperStyle={{ gap: ACTOR_CARD_GAP }}
        contentContainerStyle={{ gap: ACTOR_CARD_GAP, paddingBottom: 20 }}
        showsVerticalScrollIndicator={false}
        renderItem={({ item }) => {
          const sel = isSelected(item.id);
          return (
            <TouchableOpacity
              activeOpacity={0.85}
              onPress={() => {
                Haptics.selectionAsync();
                onToggle({ id: item.id, name: item.name, profile_path: item.profile_path });
              }}
              style={[
                styles.actorCard,
                { backgroundColor: colors.surfaceContainer, borderColor: sel ? colors.primary : colors.border },
                sel && { backgroundColor: `${colors.primary}18` },
              ]}
            >
              <View style={styles.actorCardAvatarWrap}>
                <MediaImage
                  path={item.profile_path}
                  size="w185"
                  variant="person"
                  label={item.name}
                  compact
                  style={styles.actorCardImg as any}
                />
                {sel && (
                  <View style={[styles.actorCardCheck, { backgroundColor: colors.primary }]}>
                    <Ionicons name="checkmark" size={12} color="#fff" />
                  </View>
                )}
              </View>
              <Text style={[styles.actorCardName, { color: colors.text }]} numberOfLines={2}>
                {item.name}
              </Text>
              {item.known_for_department ? (
                <Text style={[styles.actorCardDept, { color: colors.textSecondary }]} numberOfLines={1}>
                  {item.known_for_department}
                </Text>
              ) : null}
            </TouchableOpacity>
          );
        }}
        ListEmptyComponent={
          !loading && !trendingLoading ? (
            <View style={styles.actorEmpty}>
              <Text style={[styles.actorEmptyText, { color: colors.textSecondary }]}>
                {query.trim() ? 'No matching actors found' : 'Search for your favourite actors'}
              </Text>
            </View>
          ) : undefined
        }
      />
    </View>
  );
};

// ─────────────────────────────────────────────────────────────────────────────
// Main Onboarding Screen
// ─────────────────────────────────────────────────────────────────────────────
export default function Onboarding() {
  const insets = useSafeAreaInsets();
  const router = useRouter();
  const { colors } = useAppTheme();
  const [step, setStep] = useState(0);
  const [languages, setLanguages] = useState<string[]>(['en', 'hi']);
  const [genreIds, setGenreIds] = useState<number[]>([]);
  const [actors, setActors] = useState<FavoriteActor[]>([]);
  const [saving, setSaving] = useState(false);
  const [isEditing, setIsEditing] = useState(false);

  useEffect(() => {
    getUserPreferences().then((prefs) => {
      if (prefs.onboardingComplete) {
        setIsEditing(true);
      }
      if (prefs.languages && prefs.languages.length > 0) setLanguages(prefs.languages);
      if (prefs.genreIds && prefs.genreIds.length > 0) setGenreIds(prefs.genreIds);
      if (prefs.favoriteActors && prefs.favoriteActors.length > 0) setActors(prefs.favoriteActors);
    });
  }, []);

  const toggleLanguage = (code: string) =>
    setLanguages((prev) => (prev.includes(code) ? prev.filter((c) => c !== code) : [...prev, code]));

  const toggleAllLanguages = () =>
    setLanguages((prev) =>
      prev.length === LANGUAGE_OPTIONS.length ? [] : LANGUAGE_OPTIONS.map((l) => l.code),
    );

  const toggleGenre = (id: number) =>
    setGenreIds((prev) => (prev.includes(id) ? prev.filter((g) => g !== id) : [...prev, id]));

  const toggleAllGenres = () =>
    setGenreIds((prev) =>
      prev.length === GENRE_OPTIONS.length ? [] : GENRE_OPTIONS.map((g) => g.id),
    );

  const toggleActor = (actor: FavoriteActor) =>
    setActors((prev) => (prev.some((a) => a.id === actor.id) ? prev.filter((a) => a.id !== actor.id) : [...prev, actor]));

  const toggleVisibleActors = (visible: FavoriteActor[]) => {
    setActors((prev) => {
      const allIn = visible.every((v) => prev.some((p) => p.id === v.id));
      if (allIn) {
        const visibleIds = new Set(visible.map((v) => v.id));
        return prev.filter((p) => !visibleIds.has(p.id));
      }
      const map = new Map(prev.map((p) => [p.id, p]));
      visible.forEach((v) => map.set(v.id, v));
      return Array.from(map.values());
    });
  };

  const handleFinish = async (skipMode = false) => {
    if (saving) return;
    setSaving(true);
    try {
      const finalLangs = skipMode && languages.length === 0 ? ['en', 'hi'] : languages;
      await completeOnboarding({ country: 'IN', languages: finalLangs, genreIds, favoriteActors: actors });

      clearExploreCache();
      const keys = await AsyncStorage.getAllKeys();
      const discoveryKeys = keys.filter((k) => k.startsWith('PERSONALISED_PAGE_DATA_'));
      if (discoveryKeys.length > 0) {
        await AsyncStorage.multiRemove(discoveryKeys);
      }
    } catch (e) {
      console.log('Error finishing onboarding:', e);
    } finally {
      setSaving(false);
    }

    if (isEditing && router.canGoBack()) {
      router.back();
    } else {
      router.replace('/(tabs)');
    }
  };

  const canContinue = step === 0 ? languages.length > 0 : true;

  return (
    <View style={[styles.container, { paddingTop: insets.top, backgroundColor: colors.background }]}>
      <StatusBar translucent backgroundColor="transparent" barStyle="light-content" />
      <LinearGradient
        colors={['#0A0A0F', '#0E030A', '#000000']}
        style={StyleSheet.absoluteFill}
      />

      <View style={[styles.orb, { backgroundColor: `${colors.primary}1F` }]} />

      {/* Header */}
      <Animated.View entering={FadeIn.delay(40)} style={styles.header}>
        <View style={styles.headerTopRow}>
          <Text style={[styles.appName, { color: colors.primary }]}>
            {isEditing ? 'CONTENT PREFERENCES' : 'WATCHER'}
          </Text>
          {isEditing ? (
            <TouchableOpacity
              activeOpacity={0.8}
              onPress={() => (router.canGoBack() ? router.back() : router.replace('/(tabs)'))}
              style={styles.closeBtn}
            >
              <Ionicons name="close" size={20} color={colors.text} />
            </TouchableOpacity>
          ) : (
            <TouchableOpacity
              activeOpacity={0.8}
              onPress={() => {
                Haptics.impactAsync(Haptics.ImpactFeedbackStyle.Light);
                handleFinish(true);
              }}
              style={styles.headerSkipBtn}
            >
              <Text style={[styles.headerSkipText, { color: colors.textSecondary }]}>Skip</Text>
              <Ionicons name="chevron-forward" size={14} color={colors.textSecondary} />
            </TouchableOpacity>
          )}
        </View>
        <StepDots current={step} />
      </Animated.View>

      {/* Step content */}
      <View style={styles.content}>
        {step === 0 && (
          <LanguageStep selected={languages} onToggle={toggleLanguage} onSelectAll={toggleAllLanguages} />
        )}
        {step === 1 && (
          <GenreStep selected={genreIds} onToggle={toggleGenre} onSelectAll={toggleAllGenres} />
        )}
        {step === 2 && (
          <ActorStep selected={actors} onToggle={toggleActor} onSelectVisible={toggleVisibleActors} />
        )}
      </View>

      {/* Footer */}
      <View style={[styles.footer, { paddingBottom: insets.bottom + 16 }]}>
        <View style={styles.footerRow}>
          {step > 0 && (
            <TouchableOpacity
              activeOpacity={0.85}
              onPress={() => {
                Haptics.selectionAsync();
                setStep((s) => s - 1);
              }}
              style={[styles.backBtn, { backgroundColor: colors.surfaceContainer, borderColor: colors.border }]}
            >
              <Ionicons name="arrow-back" size={20} color={colors.text} />
            </TouchableOpacity>
          )}

          <TouchableOpacity
            activeOpacity={0.9}
            disabled={!canContinue || saving}
            onPress={() => {
              Haptics.impactAsync(Haptics.ImpactFeedbackStyle.Medium);
              if (step < STEP_COUNT - 1) setStep((s) => s + 1);
              else handleFinish(false);
            }}
            style={[styles.nextBtn, !canContinue && { opacity: 0.4 }]}
          >
            <LinearGradient
              colors={[colors.primary, colors.primary]}
              style={styles.nextBtnGrad}
              start={{ x: 0, y: 0 }}
              end={{ x: 1, y: 0 }}
            >
              {saving ? (
                <LoadingIndicator color="#fff" size="small" />
              ) : (
                <>
                  <Text style={styles.nextBtnText}>
                    {step < STEP_COUNT - 1 ? 'Continue' : isEditing ? 'Save Preferences' : "Let's go!"}
                  </Text>
                  <Ionicons name={step < STEP_COUNT - 1 ? 'arrow-forward' : 'checkmark'} size={18} color="#fff" />
                </>
              )}
            </LinearGradient>
          </TouchableOpacity>
        </View>
      </View>
    </View>
  );
}

const styles = StyleSheet.create({
  container: { flex: 1, backgroundColor: '#000' },
  orb: {
    position: 'absolute',
    top: -80,
    left: width * 0.5 - 150,
    width: 300,
    height: 300,
    borderRadius: 150,
    transform: [{ scaleX: 2 }],
  },
  header: { paddingHorizontal: 20, paddingTop: 14, paddingBottom: 8, alignItems: 'center' },
  headerTopRow: {
    flexDirection: 'row',
    alignItems: 'center',
    justifyContent: 'center',
    width: '100%',
    position: 'relative',
    marginBottom: 14,
  },
  appName: { fontSize: 13, fontWeight: '900', letterSpacing: 4, textAlign: 'center' },
  closeBtn: {
    position: 'absolute',
    right: 0,
    top: -4,
    width: 34,
    height: 34,
    borderRadius: 17,
    backgroundColor: 'rgba(255,255,255,0.1)',
    justifyContent: 'center',
    alignItems: 'center',
  },
  headerSkipBtn: {
    position: 'absolute',
    right: 0,
    top: -4,
    flexDirection: 'row',
    alignItems: 'center',
    gap: 2,
    paddingHorizontal: 12,
    paddingVertical: 6,
    borderRadius: 999,
    backgroundColor: 'rgba(255,255,255,0.08)',
  },
  headerSkipText: { fontSize: 13, fontWeight: '600' },
  dotsRow: { flexDirection: 'row', gap: 8 },
  dot: { width: 8, height: 8, borderRadius: 4 },

  content: { flex: 1, paddingHorizontal: 20 },
  stepTitle: { fontSize: 25, fontWeight: '800', marginBottom: 6, marginTop: 6, letterSpacing: -0.4 },
  subActionRow: {
    flexDirection: 'row',
    alignItems: 'center',
    justifyContent: 'space-between',
    marginBottom: 16,
    gap: 10,
  },
  stepSubInline: { fontSize: 13, flex: 1 },
  selectAllBtn: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: 5,
    paddingHorizontal: 12,
    paddingVertical: 6,
    borderRadius: 999,
    borderWidth: 1,
  },
  selectAllText: { fontSize: 12, fontWeight: '700' },

  // Language chips
  chipGrid: { paddingBottom: 24, gap: 10 },
  langChip: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: 12,
    borderRadius: 16,
    paddingHorizontal: 16,
    paddingVertical: 13,
    borderWidth: 1,
  },
  chipFlag: { fontSize: 24 },
  chipLang: { fontSize: 15, fontWeight: '600' },
  chipIndustry: { fontSize: 12, marginTop: 1 },

  // Genre chips
  genreGrid: { flexDirection: 'row', flexWrap: 'wrap', gap: 10, paddingBottom: 24 },
  genreChip: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: 8,
    borderRadius: 999,
    paddingHorizontal: 16,
    paddingVertical: 11,
    borderWidth: 1,
  },
  genreEmoji: { fontSize: 16 },
  genreLabel: { fontSize: 14, fontWeight: '600' },

  // Actor search + grid
  actorSearch: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: 10,
    borderRadius: 14,
    paddingHorizontal: 14,
    paddingVertical: 11,
    borderWidth: 1,
    marginBottom: 14,
  },
  actorSearchInput: { flex: 1, fontSize: 15 },

  selectedRow: { marginBottom: 14, flexGrow: 0, marginHorizontal: -20 },
  selectedActor: { alignItems: 'center', width: 58 },
  selectedActorImg: { width: 48, height: 48, borderRadius: 24, backgroundColor: '#222', borderWidth: 2 },
  selectedActorBadge: {
    position: 'absolute',
    top: 0,
    right: 2,
    width: 17,
    height: 17,
    borderRadius: 9,
    justifyContent: 'center',
    alignItems: 'center',
  },
  selectedActorName: { fontSize: 11, marginTop: 4, textAlign: 'center' },

  actorCard: {
    width: ACTOR_CARD_WIDTH,
    borderRadius: 16,
    borderWidth: 1,
    padding: 10,
    alignItems: 'center',
  },
  actorCardAvatarWrap: { position: 'relative', marginBottom: 8 },
  actorCardImg: { width: 64, height: 64, borderRadius: 32, backgroundColor: '#1e1e24' },
  actorCardCheck: {
    position: 'absolute',
    right: -2,
    bottom: -2,
    width: 22,
    height: 22,
    borderRadius: 11,
    justifyContent: 'center',
    alignItems: 'center',
    borderWidth: 2,
    borderColor: '#0C0D0F',
  },
  actorCardName: { fontSize: 12, fontWeight: '700', textAlign: 'center', lineHeight: 16 },
  actorCardDept: { fontSize: 10, marginTop: 2, textAlign: 'center' },

  actorEmpty: { alignItems: 'center', paddingTop: 36 },
  actorEmptyText: { fontSize: 14, textAlign: 'center' },

  // Footer
  footer: { paddingHorizontal: 20, paddingTop: 10 },
  footerRow: { flexDirection: 'row', alignItems: 'center', gap: 12 },
  backBtn: {
    width: 52,
    height: 52,
    borderRadius: 16,
    borderWidth: 1,
    justifyContent: 'center',
    alignItems: 'center',
  },
  nextBtn: { flex: 1, borderRadius: 16, overflow: 'hidden' },
  nextBtnGrad: { flexDirection: 'row', alignItems: 'center', justifyContent: 'center', gap: 8, paddingVertical: 16 },
  nextBtnText: { color: '#fff', fontSize: 16, fontWeight: '700' },
});
