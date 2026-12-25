import { useEffect, useState } from 'react';
import { Fingerprint } from 'lucide-react';
import type { StaffUserPublic } from '@mashmellow/shared';
import {
  canUseBiometrics,
  disableBiometric,
  dismissOffer,
  enableBiometric,
  getSavedBiometric,
} from '../lib/biometric.ts';
import { Button, Modal } from './ui/primitives.tsx';

/**
 * Asked once, right after someone signs in with their PIN or password on a
 * phone that can do it: "Use fingerprint / face next time?"
 */
export function BiometricOffer({
  token,
  user,
  onClose,
}: {
  token: string;
  user: StaffUserPublic;
  onClose: (enabled: boolean) => void;
}) {
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState('');

  const turnOn = async () => {
    setBusy(true);
    setError('');
    const r = await enableBiometric(token, user);
    setBusy(false);
    if (r.ok) onClose(true);
    else if (!r.cancelled) setError(r.error);
  };

  return (
    <Modal
      open={true}
      onClose={() => {
        dismissOffer(user.id);
        onClose(false);
      }}
      title="Sign in faster next time?"
      maxWidthClass="max-w-sm"
    >
      <div className="space-y-4 text-sm">
        <div className="flex items-start gap-3">
          <span className="inline-flex h-11 w-11 shrink-0 items-center justify-center rounded-full bg-[#159A9C]/10">
            <Fingerprint className="w-6 h-6 text-[#159A9C]" />
          </span>
          <p className="text-[#263238]">
            Use this phone's <strong>fingerprint or face unlock</strong> to sign in as <strong>{user.name}</strong>, instead of
            typing your PIN.
          </p>
        </div>
        <p className="text-xs text-slate-500">
          Only turn this on for <strong>your own phone</strong>. Your fingerprint stays on the phone; the app never sees it. Your
          PIN keeps working too.
        </p>
        {error && (
          <div className="rounded-lg border border-[#DC2626]/30 bg-[#DC2626]/10 px-3 py-2 text-xs font-medium text-[#DC2626]">
            {error}
          </div>
        )}
        <div className="flex flex-col-reverse sm:flex-row gap-2">
          <Button
            variant="outline"
            className="flex-1"
            disabled={busy}
            onClick={() => {
              dismissOffer(user.id);
              onClose(false);
            }}
          >
            Not now
          </Button>
          <Button className="flex-1" disabled={busy} onClick={turnOn}>
            <Fingerprint className="w-4 h-4" />
            {busy ? 'Waiting for the phone...' : 'Turn on'}
          </Button>
        </div>
      </div>
    </Modal>
  );
}

/** Menu switch: turn fingerprint sign-in on or off for this phone. */
export function BiometricSetting({
  token,
  user,
  tone = 'light',
}: {
  token: string;
  user: StaffUserPublic;
  tone?: 'light' | 'navy';
}) {
  const [available, setAvailable] = useState(false);
  const [on, setOn] = useState(() => getSavedBiometric()?.userId === user.id);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState('');

  useEffect(() => {
    let live = true;
    void canUseBiometrics().then((ok) => live && setAvailable(ok));
    return () => {
      live = false;
    };
  }, []);

  if (!available || user.id <= 0) return null;

  const toggle = async () => {
    setBusy(true);
    setError('');
    if (on) {
      await disableBiometric(token);
      setOn(false);
    } else {
      const r = await enableBiometric(token, user);
      if (r.ok) setOn(true);
      else if (!r.cancelled) setError(r.error);
    }
    setBusy(false);
  };

  const navy = tone === 'navy';
  return (
    <div className="space-y-1">
      <button
        type="button"
        onClick={toggle}
        disabled={busy}
        className={`w-full flex items-center justify-between gap-2 rounded-lg border px-3 py-2 text-xs font-semibold disabled:opacity-60 ${
          navy
            ? 'border-white/25 bg-white/10 text-white hover:bg-white/20'
            : 'border-slate-200 bg-white text-[#263238] hover:bg-[#F5F7F6]'
        }`}
      >
        <span className="flex items-center gap-2">
          <Fingerprint className={`w-4 h-4 ${navy ? 'text-[#F2C078]' : 'text-[#159A9C]'}`} />
          Fingerprint sign-in
        </span>
        <span className={on ? (navy ? 'text-[#86EFAC]' : 'text-[#16A34A]') : navy ? 'text-slate-300' : 'text-slate-500'}>
          {busy ? '...' : on ? 'On · Turn off' : 'Turn on'}
        </span>
      </button>
      {error && <p className={`text-[11px] ${navy ? 'text-[#FCA5A5]' : 'text-[#DC2626]'}`}>{error}</p>}
    </div>
  );
}
