import React, { useMemo, useState } from 'react';
import { Input } from './ui/primitives.tsx';
import { NATIONALITIES } from '../lib/countries.ts';

const SHORTCUT_ALIASES: Record<string, string> = {
  uk: 'United Kingdom',
  gb: 'United Kingdom',
  usa: 'United States',
  us: 'United States',
  uae: 'United Arab Emirates',
  aus: 'Australia',
  nz: 'New Zealand',
  sl: 'Sri Lanka',
  lk: 'Sri Lanka',
};

interface NationalityInputProps {
  id: string;
  value: string;
  onChange: (value: string) => void;
  placeholder?: string;
  required?: boolean;
}

export const NationalityInput: React.FC<NationalityInputProps> = ({
  id,
  value,
  onChange,
  placeholder = 'e.g. Australia, Sri Lanka',
  required = false,
}) => {
  const [open, setOpen] = useState(false);
  const [activeIndex, setActiveIndex] = useState(0);

  const suggestions = useMemo(() => {
    const q = value.trim().toLowerCase();
    if (!q) return [];
    const aliasHit = SHORTCUT_ALIASES[q];
    const startsWith: string[] = [];
    const includes: string[] = [];

    for (const country of NATIONALITIES) {
      const lower = country.toLowerCase();
      if (lower === q) continue;
      if (lower.startsWith(q)) {
        startsWith.push(country);
      } else if (lower.includes(q)) {
        includes.push(country);
      }
    }

    const combined = [...startsWith, ...includes];
    if (aliasHit && aliasHit.toLowerCase() !== q && !combined.includes(aliasHit)) {
      combined.unshift(aliasHit);
    } else if (aliasHit && combined.includes(aliasHit)) {
      combined.splice(combined.indexOf(aliasHit), 1);
      combined.unshift(aliasHit);
    }
    return combined.slice(0, 8);
  }, [value]);

  const showDropdown = open && value.trim().length > 0 && suggestions.length > 0;

  const pick = (country: string) => {
    onChange(country);
    setOpen(false);
    setActiveIndex(0);
  };

  const handleKeyDown = (e: React.KeyboardEvent<HTMLInputElement>) => {
    if (!showDropdown) return;
    if (e.key === 'ArrowDown') {
      e.preventDefault();
      setActiveIndex((i) => (i + 1) % suggestions.length);
    } else if (e.key === 'ArrowUp') {
      e.preventDefault();
      setActiveIndex((i) => (i - 1 + suggestions.length) % suggestions.length);
    } else if (e.key === 'Enter') {
      e.preventDefault();
      pick(suggestions[Math.min(activeIndex, suggestions.length - 1)]);
    } else if (e.key === 'Escape') {
      setOpen(false);
    }
  };

  return (
    <div className="relative">
      <Input
        id={id}
        autoComplete="off"
        placeholder={placeholder}
        value={value}
        required={required}
        onFocus={() => setOpen(true)}
        onBlur={() => setTimeout(() => setOpen(false), 150)}
        onChange={(e) => {
          onChange(e.target.value);
          setOpen(true);
          setActiveIndex(0);
        }}
        onKeyDown={handleKeyDown}
        role="combobox"
        aria-expanded={showDropdown}
        aria-autocomplete="list"
        aria-controls={`${id}-suggestions`}
      />
      {showDropdown && (
        <ul
          id={`${id}-suggestions`}
          role="listbox"
          className="absolute left-0 right-0 top-[calc(100%+4px)] z-30 rounded-lg border border-slate-200 bg-white shadow-lg max-h-56 overflow-y-auto divide-y divide-slate-100"
        >
          {suggestions.map((country, idx) => (
            <li key={country} role="option" aria-selected={idx === activeIndex}>
              <button
                type="button"
                onMouseDown={(e) => {
                  e.preventDefault();
                  pick(country);
                }}
                onMouseEnter={() => setActiveIndex(idx)}
                className={`w-full px-3 py-2 text-left text-xs font-medium transition-colors ${
                  idx === activeIndex
                    ? 'bg-[#E6F8FB] text-[#007C91] font-semibold'
                    : 'text-[#263238] hover:bg-[#F5F7F6]'
                }`}
              >
                {country}
              </button>
            </li>
          ))}
        </ul>
      )}
    </div>
  );
};
