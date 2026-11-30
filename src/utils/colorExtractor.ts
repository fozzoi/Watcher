import { useEffect, useState } from 'react';
import { Skia, ColorType, AlphaType } from '@shopify/react-native-skia';
import { getImageUrl } from '../tmdb';
import { getActiveAmbientTheming } from '../theme/ThemeContext';

export interface ExtractedPalette {
  dominant: string;
  rawDominant?: string;
  pastelDark: string;
  pastelLight: string;
  gradient: [string, string, string];
  lightGradient: [string, string, string];
}

/**
 * Neutral dark backdrop used while the ambient palette is still extracting.
 * It sits between the default background and a typical extracted pastelDark, so
 * the screen only shifts a few points of luminance instead of flashing the
 * default theme first and then jumping to the ambient tint.
 */
export const AMBIENT_PENDING_BG = '#262434';
export const AMBIENT_PENDING_BG_LIGHT = '#FAF7FD';

// In-memory cache to make re-renders and repeat visits instantaneous
const MAX_PALETTE_CACHE_ENTRIES = 200;
const PALETTE_FETCH_TIMEOUT_MS = 8000;
const paletteCache = new Map<string, ExtractedPalette>();

// Extractions currently running. A press-time warm and the details screen hook
// therefore share ONE image download instead of racing two of them.
const inFlight = new Map<string, Promise<ExtractedPalette | null>>();

export function rgbToHsl(r: number, g: number, b: number): [number, number, number] {
  r /= 255;
  g /= 255;
  b /= 255;
  const max = Math.max(r, g, b);
  const min = Math.min(r, g, b);
  let h = 0;
  let s = 0;
  const l = (max + min) / 2;

  if (max !== min) {
    const d = max - min;
    s = l > 0.5 ? d / (2 - max - min) : d / (max + min);
    switch (max) {
      case r:
        h = ((g - b) / d + (g < b ? 6 : 0)) / 6;
        break;
      case g:
        h = ((b - r) / d + 2) / 6;
        break;
      case b:
        h = ((r - g) / d + 4) / 6;
        break;
    }
  }

  return [h * 360, s, l];
}

export function hslToRgb(h: number, s: number, l: number): [number, number, number] {
  const hue = ((h % 360) + 360) % 360;
  const sat = Math.max(0, Math.min(1, s));
  const light = Math.max(0, Math.min(1, l));
  const c = (1 - Math.abs(2 * light - 1)) * sat;
  const x = c * (1 - Math.abs(((hue / 60) % 2) - 1));
  const m = light - c / 2;
  let r = 0;
  let g = 0;
  let b = 0;

  if (hue < 60) {
    r = c;
    g = x;
  } else if (hue < 120) {
    r = x;
    g = c;
  } else if (hue < 180) {
    g = c;
    b = x;
  } else if (hue < 240) {
    g = x;
    b = c;
  } else if (hue < 300) {
    r = x;
    b = c;
  } else {
    r = c;
    b = x;
  }

  return [
    Math.round((r + m) * 255),
    Math.round((g + m) * 255),
    Math.round((b + m) * 255),
  ];
}

export function hslToHex(h: number, s: number, l: number): string {
  const [r, g, b] = hslToRgb(h, s, l);
  const toHex = (val: number) => val.toString(16).padStart(2, '0');
  return '#' + toHex(r) + toHex(g) + toHex(b);
}

function linearizeChannel(c: number): number {
  const s = c / 255;
  return s <= 0.03928 ? s / 12.92 : Math.pow((s + 0.055) / 1.055, 2.4);
}

export function getRelativeLuminance(r: number, g: number, b: number): number {
  return 0.2126 * linearizeChannel(r) + 0.7152 * linearizeChannel(g) + 0.0722 * linearizeChannel(b);
}

export function getReadableOnHex(hex: string): '#111111' | '#ffffff' {
  const clean = (hex || '').replace('#', '');
  if (clean.length < 6) return '#ffffff';
  const [r, g, b] = [0, 2, 4].map((idx) => parseInt(clean.slice(idx, idx + 2), 16));
  return 0.299 * r + 0.587 * g + 0.114 * b > 160 ? '#111111' : '#ffffff';
}

function findCandyLightnessForLuminance(h: number, s: number, targetLum = 0.074): number {
  let lo = 0.20;
  let hi = 0.44;
  for (let i = 0; i < 10; i++) {
    const mid = (lo + hi) / 2;
    const [r, g, b] = hslToRgb(h, s, mid);
    if (getRelativeLuminance(r, g, b) < targetLum) {
      lo = mid;
    } else {
      hi = mid;
    }
  }
  return (lo + hi) / 2;
}

export function buildCandyMilkyPalette(h: number, s: number, l = 0.5): ExtractedPalette {
  const isNeutral = s < 0.08;
  const effectiveHue = isNeutral ? 225 : h;
  const candyBgSat = isNeutral ? 0.34 : Math.max(0.50, Math.min(0.76, s * 1.25 + 0.16));
  const candyAccentSat = isNeutral ? 0.44 : Math.max(0.68, Math.min(0.92, s * 1.25 + 0.18));
  const candyLightSat = isNeutral ? 0.28 : Math.max(0.36, Math.min(0.58, s * 0.95 + 0.18));

  const bgLight = findCandyLightnessForLuminance(effectiveHue, candyBgSat, 0.074);
  const pastelDark = hslToHex(effectiveHue, candyBgSat, bgLight);
  const pastelLight = hslToHex(effectiveHue, candyLightSat, 0.91);
  const dominant = hslToHex(effectiveHue, candyAccentSat, 0.72);
  const [midR, midG, midB] = hslToRgb(effectiveHue, candyBgSat, 0.74);
  const [lightMidR, lightMidG, lightMidB] = hslToRgb(effectiveHue, candyLightSat, 0.84);

  return {
    dominant,
    rawDominant: hslToHex(effectiveHue, Math.max(candyAccentSat, s), Math.max(0.56, Math.min(0.74, l + 0.14))),
    pastelDark,
    pastelLight,
    gradient: [
      'transparent',
      `rgba(${midR}, ${midG}, ${midB}, 0.34)`,
      pastelDark,
    ],
    lightGradient: [
      'transparent',
      `rgba(${lightMidR}, ${lightMidG}, ${lightMidB}, 0.28)`,
      pastelLight,
    ],
  };
}

export function hexToHsl(hex: string): [number, number, number] {
  if (!hex || typeof hex !== 'string') return [0, 0, 0];
  const clean = hex.replace('#', '');
  if (clean.length < 6) return [0, 0, 0];
  const r = parseInt(clean.substring(0, 2), 16);
  const g = parseInt(clean.substring(2, 4), 16);
  const b = parseInt(clean.substring(4, 6), 16);
  return rgbToHsl(r, g, b);
}

/**
 * Extracts the vibrant dominant color and produces an Apple Music-style ambient palette.
 * Deduped by URL: concurrent callers share a single download/decode.
 */
export function extractPaletteFromUrl(imageUrl: string): Promise<ExtractedPalette | null> {
  if (!imageUrl) return Promise.resolve(null);

  const cached = paletteCache.get(imageUrl);
  if (cached) return Promise.resolve(cached);

  const pending = inFlight.get(imageUrl);
  if (pending) return pending;

  const task = decodeAndExtract(imageUrl).finally(() => {
    inFlight.delete(imageUrl);
  });
  inFlight.set(imageUrl, task);
  return task;
}

/**
 * Fire-and-forget prefetch. Call it the moment a card is tapped (before the
 * navigation request is even sent) so the palette is usually cached by the time
 * the details screen mounts — that removes the default-color → ambient-color flash.
 * Safe to call repeatedly; the cache and the in-flight map dedupe the work.
 */
export function warmPalette(imageUrl?: string | null): void {
  if (!imageUrl) return;
  // Ambient theming off means the palette would never be rendered — skip the download.
  if (!getActiveAmbientTheming()) return;
  extractPaletteFromUrl(imageUrl).catch(() => {});
}

/**
 * Prefetch helper for navigation sites.
 * Kept as a no-op so card presses never trigger extra low-res image network requests.
 * Ambient color is picked directly from the hero image already loaded on screen.
 */
export function warmPaletteForMedia(
  _item?: {
    poster_path?: string | null;
    backdrop_path?: string | null;
    profile_path?: string | null;
  } | null
): void {
  // No-op: Do not pull an extra image over the network.
  return;
}

async function decodeAndExtract(imageUrl: string): Promise<ExtractedPalette | null> {
  try {
    let skData: any = null;
    try {
      let uriTimer: ReturnType<typeof setTimeout> | null = null;
      skData = await Promise.race([
        Skia.Data.fromURI(imageUrl),
        new Promise<null>((resolve) => {
          uriTimer = setTimeout(() => resolve(null), PALETTE_FETCH_TIMEOUT_MS);
        }),
      ]);
      if (uriTimer) clearTimeout(uriTimer);
    } catch {
      // Fallback to fetch below
    }

    if (!skData) {
      const controller = new AbortController();
      const timeoutId = setTimeout(() => controller.abort(), PALETTE_FETCH_TIMEOUT_MS);
      try {
        const res = await fetch(imageUrl, { signal: controller.signal });
        if (!res.ok) return null;
        const buffer = await res.arrayBuffer();
        skData = Skia.Data.fromBytes(new Uint8Array(buffer));
      } finally {
        clearTimeout(timeoutId);
      }
    }

    if (!skData) return null;

    const skImage = Skia.Image.MakeImageFromEncoded(skData);
    if (!skImage) return null;

    const width = skImage.width();
    const height = skImage.height();
    if (width <= 0 || height <= 0) return null;

    // Explicitly request RGBA_8888 conversion so pixel channel order is guaranteed
    const reqInfo = {
      width,
      height,
      colorType: ColorType.RGBA_8888,
      alphaType: AlphaType.Unpremul,
    };

    let pixels = skImage.readPixels(0, 0, reqInfo);
    let isBGRA = false;

    // Fallback if explicit conversion returns null on older Skia builds
    if (!pixels || pixels.length < 4) {
      pixels = skImage.readPixels();
      const nativeInfo = skImage.getImageInfo();
      isBGRA = nativeInfo?.colorType === ColorType.BGRA_8888;
    }

    if (!pixels || pixels.length < 4) return null;

    // 36 hue bins (10 degrees each)
    const bins = new Array(36).fill(0);
    const binRgb = new Array(36).fill(0).map(() => ({ r: 0, g: 0, b: 0, count: 0 }));

    // Global accumulator for subtle/monochrome backdrops
    let totalR = 0;
    let totalG = 0;
    let totalB = 0;
    let totalSamples = 0;

    const len = pixels.length;
    // Step by 32 bytes for large images (>500KB pixels) or 16 bytes for speed & broad spatial sampling
    const step = len > 500000 ? 32 : 16;
    for (let i = 0; i < len; i += step) {
      const a = pixels[i + 3];
      if (a < 180) continue;

      const r = isBGRA ? pixels[i + 2] : pixels[i];
      const g = pixels[i + 1];
      const b = isBGRA ? pixels[i] : pixels[i + 2];

      const [h, s, l] = rgbToHsl(r, g, b);

      // Skip pure black letterboxes/vignettes (< 0.05) and blown-out highlights (> 0.95)
      if (l < 0.05 || l > 0.95) continue;

      totalR += r;
      totalG += g;
      totalB += b;
      totalSamples++;

      // Filter near-grayscale pixels (s < 0.10) for hue extraction
      if (s < 0.10) continue;

      // Weight combines visual mass with chromatic & bright midtone boost so candy hues win
      const weight = 1.0 + Math.pow(s, 1.15) * 2.4 * (1.0 - Math.abs(l - 0.54) * 0.85);
      const binIdx = Math.floor(h / 10) % 36;
      bins[binIdx] += weight;
      binRgb[binIdx].r += r;
      binRgb[binIdx].g += g;
      binRgb[binIdx].b += b;
      binRgb[binIdx].count += 1;
    }

    // Find the winning hue bucket
    let bestBin = -1;
    let maxScore = 0;
    for (let i = 0; i < 36; i++) {
      if (bins[i] > maxScore) {
        maxScore = bins[i];
        bestBin = i;
      }
    }

    let avgR = 0;
    let avgG = 0;
    let avgB = 0;
    let h = 0;
    let s = 0;
    let l = 0;

    if (bestBin !== -1 && binRgb[bestBin].count > 0) {
      avgR = Math.round(binRgb[bestBin].r / binRgb[bestBin].count);
      avgG = Math.round(binRgb[bestBin].g / binRgb[bestBin].count);
      avgB = Math.round(binRgb[bestBin].b / binRgb[bestBin].count);
      [h, s, l] = rgbToHsl(avgR, avgG, avgB);
    } else if (totalSamples > 0) {
      // Atmospheric monochrome or neutral backdrop
      avgR = Math.round(totalR / totalSamples);
      avgG = Math.round(totalG / totalSamples);
      avgB = Math.round(totalB / totalSamples);
      [h, s, l] = rgbToHsl(avgR, avgG, avgB);
    } else {
      // Default soft lavender-slate wash
      h = 225;
      s = 0.05;
      l = 0.50;
    }

    const palette = buildCandyMilkyPalette(h, s, l);

    if (paletteCache.has(imageUrl)) {
      paletteCache.delete(imageUrl);
    } else if (paletteCache.size >= MAX_PALETTE_CACHE_ENTRIES) {
      const oldestKey = paletteCache.keys().next().value;
      if (oldestKey !== undefined) {
        paletteCache.delete(oldestKey);
      }
    }
    paletteCache.set(imageUrl, palette);
    return palette;
  } catch (error) {
    return null;
  }
}

/**
 * React hook to automatically extract and observe the ambient palette for a given image URL.
 *
 * `loading`/`failed` are derived synchronously (not in an effect), so callers can
 * render a stable pending state on the very first frame instead of flashing the
 * default theme for one frame before the effect runs.
 */
export function useImagePalette(imageUrl?: string | null): {
  palette: ExtractedPalette | null;
  loading: boolean;
  failed: boolean;
} {
  const [paletteState, setPaletteState] = useState<{
    url: string | null | undefined;
    palette: ExtractedPalette | null;
    failed: boolean;
  }>(() => ({
    url: imageUrl,
    palette: imageUrl && paletteCache.has(imageUrl) ? paletteCache.get(imageUrl)! : null,
    failed: false,
  }));

  // Synchronously sync state during render when imageUrl changes (prevents cascading re-renders)
  let currentPalette = paletteState.palette;
  let currentFailed = paletteState.failed;

  if (paletteState.url !== imageUrl) {
    const cached = imageUrl && paletteCache.has(imageUrl) ? paletteCache.get(imageUrl)! : null;
    currentPalette = cached;
    currentFailed = false;
    setPaletteState({
      url: imageUrl,
      palette: cached,
      failed: false,
    });
  }

  useEffect(() => {
    if (!imageUrl) return;

    // Already cached in memory; no async extraction needed
    if (paletteCache.has(imageUrl)) return;

    let isMounted = true;

    extractPaletteFromUrl(imageUrl).then((result) => {
      if (!isMounted) return;
      setPaletteState({
        url: imageUrl,
        palette: result,
        failed: !result,
      });
    });

    return () => {
      isMounted = false;
    };
  }, [imageUrl]);

  const loading = Boolean(imageUrl) && !currentPalette && !currentFailed;

  return { palette: currentPalette, loading, failed: currentFailed };
}
