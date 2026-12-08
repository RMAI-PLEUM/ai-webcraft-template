/** `demo` is the public read-only template demo: every visitor is the sample student. */
export type AppEnvironment = 'local' | 'staging' | 'production' | 'demo';
export type ErrorCategory = 'validation' | 'authorization' | 'dependency' | 'invariant' | 'unknown';

export const PASSWORD_MIN_LENGTH = 6;
export const PASSWORD_MAX_LENGTH = 128;

export type HealthStatus = 'ok' | 'degraded';
export type ReadinessStatus = 'ready' | 'not_ready';

export interface HealthResponse {
  environment: AppEnvironment;
  requestId: string;
  service: string;
  status: HealthStatus;
  timestamp: string;
}

export interface ReadinessResponse extends Omit<HealthResponse, 'status'> {
  checks: {
    database: ReadinessStatus;
  };
  status: ReadinessStatus;
}

export interface ApiErrorBody {
  error: {
    category: ErrorCategory;
    code: string;
    message: string;
    requestId: string;
  };
}

export type CourseStatus = 'ARCHIVED' | 'DRAFT' | 'PUBLISHED';
export type CourseVisibility = 'LISTED' | 'UNLISTED';

export type LessonContentBlock =
  | { level: 2 | 3; text: string; type: 'heading' }
  | { text: string; type: 'paragraph' }
  | { items: string[]; style: 'ordered' | 'unordered'; type: 'list' }
  | { alt: string; mediaId: string; type: 'image' }
  | { text: string; type: 'link'; url: string };

/** Reading pace and practice time behind a text lesson's estimate. */
export const LESSON_READING_CHARS_PER_MINUTE = 200;
export const LESSON_SECONDS_PER_STEP = 90;

/**
 * How long a lesson takes, in seconds. A lesson with a video takes the video's own length.
 * Without one it takes the minutes the teacher set (estimatedMinutes); failing that, it is
 * estimated from its words and practice steps: its text at LESSON_READING_CHARS_PER_MINUTE, plus
 * LESSON_SECONDS_PER_STEP for each listed step, rounded to whole minutes between 3 and 25. The
 * public outline, its course total and every classroom list use this one rule, so a lesson shows
 * the same time everywhere.
 */
export function lessonDurationSeconds(lesson: {
  content: readonly LessonContentBlock[];
  estimatedMinutes?: number | null | undefined;
  summary?: string | null | undefined;
  videoSeconds?: number | null | undefined;
}): number {
  if (lesson.videoSeconds && lesson.videoSeconds > 0) return lesson.videoSeconds;
  if (lesson.estimatedMinutes && lesson.estimatedMinutes > 0) return lesson.estimatedMinutes * 60;
  let characters = lesson.summary?.length ?? 0;
  let steps = 0;
  for (const block of lesson.content) {
    if (block.type === 'list') {
      steps += block.items.length;
      characters += block.items.join('').length;
    } else if (block.type !== 'image') {
      characters += block.text.length;
    }
  }
  const minutes = Math.round(
    characters / LESSON_READING_CHARS_PER_MINUTE + (steps * LESSON_SECONDS_PER_STEP) / 60,
  );
  return Math.max(3, Math.min(25, minutes)) * 60;
}

export interface CourseLesson {
  content: LessonContentBlock[];
  /** Minutes a lesson without a video takes, when the teacher set them. */
  estimatedMinutes?: number | null;
  id: string;
  moduleId: string;
  requiredForCompletion: boolean;
  slug: string;
  sortOrder: number;
  status: CourseStatus;
  summary: string;
  title: string;
  videoMediaId: string | null;
  /** Length of the lesson video, when the published lesson has a ready one. */
  videoDurationSeconds?: number | null;
}

export interface CourseModule {
  description: string;
  id: string;
  lessons: CourseLesson[];
  sortOrder: number;
  status: CourseStatus;
  title: string;
}

export interface CourseTree {
  description: string;
  id: string;
  modules: CourseModule[];
  publishedAt: string | null;
  slug: string;
  status: CourseStatus;
  subtitle: string | null;
  thumbnailMediaId: string | null;
  title: string;
  visibility: CourseVisibility;
}

export interface PublishedCourseTree extends CourseTree {
  courseRevision: number;
  publication: number;
  publishedAt: string;
  status: 'PUBLISHED';
}

export interface LearningCourseResponse {
  access: CourseAccessDecision;
  course: PublishedCourseTree;
  progress: CourseProgressSummary;
}

export type AccessReason =
  | 'ACCOUNT_BLOCKED'
  | 'ALLOWED'
  | 'ENTITLEMENT_EXPIRED'
  | 'ENTITLEMENT_NOT_STARTED'
  | 'NO_VALID_ENTITLEMENT'
  | 'RESOURCE_BLOCKED'
  | 'RESOURCE_UNAVAILABLE'
  | 'USER_BLOCKED';

export interface CourseAccessDecision {
  allowed: boolean;
  evaluatedAt: string;
  nextChangeAt: string | null;
  reason: AccessReason;
}

export interface LearningCourseSummary {
  access: CourseAccessDecision;
  description: string;
  id: string;
  publishedAt: string;
  slug: string;
  subtitle: string | null;
  thumbnailMediaId: string | null;
  title: string;
  progress?: CourseProgressSummary;
}

export interface LearningCourseCatalogResponse {
  active: LearningCourseSummary[];
  continueLearning?: ContinueLearningTarget | null;
  locked: LearningCourseSummary[];
}

export type LessonProgressStatus = 'COMPLETED' | 'IN_PROGRESS' | 'NOT_STARTED';

export interface LessonProgressView {
  completedAt: string | null;
  durationSeconds: number | null;
  lastViewedAt: string | null;
  lessonId: string;
  mediaVersionId: string | null;
  positionSeconds: number;
  resumePositionSeconds: number;
  startedAt: string | null;
  status: LessonProgressStatus;
}

export interface ContinueLearningTarget {
  courseId: string;
  courseSlug: string;
  courseTitle: string;
  lessonId: string;
  lessonTitle: string;
}

export interface HistoricalCourseCompletion {
  completedAt: string;
  courseRevision: number;
}

export interface CourseProgressSummary {
  completedRequiredLessons: number;
  continueLessonId: string | null;
  courseId: string;
  courseRevision: number;
  currentRevisionCompleted: boolean;
  historicalCompletion: HistoricalCourseCompletion | null;
  lastViewedAt: string | null;
  lessons: LessonProgressView[];
  newRequiredLessons: number;
  percent: number;
  requiredLessons: number;
}

export interface LessonStartResponse {
  playbackSessionId: string | null;
  progress: LessonProgressView;
}

export interface ProgressCheckpointResponse {
  accepted: boolean;
  progress: LessonProgressView;
}

export interface LessonCompletionResponse {
  courseProgress: CourseProgressSummary;
  nextLessonId: string | null;
  progress: LessonProgressView;
}

export interface AdminLearningCourseView {
  completedAt: string | null;
  completedLessons: number;
  completedRequiredLessons: number;
  courseId: string;
  historicalCompletions: HistoricalCourseCompletion[];
  lastViewedAt: string | null;
  lastViewedLessonId: string | null;
  lastViewedLessonTitle: string | null;
  percent: number;
  requiredLessons: number;
  title: string;
}

export interface AdminLearningView {
  courses: AdminLearningCourseView[];
  userId: string;
}

export type ProvisioningStatus =
  'COMPLETED' | 'FAILED_RETRYABLE' | 'IN_PROGRESS' | 'PENDING' | 'REVIEW_REQUIRED';

export interface ProvisioningListItem {
  accountState: string | null;
  completedAt: string | null;
  correlationId: string;
  expectedResourceCount: number;
  grantedResourceCount: number;
  id: string;
  lastErrorCode: string | null;
  offerCode: string;
  orderReference: string;
  purchaseId: string;
  recipientEmail: string;
  recipientName: string | null;
  status: ProvisioningStatus;
  updatedAt: string;
}

export interface AdminProvisioningListResponse {
  items: ProvisioningListItem[];
}

export interface AdminProvisioningCasesResponse {
  cases: Array<{
    id: string;
    purchaseId: string | null;
    eventId: string | null;
    caseType: string;
    openedAt: string;
    communication?: { jobId: string; category: string; reasonCode: string | null };
  }>;
}

export interface AdminProvisioningDetailResponse {
  cases: Array<{
    caseType: string;
    id: string;
    openedAt: string;
    resolvedAt: string | null;
    status: 'OPEN' | 'RESOLVED';
  }>;
  events: Array<{
    attemptCount: number;
    eventId: string;
    eventType: string;
    lastErrorCode: string | null;
    processedAt: string | null;
    receivedAt: string;
    status: string;
  }>;
  provisioning: ProvisioningListItem & {
    accountCreated: boolean;
    activationRequested: boolean;
    orderId: string;
    purchaserEmail: string;
    recipientUserId: string | null;
  };
  resources: Array<{
    entitlementId: string | null;
    id: string;
    resourceCode: string | null;
    resourceId: string;
    resourceType: 'COURSE';
    sourceId: string;
    status: string;
  }>;
}

export interface VideoPlaybackGrant {
  contentLength: number;
  expiresAt: string;
  mediaVersionId: string;
  refreshAt: string;
  url: string;
  /** Present only when reviewed R2 renditions exist for this exact active version. */
  qualities?: Array<{ contentLength: number; height: number; url: string }>;
}

export type MediaType = 'FILE' | 'IMAGE' | 'VIDEO';
export type MediaStatus =
  'ACTIVE' | 'ARCHIVED' | 'FAILED' | 'READY' | 'UNUSED' | 'UPLOADED' | 'UPLOADING' | 'VALIDATING';
export type MediaPurpose = 'DELIVERY' | 'MASTER' | 'PROTECTED_FILE';

export interface MediaObjectSummary {
  contentType: string;
  id: string;
  purpose: MediaPurpose;
  sizeBytes: number | null;
  status: MediaStatus | 'DELETED' | 'QUARANTINED';
}

export interface MediaVersionSummary {
  audioCodec: string | null;
  createdAt: string;
  durationSeconds: number | null;
  height: number | null;
  id: string;
  objects: MediaObjectSummary[];
  resumeCompatible: boolean;
  status: MediaStatus;
  versionNumber: number;
  videoCodec: string | null;
  width: number | null;
}

export interface MediaLibraryItem {
  activeVersionId: string | null;
  createdAt: string;
  displayName: string;
  id: string;
  mediaType: MediaType;
  originalFilename: string | null;
  referenceCount: number;
  status: MediaStatus;
  updatedAt: string;
  versionCount: number;
}

export interface MediaLibraryResponse {
  media: MediaLibraryItem[];
}

export interface MediaDetailResponse {
  item: MediaLibraryItem;
  versions: MediaVersionSummary[];
}

export interface MediaOperationalMetrics {
  deliveryBytes: number;
  failedUploadAttempts: number;
  failedOrExpiredUploads: number;
  masterBytes: number;
  objectCount: number;
  orphanAbortedUploads: number;
  orphanMultipartUploads: number;
  playbackAuthorizations: number;
  protectedFileBytes: number;
  protectedFileDownloads: number;
  uploadAttempts: number;
}

export interface ProtectedDownloadGrant {
  expiresAt: string;
  filename: string;
  mediaVersionId: string;
  url: string;
}

export interface CourseProtectedResource {
  displayName: string;
  mediaId: string;
}

/** Community feed (layout D). Text only; the API stores plain text and clients escape it. */
export const COMMUNITY_POST_MAX_LENGTH = 2000;
export const COMMUNITY_REPLY_MAX_LENGTH = 1000;

export interface CommunityAuthor {
  displayName: string;
  id: string;
  /** True for the shop owner/admins: their posts render as "ประกาศจาก<shortName>". */
  isTeacher: boolean;
}

export interface CommunityReply {
  author: CommunityAuthor;
  body: string;
  canDelete: boolean;
  createdAt: string;
  id: string;
}

export interface CommunityPost {
  author: CommunityAuthor;
  body: string;
  canDelete: boolean;
  canPin: boolean;
  createdAt: string;
  id: string;
  pinned: boolean;
  replies: CommunityReply[];
}

export interface CommunityFeedResponse {
  posts: CommunityPost[];
  viewer: CommunityAuthor;
}

export interface CommunityPostRequest {
  body: string;
}

export interface CommunityPinRequest {
  pinned: boolean;
}
