import type { PeriodType } from './types.ts';

// Single source of truth for rental periods: their order and display names are
// used by every screen (rates, POS, fleet, guest kiosk), invoices and messages.
// Half-day is stored as 'CUSTOM' for compatibility with existing data.

/** Rental periods in display order. */
export const PERIOD_TYPES: readonly PeriodType[] = ['HOURLY', 'CUSTOM', 'DAILY', 'WEEKLY'];

export const PERIOD_LABELS: Record<PeriodType, string> = {
  HOURLY: 'Hourly',
  CUSTOM: 'Half-day',
  DAILY: 'Daily',
  WEEKLY: 'Weekly',
};

/** Default length of each period, shown as a hint in rate editors. */
export const PERIOD_DURATION_HINTS: Record<PeriodType, string> = {
  HOURLY: '1h',
  CUSTOM: '12h',
  DAILY: '24h',
  WEEKLY: '7d',
};

/** Display name for a stored period value, e.g. 'CUSTOM' -> 'Half-day'. */
export function periodLabel(period: string | null | undefined): string {
  if (!period) return '';
  return PERIOD_LABELS[period as PeriodType] ?? period;
}
