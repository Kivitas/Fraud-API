export const FX_SNAPSHOT_DATE = '2026-12-01';

export const DEFAULT_FX_RATES: Readonly<Record<string, number>> = {
  // Major Fiat (USD per 1 unit)
  USD: 1,
  EUR: 1.08,
  GBP: 1.27,
  CHF: 1.13,
  JPY: 0.0067,
  CAD: 0.72,
  AUD: 0.65,
  SGD: 0.75,
  AED: 0.2723,
  INR: 0.0119,
  // Stablecoins & Major Crypto (USD per 1 unit, offline reference snapshot)
  USDC: 1,
  USDT: 1,
  DAI: 1,
  PYUSD: 1,
  BTC: 96500,
  WBTC: 96500,
  ETH: 3550,
  WETH: 3550,
  SOL: 215,
  BNB: 640,
  XMR: 195,
  TRX: 0.28,
};

/**
 * Converts a raw amount and currency code to USD using explicit USD value when present,
 * otherwise the provided `customFx` map (falling back to the dated `DEFAULT_FX_RATES` snapshot).
 * Never treats unknown tokens as 1:1 USD.
 */
export function convertToUsd(
  amount: number,
  currency: string,
  explicitUsd: number | null,
  customFx?: Record<string, number>
): { usd: number | null; isUnpriced: boolean } {
  if (explicitUsd !== null && Number.isFinite(explicitUsd) && explicitUsd > 0) {
    return { usd: explicitUsd, isUnpriced: false };
  }

  if (!Number.isFinite(amount)) {
    return { usd: null, isUnpriced: true };
  }

  const code = (currency || '').trim().toUpperCase();
  if (!code) {
    return { usd: null, isUnpriced: true };
  }

  const rateTable = customFx && Object.hasOwn(customFx, code) ? customFx : DEFAULT_FX_RATES;
  if (!Object.hasOwn(rateTable, code)) {
    return { usd: null, isUnpriced: true };
  }

  const rate = rateTable[code];
  if (typeof rate !== 'number' || !Number.isFinite(rate) || rate <= 0) {
    return { usd: null, isUnpriced: true };
  }

  return { usd: amount * rate, isUnpriced: false };
}
