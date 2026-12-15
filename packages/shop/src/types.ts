export type ColorScheme = {
  page: string;
  surface: string;
  ink: string;
  muted: string;
  line: string;
  soft: string;
  accent: string;
  accentInk: string;
};

/**
 * The design families. Each owns its own home, course page and classroom. A–E have four
 * variants each; F is the original LMS design this template was extracted from (one variant).
 */
export type FamilyId = 'A' | 'B' | 'C' | 'D' | 'E' | 'F';

/**
 * How a variant arranges the family's pages. Every variant differs from its siblings in at
 * least three of these, so templates differ in layout and not only in colour.
 */
export type ThemeStructure = {
  /** Where the main navigation sits. */
  nav: 'top' | 'rail' | 'centered' | 'hidden';
  /** The first thing on the home page. */
  hero: 'billboard' | 'split' | 'carousel' | 'portrait' | 'quote' | 'banner' | 'none';
  /** Shape of the course cards. */
  card: 'landscape' | 'poster' | 'square' | 'row' | 'table' | 'book';
  /** How the home page lays the courses out. */
  grid:
    | 'rows'
    | 'ranked'
    | 'columns'
    | 'portraits'
    | 'chapters'
    | 'magazine'
    | 'gallery'
    | 'table'
    | 'board'
    | 'doc'
    | 'masonry'
    | 'tiles'
    | 'slides'
    | 'bento'
    | 'shelf'
    | 'checklist'
    | 'syllabus'
    | 'recipes';
  /** How a course page lists its lessons. */
  lessons:
    | 'episodes'
    | 'chapters'
    | 'toggles'
    | 'table'
    | 'board'
    | 'grid'
    | 'toc'
    | 'steps'
    | 'weeks'
    | 'cards';
  /** Where course progress is shown. */
  progress: 'tile' | 'ring' | 'bar' | 'property' | 'meter' | 'page' | 'column' | 'stat';
};

export type ThemeDefinition = {
  code: string;
  family: { id: FamilyId; name: string; description: string; bestFor: string };
  variant: { id: string; name: string; description: string };
  structure: ThemeStructure;
  tokens: {
    /** Heading font. Body text always uses the bundled Noto Sans Thai. */
    fontFamily: string;
    fontStylesheet: string;
    radius: string;
    /** The colour scheme a new visitor sees first. */
    scheme: 'light' | 'dark';
    light: ColorScheme;
    dark: ColorScheme;
  };
};

/** Optional per-course art and details, keyed by course slug in shop.config.json. */
export type CourseExtras = {
  /** 2:3 portrait poster (title designed into the art), used by poster-style tiles. */
  poster?: string;
  /** 16:9 landscape cover (title designed into the art), used by heroes and cards. */
  cover?: string;
  /** A tall sales poster (any height, about 1080 wide), shown whole on the class page. */
  longPoster?: string;
  /** Promo picture in the middle of the payment page (about square). Uses the cover when missing. */
  checkoutImage?: string;
  /** What the buyer gets, shown with the price on the payment page. Stripe joins its lines into one paragraph. */
  checkoutDetails?: string;
  level?: string;
  outcomes?: string[];
  audience?: string[];
  equipment?: string[];
  category?: string;
};

export type CheckoutCorners = 'rectangular' | 'rounded' | 'pill';
export type CheckoutFont = 'default' | 'chakra_petch' | 'pridi' | 'roboto';

/** Optional look of Stripe's payment page. Null or missing values follow the theme. */
export type CheckoutConfig = {
  backgroundColor?: string | null;
  buttonColor?: string | null;
  corners?: CheckoutCorners | null;
  font?: CheckoutFont | null;
  /** One short line above the pay button. */
  message?: string | null;
};

export type ShopConfig = {
  shopName: string;
  shortName: string;
  tagline: string;
  theme: string;
  logo: { mark: string; emailMark: string; appIcon192: string; appIcon512: string };
  /**
   * Optional per-colour overrides applied on top of the theme, e.g. { "accent": "#0a7" }. They count
   * in light and dark mode alike; `dark` holds the ones that differ in dark mode.
   */
  colorOverrides: Partial<ColorScheme> & { dark?: Partial<ColorScheme> };
  /** Optional heading font override, e.g. "Sarabun". Uses the theme's font when null. */
  fontOverride: string | null;
  checkout?: CheckoutConfig | undefined;
  /** ISO 4217 currency used for every course price and Stripe Checkout, e.g. "THB". */
  currency: string;
  /** BCP 47 locale for price formatting and Stripe Checkout language, e.g. "th-TH". */
  locale: string;
  /** Optional modules any template can show. */
  features: {
    community: boolean;
    /**
     * The certificates page (`/certificates`). Off unless set to true: certificates do not carry
     * the learner's name yet, so a shop turns this on only when it means to offer them.
     */
    certificates?: boolean | undefined;
  };
  /** The teacher shown by instructor-led templates. */
  instructor: { name: string; title: string; bio: string; portrait: string };
  /** Art and details per course slug. Courses without an entry use their uploaded cover. */
  courses: Record<string, CourseExtras>;
  email: { brandName: string; footer: string };
  legal: {
    businessName: string;
    contactEmail: string;
    address: string;
    lastUpdated: string;
    /**
     * Set to true once the owner has written and read the terms and privacy pages themselves.
     * Until then both pages say they are a sample from the template.
     */
    reviewed?: boolean | undefined;
  };
};
