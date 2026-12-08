import { useEffect, useState } from 'react';

import { nextAdminRequest } from './next-admin-api';
import { shop } from '@lms/shop';

import { discountPercent, priceLabel } from './public-catalog';

type Storefront = {
  category: string | null;
  badge: string | null;
  price: number | null;
  compareAtPrice: number | null;
  comingSoon: boolean;
};

type Form = {
  category: string;
  badge: string;
  price: string;
  compareAtPrice: string;
  comingSoon: boolean;
};

const toForm = (value: Storefront): Form => ({
  category: value.category ?? '',
  badge: value.badge ?? '',
  price: value.price == null ? '' : String(value.price),
  compareAtPrice: value.compareAtPrice == null ? '' : String(value.compareAtPrice),
  comingSoon: value.comingSoon,
});

const toNumber = (value: string) => (value.trim() === '' ? null : Number(value));

export function storefrontPayload(form: Form): Storefront {
  return {
    category: form.category.trim() || null,
    badge: form.badge.trim() || null,
    price: toNumber(form.price),
    compareAtPrice: toNumber(form.compareAtPrice),
    comingSoon: form.comingSoon,
  };
}

const storefrontPath = (courseId: string) =>
  `/api/admin/next/courses/${encodeURIComponent(courseId)}/storefront`;

/** Price and catalog details. Saved immediately; the price is also what Stripe Checkout charges. */
export function CourseStorefrontPanel({ courseId }: { courseId: string }) {
  const [form, setForm] = useState<Form | null>(null);
  const [saved, setSaved] = useState<Form | null>(null);
  const [status, setStatus] = useState<'idle' | 'saving' | 'saved' | 'error'>('idle');
  const [message, setMessage] = useState('');

  // The parent keys this panel by course, so switching courses remounts with fresh state.
  useEffect(() => {
    const controller = new AbortController();
    void nextAdminRequest<{ storefront: Storefront }>(
      storefrontPath(courseId),
      'GET',
      undefined,
      controller.signal,
    )
      .then((result) => {
        if (controller.signal.aborted) return;
        setForm(toForm(result.storefront));
        setSaved(toForm(result.storefront));
      })
      .catch((error: unknown) => {
        if (controller.signal.aborted) return;
        setStatus('error');
        setMessage(error instanceof Error ? error.message : 'โหลดข้อมูลหน้าร้านไม่สำเร็จ');
      });
    return () => controller.abort();
  }, [courseId]);

  if (!form) {
    return (
      <section className="next-admin-paper next-admin-storefront" aria-label="ข้อมูลหน้าร้าน">
        <h2>ราคาและหน้าร้าน</h2>
        <p role={status === 'error' ? 'alert' : 'status'}>
          {status === 'error' ? message : 'กำลังโหลด…'}
        </p>
      </section>
    );
  }

  const update = (patch: Partial<Form>) => {
    setForm({ ...form, ...patch });
    setStatus('idle');
  };
  const dirty = JSON.stringify(form) !== JSON.stringify(saved);
  const payload = storefrontPayload(form);
  const discount = discountPercent(payload);

  async function save() {
    if (!form) return;
    setStatus('saving');
    try {
      const result = await nextAdminRequest<{ storefront: Storefront }>(
        storefrontPath(courseId),
        'PUT',
        storefrontPayload(form),
      );
      setForm(toForm(result.storefront));
      setSaved(toForm(result.storefront));
      setStatus('saved');
      setMessage('บันทึกแล้ว ผู้เยี่ยมชมจะเห็นค่าใหม่ภายในประมาณ 1 นาที');
    } catch (error) {
      setStatus('error');
      setMessage(error instanceof Error ? error.message : 'บันทึกไม่สำเร็จ');
    }
  }

  return (
    <section className="next-admin-paper next-admin-storefront" aria-label="ข้อมูลหน้าร้าน">
      <h2>ราคาและหน้าร้าน</h2>
      <p className="next-admin-cover-help">
        ราคานี้แสดงในหน้าคอร์สและใช้เป็นยอดชำระใน Stripe Checkout (สกุลเงิน {shop.currency})
        คอร์สต้องตั้งเป็น “แสดงในรายการคอร์สสาธารณะ” และเผยแพร่แล้วจึงจะเห็น
      </p>
      <label>
        หมวด
        <input
          value={form.category}
          maxLength={40}
          placeholder="เช่น ธุรกิจ"
          onChange={(event) => update({ category: event.target.value })}
        />
      </label>
      <label>
        ป้ายบนรูปปก
        <input
          value={form.badge}
          maxLength={40}
          placeholder="เช่น ราคาเปิดตัว"
          onChange={(event) => update({ badge: event.target.value })}
        />
      </label>
      <label>
        ราคาขาย ({shop.currency})
        <input
          inputMode="numeric"
          type="number"
          min={0}
          value={form.price}
          placeholder="เช่น 990"
          onChange={(event) => update({ price: event.target.value })}
        />
      </label>
      <label>
        ราคาเต็มก่อนลด ({shop.currency} ไม่บังคับ)
        <input
          inputMode="numeric"
          type="number"
          min={0}
          value={form.compareAtPrice}
          placeholder="เช่น 1990"
          onChange={(event) => update({ compareAtPrice: event.target.value })}
        />
      </label>
      {discount !== null && payload.price != null && (
        <p className="next-admin-cover-help">
          จะแสดงเป็น {priceLabel(payload.price)} และป้าย “ลด {discount}%”
        </p>
      )}
      <label className="next-admin-check">
        <input
          type="checkbox"
          checked={form.comingSoon}
          onChange={(event) => update({ comingSoon: event.target.checked })}
        />
        แสดงเป็น “เร็ว ๆ นี้” (ซ่อนราคาและปุ่มซื้อ)
      </label>
      <button
        className="next-admin-save"
        type="button"
        disabled={!dirty || status === 'saving'}
        onClick={() => void save()}
      >
        {status === 'saving' ? 'กำลังบันทึก…' : 'บันทึกราคาและหน้าร้าน'}
      </button>
      {(status === 'saved' || status === 'error') && (
        <p role={status === 'error' ? 'alert' : 'status'}>{message}</p>
      )}
    </section>
  );
}
