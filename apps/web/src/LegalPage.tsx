import { useEffect } from 'react';
import { shop } from '@lms/shop';
import { ShopBrand } from './ShopBrand';
import { ThemeToggle } from './Theme';
import {
  legalDocuments,
  legalEffectiveDate,
  legalSampleNotice,
  legalSampleNoticeShown,
  type LegalDocumentKind,
} from './legal';
import './legal.css';

export function LegalPage({
  kind,
  showSampleNotice = legalSampleNoticeShown(),
}: {
  kind: LegalDocumentKind;
  showSampleNotice?: boolean;
}) {
  const document = legalDocuments[kind];
  useEffect(() => {
    const previousTitle = window.document.title;
    window.document.title = `${document.title} | ${shop.shopName}`;
    return () => {
      window.document.title = previousTitle;
    };
  }, [document.title]);

  return (
    <div className="legal-page">
      <a className="skip-link" href="#legal-content">
        ข้ามไปเนื้อหา
      </a>
      <header className="legal-header">
        <ShopBrand href="/" label={`${shop.shopName} กลับหน้าแรก`} />
        <div className="legal-header-actions">
          <a
            href={
              shop.legal.contactEmail.trim()
                ? `mailto:${shop.legal.contactEmail.trim()}`
                : '/contact'
            }
          >
            ติดต่อเรา
          </a>
          <ThemeToggle />
        </div>
      </header>
      <main id="legal-content" className="legal-container">
        <nav className="legal-tabs" aria-label={`เอกสารของ ${shop.shopName}`}>
          <a href="/privacy" aria-current={kind === 'privacy' ? 'page' : undefined}>
            Privacy
          </a>
          <a href="/terms" aria-current={kind === 'terms' ? 'page' : undefined}>
            Terms
          </a>
        </nav>
        {showSampleNotice && (
          <aside className="legal-draft-note" role="note">
            <span>ตัวอย่าง</span>
            <p>{legalSampleNotice}</p>
          </aside>
        )}
        <div className="legal-intro">
          <p className="legal-eyebrow">
            {shop.shopName} / {document.english}
          </p>
          <h1>{document.title}</h1>
          <p>{document.intro}</p>
          <small>มีผลตั้งแต่วันที่ {legalEffectiveDate()}</small>
        </div>
        <div className="legal-layout">
          <aside className="legal-contents">
            <nav aria-label="สารบัญ">
              <h2>ในหน้านี้</h2>
              <ol>
                {document.sections.map((section) => (
                  <li key={section.id}>
                    <a href={`#${section.id}`}>{section.title}</a>
                  </li>
                ))}
              </ol>
            </nav>
          </aside>
          <article className="legal-body" aria-label={document.title}>
            {document.sections.map((section, index) => (
              <section key={section.id} id={section.id}>
                <h2>
                  <span>{String(index + 1).padStart(2, '0')}</span>
                  {section.title}
                </h2>
                {section.paragraphs.map((paragraph) => (
                  <p key={paragraph}>{paragraph}</p>
                ))}
                {section.items && (
                  <ul>
                    {section.items.map((item) => (
                      <li key={item}>{item}</li>
                    ))}
                  </ul>
                )}
              </section>
            ))}
          </article>
        </div>
        <footer className="legal-footer">
          <span>
            {shop.shopName} — {shop.tagline}
          </span>
          <a href="#legal-content">กลับด้านบน ↑</a>
        </footer>
      </main>
    </div>
  );
}
