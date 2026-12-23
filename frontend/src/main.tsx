import { createRoot } from 'react-dom/client';
import { registerSW } from 'virtual:pwa-register';
import App from './App.tsx';
import './index.css';

registerSW({ immediate: true });

// Set only by the GitHub Pages build (.github/workflows/pages.yml). That site is
// static files with no server, so tell visitors why sign-in and data don't work.
const isStaticPreview = import.meta.env.VITE_PREVIEW_ONLY === 'true';

const PreviewBanner = () => (
  <div
    role="status"
    className="fixed inset-x-0 bottom-0 z-[100] bg-[#123B50] text-white text-xs sm:text-sm px-4 py-2.5 pb-[max(0.625rem,env(safe-area-inset-bottom))] text-center shadow-lg"
  >
    <span className="font-bold text-[#F2C078]">Preview only.</span> This is a design preview on GitHub Pages
    with no server behind it, so sign-in, boards, rentals and guest check-in don&apos;t work here.
  </div>
);

createRoot(document.getElementById('root')!).render(
  <>
    <App />
    {isStaticPreview && <PreviewBanner />}
  </>,
);
