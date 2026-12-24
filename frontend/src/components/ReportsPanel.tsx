import React, { useCallback, useEffect, useMemo, useState } from 'react';
import {
  BarChart3,
  Download,
  Package,
  Printer,
  QrCode,
  Search,
  Users,
  Wallet,
} from 'lucide-react';
import { formatDateTime, formatMoney } from '../lib/utils.ts';
import { Button, Card, Input, StatusLabel } from './ui/primitives.tsx';
import { AltAmount } from './ui/AltAmount.tsx';

type ReportPeriod = 'daily' | 'weekly' | 'monthly' | 'custom';
type ReportType = 'overview' | 'earnings' | 'boards' | 'customers' | 'channels';

interface ReportsPanelProps {
  authToken: string;
}

const escapeCsv = (val: unknown) => {
  const s = String(val ?? '');
  if (/[",\n\r]/.test(s)) {
    return `"${s.replace(/"/g, '""')}"`;
  }
  return s;
};

const escapeHtml = (val: unknown) =>
  String(val ?? '')
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;');

export const ReportsPanel: React.FC<ReportsPanelProps> = ({ authToken }) => {
  const todayStr = new Date().toISOString().slice(0, 10);
  const thirtyDaysAgo = (() => {
    const dt = new Date();
    dt.setDate(dt.getDate() - 29);
    return dt.toISOString().slice(0, 10);
  })();

  const [period, setPeriod] = useState<ReportPeriod>('monthly');
  const [customFrom, setCustomFrom] = useState(thirtyDaysAgo);
  const [customTo, setCustomTo] = useState(todayStr);
  const [appliedFrom, setAppliedFrom] = useState(thirtyDaysAgo);
  const [appliedTo, setAppliedTo] = useState(todayStr);
  const [reportType, setReportType] = useState<ReportType>('overview');
  const [search, setSearch] = useState('');
  const [data, setData] = useState<any>(null);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState('');

  // USD-equivalent figures are also shown in LKR at the report's exchange rate.
  const fxNow = Number(data?.exchangeRate) || 300;
  const withLkr = (usd: unknown) => {
    const n = Number(usd) || 0;
    return `${formatMoney(n, 'USD')} (≈ ${formatMoney(n * fxNow, 'LKR')})`;
  };

  const loadReport = useCallback(async () => {
    setLoading(true);
    setError('');
    try {
      const qs = new URLSearchParams({ period });
      if (period === 'custom') {
        qs.set('from', appliedFrom);
        qs.set('to', appliedTo);
      }
      const resp = await fetch(`/api/admin/reports?${qs.toString()}`, {
        headers: { Authorization: `Bearer ${authToken}` },
      });
      const json = await resp.json();
      if (!resp.ok) {
        setError(json?.error || 'Could not load report.');
        return;
      }
      setData(json);
    } catch {
      setError('Could not load report data.');
    } finally {
      setLoading(false);
    }
  }, [authToken, period, appliedFrom, appliedTo]);

  useEffect(() => {
    loadReport();
  }, [loadReport]);

  const filteredBoards = useMemo(() => {
    const items: any[] = data?.boards?.items ?? [];
    if (!search.trim()) return items;
    const q = search.toLowerCase();
    return items.filter(
      (b) =>
        String(b.board_number).toLowerCase().includes(q) ||
        String(b.category_name).toLowerCase().includes(q) ||
        String(b.brand).toLowerCase().includes(q) ||
        String(b.model).toLowerCase().includes(q) ||
        String(b.status).toLowerCase().includes(q),
    );
  }, [data, search]);

  const filteredCustomers = useMemo(() => {
    const items: any[] = data?.customers?.items ?? [];
    if (!search.trim()) return items;
    const q = search.toLowerCase();
    return items.filter(
      (c) =>
        String(c.full_name).toLowerCase().includes(q) ||
        String(c.whatsapp_e164).toLowerCase().includes(q) ||
        String(c.email).toLowerCase().includes(q) ||
        String(c.nationality).toLowerCase().includes(q) ||
        String(c.hotel_or_stay).toLowerCase().includes(q),
    );
  }, [data, search]);

  const filteredChannelRentals = useMemo(() => {
    const items: any[] = data?.channels?.rentals ?? [];
    if (!search.trim()) return items;
    const q = search.toLowerCase();
    return items.filter(
      (r) =>
        String(r.rental_code).toLowerCase().includes(q) ||
        String(r.customer_name).toLowerCase().includes(q) ||
        String(r.whatsapp_e164).toLowerCase().includes(q) ||
        String(r.source).toLowerCase().includes(q) ||
        String(r.boards || '').toLowerCase().includes(q),
    );
  }, [data, search]);

  const handleExportCsv = () => {
    if (!data) return;
    let filename = `report-${reportType}-${data.from}-to-${data.to}.csv`;
    let headers: string[] = [];
    let rows: Array<Array<unknown>> = [];

    if (reportType === 'overview') {
      headers = ['Metric', 'Value'];
      rows = [
        ['Period', `${data.from} to ${data.to}`],
        ['Total Earnings (USD Eq.)', data.summary.totalEarningsUsdEq],
        ['Payments Count', data.summary.paymentCount],
        ['Total Rentals', data.summary.totalRentals],
        ['QR / Link Rentals', data.summary.qrRentals],
        ['QR / Link Revenue (USD Eq.)', data.summary.qrRevenueUsdEq],
        ['Walk-In Rentals', data.summary.walkInRentals],
        ['Walk-In Revenue (USD Eq.)', data.summary.walkInRevenueUsdEq],
        ['QR Check-In Requests Submitted', data.summary.qrRequestsTotal],
        ['New Customers', data.summary.newCustomers],
        ['Active Customers in Period', data.summary.activeCustomers],
        ['Late Fees (USD Eq.)', data.summary.lateFeesUsdEq],
        ['Damage Fees (USD Eq.)', data.summary.damageFeesUsdEq],
        ['Loyalty Discounts (USD Eq.)', data.summary.discountsUsdEq],
      ];
    } else if (reportType === 'earnings') {
      headers = ['Date', 'Rental #', 'Customer', 'Source', 'Method', 'Currency', 'Amount', 'USD Equivalent', 'Reference'];
      rows = (data.earnings.payments as any[]).map((p) => [
        p.paid_at,
        p.rental_code || '',
        p.customer_name || '',
        p.request_id ? 'QR / Link' : 'Walk-In',
        p.method,
        p.currency,
        p.amount,
        Number(p.amount_usd_eq || 0).toFixed(2),
        p.reference || '',
      ]);
    } else if (reportType === 'boards') {
      headers = ['Board #', 'Category', 'Brand', 'Model', 'Length', 'Volume (L)', 'Fin Setup', 'Status', 'Period Rentals', 'Period Revenue (USD Eq.)'];
      rows = filteredBoards.map((b) => [
        b.board_number,
        b.category_name,
        b.brand,
        b.model,
        b.length_ft,
        b.volume_liters,
        b.fin_setup,
        b.status,
        b.period_rentals,
        Number(b.period_revenue_usd_eq || 0).toFixed(2),
      ]);
    } else if (reportType === 'customers') {
      headers = ['Full Name', 'WhatsApp', 'Email', 'Nationality', 'Hotel / Stay', 'Loyalty Tier', 'Period Rentals', 'QR Rentals', 'Walk-In Rentals', 'Period Spend (USD Eq.)', 'Lifetime USD'];
      rows = filteredCustomers.map((c) => [
        c.full_name,
        c.whatsapp_e164,
        c.email,
        c.nationality,
        c.hotel_or_stay,
        c.tier_name,
        c.period_rentals,
        c.qr_rentals,
        c.walkin_rentals,
        Number(c.period_spend_usd_eq || 0).toFixed(2),
        Number(c.lifetime_usd || 0).toFixed(2),
      ]);
    } else {
      headers = ['Rental #', 'Created', 'Source', 'Customer', 'WhatsApp', 'Boards', 'Status', 'Currency', 'Total', 'USD Equivalent'];
      rows = filteredChannelRentals.map((r) => [
        r.rental_code,
        r.created_at,
        r.source,
        r.customer_name,
        r.whatsapp_e164,
        r.boards || '',
        r.status,
        r.currency,
        r.total_amount,
        Number(r.total_usd_eq || 0).toFixed(2),
      ]);
    }

    const csv = [headers.map(escapeCsv).join(','), ...rows.map((r) => r.map(escapeCsv).join(','))].join('\n');
    const blob = new Blob([csv], { type: 'text/csv;charset=utf-8' });
    const url = URL.createObjectURL(blob);
    const a = document.createElement('a');
    a.href = url;
    a.download = filename;
    document.body.appendChild(a);
    a.click();
    a.remove();
    setTimeout(() => URL.revokeObjectURL(url), 1500);
  };

  const handlePrint = () => {
    if (!data) return;
    let tableTitle = 'Summary Report';
    let headers: string[] = [];
    let rows: Array<Array<string>> = [];

    if (reportType === 'overview') {
      tableTitle = 'Business Overview Report';
      headers = ['Metric', 'Value'];
      rows = [
        ['Total Earnings (USD Eq.)', withLkr(data.summary.totalEarningsUsdEq)],
        ['Payments Received', String(data.summary.paymentCount)],
        ['Total Rentals', String(data.summary.totalRentals)],
        ['QR / Link Rentals', `${data.summary.qrRentals} (${withLkr(data.summary.qrRevenueUsdEq)})`],
        ['Walk-In Rentals', `${data.summary.walkInRentals} (${withLkr(data.summary.walkInRevenueUsdEq)})`],
        ['QR Requests Submitted', String(data.summary.qrRequestsTotal)],
        ['New Customers', String(data.summary.newCustomers)],
        ['Active Customers', String(data.summary.activeCustomers)],
        ['Late Fees (USD Eq.)', withLkr(data.summary.lateFeesUsdEq)],
        ['Damage Fees (USD Eq.)', withLkr(data.summary.damageFeesUsdEq)],
      ];
    } else if (reportType === 'earnings') {
      tableTitle = 'Earnings & Payments Report';
      headers = ['Date', 'Rental #', 'Customer', 'Method', 'Amount', 'USD Eq.'];
      rows = (data.earnings.payments as any[]).map((p) => [
        formatDateTime(p.paid_at),
        p.rental_code || '-',
        p.customer_name || '-',
        p.method,
        formatMoney(p.amount, p.currency),
        withLkr(p.amount_usd_eq),
      ]);
    } else if (reportType === 'boards') {
      tableTitle = 'Board Details & Utilization Report';
      headers = ['Board #', 'Category', 'Make & Model', 'Specs', 'Status', 'Rentals', 'Revenue (USD Eq.)'];
      rows = filteredBoards.map((b) => [
        b.board_number,
        b.category_name,
        `${b.brand} ${b.model}`,
        `${b.length_ft} / ${b.volume_liters}L`,
        b.status,
        String(b.period_rentals),
        withLkr(b.period_revenue_usd_eq),
      ]);
    } else if (reportType === 'customers') {
      tableTitle = 'Customer Details Report';
      headers = ['Name', 'WhatsApp', 'Nationality', 'Hotel / Stay', 'Tier', 'Rentals', 'Spend (USD Eq.)'];
      rows = filteredCustomers.map((c) => [
        c.full_name,
        c.whatsapp_e164,
        c.nationality || '-',
        c.hotel_or_stay || '-',
        c.tier_name,
        String(c.period_rentals),
        withLkr(c.period_spend_usd_eq),
      ]);
    } else {
      tableTitle = 'QR / Link vs Walk-In Report';
      headers = ['Rental #', 'Date', 'Source', 'Customer', 'Boards', 'Status', 'USD Eq.'];
      rows = filteredChannelRentals.map((r) => [
        r.rental_code,
        formatDateTime(r.created_at),
        r.source,
        r.customer_name,
        r.boards || '-',
        r.status,
        withLkr(r.total_usd_eq),
      ]);
    }

    const iframe = document.createElement('iframe');
    iframe.style.position = 'fixed';
    iframe.style.width = '0';
    iframe.style.height = '0';
    iframe.style.border = '0';
    document.body.appendChild(iframe);
    const doc = iframe.contentDocument || iframe.contentWindow?.document;
    if (!doc) {
      iframe.remove();
      return;
    }

    doc.open();
    doc.write(`<!doctype html>
<html><head><meta charset="utf-8" /><title>${escapeHtml(tableTitle)}</title>
<style>
  body { font-family: system-ui, -apple-system, sans-serif; color: #123B50; padding: 24px; }
  h1 { margin: 0 0 4px; font-size: 20px; }
  p { margin: 0 0 16px; font-size: 12px; color: #475569; }
  table { width: 100%; border-collapse: collapse; font-size: 11px; }
  th, td { border-bottom: 1px solid #cbd5e1; padding: 7px 8px; text-align: left; }
  th { background: #f1f5f9; font-weight: 700; }
</style></head>
<body>
  <h1>${escapeHtml(tableTitle)}</h1>
  <p>Date range: ${escapeHtml(data.from)} to ${escapeHtml(data.to)} · 1 USD = ${escapeHtml(data.exchangeRate)} LKR</p>
  <table>
    <thead><tr>${headers.map((h) => `<th>${escapeHtml(h)}</th>`).join('')}</tr></thead>
    <tbody>${rows.map((r) => `<tr>${r.map((c) => `<td>${escapeHtml(c)}</td>`).join('')}</tr>`).join('')}</tbody>
  </table>
</body></html>`);
    doc.close();

    setTimeout(() => {
      try {
        iframe.contentWindow?.focus();
        iframe.contentWindow?.print();
      } finally {
        setTimeout(() => iframe.remove(), 1200);
      }
    }, 200);
  };

  const qrShare =
    data && data.summary.totalRentals > 0
      ? Math.round((data.summary.qrRentals / data.summary.totalRentals) * 100)
      : 0;
  const walkInShare =
    data && data.summary.totalRentals > 0 ? 100 - qrShare : 0;

  const maxDailyEarnings = Math.max(
    1,
    ...((data?.earnings?.timeline as any[] | undefined)?.map((d) => Number(d.total_usd_eq || 0)) ?? [0]),
  );

  const maxDailyChannel = Math.max(
    1,
    ...((data?.channels?.timeline as any[] | undefined)?.map(
      (d) => Number(d.qr_rentals || 0) + Number(d.walkin_rentals || 0),
    ) ?? [0]),
  );

  return (
    <div className="space-y-4">
      {/* Period Selector & Actions Bar */}
      <Card className="p-4 space-y-3">
        <div className="flex flex-col lg:flex-row lg:items-center justify-between gap-3">
          <div className="flex flex-wrap items-center gap-1.5">
            {(
              [
                ['daily', 'Daily'],
                ['weekly', 'Weekly'],
                ['monthly', 'Monthly'],
                ['custom', 'Custom'],
              ] as const
            ).map(([k, label]) => (
              <button
                key={k}
                type="button"
                onClick={() => setPeriod(k)}
                className={`px-3.5 py-2 sm:py-1.5 rounded-lg text-xs font-semibold transition-colors ${
                  period === k
                    ? 'bg-[#123B50] text-white shadow-xs'
                    : 'bg-[#F5F7F6] text-[#263238] hover:bg-slate-200/80'
                }`}
              >
                {label}
              </button>
            ))}

            {period === 'custom' && (
              <div className="flex flex-wrap items-center gap-2 ml-0 sm:ml-2">
                <Input
                  type="date"
                  value={customFrom}
                  onChange={(e) => setCustomFrom(e.target.value)}
                  className="h-8 text-xs w-36"
                />
                <span className="text-xs text-slate-500">to</span>
                <Input
                  type="date"
                  value={customTo}
                  onChange={(e) => setCustomTo(e.target.value)}
                  className="h-8 text-xs w-36"
                />
                <Button
                  size="sm"
                  variant="secondary"
                  onClick={() => {
                    setAppliedFrom(customFrom);
                    setAppliedTo(customTo);
                  }}
                >
                  Apply
                </Button>
              </div>
            )}
          </div>

          <div className="flex flex-wrap items-center gap-2">
            {data && (
              <span className="text-xs font-mono text-slate-500 mr-1">
                {data.from} → {data.to}
              </span>
            )}
            <Button size="sm" variant="outline" onClick={handleExportCsv} disabled={!data || loading}>
              <Download className="w-3.5 h-3.5" />
              Export CSV
            </Button>
            <Button size="sm" variant="outline" onClick={handlePrint} disabled={!data || loading}>
              <Printer className="w-3.5 h-3.5" />
              Print Report
            </Button>
          </div>
        </div>

        {/* Report Type Sub-Tabs */}
        <div className="flex flex-wrap items-center gap-1.5 pt-2 border-t border-slate-100">
          {(
            [
              ['overview', 'Overview', <BarChart3 className="w-3.5 h-3.5" />],
              ['earnings', 'Earnings', <Wallet className="w-3.5 h-3.5" />],
              ['boards', 'Board Details', <Package className="w-3.5 h-3.5" />],
              ['customers', 'Customer Details', <Users className="w-3.5 h-3.5" />],
              ['channels', 'QR / Link vs Walk-In', <QrCode className="w-3.5 h-3.5" />],
            ] as const
          ).map(([key, label, icon]) => (
            <button
              key={key}
              type="button"
              onClick={() => {
                setReportType(key);
                setSearch('');
              }}
              className={`inline-flex items-center gap-1.5 px-3 py-1.5 rounded-lg text-xs font-semibold transition-colors ${
                reportType === key
                  ? 'bg-[#159A9C] text-white shadow-xs'
                  : 'border border-slate-200 bg-white text-[#263238] hover:border-[#159A9C]/50'
              }`}
            >
              {icon}
              {label}
            </button>
          ))}
        </div>
      </Card>

      {error && (
        <div className="rounded-xl border border-[#DC2626]/30 bg-[#DC2626]/10 px-4 py-3 text-xs font-medium text-[#DC2626]">
          {error}
        </div>
      )}

      {loading && !data ? (
        <div className="py-12 text-center text-sm text-slate-500">Generating report...</div>
      ) : !data ? null : (
        <>
          {/* SUMMARY KPI STRIP */}
          <div className="grid grid-cols-2 lg:grid-cols-5 gap-3">
            <Card className="p-4">
              <p className="text-[11px] font-semibold uppercase tracking-wide text-slate-500">Total Earnings</p>
              <p className="text-xl font-extrabold font-mono text-[#123B50] tabular-nums mt-1">
                {formatMoney(data.summary.totalEarningsUsdEq, 'USD')}<AltAmount inline amount={Number(data.summary.totalEarningsUsdEq)} currency="USD" exchangeRate={fxNow} />
              </p>
              <p className="text-[11px] text-slate-500 mt-0.5">{data.summary.paymentCount} payments</p>
            </Card>
            <Card className="p-4">
              <p className="text-[11px] font-semibold uppercase tracking-wide text-slate-500">Total Rentals</p>
              <p className="text-xl font-extrabold font-mono text-[#123B50] tabular-nums mt-1">
                {data.summary.totalRentals}
              </p>
              <p className="text-[11px] text-slate-500 mt-0.5">
                {data.summary.qrRentals} QR · {data.summary.walkInRentals} Walk-In
              </p>
            </Card>
            <Card className="p-4">
              <p className="text-[11px] font-semibold uppercase tracking-wide text-slate-500">QR / Link Check-Ins</p>
              <p className="text-xl font-extrabold font-mono text-[#159A9C] tabular-nums mt-1">
                {data.summary.qrRequestsTotal}
              </p>
              <p className="text-[11px] text-slate-500 mt-0.5">{qrShare}% of rentals</p>
            </Card>
            <Card className="p-4">
              <p className="text-[11px] font-semibold uppercase tracking-wide text-slate-500">Walk-In Rentals</p>
              <p className="text-xl font-extrabold font-mono text-[#D97706] tabular-nums mt-1">
                {data.summary.walkInRentals}
              </p>
              <p className="text-[11px] text-slate-500 mt-0.5">{walkInShare}% of rentals</p>
            </Card>
            <Card className="p-4 col-span-2 lg:col-span-1">
              <p className="text-[11px] font-semibold uppercase tracking-wide text-slate-500">Customers</p>
              <p className="text-xl font-extrabold font-mono text-[#16A34A] tabular-nums mt-1">
                {data.summary.activeCustomers}
              </p>
              <p className="text-[11px] text-slate-500 mt-0.5">{data.summary.newCustomers} new in period</p>
            </Card>
          </div>

          {/* 1. OVERVIEW */}
          {reportType === 'overview' && (
            <div className="grid grid-cols-1 lg:grid-cols-2 gap-4">
              <Card className="p-5 space-y-3">
                <h3 className="text-sm font-bold text-[#123B50]">Earnings by Currency</h3>
                {data.earnings.byCurrency.length === 0 ? (
                  <p className="text-xs text-slate-500 py-4">No payments recorded in this date range.</p>
                ) : (
                  <div className="divide-y divide-slate-100 text-sm">
                    {data.earnings.byCurrency.map((row: any) => (
                      <div key={row.currency} className="py-2.5 flex justify-between items-center">
                        <div>
                          <span className="font-bold text-[#123B50]">{row.currency}</span>
                          <span className="text-xs text-slate-500 ml-2">{row.tx_count} payments</span>
                        </div>
                        <span className="font-mono font-bold text-[#123B50] tabular-nums">
                          {formatMoney(row.total, row.currency)}<AltAmount inline amount={Number(row.total)} currency={row.currency} exchangeRate={fxNow} />
                        </span>
                      </div>
                    ))}
                  </div>
                )}
                <div className="pt-2 border-t border-slate-100 grid grid-cols-3 gap-2 text-xs">
                  <div className="rounded-lg bg-[#F5F7F6] p-2.5">
                    <p className="text-slate-500 text-[11px]">Late Fees</p>
                    <p className="font-mono font-bold text-[#D97706] mt-0.5">{formatMoney(data.summary.lateFeesUsdEq, 'USD')}<AltAmount inline amount={Number(data.summary.lateFeesUsdEq)} currency="USD" exchangeRate={fxNow} /></p>
                  </div>
                  <div className="rounded-lg bg-[#F5F7F6] p-2.5">
                    <p className="text-slate-500 text-[11px]">Damage Fees</p>
                    <p className="font-mono font-bold text-[#DC2626] mt-0.5">{formatMoney(data.summary.damageFeesUsdEq, 'USD')}<AltAmount inline amount={Number(data.summary.damageFeesUsdEq)} currency="USD" exchangeRate={fxNow} /></p>
                  </div>
                  <div className="rounded-lg bg-[#F5F7F6] p-2.5">
                    <p className="text-slate-500 text-[11px]">Discounts</p>
                    <p className="font-mono font-bold text-[#159A9C] mt-0.5">{formatMoney(data.summary.discountsUsdEq, 'USD')}<AltAmount inline amount={Number(data.summary.discountsUsdEq)} currency="USD" exchangeRate={fxNow} /></p>
                  </div>
                </div>
              </Card>

              <Card className="p-5 space-y-3">
                <h3 className="text-sm font-bold text-[#123B50]">QR / Link vs Walk-In Split</h3>
                <div className="space-y-3">
                  <div className="h-3.5 w-full rounded-full overflow-hidden bg-slate-100 flex">
                    {qrShare > 0 && <div className="bg-[#159A9C] h-full" style={{ width: `${qrShare}%` }} />}
                    {walkInShare > 0 && <div className="bg-[#F2C078] h-full" style={{ width: `${walkInShare}%` }} />}
                  </div>
                  <div className="grid grid-cols-2 gap-3 text-xs">
                    <div className="rounded-lg border border-[#159A9C]/30 bg-[#159A9C]/5 p-3">
                      <p className="font-semibold text-[#159A9C]">QR / Link Check-In</p>
                      <p className="text-lg font-extrabold font-mono text-[#123B50] mt-1">
                        {data.summary.qrRentals} <span className="text-xs font-normal text-slate-500">({qrShare}%)</span>
                      </p>
                      <p className="text-[11px] font-mono text-slate-600 mt-0.5">
                        {formatMoney(data.summary.qrRevenueUsdEq, 'USD')}<AltAmount inline amount={Number(data.summary.qrRevenueUsdEq)} currency="USD" exchangeRate={fxNow} /> revenue
                      </p>
                    </div>
                    <div className="rounded-lg border border-[#F2C078]/60 bg-[#F2C078]/15 p-3">
                      <p className="font-semibold text-[#92400E]">Walk-In Counter</p>
                      <p className="text-lg font-extrabold font-mono text-[#123B50] mt-1">
                        {data.summary.walkInRentals} <span className="text-xs font-normal text-slate-500">({walkInShare}%)</span>
                      </p>
                      <p className="text-[11px] font-mono text-slate-600 mt-0.5">
                        {formatMoney(data.summary.walkInRevenueUsdEq, 'USD')}<AltAmount inline amount={Number(data.summary.walkInRevenueUsdEq)} currency="USD" exchangeRate={fxNow} /> revenue
                      </p>
                    </div>
                  </div>
                </div>
              </Card>

              <Card className="p-5 space-y-3 lg:col-span-2 overflow-x-auto">
                <h3 className="text-sm font-bold text-[#123B50]">Category Fleet Utilization</h3>
                <table className="w-full text-xs text-left">
                  <thead className="border-b border-slate-200 text-slate-500">
                    <tr>
                      <th className="py-2 pr-3">Category</th>
                      <th className="py-2 px-2 text-right">Total Boards</th>
                      <th className="py-2 px-2 text-right">Available</th>
                      <th className="py-2 px-2 text-right">Rented</th>
                      <th className="py-2 px-2 text-right">Maintenance</th>
                      <th className="py-2 px-2 text-right">Period Rentals</th>
                      <th className="py-2 pl-2 text-right">Revenue (USD Eq.)</th>
                    </tr>
                  </thead>
                  <tbody className="divide-y divide-slate-100">
                    {data.boards.categories.map((row: any) => (
                      <tr key={row.id}>
                        <td className="py-2.5 pr-3 font-semibold text-[#263238]">{row.name}</td>
                        <td className="py-2.5 px-2 text-right font-mono">{row.total_boards}</td>
                        <td className="py-2.5 px-2 text-right font-mono text-[#16A34A]">{row.available_boards}</td>
                        <td className="py-2.5 px-2 text-right font-mono text-[#159A9C]">{row.rented_boards}</td>
                        <td className="py-2.5 px-2 text-right font-mono text-slate-500">{row.maintenance_boards}</td>
                        <td className="py-2.5 px-2 text-right font-mono font-bold text-[#123B50]">{row.period_rentals}</td>
                        <td className="py-2.5 pl-2 text-right font-mono font-bold text-[#123B50]">
                          {formatMoney(row.period_revenue_usd_eq, 'USD')}<AltAmount inline amount={Number(row.period_revenue_usd_eq)} currency="USD" exchangeRate={fxNow} />
                        </td>
                      </tr>
                    ))}
                  </tbody>
                </table>
              </Card>
            </div>
          )}

          {/* 2. EARNINGS */}
          {reportType === 'earnings' && (
            <div className="space-y-4">
              <div className="grid grid-cols-1 lg:grid-cols-2 gap-4">
                <Card className="p-5 space-y-3">
                  <h3 className="text-sm font-bold text-[#123B50]">By Payment Method</h3>
                  {data.earnings.byMethod.length === 0 ? (
                    <p className="text-xs text-slate-500 py-4">No payments in this period.</p>
                  ) : (
                    <div className="space-y-2.5 text-xs">
                      {data.earnings.byMethod.map((m: any) => {
                        const pct =
                          data.summary.totalEarningsUsdEq > 0
                            ? Math.round((Number(m.total_usd_eq) / data.summary.totalEarningsUsdEq) * 100)
                            : 0;
                        return (
                          <div key={m.method} className="space-y-1">
                            <div className="flex justify-between font-semibold text-[#123B50]">
                              <span>
                                {m.method} <span className="font-normal text-slate-500">({m.tx_count} tx)</span>
                              </span>
                              <span className="font-mono">
                                {formatMoney(m.total_usd_eq, 'USD')}<AltAmount inline amount={Number(m.total_usd_eq)} currency="USD" exchangeRate={fxNow} /> ({pct}%)
                              </span>
                            </div>
                            <div className="h-2 rounded-full bg-slate-100 overflow-hidden">
                              <div className="h-full bg-[#159A9C]" style={{ width: `${pct}%` }} />
                            </div>
                          </div>
                        );
                      })}
                    </div>
                  )}
                </Card>

                <Card className="p-5 space-y-3">
                  <h3 className="text-sm font-bold text-[#123B50]">Daily Earnings Trend (USD Eq.)</h3>
                  {data.earnings.timeline.length === 0 ? (
                    <p className="text-xs text-slate-500 py-4">No daily payment trend yet.</p>
                  ) : (
                    <div className="space-y-2 max-h-56 overflow-y-auto pr-1 text-xs">
                      {data.earnings.timeline.map((d: any) => (
                        <div key={d.day} className="flex items-center gap-2">
                          <span className="font-mono text-slate-500 w-24 shrink-0">{d.day}</span>
                          <div className="flex-1 h-4 rounded bg-slate-100 overflow-hidden">
                            <div
                              className="h-full bg-[#123B50]"
                              style={{ width: `${Math.max(4, (Number(d.total_usd_eq) / maxDailyEarnings) * 100)}%` }}
                            />
                          </div>
                          <span className="font-mono font-bold text-[#123B50] w-20 text-right shrink-0">
                            {formatMoney(d.total_usd_eq, 'USD')}<AltAmount inline amount={Number(d.total_usd_eq)} currency="USD" exchangeRate={fxNow} />
                          </span>
                        </div>
                      ))}
                    </div>
                  )}
                </Card>
              </div>

              <Card className="p-5 space-y-3 overflow-x-auto">
                <h3 className="text-sm font-bold text-[#123B50]">Payment Transactions ({data.earnings.payments.length})</h3>
                {data.earnings.payments.length === 0 ? (
                  <p className="text-xs text-slate-500 py-6 text-center">No payments found in this date range.</p>
                ) : (
                  <table className="w-full text-xs text-left">
                    <thead className="border-b border-slate-200 text-slate-500">
                      <tr>
                        <th className="py-2 pr-3">Date</th>
                        <th className="py-2 px-2">Rental #</th>
                        <th className="py-2 px-2">Customer</th>
                        <th className="py-2 px-2">Source</th>
                        <th className="py-2 px-2">Method</th>
                        <th className="py-2 px-2 text-right">Amount</th>
                        <th className="py-2 pl-2 text-right">USD Eq.</th>
                      </tr>
                    </thead>
                    <tbody className="divide-y divide-slate-100">
                      {data.earnings.payments.map((p: any) => (
                        <tr key={p.id}>
                          <td className="py-2 pr-3 font-mono text-slate-600 whitespace-nowrap">{formatDateTime(p.paid_at)}</td>
                          <td className="py-2 px-2 font-mono font-bold text-[#123B50]">{p.rental_code || '-'}</td>
                          <td className="py-2 px-2">{p.customer_name || '-'}</td>
                          <td className="py-2 px-2">
                            <span
                              className={`inline-block rounded px-2 py-0.5 text-[11px] font-semibold ${
                                p.request_id
                                  ? 'bg-[#159A9C]/15 text-[#123B50]'
                                  : 'bg-[#F2C078]/35 text-[#92400E]'
                              }`}
                            >
                              {p.request_id ? 'QR / Link' : 'Walk-In'}
                            </span>
                          </td>
                          <td className="py-2 px-2 font-semibold">{p.method}</td>
                          <td className="py-2 px-2 text-right font-mono">{formatMoney(p.amount, p.currency)}<AltAmount inline amount={Number(p.amount)} currency={p.currency} exchangeRate={fxNow} /></td>
                          <td className="py-2 pl-2 text-right font-mono font-bold text-[#123B50]">
                            {formatMoney(p.amount_usd_eq, 'USD')}<AltAmount inline amount={Number(p.amount_usd_eq)} currency="USD" exchangeRate={fxNow} />
                          </td>
                        </tr>
                      ))}
                    </tbody>
                  </table>
                )}
              </Card>
            </div>
          )}

          {/* 3. BOARD DETAILS */}
          {reportType === 'boards' && (
            <div className="space-y-4">
              <div className="grid grid-cols-2 sm:grid-cols-5 gap-2.5 text-xs">
                <Card className="p-3"><p className="text-slate-500">Total</p><p className="text-lg font-mono font-extrabold text-[#123B50]">{data.boards.totals.total}</p></Card>
                <Card className="p-3"><p className="text-slate-500">Available</p><p className="text-lg font-mono font-extrabold text-[#16A34A]">{data.boards.totals.available}</p></Card>
                <Card className="p-3"><p className="text-slate-500">Rented</p><p className="text-lg font-mono font-extrabold text-[#159A9C]">{data.boards.totals.rented}</p></Card>
                <Card className="p-3"><p className="text-slate-500">Reserved</p><p className="text-lg font-mono font-extrabold text-[#D97706]">{data.boards.totals.reserved}</p></Card>
                <Card className="p-3 col-span-2 sm:col-span-1"><p className="text-slate-500">Maintenance</p><p className="text-lg font-mono font-extrabold text-slate-600">{data.boards.totals.maintenance}</p></Card>
              </div>

              <Card className="p-5 space-y-3 overflow-x-auto">
                <div className="flex flex-col sm:flex-row sm:items-center justify-between gap-2">
                  <h3 className="text-sm font-bold text-[#123B50]">Board Details ({filteredBoards.length})</h3>
                  <div className="relative w-full sm:w-60">
                    <Search className="w-3.5 h-3.5 text-slate-400 absolute left-3 top-1/2 -translate-y-1/2" />
                    <Input
                      placeholder="Filter board #, model, category..."
                      value={search}
                      onChange={(e) => setSearch(e.target.value)}
                      className="pl-8 h-8 text-xs"
                    />
                  </div>
                </div>
                <table className="w-full text-xs text-left">
                  <thead className="border-b border-slate-200 text-slate-500">
                    <tr>
                      <th className="py-2 pr-3">Board #</th>
                      <th className="py-2 px-2">Category</th>
                      <th className="py-2 px-2">Make &amp; Model</th>
                      <th className="py-2 px-2">Specs</th>
                      <th className="py-2 px-2">Status</th>
                      <th className="py-2 px-2 text-right">Period Rentals</th>
                      <th className="py-2 pl-2 text-right">Revenue (USD Eq.)</th>
                    </tr>
                  </thead>
                  <tbody className="divide-y divide-slate-100">
                    {filteredBoards.map((b: any) => (
                      <tr key={b.id}>
                        <td className="py-2 pr-3 font-mono font-bold text-[#123B50]">{b.board_number}</td>
                        <td className="py-2 px-2">{b.category_name}</td>
                        <td className="py-2 px-2 font-medium">{b.brand} {b.model}</td>
                        <td className="py-2 px-2 font-mono text-slate-600 whitespace-nowrap">
                          {b.length_ft} · {b.volume_liters}L · {b.fin_setup}
                        </td>
                        <td className="py-2 px-2"><StatusLabel status={b.status} /></td>
                        <td className="py-2 px-2 text-right font-mono font-bold text-[#123B50]">{b.period_rentals}</td>
                        <td className="py-2 pl-2 text-right font-mono font-bold text-[#159A9C]">
                          {formatMoney(b.period_revenue_usd_eq, 'USD')}<AltAmount inline amount={Number(b.period_revenue_usd_eq)} currency="USD" exchangeRate={fxNow} />
                        </td>
                      </tr>
                    ))}
                  </tbody>
                </table>
              </Card>
            </div>
          )}

          {/* 4. CUSTOMER DETAILS */}
          {reportType === 'customers' && (
            <Card className="p-5 space-y-3 overflow-x-auto">
              <div className="flex flex-col sm:flex-row sm:items-center justify-between gap-2">
                <div>
                  <h3 className="text-sm font-bold text-[#123B50]">Customer Details ({filteredCustomers.length})</h3>
                  <p className="text-[11px] text-slate-500">
                    {data.customers.newInPeriod} newly registered · {data.summary.activeCustomers} rented during this period
                  </p>
                </div>
                <div className="relative w-full sm:w-64">
                  <Search className="w-3.5 h-3.5 text-slate-400 absolute left-3 top-1/2 -translate-y-1/2" />
                  <Input
                    placeholder="Filter name, WhatsApp, nationality..."
                    value={search}
                    onChange={(e) => setSearch(e.target.value)}
                    className="pl-8 h-8 text-xs"
                  />
                </div>
              </div>
              <table className="w-full text-xs text-left">
                <thead className="border-b border-slate-200 text-slate-500">
                  <tr>
                    <th className="py-2 pr-3">Customer</th>
                    <th className="py-2 px-2">WhatsApp</th>
                    <th className="py-2 px-2">Nationality / Hotel</th>
                    <th className="py-2 px-2">Loyalty Tier</th>
                    <th className="py-2 px-2 text-right">Rentals</th>
                    <th className="py-2 px-2 text-right">QR / Walk-In</th>
                    <th className="py-2 px-2 text-right">Period Spend</th>
                    <th className="py-2 pl-2 text-right">Lifetime USD</th>
                  </tr>
                </thead>
                <tbody className="divide-y divide-slate-100">
                  {filteredCustomers.map((c: any) => (
                    <tr key={c.id}>
                      <td className="py-2 pr-3">
                        <div className="font-semibold text-[#123B50]">{c.full_name}</div>
                        {c.email && <div className="text-[11px] text-slate-500">{c.email}</div>}
                      </td>
                      <td className="py-2 px-2 font-mono text-slate-700 whitespace-nowrap">{c.whatsapp_e164}</td>
                      <td className="py-2 px-2 text-slate-600">
                        <div>{c.nationality || '-'}</div>
                        {c.hotel_or_stay && <div className="text-[11px] text-slate-500">{c.hotel_or_stay}</div>}
                      </td>
                      <td className="py-2 px-2 font-semibold text-[#159A9C] whitespace-nowrap">{c.tier_name}</td>
                      <td className="py-2 px-2 text-right font-mono font-bold">{c.period_rentals}</td>
                      <td className="py-2 px-2 text-right font-mono text-slate-600 whitespace-nowrap">
                        {c.qr_rentals} / {c.walkin_rentals}
                      </td>
                      <td className="py-2 px-2 text-right font-mono font-bold text-[#123B50]">
                        {formatMoney(c.period_spend_usd_eq, 'USD')}<AltAmount inline amount={Number(c.period_spend_usd_eq)} currency="USD" exchangeRate={fxNow} />
                      </td>
                      <td className="py-2 pl-2 text-right font-mono text-slate-600">
                        {formatMoney(c.lifetime_usd, 'USD')}<AltAmount inline amount={Number(c.lifetime_usd)} currency="USD" exchangeRate={fxNow} />
                      </td>
                    </tr>
                  ))}
                </tbody>
              </table>
            </Card>
          )}

          {/* 5. QR / LINK VS WALK-IN */}
          {reportType === 'channels' && (
            <div className="space-y-4">
              <div className="grid grid-cols-1 md:grid-cols-3 gap-4">
                <Card className="p-5 space-y-2 border-[#159A9C]/35">
                  <p className="text-xs font-bold text-[#159A9C] uppercase tracking-wide">QR / Link Rentals</p>
                  <p className="text-3xl font-extrabold font-mono text-[#123B50]">
                    {data.channels.qr.rentalCount}{' '}
                    <span className="text-sm font-normal text-slate-500">({qrShare}%)</span>
                  </p>
                  <p className="text-xs text-slate-600 font-mono">
                    {formatMoney(data.channels.qr.revenueUsdEq, 'USD')}<AltAmount inline amount={Number(data.channels.qr.revenueUsdEq)} currency="USD" exchangeRate={fxNow} /> total value
                  </p>
                </Card>

                <Card className="p-5 space-y-2 border-[#F2C078]">
                  <p className="text-xs font-bold text-[#92400E] uppercase tracking-wide">Walk-In Rentals</p>
                  <p className="text-3xl font-extrabold font-mono text-[#123B50]">
                    {data.channels.walkIn.rentalCount}{' '}
                    <span className="text-sm font-normal text-slate-500">({walkInShare}%)</span>
                  </p>
                  <p className="text-xs text-slate-600 font-mono">
                    {formatMoney(data.channels.walkIn.revenueUsdEq, 'USD')}<AltAmount inline amount={Number(data.channels.walkIn.revenueUsdEq)} currency="USD" exchangeRate={fxNow} /> total value
                  </p>
                </Card>

                <Card className="p-5 space-y-2">
                  <p className="text-xs font-bold text-slate-600 uppercase tracking-wide">QR Form Submissions</p>
                  <p className="text-3xl font-extrabold font-mono text-[#123B50]">
                    {data.channels.qr.requests.total}
                  </p>
                  <p className="text-[11px] text-slate-600">
                    {data.channels.qr.requests.CONVERTED || 0} converted · {data.channels.qr.requests.PENDING || 0} pending · {data.channels.qr.requests.REJECTED || 0} declined
                  </p>
                </Card>
              </div>

              {data.channels.timeline.length > 0 && (
                <Card className="p-5 space-y-3">
                  <div className="flex items-center justify-between text-xs">
                    <h3 className="text-sm font-bold text-[#123B50]">Daily QR / Link vs Walk-In Rentals</h3>
                    <div className="flex items-center gap-3">
                      <span className="inline-flex items-center gap-1.5"><span className="w-2.5 h-2.5 rounded-sm bg-[#159A9C]" /> QR / Link</span>
                      <span className="inline-flex items-center gap-1.5"><span className="w-2.5 h-2.5 rounded-sm bg-[#F2C078]" /> Walk-In</span>
                    </div>
                  </div>
                  <div className="space-y-2 max-h-56 overflow-y-auto pr-1 text-xs">
                    {data.channels.timeline.map((d: any) => {
                      const totalDay = Number(d.qr_rentals || 0) + Number(d.walkin_rentals || 0);
                      const qrPct = (Number(d.qr_rentals || 0) / maxDailyChannel) * 100;
                      const walkPct = (Number(d.walkin_rentals || 0) / maxDailyChannel) * 100;
                      return (
                        <div key={d.day} className="flex items-center gap-2">
                          <span className="font-mono text-slate-500 w-24 shrink-0">{d.day}</span>
                          <div className="flex-1 h-4 rounded bg-slate-100 overflow-hidden flex">
                            {qrPct > 0 && <div className="h-full bg-[#159A9C]" style={{ width: `${qrPct}%` }} />}
                            {walkPct > 0 && <div className="h-full bg-[#F2C078]" style={{ width: `${walkPct}%` }} />}
                          </div>
                          <span className="font-mono text-slate-600 w-24 text-right shrink-0">
                            {d.qr_rentals} QR / {d.walkin_rentals} WI ({totalDay})
                          </span>
                        </div>
                      );
                    })}
                  </div>
                </Card>
              )}

              <Card className="p-5 space-y-3 overflow-x-auto">
                <div className="flex flex-col sm:flex-row sm:items-center justify-between gap-2">
                  <h3 className="text-sm font-bold text-[#123B50]">
                    Rentals by Source ({filteredChannelRentals.length})
                  </h3>
                  <div className="relative w-full sm:w-64">
                    <Search className="w-3.5 h-3.5 text-slate-400 absolute left-3 top-1/2 -translate-y-1/2" />
                    <Input
                      placeholder="Filter source, rental #, guest..."
                      value={search}
                      onChange={(e) => setSearch(e.target.value)}
                      className="pl-8 h-8 text-xs"
                    />
                  </div>
                </div>
                {filteredChannelRentals.length === 0 ? (
                  <p className="text-xs text-slate-500 py-6 text-center">No rentals found in this date range.</p>
                ) : (
                  <table className="w-full text-xs text-left">
                    <thead className="border-b border-slate-200 text-slate-500">
                      <tr>
                        <th className="py-2 pr-3">Rental #</th>
                        <th className="py-2 px-2">Date</th>
                        <th className="py-2 px-2">Source</th>
                        <th className="py-2 px-2">Customer</th>
                        <th className="py-2 px-2">Boards</th>
                        <th className="py-2 px-2">Status</th>
                        <th className="py-2 pl-2 text-right">Total (USD Eq.)</th>
                      </tr>
                    </thead>
                    <tbody className="divide-y divide-slate-100">
                      {filteredChannelRentals.map((r: any) => (
                        <tr key={r.id}>
                          <td className="py-2 pr-3 font-mono font-bold text-[#123B50]">{r.rental_code}</td>
                          <td className="py-2 px-2 font-mono text-slate-600 whitespace-nowrap">{formatDateTime(r.created_at)}</td>
                          <td className="py-2 px-2">
                            <span
                              className={`inline-block rounded px-2 py-0.5 text-[11px] font-semibold ${
                                r.request_id
                                  ? 'bg-[#159A9C]/15 text-[#123B50]'
                                  : 'bg-[#F2C078]/35 text-[#92400E]'
                              }`}
                            >
                              {r.source}
                            </span>
                          </td>
                          <td className="py-2 px-2 font-medium">{r.customer_name}</td>
                          <td className="py-2 px-2 font-mono text-slate-600">{r.boards || '-'}</td>
                          <td className="py-2 px-2"><StatusLabel status={r.status} /></td>
                          <td className="py-2 pl-2 text-right font-mono font-bold text-[#123B50]">
                            {formatMoney(r.total_usd_eq, 'USD')}<AltAmount inline amount={Number(r.total_usd_eq)} currency="USD" exchangeRate={fxNow} />
                          </td>
                        </tr>
                      ))}
                    </tbody>
                  </table>
                )}
              </Card>
            </div>
          )}
        </>
      )}
    </div>
  );
};
