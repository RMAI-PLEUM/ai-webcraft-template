import { z } from 'zod';

/** Catalog data. `price` is also what Stripe Checkout charges (see payments/routes.ts). */
export type Storefront = {
  category: string | null;
  badge: string | null;
  /** Whole units of the shop currency (shop.config.json → currency), e.g. 1490 for ฿1,490. */
  price: number | null;
  compareAtPrice: number | null;
  comingSoon: boolean;
};

export const emptyStorefront: Storefront = {
  category: null,
  badge: null,
  price: null,
  compareAtPrice: null,
  comingSoon: false,
};

const optionalLabel = z
  .string()
  .trim()
  .max(40)
  .nullable()
  .transform((value) => value || null);
const optionalPrice = z.number().int().min(0).max(1_000_000).nullable();

export const storefrontInputSchema = z
  .object({
    category: optionalLabel,
    badge: optionalLabel,
    price: optionalPrice,
    compareAtPrice: optionalPrice,
    comingSoon: z.boolean(),
  })
  .strict()
  .refine(
    (value) =>
      value.compareAtPrice === null || (value.price !== null && value.compareAtPrice > value.price),
    { message: 'ราคาเต็มต้องมากกว่าราคาขาย' },
  );

export type StorefrontRow = {
  category: string | null;
  badge: string | null;
  price: number | null;
  compare_at_price: number | null;
  coming_soon: number;
};

export function storefrontFromRow(row: StorefrontRow | null | undefined): Storefront {
  if (!row) return emptyStorefront;
  return {
    category: row.category,
    badge: row.badge,
    price: row.price,
    compareAtPrice: row.compare_at_price,
    comingSoon: row.coming_soon === 1,
  };
}

export async function readStorefront(db: D1Database, courseId: string): Promise<Storefront> {
  const row = await db
    .prepare(
      `SELECT category, badge, price, compare_at_price, coming_soon
       FROM course_storefront WHERE course_id = ?`,
    )
    .bind(courseId)
    .first<StorefrontRow>();
  return storefrontFromRow(row);
}

export async function saveStorefront(
  db: D1Database,
  courseId: string,
  input: Storefront,
  actorUserId: string,
): Promise<Storefront> {
  await db
    .prepare(
      `INSERT INTO course_storefront
         (course_id, category, badge, price, compare_at_price, coming_soon,
          updated_by_user_id, updated_at)
       VALUES (?, ?, ?, ?, ?, ?, ?, ?)
       ON CONFLICT (course_id) DO UPDATE SET
         category = excluded.category,
         badge = excluded.badge,
         price = excluded.price,
         compare_at_price = excluded.compare_at_price,
         coming_soon = excluded.coming_soon,
         updated_by_user_id = excluded.updated_by_user_id,
         updated_at = excluded.updated_at`,
    )
    .bind(
      courseId,
      input.category,
      input.badge,
      input.price,
      input.compareAtPrice,
      input.comingSoon ? 1 : 0,
      actorUserId,
      new Date().toISOString(),
    )
    .run();
  return readStorefront(db, courseId);
}
