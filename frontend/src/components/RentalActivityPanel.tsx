import { useState } from 'react';
import { ChevronDown, ChevronUp, History } from 'lucide-react';
import type { RentalActivityEntry, RentalActivityStep } from '@mashmellow/shared';
import { formatDateTime } from '../lib/utils.ts';

/** SQLite stores UTC without a zone; add one so the browser shows local time. */
function utc(at: string): string {
  return /[zZ]|[+-]\d\d:?\d\d$/.test(at) ? at : `${at.replace(' ', 'T')}Z`;
}

/** Small tag: QR when the guest did it on their phone, Counter when staff did it. */
export function ChannelTag({ channel }: { channel: RentalActivityEntry['channel'] }) {
  return channel === 'QR' ? (
    <span
      title="Done by the guest through the QR check-in or guest pass"
      className="inline-flex items-center rounded border px-1 py-px text-[9px] font-bold uppercase tracking-wide bg-[#E0F2F1] text-[#00796B] border-[#80CBC4]"
    >
      QR
    </span>
  ) : (
    <span
      title="Done by staff at the counter"
      className="inline-flex items-center rounded border px-1 py-px text-[9px] font-bold uppercase tracking-wide bg-[#E8EEF2] text-[#123B50] border-[#B0C4D0]"
    >
      Counter
    </span>
  );
}

const MAIN_STEPS: Array<{ step: RentalActivityStep; label: string; waiting: string }> = [
  { step: 'REGISTERED', label: 'Registered', waiting: '—' },
  { step: 'BOARDS_ASSIGNED', label: 'Boards assigned', waiting: 'Not yet' },
  { step: 'HANDED_OVER', label: 'Handed over', waiting: 'Not yet' },
  { step: 'COLLECTED', label: 'Collected', waiting: 'Not yet' },
];

/** Names in the order they first appear, each once. */
function uniqueNames(entries: RentalActivityEntry[]): string[] {
  return [...new Set(entries.map((e) => e.actor_name))];
}

/**
 * Who did what on a rental: the four main steps at a glance (registered,
 * boards assigned, handed over, collected) with the person's name and a QR or
 * Counter tag, and the full history underneath.
 */
export function RentalActivityPanel({ activity }: { activity?: RentalActivityEntry[] }) {
  const [open, setOpen] = useState(false);
  if (!activity) return null;

  return (
    <div className="rounded-lg border border-slate-200 bg-white">
      <div className="grid grid-cols-2 sm:grid-cols-4 sm:divide-x divide-slate-100">
        {MAIN_STEPS.map((s, i) => {
          const done = activity.filter((e) => e.step === s.step);
          const names = uniqueNames(done);
          const channels = [...new Set(done.map((e) => e.channel))];
          const last = done[done.length - 1];
          return (
            <div key={s.step} className="px-3 py-2.5 min-w-0">
              <p className="text-[10px] font-bold uppercase tracking-wide text-slate-500 flex items-center gap-1.5">
                <span
                  className={`inline-flex h-4 w-4 items-center justify-center rounded-full text-[9px] ${
                    done.length ? 'bg-[#159A9C] text-white' : 'bg-slate-200 text-slate-500'
                  }`}
                >
                  {i + 1}
                </span>
                {s.label}
              </p>
              {done.length ? (
                <>
                  <p className="mt-1 text-xs font-semibold text-[#123B50] truncate" title={names.join(', ')}>
                    {names.join(', ')}
                  </p>
                  <div className="mt-0.5 flex flex-wrap items-center gap-1 text-[10px] text-slate-500">
                    {channels.map((c) => (
                      <ChannelTag key={c} channel={c} />
                    ))}
                    <span className="tabular-nums">{formatDateTime(utc(last.at))}</span>
                  </div>
                </>
              ) : (
                <p className="mt-1 text-xs text-slate-400">{s.waiting}</p>
              )}
            </div>
          );
        })}
      </div>

      {activity.length > 0 && (
        <>
          <button
            type="button"
            onClick={() => setOpen((v) => !v)}
            className="w-full flex items-center justify-between gap-2 border-t border-slate-100 px-3 py-2 text-[11px] font-semibold text-[#159A9C] hover:bg-[#F5F7F6]"
          >
            <span className="flex items-center gap-1.5">
              <History className="w-3.5 h-3.5" />
              Who did what ({activity.length})
            </span>
            {open ? <ChevronUp className="w-3.5 h-3.5" /> : <ChevronDown className="w-3.5 h-3.5" />}
          </button>
          {open && (
            <ol className="border-t border-slate-100 divide-y divide-slate-100">
              {activity.map((e, idx) => (
                <li key={idx} className="px-3 py-2 flex items-start justify-between gap-3 text-xs">
                  <div className="min-w-0">
                    <p className="font-semibold text-[#263238]">
                      {e.label}
                      {e.detail && <span className="font-normal text-slate-500"> · {e.detail}</span>}
                    </p>
                    <p className="mt-0.5 flex items-center gap-1.5 text-[11px] text-slate-600">
                      <ChannelTag channel={e.channel} />
                      <span className="font-medium text-[#123B50]">{e.actor_name}</span>
                      {e.actor_kind === 'GUEST' && <span className="text-slate-400">(guest)</span>}
                    </p>
                  </div>
                  <span className="shrink-0 text-[11px] text-slate-500 tabular-nums">{formatDateTime(utc(e.at))}</span>
                </li>
              ))}
            </ol>
          )}
        </>
      )}
    </div>
  );
}

const SHORT_STEPS: Array<{ step: RentalActivityStep; label: string; title: string }> = [
  { step: 'REGISTERED', label: 'Reg', title: 'Registered' },
  { step: 'BOARDS_ASSIGNED', label: 'Boards', title: 'Boards assigned' },
  { step: 'HANDED_OVER', label: 'Out', title: 'Handed over' },
  { step: 'COLLECTED', label: 'In', title: 'Collected' },
];

/**
 * One short line for rental cards: "Reg Anna · Boards Ben · Out Cara · In —".
 * A step the guest did on their phone gets a small QR tag.
 */
export function RentalWhoLine({ activity, className = '' }: { activity?: RentalActivityEntry[]; className?: string }) {
  if (!activity) return null;
  const parts = SHORT_STEPS.map((s) => {
    const done = activity.filter((e) => e.step === s.step);
    const names = uniqueNames(done);
    return { ...s, names, byGuest: done.some((e) => e.channel === 'QR') };
  });
  const title = parts.map((p) => `${p.title}: ${p.names.join(', ') || 'not yet'}`).join('\n');
  return (
    <p title={title} className={`flex flex-wrap items-center gap-x-1.5 gap-y-0.5 text-[10px] text-slate-500 ${className}`}>
      {parts.map((p, i) => (
        <span key={p.step} className="inline-flex items-center gap-1 min-w-0">
          {i > 0 && <span className="text-slate-300">·</span>}
          <span className="uppercase tracking-wide text-slate-400">{p.label}</span>
          {p.names.length ? (
            <span className="font-semibold text-[#123B50] truncate max-w-[9rem]">{p.names.join(', ')}</span>
          ) : (
            <span className="text-slate-300">—</span>
          )}
          {p.byGuest && <ChannelTag channel="QR" />}
        </span>
      ))}
    </p>
  );
}
