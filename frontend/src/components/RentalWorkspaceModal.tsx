import React, { useEffect, useState } from 'react';
import {
  AlertTriangle,
  ArrowLeftRight,
  Camera,
  CheckCircle2,
  Clock,
  CreditCard,
  Download,
  ExternalLink,
  FileText,
  Lock,
  MessageCircle,
  Plus,
  Search,
  Send,
  ShieldCheck,
} from 'lucide-react';
import type {
  ChecklistItem,
  DamageSeverity,
  DamageType,
  PaymentMethod,
  PeriodType,
  RentalDetail,
  RentalItemDetail,
  Surfboard,
  SurfboardCategory,
} from '@mashmellow/shared';
import { PERIOD_LABELS, PERIOD_TYPES, periodLabel } from '@mashmellow/shared';
import { lkrToUsd, usdToLkr } from '../lib/currency.ts';
import { MoneyPairInput } from './ui/MoneyPairInput.tsx';
import { AltAmount } from './ui/AltAmount.tsx';
import { fileToCompressedDataUrl, formatDateTime, formatMoney } from '../lib/utils.ts';
import { Button, FieldLabel, Input, Modal, Select, StatusLabel, Textarea } from './ui/primitives.tsx';

function toLocalDateTimeInput(date: Date): string {
  const pad = (n: number) => String(n).padStart(2, '0');
  return `${date.getFullYear()}-${pad(date.getMonth() + 1)}-${pad(date.getDate())}T${pad(date.getHours())}:${pad(date.getMinutes())}`;
}

interface RentalWorkspaceModalProps {
  rental: RentalDetail | null;
  damageTypes: DamageType[];
  availableBoards?: Surfboard[];
  categories?: SurfboardCategory[];
  authToken: string;
  initialReturnItemId?: number | null;
  initialTab?: 'boards' | 'billing' | 'adjust';
  initialOpenAddBoard?: boolean;
  onClose: () => void;
  onUpdated: (updated: RentalDetail, options?: { closeModal?: boolean; switchToPos?: boolean }) => void;
}

const DEFAULT_CHECKLIST: ChecklistItem[] = [
  { area: 'Nose & Tip', status: 'GOOD', note: '' },
  { area: 'Rails (Left & Right)', status: 'GOOD', note: '' },
  { area: 'Deck & Wax', status: 'GOOD', note: '' },
  { area: 'Bottom & Stringer', status: 'GOOD', note: '' },
  { area: 'Tail & Leash Plug', status: 'GOOD', note: '' },
  { area: 'Fins & Fin Box', status: 'GOOD', note: '' },
];

export const RentalWorkspaceModal: React.FC<RentalWorkspaceModalProps> = ({
  rental,
  damageTypes,
  availableBoards = [],
  categories = [],
  authToken,
  initialReturnItemId,
  initialTab = 'boards',
  initialOpenAddBoard = false,
  onClose,
  onUpdated,
}) => {
  const [activeTab, setActiveTab] = useState<'boards' | 'billing' | 'adjust'>(initialTab);
  const [busy, setBusy] = useState(false);
  const [releasingItemId, setReleasingItemId] = useState<number | 'ALL' | null>(null);
  const [error, setError] = useState('');
  const [successMsg, setSuccessMsg] = useState('');
  const [whatsappBanner, setWhatsappBanner] = useState<{ waLink: string; message: string } | null>(null);

  // Swap Board State
  const [swappingItem, setSwappingItem] = useState<RentalItemDetail | null>(null);
  const [swapQuery, setSwapQuery] = useState('');
  const [swapNewBoardId, setSwapNewBoardId] = useState('');
  const [swapRateMode, setSwapRateMode] = useState<'KEEP_RATE' | 'USE_NEW_RATE' | 'CUSTOM'>('KEEP_RATE');
  const [swapCustomRate, setSwapCustomRate] = useState('');
  const [swapOldStatus, setSwapOldStatus] = useState<'AVAILABLE' | 'MAINTENANCE'>('AVAILABLE');
  const [swapReleaseNow, setSwapReleaseNow] = useState(true);
  const [swapReason, setSwapReason] = useState('');

  // Per-Board Add Additional Board(s) State
  const [addBoardOpen, setAddBoardOpen] = useState(initialOpenAddBoard);
  const [addBoardSourceItem, setAddBoardSourceItem] = useState<RentalItemDetail | null>(null);
  const [addBoardQuery, setAddBoardQuery] = useState('');
  const [addBoardIds, setAddBoardIds] = useState<number[]>([]);
  const [addBoardPeriod, setAddBoardPeriod] = useState<PeriodType>('DAILY');
  const [addBoardDueTime, setAddBoardDueTime] = useState('');
  const [addBoardReleaseNow, setAddBoardReleaseNow] = useState(true);

  // Per-Board Extension State
  const [extendingItem, setExtendingItem] = useState<RentalItemDetail | null>(null);
  const [itemExtendReturnTime, setItemExtendReturnTime] = useState('');
  const [itemExtendCharge, setItemExtendCharge] = useState('0');
  const [itemExtendReason, setItemExtendReason] = useState('');

  // Inspection Form State
  const [inspectingItem, setInspectingItem] = useState<{ item: RentalItemDetail; mode: 'HANDOVER' | 'RETURN' } | null>(
    null,
  );
  const [overallCondition, setOverallCondition] = useState('GOOD');
  const [checklist, setChecklist] = useState<ChecklistItem[]>(DEFAULT_CHECKLIST);
  const [inspectionNotes, setInspectionNotes] = useState('');
  const [inspectionPhotos, setInspectionPhotos] = useState<string[]>([]);
  const [nextBoardStatus, setNextBoardStatus] = useState<'AVAILABLE' | 'MAINTENANCE'>('AVAILABLE');
  const [damagesDraft, setDamagesDraft] = useState<
    Array<{ damage_type_id: string; zone: string; severity: DamageSeverity; description: string; assessed_fee: number }>
  >([]);

  // Payment & Deposit Form State
  const [payAmount, setPayAmount] = useState('');
  const [payMethod, setPayMethod] = useState<PaymentMethod>('CASH');
  const [payRef, setPayRef] = useState('');
  const [depositActionAmount, setDepositActionAmount] = useState('');
  const [depositNote, setDepositNote] = useState('');

  // Whole-Rental Extension & Adjustment State (Tab 3)
  const [extendReturnTime, setExtendReturnTime] = useState('');
  const [extendCharge, setExtendCharge] = useState('0');
  const [extendReason, setExtendReason] = useState('');
  const [adjType, setAdjType] = useState('EARLY_RETURN');
  const [adjAmount, setAdjAmount] = useState('0');
  const [adjReason, setAdjReason] = useState('');
  const [invoiceWhatsappReady, setInvoiceWhatsappReady] = useState<{ waLink: string; message: string } | null>(null);

  useEffect(() => {
    setActiveTab(initialTab);
    setError('');
    setSuccessMsg('');
    setWhatsappBanner(null);
    setInvoiceWhatsappReady(null);
    setReleasingItemId(null);
    setSwappingItem(null);
    setSwapNewBoardId('');
    setSwapQuery('');
    setSwapRateMode('KEEP_RATE');
    setSwapCustomRate('');
    setSwapOldStatus('AVAILABLE');
    setSwapReleaseNow(true);
    setSwapReason('');
    setExtendingItem(null);
    setItemExtendCharge('0');
    setItemExtendReason('');
    setAddBoardOpen(initialOpenAddBoard);
    setAddBoardSourceItem(null);
    setAddBoardIds([]);
    setAddBoardQuery('');

    if (!rental) {
      setInspectingItem(null);
      return;
    }

    const defaultPeriod = (rental.items[0]?.period_type as PeriodType) || 'DAILY';
    setAddBoardPeriod(defaultPeriod);
    const dueMs = new Date(rental.expected_return_time).getTime();
    const formattedDue = toLocalDateTimeInput(new Date(Number.isFinite(dueMs) ? dueMs : Date.now() + 24 * 3600 * 1000));
    setAddBoardDueTime(formattedDue);
    setExtendReturnTime(formattedDue);
    setExtendCharge('0');

    if (initialReturnItemId) {
      const target = rental.items.find(
        (it) => it.id === initialReturnItemId && it.item_status === 'HANDED_OVER',
      );
      if (target) {
        setInspectingItem({ item: target, mode: 'RETURN' });
        setOverallCondition('GOOD');
        setChecklist(DEFAULT_CHECKLIST.map((c) => ({ ...c })));
        setInspectionNotes('');
        setInspectionPhotos([]);
        setNextBoardStatus('AVAILABLE');
        setDamagesDraft([]);
        return;
      }
    }

    setInspectingItem(null);
  }, [rental?.id, initialReturnItemId, initialTab, initialOpenAddBoard]);

  if (!rental) return null;

  // Amounts convert at the rate locked in when this rental was created.
  const fxRate = Number(rental.exchange_rate_lkr_per_usd) || 300;
  const toOtherCurrency = (v: string) =>
    rental.currency === 'USD' ? usdToLkr(v, fxRate) : lkrToUsd(v, fxRate);

  const canModifyRental = !['COMPLETED', 'CANCELLED'].includes(rental.status) && !rental.invoice?.finalized_at;
  const readyBoards = availableBoards.filter((b) => b.status === 'AVAILABLE');

  const authedFetch = async (url: string, init: RequestInit = {}) => {
    const headers = new Headers(init.headers);
    headers.set('Authorization', `Bearer ${authToken}`);
    if (init.body && !headers.has('Content-Type')) {
      headers.set('Content-Type', 'application/json');
    }
    return fetch(url, { ...init, headers });
  };

  const openInspection = (item: RentalItemDetail, mode: 'HANDOVER' | 'RETURN') => {
    setError('');
    setInspectingItem({ item, mode });
    setOverallCondition('GOOD');
    setChecklist(DEFAULT_CHECKLIST.map((c) => ({ ...c })));
    setInspectionNotes('');
    setInspectionPhotos([]);
    setNextBoardStatus('AVAILABLE');
    setDamagesDraft([]);
  };

  const handlePhotoAdd = async (e: React.ChangeEvent<HTMLInputElement>) => {
    const file = e.target.files?.[0];
    if (!file) return;
    try {
      const dataUrl = await fileToCompressedDataUrl(file, 1024, 0.78);
      setInspectionPhotos((p) => [...p.slice(0, 4), dataUrl]);
    } catch {
      setError('Could not process inspection photo.');
    }
  };

  const addDamageRow = () => {
    const first = damageTypes[0];
    const defaultFee = first ? (rental.currency === 'USD' ? first.default_fee_usd : first.default_fee_lkr) : 0;
    setDamagesDraft((p) => [
      ...p,
      {
        damage_type_id: first ? String(first.id) : '',
        zone: 'Rail',
        severity: first?.severity ?? 'MINOR',
        description: first?.name ?? 'Surface ding',
        assessed_fee: defaultFee,
      },
    ]);
  };

  const submitInspection = async () => {
    if (!inspectingItem) return;
    setBusy(true);
    setError('');
    try {
      const endpoint =
        inspectingItem.mode === 'HANDOVER'
          ? `/api/rentals/${rental.id}/handover`
          : `/api/rentals/${rental.id}/return-item`;
      const payload =
        inspectingItem.mode === 'HANDOVER'
          ? {
              rentalItemId: inspectingItem.item.id,
              overallCondition,
              checklist,
              notes: inspectionNotes,
              preExistingDamages: damagesDraft,
              photoDataUrls: inspectionPhotos,
            }
          : {
              rentalItemId: inspectingItem.item.id,
              overallCondition,
              checklist,
              notes: inspectionNotes,
              newDamages: damagesDraft,
              photoDataUrls: inspectionPhotos,
              nextBoardStatus,
            };

      const resp = await authedFetch(endpoint, { method: 'POST', body: JSON.stringify(payload) });
      const data = await resp.json();
      if (!resp.ok) {
        setError(data.error || 'Could not save inspection.');
      } else {
        const updatedRental: RentalDetail = data.rental;
        const wasHandover = inspectingItem.mode === 'HANDOVER';
        const wasReturn = inspectingItem.mode === 'RETURN';
        const actedBoardNum = inspectingItem.item.board_number;
        const remainingAllocated = updatedRental.items.filter((it) => it.item_status === 'ALLOCATED').length;
        const remainingHandedOver = updatedRental.items.filter((it) => it.item_status === 'HANDED_OVER').length;
        const updatedBalanceDue = Number(updatedRental.invoice?.balance_due ?? 0);
        const needsPaymentOnReturn = wasReturn && updatedBalanceDue > 0;
        setInspectingItem(null);
        const shouldClose =
          (wasHandover && remainingAllocated === 0) ||
          (wasReturn && remainingHandedOver === 0 && remainingAllocated === 0 && updatedBalanceDue <= 0);
        if (needsPaymentOnReturn) {
          setActiveTab('billing');
          setPayAmount(String(updatedBalanceDue));
          setSuccessMsg(
            `Returned ${actedBoardNum}. Payment reminder: please collect ${formatMoney(updatedBalanceDue, updatedRental.currency)} from the guest now.`,
          );
        } else if (!shouldClose) {
          if (wasHandover) {
            setSuccessMsg(
              `Handed over ${actedBoardNum}. ${remainingAllocated} board${remainingAllocated === 1 ? '' : 's'} still awaiting handover.`,
            );
          } else if (wasReturn) {
            setSuccessMsg(
              `Returned ${actedBoardNum}. ${remainingHandedOver + remainingAllocated} other board${remainingHandedOver + remainingAllocated === 1 ? '' : 's'} still active on this rental.`,
            );
          }
        }
        onUpdated(updatedRental, {
          closeModal: shouldClose,
          switchToPos: shouldClose && wasReturn && remainingHandedOver === 0 && remainingAllocated === 0,
        });
      }
    } finally {
      setBusy(false);
    }
  };

  const handleQuickRelease = async (itemIds: number[], targetKey: number | 'ALL') => {
    if (itemIds.length === 0) return;
    setBusy(true);
    setReleasingItemId(targetKey);
    setError('');
    setSuccessMsg('');
    try {
      const resp = await authedFetch(`/api/rentals/${rental.id}/quick-release`, {
        method: 'POST',
        body: JSON.stringify({ rentalItemIds: itemIds }),
      });
      const data = await resp.json();
      if (!resp.ok) {
        setError(data.error || 'Could not release board.');
      } else {
        const updatedRental: RentalDetail = data.rental;
        const remainingAllocated = updatedRental.items.filter((it) => it.item_status === 'ALLOCATED').length;
        if (remainingAllocated > 0) {
          const releasedBoard = rental.items.find((it) => it.id === targetKey)?.board_number;
          setSuccessMsg(
            `Released ${releasedBoard ?? 'board'}. ${remainingAllocated} board${remainingAllocated === 1 ? '' : 's'} still ready — others can continue.`,
          );
        }
        onUpdated(updatedRental, { closeModal: remainingAllocated === 0 });
      }
    } finally {
      setBusy(false);
      setReleasingItemId(null);
    }
  };

  const handleRecordPayment = async (e: React.FormEvent) => {
    e.preventDefault();
    setBusy(true);
    setError('');
    try {
      const resp = await authedFetch(`/api/rentals/${rental.id}/payments`, {
        method: 'POST',
        body: JSON.stringify({ amount: Number(payAmount), method: payMethod, reference: payRef }),
      });
      const data = await resp.json();
      if (!resp.ok) setError(data.error || 'Failed to record payment.');
      else {
        setPayAmount('');
        setPayRef('');
        onUpdated(data.rental);
      }
    } finally {
      setBusy(false);
    }
  };

  const handleDepositAction = async (action: 'COLLECT' | 'REFUND' | 'FORFEIT') => {
    setBusy(true);
    setError('');
    try {
      const resp = await authedFetch(`/api/rentals/${rental.id}/deposit`, {
        method: 'POST',
        body: JSON.stringify({
          action,
          amount: depositActionAmount ? Number(depositActionAmount) : undefined,
          method: payMethod,
          notes: depositNote,
        }),
      });
      const data = await resp.json();
      if (!resp.ok) setError(data.error || 'Deposit update failed.');
      else {
        setDepositActionAmount('');
        setDepositNote('');
        onUpdated(data.rental);
      }
    } finally {
      setBusy(false);
    }
  };

  const handleFinalizeInvoice = async () => {
    setBusy(true);
    setError('');
    try {
      const resp = await authedFetch(`/api/rentals/${rental.id}/finalize-invoice`, { method: 'POST' });
      const data = await resp.json();
      if (!resp.ok) setError(data.error || 'Could not finalize invoice.');
      else {
        onUpdated(data.rental);
        if (data.whatsapp?.waLink) {
          setWhatsappBanner({ waLink: data.whatsapp.waLink, message: data.whatsapp.message });
        }
      }
    } finally {
      setBusy(false);
    }
  };

  const handleSendReminder = async () => {
    setBusy(true);
    try {
      const resp = await authedFetch('/api/whatsapp/send', {
        method: 'POST',
        body: JSON.stringify({
          customerId: rental.customer.id,
          rentalId: rental.id,
          eventType: 'RETURN_REMINDER',
          message: `Hi ${rental.customer.full_name}, friendly return reminder for your Mashmellow Surfboards (${rental.rental_code}). Expected return: ${formatDateTime(rental.expected_return_time)}.`,
        }),
      });
      const data = await resp.json();
      if (data.whatsapp?.waLink) {
        setWhatsappBanner({ waLink: data.whatsapp.waLink, message: data.whatsapp.message });
      }
    } finally {
      setBusy(false);
    }
  };

  const handleSendInvoicePdfWhatsApp = async () => {
    if (!rental.invoice) return;
    setBusy(true);
    setError('');
    try {
      const pdfUrl = `${window.location.origin}${import.meta.env.BASE_URL}api/public/rentals/${rental.guest_access_token}/invoice.pdf`;
      const boardsSummary = rental.items.map((it) => `${it.board_number} (${it.length_ft})`).join(', ');
      const totalDue = Number(rental.invoice.total_due ?? rental.total_amount ?? 0);
      const balanceDue = Number(rental.invoice.balance_due ?? 0);
      const statusLine = balanceDue <= 0 ? 'Status: PAID IN FULL' : `Balance Due: ${formatMoney(balanceDue, rental.currency)}`;
      const message = [
        `Hi ${rental.customer.full_name}, here is your Mashmellow Surfboard Rental PDF invoice.`,
        `Invoice: ${rental.invoice.invoice_number} (${rental.rental_code})`,
        `Boards: ${boardsSummary}`,
        `Total: ${formatMoney(totalDue, rental.currency)} | ${statusLine}`,
        `PDF Invoice: ${pdfUrl}`,
      ].join('\n');

      const resp = await authedFetch('/api/whatsapp/send', {
        method: 'POST',
        body: JSON.stringify({
          customerId: rental.customer.id,
          rentalId: rental.id,
          eventType: 'INVOICE_PDF',
          message,
        }),
      });
      const data = await resp.json();
      if (!resp.ok) {
        setError(data.error || 'Could not prepare WhatsApp invoice.');
      } else if (data.whatsapp?.waLink) {
        const prepared = { waLink: data.whatsapp.waLink, message: data.whatsapp.message };
        setInvoiceWhatsappReady(prepared);
        setWhatsappBanner(prepared);
      }
    } catch {
      setError('Could not prepare WhatsApp invoice link.');
    } finally {
      setBusy(false);
    }
  };

  const downloadProtectedPdf = async () => {
    if (!rental.invoice) return;
    const resp = await authedFetch(`/api/invoices/${rental.invoice.id}/pdf`);
    if (!resp.ok) {
      setError('Could not download PDF invoice.');
      return;
    }
    const blob = await resp.blob();
    const url = URL.createObjectURL(blob);
    const a = document.createElement('a');
    a.href = url;
    a.download = `${rental.invoice.invoice_number || rental.rental_code}.pdf`;
    document.body.appendChild(a);
    a.click();
    a.remove();
    setTimeout(() => URL.revokeObjectURL(url), 1000);
  };

  const estimateExtensionFee = (targetItems: RentalItemDetail[], hoursToAdd: number): number => {
    let suggested = 0;
    for (const it of targetItems) {
      const cat = categories.find((c) => c.id === it.category_id);
      if (!cat) continue;
      if (hoursToAdd <= 6) {
        const hr = cat.rates?.find((r) => r.period_type === 'HOURLY');
        const unit = hr ? (rental.currency === 'USD' ? hr.price_usd : hr.price_lkr) : 0;
        suggested += unit * hoursToAdd;
      } else if (hoursToAdd === 12) {
        const cust = cat.rates?.find((r) => r.period_type === 'CUSTOM');
        const daily = cat.rates?.find((r) => r.period_type === 'DAILY');
        suggested += cust
          ? rental.currency === 'USD'
            ? cust.price_usd
            : cust.price_lkr
          : daily
          ? (rental.currency === 'USD' ? daily.price_usd : daily.price_lkr) * 0.75
          : 0;
      } else if (hoursToAdd >= 168) {
        const wk = cat.rates?.find((r) => r.period_type === 'WEEKLY');
        suggested += wk ? (rental.currency === 'USD' ? wk.price_usd : wk.price_lkr) * Math.ceil(hoursToAdd / 168) : 0;
      } else {
        const daily = cat.rates?.find((r) => r.period_type === 'DAILY');
        suggested += daily ? (rental.currency === 'USD' ? daily.price_usd : daily.price_lkr) * Math.ceil(hoursToAdd / 24) : 0;
      }
    }
    return Number(suggested.toFixed(2));
  };

  const openExtendForItem = (item: RentalItemDetail) => {
    setError('');
    setSuccessMsg('');
    setSwappingItem(null);
    setAddBoardOpen(false);
    setAddBoardSourceItem(null);
    if (extendingItem?.id === item.id) {
      setExtendingItem(null);
      return;
    }
    const baseIso = item.expected_return_time || rental.expected_return_time;
    const baseMs = new Date(baseIso).getTime();
    setExtendingItem(item);
    setItemExtendReturnTime(toLocalDateTimeInput(new Date(Number.isFinite(baseMs) ? baseMs : Date.now() + 24 * 3600 * 1000)));
    setItemExtendCharge('0');
    setItemExtendReason('');
  };

  const applyItemExtendPreset = (item: RentalItemDetail, hoursToAdd: number, label: string) => {
    const baseIso = item.expected_return_time || rental.expected_return_time;
    const baseMs = Math.max(Date.now(), new Date(baseIso).getTime());
    const nextDate = new Date(baseMs + hoursToAdd * 3600 * 1000);
    setItemExtendReturnTime(toLocalDateTimeInput(nextDate));
    setItemExtendCharge(String(estimateExtensionFee([item], hoursToAdd)));
    setItemExtendReason(`Extended by ${label}`);
  };

  const handleExtendBoard = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!extendingItem) return;
    setBusy(true);
    setError('');
    setSuccessMsg('');
    try {
      const resp = await authedFetch(`/api/rentals/${rental.id}/extend`, {
        method: 'POST',
        body: JSON.stringify({
          rentalItemId: extendingItem.id,
          newExpectedReturnTime: new Date(itemExtendReturnTime).toISOString(),
          additionalCharge: Number(itemExtendCharge),
          reason: itemExtendReason,
        }),
      });
      const data = await resp.json();
      if (!resp.ok) setError(data.error || 'Could not extend board.');
      else {
        const updatedItem = (data.rental as RentalDetail).items.find((it) => it.id === extendingItem.id);
        setSuccessMsg(
          `Extended ${extendingItem.board_number} until ${formatDateTime(updatedItem?.expected_return_time || itemExtendReturnTime)}. Other boards kept their own schedules.`,
        );
        setExtendingItem(null);
        setItemExtendCharge('0');
        setItemExtendReason('');
        onUpdated(data.rental);
      }
    } finally {
      setBusy(false);
    }
  };

  const openAddBoardForItem = (item: RentalItemDetail | null) => {
    setError('');
    setSuccessMsg('');
    setSwappingItem(null);
    setExtendingItem(null);
    if (addBoardOpen && addBoardSourceItem?.id === item?.id) {
      setAddBoardOpen(false);
      setAddBoardSourceItem(null);
      return;
    }
    const baseIso = item?.expected_return_time || rental.expected_return_time;
    const baseMs = new Date(baseIso).getTime();
    setAddBoardSourceItem(item);
    setAddBoardPeriod(((item?.period_type || rental.items[0]?.period_type) as PeriodType) || 'DAILY');
    setAddBoardDueTime(toLocalDateTimeInput(new Date(Number.isFinite(baseMs) ? baseMs : Date.now() + 24 * 3600 * 1000)));
    setAddBoardIds([]);
    setAddBoardQuery('');
    setAddBoardOpen(true);
  };

  const applyExtendPreset = (hoursToAdd: number, label: string) => {
    const baseMs = Math.max(Date.now(), new Date(rental.expected_return_time).getTime());
    const nextDate = new Date(baseMs + hoursToAdd * 3600 * 1000);
    setExtendReturnTime(toLocalDateTimeInput(nextDate));
    const activeItems = rental.items.filter((it) => it.item_status === 'ALLOCATED' || it.item_status === 'HANDED_OVER');
    setExtendCharge(String(estimateExtensionFee(activeItems, hoursToAdd)));
    setExtendReason(`Extended all active boards by ${label}`);
  };

  const handleExtend = async (e: React.FormEvent) => {
    e.preventDefault();
    setBusy(true);
    setError('');
    setSuccessMsg('');
    try {
      const resp = await authedFetch(`/api/rentals/${rental.id}/extend`, {
        method: 'POST',
        body: JSON.stringify({
          newExpectedReturnTime: new Date(extendReturnTime).toISOString(),
          additionalCharge: Number(extendCharge),
          reason: extendReason,
        }),
      });
      const data = await resp.json();
      if (!resp.ok) setError(data.error || 'Extension failed.');
      else {
        setExtendReason('');
        setExtendCharge('0');
        setSuccessMsg(`All active boards extended until ${formatDateTime(data.rental.expected_return_time)}.`);
        onUpdated(data.rental);
      }
    } finally {
      setBusy(false);
    }
  };

  const handleSwapBoard = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!swappingItem || !swapNewBoardId) {
      setError('Please select an available replacement board.');
      return;
    }
    setBusy(true);
    setError('');
    setSuccessMsg('');
    try {
      const resp = await authedFetch(`/api/rentals/${rental.id}/swap-board`, {
        method: 'POST',
        body: JSON.stringify({
          rentalItemId: swappingItem.id,
          newBoardId: Number(swapNewBoardId),
          rateMode: swapRateMode,
          customNewRate: swapRateMode === 'CUSTOM' ? Number(swapCustomRate) : undefined,
          oldBoardNextStatus: swapOldStatus,
          releaseImmediately: swapReleaseNow,
          reason: swapReason,
        }),
      });
      const data = await resp.json();
      if (!resp.ok) {
        setError(data.error || 'Could not swap board.');
      } else {
        const pickedBoard = readyBoards.find((b) => b.id === Number(swapNewBoardId));
        setSuccessMsg(
          `Swapped ${swappingItem.board_number} → ${pickedBoard?.board_number ?? 'new board'}.`,
        );
        setSwappingItem(null);
        setSwapNewBoardId('');
        setSwapReason('');
        onUpdated(data.rental);
      }
    } finally {
      setBusy(false);
    }
  };

  const handleAddBoardsToRental = async () => {
    if (addBoardIds.length === 0) {
      setError('Select at least one available board to add.');
      return;
    }
    setBusy(true);
    setError('');
    setSuccessMsg('');
    try {
      const parsedDue = addBoardDueTime ? new Date(addBoardDueTime) : null;
      const expectedReturnIso =
        parsedDue && Number.isFinite(parsedDue.getTime())
          ? parsedDue.toISOString()
          : addBoardSourceItem?.expected_return_time || rental.expected_return_time;
      const resp = await authedFetch(`/api/rentals/${rental.id}/add-boards`, {
        method: 'POST',
        body: JSON.stringify({
          boardIds: addBoardIds,
          periodType: addBoardPeriod,
          expectedReturnTime: expectedReturnIso,
          releaseImmediately: addBoardReleaseNow,
        }),
      });
      const data = await resp.json();
      if (!resp.ok) {
        setError(data.error || 'Could not add boards to this rental.');
      } else {
        setSuccessMsg(
          `Added ${addBoardIds.length} board${addBoardIds.length > 1 ? 's' : ''} to ${rental.rental_code}. Totals updated automatically.`,
        );
        setAddBoardIds([]);
        setAddBoardOpen(false);
        setAddBoardSourceItem(null);
        onUpdated(data.rental);
      }
    } finally {
      setBusy(false);
    }
  };

  const handleAddAdjustment = async (e: React.FormEvent) => {
    e.preventDefault();
    setBusy(true);
    setError('');
    try {
      const resp = await authedFetch(`/api/rentals/${rental.id}/adjustments`, {
        method: 'POST',
        body: JSON.stringify({ adjustmentType: adjType, amount: Number(adjAmount), reason: adjReason }),
      });
      const data = await resp.json();
      if (!resp.ok) setError(data.error || 'Adjustment failed.');
      else {
        setAdjAmount('0');
        setAdjReason('');
        onUpdated(data.rental);
      }
    } finally {
      setBusy(false);
    }
  };

  const openProtectedPdf = async () => {
    const resp = await authedFetch(`/api/invoices/${rental.invoice!.id}/pdf`);
    const blob = await resp.blob();
    const url = URL.createObjectURL(blob);
    window.open(url, '_blank', 'noopener,noreferrer');
  };

  const guestPassUrl = `${window.location.origin}${import.meta.env.BASE_URL}?token=${rental.guest_access_token}`;

  return (
    <Modal
      open={true}
      onClose={onClose}
      title={`${rental.rental_code}${rental.source === 'QR' ? ' · QR' : rental.source === 'COUNTER' ? ' · Counter' : ''} — ${rental.customer.full_name}`}
      subtitle={`${rental.customer.whatsapp_e164} · ${rental.customer.current_tier_name ?? 'Wave Starter'} (${rental.customer.discount_percent ?? 0}% loyalty)`}
      maxWidthClass="max-w-4xl"
    >
      <div className="space-y-5">
        {/* Top Meta Strip */}
        <div className="flex flex-wrap items-center justify-between gap-3 rounded-lg bg-[#F5F7F6] border border-slate-200 px-4 py-3 text-xs">
          <div className="flex flex-wrap items-center gap-3">
            <StatusLabel status={rental.status} />
            <span className="text-slate-400">·</span>
            <span className="text-slate-600">
              Start: <strong className="text-[#123B50]">{formatDateTime(rental.start_time)}</strong>
            </span>
            <span className="text-slate-400">·</span>
            <span className="text-slate-600">
              Due: <strong className="text-[#123B50]">{formatDateTime(rental.expected_return_time)}</strong>
            </span>
          </div>
          <div className="flex flex-wrap items-center gap-2 w-full sm:w-auto">
            <Button size="sm" variant="outline" onClick={handleSendReminder} disabled={busy} className="flex-1 sm:flex-none">
              <Send className="w-3.5 h-3.5 text-[#159A9C]" />
              WhatsApp Reminder
            </Button>
            <a
              href={guestPassUrl}
              target="_blank"
              rel="noreferrer"
              className="inline-flex flex-1 sm:flex-none items-center justify-center gap-1 rounded-lg border border-slate-200 bg-white px-3 py-2 min-h-[38px] sm:min-h-[34px] text-xs font-medium text-[#263238] hover:bg-[#F5F7F6]"
            >
              Guest Pass
              <ExternalLink className="w-3 h-3 text-[#159A9C]" />
            </a>
          </div>
        </div>

        {whatsappBanner && (
          <div className="rounded-lg border border-[#16A34A]/30 bg-[#16A34A]/10 p-3 flex flex-col sm:flex-row sm:items-center justify-between gap-3 text-xs text-[#263238]">
            <span>WhatsApp notification prepared for {rental.customer.whatsapp_e164}.</span>
            <a
              href={whatsappBanner.waLink}
              target="_blank"
              rel="noreferrer"
              className="inline-flex items-center gap-1.5 rounded-md bg-[#16A34A] px-3 py-1.5 text-xs font-semibold text-white hover:bg-[#15803D] whitespace-nowrap"
            >
              Open in WhatsApp
              <ExternalLink className="w-3.5 h-3.5" />
            </a>
          </div>
        )}

        {successMsg && (
          <div className="rounded-lg border border-[#16A34A]/30 bg-[#16A34A]/10 px-3 py-2 text-xs font-semibold text-[#16A34A] flex items-center gap-2">
            <CheckCircle2 className="w-4 h-4 shrink-0" />
            <span>{successMsg}</span>
          </div>
        )}

        {(() => {
          const due = Number(rental.invoice?.balance_due ?? 0);
          const markedPayAtReturn = (rental.notes || '').includes('[PAY AT RETURN]');
          if (due <= 0) return null;
          return (
            <div className="rounded-xl border border-[#D97706]/40 bg-[#FEF3C7]/80 px-3.5 py-2.5 flex flex-col sm:flex-row sm:items-center justify-between gap-2.5 text-xs text-[#92400E]">
              <div className="flex items-start gap-2">
                <Clock className="w-4 h-4 text-[#D97706] shrink-0 mt-0.5" />
                <div>
                  <p className="font-bold text-[#78350F]">
                    {markedPayAtReturn ? 'Pay at Return Reminder' : 'Payment Due on Return'}:{' '}
                    <span className="font-mono">{formatMoney(due, rental.currency)}</span>{' '}
                    <span className="font-mono text-[11px] opacity-70">(≈ {formatMoney(rental.currency === 'USD' ? due * fxRate : due / fxRate, rental.currency === 'USD' ? 'LKR' : 'USD')})</span>
                  </p>
                  <p className="text-[11px] text-[#92400E]">
                    Collect remaining rental balance when the board comes back.
                  </p>
                </div>
              </div>
              {activeTab !== 'billing' && (
                <Button
                  size="sm"
                  onClick={() => {
                    setActiveTab('billing');
                    setPayAmount(String(due));
                  }}
                >
                  <CreditCard className="w-3.5 h-3.5" />
                  Collect Payment
                </Button>
              )}
            </div>
          );
        })()}

        {error && (
          <div className="rounded-lg border border-[#DC2626]/30 bg-[#DC2626]/10 px-3 py-2 text-xs font-medium text-[#DC2626]">
            {error}
          </div>
        )}

        {/* Workspace Sub-tabs */}
        <div className="w-full sm:w-fit overflow-x-auto no-scrollbar">
          <div className="flex items-center gap-1 p-1 bg-[#F5F7F6] border border-slate-200 rounded-lg w-max min-w-full sm:min-w-0">
            {(
              [
                ['boards', `Boards (${rental.items.length})`],
                ['billing', 'Billing & Invoice'],
                ['adjust', 'Adjustments'],
              ] as const
            ).map(([key, label]) => (
              <button
                key={key}
                type="button"
                onClick={() => setActiveTab(key)}
                className={`flex-1 sm:flex-none px-3 py-2 sm:py-1.5 min-h-[38px] sm:min-h-0 text-xs font-semibold rounded-md transition-colors whitespace-nowrap ${
                  activeTab === key ? 'bg-[#159A9C] text-white shadow-xs' : 'text-[#263238] hover:text-[#123B50]'
                }`}
              >
                {label}
              </button>
            ))}
          </div>
        </div>

        {/* TAB 1: BOARDS & INSPECTIONS */}
        {activeTab === 'boards' && (
          <div className="space-y-4">
            {inspectingItem ? (
              <div className="rounded-xl border border-slate-200 p-5 space-y-4 bg-[#F5F7F6]">
                <div className="flex items-center justify-between border-b border-slate-200 pb-3">
                  <div>
                    <h4 className="text-sm font-bold text-[#123B50]">
                      {inspectingItem.mode === 'HANDOVER' ? 'Handover Inspection' : 'Return Inspection'} —{' '}
                      <span className="font-mono">{inspectingItem.item.board_number}</span>
                    </h4>
                    <p className="text-xs text-slate-600">
                      {inspectingItem.item.brand} {inspectingItem.item.model} ({inspectingItem.item.length_ft})
                    </p>
                  </div>
                  <Button size="sm" variant="ghost" onClick={() => setInspectingItem(null)}>
                    Cancel
                  </Button>
                </div>

                {/* Compare existing handover marks & remind unpaid balance during Return */}
                {inspectingItem.mode === 'RETURN' && Number(rental.invoice?.balance_due ?? 0) > 0 && (
                  <div className="rounded-lg border border-[#D97706]/45 bg-[#FEF3C7] p-3 text-xs text-[#92400E] flex items-start gap-2">
                    <AlertTriangle className="w-4 h-4 text-[#D97706] shrink-0 mt-0.5" />
                    <div>
                      <p className="font-bold text-[#78350F]">
                        Collect payment when completing return:{' '}
                        <span className="font-mono">
                          {formatMoney(Number(rental.invoice?.balance_due ?? 0), rental.currency)}
                        </span>
                      </p>
                      <p className="text-[11px]">
                        {(rental.notes || '').includes('[PAY AT RETURN]')
                          ? 'This rental was marked Pay at Return at checkout. '
                          : ''}
                        After completing return inspection, Billing &amp; Invoice will open automatically.
                      </p>
                    </div>
                  </div>
                )}

                {inspectingItem.mode === 'RETURN' && (
                  <div className="rounded-lg border border-slate-200 bg-white p-3 text-xs space-y-1">
                    <p className="font-semibold text-slate-800">Original Handover Reference (Immutable):</p>
                    {(() => {
                      const h = inspectingItem.item.inspections.find((i) => i.inspection_type === 'HANDOVER');
                      if (!h) return <p className="text-slate-500">No handover record.</p>;
                      return (
                        <div className="text-slate-600 space-y-1">
                          <p>
                            Condition: <strong>{h.overall_condition}</strong> · Notes: {h.notes || 'None'} · Pre-existing
                            marks: {h.damages.length}
                          </p>
                          {h.damages.map((d) => (
                            <p key={d.id} className="text-slate-500">
                              • Pre-existing: {d.zone} ({d.severity}) — {d.description}
                            </p>
                          ))}
                        </div>
                      );
                    })()}
                  </div>
                )}

                <div className="grid grid-cols-1 sm:grid-cols-2 gap-3">
                  <div>
                    <FieldLabel>Overall Board Condition</FieldLabel>
                    <Select value={overallCondition} onChange={(e) => setOverallCondition(e.target.value)}>
                      <option value="GOOD">Good / Clean</option>
                      <option value="MINOR_WEAR">Minor Cosmetic Wear</option>
                      <option value="DAMAGED">Damaged (Requires Assessment)</option>
                    </Select>
                  </div>
                  {inspectingItem.mode === 'RETURN' && (
                    <div>
                      <FieldLabel>Post-Return Board Status</FieldLabel>
                      <Select
                        value={nextBoardStatus}
                        onChange={(e) => setNextBoardStatus(e.target.value as 'AVAILABLE' | 'MAINTENANCE')}
                      >
                        <option value="AVAILABLE">Available for Rent</option>
                        <option value="MAINTENANCE">Hold in Maintenance / Ding Repair</option>
                      </Select>
                    </div>
                  )}
                </div>

                {/* 6-Point Board Checklist */}
                <div className="space-y-2">
                  <FieldLabel>6-Point Surfboard Inspection Checklist</FieldLabel>
                  <div className="grid grid-cols-1 sm:grid-cols-2 gap-2">
                    {checklist.map((row, idx) => (
                      <div key={row.area} className="flex items-center justify-between gap-2 rounded-lg border border-slate-200 bg-white px-3 py-2">
                        <span className="text-xs font-medium text-[#263238]">{row.area}</span>
                        <select
                          value={row.status}
                          onChange={(e) => {
                            const next = [...checklist];
                            next[idx] = { ...row, status: e.target.value as ChecklistItem['status'] };
                            setChecklist(next);
                          }}
                          className="text-xs font-semibold border border-slate-200 rounded px-2 py-1 bg-[#F5F7F6] text-[#263238] focus:outline-none focus:ring-2 focus:ring-[#159A9C]/25"
                        >
                          <option value="GOOD">Good</option>
                          <option value="MINOR_WEAR">Minor Wear</option>
                          <option value="DAMAGED">Damaged</option>
                        </select>
                      </div>
                    ))}
                  </div>
                </div>

                {/* Damage Assessment Rows */}
                <div className="space-y-2">
                  <div className="flex items-center justify-between">
                    <FieldLabel>
                      {inspectingItem.mode === 'HANDOVER' ? 'Pre-Existing Marks (No Charge)' : 'New Return Damages'}
                    </FieldLabel>
                    <Button size="sm" variant="outline" onClick={addDamageRow}>
                      + Add Damage Entry
                    </Button>
                  </div>
                  {damagesDraft.map((dmg, idx) => (
                    <div key={idx} className="grid grid-cols-1 sm:grid-cols-5 gap-2 rounded-lg border border-slate-200 bg-white p-3">
                      <Select
                        value={dmg.damage_type_id}
                        onChange={(e) => {
                          const dt = damageTypes.find((d) => String(d.id) === e.target.value);
                          const next = [...damagesDraft];
                          next[idx] = {
                            ...dmg,
                            damage_type_id: e.target.value,
                            severity: dt?.severity ?? dmg.severity,
                            description: dt?.name ?? dmg.description,
                            assessed_fee:
                              inspectingItem.mode === 'HANDOVER'
                                ? 0
                                : dt
                                ? rental.currency === 'USD'
                                  ? dt.default_fee_usd
                                  : dt.default_fee_lkr
                                : 0,
                          };
                          setDamagesDraft(next);
                        }}
                      >
                        <option value="">Custom Damage</option>
                        {damageTypes.map((dt) => (
                          <option key={dt.id} value={dt.id}>
                            {dt.name}
                          </option>
                        ))}
                      </Select>
                      <Input
                        placeholder="Zone (e.g. Tail)"
                        value={dmg.zone}
                        onChange={(e) => {
                          const next = [...damagesDraft];
                          next[idx] = { ...dmg, zone: e.target.value };
                          setDamagesDraft(next);
                        }}
                      />
                      <Select
                        value={dmg.severity}
                        onChange={(e) => {
                          const next = [...damagesDraft];
                          next[idx] = { ...dmg, severity: e.target.value as DamageSeverity };
                          setDamagesDraft(next);
                        }}
                      >
                        <option value="MINOR">Minor</option>
                        <option value="MODERATE">Moderate</option>
                        <option value="MAJOR">Major</option>
                      </Select>
                      <MoneyPairInput
                        disabled={inspectingItem.mode === 'HANDOVER'}
                        value={String(dmg.assessed_fee)}
                        currency={rental.currency}
                        exchangeRate={fxRate}
                        onChange={(v) => {
                          const next = [...damagesDraft];
                          next[idx] = { ...dmg, assessed_fee: Number(v) };
                          setDamagesDraft(next);
                        }}
                      />
                      <Button
                        size="sm"
                        variant="ghost"
                        onClick={() => setDamagesDraft((p) => p.filter((_, i) => i !== idx))}
                      >
                        Remove
                      </Button>
                    </div>
                  ))}
                </div>

                {/* Inspection Photos */}
                <div className="space-y-2">
                  <FieldLabel>Inspection Photos</FieldLabel>
                  <div className="flex flex-wrap items-center gap-3">
                    <label className="inline-flex items-center gap-2 rounded-lg border border-slate-200 bg-white px-3 py-2 text-xs font-semibold text-[#263238] hover:bg-slate-50 cursor-pointer">
                      <Camera className="w-4 h-4 text-[#159A9C]" />
                      Add Photo
                      <input type="file" accept="image/*" capture="environment" className="hidden" onChange={handlePhotoAdd} />
                    </label>
                    {inspectionPhotos.map((src, i) => (
                      <img key={i} src={src} alt="Inspection preview" className="h-12 w-16 rounded border border-slate-200 object-cover" />
                    ))}
                  </div>
                </div>

                <div>
                  <FieldLabel>Inspector Notes</FieldLabel>
                  <Textarea
                    value={inspectionNotes}
                    onChange={(e) => setInspectionNotes(e.target.value)}
                    placeholder="Optional condition observations..."
                  />
                </div>

                <div className="flex justify-end gap-2">
                  <Button variant="outline" onClick={() => setInspectingItem(null)}>
                    Cancel
                  </Button>
                  <Button onClick={submitInspection} disabled={busy}>
                    <ShieldCheck className="w-4 h-4" />
                    {busy
                      ? 'Saving...'
                      : inspectingItem.mode === 'HANDOVER'
                      ? 'Lock Handover & Release Board'
                      : 'Complete Return Inspection'}
                  </Button>
                </div>
              </div>
            ) : (
              <div className="space-y-3">
                {(() => {
                  const allocatedItems = rental.items.filter((it) => it.item_status === 'ALLOCATED');
                  const openItems = rental.items.filter(
                    (it) => it.item_status === 'ALLOCATED' || it.item_status === 'HANDED_OVER',
                  );
                  const renderAddBoardPanel = () => (
                    <div className="rounded-xl border-2 border-[#159A9C]/35 bg-[#F5F7F6] p-4 space-y-3">
                      <div className="flex flex-wrap items-start justify-between gap-2">
                        <div>
                          <h4 className="text-sm font-bold text-[#123B50] flex items-center gap-1.5">
                            <Plus className="w-4 h-4 text-[#159A9C]" />
                            {addBoardSourceItem
                              ? `Add Board(s) Alongside ${addBoardSourceItem.board_number}`
                              : `Add Board(s) to ${rental.rental_code}`}
                          </h4>
                          <p className="text-[11px] text-slate-500">
                            Assign extra ready boards to this same guest &amp; bill. Existing boards continue unchanged.
                          </p>
                        </div>
                        <button
                          type="button"
                          onClick={() => {
                            setAddBoardOpen(false);
                            setAddBoardSourceItem(null);
                          }}
                          className="text-xs font-semibold text-slate-600 hover:text-[#123B50]"
                        >
                          Cancel
                        </button>
                      </div>

                      <div className="grid grid-cols-1 sm:grid-cols-2 gap-2">
                        <div>
                          <FieldLabel>Rate Period</FieldLabel>
                          <Select
                            value={addBoardPeriod}
                            onChange={(e) => setAddBoardPeriod(e.target.value as PeriodType)}
                            className="h-9 text-xs bg-white"
                          >
                            {PERIOD_TYPES.map((pt) => (<option key={pt} value={pt}>{PERIOD_LABELS[pt]}</option>))}
                          </Select>
                        </div>
                        <div>
                          <FieldLabel>Return Due Date &amp; Time</FieldLabel>
                          <Input
                            type="datetime-local"
                            value={addBoardDueTime}
                            onChange={(e) => setAddBoardDueTime(e.target.value)}
                            className="h-9 text-xs bg-white"
                          />
                        </div>
                      </div>

                      <div className="relative">
                        <Search className="w-4 h-4 text-slate-400 absolute left-3 top-1/2 -translate-y-1/2" />
                        <Input
                          placeholder="Search ready board #, brand, model, or category..."
                          value={addBoardQuery}
                          onChange={(e) => setAddBoardQuery(e.target.value)}
                          className="pl-9 h-9 text-xs bg-white"
                        />
                      </div>

                      <div className="max-h-52 overflow-y-auto divide-y divide-slate-100 rounded-lg border border-slate-200 bg-white">
                        {readyBoards
                          .filter((b) => {
                            if (!addBoardQuery.trim()) return true;
                            const q = addBoardQuery.toLowerCase();
                            return (
                              b.board_number.toLowerCase().includes(q) ||
                              b.brand.toLowerCase().includes(q) ||
                              b.model.toLowerCase().includes(q) ||
                              (b.category_name ?? '').toLowerCase().includes(q)
                            );
                          })
                          .map((b) => {
                            const checked = addBoardIds.includes(b.id);
                            const cat = categories.find((c) => c.id === b.category_id);
                            const rate = cat?.rates?.find((r) => r.period_type === addBoardPeriod) || cat?.rates?.[0];
                            const price = rate ? (rental.currency === 'USD' ? rate.price_usd : rate.price_lkr) : 0;
                            return (
                              <button
                                key={b.id}
                                type="button"
                                onClick={() =>
                                  setAddBoardIds((prev) =>
                                    prev.includes(b.id) ? prev.filter((id) => id !== b.id) : [...prev, b.id],
                                  )
                                }
                                className={`w-full px-3.5 py-2.5 flex items-center justify-between gap-2 text-left text-xs transition-colors ${
                                  checked ? 'bg-[#159A9C]/10' : 'hover:bg-[#F5F7F6]'
                                }`}
                              >
                                <div className="min-w-0">
                                  <span className="font-mono font-extrabold text-[#123B50]">{b.board_number}</span>
                                  <span className="ml-2 font-medium text-[#263238]">
                                    {b.brand} {b.model}
                                  </span>
                                  <span className="ml-2 text-[11px] text-slate-500">
                                    {b.category_name} · {b.length_ft}
                                  </span>
                                </div>
                                <div className="flex items-center gap-2.5 shrink-0">
                                  <span className="font-mono font-bold text-[#123B50] tabular-nums">
                                    {formatMoney(price, rental.currency)}
                                  </span>
                                  {checked ? (
                                    <CheckCircle2 className="w-4 h-4 text-[#159A9C]" />
                                  ) : (
                                    <Plus className="w-4 h-4 text-slate-400" />
                                  )}
                                </div>
                              </button>
                            );
                          })}
                        {readyBoards.length === 0 && (
                          <p className="py-6 text-center text-xs text-slate-500">No available surfboards right now.</p>
                        )}
                      </div>

                      <div className="flex flex-wrap items-center justify-between gap-3 pt-1">
                        <label className="flex items-center gap-2 text-xs font-medium text-[#263238] cursor-pointer">
                          <input
                            type="checkbox"
                            checked={addBoardReleaseNow}
                            onChange={(e) => setAddBoardReleaseNow(e.target.checked)}
                            className="h-4 w-4 accent-[#159A9C]"
                          />
                          Hand over / release immediately
                        </label>
                        <div className="flex items-center gap-2">
                          <Button
                            size="sm"
                            variant="outline"
                            onClick={() => {
                              setAddBoardOpen(false);
                              setAddBoardSourceItem(null);
                            }}
                          >
                            Cancel
                          </Button>
                          <Button
                            size="sm"
                            disabled={busy || addBoardIds.length === 0}
                            onClick={handleAddBoardsToRental}
                          >
                            <Plus className="w-3.5 h-3.5" />
                            {busy
                              ? 'Adding...'
                              : `Add ${addBoardIds.length || ''} Board${addBoardIds.length === 1 ? '' : 's'} to Rental`}
                          </Button>
                        </div>
                      </div>
                    </div>
                  );

                  return (
                    <>
                      {/* Fallback Add Board button only if no open boards remain */}
                      {canModifyRental && openItems.length === 0 && !addBoardOpen && (
                        <div className="flex justify-end">
                          <Button size="sm" variant="outline" onClick={() => openAddBoardForItem(null)} disabled={busy}>
                            <Plus className="w-3.5 h-3.5 text-[#159A9C]" />
                            Add Board(s)
                          </Button>
                        </div>
                      )}

                      {addBoardOpen && canModifyRental && !addBoardSourceItem && renderAddBoardPanel()}

                      {allocatedItems.length >= 2 && (
                        <div className="flex flex-wrap items-center justify-between gap-2 rounded-lg border border-[#159A9C]/30 bg-[#159A9C]/10 px-3.5 py-2.5 text-xs">
                          <span className="text-[#123B50] font-medium">
                            {allocatedItems.length} boards awaiting handover — release individually so others can continue, or release all at once.
                          </span>
                          <Button
                            size="sm"
                            onClick={() => handleQuickRelease(allocatedItems.map((it) => it.id), 'ALL')}
                            disabled={busy}
                          >
                            {releasingItemId === 'ALL'
                              ? 'Releasing All...'
                              : `Release All Remaining (${allocatedItems.length})`}
                          </Button>
                        </div>
                      )}

                      <div className="divide-y divide-slate-200 border border-slate-200 rounded-xl overflow-hidden">
                        {rental.items.map((item) => {
                          const handover = item.inspections.find((i) => i.inspection_type === 'HANDOVER');
                          const ret = item.inspections.find((i) => i.inspection_type === 'RETURN');
                          const isOpen = item.item_status === 'ALLOCATED' || item.item_status === 'HANDED_OVER';
                          const itemDue = item.expected_return_time || rental.expected_return_time;
                          const isStaggeredDue =
                            openItems.length > 1 &&
                            openItems.some(
                              (other) =>
                                new Date(other.expected_return_time || rental.expected_return_time).getTime() !==
                                new Date(itemDue).getTime(),
                            );
                          const isExtendingThis = extendingItem?.id === item.id;
                          const isSwappingThis = swappingItem?.id === item.id;
                          const isAddingFromThis = addBoardOpen && addBoardSourceItem?.id === item.id;

                          return (
                            <div key={item.id} className="bg-white">
                              <div className="p-4 flex flex-col gap-3">
                                <div className="flex flex-col lg:flex-row lg:items-center justify-between gap-3">
                                  <div className="space-y-1 min-w-0">
                                    <div className="flex flex-wrap items-center gap-2.5">
                                      <span className="font-mono text-sm font-bold text-[#123B50]">
                                        {item.board_number}
                                      </span>
                                      <span className="text-sm font-medium text-[#263238]">
                                        {item.brand} {item.model} ({item.length_ft})
                                      </span>
                                      <StatusLabel status={item.item_status} />
                                    </div>
                                    <div className="text-xs text-slate-500 flex flex-wrap items-center gap-x-2.5 gap-y-1">
                                      <span>{item.category_name}</span>
                                      <span>·</span>
                                      <span>
                                        Rate:{' '}
                                        <span className="font-mono font-semibold text-slate-800">
                                          {formatMoney(item.agreed_rate, rental.currency)}
                                        </span>{' '}
                                        ({periodLabel(item.period_type)})
                                      </span>
                                      <span>·</span>
                                      <span className={isStaggeredDue ? 'font-semibold text-[#159A9C]' : ''}>
                                        Due: <span className="font-mono">{formatDateTime(itemDue)}</span>
                                      </span>
                                    </div>
                                    <div className="text-xs text-slate-500 flex flex-wrap items-center gap-3">
                                      <span>
                                        Handover:{' '}
                                        {handover?.staff_confirmed_at
                                          ? `Staff locked (${handover.guest_confirmed_at ? 'Guest signed' : 'Awaiting guest'})`
                                          : 'Pending'}
                                      </span>
                                      {ret && (
                                        <span>
                                          · Return: {ret.overall_condition} ({ret.damages.length} damages recorded)
                                        </span>
                                      )}
                                    </div>
                                  </div>

                                  <div className="flex flex-wrap items-center gap-1.5 shrink-0">
                                    {canModifyRental && isOpen && (
                                      <>
                                        {item.item_status === 'HANDED_OVER' && (
                                          <Button
                                            size="sm"
                                            variant={isExtendingThis ? 'secondary' : 'outline'}
                                            onClick={() => openExtendForItem(item)}
                                            disabled={busy}
                                          >
                                            <Clock className="w-3.5 h-3.5 text-[#159A9C]" />
                                            Extend
                                          </Button>
                                        )}
                                        <Button
                                          size="sm"
                                          variant={isAddingFromThis ? 'secondary' : 'outline'}
                                          onClick={() => openAddBoardForItem(item)}
                                          disabled={busy}
                                        >
                                          <Plus className="w-3.5 h-3.5 text-[#159A9C]" />
                                          Add Board
                                        </Button>
                                        {item.item_status === 'HANDED_OVER' && (
                                          <Button
                                            size="sm"
                                            variant={isSwappingThis ? 'secondary' : 'outline'}
                                            onClick={() => {
                                              setExtendingItem(null);
                                              setAddBoardOpen(false);
                                              setAddBoardSourceItem(null);
                                              if (isSwappingThis) {
                                                setSwappingItem(null);
                                              } else {
                                                setSwappingItem(item);
                                                setSwapNewBoardId('');
                                                setSwapQuery('');
                                                setSwapRateMode('KEEP_RATE');
                                                setSwapCustomRate(String(item.agreed_rate));
                                              }
                                            }}
                                            disabled={busy}
                                          >
                                            <ArrowLeftRight className="w-3.5 h-3.5 text-[#159A9C]" />
                                            Swap
                                          </Button>
                                        )}
                                      </>
                                    )}
                                    {item.item_status === 'ALLOCATED' && (
                                      <>
                                        <Button
                                          size="sm"
                                          variant="outline"
                                          onClick={() => openInspection(item, 'HANDOVER')}
                                          disabled={busy}
                                        >
                                          Inspect
                                        </Button>
                                        <Button
                                          size="sm"
                                          onClick={() => handleQuickRelease([item.id], item.id)}
                                          disabled={busy}
                                        >
                                          {releasingItemId === item.id ? 'Releasing...' : 'Release Board'}
                                        </Button>
                                      </>
                                    )}
                                    {item.item_status === 'HANDED_OVER' && (
                                      <Button size="sm" variant="secondary" onClick={() => openInspection(item, 'RETURN')}>
                                        Inspect &amp; Return
                                      </Button>
                                    )}
                                    {(item.item_status === 'RETURNED' || item.item_status === 'DAMAGED_HOLD') && (
                                      <span className="inline-flex items-center gap-1 text-xs font-semibold text-[#16A34A]">
                                        <CheckCircle2 className="w-4 h-4" />
                                        Checked In
                                      </span>
                                    )}
                                  </div>
                                </div>

                                {/* Inline Per-Board Extend Panel */}
                                {isExtendingThis && canModifyRental && (
                                  <form
                                    onSubmit={handleExtendBoard}
                                    className="rounded-xl border-2 border-[#159A9C]/35 bg-[#F5F7F6] p-4 space-y-3"
                                  >
                                    <div className="flex flex-wrap items-start justify-between gap-2">
                                      <div>
                                        <h4 className="text-sm font-bold text-[#123B50] flex items-center gap-1.5">
                                          <Clock className="w-4 h-4 text-[#159A9C]" />
                                          Extend Board: {item.board_number} ({item.brand} {item.model})
                                        </h4>
                                        <p className="text-[11px] text-slate-500">
                                          Updates only {item.board_number}&apos;s due time (currently {formatDateTime(itemDue)}). Other boards keep their own schedules.
                                        </p>
                                      </div>
                                      <button
                                        type="button"
                                        onClick={() => setExtendingItem(null)}
                                        className="text-xs font-semibold text-slate-600 hover:text-[#123B50]"
                                      >
                                        Cancel
                                      </button>
                                    </div>

                                    <div className="flex flex-wrap gap-1.5">
                                      {(
                                        [
                                          [2, '+2 Hours'],
                                          [12, '+12 Hours'],
                                          [24, '+1 Day'],
                                          [72, '+3 Days'],
                                          [168, '+1 Week'],
                                        ] as const
                                      ).map(([hrs, lbl]) => (
                                        <button
                                          key={lbl}
                                          type="button"
                                          onClick={() => applyItemExtendPreset(item, hrs, lbl.replace('+', ''))}
                                          className="rounded-md border border-[#159A9C]/40 bg-[#159A9C]/10 px-2.5 py-1 text-[11px] font-bold text-[#159A9C] hover:bg-[#159A9C] hover:text-white transition-colors"
                                        >
                                          {lbl}
                                        </button>
                                      ))}
                                    </div>

                                    <div className="grid grid-cols-1 sm:grid-cols-2 gap-3">
                                      <div>
                                        <FieldLabel required>New Return Date &amp; Time for {item.board_number}</FieldLabel>
                                        <Input
                                          type="datetime-local"
                                          value={itemExtendReturnTime}
                                          onChange={(e) => setItemExtendReturnTime(e.target.value)}
                                          required
                                          className="h-9 text-xs bg-white"
                                        />
                                      </div>
                                      <div>
                                        <FieldLabel>Extension Fee ({rental.currency})</FieldLabel>
                                        <MoneyPairInput
                                          min="0"
                                          step="0.01"
                                          value={itemExtendCharge}
                                          onChange={setItemExtendCharge}
                                          currency={rental.currency}
                                          exchangeRate={fxRate}
                                          className="h-9 text-xs bg-white"
                                        />
                                      </div>
                                    </div>

                                    <Input
                                      placeholder={`Reason for extending ${item.board_number} (e.g. Guest surfing one more day)`}
                                      value={itemExtendReason}
                                      onChange={(e) => setItemExtendReason(e.target.value)}
                                      className="h-9 text-xs bg-white"
                                    />

                                    <div className="flex justify-end gap-2">
                                      <Button type="button" size="sm" variant="outline" onClick={() => setExtendingItem(null)}>
                                        Cancel
                                      </Button>
                                      <Button type="submit" size="sm" disabled={busy}>
                                        <Clock className="w-3.5 h-3.5" />
                                        {busy ? 'Extending...' : `Extend ${item.board_number}`}
                                      </Button>
                                    </div>
                                  </form>
                                )}

                                {/* Inline Per-Board Add Board(s) Panel */}
                                {isAddingFromThis && canModifyRental && renderAddBoardPanel()}

                                {/* Inline Per-Board Swap Panel */}
                                {isSwappingThis && canModifyRental && (
                                  <form
                                    onSubmit={handleSwapBoard}
                                    className="rounded-xl border-2 border-[#F2C078] bg-[#F2C078]/10 p-4 space-y-3"
                                  >
                                    <div className="flex items-center justify-between gap-2">
                                      <div>
                                        <h4 className="text-sm font-bold text-[#123B50] flex items-center gap-1.5">
                                          <ArrowLeftRight className="w-4 h-4 text-[#159A9C]" />
                                          Swap Board: {item.board_number} ({item.brand} {item.model})
                                        </h4>
                                        <p className="text-[11px] text-slate-600">
                                          Current board returns to fleet and replacement takes its place on {rental.rental_code} with no double billing.
                                        </p>
                                      </div>
                                      <button
                                        type="button"
                                        onClick={() => setSwappingItem(null)}
                                        className="text-xs font-semibold text-slate-600 hover:text-[#123B50]"
                                      >
                                        Cancel
                                      </button>
                                    </div>

                                    <div className="grid grid-cols-1 sm:grid-cols-2 gap-3">
                                      <div className="sm:col-span-2">
                                        <FieldLabel required>Replacement Available Board</FieldLabel>
                                        <div className="grid grid-cols-1 sm:grid-cols-2 gap-2">
                                          <Input
                                            placeholder="Filter boards by # or model..."
                                            value={swapQuery}
                                            onChange={(e) => setSwapQuery(e.target.value)}
                                            className="h-9 text-xs bg-white"
                                          />
                                          <Select
                                            value={swapNewBoardId}
                                            onChange={(e) => setSwapNewBoardId(e.target.value)}
                                            required
                                            className="h-9 text-xs bg-white"
                                          >
                                            <option value="">Choose replacement board...</option>
                                            {readyBoards
                                              .filter((b) => {
                                                if (!swapQuery.trim()) return true;
                                                const q = swapQuery.toLowerCase();
                                                return (
                                                  b.board_number.toLowerCase().includes(q) ||
                                                  b.brand.toLowerCase().includes(q) ||
                                                  b.model.toLowerCase().includes(q) ||
                                                  (b.category_name ?? '').toLowerCase().includes(q)
                                                );
                                              })
                                              .map((b) => (
                                                <option key={b.id} value={b.id}>
                                                  {b.board_number} — {b.brand} {b.model} ({b.length_ft}, {b.category_name})
                                                </option>
                                              ))}
                                          </Select>
                                        </div>
                                      </div>

                                      <div>
                                        <FieldLabel>Pricing for Replacement</FieldLabel>
                                        <Select
                                          value={swapRateMode}
                                          onChange={(e) =>
                                            setSwapRateMode(e.target.value as 'KEEP_RATE' | 'USE_NEW_RATE' | 'CUSTOM')
                                          }
                                          className="h-9 text-xs bg-white"
                                        >
                                          <option value="KEEP_RATE">
                                            Keep Current Rate ({formatMoney(item.agreed_rate, rental.currency)}) — No Extra
                                          </option>
                                          <option value="USE_NEW_RATE">Apply Replacement Board Category Rate</option>
                                          <option value="CUSTOM">Enter Custom Rate</option>
                                        </Select>
                                        {swapRateMode === 'CUSTOM' && (
                                          <div className="mt-2">
                                            <MoneyPairInput
                                              min="0"
                                              step="0.01"
                                              placeholder={`New rate (${rental.currency})`}
                                              value={swapCustomRate}
                                              onChange={setSwapCustomRate}
                                              currency={rental.currency}
                                              exchangeRate={fxRate}
                                              required
                                              className="h-9 text-xs bg-white"
                                            />
                                          </div>
                                        )}
                                      </div>

                                      <div>
                                        <FieldLabel>Returned Board ({item.board_number}) Status</FieldLabel>
                                        <Select
                                          value={swapOldStatus}
                                          onChange={(e) => setSwapOldStatus(e.target.value as 'AVAILABLE' | 'MAINTENANCE')}
                                          className="h-9 text-xs bg-white"
                                        >
                                          <option value="AVAILABLE">Good Condition → Available</option>
                                          <option value="MAINTENANCE">Needs Wax / Check → Maintenance</option>
                                        </Select>
                                      </div>
                                    </div>

                                    <Input
                                      placeholder="Reason for swap (e.g. Wanted more volume, trying a shorter board)"
                                      value={swapReason}
                                      onChange={(e) => setSwapReason(e.target.value)}
                                      className="h-9 text-xs bg-white"
                                    />

                                    <div className="flex flex-wrap items-center justify-between gap-2 pt-1">
                                      <label className="flex items-center gap-2 text-xs font-medium text-[#263238] cursor-pointer">
                                        <input
                                          type="checkbox"
                                          checked={swapReleaseNow}
                                          onChange={(e) => setSwapReleaseNow(e.target.checked)}
                                          className="h-4 w-4 accent-[#159A9C]"
                                        />
                                        Release replacement board immediately
                                      </label>
                                      <div className="flex items-center gap-2">
                                        <Button type="button" size="sm" variant="outline" onClick={() => setSwappingItem(null)}>
                                          Cancel
                                        </Button>
                                        <Button type="submit" size="sm" disabled={busy || !swapNewBoardId}>
                                          <ArrowLeftRight className="w-3.5 h-3.5" />
                                          {busy ? 'Swapping...' : 'Confirm Board Swap'}
                                        </Button>
                                      </div>
                                    </div>
                                  </form>
                                )}
                              </div>
                            </div>
                          );
                        })}
                      </div>
                    </>
                  );
                })()}
              </div>
            )}
          </div>
        )}

        {/* TAB 2: BILLING, DEPOSITS & INVOICE */}
        {activeTab === 'billing' && (
          <div className="space-y-5">
            {/* Summary Breakdown */}
            <div className="grid grid-cols-2 sm:grid-cols-6 gap-3 rounded-xl border border-slate-200 bg-[#F5F7F6] p-4 text-xs">
              <div>
                <p className="text-slate-500">Rental Subtotal</p>
                <p className="font-mono font-bold text-[#123B50] tabular-nums mt-0.5">
                  {formatMoney(rental.subtotal_amount, rental.currency)}
                  <AltAmount amount={Number(rental.subtotal_amount)} currency={rental.currency} exchangeRate={fxRate} className="text-left" />
                </p>
              </div>
              <div>
                <p className="text-slate-500">Loyalty Discount</p>
                <p className="font-mono font-bold text-[#159A9C] tabular-nums mt-0.5">
                  - {formatMoney(rental.discount_amount, rental.currency)}
                  <AltAmount amount={Number(rental.discount_amount)} currency={rental.currency} exchangeRate={fxRate} className="text-left" />
                </p>
              </div>
              <div>
                <p className="text-slate-500">Late Fees</p>
                <p className="font-mono font-bold text-[#D97706] tabular-nums mt-0.5">
                  {formatMoney(rental.late_fee_amount, rental.currency)}
                  <AltAmount amount={Number(rental.late_fee_amount)} currency={rental.currency} exchangeRate={fxRate} className="text-left" />
                </p>
              </div>
              <div>
                <p className="text-slate-500">Damage Fees</p>
                <p className="font-mono font-bold text-[#DC2626] tabular-nums mt-0.5">
                  {formatMoney(rental.damage_amount, rental.currency)}
                  <AltAmount amount={Number(rental.damage_amount)} currency={rental.currency} exchangeRate={fxRate} className="text-left" />
                </p>
              </div>
              <div>
                <p className="text-slate-500">Total Due</p>
                <p className="font-mono font-bold text-[#123B50] tabular-nums mt-0.5">
                  {formatMoney(rental.invoice?.total_due ?? rental.total_amount, rental.currency)}
                  <AltAmount amount={Number(rental.invoice?.total_due ?? rental.total_amount)} currency={rental.currency} exchangeRate={fxRate} className="text-left" />
                </p>
              </div>
              <div>
                <p className="text-slate-500">Balance Due</p>
                <p className="font-mono font-bold text-[#DC2626] tabular-nums mt-0.5">
                  {formatMoney(rental.invoice?.balance_due ?? 0, rental.currency)}
                  <AltAmount amount={Number(rental.invoice?.balance_due ?? 0)} currency={rental.currency} exchangeRate={fxRate} className="text-left" />
                </p>
              </div>
            </div>

            <div className="grid grid-cols-1 md:grid-cols-2 gap-4">
              {/* Record Payment */}
              <form onSubmit={handleRecordPayment} className="rounded-xl border border-slate-200 p-4 space-y-3">
                <h4 className="text-sm font-bold text-[#123B50] flex items-center gap-2">
                  <CreditCard className="w-4 h-4 text-[#159A9C]" />
                  Record Payment ({rental.currency})
                </h4>
                <div className="grid grid-cols-2 gap-2">
                  <div>
                    <FieldLabel>Amount</FieldLabel>
                    <MoneyPairInput
                      step="0.01"
                      placeholder={String(rental.invoice?.balance_due ?? 0)}
                      pairPlaceholder={toOtherCurrency(String(rental.invoice?.balance_due ?? 0))}
                      value={payAmount}
                      onChange={setPayAmount}
                      currency={rental.currency}
                      exchangeRate={fxRate}
                      required
                    />
                  </div>
                  <div>
                    <FieldLabel>Method</FieldLabel>
                    <Select value={payMethod} onChange={(e) => setPayMethod(e.target.value as PaymentMethod)}>
                      <option value="CASH">Cash</option>
                      <option value="CARD">Card POS</option>
                      <option value="BANK_TRANSFER">Bank Transfer</option>
                      <option value="ONLINE">Online Link</option>
                    </Select>
                  </div>
                </div>
                <Input
                  placeholder="Receipt / POS reference #"
                  value={payRef}
                  onChange={(e) => setPayRef(e.target.value)}
                />
                <Button type="submit" size="sm" className="w-full" disabled={busy}>
                  Add Payment
                </Button>

                {rental.payments.length > 0 && (
                  <div className="pt-2 border-t border-slate-100 space-y-1 text-xs">
                    {rental.payments.map((p) => (
                      <div key={p.id} className="flex justify-between text-slate-600">
                        <span>
                          {p.method} {p.reference ? `(${p.reference})` : ''} · {formatDateTime(p.paid_at)}
                        </span>
                        <span className="font-mono font-semibold text-slate-900 tabular-nums">
                          {formatMoney(p.amount, p.currency)}
                        </span>
                      </div>
                    ))}
                  </div>
                )}
              </form>

              {/* Deposit Management */}
              <div className="rounded-xl border border-slate-200 p-4 space-y-3">
                <div className="flex items-center justify-between">
                  <h4 className="text-sm font-bold text-[#123B50]">Security Deposit</h4>
                  {rental.deposit && <StatusLabel status={rental.deposit.status} />}
                </div>
                {rental.deposit ? (
                  <div className="text-xs text-slate-600 space-y-1">
                    <p>
                      Held: <strong className="font-mono">{formatMoney(rental.deposit.amount, rental.deposit.currency)}</strong> ·
                      Refunded:{' '}
                      <strong className="font-mono">
                        {formatMoney(rental.deposit.refunded_amount, rental.deposit.currency)}
                      </strong>
                    </p>
                    <p className="text-slate-500">{rental.deposit.notes}</p>
                  </div>
                ) : (
                  <p className="text-xs text-slate-500">No security deposit collected for this rental.</p>
                )}

                <div className="grid grid-cols-2 gap-2">
                  <MoneyPairInput
                    placeholder={`Amount (${rental.currency})`}
                    value={depositActionAmount}
                    onChange={setDepositActionAmount}
                    currency={rental.currency}
                    exchangeRate={fxRate}
                  />
                  <Input placeholder="Deposit note" value={depositNote} onChange={(e) => setDepositNote(e.target.value)} />
                </div>
                <div className="flex flex-wrap gap-2">
                  {!rental.deposit && (
                    <Button size="sm" variant="outline" onClick={() => handleDepositAction('COLLECT')} disabled={busy}>
                      Collect Deposit
                    </Button>
                  )}
                  {rental.deposit && rental.deposit.status !== 'REFUNDED' && (
                    <>
                      <Button size="sm" variant="outline" onClick={() => handleDepositAction('REFUND')} disabled={busy}>
                        Refund Deposit
                      </Button>
                      <Button size="sm" variant="destructive" onClick={() => handleDepositAction('FORFEIT')} disabled={busy}>
                        Apply / Forfeit
                      </Button>
                    </>
                  )}
                </div>
              </div>
            </div>

            {/* Finalize & PDF Actions */}
            <div className="rounded-xl border border-slate-200 bg-[#F5F7F6] p-4 space-y-3">
              <div className="flex flex-wrap items-center justify-between gap-3">
                <div className="text-xs">
                  <p className="font-bold text-[#123B50]">
                    Invoice {rental.invoice?.invoice_number} — {rental.invoice?.finalized_at ? 'Finalized & Locked' : 'Draft / Open'}
                  </p>
                  <p className="text-slate-600 mt-0.5">
                    Finalizing locks an immutable financial record, accrues lifetime loyalty USD spend, and prepares the WhatsApp PDF
                    link.
                  </p>
                </div>
                <div className="flex flex-wrap items-center gap-2">
                  {rental.invoice && (
                    <>
                      <Button size="sm" variant="outline" onClick={openProtectedPdf}>
                        <FileText className="w-4 h-4 text-[#159A9C]" />
                        View PDF Invoice
                      </Button>
                      <Button
                        size="sm"
                        onClick={handleSendInvoicePdfWhatsApp}
                        disabled={busy || !rental.customer.whatsapp_e164}
                        className="bg-[#16A34A] hover:bg-[#15803D] text-white"
                      >
                        <MessageCircle className="w-4 h-4" />
                        Send PDF to WhatsApp
                      </Button>
                    </>
                  )}
                  {!rental.invoice?.finalized_at && (
                    <Button size="sm" onClick={handleFinalizeInvoice} disabled={busy}>
                      <Lock className="w-4 h-4" />
                      Finalize Invoice &amp; Loyalty
                    </Button>
                  )}
                </div>
              </div>

              {invoiceWhatsappReady && (
                <div className="rounded-lg border border-[#16A34A]/35 bg-[#16A34A]/10 p-3 flex flex-col sm:flex-row sm:items-center justify-between gap-2.5 text-xs text-[#263238]">
                  <span>
                    PDF invoice ready for <strong className="font-mono">{rental.customer.whatsapp_e164}</strong>. Open WhatsApp to send the PDF link, or download the file to attach directly.
                  </span>
                  <div className="flex flex-wrap items-center gap-2 shrink-0">
                    <Button size="sm" variant="outline" onClick={downloadProtectedPdf}>
                      <Download className="w-3.5 h-3.5" />
                      Download PDF
                    </Button>
                    <a
                      href={invoiceWhatsappReady.waLink}
                      target="_blank"
                      rel="noreferrer"
                      className="inline-flex items-center gap-1.5 rounded-lg bg-[#16A34A] px-3 py-2 text-xs font-semibold text-white hover:bg-[#15803D] whitespace-nowrap"
                    >
                      Open in WhatsApp
                      <ExternalLink className="w-3.5 h-3.5" />
                    </a>
                  </div>
                </div>
              )}
            </div>
          </div>
        )}

        {/* TAB 3: EXTENSIONS & ADJUSTMENTS */}
        {activeTab === 'adjust' && (
          <div className="grid grid-cols-1 md:grid-cols-2 gap-4">
            <form onSubmit={handleExtend} className="rounded-xl border border-slate-200 p-4 space-y-3">
              <h4 className="text-sm font-bold text-[#123B50] flex items-center gap-2">
                <Clock className="w-4 h-4 text-[#159A9C]" />
                Extend All Active Boards Together
              </h4>
              <p className="text-[11px] text-slate-500 -mt-1">
                To extend a single board independently, use the <strong>Extend</strong> button on that board row in <em>Boards &amp; Inspections</em>.
              </p>
              <div className="space-y-1.5">
                <span className="block text-[11px] font-semibold text-slate-500">Quick Extend Presets</span>
                <div className="flex flex-wrap gap-1.5">
                  {(
                    [
                      [2, '+2 Hours'],
                      [12, '+12 Hours'],
                      [24, '+1 Day'],
                      [72, '+3 Days'],
                      [168, '+1 Week'],
                    ] as const
                  ).map(([hrs, lbl]) => (
                    <button
                      key={lbl}
                      type="button"
                      onClick={() => applyExtendPreset(hrs, lbl.replace('+', ''))}
                      className="rounded-md border border-[#159A9C]/40 bg-[#159A9C]/10 px-2.5 py-1 text-[11px] font-bold text-[#159A9C] hover:bg-[#159A9C] hover:text-white transition-colors"
                    >
                      {lbl}
                    </button>
                  ))}
                </div>
              </div>
              <div>
                <FieldLabel>New Return Date & Time</FieldLabel>
                <Input
                  type="datetime-local"
                  value={extendReturnTime}
                  onChange={(e) => setExtendReturnTime(e.target.value)}
                  required
                />
              </div>
              <div>
                <FieldLabel>Extension Fee ({rental.currency})</FieldLabel>
                <MoneyPairInput
                  min="0"
                  step="0.01"
                  value={extendCharge}
                  onChange={setExtendCharge}
                  currency={rental.currency}
                  exchangeRate={fxRate}
                />
              </div>
              <Input
                placeholder="Reason (e.g. Swell picked up, added 1 day)"
                value={extendReason}
                onChange={(e) => setExtendReason(e.target.value)}
              />
              <Button type="submit" size="sm" className="w-full" disabled={busy || !canModifyRental}>
                Apply Extension
              </Button>
            </form>

            <form onSubmit={handleAddAdjustment} className="rounded-xl border border-slate-200 p-4 space-y-3">
              <h4 className="text-sm font-bold text-[#123B50] flex items-center gap-2">
                <AlertTriangle className="w-4 h-4 text-[#D97706]" />
                Early Return Credit / Manual Adjustment
              </h4>
              <div>
                <FieldLabel>Adjustment Type</FieldLabel>
                <Select value={adjType} onChange={(e) => setAdjType(e.target.value)}>
                  <option value="EARLY_RETURN">Early Return Refund/Credit (negative)</option>
                  <option value="DISCOUNT">Goodwill Discount (negative)</option>
                  <option value="LATE_FEE">Manual Late Fee (positive)</option>
                  <option value="MANUAL">Other Charge / Credit</option>
                </Select>
              </div>
              <div>
                <FieldLabel>Amount ({rental.currency}, use negative for credit)</FieldLabel>
                <MoneyPairInput
                  step="0.01"
                  value={adjAmount}
                  onChange={setAdjAmount}
                  currency={rental.currency}
                  exchangeRate={fxRate}
                  required
                />
              </div>
              <Input placeholder="Reason" value={adjReason} onChange={(e) => setAdjReason(e.target.value)} required />
              <Button type="submit" size="sm" variant="outline" className="w-full" disabled={busy}>
                Record Adjustment
              </Button>
            </form>
          </div>
        )}
      </div>
    </Modal>
  );
};
