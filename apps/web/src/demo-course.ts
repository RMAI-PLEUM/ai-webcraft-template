import type { LearningCourseCatalogResponse, PublishedCourseTree } from '@lms/contracts';

export const demoCourse: PublishedCourseTree = {
  courseRevision: 2,
  description:
    'A practical course for turning scattered expertise into a clear point of view people can understand and remember.',
  id: 'demo-course',
  modules: [
    {
      description: 'Start with the idea you want to be known for.',
      id: 'demo-module-1',
      lessons: [
        {
          content: [
            { level: 2, text: 'A perspective is a useful lens', type: 'heading' },
            {
              text: 'Your perspective is not a louder opinion. It is a repeatable way to help someone see a familiar problem differently.',
              type: 'paragraph',
            },
            {
              items: [
                'Name the familiar problem',
                'Reveal the missed assumption',
                'Offer a useful new lens',
              ],
              style: 'ordered',
              type: 'list',
            },
          ],
          id: 'demo-lesson-1',
          moduleId: 'demo-module-1',
          requiredForCompletion: true,
          slug: 'what-is-a-perspective',
          sortOrder: 0,
          status: 'PUBLISHED',
          summary: 'Define the useful lens behind your work.',
          title: 'What makes a perspective useful?',
          videoMediaId: null,
        },
        {
          content: [
            { level: 2, text: 'Find the tension', type: 'heading' },
            {
              text: 'Strong teaching begins where common advice stops being useful. Look for the moment your experience led you to choose a different path.',
              type: 'paragraph',
            },
          ],
          id: 'demo-lesson-2',
          moduleId: 'demo-module-1',
          requiredForCompletion: true,
          slug: 'find-the-tension',
          sortOrder: 1,
          status: 'PUBLISHED',
          summary: 'Turn lived experience into a teachable contrast.',
          title: 'Find the tension worth teaching',
          videoMediaId: null,
        },
      ],
      sortOrder: 0,
      status: 'PUBLISHED',
      title: '01 · Find your lens',
    },
    {
      description: 'Shape the lens into a lesson people can follow.',
      id: 'demo-module-2',
      lessons: [
        {
          content: [
            { level: 2, text: 'Teach one transformation', type: 'heading' },
            {
              text: 'A lesson should move the learner from one state of understanding to the next. If it tries to create five transformations, it usually creates none.',
              type: 'paragraph',
            },
            {
              text: 'Read the lesson design note',
              type: 'link',
              url: 'https://example.com/lesson-design',
            },
          ],
          id: 'demo-lesson-3',
          moduleId: 'demo-module-2',
          requiredForCompletion: true,
          slug: 'one-transformation',
          sortOrder: 0,
          status: 'PUBLISHED',
          summary: 'Give every lesson one clear job.',
          title: 'Design one transformation',
          videoMediaId: null,
        },
        {
          content: [
            { level: 2, text: 'A small practice', type: 'heading' },
            {
              text: 'Write the sentence: “After this lesson, the learner can…” Then remove every second outcome.',
              type: 'paragraph',
            },
          ],
          id: 'demo-lesson-4',
          moduleId: 'demo-module-2',
          requiredForCompletion: false,
          slug: 'practice-one-sentence',
          sortOrder: 1,
          status: 'PUBLISHED',
          summary: 'An optional exercise for sharpening lesson intent.',
          title: 'Practice: the one-sentence test',
          videoMediaId: null,
        },
      ],
      sortOrder: 1,
      status: 'PUBLISHED',
      title: '02 · Shape the lesson',
    },
  ],
  publication: 4,
  publishedAt: '2026-09-18T12:00:00.000Z',
  slug: 'sample-course',
  status: 'PUBLISHED',
  subtitle: 'Build a body of work people recognize as yours',
  thumbnailMediaId: null,
  title: 'Sample Course',
  visibility: 'UNLISTED',
};

/** Neutral synthetic fixture: the lesson a sample learner would continue from. */
export const demoContinueLessonId = 'demo-lesson-2';

const demoRequiredLessonCount = demoCourse.modules
  .flatMap((module) => module.lessons)
  .filter((lesson) => lesson.requiredForCompletion).length;

/** Synthetic learner catalog built from the sample course, for tests and admin previews. */
export const demoCatalog: LearningCourseCatalogResponse = {
  active: [
    {
      access: {
        allowed: true,
        evaluatedAt: '2026-09-19T00:00:00.000Z',
        nextChangeAt: null,
        reason: 'ALLOWED',
      },
      description: demoCourse.description,
      id: demoCourse.id,
      publishedAt: demoCourse.publishedAt,
      slug: demoCourse.slug,
      subtitle: demoCourse.subtitle,
      thumbnailMediaId: null,
      title: demoCourse.title,
      progress: {
        completedRequiredLessons: 1,
        continueLessonId: demoContinueLessonId,
        courseId: demoCourse.id,
        courseRevision: demoCourse.courseRevision,
        currentRevisionCompleted: false,
        historicalCompletion: null,
        lastViewedAt: '2026-09-19T00:00:00.000Z',
        lessons: demoCourse.modules
          .flatMap((module) => module.lessons)
          .map((lesson, index) => ({
            completedAt: index === 0 ? '2026-09-18T12:30:00.000Z' : null,
            durationSeconds: null,
            lastViewedAt: index < 2 ? '2026-09-19T00:00:00.000Z' : null,
            lessonId: lesson.id,
            mediaVersionId: null,
            positionSeconds: 0,
            resumePositionSeconds: 0,
            startedAt: index < 2 ? '2026-09-18T12:00:00.000Z' : null,
            status: index === 0 ? 'COMPLETED' : index === 1 ? 'IN_PROGRESS' : 'NOT_STARTED',
          })),
        newRequiredLessons: 0,
        percent: Math.round(100 / demoRequiredLessonCount),
        requiredLessons: demoRequiredLessonCount,
      },
    },
  ],
  continueLearning: {
    courseId: demoCourse.id,
    courseSlug: demoCourse.slug,
    courseTitle: demoCourse.title,
    lessonId: demoContinueLessonId,
    lessonTitle: demoCourse.modules[0]!.lessons[1]!.title,
  },
  locked: [
    {
      access: {
        allowed: false,
        evaluatedAt: '2026-09-19T00:00:00.000Z',
        nextChangeAt: null,
        reason: 'NO_VALID_ENTITLEMENT',
      },
      description: 'การ์ดจำลองสถานะคอร์สที่ยังไม่ได้สมัคร ไม่ใช่คอร์สที่เปิดขายจริง',
      id: 'demo-locked-course',
      publishedAt: '2026-09-18T12:00:00.000Z',
      slug: 'demo-locked-course',
      subtitle: 'ตัวอย่างหน้าคอร์สล็อกใน LMS Next',
      thumbnailMediaId: null,
      title: 'คอร์สตัวอย่างที่ยังไม่เปิดสิทธิ์',
    },
  ],
};
