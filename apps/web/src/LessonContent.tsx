import type { LessonContentBlock } from '@lms/contracts';
import { lessonLinkLabel } from './lesson-link-label';

export function splitLessonParagraphs(text: string): string[] {
  // Imported author paragraphs retain blank-line boundaries inside a stable block.
  // Keep single line breaks and all original wording; never infer breaks from punctuation.
  return text.split(/\r?\n[\t ]*\r?\n/);
}

/** Only YouTube's own watch, share and embed links become a player. */
export function youtubeVideoId(url: string): string | null {
  let parsed: URL;
  try {
    parsed = new URL(url);
  } catch {
    return null;
  }
  if (parsed.protocol !== 'https:') return null;
  const host = parsed.hostname.replace(/^(www|m)\./, '');
  const id =
    host === 'youtu.be'
      ? parsed.pathname.slice(1)
      : host === 'youtube.com' && parsed.pathname === '/watch'
        ? parsed.searchParams.get('v')
        : host === 'youtube.com' && parsed.pathname.startsWith('/embed/')
          ? parsed.pathname.slice('/embed/'.length)
          : null;
  return id && /^[\w-]{11}$/.test(id) ? id : null;
}

interface ContentContext {
  courseSlug: string;
  lessonId: string;
  previewMode: boolean;
  lessonTitle?: string;
  /** Free-preview lesson: images come from the preview route, not the entitled one. */
  freePreview?: boolean;
  /** Optional custom image route and heading anchors for a table of contents. */
  imageSrc?: (mediaId: string) => string;
  headingId?: (index: number) => string;
  /** When set, a YouTube link plays in place; otherwise it stays a resource button. */
  embedYouTube?: boolean;
}

function ContentBlock({
  block,
  before,
  lessonTitle = '',
  courseSlug,
  lessonId,
  previewMode,
  freePreview = false,
  imageSrc,
  headingId,
  embedYouTube = false,
  index,
}: ContentContext & {
  block: LessonContentBlock;
  before: string;
  index: number;
}) {
  if (block.type === 'image') {
    const path = imageSrc
      ? imageSrc(block.mediaId)
      : previewMode
        ? `/api/admin/media/${encodeURIComponent(block.mediaId)}/image-preview`
        : `/api/learning/courses/${encodeURIComponent(courseSlug)}/${freePreview ? 'preview' : 'lessons'}/${encodeURIComponent(lessonId)}/images/${encodeURIComponent(block.mediaId)}`;
    return <img className="lesson-image" src={path} alt={block.alt} loading="lazy" />;
  }
  if (block.type === 'heading')
    return block.level === 2 ? (
      <h2 id={headingId?.(index)}>{block.text}</h2>
    ) : (
      <h3 id={headingId?.(index)}>{block.text}</h3>
    );
  if (block.type === 'paragraph') {
    const paragraphs = splitLessonParagraphs(block.text);
    return (
      <div className="lesson-paragraph-block">
        {paragraphs.map((text, index) => (
          <p key={index}>{text}</p>
        ))}
      </div>
    );
  }
  if (block.type === 'link') {
    const videoId = embedYouTube ? youtubeVideoId(block.url) : null;
    if (videoId) {
      return (
        <div className="embed-video">
          <iframe
            src={`https://www.youtube.com/embed/${videoId}`}
            title={block.text}
            loading="lazy"
            allow="accelerometer; clipboard-write; encrypted-media; gyroscope; picture-in-picture; web-share"
            allowFullScreen
            referrerPolicy="strict-origin-when-cross-origin"
          />
        </div>
      );
    }
    return (
      <div className="lesson-resource-action">
        <a className="lesson-resource-button" href={block.url} rel="noreferrer" target="_blank">
          {lessonLinkLabel(block, before, lessonTitle)}
        </a>
      </div>
    );
  }
  const List = block.style === 'ordered' ? 'ol' : 'ul';
  return (
    <List>
      {block.items.map((item, index) => (
        <li key={index}>{item}</li>
      ))}
    </List>
  );
}

export function LessonContent({
  blocks,
  ...context
}: ContentContext & { blocks: LessonContentBlock[] }) {
  return (
    <div className="lesson-content">
      {blocks.map((block, index) => {
        const previous = blocks[index - 1];
        return (
          <ContentBlock
            {...context}
            block={block}
            before={previous && 'text' in previous ? previous.text : ''}
            index={index}
            key={`${context.lessonId}-${block.type}-${index}`}
          />
        );
      })}
    </div>
  );
}
