import { createRoot } from 'react-dom/client';
import { registerSW } from 'virtual:pwa-register';
import App from './App.tsx';
import './index.css';

registerSW({ immediate: true });

// Set only by the GitHub Pages build (.github/workflows/pages.yml). That site is
// static files with no server, so it runs on built-in sample data instead.
const isStaticPreview = __DEMO_BUILD__;

const PreviewBanner = () => (
  <div
    role="status"
    className="fixed inset-x-0 bottom-0 z-[100] bg-[#123B50] text-white text-xs sm:text-sm px-4 py-2.5 pb-[max(0.625rem,env(safe-area-inset-bottom))] text-center shadow-lg"
  >
    <span className="font-bold text-[#F2C078]">Demo.</span> You are viewing sample data. Look around freely;
    changes are not saved.
  </div>
);

async function start() {
  if (isStaticPreview) {
    const { installDemoApi } = await import('./demo/mockApi.ts');
    installDemoApi();
  }
  createRoot(document.getElementById('root')!).render(
    <>
      <App />
      {isStaticPreview && <PreviewBanner />}
    </>,
  );
}

start();
