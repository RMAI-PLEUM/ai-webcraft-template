import { StrictMode } from 'react';
import { createRoot } from 'react-dom/client';
import { shop } from '@lms/shop';

import { App } from './App';
import { templateTheme, ThemeProvider } from './Theme';
import { applyShopTheme } from './shop-theme';
import { accountLinkEndsPreview, endThemePreview } from './shop-layout';
import '@fontsource-variable/noto-sans-thai/wght.css';
import './styles.css';
import './classroom.css';
import './theme.css';
import './members.css';
import './onboarding.css';
import './lms-next.css';
import './lms-next-admin.css';
import './shop-theme.css';
import './site.css';
import './community.css';
import './families/families.css';

const root = document.querySelector<HTMLDivElement>('#root');

if (!root) {
  throw new Error('Root element was not found');
}

// A set-password link must open its own page, even in a tab that was previewing a template.
if (import.meta.env.DEV && accountLinkEndsPreview(window.location.pathname, __LMS_DEMO__)) {
  endThemePreview();
}
document.documentElement.dataset.theme = templateTheme();
document.documentElement.dataset.lmsNext = 'true';
applyShopTheme();
document.title = shop.shopName;
createRoot(root).render(
  <StrictMode>
    <ThemeProvider>
      <App />
    </ThemeProvider>
  </StrictMode>,
);
