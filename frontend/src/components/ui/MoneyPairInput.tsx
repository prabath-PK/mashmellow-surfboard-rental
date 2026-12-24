import React, { useEffect, useRef, useState } from 'react';
import type { Currency } from '@mashmellow/shared';
import { lkrToUsd, usdToLkr } from '../../lib/currency.ts';
import { cn } from '../../lib/utils.ts';
import { Input } from './primitives.tsx';

type InputProps = Omit<React.InputHTMLAttributes<HTMLInputElement>, 'value' | 'onChange' | 'type'>;

interface MoneyPairInputProps extends InputProps {
  /** Amount in `currency`; this is the value that gets saved. */
  value: string;
  onChange: (value: string) => void;
  currency: Currency;
  /** LKR per 1 USD. */
  exchangeRate: number;
  /** Extra classes for the small "other currency" box. */
  pairClassName?: string;
  /** Placeholder for the other-currency box (e.g. a converted default). */
  pairPlaceholder?: string;
}

/**
 * A money input in the rental's currency with a linked box in the other
 * currency underneath. Typing in either box updates the other one; the value
 * passed to onChange is always in `currency`.
 */
export const MoneyPairInput: React.FC<MoneyPairInputProps> = ({
  value,
  onChange,
  currency,
  exchangeRate,
  pairClassName,
  pairPlaceholder,
  disabled,
  ...inputProps
}) => {
  const other: Currency = currency === 'USD' ? 'LKR' : 'USD';
  const toOther = (v: string) => (currency === 'USD' ? usdToLkr(v, exchangeRate) : lkrToUsd(v, exchangeRate));
  const fromOther = (v: string) => (currency === 'USD' ? lkrToUsd(v, exchangeRate) : usdToLkr(v, exchangeRate));

  const [otherText, setOtherText] = useState(() => toOther(value));
  // The value we last sent up from the other box. While `value` still equals
  // it, keep what the person typed instead of replacing it with a rounded figure.
  const emittedFromPair = useRef<string | null>(null);

  useEffect(() => {
    if (emittedFromPair.current !== null && emittedFromPair.current === value) return;
    emittedFromPair.current = null;
    setOtherText(toOther(value));
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [value, currency, exchangeRate]);

  const handleOther = (v: string) => {
    setOtherText(v);
    const converted = fromOther(v);
    if (v.trim() === '' || converted !== '') {
      emittedFromPair.current = converted;
      onChange(converted);
    }
  };

  const handleMain = (v: string) => {
    emittedFromPair.current = null;
    onChange(v);
  };

  return (
    <div className="space-y-1">
      <Input
        type="number"
        value={value}
        onChange={(e) => handleMain(e.target.value)}
        disabled={disabled}
        {...inputProps}
      />
      <label className="flex items-center gap-1.5 text-[11px] text-slate-500">
        <span>≈</span>
        <input
          type="number"
          step={other === 'USD' ? '0.01' : '1'}
          value={otherText}
          placeholder={pairPlaceholder}
          onChange={(e) => handleOther(e.target.value)}
          disabled={disabled}
          aria-label={`Amount in ${other}`}
          title={`Linked at 1 USD = ${exchangeRate} LKR`}
          className={cn(
            'h-7 w-24 rounded-md border border-slate-200 bg-white px-2 font-mono text-[11px] text-[#263238] focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-[#159A9C] disabled:bg-[#F5F7F6]',
            pairClassName,
          )}
        />
        <span className="font-semibold">{other}</span>
      </label>
    </div>
  );
};
