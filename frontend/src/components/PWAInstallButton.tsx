import React, { useEffect, useState } from 'react';
import { Download, Smartphone, WifiOff } from 'lucide-react';

interface BeforeInstallPromptEvent extends Event {
  prompt: () => Promise<void>;
  userChoice: Promise<{ outcome: 'accepted' | 'dismissed'; platform: string }>;
}

export function usePWAInstall() {
  const [deferredPrompt, setDeferredPrompt] = useState<BeforeInstallPromptEvent | null>(null);
  const [isInstalled, setIsInstalled] = useState(false);
  const [isIOS, setIsIOS] = useState(false);

  useEffect(() => {
    const isStandalone =
      window.matchMedia('(display-mode: standalone)').matches ||
      (window.navigator as unknown as { standalone?: boolean }).standalone === true;
    setIsInstalled(isStandalone);

    const ua = window.navigator.userAgent.toLowerCase();
    const isIOSDevice =
      /iphone|ipad|ipod/.test(ua) || (/macintosh/.test(ua) && navigator.maxTouchPoints > 1);
    setIsIOS(isIOSDevice);

    const handleBeforeInstall = (e: Event) => {
      e.preventDefault();
      setDeferredPrompt(e as BeforeInstallPromptEvent);
    };
    const handleInstalled = () => {
      setIsInstalled(true);
      setDeferredPrompt(null);
    };

    window.addEventListener('beforeinstallprompt', handleBeforeInstall);
    window.addEventListener('appinstalled', handleInstalled);
    return () => {
      window.removeEventListener('beforeinstallprompt', handleBeforeInstall);
      window.removeEventListener('appinstalled', handleInstalled);
    };
  }, []);

  const install = async () => {
    if (!deferredPrompt) return false;
    await deferredPrompt.prompt();
    const { outcome } = await deferredPrompt.userChoice;
    if (outcome === 'accepted') {
      setIsInstalled(true);
      setDeferredPrompt(null);
      return true;
    }
    return false;
  };

  return { isInstallable: !!deferredPrompt, isInstalled, isIOS, install };
}

export const PWAInstallButton: React.FC<{
  showFallbackGuide?: boolean;
  tone?: 'navy' | 'light';
  compact?: boolean;
}> = ({ showFallbackGuide = false, tone = 'navy', compact = false }) => {
  const { isInstallable, isInstalled, isIOS, install } = usePWAInstall();
  const [showGuide, setShowGuide] = useState(false);

  if (isInstalled) return null;

  if (isInstallable) {
    return (
      <button
        type="button"
        onClick={install}
        className="inline-flex items-center gap-1.5 rounded-lg bg-[#159A9C] px-2.5 sm:px-3 py-1.5 text-xs font-semibold text-white hover:bg-[#118385] whitespace-nowrap shrink-0 min-h-[38px] sm:min-h-[36px]"
      >
        <Download className="w-3.5 h-3.5 shrink-0" />
        <span>{compact ? 'Install' : 'Install App'}</span>
      </button>
    );
  }

  if (isIOS || showFallbackGuide) {
    return (
      <>
        <button
          type="button"
          onClick={() => setShowGuide(true)}
          className={
            tone === 'navy'
              ? 'inline-flex items-center gap-1.5 rounded-lg border border-white/25 bg-white/10 px-2.5 sm:px-3 py-1.5 text-xs font-semibold text-white hover:bg-white/20 whitespace-nowrap shrink-0 min-h-[38px] sm:min-h-[36px]'
              : 'inline-flex items-center gap-1.5 rounded-lg border border-slate-200 bg-white px-3 py-2 text-xs font-semibold text-[#263238] hover:bg-[#F5F7F6] whitespace-nowrap shrink-0 min-h-[44px] sm:min-h-[36px]'
          }
        >
          <Smartphone className={`w-3.5 h-3.5 shrink-0 ${tone === 'navy' ? 'text-[#F2C078]' : 'text-[#159A9C]'}`} />
          <span>{compact ? 'Install' : isIOS ? 'Install iOS' : 'Add to Home Screen'}</span>
        </button>
        {showGuide && (
          <div className="fixed inset-0 z-50 flex items-end sm:items-center justify-center bg-[#123B50]/55 p-0 sm:p-4 text-[#263238]">
            <div className="w-full max-w-sm rounded-t-2xl sm:rounded-xl border border-slate-200 bg-white p-5 pb-[max(1.25rem,env(safe-area-inset-bottom))] shadow-xl">
              <div className="sm:hidden flex justify-center -mt-2 mb-3">
                <span className="h-1 w-10 rounded-full bg-slate-300" aria-hidden="true" />
              </div>
              <h3 className="text-base font-bold text-[#123B50]">Install Mashmellow POS App</h3>
              {isIOS ? (
                <p className="mt-2 text-sm text-slate-600 leading-relaxed">
                  1. Tap the <strong>Share</strong> icon in Safari.<br />
                  2. Scroll down and select <strong>Add to Home Screen</strong>.<br />
                  3. Tap <strong>Add</strong> to launch full-screen like a native app.
                </p>
              ) : (
                <p className="mt-2 text-sm text-slate-600 leading-relaxed">
                  Open your browser menu (<strong className="font-mono">⋮</strong>) and tap{' '}
                  <strong>Install app</strong> or <strong>Add to Home screen</strong> to launch Mashmellow POS full-screen.
                </p>
              )}
              <button
                type="button"
                onClick={() => setShowGuide(false)}
                className="mt-4 w-full min-h-[44px] rounded-lg bg-[#159A9C] hover:bg-[#118385] py-3 text-sm font-semibold text-white"
              >
                Got it
              </button>
            </div>
          </div>
        )}
      </>
    );
  }

  return null;
};

export const OfflineIndicator: React.FC = () => {
  const [isOnline, setIsOnline] = useState(typeof navigator !== 'undefined' ? navigator.onLine : true);

  useEffect(() => {
    const on = () => setIsOnline(true);
    const off = () => setIsOnline(false);
    window.addEventListener('online', on);
    window.addEventListener('offline', off);
    return () => {
      window.removeEventListener('online', on);
      window.removeEventListener('offline', off);
    };
  }, []);

  if (isOnline) return null;

  return (
    <div className="fixed bottom-[calc(4.75rem+env(safe-area-inset-bottom))] lg:bottom-4 left-3 right-3 sm:right-auto z-50 flex items-center justify-center sm:justify-start gap-2 rounded-lg bg-[#D97706] px-3 py-2 text-xs font-semibold text-white shadow-lg">
      <WifiOff className="w-3.5 h-3.5 shrink-0" />
      <span>Offline Mode — Viewing cached data</span>
    </div>
  );
};
