import React, { useState, useEffect, useRef, useCallback } from 'react';
import {
  View, Text, StyleSheet, TouchableOpacity, FlatList,
  TextInput, Dimensions, ScrollView, StatusBar,
} from 'react-native';
import { LoadingIndicator } from '../src/components/shared/LoadingIndicator';
import { MediaImage } from '../src/components/shared/MediaFallback';
import { useRouter } from 'expo-router';
import { useSafeAreaInsets } from 'react-native-safe-area-context';
import { LinearGradient } from 'expo-linear-gradient';
import { Ionicons } from '@expo/vector-icons';
import Animated, {
  FadeInDown, FadeInUp, FadeIn, useSharedValue, useAnimatedStyle,
  withSpring, interpolate, Extrapolation,
} from 'react-native-reanimated';
import {
  LANGUAGE_OPTIONS, GENRE_OPTIONS,
  completeOnboarding, getUserPreferences, FavoriteActor,
} from '../src/userPreferences';
import { searchPeople } from '../src/tmdb';
import { clearExploreCache } from '../src/database';
import AsyncStorage from '@react-native-async-storage/async-storage';
import { useAppTheme } from '../src/theme';

const { width, height } = Dimensions.get('window');

const ACCENT = '#E50914';
const STEP_COUNT = 3;

// ─────────────────────────────────────────────────────────────────────────────
// Step Indicator
// ─────────────────────────────────────────────────────────────────────────────
const StepDots = ({ current }: { current: number }) => {
  const { colors } = useAppTheme();
  return (
    <View style={styles.dotsRow}>
      {Array.from({ length: STEP_COUNT }).map((_, i) => (
        <View key={i} style={[styles.dot, { backgroundColor: colors.surfaceContainerHigh }, i === current && { backgroundColor: colors.primary, width: 24 }]} />
      ))}
    </View>
  );
};

// ─────────────────────────────────────────────────────────────────────────────
// Step 1 — Languages
// ─────────────────────────────────────────────────────────────────────────────
const LanguageStep = ({
  selected, onToggle,
}: { selected: string[]; onToggle: (code: string) => void }) => {
  const { colors } = useAppTheme();
  return (
    <View style={{ flex: 1 }}>
      <Animated.Text entering={FadeInDown.delay(100).springify()} style={[styles.stepTitle, { color: colors.text }]}>
        What languages do you enjoy? 🌍
      </Animated.Text>
      <Animated.Text entering={FadeInDown.delay(180).springify()} style={[styles.stepSub, { color: colors.textSecondary }]}>
        Pick as many as you like. Your Explore page will be personalised to these.
      </Animated.Text>
      <ScrollView showsVerticalScrollIndicator={false} contentContainerStyle={styles.chipGrid}>
        {LANGUAGE_OPTIONS.map((lang, i) => {
          const active = selected.includes(lang.code);
          return (
            <Animated.View key={lang.code} entering={FadeInDown.delay(200 + i * 30).springify()}>
              <TouchableOpacity
                activeOpacity={0.85}
                onPress={() => onToggle(lang.code)}
                style={[
                  styles.langChip,
                  { backgroundColor: colors.surfaceContainer, borderColor: colors.border },
                  active && { backgroundColor: colors.badgeBg, borderColor: colors.primary }
                ]}
              >
                <Text style={styles.chipFlag}>{lang.flag}</Text>
                <View>
                  <Text style={[styles.chipLang, { color: colors.text }, active && { color: colors.primary, fontWeight: '700' }]}>{lang.label}</Text>
                  <Text style={[styles.chipIndustry, { color: colors.textSecondary }, active && { color: colors.primary }]}>{lang.industry}</Text>
                </View>
                {active && <Ionicons name="checkmark-circle" size={18} color={colors.primary} style={{ marginLeft: 'auto' }} />}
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
  selected, onToggle,
}: { selected: number[]; onToggle: (id: number) => void }) => {
  const { colors } = useAppTheme();
  return (
    <View style={{ flex: 1 }}>
      <Animated.Text entering={FadeInDown.delay(100).springify()} style={[styles.stepTitle, { color: colors.text }]}>
        What genres do you love? 🎬
      </Animated.Text>
      <Animated.Text entering={FadeInDown.delay(180).springify()} style={[styles.stepSub, { color: colors.textSecondary }]}>
        Your picks shape the AI's recommendations and your Explore carousels.
      </Animated.Text>
      <ScrollView showsVerticalScrollIndicator={false} contentContainerStyle={styles.genreGrid}>
        {GENRE_OPTIONS.map((genre, i) => {
          const active = selected.includes(genre.id);
          return (
            <Animated.View key={genre.id} entering={FadeInDown.delay(200 + i * 25).springify()}>
              <TouchableOpacity
                activeOpacity={0.85}
                onPress={() => onToggle(genre.id)}
                style={[
                  styles.genreChip,
                  { backgroundColor: colors.surfaceContainer, borderColor: colors.border },
                  active && { backgroundColor: colors.badgeBg, borderColor: colors.primary }
                ]}
              >
                <Text style={styles.genreEmoji}>{genre.emoji}</Text>
                <Text style={[styles.genreLabel, { color: colors.text }, active && { color: colors.primary, fontWeight: '700' }]}>{genre.label}</Text>
              </TouchableOpacity>
            </Animated.View>
          );
        })}
      </ScrollView>
    </View>
  );
};

// ─────────────────────────────────────────────────────────────────────────────
// Step 3 — Favourite Actors
// ─────────────────────────────────────────────────────────────────────────────
const ActorStep = ({
  selected, onToggle,
}: { selected: FavoriteActor[]; onToggle: (actor: FavoriteActor) => void }) => {
  const { colors } = useAppTheme();
  const [query, setQuery] = useState('');
  const [results, setResults] = useState<any[]>([]);
  const [loading, setLoading] = useState(false);
  const debounceRef = useRef<any>(null);

  const handleSearch = useCallback((text: string) => {
    setQuery(text);
    if (debounceRef.current) clearTimeout(debounceRef.current);
    if (!text.trim()) { setResults([]); return; }
    debounceRef.current = setTimeout(async () => {
      setLoading(true);
      try {
        const res = await searchPeople(text, 10);
        setResults(res);
      } catch { setResults([]); }
      setLoading(false);
    }, 400);
  }, []);

  const isSelected = (id: number) => selected.some(a => a.id === id);

  return (
    <View style={{ flex: 1 }}>
      <Animated.Text entering={FadeInDown.delay(100).springify()} style={[styles.stepTitle, { color: colors.text }]}>
        Any favourite actors? ⭐
      </Animated.Text>
      <Animated.Text entering={FadeInDown.delay(180).springify()} style={[styles.stepSub, { color: colors.textSecondary }]}>
        Optional. The AI will prioritise their films. You can add or change this later.
      </Animated.Text>

      {/* Search bar */}
      <Animated.View entering={FadeInDown.delay(250).springify()} style={[styles.actorSearch, { backgroundColor: colors.surfaceContainer, borderColor: colors.border }]}>
        <Ionicons name="search" size={16} color={colors.textSecondary} />
        <TextInput
          style={[styles.actorSearchInput, { color: colors.text }]}
          placeholder="Search actors, directors..."
          placeholderTextColor={colors.textSecondary}
          value={query}
          onChangeText={handleSearch}
          returnKeyType="search"
        />
        {loading && <LoadingIndicator size="small" color={colors.primary} />}
      </Animated.View>

      {/* Selected actors row */}
      {selected.length > 0 && (
        <ScrollView horizontal showsHorizontalScrollIndicator={false} style={styles.selectedRow} contentContainerStyle={{ paddingHorizontal: 20, gap: 12 }}>
          {selected.map(actor => (
            <TouchableOpacity key={actor.id} onPress={() => onToggle(actor)} style={styles.selectedActor}>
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
              <Text style={[styles.selectedActorName, { color: colors.textSecondary }]} numberOfLines={1}>{actor.name.split(' ')[0]}</Text>
            </TouchableOpacity>
          ))}
        </ScrollView>
      )}

      {/* Results list */}
      <FlatList
        data={query ? results : []}
        keyExtractor={item => String(item.id)}
        showsVerticalScrollIndicator={false}
        renderItem={({ item, index }) => {
          const sel = isSelected(item.id);
          return (
            <Animated.View entering={FadeInDown.delay(index * 40).springify()}>
              <TouchableOpacity
                activeOpacity={0.85}
                style={[
                  styles.actorRow,
                  { borderBottomColor: colors.border },
                  sel && { backgroundColor: colors.badgeBg, borderRadius: 10 }
                ]}
                onPress={() => onToggle({ id: item.id, name: item.name, profile_path: item.profile_path })}
              >
                <MediaImage
                  path={item.profile_path}
                  size="w92"
                  variant="person"
                  label={item.name}
                  compact
                  style={styles.actorRowImg as any}
                />
                <View style={{ flex: 1 }}>
                  <Text style={[styles.actorRowName, { color: colors.text }]}>{item.name}</Text>
                  {item.known_for_department && (
                    <Text style={[styles.actorRowDept, { color: colors.textSecondary }]}>{item.known_for_department}</Text>
                  )}
                </View>
                {sel && <Ionicons name="checkmark-circle" size={20} color={colors.primary} />}
              </TouchableOpacity>
            </Animated.View>
          );
        }}
        ListEmptyComponent={
          !query ? (
            <View style={styles.actorEmpty}>
              <Text style={[styles.actorEmptyText, { color: colors.textSecondary }]}>Start typing to search for actors, directors and more</Text>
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
  const { colors, isDark } = useAppTheme();
  const [step, setStep] = useState(0);
  const [languages, setLanguages] = useState<string[]>(['en', 'hi']); // sensible defaults
  const [genreIds, setGenreIds] = useState<number[]>([]);
  const [actors, setActors] = useState<FavoriteActor[]>([]);
  const [saving, setSaving] = useState(false);
  const [isEditing, setIsEditing] = useState(false);

  useEffect(() => {
    getUserPreferences().then(prefs => {
      if (prefs.onboardingComplete) {
        setIsEditing(true);
      }
      if (prefs.languages && prefs.languages.length > 0) setLanguages(prefs.languages);
      if (prefs.genreIds && prefs.genreIds.length > 0) setGenreIds(prefs.genreIds);
      if (prefs.favoriteActors && prefs.favoriteActors.length > 0) setActors(prefs.favoriteActors);
    });
  }, []);

  const toggleLanguage = (code: string) =>
    setLanguages(prev => prev.includes(code) ? prev.filter(c => c !== code) : [...prev, code]);

  const toggleGenre = (id: number) =>
    setGenreIds(prev => prev.includes(id) ? prev.filter(g => g !== id) : [...prev, id]);

  const toggleActor = (actor: FavoriteActor) =>
    setActors(prev => prev.some(a => a.id === actor.id) ? prev.filter(a => a.id !== actor.id) : [...prev, actor]);

  const handleFinish = async () => {
    if (saving) return;
    setSaving(true);
    try {
      await completeOnboarding({ country: 'IN', languages, genreIds, favoriteActors: actors });
      
      // Invalidate local discovery cache so explore page immediately reflects new preferences
      clearExploreCache();
      const keys = await AsyncStorage.getAllKeys();
      const discoveryKeys = keys.filter(k => k.startsWith('PERSONALISED_PAGE_DATA_'));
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
      <StatusBar translucent backgroundColor="transparent" barStyle={isDark ? "light-content" : "dark-content"} />
      <LinearGradient 
        colors={isDark ? ['#0A0A0F', '#0E0008', '#000'] : [colors.surfaceContainerLow, colors.background, colors.background]} 
        style={StyleSheet.absoluteFill} 
      />

      {/* Decorative orb */}
      <View style={[styles.orb, { backgroundColor: isDark ? 'rgba(229,9,20,0.12)' : `${colors.primary}12` }]} />

      {/* Header */}
      <Animated.View entering={FadeIn.delay(50)} style={styles.header}>
        <View style={styles.headerTopRow}>
          <Text style={[styles.appName, { color: colors.primary }]}>
            {isEditing ? 'CONTENT PREFERENCES' : 'WATCHER'}
          </Text>
          {isEditing && (
            <TouchableOpacity 
              activeOpacity={0.8}
              onPress={() => router.canGoBack() ? router.back() : router.replace('/(tabs)')}
              style={[styles.closeBtn, { backgroundColor: isDark ? 'rgba(255,255,255,0.1)' : colors.surfaceContainer }]}
            >
              <Ionicons name="close" size={20} color={colors.text} />
            </TouchableOpacity>
          )}
        </View>
        <StepDots current={step} />
      </Animated.View>

      {/* Step content */}
      <View style={styles.content}>
        {step === 0 && <LanguageStep selected={languages} onToggle={toggleLanguage} />}
        {step === 1 && <GenreStep selected={genreIds} onToggle={toggleGenre} />}
        {step === 2 && <ActorStep selected={actors} onToggle={toggleActor} />}
      </View>

      {/* Footer */}
      <View style={[styles.footer, { paddingBottom: insets.bottom + 16 }]}>
        {step > 0 && (
          <TouchableOpacity 
            activeOpacity={0.8} 
            onPress={() => setStep(s => s - 1)} 
            style={[styles.backBtn, { backgroundColor: colors.surfaceContainer }]}
          >
            <Ionicons name="arrow-back" size={20} color={colors.textSecondary} />
          </TouchableOpacity>
        )}

        <TouchableOpacity
          activeOpacity={0.9}
          disabled={!canContinue || saving}
          onPress={step < STEP_COUNT - 1 ? () => setStep(s => s + 1) : handleFinish}
          style={[styles.nextBtn, !canContinue && { opacity: 0.4 }]}
        >
          <LinearGradient colors={[colors.primary, colors.primary]} style={styles.nextBtnGrad} start={{ x: 0, y: 0 }} end={{ x: 1, y: 0 }}>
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

        {step === STEP_COUNT - 1 && !isEditing && (
          <TouchableOpacity onPress={handleFinish} style={styles.skipBtn}>
            <Text style={[styles.skipText, { color: colors.textSecondary }]}>Skip for now</Text>
          </TouchableOpacity>
        )}
      </View>
    </View>
  );
}

// ─────────────────────────────────────────────────────────────────────────────
const styles = StyleSheet.create({
  container: { flex: 1, backgroundColor: '#000' },
  orb: {
    position: 'absolute', top: -80, left: width * 0.5 - 150,
    width: 300, height: 300, borderRadius: 150,
    backgroundColor: 'rgba(229,9,20,0.12)',
    transform: [{ scaleX: 2 }],
  },
  header: { paddingHorizontal: 24, paddingTop: 16, paddingBottom: 8, alignItems: 'center' },
  headerTopRow: { flexDirection: 'row', alignItems: 'center', justifyContent: 'center', width: '100%', position: 'relative', marginBottom: 16 },
  appName: { color: ACCENT, fontSize: 13, fontWeight: '900', letterSpacing: 4, textAlign: 'center' },
  closeBtn: { position: 'absolute', right: 0, top: -4, width: 32, height: 32, borderRadius: 16, backgroundColor: 'rgba(255,255,255,0.1)', justifyContent: 'center', alignItems: 'center' },
  dotsRow: { flexDirection: 'row', gap: 8 },
  dot: { width: 8, height: 8, borderRadius: 4, backgroundColor: 'rgba(255,255,255,0.15)' },
  dotActive: { width: 24, backgroundColor: ACCENT },

  content: { flex: 1, paddingHorizontal: 20 },

  stepTitle: { color: '#fff', fontSize: 24, fontWeight: '800', marginBottom: 8, marginTop: 8 },
  stepSub: { color: '#888', fontSize: 14, lineHeight: 20, marginBottom: 20 },

  // Language chips
  chipGrid: { paddingBottom: 24, gap: 10 },
  langChip: {
    flexDirection: 'row', alignItems: 'center', gap: 12,
    backgroundColor: 'rgba(255,255,255,0.05)',
    borderRadius: 14, paddingHorizontal: 16, paddingVertical: 12,
    borderWidth: 1, borderColor: 'rgba(255,255,255,0.08)',
  },
  langChipActive: { borderColor: ACCENT, backgroundColor: 'rgba(229,9,20,0.12)' },
  chipFlag: { fontSize: 24 },
  chipLang: { color: '#ccc', fontSize: 15, fontWeight: '600' },
  chipLangActive: { color: '#fff' },
  chipIndustry: { color: '#555', fontSize: 12, marginTop: 1 },
  chipIndustryActive: { color: 'rgba(229,9,20,0.8)' },

  // Genre chips — 2-column wrapping grid
  genreGrid: { flexDirection: 'row', flexWrap: 'wrap', gap: 10, paddingBottom: 24 },
  genreChip: {
    flexDirection: 'row', alignItems: 'center', gap: 8,
    backgroundColor: 'rgba(255,255,255,0.05)',
    borderRadius: 50, paddingHorizontal: 16, paddingVertical: 10,
    borderWidth: 1, borderColor: 'rgba(255,255,255,0.08)',
  },
  genreChipActive: { borderColor: ACCENT, backgroundColor: 'rgba(229,9,20,0.14)' },
  genreEmoji: { fontSize: 16 },
  genreLabel: { color: '#bbb', fontSize: 14, fontWeight: '600' },
  genreLabelActive: { color: '#fff' },

  // Actor search
  actorSearch: {
    flexDirection: 'row', alignItems: 'center', gap: 10,
    backgroundColor: 'rgba(255,255,255,0.07)',
    borderRadius: 12, paddingHorizontal: 14, paddingVertical: 12,
    borderWidth: 1, borderColor: 'rgba(255,255,255,0.1)', marginBottom: 16,
  },
  actorSearchInput: { flex: 1, color: '#fff', fontSize: 15 },

  selectedRow: { marginBottom: 16, flexGrow: 0, marginHorizontal: -20 },
  selectedActor: { alignItems: 'center', width: 60 },
  selectedActorImg: { width: 52, height: 52, borderRadius: 26, backgroundColor: '#222', borderWidth: 2, borderColor: ACCENT },
  selectedActorBadge: {
    position: 'absolute', top: 0, right: 0,
    width: 18, height: 18, borderRadius: 9,
    backgroundColor: ACCENT, justifyContent: 'center', alignItems: 'center',
  },
  selectedActorName: { color: '#ccc', fontSize: 11, marginTop: 4, textAlign: 'center' },

  actorRow: {
    flexDirection: 'row', alignItems: 'center', gap: 12,
    paddingVertical: 10, paddingHorizontal: 4,
    borderBottomWidth: 1, borderBottomColor: 'rgba(255,255,255,0.05)',
  },
  actorRowActive: { backgroundColor: 'rgba(229,9,20,0.06)', borderRadius: 10 },
  actorRowImg: { width: 44, height: 44, borderRadius: 22, backgroundColor: '#222' },
  actorRowName: { color: '#eee', fontSize: 15, fontWeight: '600' },
  actorRowDept: { color: '#666', fontSize: 12, marginTop: 2 },

  actorEmpty: { alignItems: 'center', paddingTop: 40 },
  actorEmptyText: { color: '#444', fontSize: 14, textAlign: 'center' },

  // Footer
  footer: { paddingHorizontal: 20, paddingTop: 12, gap: 12 },
  backBtn: {
    position: 'absolute', left: 20, bottom: 82,
    width: 44, height: 44, borderRadius: 22,
    backgroundColor: 'rgba(255,255,255,0.07)',
    justifyContent: 'center', alignItems: 'center',
  },
  nextBtn: { borderRadius: 16, overflow: 'hidden' },
  nextBtnGrad: { flexDirection: 'row', alignItems: 'center', justifyContent: 'center', gap: 8, paddingVertical: 16 },
  nextBtnText: { color: '#fff', fontSize: 16, fontWeight: '700' },
  skipBtn: { alignItems: 'center' },
  skipText: { color: '#555', fontSize: 13 },
});
