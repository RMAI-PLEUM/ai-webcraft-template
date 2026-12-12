import { z } from 'zod';

/**
 * A row ID as this shop stores it. The admin pages create UUIDs; the sample data uses short,
 * readable IDs such as `c-voice`. Both must work everywhere, or a paid sample course never opens.
 * This only checks the shape: the routes still look the row up before they act on it.
 */
export const recordIdSchema = z
  .string()
  .max(120)
  .regex(/^[A-Za-z0-9][A-Za-z0-9_-]*$/);
