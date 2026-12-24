import React, { useCallback, useEffect, useMemo, useState } from 'react';
import { Download, ShieldCheck, Trash2 } from 'lucide-react';
import { Button, Card, Input, Select } from './ui/primitives.tsx';
import { MoneyPairInput } from './ui/MoneyPairInput.tsx';

type DataGroupKey = 'rentals' | 'customers' | 'financials' | 'inspections' | 'boards' | 'categories';
type DataFilterMode = 'all' | 'weekly' | 'monthly' | 'days' | 'amount' | 'last_n';

interface DataManagementPanelProps {
  authToken: string;
  isOwner: boolean;
  /** LKR per 1 USD, for the linked LKR box next to the amount filter. */
  exchangeRate?: number;
  onDataChanged?: () => void;
}

const DATA_GROUPS: Array<{ key: DataGroupKey; label: string; hint?: string }> = [
  { key: 'rentals', label: 'Rentals, QR requests & rental items' },
  { key: 'customers', label: 'Customers & loyalty records' },
  { key: 'financials', label: 'Payments, invoices & deposits' },
  { key: 'inspections', label: 'Inspections & damage logs' },
  { key: 'boards', label: 'Boards (inventory)' },
  { key: 'categories', label: 'Categories & rental rates' },
];

const ACTIVITY_GROUP_KEYS: DataGroupKey[] = ['rentals', 'customers', 'financials', 'inspections'];

export const DataManagementPanel: React.FC<DataManagementPanelProps> = ({
  authToken,
  isOwner,
  exchangeRate = 300,
  onDataChanged,
}) => {
  const [selectedGroups, setSelectedGroups] = useState<DataGroupKey[]>([...ACTIVITY_GROUP_KEYS]);
  const [filterMode, setFilterMode] = useState<DataFilterMode>('all');
  const [daysValue, setDaysValue] = useState('14');
  const [amountValue, setAmountValue] = useState('100');
  const [lastNValue, setLastNValue] = useState('10');
  const [lastNOrder, setLastNOrder] = useState<'newest' | 'oldest'>('newest');
  const [counts, setCounts] = useState<Record<DataGroupKey, number>>({
    rentals: 0,
    customers: 0,
    financials: 0,
    inspections: 0,
    boards: 0,
    categories: 0,
  });
  const [loadingPreview, setLoadingPreview] = useState(false);
  const [confirmText, setConfirmText] = useState('');
  const [backupBusy, setBackupBusy] = useState(false);
  const [removeBusy, setRemoveBusy] = useState(false);
  const [statusMessage, setStatusMessage] = useState('');
  const [errorMessage, setErrorMessage] = useState('');

  const activeFilter = useMemo(() => {
    if (filterMode === 'days') return { mode: 'days' as const, value: Number(daysValue || 0) };
    if (filterMode === 'amount') return { mode: 'amount' as const, value: Number(amountValue || 0) };
    if (filterMode === 'last_n') {
      return { mode: 'last_n' as const, value: Number(lastNValue || 0), order: lastNOrder };
    }
    return { mode: filterMode };
  }, [filterMode, daysValue, amountValue, lastNValue, lastNOrder]);

  const loadPreview = useCallback(async () => {
    if (!isOwner) return;
    setLoadingPreview(true);
    setErrorMessage('');
    try {
      const resp = await fetch('/api/admin/data/preview', {
        method: 'POST',
        headers: {
          Authorization: `Bearer ${authToken}`,
          'Content-Type': 'application/json',
        },
        body: JSON.stringify({ filter: activeFilter }),
      });
      const json = await resp.json();
      if (!resp.ok) {
        setErrorMessage(json?.error || 'Could not calculate record counts.');
        return;
      }
      if (json?.counts) {
        setCounts(json.counts);
      }
    } catch {
      setErrorMessage('Could not load data preview counts.');
    } finally {
      setLoadingPreview(false);
    }
  }, [authToken, isOwner, activeFilter]);

  useEffect(() => {
    const timer = setTimeout(() => {
      loadPreview();
    }, 180);
    return () => clearTimeout(timer);
  }, [loadPreview]);

  const downloadBackupFile = async (): Promise<boolean> => {
    setBackupBusy(true);
    try {
      const resp = await fetch('/api/admin/data/backup', {
        headers: { Authorization: `Bearer ${authToken}` },
      });
      if (!resp.ok) {
        const err = await resp.json().catch(() => ({}));
        setErrorMessage(err?.error || 'Could not download backup file.');
        return false;
      }
      const disposition = resp.headers.get('Content-Disposition') || '';
      const match = disposition.match(/filename="([^"]+)"/);
      const filename = match?.[1] || `mashmellow-backup-${new Date().toISOString().slice(0, 10)}.json`;
      const blob = await resp.blob();
      const url = URL.createObjectURL(blob);
      const a = document.createElement('a');
      a.href = url;
      a.download = filename;
      document.body.appendChild(a);
      a.click();
      a.remove();
      setTimeout(() => URL.revokeObjectURL(url), 1500);
      return true;
    } catch {
      setErrorMessage('Backup download failed.');
      return false;
    } finally {
      setBackupBusy(false);
    }
  };

  const handleManualBackup = async () => {
    setErrorMessage('');
    setStatusMessage('');
    const ok = await downloadBackupFile();
    if (ok) {
      setStatusMessage('Backup file downloaded. Keep it somewhere safe.');
    }
  };

  const toggleGroup = (key: DataGroupKey) => {
    setSelectedGroups((prev) =>
      prev.includes(key) ? prev.filter((k) => k !== key) : [...prev, key],
    );
  };

  const totalSelectedRecords = useMemo(
    () => selectedGroups.reduce((sum, key) => sum + (counts[key] ?? 0), 0),
    [selectedGroups, counts],
  );

  const handleRemoveData = async () => {
    if (confirmText.trim() !== 'DELETE' || totalSelectedRecords === 0) return;
    setRemoveBusy(true);
    setErrorMessage('');
    setStatusMessage('');

    try {
      // Always download a backup copy before permanent deletion
      const backedUp = await downloadBackupFile();
      if (!backedUp) {
        setErrorMessage('Deletion cancelled because the automatic backup could not be downloaded.');
        return;
      }

      const resp = await fetch('/api/admin/data/remove', {
        method: 'POST',
        headers: {
          Authorization: `Bearer ${authToken}`,
          'Content-Type': 'application/json',
        },
        body: JSON.stringify({
          groups: selectedGroups,
          filter: activeFilter,
          confirmText: confirmText.trim(),
        }),
      });
      const json = await resp.json();
      if (!resp.ok) {
        setErrorMessage(json?.error || 'Could not remove selected data.');
        return;
      }

      const skippedTotal = Object.values((json.skipped || {}) as Record<string, number>).reduce(
        (s, n) => s + n,
        0,
      );
      setStatusMessage(
        `Backup downloaded and ${json.totalDeleted ?? 0} record${json.totalDeleted === 1 ? '' : 's'} removed.${
          skippedTotal > 0
            ? ` ${skippedTotal} linked record${skippedTotal === 1 ? ' was' : 's were'} kept safely.`
            : ''
        }`,
      );
      setConfirmText('');
      await loadPreview();
      if (onDataChanged) onDataChanged();
    } catch {
      setErrorMessage('Could not remove selected data.');
    } finally {
      setRemoveBusy(false);
    }
  };

  if (!isOwner) {
    return (
      <Card className="p-6 text-center space-y-2">
        <ShieldCheck className="w-8 h-8 text-slate-400 mx-auto" />
        <h3 className="text-sm font-bold text-[#123B50]">Owner Access Required</h3>
        <p className="text-xs text-slate-600">
          Only the Owner account can download full shop backups or permanently remove previous data.
        </p>
      </Card>
    );
  }

  const canSubmitDelete =
    confirmText.trim() === 'DELETE' && totalSelectedRecords > 0 && !removeBusy && !loadingPreview;

  return (
    <div className="space-y-5 max-w-4xl">
      {statusMessage && (
        <div className="rounded-xl border border-[#16A34A]/30 bg-[#16A34A]/10 px-4 py-3 text-xs font-medium text-[#123B50]">
          {statusMessage}
        </div>
      )}
      {errorMessage && (
        <div className="rounded-xl border border-[#DC2626]/30 bg-[#DC2626]/10 px-4 py-3 text-xs font-medium text-[#DC2626]">
          {errorMessage}
        </div>
      )}

      {/* BACKUP CARD */}
      <Card className="p-5 sm:p-6 flex flex-col sm:flex-row sm:items-center justify-between gap-4">
        <div className="space-y-1">
          <h3 className="text-base font-bold text-[#123B50]">Backup</h3>
          <p className="text-xs text-slate-600 max-w-xl">
            Download a complete copy of the shop&apos;s data (rentals, customers, bills, passport photo references, and boards) as a JSON file. Keep it somewhere safe.
          </p>
        </div>
        <Button
          variant="outline"
          onClick={handleManualBackup}
          disabled={backupBusy || removeBusy}
          className="shrink-0 bg-white"
        >
          <Download className="w-4 h-4" />
          {backupBusy ? 'Downloading...' : 'Download backup'}
        </Button>
      </Card>

      {/* REMOVE DATA CARD */}
      <div className="rounded-2xl border border-[#FCA5A5] bg-white p-5 sm:p-6 space-y-5">
        <div className="space-y-1.5">
          <h3 className="text-base font-bold text-[#B91C1C]">Remove data</h3>
          <p className="text-xs text-slate-600">
            Permanently delete the selected data — for example to clear sample data before going live.{' '}
            <strong className="text-[#123B50]">Staff accounts and settings are always kept.</strong> A backup downloads automatically first.
          </p>
        </div>

        {/* Filter Bar: All / Weekly / Monthly / Custom Days / Over Amount / Last N Records */}
        <div className="rounded-xl border border-slate-200 bg-[#F5F7F6] p-3.5 space-y-2.5">
          <div className="flex flex-wrap items-center justify-between gap-2">
            <span className="text-[11px] font-bold uppercase tracking-wider text-slate-600">
              Filter records to remove
            </span>
            {loadingPreview && (
              <span className="text-[11px] text-slate-500">Updating counts...</span>
            )}
          </div>

          <div className="flex flex-wrap items-center gap-1.5">
            {(
              [
                ['all', 'All records'],
                ['weekly', 'Weekly (> 7 days)'],
                ['monthly', 'Monthly (> 30 days)'],
                ['days', 'Custom days'],
                ['amount', 'Over amount'],
                ['last_n', 'Last "n" records'],
              ] as const
            ).map(([mode, label]) => (
              <button
                key={mode}
                type="button"
                onClick={() => setFilterMode(mode)}
                className={`px-3 py-1.5 rounded-lg text-xs font-semibold transition-colors ${
                  filterMode === mode
                    ? 'bg-[#DC2626] text-white shadow-xs'
                    : 'bg-white border border-slate-200 text-[#263238] hover:border-slate-300'
                }`}
              >
                {label}
              </button>
            ))}
          </div>

          {filterMode === 'days' && (
            <div className="flex flex-wrap items-center gap-2 pt-1 text-xs text-slate-700">
              <span>Older than</span>
              <Input
                type="number"
                min={1}
                max={3650}
                value={daysValue}
                onChange={(e) => setDaysValue(e.target.value)}
                className="w-24 h-8 text-xs font-mono bg-white"
              />
              <span>days</span>
            </div>
          )}

          {filterMode === 'amount' && (
            <div className="flex flex-wrap items-center gap-2 pt-1 text-xs text-slate-700">
              <span>Over</span>
              <MoneyPairInput
                min={0}
                step="0.01"
                value={amountValue}
                onChange={setAmountValue}
                currency="USD"
                exchangeRate={exchangeRate}
                className="w-28 h-8 text-xs font-mono bg-white"
              />
              <span>USD equivalent (applies to rentals, bills, deposits, inspections &amp; customers)</span>
            </div>
          )}

          {filterMode === 'last_n' && (
            <div className="flex flex-wrap items-center gap-2 pt-1 text-xs text-slate-700">
              <Select
                value={lastNOrder}
                onChange={(e) => setLastNOrder(e.target.value as 'newest' | 'oldest')}
                className="w-36 h-8 text-xs bg-white"
              >
                <option value="newest">Last (most recent)</option>
                <option value="oldest">Oldest</option>
              </Select>
              <Input
                type="number"
                min={1}
                max={10000}
                value={lastNValue}
                onChange={(e) => setLastNValue(e.target.value)}
                className="w-24 h-8 text-xs font-mono bg-white"
              />
              <span>records in each checked category</span>
            </div>
          )}
        </div>

        {/* Checklist Table */}
        <div className="rounded-xl border border-slate-200 overflow-hidden divide-y divide-slate-200">
          {DATA_GROUPS.map((group) => {
            const checked = selectedGroups.includes(group.key);
            const count = counts[group.key] ?? 0;
            return (
              <label
                key={group.key}
                className={`flex items-center justify-between gap-3 px-4 py-3.5 cursor-pointer transition-colors ${
                  checked ? 'bg-[#FEF2F2]' : 'bg-white hover:bg-[#F5F7F6]/70'
                }`}
              >
                <span className="flex items-center gap-3 min-w-0">
                  <input
                    type="checkbox"
                    checked={checked}
                    onChange={() => toggleGroup(group.key)}
                    className="h-4 w-4 shrink-0 rounded accent-[#DC2626] cursor-pointer"
                  />
                  <span className="text-sm font-semibold text-[#123B50]">{group.label}</span>
                </span>
                <span className="text-xs font-mono text-slate-600 tabular-nums shrink-0">
                  {count} {count === 1 ? 'record' : 'records'}
                </span>
              </label>
            );
          })}
        </div>

        {/* Quick selection links */}
        <div className="flex flex-wrap items-center gap-4 text-xs font-semibold text-[#159A9C]">
          <button
            type="button"
            onClick={() => setSelectedGroups(DATA_GROUPS.map((g) => g.key))}
            className="hover:underline"
          >
            Select everything
          </button>
          <button
            type="button"
            onClick={() => setSelectedGroups([...ACTIVITY_GROUP_KEYS])}
            className="hover:underline"
          >
            Activity only (keep boards &amp; categories)
          </button>
          <button
            type="button"
            onClick={() => setSelectedGroups([])}
            className="hover:underline"
          >
            Clear selection
          </button>
        </div>

        {/* Confirm DELETE row */}
        <div className="pt-4 border-t border-dashed border-[#FCA5A5] space-y-3">
          <p className="text-xs text-[#263238]">
            This will delete <strong className="font-mono text-[#123B50]">{totalSelectedRecords}</strong>{' '}
            {totalSelectedRecords === 1 ? 'record' : 'records'}. Type{' '}
            <code className="rounded bg-[#FEF2F2] border border-[#FECACA] px-1.5 py-0.5 font-mono font-bold text-[#B91C1C]">
              DELETE
            </code>{' '}
            to confirm:
          </p>

          <div className="flex flex-col sm:flex-row sm:items-center gap-2.5">
            <Input
              placeholder="DELETE"
              value={confirmText}
              onChange={(e) => setConfirmText(e.target.value)}
              className="sm:w-56 font-mono tracking-wider uppercase"
            />
            <Button
              variant="destructive"
              disabled={!canSubmitDelete}
              onClick={handleRemoveData}
              className="sm:w-auto px-5"
            >
              <Trash2 className="w-4 h-4" />
              {removeBusy ? 'Backing up & removing...' : 'Back up & remove data'}
            </Button>
          </div>
        </div>
      </div>
    </div>
  );
};
