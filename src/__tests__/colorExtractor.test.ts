import { describe, expect, jest, test } from '@jest/globals';

jest.mock('@shopify/react-native-skia', () => ({
  Skia: { Data: {}, Image: {} },
  ColorType: { RGBA_8888: 0, BGRA_8888: 1 },
  AlphaType: { Unpremul: 0 },
}));

jest.mock('../tmdb', () => ({
  getImageUrl: jest.fn(() => ''),
}));

jest.mock('../theme/ThemeContext', () => ({
  getActiveAmbientTheming: jest.fn(() => true),
}));

import {
  buildCandyMilkyPalette,
  getReadableOnHex,
  getRelativeLuminance,
  rgbToHsl,
} from '../utils/colorExtractor';

function hexToRgbTuple(hex: string): [number, number, number] {
  const clean = hex.replace('#', '');
  return [
    parseInt(clean.slice(0, 2), 16),
    parseInt(clean.slice(2, 4), 16),
    parseInt(clean.slice(4, 6), 16),
  ];
}

function contrastRatioWithWhite(hex: string): number {
  const [r, g, b] = hexToRgbTuple(hex);
  const lum = getRelativeLuminance(r, g, b);
  return 1.05 / (lum + 0.05);
}

describe('buildCandyMilkyPalette', () => {
  test('adds subtle chromatic richness over original dark pastel theme while keeping strong contrast under white text', () => {
    const hues = [8, 45, 150, 195, 220, 275, 335];
    for (const h of hues) {
      const palette = buildCandyMilkyPalette(h, 0.45, 0.45);
      const [, domSat, domLight] = rgbToHsl(...hexToRgbTuple(palette.dominant));
      const [, bgSat, bgLight] = rgbToHsl(...hexToRgbTuple(palette.pastelDark));
      const [, lightSat, lightL] = rgbToHsl(...hexToRgbTuple(palette.pastelLight));

      expect(domSat).toBeGreaterThanOrEqual(0.60);
      expect(domLight).toBeCloseTo(0.54, 1);
      expect(bgSat).toBeGreaterThanOrEqual(0.34);
      expect(bgSat).toBeLessThanOrEqual(0.52);
      expect(bgLight).toBeCloseTo(0.148, 1);
      expect(lightSat).toBeGreaterThanOrEqual(0.16);
      expect(lightL).toBeCloseTo(0.93, 1);
      expect(contrastRatioWithWhite(palette.pastelDark)).toBeGreaterThanOrEqual(10.0);
      expect(palette.gradient[0]).toBe('transparent');
      expect(palette.gradient[2]).toBe(palette.pastelDark);
    }
  });

  test('gives monochrome posters a restrained cool slate tint', () => {
    const neutral = buildCandyMilkyPalette(0, 0.02, 0.30);
    const [, bgSat, bgLight] = rgbToHsl(...hexToRgbTuple(neutral.pastelDark));
    const [, domSat] = rgbToHsl(...hexToRgbTuple(neutral.dominant));

    expect(bgSat).toBeGreaterThanOrEqual(0.15);
    expect(bgLight).toBeLessThanOrEqual(0.16);
    expect(domSat).toBeLessThanOrEqual(0.30);
  });

  test('getReadableOnHex switches cleanly between dark ink on bright pastel milk and white on deeper shades', () => {
    expect(getReadableOnHex('#ff9ec7')).toBe('#111111');
    expect(getReadableOnHex('#ffd97d')).toBe('#111111');
    expect(getReadableOnHex('#205394')).toBe('#ffffff');
  });
});
