import { ShopBrand } from './ShopBrand';
import { ThemeToggle } from './Theme';
import './account-secondary.css';

/** Presentation only: the surrounding page retains its existing account flow. */
export function AccountPageBrand() {
  return (
    <div className="account-page-brand">
      <ShopBrand />
      <ThemeToggle />
    </div>
  );
}
