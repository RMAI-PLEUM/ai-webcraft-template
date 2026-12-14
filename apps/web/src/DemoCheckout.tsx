import { useEffect, useState } from 'react';
import { shop } from '@lms/shop';

import { loadSelfAccount } from './account-security';
import { courseExtras } from './course-art';
import { priceLabel } from './public-catalog';
import { ShopBrand } from './ShopBrand';
import './demo-checkout.css';

/*
 * A stand-in for Stripe Checkout while previewing templates on a local worker without Stripe
 * test keys. Dev builds only. It collects nothing: the card fields are disabled placeholders
 * and the page never creates an order, payment record or course access.
 */

type Summary = { course: { slug: string; title: string; price: number } };

export function demoCheckoutSlug(pathname: string): string | null {
  const match = /^\/demo-checkout\/([a-z0-9][a-z0-9-]*)\/?$/.exec(pathname);
  return match ? match[1]! : null;
}

export function DemoCheckout({ slug }: { slug: string }) {
  const [summary, setSummary] = useState<Summary | null>(null);
  const [state, setState] = useState<'loading' | 'ready' | 'missing'>('loading');
  const [email, setEmail] = useState('');
  const coursePage = `/courses/${encodeURIComponent(slug)}`;
  const extras = courseExtras(slug);
  const art = extras.checkoutImage ?? extras.cover ?? null;
  const details = extras.checkoutDetails?.trim();

  useEffect(() => {
    const controller = new AbortController();
    void fetch(`/api/local-demo/checkout/${encodeURIComponent(slug)}`, {
      cache: 'no-store',
      signal: controller.signal,
    })
      .then(async (response) => {
        if (!response.ok) throw new Error('UNAVAILABLE');
        return (await response.json()) as Summary;
      })
      .then((result) => {
        if (controller.signal.aborted) return;
        setSummary(result);
        setState('ready');
      })
      .catch(() => {
        if (!controller.signal.aborted) setState('missing');
      });
    void loadSelfAccount(controller.signal)
      .then((account) => setEmail(account.email))
      .catch(() => undefined);
    return () => controller.abort();
  }, [slug]);

  const total = summary ? priceLabel(summary.course.price) : '';
  return (
    <main className="demo-checkout">
      <header className="demo-checkout-top">
        <ShopBrand className="course-brand" href="/" label={`${shop.shopName} หน้าแรก`} />
        <span className="demo-checkout-flag">ข้อมูลตัวอย่าง · ไม่มีการตัดเงินจริง</span>
      </header>
      {state === 'loading' && <p role="status">กำลังเตรียมหน้าชำระเงิน…</p>}
      {state === 'missing' && (
        <section className="demo-checkout-panel">
          <h1>เปิดหน้าชำระเงินตัวอย่างไม่ได้</h1>
          <p>คอร์สนี้ยังขายไม่ได้ หรือร้านนี้ตั้งค่า Stripe ไว้แล้ว</p>
          <a href={coursePage}>กลับไปหน้าคอร์ส</a>
        </section>
      )}
      {state === 'ready' && summary && (
        <div className="demo-checkout-grid">
          <section className="demo-checkout-order" aria-labelledby="demo-order-title">
            <a className="demo-checkout-back" href={`${coursePage}?checkout=cancel`}>
              ← ยกเลิกและกลับไปหน้าคอร์ส
            </a>
            <p className="demo-checkout-shop">{shop.shopName}</p>
            <p className="demo-checkout-amount">{total}</p>
            {details && <p className="demo-checkout-details">{details}</p>}
            {art && (
              <img
                className={`demo-checkout-art${extras.checkoutImage ? ' is-promo' : ''}`}
                src={art}
                alt=""
              />
            )}
            <h2 id="demo-order-title">สรุปคำสั่งซื้อ</h2>
            <dl>
              <div>
                <dt>
                  {summary.course.title}
                  <small>คอร์สออนไลน์ · จำนวน 1</small>
                </dt>
                <dd>{total}</dd>
              </div>
              <div>
                <dt>ยอดรวมย่อย</dt>
                <dd>{total}</dd>
              </div>
              <div className="is-total">
                <dt>ยอดที่ต้องชำระ</dt>
                <dd>{total}</dd>
              </div>
            </dl>
          </section>
          <section className="demo-checkout-pay" aria-labelledby="demo-pay-title">
            <h1 id="demo-pay-title">ชำระเงิน</h1>
            <p className="demo-checkout-note">
              หน้านี้เป็นหน้าชำระเงินตัวอย่างสำหรับดูเทมเพลต ไม่มีการตัดเงิน ไม่สร้างคำสั่งซื้อ
              และไม่เปิดสิทธิ์เรียน ร้านจริงจะไปหน้าชำระเงินของ Stripe แทน
            </p>
            <label>
              อีเมล
              <input type="email" value={email} readOnly placeholder="อีเมลที่ใช้เข้าเรียน" />
            </label>
            <fieldset disabled aria-describedby="demo-card-note">
              <legend>ข้อมูลบัตร</legend>
              <input
                aria-label="หมายเลขบัตร"
                placeholder="•••• •••• •••• ••••"
                autoComplete="off"
              />
              <div>
                <input aria-label="วันหมดอายุ" placeholder="ดด / ปป" autoComplete="off" />
                <input aria-label="รหัส CVC" placeholder="CVC" autoComplete="off" />
              </div>
              <input aria-label="ชื่อบนบัตร" placeholder="ชื่อบนบัตร" autoComplete="off" />
            </fieldset>
            <p id="demo-card-note" className="demo-checkout-hint">
              ช่องข้อมูลบัตรปิดไว้ หน้าตัวอย่างนี้ไม่รับข้อมูลบัตรจริง
            </p>
            {shop.checkout?.message && (
              <p className="demo-checkout-message">{shop.checkout.message}</p>
            )}
            <button
              type="button"
              className="demo-checkout-submit"
              onClick={() => window.location.assign(`${coursePage}?checkout=success&practice=1`)}
            >
              ชำระเงิน {total}
            </button>
            <a className="demo-checkout-cancel" href={`${coursePage}?checkout=cancel`}>
              ยกเลิก
            </a>
          </section>
        </div>
      )}
    </main>
  );
}
