import React, { memo, useCallback, useEffect, useRef } from 'react';
import {
  View,
  ScrollView,
  TouchableOpacity,
  Text,
  StyleSheet,
  Platform,
  useWindowDimensions,
  NativeSyntheticEvent,
  NativeScrollEvent,
  LayoutChangeEvent,
} from 'react-native';
import Animated, {
  useSharedValue,
  useAnimatedStyle,
  withSpring,
} from 'react-native-reanimated';
import * as Haptics from 'expo-haptics';
import { Ionicons } from '@expo/vector-icons';
import { GENRE_DATA, HORIZONTAL_MARGIN, GenreItem } from './ExploreConstants';
import { useAppTheme, shadows, getActiveGlowShadow } from '../../theme';

interface GenreFilterProps {
  selectedGenre: number;
  onSelectGenre: (id: number) => void;
}

interface GenreChipItemProps {
  item: GenreItem;
  isSelected: boolean;
  onPress: () => void;
  onLayout: (e: LayoutChangeEvent) => void;
}

const GenreChipItem = memo(({ item, isSelected, onPress, onLayout }: GenreChipItemProps) => {
  const { colors, isDark } = useAppTheme();
  const scale = useSharedValue(isSelected ? 1.04 : 1.0);

  useEffect(() => {
    scale.value = withSpring(isSelected ? 1.04 : 1.0, {
      damping: 15,
      stiffness: 220,
    });
  }, [isSelected, scale]);

  const animatedStyle = useAnimatedStyle(() => ({
    transform: [{ scale: scale.value }],
  }));

  const handlePressIn = () => {
    scale.value = withSpring(0.93, { damping: 15, stiffness: 350 });
  };

  const handlePressOut = () => {
    scale.value = withSpring(isSelected ? 1.04 : 1.0, { damping: 15, stiffness: 220 });
  };

  return (
    <Animated.View style={animatedStyle} onLayout={onLayout}>
      <TouchableOpacity
        activeOpacity={0.85}
        onPress={onPress}
        onPressIn={handlePressIn}
        onPressOut={handlePressOut}
        style={[
          styles.genreChip,
          isSelected
            ? [
                styles.genreChipActive,
                { backgroundColor: colors.primary },
                getActiveGlowShadow(colors.primary),
              ]
            : [
                shadows.sm,
                {
                  backgroundColor: colors.surfaceContainer,
                  borderColor: isDark ? colors.outlineVariant : 'rgba(0, 0, 0, 0.08)',
                },
              ],
        ]}
      >
        {item.icon ? (
          <Ionicons
            name={item.icon}
            size={16}
            color={isSelected ? colors.onPrimary : (isDark ? '#D1D5DB' : colors.textSecondary)}
            style={styles.genreChipIcon}
          />
        ) : null}
        <Text
          style={[
            styles.genreChipText,
            { color: isSelected ? colors.onPrimary : colors.text },
            isSelected && styles.genreChipTextActive,
          ]}
        >
          {item.name}
        </Text>
      </TouchableOpacity>
    </Animated.View>
  );
});

// Module-level persistence prevents scroll reset during list header rebuilds or tab switches
let persistentScrollX = 0;
const persistentLayouts: Record<number, { x: number; width: number }> = {};

const GenreFilter = memo(({ selectedGenre, onSelectGenre }: GenreFilterProps) => {
  const { colors } = useAppTheme();
  const { width: windowWidth } = useWindowDimensions();
  const scrollRef = useRef<any>(null);
  const scrollXRef = useRef(persistentScrollX);
  const isInitialCenteringDone = useRef(false);

  const scrollByStep = useCallback((direction: -1 | 1) => {
    const nextX = Math.max(0, scrollXRef.current + direction * 240);
    scrollRef.current?.scrollTo({ x: nextX, animated: true });
    scrollXRef.current = nextX;
    persistentScrollX = nextX;
  }, []);

  const centerChip = useCallback(
    (genreId: number, animated: boolean = true) => {
      const layout = persistentLayouts[genreId];
      if (layout && scrollRef.current) {
        const targetX = Math.max(0, layout.x - windowWidth / 2 + layout.width / 2);
        scrollRef.current.scrollTo({ x: targetX, animated });
        persistentScrollX = targetX;
      }
    },
    [windowWidth]
  );

  // Magnetically center whenever selectedGenre changes
  useEffect(() => {
    centerChip(selectedGenre, true);
  }, [selectedGenre, centerChip]);

  // Restore persistent scroll offset on mount
  useEffect(() => {
    if (persistentScrollX > 0 && scrollRef.current) {
      scrollRef.current.scrollTo({ x: persistentScrollX, animated: false });
    }
  }, []);

  const handleChipLayout = useCallback(
    (id: number, event: LayoutChangeEvent) => {
      const { x, width } = event.nativeEvent.layout;
      persistentLayouts[id] = { x, width };

      // Snap-center active chip on initial measurement without jumping
      if (id === selectedGenre && !isInitialCenteringDone.current) {
        isInitialCenteringDone.current = true;
        const targetX = Math.max(0, x - windowWidth / 2 + width / 2);
        scrollRef.current?.scrollTo({ x: targetX, animated: false });
        persistentScrollX = targetX;
      }
    },
    [selectedGenre, windowWidth]
  );

  const handleSelect = useCallback(
    (id: number) => {
      Haptics.impactAsync(Haptics.ImpactFeedbackStyle.Light).catch(() => {});
      onSelectGenre(id);
      centerChip(id, true);
    },
    [onSelectGenre, centerChip]
  );

  const handleScroll = (event: NativeSyntheticEvent<NativeScrollEvent>) => {
    const x = event.nativeEvent.contentOffset.x;
    scrollXRef.current = x;
    persistentScrollX = x;
  };

  return (
    <View style={[styles.genreFilterContainer, Platform.OS === 'web' && styles.genreFilterWebRow]}>
      {Platform.OS === 'web' && (
        <TouchableOpacity
          activeOpacity={0.75}
          onPress={() => scrollByStep(-1)}
          accessibilityLabel="Scroll genres left"
          style={[styles.webArrowBtn, { backgroundColor: colors.surfaceContainer, borderColor: colors.border }]}
        >
          <Ionicons name="chevron-back" size={16} color={colors.text} />
        </TouchableOpacity>
      )}
      <ScrollView
        ref={scrollRef}
        horizontal
        showsHorizontalScrollIndicator={false}
        style={Platform.OS === 'web' ? styles.webScrollFlex : undefined}
        contentContainerStyle={styles.genreFilterContent}
        onScroll={handleScroll}
        scrollEventThrottle={32}
        decelerationRate="normal"
      >
        {GENRE_DATA.map((item) => (
          <GenreChipItem
            key={`genre-${item.id}`}
            item={item}
            isSelected={selectedGenre === item.id}
            onPress={() => handleSelect(item.id)}
            onLayout={(e) => handleChipLayout(item.id, e)}
          />
        ))}
      </ScrollView>
      {Platform.OS === 'web' && (
        <TouchableOpacity
          activeOpacity={0.75}
          onPress={() => scrollByStep(1)}
          accessibilityLabel="Scroll genres right"
          style={[styles.webArrowBtn, { backgroundColor: colors.surfaceContainer, borderColor: colors.border }]}
        >
          <Ionicons name="chevron-forward" size={16} color={colors.text} />
        </TouchableOpacity>
      )}
    </View>
  );
});

export default GenreFilter;

const styles = StyleSheet.create({
  genreFilterContainer: {
    marginVertical: 6,
    paddingVertical: 6,
    overflow: 'visible',
  },
  genreFilterWebRow: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: 8,
    paddingHorizontal: HORIZONTAL_MARGIN,
  },
  webScrollFlex: {
    flex: 1,
    minWidth: 0,
  },
  webArrowBtn: {
    width: 32,
    height: 32,
    borderRadius: 16,
    borderWidth: StyleSheet.hairlineWidth,
    alignItems: 'center',
    justifyContent: 'center',
    ...shadows.sm,
  },
  genreFilterContent: {
    paddingHorizontal: HORIZONTAL_MARGIN,
    paddingVertical: 11,
    gap: 10,
    alignItems: 'center',
  },
  genreChip: {
    flexDirection: 'row',
    alignItems: 'center',
    paddingHorizontal: 15,
    paddingVertical: 8,
    borderRadius: 22,
    borderWidth: StyleSheet.hairlineWidth,
    borderColor: 'transparent',
  },
  genreChipActive: {
    borderWidth: StyleSheet.hairlineWidth,
    borderColor: 'rgba(255, 255, 255, 0.25)',
  },
  genreChipIcon: {
    marginRight: 6,
  },
  genreChipText: {
    fontSize: 13,
    fontWeight: '500',
    letterSpacing: 0.1,
  },
  genreChipTextActive: {
    fontWeight: '700',
  },
});