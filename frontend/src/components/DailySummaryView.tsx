import React, { useCallback, useEffect, useMemo, useState } from 'react';
import {
  AlertTriangle,
  ArrowDownLeft,
  ArrowUpRight,
  Bell,
  CalendarDays,
  ChevronLeft,
  ChevronRight,
  Clock,
  CreditCard,
  Plus,
  RefreshCw,
  Search,
  TimerReset,
  Wrench,
} from 'lucide-react';
import type { DailySummaryResponse } from '@mashmellow/shared';
import { periodLabel } from '@mashmellow/shared';
import { AltAmount } from './ui/AltAmount.tsx';
import { formatDateTime, formatMoney } from '../lib/utils.ts';
import { Button, Card, EmptyState, StatusLabel } from './ui/primitives.tsx';

function getTodayDateString(): string {
  const now = new Date();
  const pad = (n: number) => String(n).padStart(2, '0');
  return `${now.getFullYear()}-${pad(now.getMonth() + 1)}-${pad(now.getDate())}`;
}

function shiftDateString(dateStr: string, deltaDays: number): string {
  const d = new Date(`${dateStr}T12:00:00Z`);
  d.setUTCDate(d.getUTCDate() + deltaDays);
  return d.toISOString().slice(0, 10);
}

function formatReadableDate(dateStr: string): string {
  const d = new Date(`${dateStr}T12:00:00Z`);
  return d.toLocaleDateString(undefined, { weekday: 'short', month: 'short', day: 'numeric', year: 'numeric' });
}

type SummarySection = 'all' | 'out' | 'late' | 'damaged' | 'qr' | 'returns' | 'payments';

interface DailySummaryViewProps {
  authToken: string;
  refreshSignal: number;
  onOpenRentalById: (rentalId: number, opts?: { focusReturnItemId?: number | null }) => void;
  onNewRental: () => void;
  onQuickExtend: () => void;
  onQuickReturn: () => void;
  onOpenQrQueue: () => void;
  onQuickSearch: () => void;
  onOpenRequestById: (requestId: number) => void;
  onOpenMaintenanceFleet: () => void;
}

export const DailySummaryView: React.FC<DailySummaryViewProps> = ({
  authToken,
  refreshSignal,
  onOpenRentalById,
  onNewRental,
  onQuickExtend,
  onQuickReturn,
  onOpenQrQueue,
  onQuickSearch,
  onOpenRequestById,
  onOpenMaintenanceFleet,
}) => {
  const todayStr = useMemo(() => getTodayDateString(), []);
  const [selectedDate, setSelectedDate] = useState<string>(todayStr);
  const [section, setSection] = useState<SummarySection>('all');
  const [data, setData] = useState<DailySummaryResponse | null>(null);
  const [loading, setLoading] = useState<boolean>(true);
  const [refreshing, setRefreshing] = useState<boolean>(false);
  const [error, setError] = useState<string>('');

  const loadSummary = useCallback(
    async (dateVal: string, silent = false) => {
      if (!silent) setLoading(true);
      else setRefreshing(true);
      setError('');
      try {
        const resp = await fetch(`/api/dashboard/daily-summary?date=${encodeURIComponent(dateVal)}`, {
          headers: { Authorization: `Bearer ${authToken}` },
        });
        const json = await resp.json();
        if (!resp.ok) {
          setError(json.error || 'Could not load summary.');
        } else {
          setData(json as DailySummaryResponse);
        }
      } catch {
        setError('Network error while loading summary.');
      } finally {
        setLoading(false);
        setRefreshing(false);
      }
    },
    [authToken],
  );

  useEffect(() => {
    void loadSummary(selectedDate, data !== null && data.date === selectedDate);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [selectedDate, refreshSignal, loadSummary]);

  const isSelectedToday = selectedDate === todayStr;

  const sectionTabs: Array<{ key: SummarySection; label: string; count?: number }> = [
    { key: 'all', label: 'All Activity', count: data?.activityFeed.length },
    { key: 'out', label: 'Boards Out', count: data?.kpis.boardsOut },
    { key: 'late', label: 'Late', count: data?.kpis.lateBoards },
    { key: 'damaged', label: 'Damaged', count: data?.kpis.damagedBoards },
    { key: 'qr', label: 'QR Waiting', count: data?.kpis.qrWaitingNow },
    { key: 'returns', label: 'Returns', count: data?.kpis.boardsReturned },
    { key: 'payments', label: 'Payments', count: data?.kpis.paymentCount },
  ];

  const activityMeta = (type: DailySummaryResponse['activityFeed'][number]['type']) => {
    switch (type) {
      case 'HANDOVER':
        return { icon: <ArrowUpRight className="w-4 h-4 text-[#159A9C]" />, box: 'bg-[#159A9C]/10 border-[#159A9C]/25' };
      case 'RETURN':
        return { icon: <ArrowDownLeft className="w-4 h-4 text-[#16A34A]" />, box: 'bg-[#16A34A]/10 border-[#16A34A]/25' };
      case 'DAMAGE':
        return { icon: <AlertTriangle className="w-4 h-4 text-[#DC2626]" />, box: 'bg-[#DC2626]/10 border-[#DC2626]/25' };
      case 'QR_REQUEST':
        return { icon: <Bell className="w-4 h-4 text-[#123B50]" />, box: 'bg-[#F2C078]/25 border-[#F2C078]/60' };
      case 'PAYMENT':
        return { icon: <CreditCard className="w-4 h-4 text-[#16A34A]" />, box: 'bg-[#16A34A]/10 border-[#16A34A]/25' };
      case 'EXTENSION':
        return { icon: <TimerReset className="w-4 h-4 text-[#2563EB]" />, box: 'bg-[#2563EB]/10 border-[#2563EB]/25' };
    }
  };

  const kpis = data?.kpis;
  const fxNow = Number(data?.exchangeRate) || 300;

  return (
    <div className="space-y-4">
      {/* Header + Date Selector */}
      <div className="flex flex-col md:flex-row md:items-center justify-between gap-3">
        <div>
          <h1 className="text-lg sm:text-xl font-extrabold text-[#123B50] flex items-center gap-2">
            <CalendarDays className="w-5 h-5 text-[#159A9C]" />
            Daily Summary
          </h1>
          <p className="text-xs text-slate-500 mt-0.5">
            {isSelectedToday ? `Today · ${formatReadableDate(selectedDate)}` : formatReadableDate(selectedDate)}
            {' · '}Boards out, late returns, damages, and QR requests
          </p>
        </div>

        <div className="flex flex-wrap items-center gap-1.5 sm:gap-2">
          <div className="inline-flex items-center rounded-lg border border-slate-200 bg-white overflow-hidden">
            <button
              type="button"
              onClick={() => setSelectedDate((prev) => shiftDateString(prev, -1))}
              aria-label="Previous day"
              className="px-2.5 h-9 flex items-center justify-center text-[#123B50] hover:bg-[#F5F7F6] active:bg-slate-200"
            >
              <ChevronLeft className="w-4 h-4" />
            </button>
            <input
              type="date"
              value={selectedDate}
              onChange={(e) => {
                if (e.target.value) setSelectedDate(e.target.value);
              }}
              className="h-9 px-2 text-xs font-semibold text-[#123B50] bg-transparent border-x border-slate-200 focus:outline-none"
            />
            <button
              type="button"
              onClick={() => setSelectedDate((prev) => shiftDateString(prev, 1))}
              aria-label="Next day"
              className="px-2.5 h-9 flex items-center justify-center text-[#123B50] hover:bg-[#F5F7F6] active:bg-slate-200"
            >
              <ChevronRight className="w-4 h-4" />
            </button>
          </div>

          {!isSelectedToday && (
            <Button size="sm" variant="outline" onClick={() => setSelectedDate(todayStr)} className="h-9">
              Today
            </Button>
          )}

          <Button
            size="sm"
            variant="outline"
            onClick={() => void loadSummary(selectedDate, true)}
            disabled={refreshing}
            className="h-9"
          >
            <RefreshCw className={`w-3.5 h-3.5 ${refreshing ? 'animate-spin' : ''}`} />
            <span className="hidden sm:inline">Refresh</span>
          </Button>
        </div>
      </div>

      {error && (
        <div className="rounded-lg border border-[#DC2626]/30 bg-[#DC2626]/10 px-3 py-2 text-xs font-medium text-[#DC2626]">
          {error}
        </div>
      )}

      {/* 4 Primary Summary Cards */}
      <div className="grid grid-cols-2 lg:grid-cols-4 gap-3">
        <button
          type="button"
          onClick={() => setSection('out')}
          className={`min-h-[108px] h-full flex flex-col justify-between text-left rounded-xl border p-4 transition active:scale-[0.99] bg-white border-l-4 border-l-[#159A9C] ${
            section === 'out' ? 'border-[#159A9C] ring-1 ring-[#159A9C]/30' : 'border-slate-200 hover:border-[#159A9C]/60'
          }`}
        >
          <div className="flex items-center justify-between gap-2 w-full">
            <span className="text-[11px] font-bold uppercase tracking-wide text-slate-500">
              {isSelectedToday ? 'Boards Out Today' : 'Boards Out'}
            </span>
            <ArrowUpRight className="w-4 h-4 text-[#159A9C] shrink-0" />
          </div>
          <p className="mt-2 text-3xl font-extrabold font-mono text-[#123B50] tabular-nums">
            {loading && !kpis ? '—' : kpis?.boardsOut ?? 0}
          </p>
          <p className="mt-1 text-[11px] text-slate-500">
            Returned: <strong className="text-[#263238]">{kpis?.boardsReturned ?? 0}</strong>
            {' · '}
            Booked: <strong className="text-[#263238]">{kpis?.boardsAllocated ?? 0}</strong>
          </p>
        </button>

        <button
          type="button"
          onClick={() => setSection('late')}
          className={`min-h-[108px] h-full flex flex-col justify-between text-left rounded-xl border p-4 transition active:scale-[0.99] bg-white border-l-4 ${
            (kpis?.lateBoards ?? 0) > 0 ? 'border-l-[#DC2626]' : 'border-l-[#16A34A]'
          } ${
            section === 'late'
              ? (kpis?.lateBoards ?? 0) > 0
                ? 'border-[#DC2626] ring-1 ring-[#DC2626]/30'
                : 'border-[#16A34A] ring-1 ring-[#16A34A]/30'
              : 'border-slate-200 hover:border-[#DC2626]/50'
          }`}
        >
          <div className="flex items-center justify-between gap-2 w-full">
            <span className="text-[11px] font-bold uppercase tracking-wide text-slate-500">Late to Return</span>
            <Clock
              className={`w-4 h-4 shrink-0 ${(kpis?.lateBoards ?? 0) > 0 ? 'text-[#DC2626]' : 'text-[#16A34A]'}`}
            />
          </div>
          <p
            className={`mt-2 text-3xl font-extrabold font-mono tabular-nums ${
              (kpis?.lateBoards ?? 0) > 0 ? 'text-[#DC2626]' : 'text-[#16A34A]'
            }`}
          >
            {loading && !kpis ? '—' : kpis?.lateBoards ?? 0}
          </p>
          <p className="mt-1 text-[11px] text-slate-500">
            {isSelectedToday ? 'Still out past due time' : 'Past due & still out'}
            {(kpis?.returnedLateCount ?? 0) > 0 ? ` · Returned late: ${kpis?.returnedLateCount}` : ''}
          </p>
        </button>

        <button
          type="button"
          onClick={() => setSection('damaged')}
          className={`min-h-[108px] h-full flex flex-col justify-between text-left rounded-xl border p-4 transition active:scale-[0.99] bg-white border-l-4 ${
            (kpis?.damagedBoards ?? 0) > 0 ? 'border-l-[#DC2626]' : 'border-l-[#16A34A]'
          } ${
            section === 'damaged'
              ? 'border-[#DC2626] ring-1 ring-[#DC2626]/30'
              : 'border-slate-200 hover:border-[#DC2626]/50'
          }`}
        >
          <div className="flex items-center justify-between gap-2 w-full">
            <span className="text-[11px] font-bold uppercase tracking-wide text-slate-500">
              {isSelectedToday ? 'Damaged Today' : 'Damaged Boards'}
            </span>
            <AlertTriangle
              className={`w-4 h-4 shrink-0 ${(kpis?.damagedBoards ?? 0) > 0 ? 'text-[#DC2626]' : 'text-[#16A34A]'}`}
            />
          </div>
          <p
            className={`mt-2 text-3xl font-extrabold font-mono tabular-nums ${
              (kpis?.damagedBoards ?? 0) > 0 ? 'text-[#DC2626]' : 'text-[#123B50]'
            }`}
          >
            {loading && !kpis ? '—' : kpis?.damagedBoards ?? 0}
          </p>
          <p className="mt-1 text-[11px] text-slate-500">
            {kpis?.damageIncidents ?? 0} issue{(kpis?.damageIncidents ?? 0) === 1 ? '' : 's'}
            {' · '}
            <strong className="text-[#263238]">{formatMoney(kpis?.damageFeeUsdEq ?? 0, 'USD')}</strong>
            <span className="text-slate-400"> (≈ {formatMoney((kpis?.damageFeeUsdEq ?? 0) * fxNow, 'LKR')})</span>
          </p>
        </button>

        <button
          type="button"
          onClick={() => setSection('qr')}
          className={`min-h-[108px] h-full flex flex-col justify-between text-left rounded-xl border p-4 transition active:scale-[0.99] bg-white border-l-4 border-l-[#F2C078] ${
            section === 'qr' ? 'border-[#F2C078] ring-1 ring-[#F2C078]/60' : 'border-slate-200 hover:border-[#F2C078]'
          }`}
        >
          <div className="flex items-center justify-between gap-2 w-full">
            <span className="text-[11px] font-bold uppercase tracking-wide text-slate-500">QR Waiting</span>
            <Bell className="w-4 h-4 text-[#123B50] shrink-0" />
          </div>
          <p className="mt-2 text-3xl font-extrabold font-mono text-[#123B50] tabular-nums">
            {loading && !kpis ? '—' : kpis?.qrWaitingNow ?? 0}
          </p>
          <p className="mt-1 text-[11px] text-slate-500">
            {isSelectedToday ? 'New today' : 'On date'}:{' '}
            <strong className="text-[#263238]">{kpis?.qrReceivedOnDate ?? 0}</strong>
            {' · '}
            Approved: <strong className="text-[#263238]">{kpis?.qrApprovedOnDate ?? 0}</strong>
          </p>
        </button>
      </div>

      {/* Compact Operations & Revenue Strip */}
      {kpis && (
        <Card className="p-3.5 grid grid-cols-2 sm:grid-cols-3 lg:grid-cols-6 gap-3 text-xs">
          <div>
            <span className="text-[11px] text-slate-500 block">Revenue USD</span>
            <span className="font-mono font-bold text-[#123B50] tabular-nums">
              {formatMoney(kpis.revenueUsd, 'USD')}
            </span>
            <AltAmount amount={kpis.revenueUsd} currency="USD" exchangeRate={fxNow} className="text-left" />
          </div>
          <div>
            <span className="text-[11px] text-slate-500 block">Revenue LKR</span>
            <span className="font-mono font-bold text-[#123B50] tabular-nums">
              {formatMoney(kpis.revenueLkr, 'LKR')}
            </span>
            <AltAmount amount={kpis.revenueLkr} currency="LKR" exchangeRate={fxNow} className="text-left" />
          </div>
          <div>
            <span className="text-[11px] text-slate-500 block">Rentals Opened</span>
            <span className="font-mono font-bold text-[#123B50] tabular-nums">{kpis.rentalsCreated}</span>
          </div>
          <div>
            <span className="text-[11px] text-slate-500 block">Extensions</span>
            <span className="font-mono font-bold text-[#123B50] tabular-nums">{kpis.extensionsCount}</span>
          </div>
          <div>
            <span className="text-[11px] text-slate-500 block">Ready Now</span>
            <span className="font-mono font-bold text-[#16A34A] tabular-nums">
              {kpis.availableNow}/{kpis.totalBoards}
            </span>
          </div>
          <button
            type="button"
            onClick={onOpenMaintenanceFleet}
            className="text-left group"
          >
            <span className="text-[11px] text-slate-500 block flex items-center gap-1">
              <Wrench className="w-3 h-3" />
              In Maintenance
            </span>
            <span className="font-mono font-bold text-[#123B50] group-hover:text-[#159A9C] tabular-nums">
              {kpis.maintenanceNow} {kpis.damageHoldNow > 0 ? `(${kpis.damageHoldNow} hold)` : ''}
            </span>
          </button>
        </Card>
      )}

      {/* Quick Actions Bar (matched 5-column size & keyboard shortcuts) */}
      <div className="grid grid-cols-2 sm:grid-cols-3 lg:grid-cols-5 gap-3">
        <button
          type="button"
          onClick={onNewRental}
          className="min-h-[108px] h-full flex flex-col justify-between text-left rounded-xl border border-[#159A9C] bg-[#159A9C] p-4 text-white shadow-xs transition hover:bg-[#118284] active:scale-[0.99]"
        >
          <div className="flex items-center justify-between gap-2 w-full">
            <Plus className="w-5 h-5 shrink-0" />
            <kbd className="hidden sm:inline-flex items-center rounded border border-white/30 bg-white/15 px-1.5 py-0.5 font-mono text-[10px] font-semibold leading-none tracking-tight text-white">
              Ctrl+N
            </kbd>
          </div>
          <div>
            <p className="text-base font-extrabold leading-tight">New Rental</p>
            <p className="mt-1 text-[11px] text-white/80">Open POS counter</p>
          </div>
        </button>

        <button
          type="button"
          onClick={onQuickExtend}
          className="min-h-[108px] h-full flex flex-col justify-between text-left rounded-xl border border-slate-200 bg-white p-4 text-[#123B50] shadow-xs transition hover:border-[#159A9C]/60 hover:bg-[#F5F7F6] active:scale-[0.99]"
        >
          <div className="flex items-center justify-between gap-2 w-full">
            <TimerReset className="w-5 h-5 text-[#2563EB] shrink-0" />
            <kbd className="hidden sm:inline-flex items-center rounded border border-slate-300 bg-[#F5F7F6] px-1.5 py-0.5 font-mono text-[10px] font-semibold leading-none tracking-tight text-slate-600">
              Ctrl+E
            </kbd>
          </div>
          <div>
            <p className="text-base font-extrabold leading-tight">Extend</p>
            <p className="mt-1 text-[11px] text-slate-500">Add time to a board</p>
          </div>
        </button>

        <button
          type="button"
          onClick={onQuickReturn}
          className="min-h-[108px] h-full flex flex-col justify-between text-left rounded-xl border border-slate-200 bg-white p-4 text-[#123B50] shadow-xs transition hover:border-[#16A34A]/60 hover:bg-[#F5F7F6] active:scale-[0.99]"
        >
          <div className="flex items-center justify-between gap-2 w-full">
            <ArrowDownLeft className="w-5 h-5 text-[#16A34A] shrink-0" />
            <kbd className="hidden sm:inline-flex items-center rounded border border-slate-300 bg-[#F5F7F6] px-1.5 py-0.5 font-mono text-[10px] font-semibold leading-none tracking-tight text-slate-600">
              Ctrl+R
            </kbd>
          </div>
          <div>
            <p className="text-base font-extrabold leading-tight">Return</p>
            <p className="mt-1 text-[11px] text-slate-500">Check board back in</p>
          </div>
        </button>

        <button
          type="button"
          onClick={onOpenQrQueue}
          className="min-h-[108px] h-full flex flex-col justify-between text-left rounded-xl border border-slate-200 bg-white p-4 text-[#123B50] shadow-xs transition hover:border-[#F2C078] hover:bg-[#F5F7F6] active:scale-[0.99]"
        >
          <div className="flex items-center justify-between gap-2 w-full">
            <Bell className="w-5 h-5 text-[#123B50] shrink-0" />
            <kbd className="hidden sm:inline-flex items-center rounded border border-slate-300 bg-[#F5F7F6] px-1.5 py-0.5 font-mono text-[10px] font-semibold leading-none tracking-tight text-slate-600">
              Ctrl+Q
            </kbd>
          </div>
          <div>
            <p className="text-base font-extrabold leading-tight">QR Queue</p>
            <p className="mt-1 text-[11px] text-slate-500">Review guest requests</p>
          </div>
        </button>

        <button
          type="button"
          onClick={onQuickSearch}
          className="min-h-[108px] h-full flex flex-col justify-between text-left rounded-xl border border-slate-200 bg-white p-4 text-[#123B50] shadow-xs transition hover:border-[#159A9C]/60 hover:bg-[#F5F7F6] active:scale-[0.99]"
        >
          <div className="flex items-center justify-between gap-2 w-full">
            <Search className="w-5 h-5 text-[#159A9C] shrink-0" />
            <kbd className="hidden sm:inline-flex items-center rounded border border-slate-300 bg-[#F5F7F6] px-1.5 py-0.5 font-mono text-[10px] font-semibold leading-none tracking-tight text-slate-600">
              Ctrl+S
            </kbd>
          </div>
          <div>
            <p className="text-base font-extrabold leading-tight">Search</p>
            <p className="mt-1 text-[11px] text-slate-500">Name, board #, size, WhatsApp</p>
          </div>
        </button>
      </div>

      {/* Single-Row Scrollable Section Tabs */}
      <div className="flex items-center gap-1.5 overflow-x-auto no-scrollbar pb-0.5 border-b border-slate-200">
        {sectionTabs.map((t) => {
          const active = section === t.key;
          return (
            <button
              key={t.key}
              type="button"
              onClick={() => setSection(t.key)}
              className={`shrink-0 px-3 py-2 text-xs font-semibold border-b-2 transition-colors whitespace-nowrap ${
                active
                  ? 'border-[#159A9C] text-[#123B50]'
                  : 'border-transparent text-slate-500 hover:text-[#123B50]'
              }`}
            >
              {t.label}
              {t.count !== undefined && (
                <span className={`ml-1.5 font-mono tabular-nums ${active ? 'text-[#159A9C]' : 'text-slate-400'}`}>
                  {t.count}
                </span>
              )}
            </button>
          );
        })}
      </div>

      {loading && !data ? (
        <div className="py-10 text-center text-xs text-slate-500">Loading daily summary...</div>
      ) : !data ? null : (
        <div className="space-y-4">
          {/* ALL ACTIVITY VIEW */}
          {section === 'all' && (
            <div className="grid grid-cols-1 lg:grid-cols-12 gap-4">
              {/* Left Column: Urgent Action Queues */}
              <div className="lg:col-span-5 space-y-4">
                {/* Late to Return Alert Panel */}
                <Card className="overflow-hidden border-slate-200">
                  <div className="bg-[#123B50] px-4 py-2.5 flex items-center justify-between">
                    <h2 className="text-xs font-bold text-white flex items-center gap-2">
                      <Clock className="w-4 h-4 text-[#F2C078]" />
                      Late to Return ({data.lateBoardsList.length})
                    </h2>
                    {data.lateBoardsList.length > 0 && (
                      <button
                        type="button"
                        onClick={() => setSection('late')}
                        className="text-[11px] font-semibold text-[#F2C078] hover:underline"
                      >
                        See all →
                      </button>
                    )}
                  </div>
                  <div className="p-3 bg-white">
                    {data.lateBoardsList.length === 0 ? (
                      <p className="text-xs text-slate-500 py-2">No overdue boards right now.</p>
                    ) : (
                      <div className="divide-y divide-slate-100">
                        {data.lateBoardsList.slice(0, 5).map((item) => (
                          <div key={item.rental_item_id} className="py-2 flex items-center justify-between gap-2 text-xs">
                            <div className="min-w-0">
                              <p className="font-semibold text-[#123B50] truncate">
                                <span className="font-mono">{item.board_number}</span> · {item.customer_name}
                              </p>
                              <p className="text-[11px] text-[#DC2626] font-medium">
                                {item.hours_late}h late · {item.rental_code}
                              </p>
                            </div>
                            <Button
                              size="sm"
                              variant="secondary"
                              onClick={() =>
                                onOpenRentalById(item.rental_id, { focusReturnItemId: item.rental_item_id })
                              }
                            >
                              Return
                            </Button>
                          </div>
                        ))}
                      </div>
                    )}
                  </div>
                </Card>

                {/* QR Waiting Queue Panel */}
                <Card className="overflow-hidden border-slate-200">
                  <div className="bg-[#123B50] px-4 py-2.5 flex items-center justify-between">
                    <h2 className="text-xs font-bold text-white flex items-center gap-2">
                      <Bell className="w-4 h-4 text-[#F2C078]" />
                      QR Requests Waiting ({data.qrWaitingList.length})
                    </h2>
                    <button
                      type="button"
                      onClick={onOpenQrQueue}
                      className="text-[11px] font-semibold text-[#F2C078] hover:underline"
                    >
                      Open Queue →
                    </button>
                  </div>
                  <div className="p-3 bg-white">
                    {data.qrWaitingList.length === 0 ? (
                      <p className="text-xs text-slate-500 py-2">No QR requests waiting for approval.</p>
                    ) : (
                      <div className="divide-y divide-slate-100">
                        {data.qrWaitingList.slice(0, 5).map((q) => (
                          <div
                            key={q.id}
                            onClick={() => onOpenRequestById(q.id)}
                            className="py-2 flex items-center justify-between gap-2 text-xs cursor-pointer hover:bg-[#F5F7F6]/70 rounded px-1 -mx-1"
                          >
                            <div className="min-w-0">
                              <p className="font-semibold text-[#123B50] truncate">
                                <span className="font-mono">{q.request_code}</span> · {q.customer_name}
                              </p>
                              <p className="text-[11px] text-slate-500 truncate">
                                {q.items_summary || periodLabel(q.period_type)} · {q.currency}
                              </p>
                            </div>
                            <Button
                              size="sm"
                              onClick={(e) => {
                                e.stopPropagation();
                                onOpenRequestById(q.id);
                              }}
                            >
                              Open
                            </Button>
                          </div>
                        ))}
                      </div>
                    )}
                  </div>
                </Card>

                {/* Damages on Selected Date */}
                <Card className="overflow-hidden border-slate-200">
                  <div className="bg-[#123B50] px-4 py-2.5 flex items-center justify-between">
                    <h2 className="text-xs font-bold text-white flex items-center gap-2">
                      <AlertTriangle className="w-4 h-4 text-[#F2C078]" />
                      Damages ({data.kpis.damagedBoards} board{data.kpis.damagedBoards === 1 ? '' : 's'})
                    </h2>
                    {data.damagedList.length > 0 && (
                      <button
                        type="button"
                        onClick={() => setSection('damaged')}
                        className="text-[11px] font-semibold text-[#F2C078] hover:underline"
                      >
                        See all →
                      </button>
                    )}
                  </div>
                  <div className="p-3 bg-white">
                    {data.damagedList.length === 0 ? (
                      <p className="text-xs text-slate-500 py-2">No new board damage logged on this date.</p>
                    ) : (
                      <div className="divide-y divide-slate-100">
                        {data.damagedList.slice(0, 5).map((d) => (
                          <div
                            key={d.id}
                            onClick={() => onOpenRentalById(d.rental_id)}
                            className="py-2 flex items-center justify-between gap-2 text-xs cursor-pointer hover:bg-[#F5F7F6]/70 rounded px-1 -mx-1"
                          >
                            <div className="min-w-0">
                              <p className="font-semibold text-[#123B50] truncate">
                                <span className="font-mono">{d.board_number}</span> · {d.damage_name}
                              </p>
                              <p className="text-[11px] text-slate-500 truncate">
                                {d.customer_name} · {d.zone} · {d.severity}
                              </p>
                            </div>
                            <span className="font-mono font-bold text-[#DC2626] shrink-0 tabular-nums text-right">
                              {formatMoney(d.assessed_fee, d.currency)}
                              <AltAmount amount={d.assessed_fee} currency={d.currency} exchangeRate={d.fx_rate} />
                            </span>
                          </div>
                        ))}
                      </div>
                    )}
                  </div>
                </Card>
              </div>

              {/* Right Column: Full Chronological Activity Feed */}
              <div className="lg:col-span-7">
                <Card className="overflow-hidden border-slate-200">
                  <div className="bg-[#123B50] px-4 py-2.5 flex items-center justify-between">
                    <h2 className="text-xs font-bold text-white">
                      All Activity ({data.activityFeed.length})
                    </h2>
                    <span className="text-[11px] font-mono text-[#F2C078]">{data.date}</span>
                  </div>
                  <div className="p-3 sm:p-4 bg-white">
                    {data.activityFeed.length === 0 ? (
                      <EmptyState
                        title="No activity on this date"
                        description="Handovers, returns, damages, QR requests, extensions, and payments will appear here."
                      />
                    ) : (
                      <div className="divide-y divide-slate-100">
                        {data.activityFeed.map((ev) => {
                          const meta = activityMeta(ev.type);
                          const clickable = Boolean(ev.rental_id || ev.request_id);
                          return (
                            <div
                              key={ev.id}
                              onClick={() => {
                                if (ev.rental_id) onOpenRentalById(ev.rental_id);
                                else if (ev.request_id) onOpenRequestById(ev.request_id);
                              }}
                              className={`py-2.5 flex items-start gap-3 text-xs ${
                                clickable ? 'cursor-pointer hover:bg-[#F5F7F6]/70 rounded-lg px-2 -mx-2' : ''
                              }`}
                            >
                              <div className={`w-8 h-8 rounded-lg border flex items-center justify-center shrink-0 ${meta.box}`}>
                                {meta.icon}
                              </div>
                              <div className="flex-1 min-w-0">
                                <div className="flex items-start justify-between gap-2">
                                  <p className="font-semibold text-[#123B50]">{ev.title}</p>
                                  {ev.amount_label && (
                                    <span className="font-mono font-bold text-[#123B50] shrink-0 tabular-nums">
                                      {ev.amount_label}
                                    </span>
                                  )}
                                </div>
                                <p className="text-[11px] text-slate-500 mt-0.5 truncate">{ev.subtitle}</p>
                                <p className="text-[11px] text-slate-400 mt-0.5 tabular-nums">
                                  {formatDateTime(ev.timestamp)}
                                </p>
                              </div>
                            </div>
                          );
                        })}
                      </div>
                    )}
                  </div>
                </Card>
              </div>
            </div>
          )}

          {/* BOARDS OUT LIST */}
          {section === 'out' && (
            <Card className="overflow-hidden border-slate-200">
              <div className="p-4 bg-white">
                {data.boardsOutList.length === 0 ? (
                  <EmptyState
                    title="No boards handed over on this date"
                    description="Boards handed over during counter or QR checkout appear here."
                  />
                ) : (
                  <div className="divide-y divide-slate-100">
                    {data.boardsOutList.map((item) => (
                      <div
                        key={item.rental_item_id}
                        className="py-3 flex flex-col sm:flex-row sm:items-center justify-between gap-2 text-xs"
                      >
                        <div className="space-y-0.5">
                          <div className="flex flex-wrap items-center gap-2">
                            <span className="font-mono font-bold text-sm text-[#123B50]">{item.board_number}</span>
                            <span className="text-slate-600">{item.category_name}</span>
                            <StatusLabel status={item.item_status} />
                          </div>
                          <p className="text-slate-600">
                            {item.customer_name} · <span className="font-mono">{item.rental_code}</span> · Out{' '}
                            {formatDateTime(item.handover_at)} · Due {formatDateTime(item.expected_return_time)}
                          </p>
                        </div>
                        <Button size="sm" variant="outline" onClick={() => onOpenRentalById(item.rental_id)}>
                          Open Rental
                        </Button>
                      </div>
                    ))}
                  </div>
                )}
              </div>
            </Card>
          )}

          {/* LATE TO RETURN LIST */}
          {section === 'late' && (
            <Card className="overflow-hidden border-slate-200">
              <div className="p-4 bg-white">
                {data.lateBoardsList.length === 0 ? (
                  <EmptyState
                    title="No late boards"
                    description="All handed-over boards are currently within their return window."
                  />
                ) : (
                  <div className="divide-y divide-slate-100">
                    {data.lateBoardsList.map((item) => (
                      <div
                        key={item.rental_item_id}
                        className="py-3 flex flex-col sm:flex-row sm:items-center justify-between gap-2 text-xs"
                      >
                        <div className="space-y-0.5">
                          <div className="flex flex-wrap items-center gap-2">
                            <span className="font-mono font-bold text-sm text-[#123B50]">{item.board_number}</span>
                            <span className="text-slate-600">{item.category_name}</span>
                            <span className="font-mono font-bold text-[#DC2626]">{item.hours_late}h overdue</span>
                          </div>
                          <p className="text-slate-600">
                            {item.customer_name} ({item.customer_whatsapp}) ·{' '}
                            <span className="font-mono">{item.rental_code}</span> · Due{' '}
                            {formatDateTime(item.expected_return_time)}
                          </p>
                        </div>
                        <div className="flex items-center gap-2 shrink-0">
                          <Button
                            size="sm"
                            variant="secondary"
                            onClick={() => onOpenRentalById(item.rental_id, { focusReturnItemId: item.rental_item_id })}
                          >
                            Return Inspect
                          </Button>
                          <Button size="sm" variant="outline" onClick={() => onOpenRentalById(item.rental_id)}>
                            Open
                          </Button>
                        </div>
                      </div>
                    ))}
                  </div>
                )}
              </div>
            </Card>
          )}

          {/* DAMAGED BOARDS LIST */}
          {section === 'damaged' && (
            <Card className="overflow-hidden border-slate-200">
              <div className="p-4 bg-white">
                {data.damagedList.length === 0 ? (
                  <EmptyState
                    title="No damage logged on this date"
                    description="New damage items recorded during inspections appear here."
                  />
                ) : (
                  <div className="divide-y divide-slate-100">
                    {data.damagedList.map((d) => (
                      <div
                        key={d.id}
                        className="py-3 flex flex-col sm:flex-row sm:items-center justify-between gap-2 text-xs"
                      >
                        <div className="space-y-0.5">
                          <div className="flex flex-wrap items-center gap-2">
                            <span className="font-mono font-bold text-sm text-[#123B50]">{d.board_number}</span>
                            <span className="font-semibold text-[#DC2626]">{d.damage_name}</span>
                            <StatusLabel status={d.severity} />
                            {d.resolved && <StatusLabel status="COMPLETED" />}
                          </div>
                          <p className="text-slate-600">
                            {d.customer_name} · <span className="font-mono">{d.rental_code}</span> · Zone: {d.zone} ·{' '}
                            {formatDateTime(d.created_at)}
                            {d.description ? ` — ${d.description}` : ''}
                          </p>
                        </div>
                        <div className="flex items-center gap-3 shrink-0">
                          <span className="font-mono font-bold text-sm text-[#DC2626] tabular-nums text-right">
                            {formatMoney(d.assessed_fee, d.currency)}
                            <AltAmount amount={d.assessed_fee} currency={d.currency} exchangeRate={d.fx_rate} />
                          </span>
                          <Button size="sm" variant="outline" onClick={() => onOpenRentalById(d.rental_id)}>
                            Open
                          </Button>
                        </div>
                      </div>
                    ))}
                  </div>
                )}
              </div>
            </Card>
          )}

          {/* QR REQUESTS & WAITING */}
          {section === 'qr' && (
            <div className="space-y-4">
              <Card className="overflow-hidden border-slate-200">
                <div className="bg-[#123B50] px-4 py-2.5 flex items-center justify-between">
                  <h2 className="text-xs font-bold text-white">
                    Currently Waiting for Approval ({data.qrWaitingList.length})
                  </h2>
                  <button
                    type="button"
                    onClick={onOpenQrQueue}
                    className="text-[11px] font-semibold text-[#F2C078] hover:underline"
                  >
                    Full QR Queue →
                  </button>
                </div>
                <div className="p-4 bg-white">
                  {data.qrWaitingList.length === 0 ? (
                    <p className="text-xs text-slate-500 py-2">All caught up — no QR requests waiting right now.</p>
                  ) : (
                    <div className="divide-y divide-slate-100">
                      {data.qrWaitingList.map((q) => (
                        <div
                          key={q.id}
                          onClick={() => onOpenRequestById(q.id)}
                          className="py-3 flex flex-col sm:flex-row sm:items-center justify-between gap-2 text-xs cursor-pointer hover:bg-[#F5F7F6]/70 rounded-lg px-2 -mx-2"
                        >
                          <div className="space-y-0.5">
                            <div className="flex flex-wrap items-center gap-2">
                              <span className="font-mono font-bold text-sm text-[#123B50]">{q.request_code}</span>
                              <span className="font-semibold text-[#263238]">{q.customer_name}</span>
                              <StatusLabel status={q.status} />
                            </div>
                            <p className="text-slate-600">
                              {q.customer_whatsapp} · {q.items_summary || 'Board request'} · {periodLabel(q.period_type)} (
                              {q.currency}) · {formatDateTime(q.created_at)}
                            </p>
                          </div>
                          <Button
                            size="sm"
                            onClick={(e) => {
                              e.stopPropagation();
                              onOpenRequestById(q.id);
                            }}
                          >
                            Open Ticket
                          </Button>
                        </div>
                      ))}
                    </div>
                  )}
                </div>
              </Card>

              <Card className="overflow-hidden border-slate-200">
                <div className="bg-[#123B50] px-4 py-2.5 flex items-center justify-between">
                  <h2 className="text-xs font-bold text-white">
                    QR Requests Received on {data.date} ({data.qrOnDateList.length})
                  </h2>
                </div>
                <div className="p-4 bg-white">
                  {data.qrOnDateList.length === 0 ? (
                    <p className="text-xs text-slate-500 py-2">No QR requests were submitted on this date.</p>
                  ) : (
                    <div className="divide-y divide-slate-100">
                      {data.qrOnDateList.map((q) => (
                        <div
                          key={q.id}
                          onClick={() => onOpenRequestById(q.id)}
                          className="py-3 flex flex-col sm:flex-row sm:items-center justify-between gap-2 text-xs cursor-pointer hover:bg-[#F5F7F6]/70 rounded-lg px-2 -mx-2"
                        >
                          <div className="space-y-0.5">
                            <div className="flex flex-wrap items-center gap-2">
                              <span className="font-mono font-bold text-sm text-[#123B50]">{q.request_code}</span>
                              <span className="font-semibold text-[#263238]">{q.customer_name}</span>
                              <StatusLabel status={q.status} />
                            </div>
                            <p className="text-slate-600">
                              {q.customer_whatsapp} · {q.items_summary || 'Board request'} · {periodLabel(q.period_type)} (
                              {q.currency}) · {formatDateTime(q.created_at)}
                            </p>
                          </div>
                          <Button
                            size="sm"
                            variant={q.status === 'PENDING' ? 'primary' : 'outline'}
                            onClick={(e) => {
                              e.stopPropagation();
                              onOpenRequestById(q.id);
                            }}
                          >
                            {q.status === 'PENDING' ? 'Open Ticket' : 'View'}
                          </Button>
                        </div>
                      ))}
                    </div>
                  )}
                </div>
              </Card>
            </div>
          )}

          {/* RETURNS LIST */}
          {section === 'returns' && (
            <Card className="overflow-hidden border-slate-200">
              <div className="p-4 bg-white">
                {data.returnsList.length === 0 ? (
                  <EmptyState
                    title="No returns on this date"
                    description="Boards checked back in during return inspection appear here."
                  />
                ) : (
                  <div className="divide-y divide-slate-100">
                    {data.returnsList.map((item) => (
                      <div
                        key={item.rental_item_id}
                        className="py-3 flex flex-col sm:flex-row sm:items-center justify-between gap-2 text-xs"
                      >
                        <div className="space-y-0.5">
                          <div className="flex flex-wrap items-center gap-2">
                            <span className="font-mono font-bold text-sm text-[#123B50]">{item.board_number}</span>
                            <span className="text-slate-600">{item.category_name}</span>
                            <StatusLabel status={item.item_status} />
                            {item.was_late && (
                              <span className="text-[11px] font-bold text-[#DC2626]">Returned Late</span>
                            )}
                          </div>
                          <p className="text-slate-600">
                            {item.customer_name} · <span className="font-mono">{item.rental_code}</span> · Returned{' '}
                            {formatDateTime(item.return_at)}
                          </p>
                        </div>
                        <Button size="sm" variant="outline" onClick={() => onOpenRentalById(item.rental_id)}>
                          Open Rental
                        </Button>
                      </div>
                    ))}
                  </div>
                )}
              </div>
            </Card>
          )}

          {/* PAYMENTS LIST */}
          {section === 'payments' && (
            <Card className="overflow-hidden border-slate-200">
              <div className="p-4 bg-white">
                {data.paymentsList.length === 0 ? (
                  <EmptyState
                    title="No payments recorded on this date"
                    description="Cash, card, bank transfer, and online payments appear here."
                  />
                ) : (
                  <div className="divide-y divide-slate-100">
                    {data.paymentsList.map((p) => (
                      <div
                        key={p.id}
                        className="py-3 flex flex-col sm:flex-row sm:items-center justify-between gap-2 text-xs"
                      >
                        <div className="space-y-0.5">
                          <p className="font-semibold text-[#123B50]">
                            {p.customer_name} · <span className="font-mono">{p.rental_code}</span>
                          </p>
                          <p className="text-slate-500">
                            {p.method}
                            {p.reference ? ` · ${p.reference}` : ''} · {formatDateTime(p.paid_at)}
                          </p>
                        </div>
                        <div className="flex items-center gap-3 shrink-0">
                          <span className="font-mono font-bold text-sm text-[#16A34A] tabular-nums text-right">
                            {formatMoney(p.amount, p.currency)}
                            <AltAmount amount={p.amount} currency={p.currency} exchangeRate={p.fx_rate} />
                          </span>
                          <Button size="sm" variant="outline" onClick={() => onOpenRentalById(p.rental_id)}>
                            Open
                          </Button>
                        </div>
                      </div>
                    ))}
                  </div>
                )}
              </div>
            </Card>
          )}
        </div>
      )}
    </div>
  );
};
