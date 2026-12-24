// USD <-> LKR conversion for price inputs. LKR is rounded to whole rupees,
// USD to cents. Returns '' when the input or the exchange rate is not usable.

const usable = (n: number) => Number.isFinite(n) && n >= 0;

export function usdToLkr(usd: string, rate: number): string {
  const n = Number(usd);
  if (usd.trim() === '' || !usable(n) || !(rate > 0)) return '';
  return String(Math.round(n * rate));
}

export function lkrToUsd(lkr: string, rate: number): string {
  const n = Number(lkr);
  if (lkr.trim() === '' || !usable(n) || !(rate > 0)) return '';
  return String(Math.round((n / rate) * 100) / 100);
}
