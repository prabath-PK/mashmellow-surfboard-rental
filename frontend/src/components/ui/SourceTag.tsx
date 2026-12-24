import type { RentalDetail } from '@mashmellow/shared';

const STYLES: Record<NonNullable<RentalDetail['source']>, { label: string; title: string; cls: string }> = {
  QR: { label: 'QR', title: 'Guest checked in by scanning the QR code', cls: 'bg-[#E0F2F1] text-[#00796B] border-[#80CBC4]' },
  COUNTER: { label: 'Counter', title: 'Registered at the counter and saved to the QR Queue', cls: 'bg-[#E8EEF2] text-[#123B50] border-[#B0C4D0]' },
  WALK_IN: { label: 'Walk-in', title: 'Rented straight from the POS', cls: 'bg-slate-100 text-slate-600 border-slate-300' },
};

/** Small tag showing where a rental came from: QR check-in, counter booking or walk-in. */
export function SourceTag({ source }: { source?: RentalDetail['source'] }) {
  if (!source) return null;
  const s = STYLES[source];
  return (
    <span title={s.title} className={`inline-flex items-center rounded border px-1.5 py-0.5 text-[10px] font-bold uppercase tracking-wide ${s.cls}`}>
      {s.label}
    </span>
  );
}
