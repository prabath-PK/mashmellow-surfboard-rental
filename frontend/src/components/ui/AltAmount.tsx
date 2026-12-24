import React from 'react';
import type { Currency } from '@mashmellow/shared';
import { cn, formatMoney } from '../../lib/utils.ts';

interface AltAmountProps {
  /** Amount in `currency`. */
  amount: number;
  currency: Currency;
  /** LKR per 1 USD, used when `otherAmount` is not given. */
  exchangeRate?: number;
  /** The exact amount in the other currency (e.g. a saved LKR price), if known. */
  otherAmount?: number;
  /** Render as " (≈ …)" on the same line instead of a line underneath. */
  inline?: boolean;
  className?: string;
}

/** Small "≈ LKR 6,600" / "≈ $22.00" line showing an amount in the other currency. */
export const AltAmount: React.FC<AltAmountProps> = ({ amount, currency, exchangeRate, otherAmount, inline, className }) => {
  const other: Currency = currency === 'USD' ? 'LKR' : 'USD';
  let value = otherAmount;
  if (value === undefined) {
    if (!exchangeRate || !(exchangeRate > 0) || !Number.isFinite(Number(amount))) return null;
    value = currency === 'USD' ? Number(amount) * exchangeRate : Number(amount) / exchangeRate;
  }
  if (inline) {
    return (
      <span className={cn('font-normal text-slate-400 tabular-nums', className)}> (≈ {formatMoney(value, other)})</span>
    );
  }
  return (
    <span className={cn('block text-right text-[10px] font-normal text-slate-400 tabular-nums', className)}>
      ≈ {formatMoney(value, other)}
    </span>
  );
};
