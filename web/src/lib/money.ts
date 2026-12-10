const SYMBOLS: Record<string, string> = {
  CNY: '¥',
  USD: '$',
  EUR: '€',
  GBP: '£',
  HKD: 'HK$',
  AUD: 'A$',
  CAD: 'C$',
};

export function currencyFractionDigits(currency = 'CNY'): number {
  const code = currency.toUpperCase();
  return code === 'JPY' || code === 'KRW' ? 0 : 2;
}

export function currencyPrefix(currency = 'CNY'): string {
  const code = currency.toUpperCase();
  if (code === 'CNY') return SYMBOLS.CNY;
  return `${code} ${SYMBOLS[code] ?? ''}`.trim();
}

export function currencyDisplayPrefix(currency = 'CNY'): string {
  const code = currency.toUpperCase();
  const prefix = currencyPrefix(code);
  return SYMBOLS[code] ? prefix : `${prefix} `;
}

export function formatMoney(amount: number, currency = 'CNY'): string {
  const code = currency.toUpperCase();
  const fractionDigits = currencyFractionDigits(code);
  const value = new Intl.NumberFormat('zh-CN', {
    minimumFractionDigits: fractionDigits,
    maximumFractionDigits: fractionDigits,
  }).format(amount);
  return `${currencyDisplayPrefix(code)}${value}`;
}

export interface CompactMoneyParts {
  value: number;
  prefix: string;
  suffix: string;
  fractionDigits: number;
  formatted: string;
}

export function compactMoneyParts(amount: number, currency = 'CNY'): CompactMoneyParts {
  const abs = Math.abs(amount);
  const code = currency.toUpperCase();
  if (abs >= 10000) {
    const rawPrefix = currencyPrefix(code);
    const sep = /[¥$€£]$/.test(rawPrefix) ? '' : ' ';
    const digits = code === 'JPY' || code === 'KRW' ? 1 : 2;
    const prefix = `${amount < 0 ? '-' : ''}${rawPrefix}${sep}`;
    const scaledText = (abs / 10000).toFixed(digits);
    return {
      value: Number(scaledText),
      prefix,
      suffix: '万',
      fractionDigits: digits,
      formatted: `${prefix}${scaledText}万`,
    };
  }
  const fractionDigits = currencyFractionDigits(code);
  return {
    value: amount,
    prefix: currencyDisplayPrefix(code),
    suffix: '',
    fractionDigits,
    formatted: formatMoney(amount, code),
  };
}

export function formatCompactMoney(amount: number, currency = 'CNY'): string {
  return compactMoneyParts(amount, currency).formatted;
}
