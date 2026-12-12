import { readdirSync, readFileSync } from 'node:fs';

import { describe, expect, it } from 'vitest';

const site = readFileSync(new URL('../site.css', import.meta.url), 'utf8');
const gallery = readFileSync(new URL('./gallery.css', import.meta.url), 'utf8');
const streaming = readFileSync(new URL('./streaming.css', import.meta.url), 'utf8');
const styles = readFileSync(new URL('../styles.css', import.meta.url), 'utf8');
const player = readFileSync(new URL('../VideoPlayer.tsx', import.meta.url), 'utf8');

/** The declarations of the first rule whose selector list matches exactly. */
function rule(css: string, selector: string): string {
  const start = css.indexOf(`${selector} {`);
  expect(start, `rule ${selector}`).toBeGreaterThanOrEqual(0);
  return css.slice(start, css.indexOf('}', start));
}

describe('layout guards', () => {
  it('keeps the icon rail fixed in the classroom, beside the page tree (C1)', () => {
    // classroom.css makes .learning-app .learner-header sticky; the rail must outrank it.
    expect(rule(site, '.site-nav-rail,\n  .learning-app .site-nav-rail')).toContain(
      'position: fixed',
    );
  });

  it('keeps hidden slide titles inside their slide, so D3 never scrolls sideways', () => {
    expect(rule(gallery, '.gal-slide')).toContain('position: relative');
  });

  it('lets a classroom clip fill its stage edge to edge at 16:9, with no dark band around it', () => {
    expect(rule(site, '.kit-stage:not(.is-still)')).toContain('background: transparent');
    expect(rule(site, '.kit-stage > .protected-video')).toContain('margin: 0');
    const frame = rule(site, ':root .kit-stage .video-frame');
    expect(frame).toContain('width: min(100%, calc(var(--stage-max-height, 100vh) * 16 / 9))');
    expect(frame).toContain('aspect-ratio: 16 / 9');
    expect(frame).toContain('max-height: none');
    expect(frame).toContain('border-radius: inherit');
    // A1–A4: tall enough for a full-width clip under the 60px bar; no 78vh letterbox cap.
    expect(rule(streaming, '.stream-stage')).toContain('--stage-max-height: calc(100vh - 60px)');
    expect(streaming).not.toContain('.stream-stage video');
    // D3: the slide grows to the clip instead of squeezing it into black side bars.
    expect(rule(gallery, '.gal-slide-view:has(.kit-stage:not(.is-still))')).toContain(
      'height: auto',
    );
    expect(gallery).not.toContain('.gal-slide-view .gal-stage .video-frame');
  });

  it('covers the frame with the poster until the clip plays, then never crops the clip', () => {
    expect(player).toContain("media.paused && media.time === 0 ? ' is-unstarted' : ''");
    const poster = rule(styles, '.video-frame.is-unstarted video,\n.video-frame > .video-poster');
    expect(poster).toContain('object-fit: cover');
    expect(rule(styles, '.video-frame video')).toContain('object-fit: contain');
  });

  it('keeps the end of the phone classroom above the C1 tab bar', () => {
    const selector = "html[data-nav='rail'] .learning-app,\n  html[data-nav='rail'] .site-frame";
    expect(rule(site, selector)).toContain('padding-bottom: 72px');
  });

  it('gives every template rounded corners', () => {
    const themes = new URL('../../../../themes/', import.meta.url);
    const files = readdirSync(themes).filter((file) => /^[A-F]\d\.json$/.test(file));
    expect(files).toHaveLength(21);
    for (const file of files) {
      const theme = JSON.parse(readFileSync(new URL(file, themes), 'utf8')) as {
        tokens: { radius: string };
      };
      expect(Number.parseFloat(theme.tokens.radius), file).toBeGreaterThanOrEqual(14);
    }
  });

  it('keeps numbers and buttons off the faces in the covers', () => {
    // A3: the rank stands beside its cover instead of sliding under it.
    expect(rule(streaming, '.stream-rank')).not.toContain('margin-right: -');
    // A4: the slide buttons sit under the slide; the progress ring low in the corner.
    expect(rule(streaming, '.stream-carousel-controls')).not.toContain('position: absolute');
    expect(rule(streaming, '.stream-tile-ring')).toContain('bottom: 8px');
    // A course hero with designed art shows the whole picture.
    expect(rule(streaming, '.stream-detail-hero[data-titled] .stream-billboard-art')).toContain(
      'aspect-ratio: 3 / 2',
    );
    // A lesson's own picture fills its tile, with the number in the lower left corner.
    expect(rule(site, '.kit-lesson-photo')).toContain('object-position: 50% 12%');
    expect(rule(site, '.kit-lesson-badge')).toContain('left: max(6px, 5cqw)');
    // Without one, the course art is zoomed only enough to leave its title out.
    expect(rule(site, ".kit-lesson-strip[data-art='titled'] img")).toContain('scale(1.34)');
  });
});
