import React, { useEffect, useState } from 'react';
import { View, Text, StyleSheet, type StyleProp, type ViewStyle } from 'react-native';
import { Image, type ImageContentFit, type ImageStyle } from 'expo-image';
import { LinearGradient } from 'expo-linear-gradient';
import { Ionicons } from '@expo/vector-icons';
import { getImageUrl } from '../../tmdb';
import { useAppTheme } from '../../theme';

export type MediaFallbackVariant = 'person' | 'poster' | 'backdrop' | 'still' | 'tv';

const DARK_PALETTES: ReadonlyArray<readonly [string, string, string]> = [
  ['#25293A', '#171923', '#101219'],
  ['#2A2538', '#1A1724', '#110F18'],
  ['#222D38', '#151D26', '#0E141B'],
  ['#2E2630', '#1D1820', '#131016'],
  ['#232B34', '#161C24', '#0F131A'],
];

const LIGHT_PALETTES: ReadonlyArray<readonly [string, string, string]> = [
  ['#ECEFF5', '#DFE4EE', '#D1D8E6'],
  ['#EEEAF4', '#E1DCEB', '#D5CEE2'],
  ['#E8EFF4', '#DBE5EE', '#CDD9E4'],
  ['#F2ECEF', '#E6DDE2', '#DAD0D6'],
  ['#EAF0F2', '#DCE5E8', '#CFD9DD'],
];

function hashIndex(seed: string | null | undefined, modulo: number): number {
  const s = (seed || 'watcher').trim();
  let hash = 0;
  for (let i = 0; i < s.length; i += 1) {
    hash = ((hash << 5) - hash + s.charCodeAt(i)) | 0;
  }
  return Math.abs(hash) % modulo;
}

function getInitials(label?: string | null): string {
  const words = String(label || '')
    .trim()
    .split(/\s+/)
    .filter(Boolean);
  if (words.length === 0) return '';
  if (words.length === 1) return words[0].slice(0, 2).toUpperCase();
  return `${words[0][0] || ''}${words[words.length - 1][0] || ''}`.toUpperCase();
}

export interface MediaFallbackProps {
  variant?: MediaFallbackVariant;
  label?: string | null;
  showLabel?: boolean;
  compact?: boolean;
  iconSize?: number;
  isAmbientActive?: boolean;
  style?: StyleProp<ViewStyle>;
}

export const MediaFallback = React.memo(
  ({
    variant = 'poster',
    label,
    showLabel = false,
    compact = false,
    iconSize,
    isAmbientActive = false,
    style,
  }: MediaFallbackProps) => {
    const { isDark } = useAppTheme();
    const useDarkPalette = isDark || isAmbientActive;
    const paletteSet = useDarkPalette ? DARK_PALETTES : LIGHT_PALETTES;
    const gradient = paletteSet[hashIndex(label, paletteSet.length)];

    const isPerson = variant === 'person';
    const isBackdrop = variant === 'backdrop';
    const iconName: keyof typeof Ionicons.glyphMap = isPerson
      ? 'person'
      : variant === 'tv' || variant === 'still'
        ? 'tv-outline'
        : 'film-outline';

    const resolvedIconSize = iconSize ?? (compact ? 18 : isBackdrop ? 40 : isPerson ? 26 : 26);
    const ringSize = Math.round(resolvedIconSize * 1.85);
    const initials = isPerson && !compact ? getInitials(label) : '';

    const borderColor = useDarkPalette ? 'rgba(255, 255, 255, 0.09)' : 'rgba(15, 23, 42, 0.08)';
    const ringBg = useDarkPalette ? 'rgba(255, 255, 255, 0.06)' : 'rgba(255, 255, 255, 0.55)';
    const ringBorder = useDarkPalette ? 'rgba(255, 255, 255, 0.11)' : 'rgba(15, 23, 42, 0.09)';
    const iconColor = useDarkPalette ? 'rgba(255, 255, 255, 0.68)' : 'rgba(15, 23, 42, 0.55)';
    const textColor = useDarkPalette ? 'rgba(255, 255, 255, 0.78)' : 'rgba(15, 23, 42, 0.72)';

    return (
      <LinearGradient
        colors={gradient}
        start={{ x: 0, y: 0 }}
        end={{ x: 1, y: 1 }}
        style={[styles.container, { borderColor }, style]}
      >
        {!isBackdrop && (
          <View
            style={[
              styles.iconHalo,
              {
                width: ringSize,
                height: ringSize,
                borderRadius: ringSize / 2,
                backgroundColor: ringBg,
                borderColor: ringBorder,
              },
            ]}
          >
            {initials ? (
              <Text
                style={[
                  styles.initials,
                  { color: iconColor, fontSize: Math.max(12, Math.round(resolvedIconSize * 0.68)) },
                ]}
              >
                {initials}
              </Text>
            ) : (
              <Ionicons name={iconName} size={resolvedIconSize} color={iconColor} />
            )}
          </View>
        )}

        {showLabel && !isPerson && Boolean(label?.trim()) && (
          <Text style={[styles.posterTitle, { color: textColor }]} numberOfLines={2}>
            {label}
          </Text>
        )}
      </LinearGradient>
    );
  },
);

export interface MediaImageProps {
  path?: string | null;
  size?: string;
  variant?: MediaFallbackVariant;
  label?: string | null;
  showLabel?: boolean;
  compact?: boolean;
  iconSize?: number;
  isAmbientActive?: boolean;
  style?: StyleProp<ImageStyle>;
  fallbackStyle?: StyleProp<ViewStyle>;
  contentFit?: ImageContentFit;
  cachePolicy?: 'none' | 'disk' | 'memory' | 'memory-disk';
  priority?: 'low' | 'normal' | 'high';
  transition?: number;
  recyclingKey?: string;
  onLoad?: () => void;
}

export const MediaImage = React.memo(
  ({
    path,
    size = 'w342',
    variant = 'poster',
    label,
    showLabel = false,
    compact = false,
    iconSize,
    isAmbientActive = false,
    style,
    fallbackStyle,
    contentFit = 'cover',
    cachePolicy = 'disk',
    priority,
    transition,
    recyclingKey,
    onLoad,
  }: MediaImageProps) => {
    const resolvedUri = path ? getImageUrl(path, size) : '';
    const [failed, setFailed] = useState(false);

    useEffect(() => {
      setFailed(false);
    }, [resolvedUri]);

    if (!resolvedUri || failed) {
      return (
        <MediaFallback
          variant={variant}
          label={label}
          showLabel={showLabel}
          compact={compact}
          iconSize={iconSize}
          isAmbientActive={isAmbientActive}
          style={(fallbackStyle || style) as StyleProp<ViewStyle>}
        />
      );
    }

    return (
      <Image
        source={{ uri: resolvedUri }}
        style={style}
        contentFit={contentFit}
        cachePolicy={cachePolicy}
        priority={priority}
        transition={transition}
        recyclingKey={recyclingKey || resolvedUri}
        onLoad={onLoad}
        onError={() => setFailed(true)}
      />
    );
  },
);

const styles = StyleSheet.create({
  container: {
    overflow: 'hidden',
    alignItems: 'center',
    justifyContent: 'center',
    borderWidth: 1,
    paddingHorizontal: 8,
    paddingVertical: 8,
  },
  iconHalo: {
    alignItems: 'center',
    justifyContent: 'center',
    borderWidth: 1,
  },
  initials: {
    fontWeight: '700',
    letterSpacing: 0.6,
  },
  posterTitle: {
    marginTop: 8,
    fontSize: 11,
    fontWeight: '600',
    textAlign: 'center',
    lineHeight: 14,
  },
});
