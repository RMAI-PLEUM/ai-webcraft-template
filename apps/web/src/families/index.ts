import type { ShopFamily } from '../shop-layout';
import { docsKit } from './docs';
import { galleryKit } from './gallery';
import { handbookKit } from './handbook';
import { instructorKit } from './instructor';
import { originalKit } from './original';
import type { FamilyKit } from './kit';
import { streamingKit } from './streaming';

/** Each design family's home, course page and classroom. */
const KITS: Record<ShopFamily, FamilyKit> = {
  A: streamingKit,
  B: instructorKit,
  C: docsKit,
  D: galleryKit,
  E: handbookKit,
  F: originalKit,
};

export function familyKit(family: ShopFamily): FamilyKit {
  return KITS[family];
}
