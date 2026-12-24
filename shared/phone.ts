import { COUNTRY_DIAL_CODES } from './countries.ts';

// Phone numbers are stored in E.164: "+" then the country code and the number,
// digits only, 15 digits at most (e.g. +94771234567).

/** Country calling codes we recognise, digits only, longest first. */
const CALLING_CODES: string[] = Array.from(
  new Set(Object.values(COUNTRY_DIAL_CODES).map((c) => c.replace(/\D/g, ''))),
).sort((a, b) => b.length - a.length);

export interface PhoneCheck {
  valid: boolean;
  /** "+94771234567" when valid, otherwise "". */
  e164: string;
  /** Country calling code, digits only (e.g. "94"), when recognised. */
  countryCode: string;
  error?: string;
}

const SRI_LANKA = '94';

function fail(error: string): PhoneCheck {
  return { valid: false, e164: '', countryCode: '', error };
}

/**
 * Validates a WhatsApp number and returns it in E.164.
 * Accepts "+94 77 123 4567", "0094771234567", "0771234567" (local, uses the
 * default country code) and "94771234567". Sri Lankan numbers must be mobile
 * numbers (7X XXX XXXX), since WhatsApp accounts there are on mobiles.
 */
export function normalizePhoneE164(raw: string, defaultCountryCode = SRI_LANKA): PhoneCheck {
  const cleaned = String(raw ?? '').trim().replace(/[\s\-().]/g, '');
  if (!cleaned) return fail('WhatsApp number is required.');
  if (!/^\+?\d+$/.test(cleaned)) return fail('WhatsApp number can only contain digits, spaces and a leading +.');

  const defaultCc = defaultCountryCode.replace(/\D/g, '') || SRI_LANKA;
  let digits: string;
  if (cleaned.startsWith('+')) digits = cleaned.slice(1);
  else if (cleaned.startsWith('00')) digits = cleaned.slice(2);
  else if (cleaned.startsWith('0')) digits = defaultCc + cleaned.slice(1);
  else if (defaultCc === SRI_LANKA && /^7\d{8}$/.test(cleaned)) digits = SRI_LANKA + cleaned; // "771234567"
  else digits = cleaned;

  const countryCode = CALLING_CODES.find((cc) => digits.startsWith(cc)) ?? '';
  if (!countryCode) {
    return fail('Unknown country code. Enter the number with its country code, e.g. +94 77 123 4567 or +44 7700 900123.');
  }

  let national = digits.slice(countryCode.length);
  // People often keep the local trunk 0 after the country code: +94 077... -> +94 77...
  if (national.startsWith('0')) national = national.replace(/^0+/, '');

  if (countryCode === SRI_LANKA) {
    if (!/^7\d{8}$/.test(national)) {
      return fail('Sri Lankan WhatsApp numbers are mobile numbers: +94 7X XXX XXXX (e.g. 0771234567).');
    }
  } else if (national.length < 4) {
    return fail('That number is too short. Check the digits after the country code.');
  }

  const full = countryCode + national;
  if (full.length < 8 || full.length > 15) {
    return fail('Enter a valid WhatsApp number with country code (8 to 15 digits, e.g. +94771234567).');
  }
  return { valid: true, e164: `+${full}`, countryCode };
}

/** True for a value already stored in valid E.164 form. */
export function isValidE164(value: string): boolean {
  const check = normalizePhoneE164(value);
  return check.valid && check.e164 === value;
}
