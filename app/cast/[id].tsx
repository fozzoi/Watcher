import React, { useEffect, useState, useRef, useCallback, useMemo } from 'react';
import {
  View,
  Text,
  StyleSheet,
  StatusBar,
  ScrollView,
  TouchableOpacity,
  Share,
  Modal,
  FlatList,
  useWindowDimensions,
  Platform,
  ToastAndroid,
  Alert,
} from 'react-native';
import * as Haptics from 'expo-haptics';
import { Image } from 'expo-image';
import { getSavedItems, hasSavedItem, addSavedItem, removeSavedItem, subscribeToSavedItemsChanges } from '../../src/database';
import { toggleWatchlistGlobal, syncSavedStore } from '../../src/state/savedState';
import { logTasteEvent, TASTE_WEIGHTS } from '../../src/services/tasteProfile';
import * as Clipboard from 'expo-clipboard';
import { useFocusEffect, useRouter, useLocalSearchParams } from 'expo-router';
import { Ionicons, Feather } from '@expo/vector-icons';
import { LinearGradient } from 'expo-linear-gradient';
import { ThemedDialog, DialogButton } from '../../src/components/shared/ThemedDialog';
import Animated, {
  useSharedValue,
  useAnimatedStyle,
  FadeInDown,
  withSpring,
  withSequence,
} from 'react-native-reanimated';

import {
  getPersonBundle,
  getImageUrl,
  isAbortError,
  matchesPersonRoleFilter,
  getPersonRoleFilterCounts,
  PersonCreditRoleFilter,
  TMDBPerson,
  TMDBResult,
  TMDBImage,
} from '../../src/tmdb';
import { BlurTargetView } from 'expo-blur';
import { GradientBlur } from '../../src/components/shared/GradientBlur';
import { MediaFallback, MediaImage } from '../../src/components/shared/MediaFallback';
import { CastDetailSkeleton } from '../../src/components/cast/CastDetailSkeleton';
import { useAppTheme, shadows, getActiveGlowShadow, ACCENT_COLOR } from '../../src/theme';
import { useImagePalette, warmPalette, warmPaletteForMedia, AMBIENT_PENDING_BG, AMBIENT_PENDING_BG_LIGHT } from '../../src/utils/colorExtractor';

const TOP_BAR_PADDING = (StatusBar.currentHeight || 44) + 8;

// Shared design system — kept in sync with DetailPage.tsx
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
  red: '#FF453A',
  gold: '#FFD60A',
  green: '#30D158',
};

const runAfterTransition = (cb: () => void, delayMs = 320) => {
  let isCancelled = false;
  let rafId: number | null = null;
  const timer = setTimeout(() => {
    if (isCancelled) return;
    rafId = requestAnimationFrame(() => {
      if (!isCancelled) cb();
    });
  }, delayMs);

  return () => {
    isCancelled = true;
    clearTimeout(timer);
    if (rafId !== null) cancelAnimationFrame(rafId);
  };
};

const CreditCard = React.memo(
  ({
    item,
    index,
    cardWidth,
    cardGap,
    isAmbientActive,
    onPress,
  }: {
    item: TMDBResult;
    index: number;
    cardWidth: number;
    cardGap: number;
    isAmbientActive?: boolean;
    onPress: (item: TMDBResult) => void;
  }) => {
    const { colors, isDark } = useAppTheme();
    const handlePress = useCallback(() => {
      onPress(item);
    }, [onPress, item]);

    const imagePath = item.poster_path || item.backdrop_path;
    const isAnimate = index < 8;
    const titleText = item.title || item.name;

    const content = (
      <TouchableOpacity activeOpacity={0.95} onPress={handlePress}>
        <View
          style={[
            styles.creditImageShadow,
            { width: cardWidth, height: cardWidth * 1.5, backgroundColor: isAmbientActive ? 'rgba(255, 255, 255, 0.08)' : colors.surfaceContainer },
            isAmbientActive ? { elevation: 0, shadowOpacity: 0 } : null,
          ]}
        >
          <MediaImage
            path={imagePath}
            size="w342"
            variant={item.media_type === 'tv' ? 'tv' : 'poster'}
            label={titleText}
            showLabel
            isAmbientActive={isAmbientActive}
            transition={150}
            style={[styles.creditImage, { width: cardWidth, height: cardWidth * 1.5, backgroundColor: isAmbientActive ? 'rgba(255, 255, 255, 0.08)' : colors.surfaceContainer }]}
          />
        </View>
        <Text style={[styles.creditTitle, { color: isAmbientActive ? '#FFFFFF' : colors.text }]} numberOfLines={2}>
          {titleText}
        </Text>
        {item.character ? (
          <Text style={[styles.creditCharacter, { color: isAmbientActive ? 'rgba(255, 255, 255, 0.70)' : colors.textSecondary }]} numberOfLines={1}>
            {item.character}
          </Text>
        ) : null}
      </TouchableOpacity>
    );

    if (isAnimate) {
      return (
        <Animated.View
          entering={FadeInDown.delay(index * 30).duration(200)}
          style={[
            styles.creditCard,
            { width: cardWidth, marginRight: (index + 1) % 2 === 0 ? 0 : cardGap },
          ]}
        >
          {content}
        </Animated.View>
      );
    }

    return (
      <View
        style={[
          styles.creditCard,
          { width: cardWidth, marginRight: (index + 1) % 2 === 0 ? 0 : cardGap },
        ]}
      >
        {content}
      </View>
    );
  },
  (prev, next) =>
    prev.item.id === next.item.id &&
    prev.item.media_type === next.item.media_type &&
    prev.item.character === next.item.character &&
    prev.cardWidth === next.cardWidth &&
    prev.cardGap === next.cardGap &&
    prev.isAmbientActive === next.isAmbientActive &&
    prev.onPress === next.onPress
);

export default function CastDetails() {
  const router = useRouter();
  const { colors, isDark, useMaterialYou, ambientTheming } = useAppTheme();
  const { id } = useLocalSearchParams();
  const personId = Number(id);
  const { width, height } = useWindowDimensions();
  const isTablet = width >= 768;
  const isLandscape = width > height;

  const HEADER_HEIGHT = isLandscape ? height * 0.55 : height * 0.65;
  const CARD_GAP = 12;
  const CARD_WIDTH = (width - 40 - CARD_GAP) / 2;

  // Responsive layout values so the header & pills fit on all screen sizes without scrolling or clipping
  const isNarrow = width < 375;
  const isMedium = width >= 375 && width < 410;
  const headerTitleSize = isNarrow ? 15 : isMedium ? 16 : 18;
  const pillFontSize = isNarrow ? 9.5 : isMedium ? 10.5 : 11;
  const pillPaddingH = isNarrow ? 5.5 : isMedium ? 7 : 8.5;
  const pillPaddingV = isNarrow ? 3.5 : 4.5;
  const pillGap = isNarrow ? 3.5 : isMedium ? 4.5 : 6;

  const [person, setPerson] = useState<TMDBPerson | null>(null);
  const [credits, setCredits] = useState<TMDBResult[]>([]);
  const [personImages, setPersonImages] = useState<TMDBImage[]>([]);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState<string | null>(null);
  const loadRequestRef = useRef(0);
  const loadAbortControllerRef = useRef<AbortController | null>(null);
  const loadedPersonIdRef = useRef<number | null>(null);
  const scrollRef = useRef<any>(null);
  const scrollOffsetRef = useRef(0);
  const isScreenFocusedRef = useRef(true);
  const isRestoringScrollRef = useRef(false);
  const topBlurTarget = useRef<any>(null);
  const [isBioExpanded, setIsBioExpanded] = useState(false);
  const [activeTab, setActiveTab] = useState<'all' | 'movie' | 'tv'>('all');
  const [roleFilter, setRoleFilter] = useState<PersonCreditRoleFilter>('all');
  const [sortBy, setSortBy] = useState<'popular' | 'rating' | 'latest' | 'watched'>('popular');
  const [watchedIds, setWatchedIds] = useState<Set<number>>(() => {
    const history = getSavedItems('history') || [];
    return new Set(history.map((h: any) => Number(h.id ?? h.media_id)));
  });

  useEffect(() => {
    const unsubscribe = subscribeToSavedItemsChanges((type) => {
      if (type === 'history') {
        const history = getSavedItems('history') || [];
        setWatchedIds(new Set(history.map((h: any) => Number(h.id ?? h.media_id))));
      }
    });
    return unsubscribe;
  }, []);

  const roleScopedCredits = useMemo(
    () => credits.filter((c) => matchesPersonRoleFilter(c, roleFilter)),
    [credits, roleFilter],
  );
  const movieCount = useMemo(() => roleScopedCredits.filter((c) => c.media_type === 'movie').length, [roleScopedCredits]);
  const tvCount = useMemo(() => roleScopedCredits.filter((c) => c.media_type === 'tv').length, [roleScopedCredits]);
  const watchedCount = useMemo(() => roleScopedCredits.filter((c) => watchedIds.has(c.id)).length, [roleScopedCredits, watchedIds]);

  const roleFilterTabs = useMemo(() => {
    const counts = getPersonRoleFilterCounts(credits);
    const definitions: Array<{ key: PersonCreditRoleFilter; label: string }> = [
      { key: 'acting', label: 'Acting' },
      { key: 'producing', label: 'Producing' },
      { key: 'directing', label: 'Directing' },
      { key: 'writing', label: 'Writing' },
      { key: 'crew', label: 'Other Crew' },
    ];
    const specific = definitions
      .map((def) => ({ ...def, count: counts[def.key] }))
      .filter((def) => def.count > 0 || roleFilter === def.key);
    if (specific.length < 2) return [];
    return [{ key: 'all' as const, label: 'All Roles', count: credits.length }, ...specific];
  }, [credits, roleFilter]);

  const [isLiked, setIsLiked] = useState(false);
  const likedScale = useSharedValue(1);

  const [galleryVisible, setGalleryVisible] = useState(false);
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

  const loadData = useCallback(async (isRefresh = false) => {
    const reqId = ++loadRequestRef.current;
    loadAbortControllerRef.current?.abort();
    const controller = new AbortController();
    loadAbortControllerRef.current = controller;
    if (!personId || isNaN(personId)) {
      setPerson(null);
      setCredits([]);
      setPersonImages([]);
      setError('Invalid person profile.');
      setLoading(false);
      loadedPersonIdRef.current = null;
      return;
    }

    const isAlreadyLoaded = loadedPersonIdRef.current === personId;
    if (isAlreadyLoaded && !isRefresh) {
      return;
    }

    if (!isAlreadyLoaded) {
      setLoading(true);
      setError(null);
      setPerson(null);
      setCredits([]);
      setPersonImages([]);
    }

    try {
      // One request: profile + credits + photos via append_to_response.
      const bundle = await getPersonBundle(personId, { priority: 'high', throwOnError: true, signal: controller.signal });

      if (reqId !== loadRequestRef.current) return;
      const personData = bundle.person;
      if (!personData?.id) {
        if (!isAlreadyLoaded) {
          setError('Could not load profile details. Please check your connection and try again.');
        }
        return;
      }

      loadedPersonIdRef.current = personId;
      const creditsData = bundle.credits;
      const imagesData = bundle.images;

      setPerson(personData);
      setPersonImages(imagesData);

      const favoriteProfilePath = personData.profile_path || imagesData.find(image => image.file_path)?.file_path;
      if (favoriteProfilePath) {
        const savedArtist = getSavedItems('artist').find(item => Number(item.id) === personId);
        if (savedArtist && !savedArtist.profile_path) {
          addSavedItem({ ...savedArtist, profile_path: favoriteProfilePath }, 'artist');
        }
      }

      if (personData?.id) {
        logTasteEvent({
          entity_type: 'cast',
          entity_id: personData.id,
          entity_name: personData.name,
          weight: TASTE_WEIGHTS.VISIT_CAST_PAGE,
        });
      }

      const uniqueCredits = creditsData.filter(
        (v, i, a) => a.findIndex((t) => `${t.media_type}-${t.id}` === `${v.media_type}-${v.id}`) === i
      );

      setCredits(uniqueCredits);
    } catch (err: any) {
      if (reqId !== loadRequestRef.current) return;
      if (isAbortError(err)) return;
      console.error('Error loading person details:', err);
      if (!isAlreadyLoaded) {
        setError('Could not load profile details. Please check your connection and try again.');
      }
    } finally {
      if (reqId === loadRequestRef.current && !isAlreadyLoaded) {
        setLoading(false);
      }
    }
  }, [personId]);

  const checkIfLiked = useCallback(() => {
    setIsLiked(hasSavedItem(personId, 'artist'));
  }, [personId]);

  useEffect(() => {
    const unsub = subscribeToSavedItemsChanges(() => {
      checkIfLiked();
    });
    return unsub;
  }, [checkIfLiked]);

  useFocusEffect(
    useCallback(() => {
      isScreenFocusedRef.current = true;
      checkIfLiked();
      if (loadedPersonIdRef.current !== personId) {
        loadData();
      } else if (scrollOffsetRef.current > 0) {
        const targetY = scrollOffsetRef.current;
        isRestoringScrollRef.current = true;
        requestAnimationFrame(() => {
          scrollRef.current?.scrollTo({ y: targetY, animated: false });
        });
        const t1 = setTimeout(() => {
          scrollRef.current?.scrollTo({ y: targetY, animated: false });
        }, 50);
        const t2 = setTimeout(() => {
          scrollRef.current?.scrollTo({ y: targetY, animated: false });
          isRestoringScrollRef.current = false;
        }, 300);
      }
      return () => {
        isScreenFocusedRef.current = false;
        loadRequestRef.current += 1;
        loadAbortControllerRef.current?.abort();
      };
    }, [checkIfLiked, loadData, personId]),
  );

  const sortedCredits = useMemo(() => {
    let list = credits.filter((item) => {
      if (activeTab !== 'all' && item.media_type !== activeTab) return false;
      return matchesPersonRoleFilter(item, roleFilter);
    });

    if (sortBy === 'watched') {
      return list
        .filter((item) => watchedIds.has(item.id))
        .sort(
          (a, b) =>
            (b.vote_average || 0) - (a.vote_average || 0) ||
            (b.vote_count || 0) - (a.vote_count || 0)
        );
    }
    if (sortBy === 'popular') {
      return list.sort(
        (a, b) =>
          (b.popularity || 0) - (a.popularity || 0) ||
          (b.vote_count || 0) - (a.vote_count || 0) ||
          (b.vote_average || 0) - (a.vote_average || 0)
      );
    }
    if (sortBy === 'rating') {
      return list.sort(
        (a, b) =>
          (b.vote_average || 0) - (a.vote_average || 0) ||
          (b.vote_count || 0) - (a.vote_count || 0)
      );
    }
    if (sortBy === 'latest') {
      return list.sort((a, b) => {
        const dateA = a.release_date || a.first_air_date || '';
        const dateB = b.release_date || b.first_air_date || '';
        return dateB.localeCompare(dateA);
      });
    }
    return list;
  }, [credits, activeTab, roleFilter, sortBy, watchedIds]);

  const handleLovePress = useCallback(async () => {
    if (!person) return;
    const newValue = !isLiked;
    setIsLiked(newValue);

    likedScale.value = withSequence(
      withSpring(1.2, { damping: 10, stiffness: 200 }),
      withSpring(1, { damping: 10, stiffness: 200 }),
    );

    try {
      toggleWatchlistGlobal({
        id: person.id,
        media_type: 'person',
        name: person.name,
        profile_path: person.profile_path || personImages.find(image => image.file_path)?.file_path || null,
        known_for_department: person.known_for_department,
        popularity: person.popularity,
      });
    } catch {
      setIsLiked(!newValue);
    }
  }, [isLiked, person, personImages, likedScale]);

  const animatedHeartStyle = useAnimatedStyle(() => ({
    transform: [{ scale: likedScale.value }],
  }));

  const handlePageShare = async () => {
    const currentImgPath = personImages[0]?.file_path || person?.profile_path;
    if (!currentImgPath) return;
    const imageUrl = getImageUrl(currentImgPath, 'original');
    try {
      await Share.share({
        message: `Check out ${person?.name}! Shared from Watcher app. ${imageUrl}`,
        url: imageUrl,
      });
    } catch {}
  };

  const copyName = async () => {
    if (!person) return;
    await Clipboard.setStringAsync(person.name);
    if (Platform.OS === 'android') ToastAndroid.show('Copied!', ToastAndroid.SHORT);
    else Alert.alert('Copied', person.name);
  };

  const INITIAL_CREDITS = 12;
  const [creditsLimit, setCreditsLimit] = useState(INITIAL_CREDITS);

  // Defer mounting remaining 80+ credits until after the screen slide animation settles
  useEffect(() => {
    setCreditsLimit(INITIAL_CREDITS);
    setActiveTab('all');
    setRoleFilter('all');
  }, [personId]);

  useEffect(() => {
    if (credits.length <= INITIAL_CREDITS) return;
    const cancelTransition = runAfterTransition(() => {
      setCreditsLimit(credits.length);
    }, 320);
    return () => cancelTransition();
  }, [credits.length]);

  const handleCreditPress = useCallback(
    (item: TMDBResult) => {
      warmPaletteForMedia(item);
      const mType = item.media_type || (item.first_air_date ? 'tv' : 'movie');
      router.push(`/movie/${item.id}?media_type=${mType}`);
    },
    [router]
  );

  // NOTE: useImagePalette must stay above the loading early-return — hooks may
  // never be conditionally skipped between renders.
  const heroImagePath = person?.profile_path || (personImages.length > 0 ? personImages[0].file_path : null);
  const heroImageUrl = heroImagePath ? getImageUrl(heroImagePath, 'w500') : null;
  const { palette, failed: paletteFailed } = useImagePalette(ambientTheming ? heroImageUrl : null);

  // Extraction still running: enter ambient mode early with the neutral backdrop
  // so the screen never paints the default theme first and switches afterwards.
  const palettePending = Boolean(ambientTheming && heroImageUrl && !palette && !paletteFailed);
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

  if (loading) {
    return (
      <View style={[styles.root, { backgroundColor: detailsBg }]}>
        <StatusBar translucent backgroundColor="transparent" barStyle={isAmbientActive || isDark ? "light-content" : "dark-content"} />
        <BlurTargetView ref={topBlurTarget} style={styles.fill} collapsable={false}>
          <CastDetailSkeleton />
        </BlurTargetView>
        <GradientBlur
          position="top"
          height={TOP_BAR_PADDING + 56}
          intensity={55}
          color={detailsBg}
          blurTarget={topBlurTarget}
          tint={isAmbientActive || isDark ? 'dark' : 'light'}
        />
        <View style={[styles.topBar, { paddingTop: TOP_BAR_PADDING }]}>
          <TouchableOpacity style={styles.glassBtn} onPress={() => router.back()} activeOpacity={0.7}>
            <Ionicons name="chevron-back" size={22} color="#fff" />
          </TouchableOpacity>
        </View>
      </View>
    );
  }

  if (error || !person) {
    return (
      <View style={[styles.errorScreen, { backgroundColor: colors.background }]}>
        <StatusBar translucent backgroundColor="transparent" barStyle={isDark ? 'light-content' : 'dark-content'} />
        <GradientBlur
          position="top"
          height={TOP_BAR_PADDING + 56}
          intensity={55}
          color={colors.background}
        />
        <View style={[styles.topBar, { paddingTop: TOP_BAR_PADDING }]}>
          <TouchableOpacity style={styles.glassBtn} onPress={() => router.back()} activeOpacity={0.7}>
            <Ionicons name="chevron-back" size={22} color="#fff" />
          </TouchableOpacity>
        </View>
        <Ionicons name="cloud-offline-outline" size={48} color={colors.textSecondary} />
        <Text style={[styles.errorTitle, { color: colors.text }]}>Profile unavailable</Text>
        <Text style={[styles.errorMessage, { color: colors.textSecondary }]}>
          {error || 'Could not load person details.'}
        </Text>
        <TouchableOpacity
          style={[styles.retryButton, { backgroundColor: ACCENT_COLOR }]}
          onPress={() => loadData(true)}
          activeOpacity={0.8}
        >
          <Ionicons name="refresh" size={16} color="#FFFFFF" />
          <Text style={[styles.retryButtonText, { color: '#FFFFFF' }]}>Retry</Text>
        </TouchableOpacity>
      </View>
    );
  }

  return (
    <View style={[styles.root, { backgroundColor: detailsBg }]}>
      <StatusBar translucent backgroundColor="transparent" barStyle={isAmbientActive || isDark ? "light-content" : "dark-content"} />

      {/* Hero + scrolling content are the blur source for the coloured status-bar edge */}
      <BlurTargetView ref={topBlurTarget} style={styles.fill} collapsable={false}>
        {/* Lightweight Static Hero Backdrop (Matched with Movie DetailPage) */}
        <View style={[styles.heroContainer, { height: HEADER_HEIGHT, backgroundColor: detailsBg }]} pointerEvents="none">
          {heroImageUrl ? (
            <Image
              source={{ uri: heroImageUrl }}
              style={StyleSheet.absoluteFill}
              contentFit="cover"
              cachePolicy="disk"
              priority="high"
              onLoad={() => {
                if (!palette && !paletteFailed && heroImageUrl) {
                  warmPalette(heroImageUrl);
                }
              }}
            />
          ) : (
            <MediaFallback
              variant="person"
              label={person.name}
              iconSize={52}
              isAmbientActive={isAmbientActive}
              style={StyleSheet.absoluteFill}
            />
          )}
          <LinearGradient
            colors={heroGradientColors}
            locations={[0, 0.45, 1]}
            style={StyleSheet.absoluteFill}
          />
        </View>

        <ScrollView
          ref={scrollRef}
          style={styles.fill}
          showsVerticalScrollIndicator={false}
          contentContainerStyle={{ paddingBottom: 60 }}
          onScroll={(e) => {
            const y = e.nativeEvent?.contentOffset?.y ?? 0;
            if (isRestoringScrollRef.current && y === 0) return;
            if (!isScreenFocusedRef.current && y === 0) return;
            scrollOffsetRef.current = y;
          }}
          scrollEventThrottle={16}
          onContentSizeChange={(_w, h) => {
            if (isRestoringScrollRef.current && scrollOffsetRef.current > 0 && h > scrollOffsetRef.current) {
              scrollRef.current?.scrollTo({ y: scrollOffsetRef.current, animated: false });
            }
          }}
        >
        <View style={{ height: HEADER_HEIGHT - 30 }} />

        <View style={[styles.cardTop, { backgroundColor: detailsBg }]}>
          {person.known_for_department ? (
            <Text style={[styles.heroEyebrow, { color: isAmbientActive ? 'rgba(255, 255, 255, 0.70)' : colors.textSecondary }]}>
              {person.known_for_department.toUpperCase()}
            </Text>
          ) : null}

          <View style={styles.titleRow}>
            <Text style={[styles.title, { color: isAmbientActive ? '#FFFFFF' : colors.text }]} numberOfLines={2}>
              {person.name}
            </Text>
            <TouchableOpacity activeOpacity={0.8} onPress={copyName} style={styles.copyBtn}>
              <Feather name="copy" size={16} color={isAmbientActive ? 'rgba(255, 255, 255, 0.70)' : colors.textSecondary} />
            </TouchableOpacity>
          </View>

          <View style={styles.metaRow}>
            {person.birthday ? <Text style={[styles.metaText, { color: isAmbientActive ? 'rgba(255, 255, 255, 0.70)' : colors.textSecondary }]}>Born {person.birthday.split('-')[0]}</Text> : null}
            {person.popularity ? (
              <>
                <Text style={[styles.metaDot, { color: isAmbientActive ? 'rgba(255, 255, 255, 0.45)' : colors.textSecondary }]}>·</Text>
                <Ionicons name="flame" size={11} color={C.gold} />
                <Text style={[styles.metaText, { color: isAmbientActive ? 'rgba(255, 255, 255, 0.70)' : colors.textSecondary, marginLeft: 4 }]}>{Math.round(person.popularity)} popularity</Text>
              </>
            ) : null}
          </View>

          {person.place_of_birth ? (
            <View style={styles.birthplaceRow}>
              <Ionicons name="location-outline" size={13} color={isAmbientActive ? 'rgba(255, 255, 255, 0.60)' : colors.textSecondary} />
              <Text style={[styles.birthplaceText, { color: isAmbientActive ? 'rgba(255, 255, 255, 0.70)' : colors.textSecondary }]} numberOfLines={1}>
                {person.place_of_birth}
              </Text>
            </View>
          ) : null}

          <TouchableOpacity
            style={[
              styles.playBtn,
              {
                backgroundColor: isAmbientActive
                  ? (isDark ? 'rgba(255, 255, 255, 0.92)' : '#111827')
                  : useMaterialYou
                  ? colors.primary
                  : isDark
                  ? '#FFFFFF'
                  : (colors.surfaceVariant || '#E5E7EB'),
              },
              isAmbientActive ? { elevation: 0, shadowOpacity: 0 } : null,
            ]}
            onPress={handleLovePress}
            activeOpacity={0.9}
          >
            <Ionicons
              name={isLiked ? 'heart' : 'heart-outline'}
              size={20}
              color={
                isAmbientActive
                  ? (isLiked ? '#E50914' : (isDark ? '#000000' : '#FFFFFF'))
                  : useMaterialYou
                  ? colors.onPrimary
                  : isLiked
                  ? '#E50914'
                  : isDark
                  ? '#000000'
                  : colors.text
              }
            />
            <Text
              style={[
                styles.playBtnText,
                {
                  color: isAmbientActive
                    ? (isDark ? '#000000' : '#FFFFFF')
                    : useMaterialYou
                    ? colors.onPrimary
                    : isDark
                    ? '#000000'
                    : colors.text,
                },
              ]}
            >
              {isLiked ? 'Favorited' : 'Add to Favorites'}
            </Text>
          </TouchableOpacity>

          <View style={styles.actionRow}>
            <TouchableOpacity
              activeOpacity={0.8}
              style={[
                styles.actionBtn,
                {
                  backgroundColor: isAmbientActive ? 'rgba(255, 255, 255, 0.08)' : colors.surfaceContainer,
                  borderColor: isAmbientActive ? 'transparent' : colors.border,
                },
                isAmbientActive ? { elevation: 0, shadowOpacity: 0 } : null,
              ]}
              onPress={handlePageShare}
            >
              <Feather name="share-2" size={17} color={isAmbientActive ? 'rgba(255, 255, 255, 0.75)' : colors.textSecondary} />
              <Text style={[styles.actionBtnText, { color: isAmbientActive ? '#FFFFFF' : colors.text }]}>Share</Text>
            </TouchableOpacity>
            {personImages.length > 0 && (
              <TouchableOpacity
                activeOpacity={0.8}
                style={[
                  styles.actionBtn,
                  {
                    backgroundColor: isAmbientActive ? 'rgba(255, 255, 255, 0.08)' : colors.surfaceContainer,
                    borderColor: isAmbientActive ? 'transparent' : colors.border,
                  },
                  isAmbientActive ? { elevation: 0, shadowOpacity: 0 } : null,
                ]}
                onPress={() => {
                  setGalleryVisible(true);
                }}
              >
                <Ionicons name="images-outline" size={18} color={isAmbientActive ? 'rgba(255, 255, 255, 0.75)' : colors.textSecondary} />
                <Text style={[styles.actionBtnText, { color: isAmbientActive ? '#FFFFFF' : colors.text }]}>Gallery</Text>
              </TouchableOpacity>
            )}
          </View>

          <View style={styles.section}>
            <Text style={[styles.sectionTitle, { color: isAmbientActive ? '#FFFFFF' : colors.text }]}>Biography</Text>
            <Text style={[styles.overviewText, { color: isAmbientActive ? 'rgba(255, 255, 255, 0.88)' : colors.text }]} numberOfLines={isBioExpanded ? undefined : 5}>
              {person.biography || 'No biography available for this person.'}
            </Text>
            {person.biography && person.biography.length > 220 && (
              <TouchableOpacity activeOpacity={0.8} onPress={() => setIsBioExpanded(!isBioExpanded)}>
                <Text style={[styles.readMore, { color: isAmbientActive ? '#FFFFFF' : ACCENT_COLOR }]}>{isBioExpanded ? 'Less' : 'Read more'}</Text>
              </TouchableOpacity>
            )}
          </View>

          {/* Centered Media Type Filter Pill Container (All, Movies, Shows) - concentric & zero clipping */}
          <View style={styles.mediaTypeTabsWrapper}>
            <View
              style={[
                styles.mediaTypeTabsContainer,
                {
                  backgroundColor: isAmbientActive ? 'rgba(0, 0, 0, 0.35)' : colors.surfaceContainer,
                  borderColor: isAmbientActive ? 'rgba(255, 255, 255, 0.16)' : colors.border,
                },
              ]}
            >
              <TouchableOpacity
                activeOpacity={0.8}
                onPress={() => {
                  Haptics.impactAsync(Haptics.ImpactFeedbackStyle.Light).catch(() => {});
                  setActiveTab('all');
                }}
                style={[
                  styles.mediaTypeTab,
                  { paddingHorizontal: isNarrow ? 9 : isMedium ? 12 : 14 },
                  activeTab === 'all' && [styles.mediaTypeTabActive, { backgroundColor: ACCENT_COLOR }],
                ]}
              >
                <Text
                  style={[
                    styles.mediaTypeTabText,
                    {
                      fontSize: isNarrow ? 11.5 : 12.5,
                      color: activeTab === 'all' ? '#ffffff' : (isAmbientActive ? 'rgba(255, 255, 255, 0.70)' : (isDark ? '#E4E4E7' : '#4B5563')),
                      fontWeight: activeTab === 'all' ? '700' : '600',
                    },
                  ]}
                  numberOfLines={1}
                >
                  All ({roleScopedCredits.length})
                </Text>
              </TouchableOpacity>

              <TouchableOpacity
                activeOpacity={0.8}
                onPress={() => {
                  Haptics.impactAsync(Haptics.ImpactFeedbackStyle.Light).catch(() => {});
                  setActiveTab('movie');
                }}
                style={[
                  styles.mediaTypeTab,
                  { paddingHorizontal: isNarrow ? 9 : isMedium ? 12 : 14 },
                  activeTab === 'movie' && [styles.mediaTypeTabActive, { backgroundColor: ACCENT_COLOR }],
                ]}
              >
                <Ionicons
                  name="film-outline"
                  size={isNarrow ? 12 : 13.5}
                  color={activeTab === 'movie' ? '#ffffff' : (isDark ? '#E4E4E7' : '#4B5563')}
                  style={{ marginRight: 4 }}
                />
                <Text
                  style={[
                    styles.mediaTypeTabText,
                    {
                      fontSize: isNarrow ? 11.5 : 12.5,
                      color: activeTab === 'movie' ? '#ffffff' : (isAmbientActive ? 'rgba(255, 255, 255, 0.70)' : (isDark ? '#E4E4E7' : '#4B5563')),
                      fontWeight: activeTab === 'movie' ? '700' : '600',
                    },
                  ]}
                  numberOfLines={1}
                >
                  Movies ({movieCount})
                </Text>
              </TouchableOpacity>

              <TouchableOpacity
                activeOpacity={0.8}
                onPress={() => {
                  Haptics.impactAsync(Haptics.ImpactFeedbackStyle.Light).catch(() => {});
                  setActiveTab('tv');
                }}
                style={[
                  styles.mediaTypeTab,
                  { paddingHorizontal: isNarrow ? 9 : isMedium ? 12 : 14 },
                  activeTab === 'tv' && [styles.mediaTypeTabActive, { backgroundColor: ACCENT_COLOR }],
                ]}
              >
                <Ionicons
                  name="tv-outline"
                  size={isNarrow ? 12 : 13.5}
                  color={activeTab === 'tv' ? '#ffffff' : (isDark ? '#E4E4E7' : '#4B5563')}
                  style={{ marginRight: 4 }}
                />
                <Text
                  style={[
                    styles.mediaTypeTabText,
                    {
                      fontSize: isNarrow ? 11.5 : 12.5,
                      color: activeTab === 'tv' ? '#ffffff' : (isAmbientActive ? 'rgba(255, 255, 255, 0.70)' : (isDark ? '#E4E4E7' : '#4B5563')),
                      fontWeight: activeTab === 'tv' ? '700' : '600',
                    },
                  ]}
                  numberOfLines={1}
                >
                  Shows ({tvCount})
                </Text>
              </TouchableOpacity>
            </View>
          </View>

          {roleFilterTabs.length > 0 && (
            <ScrollView
              horizontal
              showsHorizontalScrollIndicator={false}
              style={styles.roleTabsScroll}
              contentContainerStyle={styles.roleTabsContent}
            >
              {roleFilterTabs.map((tab) => {
                const isActive = roleFilter === tab.key;
                return (
                  <TouchableOpacity
                    key={tab.key}
                    activeOpacity={0.8}
                    onPress={() => {
                      Haptics.impactAsync(Haptics.ImpactFeedbackStyle.Light).catch(() => {});
                      setRoleFilter(tab.key);
                    }}
                    style={[
                      styles.rolePill,
                      {
                        backgroundColor: isActive
                          ? ACCENT_COLOR
                          : (isAmbientActive ? 'rgba(255, 255, 255, 0.10)' : colors.surfaceContainer),
                        borderColor: isActive
                          ? ACCENT_COLOR
                          : (isAmbientActive ? 'rgba(255, 255, 255, 0.16)' : colors.border),
                      },
                    ]}
                  >
                    <Text
                      style={[
                        styles.rolePillText,
                        {
                          color: isActive
                            ? '#FFFFFF'
                            : (isAmbientActive ? 'rgba(255, 255, 255, 0.85)' : (isDark ? '#E4E4E7' : '#374151')),
                          fontWeight: isActive ? '700' : '600',
                        },
                      ]}
                    >
                      {tab.label} ({tab.count})
                    </Text>
                  </TouchableOpacity>
                );
              })}
            </ScrollView>
          )}

          <View style={[styles.filmographyTitleGroup, { marginBottom: 12 }]}>
            <Text style={[styles.sectionHeaderTitle, { fontSize: headerTitleSize, color: isAmbientActive ? '#FFFFFF' : colors.text }]}>Filmography</Text>
              <View style={[styles.countBadge, { backgroundColor: isAmbientActive ? 'rgba(255, 255, 255, 0.14)' : colors.surfaceContainerHigh }]}>
                <Text style={[styles.countBadgeText, { color: isAmbientActive ? '#FFFFFF' : colors.text }]}>{sortedCredits.length}</Text>
              </View>
          </View>

          <View style={styles.section}>
            {/* Filmography Header & Responsive Non-Scrollable Sort Row */}
            <View style={styles.sectionHeaderRow}>
              <View style={[styles.sortPillsRow, { gap: pillGap }]}>
                <TouchableOpacity
                  activeOpacity={0.8}
                  onPress={() => {
                    Haptics.impactAsync(Haptics.ImpactFeedbackStyle.Light).catch(() => {});
                    setSortBy('popular');
                  }}
                  style={[
                    styles.sortPill,
                    {
                      paddingHorizontal: pillPaddingH,
                      paddingVertical: pillPaddingV,
                      backgroundColor: sortBy === 'popular'
                        ? (isDark ? '#FFFFFF' : '#111827')
                        : (isAmbientActive ? 'rgba(255, 255, 255, 0.10)' : colors.surfaceContainer),
                      borderColor: sortBy === 'popular'
                        ? (isDark ? '#FFFFFF' : '#111827')
                        : (isAmbientActive ? 'rgba(255, 255, 255, 0.16)' : colors.border),
                    },
                  ]}
                >
                  <Text
                    style={[
                      styles.sortPillText,
                      {
                        fontSize: pillFontSize,
                        color: sortBy === 'popular'
                          ? (isDark ? '#000000' : '#FFFFFF')
                          : (isAmbientActive ? 'rgba(255, 255, 255, 0.80)' : (isDark ? '#E4E4E7' : '#374151')),
                        fontWeight: sortBy === 'popular' ? '700' : '600',
                      },
                    ]}
                  >
                    Popular
                  </Text>
                </TouchableOpacity>

                <TouchableOpacity
                  activeOpacity={0.8}
                  onPress={() => {
                    Haptics.impactAsync(Haptics.ImpactFeedbackStyle.Light).catch(() => {});
                    setSortBy('rating');
                  }}
                  style={[
                    styles.sortPill,
                    {
                      paddingHorizontal: pillPaddingH,
                      paddingVertical: pillPaddingV,
                      backgroundColor: sortBy === 'rating'
                        ? (isDark ? '#FFFFFF' : '#111827')
                        : (isAmbientActive ? 'rgba(255, 255, 255, 0.10)' : colors.surfaceContainer),
                      borderColor: sortBy === 'rating'
                        ? (isDark ? '#FFFFFF' : '#111827')
                        : (isAmbientActive ? 'rgba(255, 255, 255, 0.16)' : colors.border),
                    },
                  ]}
                >
                  <Text
                    style={[
                      styles.sortPillText,
                      {
                        fontSize: pillFontSize,
                        color: sortBy === 'rating'
                          ? (isDark ? '#000000' : '#FFFFFF')
                          : (isAmbientActive ? 'rgba(255, 255, 255, 0.80)' : (isDark ? '#E4E4E7' : '#374151')),
                        fontWeight: sortBy === 'rating' ? '700' : '600',
                      },
                    ]}
                  >
                    Top Rated
                  </Text>
                </TouchableOpacity>

                <TouchableOpacity
                  activeOpacity={0.8}
                  onPress={() => {
                    Haptics.impactAsync(Haptics.ImpactFeedbackStyle.Light).catch(() => {});
                    setSortBy('latest');
                  }}
                  style={[
                    styles.sortPill,
                    {
                      paddingHorizontal: pillPaddingH,
                      paddingVertical: pillPaddingV,
                      backgroundColor: sortBy === 'latest'
                        ? (isDark ? '#FFFFFF' : '#111827')
                        : (isAmbientActive ? 'rgba(255, 255, 255, 0.10)' : colors.surfaceContainer),
                      borderColor: sortBy === 'latest'
                        ? (isDark ? '#FFFFFF' : '#111827')
                        : (isAmbientActive ? 'rgba(255, 255, 255, 0.16)' : colors.border),
                    },
                  ]}
                >
                  <Text
                    style={[
                      styles.sortPillText,
                      {
                        fontSize: pillFontSize,
                        color: sortBy === 'latest'
                          ? (isDark ? '#000000' : '#FFFFFF')
                          : (isAmbientActive ? 'rgba(255, 255, 255, 0.80)' : (isDark ? '#E4E4E7' : '#374151')),
                        fontWeight: sortBy === 'latest' ? '700' : '600',
                      },
                    ]}
                  >
                    Latest
                  </Text>
                </TouchableOpacity>

                <TouchableOpacity
                  activeOpacity={0.8}
                  onPress={() => {
                    Haptics.impactAsync(Haptics.ImpactFeedbackStyle.Light).catch(() => {});
                    setSortBy('watched');
                  }}
                  style={[
                    styles.sortPill,
                    {
                      paddingHorizontal: pillPaddingH,
                      paddingVertical: pillPaddingV,
                      backgroundColor: sortBy === 'watched'
                        ? (isDark ? '#FFFFFF' : '#111827')
                        : (isAmbientActive ? 'rgba(255, 255, 255, 0.10)' : colors.surfaceContainer),
                      borderColor: sortBy === 'watched'
                        ? (isDark ? '#FFFFFF' : '#111827')
                        : (isAmbientActive ? 'rgba(255, 255, 255, 0.16)' : colors.border),
                    },
                  ]}
                >
                  <Text
                    style={[
                      styles.sortPillText,
                      {
                        fontSize: pillFontSize,
                        color: sortBy === 'watched'
                          ? (isDark ? '#000000' : '#FFFFFF')
                          : (isAmbientActive ? 'rgba(255, 255, 255, 0.80)' : (isDark ? '#E4E4E7' : '#374151')),
                        fontWeight: sortBy === 'watched' ? '700' : '600',
                      },
                    ]}
                  >
                    {isNarrow ? 'Watched' : (watchedCount > 0 && width < 390 ? `Watched•${watchedCount}` : (watchedCount > 0 ? `Watched (${watchedCount})` : 'Watched'))}
                  </Text>
                </TouchableOpacity>
              </View>
            </View>

            {sortedCredits.length === 0 ? (
              <View style={[styles.emptyWatchedContainer, { backgroundColor: isAmbientActive ? 'rgba(255, 255, 255, 0.05)' : colors.surfaceContainer, borderColor: isAmbientActive ? 'rgba(255, 255, 255, 0.08)' : colors.border }]}>
                <Ionicons name="checkmark-circle-outline" size={34} color={colors.textSecondary} />
                <Text style={[styles.emptyWatchedText, { color: colors.textSecondary }]}>
                  {sortBy === 'watched'
                    ? `You haven't logged any watched titles featuring ${person?.name || 'this artist'} yet.`
                    : 'No titles found in this category.'}
                </Text>
              </View>
            ) : (
              <View style={{ flexDirection: 'row', flexWrap: 'wrap' }}>
                {sortedCredits.slice(0, creditsLimit).map((item, index) => (
                  <CreditCard
                    key={`${item.media_type}-${item.id}-${index}`}
                    item={item}
                    index={index}
                    cardWidth={CARD_WIDTH}
                    cardGap={CARD_GAP}
                    isAmbientActive={isAmbientActive}
                    onPress={handleCreditPress}
                  />
                ))}
              </View>
            )}
          </View>
        </View>
      </ScrollView>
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

      {/* Top Bar HUD */}
      <View style={[styles.topBar, { paddingTop: TOP_BAR_PADDING }]}>
        <TouchableOpacity activeOpacity={0.8} onPress={() => router.back()} style={styles.glassBtn}>
          <Ionicons name="chevron-back" size={22} color="#FFF" />
        </TouchableOpacity>
      </View>

      {person && (
        <GalleryModal
          visible={galleryVisible}
          onClose={() => setGalleryVisible(false)}
          personImages={personImages}
          person={person}
        />
      )}
    </View>
  );
}

const GalleryModal = React.memo(({
  visible,
  onClose,
  personImages,
  person
}: {
  visible: boolean;
  onClose: () => void;
  personImages: TMDBImage[];
  person: TMDBPerson;
}) => {
  const { width, height } = useWindowDimensions();
  const [currentImageIndex, setCurrentImageIndex] = useState(0);

  const mainGalleryRef = useRef<FlatList>(null);
  const thumbnailGalleryRef = useRef<FlatList>(null);

  useEffect(() => {
    if (visible) setCurrentImageIndex(0);
  }, [visible]);

  const imagesToRender =
    personImages.length > 0
      ? personImages
      : person?.profile_path
      ? [{ file_path: person.profile_path, aspect_ratio: 1, height: 0, width: 0 }]
      : [];

  const handleGalleryShare = async () => {
    const currentImgPath = imagesToRender[currentImageIndex]?.file_path || person?.profile_path;
    if (!currentImgPath) return;
    const imageUrl = getImageUrl(currentImgPath, 'original');
    try {
      await Share.share({
        message: `Check out ${person?.name}! Shared from Watcher app. ${imageUrl}`,
        url: imageUrl,
      });
    } catch {}
  };

  if (!visible) return null;

  return (
    <Modal
      visible={visible}
      transparent
      onRequestClose={onClose}
      animationType="fade"
      statusBarTranslucent
    >
      <View style={[styles.modalContainer, { width, height }]}>
        <StatusBar hidden />

        <View style={styles.modalHeader}>
          <TouchableOpacity activeOpacity={0.95} style={styles.glassBtn} onPress={onClose}>
            <Ionicons name="close" size={22} color={C.white} />
          </TouchableOpacity>

          <Text style={styles.galleryCounter}>
            {currentImageIndex + 1} / {imagesToRender.length}
          </Text>

          <TouchableOpacity activeOpacity={0.95} style={styles.glassBtn} onPress={handleGalleryShare}>
            <Ionicons name="share-outline" size={19} color={C.white} />
          </TouchableOpacity>
        </View>

        <View style={{ flex: 1, justifyContent: 'center' }}>
          <FlatList
            ref={mainGalleryRef}
            data={imagesToRender}
            horizontal
            pagingEnabled
            initialScrollIndex={0}
            getItemLayout={(_, index) => ({ length: width, offset: width * index, index })}
            showsHorizontalScrollIndicator={false}
            keyExtractor={(_, index) => `modal-main-${index}`}
            windowSize={3}
            maxToRenderPerBatch={2}
            initialNumToRender={1}
            onMomentumScrollEnd={(ev) => {
              const newIndex = Math.round(ev.nativeEvent.contentOffset.x / width);
              setCurrentImageIndex(newIndex);
              thumbnailGalleryRef.current?.scrollToIndex({ index: newIndex, animated: true, viewPosition: 0.5 });
            }}
            renderItem={({ item }) => (
              <View style={{ width, height, justifyContent: 'center', alignItems: 'center' }}>
                <Image
                  source={{ uri: getImageUrl(item.file_path, 'original') }}
                  style={{ width: width * 0.9, height: (width * 0.9) * (4 / 3), borderRadius: 16 }}
                  contentFit="cover"
                  cachePolicy="disk"
                />
              </View>
            )}
          />
        </View>

        {imagesToRender.length > 1 && (
          <View style={styles.thumbnailStripContainer}>
            <FlatList
              ref={thumbnailGalleryRef}
              data={imagesToRender}
              horizontal
              showsHorizontalScrollIndicator={false}
              keyExtractor={(_, index) => `modal-thumb-${index}`}
              contentContainerStyle={{ paddingHorizontal: 20 }}
              renderItem={({ item, index }) => (
                <TouchableOpacity activeOpacity={0.95}
                  onPress={() => {
                    setCurrentImageIndex(index);
                    mainGalleryRef.current?.scrollToIndex({ index, animated: true });
                  }}
                  style={[styles.thumbnailWrapper, currentImageIndex === index && styles.thumbnailActive]}
                >
                  <Image source={{ uri: getImageUrl(item.file_path, 'w154') }} style={styles.thumbnailImage} cachePolicy="disk" />
                </TouchableOpacity>
              )}
            />
          </View>
        )}
      </View>
    </Modal>
  );
});

const styles = StyleSheet.create({
  root: { flex: 1, backgroundColor: C.bg },
  fill: { flex: 1 },
  loadingContainer: { flex: 1, justifyContent: 'center', alignItems: 'center', backgroundColor: C.bg },

  heroContainer: {
    position: 'absolute',
    top: 0,
    left: 0,
    right: 0,
    overflow: 'hidden',
    backgroundColor: '#000',
  },

  topBar: {
    position: 'absolute',
    top: 0,
    left: 0,
    right: 0,
    flexDirection: 'row',
    justifyContent: 'space-between',
    paddingHorizontal: 16,
    zIndex: 100,
  },
  glassBtn: {
    width: 38,
    height: 38,
    borderRadius: 19,
    backgroundColor: 'rgba(0,0,0,0.5)',
    justifyContent: 'center',
    alignItems: 'center',
  },

  heroEyebrow: { color: C.mutedSoft, fontSize: 11, letterSpacing: 2, fontWeight: '700', marginBottom: 8 },

  cardTop: {
    backgroundColor: C.bg,
    borderTopLeftRadius: 32,
    borderTopRightRadius: 32,
    paddingHorizontal: 20,
    paddingTop: 24,
  },

  titleRow: {
    flexDirection: 'row',
    alignItems: 'flex-start',
    justifyContent: 'space-between',
    marginBottom: 10,
    gap: 8,
  },
  title: {
    flex: 1,
    fontSize: 26,
    fontWeight: '800',
    color: C.white,
    lineHeight: 32,
    letterSpacing: -0.4,
  },
  copyBtn: { padding: 6, marginTop: 4 },

  metaRow: { flexDirection: 'row', flexWrap: 'wrap', alignItems: 'center', gap: 4, marginBottom: 8 },
  metaText: { color: C.mutedSoft, fontSize: 12.5, fontWeight: '500' },
  metaDot: { color: C.muted, fontSize: 12, marginHorizontal: 4 },

  birthplaceRow: { flexDirection: 'row', alignItems: 'center', gap: 4, marginBottom: 18 },
  birthplaceText: { color: C.mutedSoft, fontSize: 12.5, fontWeight: '500' },

  playBtn: {
    backgroundColor: C.white,
    borderRadius: 16,
    height: 54,
    flexDirection: 'row',
    alignItems: 'center',
    justifyContent: 'center',
    gap: 10,
    marginBottom: 10,
  },
  playBtnText: { color: '#000', fontSize: 15, fontWeight: '700', letterSpacing: 0.2 },

  actionRow: { flexDirection: 'row', gap: 8, marginBottom: 28 },
  actionBtn: {
    flex: 1,
    alignItems: 'center',
    justifyContent: 'center',
    gap: 5,
    paddingVertical: 12,
    borderRadius: 14,
    borderWidth: 1,
    borderColor: C.border,
    backgroundColor: C.surface,
  },
  actionBtnText: { color: C.mutedSoft, fontSize: 11, fontWeight: '600' },

  section: { marginBottom: 28 },
  sectionHeaderRow: {
    flexDirection: 'row',
    alignItems: 'center',
    justifyContent: 'space-between',
    marginBottom: 16,
    width: '100%',
  },
  sectionHeaderTitle: {
    fontSize: 15,
    color: C.white,
    fontWeight: '700',
    letterSpacing: -0.2,
  },
  sectionTitle: {
    fontSize: 15,
    color: C.white,
    fontWeight: '700',
    letterSpacing: -0.2,
    marginBottom: 14,
  },
  countBadge: {
    backgroundColor: C.surface2,
    borderRadius: 10,
    paddingHorizontal: 7,
    paddingVertical: 2,
  },
  countBadgeText: {
    color: C.mutedSoft,
    fontSize: 11,
    fontWeight: '700',
  },
  mediaTypeTabsWrapper: {
    alignItems: 'center',
    justifyContent: 'center',
    marginBottom: 16,
  },
  roleTabsScroll: {
    marginBottom: 14,
  },
  roleTabsContent: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: 8,
    paddingHorizontal: 2,
  },
  rolePill: {
    paddingHorizontal: 12,
    paddingVertical: 6,
    borderRadius: 18,
    borderWidth: 1,
  },
  rolePillText: {
    fontSize: 12,
  },
  mediaTypeTabsContainer: {
    flexDirection: 'row',
    alignItems: 'center',
    padding: 3.5,
    borderRadius: 22,
    borderWidth: 1,
    overflow: 'hidden',
  },
  mediaTypeTab: {
    flexDirection: 'row',
    alignItems: 'center',
    justifyContent: 'center',
    paddingVertical: 5.5,
    borderRadius: 18.5,
  },
  mediaTypeTabActive: {
    shadowColor: '#000',
    shadowOffset: { width: 0, height: 1 },
    shadowOpacity: 0.15,
    shadowRadius: 2,
    elevation: 0,
  },
  mediaTypeTabText: {
    fontWeight: '600',
  },
  filmographyTitleGroup: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: 5,
    flexShrink: 0,
  },
  sortPillsRow: {
    flexDirection: 'row',
    alignItems: 'center',
    flexShrink: 1,
    justifyContent: 'flex-end',
  },
  sortPill: {
    alignItems: 'center',
    justifyContent: 'center',
    borderRadius: 10,
    borderWidth: 1,
  },
  sortPillText: {
    fontWeight: '600',
  },
  sortPillTextActive: {
    fontWeight: '700',
  },
  emptyWatchedContainer: {
    width: '100%',
    paddingVertical: 36,
    paddingHorizontal: 20,
    borderRadius: 16,
    borderWidth: 1,
    alignItems: 'center',
    justifyContent: 'center',
    gap: 10,
    marginTop: 8,
  },
  emptyWatchedText: {
    fontSize: 13,
    lineHeight: 18,
    textAlign: 'center',
  },

  overviewText: { color: C.text, fontSize: 14.5, lineHeight: 23 },
  readMore: { color: C.white, fontWeight: '700', marginTop: 8, fontSize: 13 },

  creditCard: { marginBottom: 18 },
  creditImageShadow: {
    borderRadius: 12,
    ...shadows.md,
  },
  creditImage: { borderRadius: 12, overflow: 'hidden' },
  ratingBadge: {
    position: 'absolute',
    top: 6,
    right: 6,
    backgroundColor: 'rgba(0,0,0,0.75)',
    paddingHorizontal: 6,
    paddingVertical: 3,
    borderRadius: 6,
    flexDirection: 'row',
    alignItems: 'center',
    gap: 3,
  },
  ratingText: { color: C.white, fontSize: 10, fontWeight: '700' },
  creditTitle: { color: C.white, fontSize: 12, fontWeight: '600', marginTop: 8, lineHeight: 16 },
  creditCharacter: { color: C.muted, fontSize: 11, fontWeight: '400', marginTop: 2 },

  modalContainer: { backgroundColor: C.bg },
  modalHeader: {
    position: 'absolute',
    top: 40,
    left: 16,
    right: 16,
    flexDirection: 'row',
    justifyContent: 'space-between',
    alignItems: 'center',
    zIndex: 100,
  },
  galleryCounter: { color: C.white, fontSize: 14, fontWeight: '600' },
  thumbnailStripContainer: { position: 'absolute', bottom: 40, height: 80, width: '100%' },
  thumbnailWrapper: { marginRight: 10, borderWidth: 2, borderColor: 'transparent', borderRadius: 8, overflow: 'hidden' },
  thumbnailActive: { borderColor: C.gold },
  thumbnailImage: { width: 50, height: 75, backgroundColor: C.surface2 },
  errorScreen: {
    flex: 1,
    justifyContent: 'center',
    alignItems: 'center',
    paddingHorizontal: 32,
    gap: 10,
  },
  errorTitle: {
    fontSize: 19,
    fontWeight: '700',
    textAlign: 'center',
    marginTop: 6,
  },
  errorMessage: {
    fontSize: 14,
    textAlign: 'center',
    lineHeight: 20,
    marginBottom: 8,
  },
  retryButton: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: 8,
    paddingHorizontal: 22,
    paddingVertical: 11,
    borderRadius: 24,
  },
  retryButtonText: {
    fontSize: 15,
    fontWeight: '700',
  },
});
