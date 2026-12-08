import type { CourseModule, LessonContentBlock } from '@lms/contracts';
import { z } from 'zod';

const shortText = z.string().trim().min(1).max(240);
const bodyText = z.string().trim().min(1).max(5_000);

export const slugSchema = z
  .string()
  .trim()
  .min(3)
  .max(80)
  .regex(/^[a-z0-9]+(?:-[a-z0-9]+)*$/);

export const lessonContentBlockSchema = z.discriminatedUnion('type', [
  z.object({
    level: z.union([z.literal(2), z.literal(3)]),
    text: shortText,
    type: z.literal('heading'),
  }),
  z.object({ text: bodyText, type: z.literal('paragraph') }),
  z.object({ alt: shortText, mediaId: z.uuid(), type: z.literal('image') }),
  z.object({
    items: z.array(z.string().trim().min(1).max(500)).min(1).max(30),
    style: z.enum(['ordered', 'unordered']),
    type: z.literal('list'),
  }),
  z.object({
    text: shortText,
    type: z.literal('link'),
    url: z.url().refine((url) => ['http:', 'https:'].includes(new URL(url).protocol)),
  }),
]);

export const lessonContentSchema = z.array(lessonContentBlockSchema).max(200);

export interface StructureItem {
  id: string;
  lessons: Array<{ id: string; required: boolean }>;
}

export function contentPlainText(blocks: LessonContentBlock[]): string {
  return blocks
    .flatMap((block) => {
      if (block.type === 'list') return block.items;
      if (block.type === 'image') return [block.alt];
      if (block.type === 'link') return [block.text, block.url];
      return [block.text];
    })
    .join('\n')
    .trim();
}

export function structuralShape(modules: CourseModule[]): StructureItem[] {
  return [...modules]
    .filter((module) => module.status !== 'ARCHIVED')
    .sort((left, right) => left.sortOrder - right.sortOrder)
    .map((module) => ({
      id: module.id,
      lessons: [...module.lessons]
        .filter((lesson) => lesson.status !== 'ARCHIVED')
        .sort((left, right) => left.sortOrder - right.sortOrder)
        .map((lesson) => ({ id: lesson.id, required: lesson.requiredForCompletion })),
    }));
}

export function structureChanged(previousJson: string | null, modules: CourseModule[]): boolean {
  return previousJson !== JSON.stringify(structuralShape(modules));
}

export function orderedLessonIds(modules: CourseModule[]): string[] {
  return structuralShape(modules).flatMap((module) => module.lessons.map((lesson) => lesson.id));
}

export function adjacentLessonIds(
  modules: CourseModule[],
  currentLessonId: string,
): { nextLessonId: string | null; previousLessonId: string | null } {
  const ids = orderedLessonIds(modules);
  const index = ids.indexOf(currentLessonId);
  if (index < 0) return { nextLessonId: null, previousLessonId: null };
  return {
    nextLessonId: ids[index + 1] ?? null,
    previousLessonId: ids[index - 1] ?? null,
  };
}
