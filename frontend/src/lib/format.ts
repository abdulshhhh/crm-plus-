export function formatCurrency(amount: string | number | null | undefined, currency = 'AED'): string {
  if (amount === null || amount === undefined || amount === '') {
    return `${currency} 0.00`;
  }
  const num = typeof amount === 'number' ? amount : Number(amount);
  if (!Number.isFinite(num)) {
    return `${currency} ${String(amount)}`;
  }
  return `${currency} ${num.toLocaleString('en-US', {
    minimumFractionDigits: 2,
    maximumFractionDigits: 2,
  })}`;
}

export function formatPercent(value: string | number | null | undefined): string {
  const num = typeof value === 'number' ? value : Number(value ?? 0);
  if (!Number.isFinite(num)) return '0.00%';
  return `${num.toFixed(2)}%`;
}

export function formatDateTime(iso: string | null | undefined): string {
  if (!iso) return '—';
  const d = new Date(iso);
  if (Number.isNaN(d.getTime())) return iso;
  return d.toISOString().replace('T', ' ').slice(0, 19) + ' UTC';
}

export function formatShortDate(isoOrDate: string | null | undefined): string {
  if (!isoOrDate) return '—';
  return isoOrDate.slice(0, 10);
}
