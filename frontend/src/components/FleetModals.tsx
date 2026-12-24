import React, { useEffect, useState } from 'react';
import { Trash2 } from 'lucide-react';
import type { BoardStatus, PeriodType, Surfboard, SurfboardCategory } from '@mashmellow/shared';
import { PERIOD_DURATION_HINTS, PERIOD_LABELS } from '@mashmellow/shared';
import { Button, FieldLabel, Input, Modal, Select, Textarea } from './ui/primitives.tsx';
import { lkrToUsd, usdToLkr } from '../lib/currency.ts';

const periodWithHint = (p: PeriodType) => `${PERIOD_LABELS[p]} (${PERIOD_DURATION_HINTS[p]})`;

// BASE_URL is "/" normally and "/mashmellow-surfboard-rental/" in the GitHub Pages demo.
const BOARD_IMAGE_PRESETS = [
  { label: 'Soft-Top / Beginner Foam', url: `${import.meta.env.BASE_URL}src/assets/images/board_softtop_1797592746036.jpg` },
  { label: 'Longboard / Mid-Length Cruiser', url: `${import.meta.env.BASE_URL}src/assets/images/board_longboard_1797592747264.jpg` },
  { label: 'Shortboard / Twin / Step-Up', url: `${import.meta.env.BASE_URL}src/assets/images/board_shortboard_1797592746382.jpg` },
];

interface BoardEditorModalProps {
  open: boolean;
  board: Surfboard | null;
  categories: SurfboardCategory[];
  authToken: string;
  onClose: () => void;
  onSaved: () => Promise<void> | void;
}

export const BoardEditorModal: React.FC<BoardEditorModalProps> = ({
  open,
  board,
  categories,
  authToken,
  onClose,
  onSaved,
}) => {
  const [boardNumber, setBoardNumber] = useState('');
  const [categoryId, setCategoryId] = useState('');
  const [brand, setBrand] = useState('');
  const [model, setModel] = useState('');
  const [lengthFt, setLengthFt] = useState('');
  const [volumeLiters, setVolumeLiters] = useState('32');
  const [finSetup, setFinSetup] = useState('Thruster');
  const [color, setColor] = useState('');
  const [status, setStatus] = useState<BoardStatus>('AVAILABLE');
  const [conditionNotes, setConditionNotes] = useState('');
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState('');

  useEffect(() => {
    if (!open) return;
    setError('');
    if (board) {
      setBoardNumber(board.board_number);
      setCategoryId(String(board.category_id));
      setBrand(board.brand);
      setModel(board.model);
      setLengthFt(board.length_ft);
      setVolumeLiters(String(board.volume_liters ?? 0));
      setFinSetup(board.fin_setup || 'Thruster');
      setColor(board.color || '');
      setStatus(board.status);
      setConditionNotes(board.condition_notes || '');
    } else {
      setBoardNumber('');
      setCategoryId(categories[0] ? String(categories[0].id) : '1');
      setBrand('');
      setModel('');
      setLengthFt('');
      setVolumeLiters('32');
      setFinSetup('Thruster');
      setColor('');
      setStatus('AVAILABLE');
      setConditionNotes('');
    }
  }, [open, board, categories]);

  const handleSubmit = async (e: React.FormEvent) => {
    e.preventDefault();
    setBusy(true);
    setError('');
    try {
      const payload = {
        board_number: boardNumber,
        category_id: Number(categoryId),
        brand,
        model,
        length_ft: lengthFt,
        volume_liters: Number(volumeLiters || 0),
        fin_setup: finSetup,
        color,
        condition_notes: conditionNotes,
        status,
      };
      const url = board ? `/api/inventory/${board.id}` : '/api/inventory';
      const method = board ? 'PATCH' : 'POST';
      const resp = await fetch(url, {
        method,
        headers: {
          Authorization: `Bearer ${authToken}`,
          'Content-Type': 'application/json',
        },
        body: JSON.stringify(payload),
      });
      const json = await resp.json();
      if (!resp.ok) {
        setError(json.error || 'Could not save surfboard.');
        return;
      }
      await onSaved();
      onClose();
    } finally {
      setBusy(false);
    }
  };

  const handleDelete = async () => {
    if (!board) return;
    setBusy(true);
    setError('');
    try {
      const resp = await fetch(`/api/inventory/${board.id}`, {
        method: 'DELETE',
        headers: { Authorization: `Bearer ${authToken}` },
      });
      const json = await resp.json();
      if (!resp.ok) {
        setError(json.error || 'Could not delete surfboard.');
        return;
      }
      await onSaved();
      onClose();
    } finally {
      setBusy(false);
    }
  };

  return (
    <Modal
      open={open}
      onClose={onClose}
      title={board ? `Edit Surfboard — ${board.board_number}` : 'Add Surfboard to Fleet'}
      subtitle={board ? 'Customize board specifications, category, condition notes, or status.' : 'Register a new numbered surfboard.'}
      maxWidthClass="max-w-xl"
    >
      <form onSubmit={handleSubmit} className="space-y-4">
        {error && (
          <div className="rounded-lg border border-[#DC2626]/30 bg-[#DC2626]/10 px-3 py-2 text-xs font-medium text-[#DC2626]">
            {error}
          </div>
        )}

        <div className="grid grid-cols-1 sm:grid-cols-3 gap-3">
          <div>
            <FieldLabel required>Board #</FieldLabel>
            <Input
              placeholder="105"
              value={boardNumber}
              onChange={(e) => setBoardNumber(e.target.value)}
              required
            />
          </div>
          <div>
            <FieldLabel required>Category</FieldLabel>
            <Select value={categoryId} onChange={(e) => setCategoryId(e.target.value)}>
              {categories.map((c) => (
                <option key={c.id} value={c.id}>
                  {c.name}
                </option>
              ))}
            </Select>
          </div>
          <div>
            <FieldLabel>Status</FieldLabel>
            <Select value={status} onChange={(e) => setStatus(e.target.value as BoardStatus)} disabled={!board}>
              <option value="AVAILABLE">Available</option>
              <option value="MAINTENANCE">Maintenance</option>
              <option value="RESERVED">Reserved</option>
              <option value="RENTED">Rented</option>
              <option value="RETIRED">Retired</option>
            </Select>
          </div>
        </div>

        <div className="grid grid-cols-1 sm:grid-cols-2 gap-3">
          <div>
            <FieldLabel required>Brand</FieldLabel>
            <Input placeholder="Channel Islands" value={brand} onChange={(e) => setBrand(e.target.value)} required />
          </div>
          <div>
            <FieldLabel required>Model</FieldLabel>
            <Input placeholder="Happy Everyday" value={model} onChange={(e) => setModel(e.target.value)} required />
          </div>
        </div>

        <div className="grid grid-cols-2 sm:grid-cols-4 gap-3">
          <div>
            <FieldLabel required>Length</FieldLabel>
            <Input placeholder={'6\'2"'} value={lengthFt} onChange={(e) => setLengthFt(e.target.value)} required />
          </div>
          <div>
            <FieldLabel>Volume (L)</FieldLabel>
            <Input
              type="number"
              step="0.1"
              value={volumeLiters}
              onChange={(e) => setVolumeLiters(e.target.value)}
            />
          </div>
          <div>
            <FieldLabel>Fin Setup</FieldLabel>
            <Input placeholder="Thruster" value={finSetup} onChange={(e) => setFinSetup(e.target.value)} />
          </div>
          <div>
            <FieldLabel>Color / Finish</FieldLabel>
            <Input placeholder="White / Teal" value={color} onChange={(e) => setColor(e.target.value)} />
          </div>
        </div>

        <div>
          <FieldLabel>Condition & Workshop Notes</FieldLabel>
          <Textarea
            value={conditionNotes}
            onChange={(e) => setConditionNotes(e.target.value)}
            placeholder="Deck grip, tail patch, wax status, or ding history..."
          />
        </div>

        <div className="flex flex-wrap items-center justify-between gap-2 pt-2 border-t border-slate-200">
          <div>
            {board && (
              <Button type="button" size="sm" variant="destructive" onClick={handleDelete} disabled={busy}>
                <Trash2 className="w-3.5 h-3.5" />
                Delete Board
              </Button>
            )}
          </div>
          <div className="flex items-center gap-2">
            <Button type="button" variant="outline" onClick={onClose} disabled={busy}>
              Cancel
            </Button>
            <Button type="submit" disabled={busy}>
              {busy ? 'Saving...' : board ? 'Save Board Changes' : 'Save Surfboard'}
            </Button>
          </div>
        </div>
      </form>
    </Modal>
  );
};

interface RateDraft {
  period_type: PeriodType;
  label: string;
  price_usd: string;
  price_lkr: string;
  late_fee_per_hour_usd: string;
  late_fee_per_hour_lkr: string;
  grace_minutes: string;
}

const DEFAULT_RATE_DRAFTS: RateDraft[] = [
  { period_type: 'HOURLY', label: periodWithHint('HOURLY'), price_usd: '8', price_lkr: '2400', late_fee_per_hour_usd: '5', late_fee_per_hour_lkr: '1500', grace_minutes: '15' },
  { period_type: 'CUSTOM', label: periodWithHint('CUSTOM'), price_usd: '16', price_lkr: '4800', late_fee_per_hour_usd: '5', late_fee_per_hour_lkr: '1500', grace_minutes: '20' },
  { period_type: 'DAILY', label: periodWithHint('DAILY'), price_usd: '22', price_lkr: '6600', late_fee_per_hour_usd: '5', late_fee_per_hour_lkr: '1500', grace_minutes: '30' },
  { period_type: 'WEEKLY', label: periodWithHint('WEEKLY'), price_usd: '110', price_lkr: '33000', late_fee_per_hour_usd: '5', late_fee_per_hour_lkr: '1500', grace_minutes: '60' },
];

interface CategoryEditorModalProps {
  open: boolean;
  category: SurfboardCategory | null;
  authToken: string;
  /** Active USD -> LKR rate; USD and LKR inputs convert into each other with it. */
  exchangeRate: number;
  onClose: () => void;
  onSaved: () => Promise<void> | void;
}

// Each money field and its partner in the other currency.
const RATE_CURRENCY_PAIRS = {
  price_usd: { other: 'price_lkr', toLkr: true },
  price_lkr: { other: 'price_usd', toLkr: false },
  late_fee_per_hour_usd: { other: 'late_fee_per_hour_lkr', toLkr: true },
  late_fee_per_hour_lkr: { other: 'late_fee_per_hour_usd', toLkr: false },
} as const;
type RateMoneyField = keyof typeof RATE_CURRENCY_PAIRS;

const isMoneyField = (field: string): field is RateMoneyField => field in RATE_CURRENCY_PAIRS;
const convertPair = (field: RateMoneyField, value: string, rate: number) =>
  RATE_CURRENCY_PAIRS[field].toLkr ? usdToLkr(value, rate) : lkrToUsd(value, rate);

export const CategoryEditorModal: React.FC<CategoryEditorModalProps> = ({
  open,
  category,
  authToken,
  exchangeRate,
  onClose,
  onSaved,
}) => {
  const [name, setName] = useState('');
  const [description, setDescription] = useState('');
  const [imageUrl, setImageUrl] = useState(BOARD_IMAGE_PRESETS[2].url);
  const [depositUsd, setDepositUsd] = useState('50');
  const [depositLkr, setDepositLkr] = useState('15000');
  const [active, setActive] = useState(true);
  const [rates, setRates] = useState<RateDraft[]>(DEFAULT_RATE_DRAFTS);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState('');

  useEffect(() => {
    if (!open) return;
    setError('');
    if (category) {
      setName(category.name);
      setDescription(category.description || '');
      setImageUrl(category.image_url || BOARD_IMAGE_PRESETS[2].url);
      setDepositUsd(String(category.default_deposit_usd));
      setDepositLkr(String(category.default_deposit_lkr));
      setActive(category.active);
      setRates(
        DEFAULT_RATE_DRAFTS.map((def) => {
          const found = category.rates?.find((r) => r.period_type === def.period_type);
          if (!found) return { ...def };
          return {
            period_type: def.period_type,
            label: def.label,
            price_usd: String(found.price_usd),
            price_lkr: String(found.price_lkr),
            late_fee_per_hour_usd: String(found.late_fee_per_hour_usd),
            late_fee_per_hour_lkr: String(found.late_fee_per_hour_lkr),
            grace_minutes: String(found.grace_minutes),
          };
        }),
      );
    } else {
      setName('');
      setDescription('');
      setImageUrl(BOARD_IMAGE_PRESETS[2].url);
      setDepositUsd('50');
      setDepositLkr('15000');
      setActive(true);
      setRates(DEFAULT_RATE_DRAFTS.map((d) => ({ ...d })));
    }
  }, [open, category]);

  const updateRateField = (idx: number, field: keyof RateDraft, value: string) => {
    setRates((prev) => {
      const next = [...prev];
      const row: RateDraft = { ...next[idx], [field]: value };
      if (isMoneyField(field)) {
        const other = RATE_CURRENCY_PAIRS[field].other;
        const converted = convertPair(field, value, exchangeRate);
        if (value.trim() === '' || converted !== '') row[other] = converted;
      }
      next[idx] = row;
      return next;
    });
  };

  const handleDepositUsd = (val: string) => {
    setDepositUsd(val);
    const lkr = usdToLkr(val, exchangeRate);
    if (val.trim() === '' || lkr !== '') setDepositLkr(lkr);
  };
  const handleDepositLkr = (val: string) => {
    setDepositLkr(val);
    const usd = lkrToUsd(val, exchangeRate);
    if (val.trim() === '' || usd !== '') setDepositUsd(usd);
  };

  const handleSubmit = async (e: React.FormEvent) => {
    e.preventDefault();
    setBusy(true);
    setError('');
    try {
      const payload = {
        name,
        description,
        image_url: imageUrl,
        default_deposit_usd: Number(depositUsd || 0),
        default_deposit_lkr: Number(depositLkr || 0),
        active,
        rates: rates.map((r) => ({
          period_type: r.period_type,
          price_usd: Number(r.price_usd || 0),
          price_lkr: Number(r.price_lkr || 0),
          late_fee_per_hour_usd: Number(r.late_fee_per_hour_usd || 0),
          late_fee_per_hour_lkr: Number(r.late_fee_per_hour_lkr || 0),
          grace_minutes: Number(r.grace_minutes || 15),
        })),
      };

      const url = category ? `/api/categories/${category.id}` : '/api/categories';
      const method = category ? 'PUT' : 'POST';
      const resp = await fetch(url, {
        method,
        headers: {
          Authorization: `Bearer ${authToken}`,
          'Content-Type': 'application/json',
        },
        body: JSON.stringify(payload),
      });
      const json = await resp.json();
      if (!resp.ok) {
        setError(json.error || 'Could not save category.');
        return;
      }
      await onSaved();
      onClose();
    } finally {
      setBusy(false);
    }
  };

  const handleDelete = async () => {
    if (!category) return;
    setBusy(true);
    setError('');
    try {
      const resp = await fetch(`/api/categories/${category.id}`, {
        method: 'DELETE',
        headers: { Authorization: `Bearer ${authToken}` },
      });
      const json = await resp.json();
      if (!resp.ok) {
        setError(json.error || 'Could not delete category.');
        return;
      }
      await onSaved();
      onClose();
    } finally {
      setBusy(false);
    }
  };

  return (
    <Modal
      open={open}
      onClose={onClose}
      title={category ? `Customize Category — ${category.name}` : 'Add New Surfboard Category'}
      subtitle="Configure category details, security deposits, and USD/LKR rental & late-fee rates."
      maxWidthClass="max-w-3xl"
    >
      <form onSubmit={handleSubmit} className="space-y-4">
        {error && (
          <div className="rounded-lg border border-[#DC2626]/30 bg-[#DC2626]/10 px-3 py-2 text-xs font-medium text-[#DC2626]">
            {error}
          </div>
        )}

        <div className="grid grid-cols-1 sm:grid-cols-3 gap-3">
          <div className="sm:col-span-2">
            <FieldLabel required>Category Name</FieldLabel>
            <Input
              placeholder="e.g. Foil Boards / Epoxy Grovelers"
              value={name}
              onChange={(e) => setName(e.target.value)}
              required
            />
          </div>
          <div className="flex items-end pb-2">
            <label className="flex items-center gap-2 text-xs font-semibold text-[#263238] cursor-pointer">
              <input
                type="checkbox"
                checked={active}
                onChange={(e) => setActive(e.target.checked)}
                className="h-4 w-4 rounded border-slate-300 text-[#159A9C] accent-[#159A9C]"
              />
              Visible on POS & Guest Kiosk
            </label>
          </div>
        </div>

        <div>
          <FieldLabel>Description</FieldLabel>
          <Textarea
            value={description}
            onChange={(e) => setDescription(e.target.value)}
            placeholder="Ideal wave type, board dimensions, and rider skill level..."
          />
        </div>

        <div className="grid grid-cols-1 sm:grid-cols-3 gap-3">
          <div>
            <FieldLabel>Default Deposit (USD)</FieldLabel>
            <Input
              type="number"
              step="0.01"
              value={depositUsd}
              onChange={(e) => handleDepositUsd(e.target.value)}
            />
          </div>
          <div>
            <FieldLabel>Default Deposit (LKR)</FieldLabel>
            <Input
              type="number"
              step="1"
              value={depositLkr}
              onChange={(e) => handleDepositLkr(e.target.value)}
            />
          </div>
          <div>
            <FieldLabel>Board Style Photo</FieldLabel>
            <Select value={imageUrl} onChange={(e) => setImageUrl(e.target.value)}>
              {BOARD_IMAGE_PRESETS.map((p) => (
                <option key={p.url} value={p.url}>
                  {p.label}
                </option>
              ))}
            </Select>
          </div>
        </div>

        <div className="space-y-2">
          <FieldLabel>Rental & Late-Fee Rate Schedule</FieldLabel>
          <p className="text-[11px] text-slate-500">
            USD and LKR are linked at 1 USD = {exchangeRate} LKR: type either one and the other is converted.
          </p>
          <div className="overflow-x-auto border border-slate-200 rounded-lg">
            <table className="w-full text-xs text-left">
              <thead className="bg-[#F5F7F6] border-b border-slate-200 text-slate-600">
                <tr>
                  <th className="py-2 px-3">Period</th>
                  <th className="py-2 px-2">USD</th>
                  <th className="py-2 px-2">LKR</th>
                  <th className="py-2 px-2">Late/hr USD</th>
                  <th className="py-2 px-2">Late/hr LKR</th>
                  <th className="py-2 px-2">Grace (min)</th>
                </tr>
              </thead>
              <tbody className="divide-y divide-slate-100">
                {rates.map((r, idx) => (
                  <tr key={r.period_type}>
                    <td className="py-2 px-3 font-semibold text-[#123B50] whitespace-nowrap">{r.label}</td>
                    <td className="py-2 px-2">
                      <Input
                        type="number"
                        step="0.01"
                        value={r.price_usd}
                        onChange={(e) => updateRateField(idx, 'price_usd', e.target.value)}
                        className="h-8 text-xs font-mono w-20"
                      />
                    </td>
                    <td className="py-2 px-2">
                      <Input
                        type="number"
                        step="1"
                        value={r.price_lkr}
                        onChange={(e) => updateRateField(idx, 'price_lkr', e.target.value)}
                        className="h-8 text-xs font-mono w-24"
                      />
                    </td>
                    <td className="py-2 px-2">
                      <Input
                        type="number"
                        step="0.01"
                        value={r.late_fee_per_hour_usd}
                        onChange={(e) => updateRateField(idx, 'late_fee_per_hour_usd', e.target.value)}
                        className="h-8 text-xs font-mono w-20"
                      />
                    </td>
                    <td className="py-2 px-2">
                      <Input
                        type="number"
                        step="1"
                        value={r.late_fee_per_hour_lkr}
                        onChange={(e) => updateRateField(idx, 'late_fee_per_hour_lkr', e.target.value)}
                        className="h-8 text-xs font-mono w-24"
                      />
                    </td>
                    <td className="py-2 px-2">
                      <Input
                        type="number"
                        step="1"
                        value={r.grace_minutes}
                        onChange={(e) => updateRateField(idx, 'grace_minutes', e.target.value)}
                        className="h-8 text-xs font-mono w-16"
                      />
                    </td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        </div>

        <div className="flex flex-wrap items-center justify-between gap-2 pt-2 border-t border-slate-200">
          <div>
            {category && (
              <Button type="button" size="sm" variant="destructive" onClick={handleDelete} disabled={busy}>
                <Trash2 className="w-3.5 h-3.5" />
                Delete Category
              </Button>
            )}
          </div>
          <div className="flex items-center gap-2">
            <Button type="button" variant="outline" onClick={onClose} disabled={busy}>
              Cancel
            </Button>
            <Button type="submit" disabled={busy}>
              {busy ? 'Saving...' : category ? 'Save Category Customization' : 'Create Category'}
            </Button>
          </div>
        </div>
      </form>
    </Modal>
  );
};

interface BulkBoardEditorModalProps {
  open: boolean;
  selectedBoards: Surfboard[];
  categories: SurfboardCategory[];
  authToken: string;
  canEditDetails: boolean;
  onClose: () => void;
  onSaved: (updatedCount: number) => Promise<void> | void;
  onDeleted: (result: BulkDeleteResult) => Promise<void> | void;
}

export interface BulkDeleteResult {
  deletedCount: number;
  deleted: string[];
  skipped: Array<{ board_number: string; reason: string }>;
}

export const BulkBoardEditorModal: React.FC<BulkBoardEditorModalProps> = ({
  open,
  selectedBoards,
  categories,
  authToken,
  canEditDetails,
  onClose,
  onSaved,
  onDeleted,
}) => {
  const [confirmDelete, setConfirmDelete] = useState(false);
  const [applyCategory, setApplyCategory] = useState(false);
  const [categoryId, setCategoryId] = useState('');
  const [applyStatus, setApplyStatus] = useState(false);
  const [status, setStatus] = useState<BoardStatus>('AVAILABLE');
  const [applyBrand, setApplyBrand] = useState(false);
  const [brand, setBrand] = useState('');
  const [applyModel, setApplyModel] = useState(false);
  const [model, setModel] = useState('');
  const [applyLength, setApplyLength] = useState(false);
  const [lengthFt, setLengthFt] = useState('');
  const [applyVolume, setApplyVolume] = useState(false);
  const [volumeLiters, setVolumeLiters] = useState('32');
  const [applyFin, setApplyFin] = useState(false);
  const [finSetup, setFinSetup] = useState('Thruster');
  const [applyColor, setApplyColor] = useState(false);
  const [color, setColor] = useState('');
  const [applyNotes, setApplyNotes] = useState(false);
  const [conditionNotes, setConditionNotes] = useState('');
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState('');

  useEffect(() => {
    if (!open) return;
    setError('');
    setConfirmDelete(false);
    setApplyCategory(false);
    setCategoryId(categories[0] ? String(categories[0].id) : '');
    setApplyStatus(false);
    setStatus('AVAILABLE');
    setApplyBrand(false);
    setBrand('');
    setApplyModel(false);
    setModel('');
    setApplyLength(false);
    setLengthFt('');
    setApplyVolume(false);
    setVolumeLiters('32');
    setApplyFin(false);
    setFinSetup('Thruster');
    setApplyColor(false);
    setColor('');
    setApplyNotes(false);
    setConditionNotes('');
  }, [open, categories]);

  const previewNumbers = selectedBoards.slice(0, 8).map((b) => b.board_number);
  const remaining = selectedBoards.length - previewNumbers.length;

  const handleSubmit = async (e: React.FormEvent) => {
    e.preventDefault();
    setError('');

    const updates: Record<string, unknown> = {};
    if (canEditDetails && applyCategory && categoryId) updates.category_id = Number(categoryId);
    if (applyStatus) updates.status = status;
    if (canEditDetails && applyBrand) updates.brand = brand;
    if (canEditDetails && applyModel) updates.model = model;
    if (canEditDetails && applyLength) updates.length_ft = lengthFt;
    if (canEditDetails && applyVolume) updates.volume_liters = Number(volumeLiters || 0);
    if (canEditDetails && applyFin) updates.fin_setup = finSetup;
    if (canEditDetails && applyColor) updates.color = color;
    if (applyNotes) updates.condition_notes = conditionNotes;

    if (Object.keys(updates).length === 0) {
      setError('Check at least one field you want to change.');
      return;
    }

    setBusy(true);
    try {
      const resp = await fetch('/api/inventory/bulk', {
        method: 'PATCH',
        headers: {
          Authorization: `Bearer ${authToken}`,
          'Content-Type': 'application/json',
        },
        body: JSON.stringify({
          boardIds: selectedBoards.map((b) => b.id),
          updates,
        }),
      });
      const json = await resp.json();
      if (!resp.ok) {
        setError(json.error || 'Could not apply bulk board changes.');
        return;
      }
      await onSaved(json.updatedCount ?? selectedBoards.length);
      onClose();
    } finally {
      setBusy(false);
    }
  };

  const handleBulkDelete = async () => {
    setError('');
    setBusy(true);
    try {
      const resp = await fetch('/api/inventory/bulk-delete', {
        method: 'POST',
        headers: {
          Authorization: `Bearer ${authToken}`,
          'Content-Type': 'application/json',
        },
        body: JSON.stringify({ boardIds: selectedBoards.map((b) => b.id) }),
      });
      const json = await resp.json();
      if (!resp.ok) {
        setError(json.error || 'Could not delete the selected boards.');
        return;
      }
      const result = json as BulkDeleteResult;
      if (result.deletedCount === 0 && result.skipped.length > 0) {
        // Nothing could be deleted: keep the window open and explain why.
        setConfirmDelete(false);
        setError(
          `None deleted. ${result.skipped.map((s) => `${s.board_number} ${s.reason}`).join('; ')}.`,
        );
        return;
      }
      await onDeleted(result);
      onClose();
    } finally {
      setBusy(false);
    }
  };

  const boardWord = `Board${selectedBoards.length === 1 ? '' : 's'}`;

  return (
    <Modal
      open={open}
      onClose={onClose}
      title={`Bulk Edit ${selectedBoards.length} Surfboard${selectedBoards.length === 1 ? '' : 's'}`}
      subtitle="Tick only the fields you want to update. Unchecked fields stay untouched on every board."
      maxWidthClass="max-w-2xl"
    >
      <form onSubmit={handleSubmit} className="space-y-4">
        <div className="rounded-lg border border-slate-200 bg-[#F5F7F6] px-3 py-2 text-xs text-slate-600">
          <span className="font-semibold text-[#123B50]">Selected: </span>
          <span className="font-mono">
            {previewNumbers.join(', ')}
            {remaining > 0 ? ` +${remaining} more` : ''}
          </span>
        </div>

        {error && (
          <div className="rounded-lg border border-[#DC2626]/30 bg-[#DC2626]/10 px-3 py-2 text-xs font-medium text-[#DC2626]">
            {error}
          </div>
        )}

        <div className="grid grid-cols-1 sm:grid-cols-2 gap-3">
          {canEditDetails && (
            <div className="rounded-lg border border-slate-200 p-3 space-y-2">
              <label className="flex items-center gap-2 text-xs font-semibold text-[#123B50] cursor-pointer">
                <input
                  type="checkbox"
                  checked={applyCategory}
                  onChange={(e) => setApplyCategory(e.target.checked)}
                  className="h-4 w-4 accent-[#159A9C]"
                />
                Change Category
              </label>
              <Select
                value={categoryId}
                onChange={(e) => setCategoryId(e.target.value)}
                disabled={!applyCategory}
                className="text-xs"
              >
                {categories.map((c) => (
                  <option key={c.id} value={c.id}>
                    {c.name}
                  </option>
                ))}
              </Select>
            </div>
          )}

          <div className="rounded-lg border border-slate-200 p-3 space-y-2">
            <label className="flex items-center gap-2 text-xs font-semibold text-[#123B50] cursor-pointer">
              <input
                type="checkbox"
                checked={applyStatus}
                onChange={(e) => setApplyStatus(e.target.checked)}
                className="h-4 w-4 accent-[#159A9C]"
              />
              Change Status
            </label>
            <Select
              value={status}
              onChange={(e) => setStatus(e.target.value as BoardStatus)}
              disabled={!applyStatus}
              className="text-xs"
            >
              <option value="AVAILABLE">Available</option>
              <option value="MAINTENANCE">Maintenance</option>
              <option value="RESERVED">Reserved</option>
              <option value="RENTED">Rented</option>
              <option value="RETIRED">Retired</option>
            </Select>
          </div>

          {canEditDetails && (
            <>
              <div className="rounded-lg border border-slate-200 p-3 space-y-2">
                <label className="flex items-center gap-2 text-xs font-semibold text-[#123B50] cursor-pointer">
                  <input
                    type="checkbox"
                    checked={applyBrand}
                    onChange={(e) => setApplyBrand(e.target.checked)}
                    className="h-4 w-4 accent-[#159A9C]"
                  />
                  Change Brand
                </label>
                <Input
                  placeholder="Channel Islands"
                  value={brand}
                  onChange={(e) => setBrand(e.target.value)}
                  disabled={!applyBrand}
                  required={applyBrand}
                  className="text-xs"
                />
              </div>

              <div className="rounded-lg border border-slate-200 p-3 space-y-2">
                <label className="flex items-center gap-2 text-xs font-semibold text-[#123B50] cursor-pointer">
                  <input
                    type="checkbox"
                    checked={applyModel}
                    onChange={(e) => setApplyModel(e.target.checked)}
                    className="h-4 w-4 accent-[#159A9C]"
                  />
                  Change Model
                </label>
                <Input
                  placeholder="Happy Everyday"
                  value={model}
                  onChange={(e) => setModel(e.target.value)}
                  disabled={!applyModel}
                  required={applyModel}
                  className="text-xs"
                />
              </div>

              <div className="rounded-lg border border-slate-200 p-3 space-y-2">
                <label className="flex items-center gap-2 text-xs font-semibold text-[#123B50] cursor-pointer">
                  <input
                    type="checkbox"
                    checked={applyLength}
                    onChange={(e) => setApplyLength(e.target.checked)}
                    className="h-4 w-4 accent-[#159A9C]"
                  />
                  Change Length
                </label>
                <Input
                  placeholder={'6\'2"'}
                  value={lengthFt}
                  onChange={(e) => setLengthFt(e.target.value)}
                  disabled={!applyLength}
                  required={applyLength}
                  className="text-xs"
                />
              </div>

              <div className="rounded-lg border border-slate-200 p-3 space-y-2">
                <label className="flex items-center gap-2 text-xs font-semibold text-[#123B50] cursor-pointer">
                  <input
                    type="checkbox"
                    checked={applyVolume}
                    onChange={(e) => setApplyVolume(e.target.checked)}
                    className="h-4 w-4 accent-[#159A9C]"
                  />
                  Change Volume (L)
                </label>
                <Input
                  type="number"
                  step="0.1"
                  value={volumeLiters}
                  onChange={(e) => setVolumeLiters(e.target.value)}
                  disabled={!applyVolume}
                  className="text-xs"
                />
              </div>

              <div className="rounded-lg border border-slate-200 p-3 space-y-2">
                <label className="flex items-center gap-2 text-xs font-semibold text-[#123B50] cursor-pointer">
                  <input
                    type="checkbox"
                    checked={applyFin}
                    onChange={(e) => setApplyFin(e.target.checked)}
                    className="h-4 w-4 accent-[#159A9C]"
                  />
                  Change Fin Setup
                </label>
                <Input
                  placeholder="Thruster"
                  value={finSetup}
                  onChange={(e) => setFinSetup(e.target.value)}
                  disabled={!applyFin}
                  className="text-xs"
                />
              </div>

              <div className="rounded-lg border border-slate-200 p-3 space-y-2">
                <label className="flex items-center gap-2 text-xs font-semibold text-[#123B50] cursor-pointer">
                  <input
                    type="checkbox"
                    checked={applyColor}
                    onChange={(e) => setApplyColor(e.target.checked)}
                    className="h-4 w-4 accent-[#159A9C]"
                  />
                  Change Color / Finish
                </label>
                <Input
                  placeholder="White / Teal"
                  value={color}
                  onChange={(e) => setColor(e.target.value)}
                  disabled={!applyColor}
                  className="text-xs"
                />
              </div>
            </>
          )}
        </div>

        <div className="rounded-lg border border-slate-200 p-3 space-y-2">
          <label className="flex items-center gap-2 text-xs font-semibold text-[#123B50] cursor-pointer">
            <input
              type="checkbox"
              checked={applyNotes}
              onChange={(e) => setApplyNotes(e.target.checked)}
              className="h-4 w-4 accent-[#159A9C]"
            />
            Replace Condition &amp; Workshop Notes
          </label>
          <Textarea
            value={conditionNotes}
            onChange={(e) => setConditionNotes(e.target.value)}
            disabled={!applyNotes}
            placeholder="e.g. Fresh wax applied for high season..."
            className="text-xs"
          />
        </div>

        {confirmDelete ? (
          <div className="rounded-lg border border-[#DC2626]/40 bg-[#DC2626]/5 p-3 space-y-3">
            <p className="text-sm font-semibold text-[#DC2626]">
              Permanently delete {selectedBoards.length} {boardWord.toLowerCase()}?
            </p>
            <p className="text-xs text-slate-600">
              <span className="font-mono">
                {previewNumbers.join(', ')}
                {remaining > 0 ? ` +${remaining} more` : ''}
              </span>{' '}
              and their accessories will be removed. This cannot be undone. Boards with rental history are
              skipped. Set their status to Retired instead.
            </p>
            <div className="flex items-center justify-end gap-2">
              <Button type="button" variant="outline" onClick={() => setConfirmDelete(false)} disabled={busy}>
                Keep Boards
              </Button>
              <Button type="button" variant="destructive" onClick={handleBulkDelete} disabled={busy}>
                <Trash2 className="w-3.5 h-3.5" />
                {busy ? 'Deleting...' : `Yes, Delete ${selectedBoards.length} ${boardWord}`}
              </Button>
            </div>
          </div>
        ) : (
          <div className="flex flex-wrap items-center justify-between gap-2 pt-2 border-t border-slate-200">
            <div>
              {canEditDetails && (
                <Button
                  type="button"
                  size="sm"
                  variant="destructive"
                  onClick={() => {
                    setError('');
                    setConfirmDelete(true);
                  }}
                  disabled={busy}
                >
                  <Trash2 className="w-3.5 h-3.5" />
                  Delete {selectedBoards.length} {boardWord}
                </Button>
              )}
            </div>
            <div className="flex items-center gap-2">
              <Button type="button" variant="outline" onClick={onClose} disabled={busy}>
                Cancel
              </Button>
              <Button type="submit" disabled={busy}>
                {busy ? 'Applying...' : `Apply to ${selectedBoards.length} ${boardWord}`}
              </Button>
            </div>
          </div>
        )}
      </form>
    </Modal>
  );
};

interface BulkRateRowDraft {
  period_type: PeriodType;
  label: string;
  apply_price_usd: boolean;
  price_usd: string;
  apply_price_lkr: boolean;
  price_lkr: string;
  apply_late_usd: boolean;
  late_fee_per_hour_usd: string;
  apply_late_lkr: boolean;
  late_fee_per_hour_lkr: string;
  apply_grace: boolean;
  grace_minutes: string;
}

const makeInitialBulkRates = (): BulkRateRowDraft[] => [
  { period_type: 'HOURLY', label: periodWithHint('HOURLY'), apply_price_usd: false, price_usd: '', apply_price_lkr: false, price_lkr: '', apply_late_usd: false, late_fee_per_hour_usd: '', apply_late_lkr: false, late_fee_per_hour_lkr: '', apply_grace: false, grace_minutes: '' },
  { period_type: 'CUSTOM', label: periodWithHint('CUSTOM'), apply_price_usd: false, price_usd: '', apply_price_lkr: false, price_lkr: '', apply_late_usd: false, late_fee_per_hour_usd: '', apply_late_lkr: false, late_fee_per_hour_lkr: '', apply_grace: false, grace_minutes: '' },
  { period_type: 'DAILY', label: periodWithHint('DAILY'), apply_price_usd: false, price_usd: '', apply_price_lkr: false, price_lkr: '', apply_late_usd: false, late_fee_per_hour_usd: '', apply_late_lkr: false, late_fee_per_hour_lkr: '', apply_grace: false, grace_minutes: '' },
  { period_type: 'WEEKLY', label: periodWithHint('WEEKLY'), apply_price_usd: false, price_usd: '', apply_price_lkr: false, price_lkr: '', apply_late_usd: false, late_fee_per_hour_usd: '', apply_late_lkr: false, late_fee_per_hour_lkr: '', apply_grace: false, grace_minutes: '' },
];

// Which "apply" checkbox belongs to each money field, and which checkboxes move together.
const BULK_APPLY_FLAG = {
  price_usd: 'apply_price_usd',
  price_lkr: 'apply_price_lkr',
  late_fee_per_hour_usd: 'apply_late_usd',
  late_fee_per_hour_lkr: 'apply_late_lkr',
} as const;
type BulkMoneyFlag = (typeof BULK_APPLY_FLAG)[RateMoneyField];
const BULK_FLAG_PARTNER: Record<BulkMoneyFlag, BulkMoneyFlag> = {
  apply_price_usd: 'apply_price_lkr',
  apply_price_lkr: 'apply_price_usd',
  apply_late_usd: 'apply_late_lkr',
  apply_late_lkr: 'apply_late_usd',
};

interface BulkCategoryEditorModalProps {
  open: boolean;
  selectedCategories: SurfboardCategory[];
  authToken: string;
  /** Active USD -> LKR rate; USD and LKR inputs convert into each other with it. */
  exchangeRate: number;
  onClose: () => void;
  onSaved: (updatedCount: number) => Promise<void> | void;
}

export const BulkCategoryEditorModal: React.FC<BulkCategoryEditorModalProps> = ({
  open,
  selectedCategories,
  authToken,
  exchangeRate,
  onClose,
  onSaved,
}) => {
  const [applyActive, setApplyActive] = useState(false);
  const [activeValue, setActiveValue] = useState<'1' | '0'>('1');
  const [applyDepositUsd, setApplyDepositUsd] = useState(false);
  const [depositUsd, setDepositUsd] = useState('');
  const [applyDepositLkr, setApplyDepositLkr] = useState(false);
  const [depositLkr, setDepositLkr] = useState('');
  const [applyImage, setApplyImage] = useState(false);
  const [imageUrl, setImageUrl] = useState(BOARD_IMAGE_PRESETS[2].url);
  const [rates, setRates] = useState<BulkRateRowDraft[]>(makeInitialBulkRates);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState('');

  useEffect(() => {
    if (!open) return;
    setError('');
    setApplyActive(false);
    setActiveValue('1');
    setApplyDepositUsd(false);
    setDepositUsd('');
    setApplyDepositLkr(false);
    setDepositLkr('');
    setApplyImage(false);
    setImageUrl(BOARD_IMAGE_PRESETS[2].url);
    setRates(makeInitialBulkRates());
  }, [open]);

  const updateRow = <K extends keyof BulkRateRowDraft>(idx: number, key: K, val: BulkRateRowDraft[K]) => {
    setRates((prev) => {
      const next = [...prev];
      const row: BulkRateRowDraft = { ...next[idx], [key]: val };
      // Typing in one currency fills and ticks its partner; ticking one ticks both.
      if (typeof val === 'string' && isMoneyField(key)) {
        const other = RATE_CURRENCY_PAIRS[key].other;
        const converted = convertPair(key, val, exchangeRate);
        if (val.trim() === '' || converted !== '') row[other] = converted;
        row[BULK_APPLY_FLAG[other]] = row[BULK_APPLY_FLAG[key]];
      }
      if (typeof val === 'boolean' && key in BULK_FLAG_PARTNER) {
        row[BULK_FLAG_PARTNER[key as BulkMoneyFlag]] = val;
      }
      next[idx] = row;
      return next;
    });
  };

  const handleDepositUsd = (val: string) => {
    setDepositUsd(val);
    const lkr = usdToLkr(val, exchangeRate);
    if (val.trim() === '' || lkr !== '') setDepositLkr(lkr);
  };
  const handleDepositLkr = (val: string) => {
    setDepositLkr(val);
    const usd = lkrToUsd(val, exchangeRate);
    if (val.trim() === '' || usd !== '') setDepositUsd(usd);
  };
  const toggleDeposit = (checked: boolean) => {
    setApplyDepositUsd(checked);
    setApplyDepositLkr(checked);
  };

  const handleSubmit = async (e: React.FormEvent) => {
    e.preventDefault();
    setError('');

    const updates: Record<string, unknown> = {};
    if (applyActive) updates.active = activeValue === '1';
    if (applyDepositUsd) updates.default_deposit_usd = Number(depositUsd || 0);
    if (applyDepositLkr) updates.default_deposit_lkr = Number(depositLkr || 0);
    if (applyImage) updates.image_url = imageUrl;

    const ratePatches: Array<Record<string, string | number>> = [];
    for (const r of rates) {
      const patch: Record<string, string | number> = { period_type: r.period_type };
      let any = false;
      if (r.apply_price_usd) { patch.price_usd = Number(r.price_usd || 0); any = true; }
      if (r.apply_price_lkr) { patch.price_lkr = Number(r.price_lkr || 0); any = true; }
      if (r.apply_late_usd) { patch.late_fee_per_hour_usd = Number(r.late_fee_per_hour_usd || 0); any = true; }
      if (r.apply_late_lkr) { patch.late_fee_per_hour_lkr = Number(r.late_fee_per_hour_lkr || 0); any = true; }
      if (r.apply_grace) { patch.grace_minutes = Number(r.grace_minutes || 0); any = true; }
      if (any) ratePatches.push(patch);
    }
    if (ratePatches.length > 0) updates.rates = ratePatches;

    if (Object.keys(updates).length === 0) {
      setError('Check at least one field or rate cell you want to update.');
      return;
    }

    setBusy(true);
    try {
      const resp = await fetch('/api/categories/bulk', {
        method: 'PATCH',
        headers: {
          Authorization: `Bearer ${authToken}`,
          'Content-Type': 'application/json',
        },
        body: JSON.stringify({
          categoryIds: selectedCategories.map((c) => c.id),
          updates,
        }),
      });
      const json = await resp.json();
      if (!resp.ok) {
        setError(json.error || 'Could not update selected categories.');
        return;
      }
      await onSaved(json.updatedCount ?? selectedCategories.length);
      onClose();
    } finally {
      setBusy(false);
    }
  };

  return (
    <Modal
      open={open}
      onClose={onClose}
      title={`Bulk Update ${selectedCategories.length} Categor${selectedCategories.length === 1 ? 'y' : 'ies'}`}
      subtitle="Tick only the deposits, visibility, or rate cells to overwrite across all selected categories."
      maxWidthClass="max-w-4xl"
    >
      <form onSubmit={handleSubmit} className="space-y-4">
        <div className="rounded-lg border border-slate-200 bg-[#F5F7F6] px-3 py-2 text-xs text-slate-600">
          <span className="font-semibold text-[#123B50]">Selected: </span>
          {selectedCategories.map((c) => c.name).join(', ')}
        </div>

        {error && (
          <div className="rounded-lg border border-[#DC2626]/30 bg-[#DC2626]/10 px-3 py-2 text-xs font-medium text-[#DC2626]">
            {error}
          </div>
        )}

        <div className="grid grid-cols-1 sm:grid-cols-2 lg:grid-cols-4 gap-3">
          <div className="rounded-lg border border-slate-200 p-3 space-y-2">
            <label className="flex items-center gap-2 text-xs font-semibold text-[#123B50] cursor-pointer">
              <input type="checkbox" checked={applyActive} onChange={(e) => setApplyActive(e.target.checked)} className="h-4 w-4 accent-[#159A9C]" />
              Visibility
            </label>
            <Select value={activeValue} onChange={(e) => setActiveValue(e.target.value as '1' | '0')} disabled={!applyActive} className="text-xs">
              <option value="1">Visible (Active)</option>
              <option value="0">Hidden (Inactive)</option>
            </Select>
          </div>
          <div className="rounded-lg border border-slate-200 p-3 space-y-2">
            <label className="flex items-center gap-2 text-xs font-semibold text-[#123B50] cursor-pointer">
              <input type="checkbox" checked={applyDepositUsd} onChange={(e) => toggleDeposit(e.target.checked)} className="h-4 w-4 accent-[#159A9C]" />
              Deposit (USD)
            </label>
            <Input type="number" step="0.01" min="0" placeholder="50" value={depositUsd} onChange={(e) => handleDepositUsd(e.target.value)} disabled={!applyDepositUsd} required={applyDepositUsd} className="text-xs font-mono" />
          </div>
          <div className="rounded-lg border border-slate-200 p-3 space-y-2">
            <label className="flex items-center gap-2 text-xs font-semibold text-[#123B50] cursor-pointer">
              <input type="checkbox" checked={applyDepositLkr} onChange={(e) => toggleDeposit(e.target.checked)} className="h-4 w-4 accent-[#159A9C]" />
              Deposit (LKR)
            </label>
            <Input type="number" step="1" min="0" placeholder="15000" value={depositLkr} onChange={(e) => handleDepositLkr(e.target.value)} disabled={!applyDepositLkr} required={applyDepositLkr} className="text-xs font-mono" />
          </div>
          <div className="rounded-lg border border-slate-200 p-3 space-y-2">
            <label className="flex items-center gap-2 text-xs font-semibold text-[#123B50] cursor-pointer">
              <input type="checkbox" checked={applyImage} onChange={(e) => setApplyImage(e.target.checked)} className="h-4 w-4 accent-[#159A9C]" />
              Board Photo
            </label>
            <Select value={imageUrl} onChange={(e) => setImageUrl(e.target.value)} disabled={!applyImage} className="text-xs">
              {BOARD_IMAGE_PRESETS.map((p) => (
                <option key={p.url} value={p.url}>
                  {p.label}
                </option>
              ))}
            </Select>
          </div>
        </div>

        <div className="space-y-2">
          <FieldLabel>Optional Rate &amp; Late-Fee Changes (check each cell to overwrite)</FieldLabel>
          <div className="overflow-x-auto border border-slate-200 rounded-lg">
            <table className="w-full text-xs text-left">
              <thead className="bg-[#F5F7F6] border-b border-slate-200 text-slate-600">
                <tr>
                  <th className="py-2 px-3">Period</th>
                  <th className="py-2 px-2">USD</th>
                  <th className="py-2 px-2">LKR</th>
                  <th className="py-2 px-2">Late/hr USD</th>
                  <th className="py-2 px-2">Late/hr LKR</th>
                  <th className="py-2 px-2">Grace (min)</th>
                </tr>
              </thead>
              <tbody className="divide-y divide-slate-100">
                {rates.map((r, idx) => (
                  <tr key={r.period_type}>
                    <td className="py-2 px-3 font-semibold text-[#123B50] whitespace-nowrap">{r.label}</td>
                    <td className="py-2 px-2">
                      <div className="flex items-center gap-1.5">
                        <input type="checkbox" checked={r.apply_price_usd} onChange={(e) => updateRow(idx, 'apply_price_usd', e.target.checked)} className="h-3.5 w-3.5 accent-[#159A9C]" aria-label={`Update ${r.label} USD`} />
                        <Input type="number" step="0.01" min="0" value={r.price_usd} onChange={(e) => updateRow(idx, 'price_usd', e.target.value)} disabled={!r.apply_price_usd} required={r.apply_price_usd} className="h-8 text-xs font-mono w-20" />
                      </div>
                    </td>
                    <td className="py-2 px-2">
                      <div className="flex items-center gap-1.5">
                        <input type="checkbox" checked={r.apply_price_lkr} onChange={(e) => updateRow(idx, 'apply_price_lkr', e.target.checked)} className="h-3.5 w-3.5 accent-[#159A9C]" aria-label={`Update ${r.label} LKR`} />
                        <Input type="number" step="1" min="0" value={r.price_lkr} onChange={(e) => updateRow(idx, 'price_lkr', e.target.value)} disabled={!r.apply_price_lkr} required={r.apply_price_lkr} className="h-8 text-xs font-mono w-24" />
                      </div>
                    </td>
                    <td className="py-2 px-2">
                      <div className="flex items-center gap-1.5">
                        <input type="checkbox" checked={r.apply_late_usd} onChange={(e) => updateRow(idx, 'apply_late_usd', e.target.checked)} className="h-3.5 w-3.5 accent-[#159A9C]" aria-label={`Update ${r.label} Late USD`} />
                        <Input type="number" step="0.01" min="0" value={r.late_fee_per_hour_usd} onChange={(e) => updateRow(idx, 'late_fee_per_hour_usd', e.target.value)} disabled={!r.apply_late_usd} required={r.apply_late_usd} className="h-8 text-xs font-mono w-20" />
                      </div>
                    </td>
                    <td className="py-2 px-2">
                      <div className="flex items-center gap-1.5">
                        <input type="checkbox" checked={r.apply_late_lkr} onChange={(e) => updateRow(idx, 'apply_late_lkr', e.target.checked)} className="h-3.5 w-3.5 accent-[#159A9C]" aria-label={`Update ${r.label} Late LKR`} />
                        <Input type="number" step="1" min="0" value={r.late_fee_per_hour_lkr} onChange={(e) => updateRow(idx, 'late_fee_per_hour_lkr', e.target.value)} disabled={!r.apply_late_lkr} required={r.apply_late_lkr} className="h-8 text-xs font-mono w-24" />
                      </div>
                    </td>
                    <td className="py-2 px-2">
                      <div className="flex items-center gap-1.5">
                        <input type="checkbox" checked={r.apply_grace} onChange={(e) => updateRow(idx, 'apply_grace', e.target.checked)} className="h-3.5 w-3.5 accent-[#159A9C]" aria-label={`Update ${r.label} Grace`} />
                        <Input type="number" step="1" min="0" value={r.grace_minutes} onChange={(e) => updateRow(idx, 'grace_minutes', e.target.value)} disabled={!r.apply_grace} required={r.apply_grace} className="h-8 text-xs font-mono w-16" />
                      </div>
                    </td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        </div>

        <div className="flex items-center justify-end gap-2 pt-2 border-t border-slate-200">
          <Button type="button" variant="outline" onClick={onClose} disabled={busy}>
            Cancel
          </Button>
          <Button type="submit" disabled={busy}>
            {busy ? 'Applying...' : `Apply to ${selectedCategories.length} Categor${selectedCategories.length === 1 ? 'y' : 'ies'}`}
          </Button>
        </div>
      </form>
    </Modal>
  );
};
