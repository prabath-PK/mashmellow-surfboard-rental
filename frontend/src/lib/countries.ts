export const COUNTRY_DIAL_CODES: Record<string, string> = {
  Afghanistan: '+93',
  Albania: '+355',
  Algeria: '+213',
  Andorra: '+376',
  Angola: '+244',
  Argentina: '+54',
  Armenia: '+374',
  Australia: '+61',
  Austria: '+43',
  Azerbaijan: '+994',
  Bahamas: '+1242',
  Bahrain: '+973',
  Bangladesh: '+880',
  Barbados: '+1246',
  Belarus: '+375',
  Belgium: '+32',
  Belize: '+501',
  Benin: '+229',
  Bhutan: '+975',
  Bolivia: '+591',
  'Bosnia and Herzegovina': '+387',
  Botswana: '+267',
  Brazil: '+55',
  Brunei: '+673',
  Bulgaria: '+359',
  'Burkina Faso': '+226',
  Burundi: '+257',
  Cambodia: '+855',
  Cameroon: '+237',
  Canada: '+1',
  'Cape Verde': '+238',
  Chile: '+56',
  China: '+86',
  Colombia: '+57',
  'Costa Rica': '+506',
  Croatia: '+385',
  Cuba: '+53',
  Cyprus: '+357',
  'Czech Republic': '+420',
  Denmark: '+45',
  'Dominican Republic': '+1809',
  Ecuador: '+593',
  Egypt: '+20',
  'El Salvador': '+503',
  Estonia: '+372',
  Ethiopia: '+251',
  Fiji: '+679',
  Finland: '+358',
  France: '+33',
  Georgia: '+995',
  Germany: '+49',
  Ghana: '+233',
  Greece: '+30',
  Guatemala: '+502',
  Guyana: '+592',
  Haiti: '+509',
  Honduras: '+504',
  'Hong Kong': '+852',
  Hungary: '+36',
  Iceland: '+354',
  India: '+91',
  Indonesia: '+62',
  Iran: '+98',
  Iraq: '+964',
  Ireland: '+353',
  Israel: '+972',
  Italy: '+39',
  Jamaica: '+1876',
  Japan: '+81',
  Jordan: '+962',
  Kazakhstan: '+7',
  Kenya: '+254',
  Kuwait: '+965',
  Kyrgyzstan: '+996',
  Laos: '+856',
  Latvia: '+371',
  Lebanon: '+961',
  Libya: '+218',
  Lithuania: '+370',
  Luxembourg: '+352',
  Macau: '+853',
  Madagascar: '+261',
  Malaysia: '+60',
  Maldives: '+960',
  Malta: '+356',
  Mauritius: '+230',
  Mexico: '+52',
  Moldova: '+373',
  Monaco: '+377',
  Mongolia: '+976',
  Montenegro: '+382',
  Morocco: '+212',
  Mozambique: '+258',
  Myanmar: '+95',
  Namibia: '+264',
  Nepal: '+977',
  Netherlands: '+31',
  'New Zealand': '+64',
  Nicaragua: '+505',
  Nigeria: '+234',
  'North Macedonia': '+389',
  Norway: '+47',
  Oman: '+968',
  Pakistan: '+92',
  Panama: '+507',
  'Papua New Guinea': '+675',
  Paraguay: '+595',
  Peru: '+51',
  Philippines: '+63',
  Poland: '+48',
  Portugal: '+351',
  Qatar: '+974',
  Romania: '+40',
  Russia: '+7',
  Rwanda: '+250',
  'Saudi Arabia': '+966',
  Senegal: '+221',
  Serbia: '+381',
  Seychelles: '+248',
  Singapore: '+65',
  Slovakia: '+421',
  Slovenia: '+386',
  'South Africa': '+27',
  'South Korea': '+82',
  Spain: '+34',
  'Sri Lanka': '+94',
  Sudan: '+249',
  Sweden: '+46',
  Switzerland: '+41',
  Taiwan: '+886',
  Tajikistan: '+992',
  Tanzania: '+255',
  Thailand: '+66',
  'Trinidad and Tobago': '+1868',
  Tunisia: '+216',
  Turkey: '+90',
  Uganda: '+256',
  Ukraine: '+380',
  'United Arab Emirates': '+971',
  'United Kingdom': '+44',
  'United States': '+1',
  Uruguay: '+598',
  Uzbekistan: '+998',
  Venezuela: '+58',
  Vietnam: '+84',
  Yemen: '+967',
  Zambia: '+260',
  Zimbabwe: '+263',
};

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
