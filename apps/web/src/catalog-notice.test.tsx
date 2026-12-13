import { renderToStaticMarkup } from 'react-dom/server';
import { describe, expect, it } from 'vitest';

import { CatalogNotice } from './site-pages';
import { emptyCatalog } from './use-catalog';

const refused = { catalog: emptyCatalog, status: 'error' as const, reload: () => undefined };

describe('the notice on the learner pages', () => {
  it('sends the shop owner to the course manager instead of reporting a fault', () => {
    const html = renderToStaticMarkup(
      <CatalogNotice state={{ ...refused, errorCode: 403, shopOwner: true }} />,
    );
    expect(html).toContain('href="/classroom"');
    expect(html).toContain('href="/admin/next?view=student"');
    expect(html).not.toContain('ไม่สำเร็จ');
  });

  it('still reports a real fault to everyone else', () => {
    const html = renderToStaticMarkup(<CatalogNotice state={{ ...refused, errorCode: 500 }} />);
    expect(html).toContain('โหลดคอร์สไม่สำเร็จ');
    expect(html).toContain('ลองอีกครั้ง');
  });
});
