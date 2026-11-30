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
  test('produces bright candy milky dominant & pastelLight hues while keeping pastelDark readable under white text', () => {
    const hues = [8, 45, 150, 195, 220, 275, 335];
    for (const h of hues) {
      const palette = buildCandyMilkyPalette(h, 0.55, 0.45);
      const [, domSat, domLight] = rgbToHsl(...hexToRgbTuple(palette.dominant));
      const [, bgSat, bgLight] = rgbToHsl(...hexToRgbTuple(palette.pastelDark));
      const [, lightSat, lightL] = rgbToHsl(...hexToRgbTuple(palette.pastelLight));

      expect(domSat).toBeGreaterThanOrEqual(0.65);
      expect(domLight).toBeGreaterThanOrEqual(0.68);
      expect(bgSat).toBeGreaterThanOrEqual(0.45);
      expect(bgLight).toBeGreaterThanOrEqual(0.20);
      expect(lightSat).toBeGreaterThanOrEqual(0.32);
      expect(lightL).toBeGreaterThanOrEqual(0.88);
      expect(contrastRatioWithWhite(palette.pastelDark)).toBeGreaterThanOrEqual(7.0);
      expect(palette.gradient[0]).toBe('transparent');
      expect(palette.gradient[2]).toBe(palette.pastelDark);
    }
  });

  test('lifts monochrome posters into a soft milky lavender-blue candy wash instead of charcoal grey', () => {
    const neutral = buildCandyMilkyPalette(0, 0.02, 0.30);
    const [, bgSat] = rgbToHsl(...hexToRgbTuple(neutral.pastelDark));
    const [, domSat, domLight] = rgbToHsl(...hexToRgbTuple(neutral.dominant));

    expect(bgSat).toBeGreaterThanOrEqual(0.30);
    expect(domSat).toBeGreaterThanOrEqual(0.40);
    expect(domLight).toBeGreaterThanOrEqual(0.68);
  });

  test('getReadableOnHex switches cleanly between dark ink on bright pastel milk and white on deeper shades', () => {
    expect(getReadableOnHex('#ff9ec7')).toBe('#111111');
    expect(getReadableOnHex('#ffd97d')).toBe('#111111');
    expect(getReadableOnHex('#205394')).toBe('#ffffff');
  });
});
