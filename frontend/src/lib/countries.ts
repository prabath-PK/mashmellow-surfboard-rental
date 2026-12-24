import { COUNTRY_DIAL_CODES } from '@mashmellow/shared';

export { COUNTRY_DIAL_CODES };

export const NATIONALITIES: string[] = Object.keys(COUNTRY_DIAL_CODES);

const UNIQUE_DIAL_CODES_DESC: string[] = Array.from(new Set(Object.values(COUNTRY_DIAL_CODES))).sort(
  (a, b) => b.length - a.length,
);

const NATIONALITY_ALIAS_MAP: Record<string, string> = {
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

export function getDialCodeForNationality(nationality: string): string | null {
  const clean = nationality.trim();
  if (!clean) return null;
  const lower = clean.toLowerCase();
  const alias = NATIONALITY_ALIAS_MAP[lower];
  if (alias && COUNTRY_DIAL_CODES[alias]) return COUNTRY_DIAL_CODES[alias];
  const exact = NATIONALITIES.find((c) => c.toLowerCase() === lower);
  if (exact) return COUNTRY_DIAL_CODES[exact];
  return null;
}

export function normalizeCountryCode(raw: string): string {
  const digits = raw.replace(/\D/g, '').slice(0, 5);
  return digits ? `+${digits}` : '';
}

export function splitWhatsAppNumber(fullNumber: string, fallbackCode = '+94'): { code: string; local: string } {
  const trimmed = (fullNumber || '').trim();
  if (!trimmed) return { code: fallbackCode, local: '' };
  if (trimmed.startsWith('+')) {
    const compact = '+' + trimmed.slice(1).replace(/[^\d]/g, '');
    for (const dial of UNIQUE_DIAL_CODES_DESC) {
      if (compact.startsWith(dial)) {
        return { code: dial, local: compact.slice(dial.length) };
      }
    }
  }
  return { code: fallbackCode, local: trimmed.replace(/[^\d\s-]/g, '').trim() };
}

export function combineWhatsAppNumber(code: string, local: string): string {
  const cleanLocal = local.trim();
  if (!cleanLocal) return '';
  if (cleanLocal.startsWith('+')) return cleanLocal;
  const cleanCode = normalizeCountryCode(code);
  const strippedLocal = cleanLocal.replace(/^0+/, '');
  if (!cleanCode) return cleanLocal;
  return `${cleanCode} ${strippedLocal || cleanLocal}`.trim();
}
