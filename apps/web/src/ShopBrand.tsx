import type { MouseEventHandler } from 'react';
import { shop } from '@lms/shop';

/** Brand lockup from shop.config.json: the logo mark and the shop name. */
export function ShopBrand({
  className = '',
  href = '/courses',
  label = `${shop.shopName} คอร์สเรียน`,
  onClick,
}: {
  className?: string;
  href?: string;
  label?: string;
  onClick?: MouseEventHandler<HTMLAnchorElement> | undefined;
}) {
  return (
    <a
      className={`shop-brand ${className}`.trim()}
      href={href}
      aria-label={label}
      onClick={onClick}
    >
      <span className="shop-brand-mark" aria-hidden="true">
        <img className="shop-brand-logo" src={shop.logo.mark} alt="" width={40} height={40} />
      </span>
      <div className="shop-brand-name">
        <strong>{shop.shopName}</strong>
      </div>
    </a>
  );
}
