// The 21 ready-made templates. Pick one with "theme" in shop.config.json.
// The letter is the design family (A–E: its own home, course page and classroom);
// the digit is the variant, which changes the arrangement, palette and heading font.
// F1 is the original LMS design this template was extracted from.
import A1 from '../../../themes/A1.json';
import A2 from '../../../themes/A2.json';
import A3 from '../../../themes/A3.json';
import A4 from '../../../themes/A4.json';
import B1 from '../../../themes/B1.json';
import B2 from '../../../themes/B2.json';
import B3 from '../../../themes/B3.json';
import B4 from '../../../themes/B4.json';
import C1 from '../../../themes/C1.json';
import C2 from '../../../themes/C2.json';
import C3 from '../../../themes/C3.json';
import C4 from '../../../themes/C4.json';
import D1 from '../../../themes/D1.json';
import D2 from '../../../themes/D2.json';
import D3 from '../../../themes/D3.json';
import D4 from '../../../themes/D4.json';
import E1 from '../../../themes/E1.json';
import E2 from '../../../themes/E2.json';
import E3 from '../../../themes/E3.json';
import E4 from '../../../themes/E4.json';
import F1 from '../../../themes/F1.json';

import type { ThemeDefinition } from './types';

export const THEME_CODES = [
  'A1',
  'A2',
  'A3',
  'A4',
  'B1',
  'B2',
  'B3',
  'B4',
  'C1',
  'C2',
  'C3',
  'C4',
  'D1',
  'D2',
  'D3',
  'D4',
  'E1',
  'E2',
  'E3',
  'E4',
  'F1',
] as const;
export type ThemeCode = (typeof THEME_CODES)[number];

export const themes = {
  A1,
  A2,
  A3,
  A4,
  B1,
  B2,
  B3,
  B4,
  C1,
  C2,
  C3,
  C4,
  D1,
  D2,
  D3,
  D4,
  E1,
  E2,
  E3,
  E4,
  F1,
} as Record<ThemeCode, ThemeDefinition>;
