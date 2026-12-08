/** Sales-page sections shown on a course overview (benefits, audience, FAQ). */
export interface CoursePageContent {
  benefits: { id: string; title: string; description: string }[];
  audience: string[];
  notFor: string[];
  faq: { id: string; question: string; answer: string }[];
}

export function emptyCoursePageContent(): CoursePageContent {
  return { benefits: [], audience: [], notFor: [], faq: [] };
}

export function parseCoursePageContent(value: unknown): CoursePageContent | null {
  if (!value || typeof value !== 'object') return null;
  const entry = value as Partial<CoursePageContent>;
  if (
    !Array.isArray(entry.benefits) ||
    !Array.isArray(entry.audience) ||
    !Array.isArray(entry.notFor) ||
    !Array.isArray(entry.faq)
  ) {
    return null;
  }
  const benefits = entry.benefits.filter(
    (item) =>
      item &&
      typeof item.id === 'string' &&
      typeof item.title === 'string' &&
      typeof item.description === 'string',
  );
  const audience = entry.audience.filter((item): item is string => typeof item === 'string');
  const notFor = entry.notFor.filter((item): item is string => typeof item === 'string');
  const faq = entry.faq.filter(
    (item) =>
      item &&
      typeof item.id === 'string' &&
      typeof item.question === 'string' &&
      typeof item.answer === 'string',
  );
  if (
    benefits.length !== entry.benefits.length ||
    audience.length !== entry.audience.length ||
    notFor.length !== entry.notFor.length ||
    faq.length !== entry.faq.length
  ) {
    return null;
  }
  return {
    benefits: benefits.slice(0, 24),
    audience: audience.slice(0, 24),
    notFor: notFor.slice(0, 24),
    faq: faq.slice(0, 24),
  };
}
