import React, { useEffect, useMemo, useState } from 'react';
import {
  ArrowLeft,
  ArrowRight,
  Building2,
  CalendarClock,
  Camera,
  Check,
  CheckCircle2,
  Clock,
  CreditCard,
  FileText,
  Plus,
  QrCode,
  Search,
  Sparkles,
  Trash2,
  UserCheck,
  Waves,
  X,
} from 'lucide-react';
import type {
  Currency,
  Customer,
  PaymentMethod,
  PeriodType,
  RentalDetail,
  RentalRequestRecord,
  Surfboard,
  SurfboardCategory,
} from '@mashmellow/shared';
import { PERIOD_LABELS, PERIOD_TYPES, periodLabel } from '@mashmellow/shared';
import { lkrToUsd, usdToLkr } from '../lib/currency.ts';
import { MoneyPairInput } from './ui/MoneyPairInput.tsx';
import { AltAmount } from './ui/AltAmount.tsx';
import { fileToCompressedDataUrl, formatDateTime, formatMoney } from '../lib/utils.ts';
import { Button, FieldLabel, Input, Modal, StatusLabel, Textarea } from './ui/primitives.tsx';
import { NationalityInput } from './NationalityInput.tsx';
import {
  combineWhatsAppNumber,
  getDialCodeForNationality,
  normalizeCountryCode,
  splitWhatsAppNumber,
} from '../lib/countries.ts';

function toLocalDateTimeInput(date: Date): string {
  const pad = (n: number) => String(n).padStart(2, '0');
  return `${date.getFullYear()}-${pad(date.getMonth() + 1)}-${pad(date.getDate())}T${pad(date.getHours())}:${pad(date.getMinutes())}`;
}

function getHoursPerPeriod(pt: PeriodType): number {
  return pt === 'HOURLY' ? 1 : pt === 'WEEKLY' ? 168 : pt === 'CUSTOM' ? 12 : 24;
}

function computeUnitsFromWindow(pt: PeriodType, startStr: string, endStr: string, fallbackUnits: number): number {
  const startMs = new Date(startStr).getTime();
  const endMs = new Date(endStr).getTime();
  if (!Number.isFinite(startMs) || !Number.isFinite(endMs) || endMs <= startMs) {
    return Math.max(1, fallbackUnits);
  }
  const diffHours = Math.max(1, (endMs - startMs) / (1000 * 60 * 60));
  return Math.max(1, Math.ceil(diffHours / getHoursPerPeriod(pt)));
}

function splitNameParts(c: Customer): { firstName: string; lastName: string } {
  if (c.first_name || c.last_name) {
    return {
      firstName: (c.first_name || '').trim(),
      lastName: (c.last_name || '').trim(),
    };
  }
  const parts = (c.full_name || '').trim().split(/\s+/).filter(Boolean);
  return {
    firstName: parts[0] || '',
    lastName: parts.length > 1 ? parts.slice(1).join(' ') : '',
  };
}

interface PosCounterViewProps {
  boards: Surfboard[];
  categories: SurfboardCategory[];
  customers: Customer[];
  pendingRequests: RentalRequestRecord[];
  authToken: string;
  onRentalCreated: (rental: RentalDetail) => void;
  onOpenApproveRequest: (req: RentalRequestRecord) => void;
  onOpenRequest?: (req: RentalRequestRecord) => void;
  onRefreshAll: () => Promise<void>;
}

type PosMode = 'walkin' | 'queue';
type PosStep = 1 | 2 | 3;

const STEPS: Array<{ step: PosStep; label: string }> = [
  { step: 1, label: 'Customer Info' },
  { step: 2, label: 'Board' },
  { step: 3, label: 'Schedule' },
];

export const PosCounterView: React.FC<PosCounterViewProps> = ({
  boards,
  categories,
  customers,
  pendingRequests,
  authToken,
  onRentalCreated,
  onOpenApproveRequest,
  onOpenRequest,
  onRefreshAll,
}) => {
  const [posMode, setPosMode] = useState<PosMode>('walkin');
  const [step, setStep] = useState<PosStep>(1);

  // Step 1: Returning Customer Instant Lookup + QR-Parity 8-Field Form
  const [returningQuery, setReturningQuery] = useState('');
  const [lookupDropdownOpen, setLookupDropdownOpen] = useState(false);
  const [selectedCustomer, setSelectedCustomer] = useState<Customer | null>(null);
  const [returningMatch, setReturningMatch] = useState<{
    first_name: string;
    last_name: string;
    full_name: string;
    email: string;
    nationality: string;
    hotel_or_stay: string;
    passport_or_id: string;
    has_id_photo: boolean;
    tier_name: string;
    discount_percent: number;
  } | null>(null);

  const [firstName, setFirstName] = useState('');
  const [lastName, setLastName] = useState('');
  const [whatsappCode, setWhatsappCode] = useState('+94');
  const [whatsappLocal, setWhatsappLocal] = useState('');
  const [email, setEmail] = useState('');
  const [nationality, setNationality] = useState('');
  const [hotelOrStay, setHotelOrStay] = useState('');
  const [passportOrId, setPassportOrId] = useState('');
  const [idPhotoPreview, setIdPhotoPreview] = useState('');
  const whatsapp = combineWhatsAppNumber(whatsappCode, whatsappLocal);

  // Step 2: Board Selection
  const [catFilter, setCatFilter] = useState<number>(0);
  const [boardQuery, setBoardQuery] = useState('');
  const [cartBoardIds, setCartBoardIds] = useState<number[]>([]);

  // Step 3: Schedule, Rental Type, Deposit & Payment
  const [periodType, setPeriodType] = useState<PeriodType>('DAILY');
  const [durationUnits, setDurationUnits] = useState<number>(1);
  const [currency, setCurrency] = useState<Currency>('USD');
  const [pickupTime, setPickupTime] = useState<string>(() => toLocalDateTimeInput(new Date()));
  const [returnTime, setReturnTime] = useState<string>(() =>
    toLocalDateTimeInput(new Date(Date.now() + 24 * 3600 * 1000)),
  );
  const [collectDeposit, setCollectDeposit] = useState(true);
  const [customDeposit, setCustomDeposit] = useState<string>('');
  const [exchangeRate, setExchangeRate] = useState<number>(300);

  // Switching the rental currency converts a deposit already typed in.
  const switchCurrency = (next: Currency) => {
    if (next === currency) return;
    if (customDeposit.trim() !== '') {
      const converted = next === 'LKR' ? usdToLkr(customDeposit, exchangeRate) : lkrToUsd(customDeposit, exchangeRate);
      setCustomDeposit(converted);
    }
    setCurrency(next);
  };
  const [collectPaymentNow, setCollectPaymentNow] = useState(true);
  const [paymentMethod, setPaymentMethod] = useState<PaymentMethod>('CASH');
  const [notes, setNotes] = useState('');
  const [termsAccepted, setTermsAccepted] = useState(true);
  const [privacyConsent, setPrivacyConsent] = useState(true);
  const [whatsappOptIn, setWhatsappOptIn] = useState(false);

  const [busy, setBusy] = useState(false);
  const [error, setError] = useState('');
  const [notice, setNotice] = useState('');

  const [shopTerms, setShopTerms] = useState<{ version: string; text: string }>({
    version: '2026.1',
    text: '',
  });
  const [showTermsModal, setShowTermsModal] = useState(false);

  useEffect(() => {
    fetch('/api/public/catalog')
      .then((r) => r.json())
      .then((data) => {
        if (Number(data?.exchangeRate) > 0) setExchangeRate(Number(data.exchangeRate));
        if (data?.shop) {
          setShopTerms({
            version: data.shop.terms_version || '2026.1',
            text: data.shop.terms_text || '',
          });
        }
      })
      .catch(() => {
        // silent
      });
  }, []);

  // Auto-detect returning customer when typing directly in WhatsApp field
  useEffect(() => {
    if (selectedCustomer) return;
    const digits = whatsapp.replace(/\D/g, '');
    if (digits.length < 8) {
      setReturningMatch(null);
      return;
    }
    const timer = setTimeout(async () => {
      try {
        const resp = await fetch(`/api/public/lookup-customer?whatsapp=${encodeURIComponent(whatsapp)}`);
        const data = await resp.json();
        if (data.found && data.customer) {
          setReturningMatch(data.customer);
          const localMatch = customers.find(
            (c) => c.whatsapp_e164 === data.normalized || c.whatsapp_e164.replace(/\D/g, '') === digits,
          );
          if (localMatch) setSelectedCustomer(localMatch);
          if (!firstName && data.customer.first_name) setFirstName(data.customer.first_name);
          if (!lastName && data.customer.last_name) setLastName(data.customer.last_name);
          if (!email && data.customer.email) setEmail(data.customer.email);
          if (!nationality && data.customer.nationality) setNationality(data.customer.nationality);
          if (!hotelOrStay && data.customer.hotel_or_stay) setHotelOrStay(data.customer.hotel_or_stay);
          if (!passportOrId && data.customer.passport_or_id) setPassportOrId(data.customer.passport_or_id);
        } else {
          setReturningMatch(null);
        }
      } catch {
        // silent
      }
    }, 350);
    return () => clearTimeout(timer);
  }, [whatsapp, selectedCustomer, customers]);

  const returningSearchResults = useMemo(() => {
    const raw = returningQuery.trim().toLowerCase();
    if (!raw) return [];
    const digits = raw.replace(/\D/g, '');
    return customers
      .filter((c) => {
        const phoneDigits = (c.whatsapp_e164 || '').replace(/\D/g, '');
        const rawPhoneDigits = (c.whatsapp_raw || '').replace(/\D/g, '');
        return (
          (c.full_name || '').toLowerCase().includes(raw) ||
          (c.first_name || '').toLowerCase().includes(raw) ||
          (c.last_name || '').toLowerCase().includes(raw) ||
          (c.email || '').toLowerCase().includes(raw) ||
          (c.passport_or_id || '').toLowerCase().includes(raw) ||
          (c.hotel_or_stay || '').toLowerCase().includes(raw) ||
          (digits.length >= 3 && (phoneDigits.includes(digits) || rawPhoneDigits.includes(digits)))
        );
      })
      .slice(0, 8);
  }, [customers, returningQuery]);

  const applyReturningCustomer = (c: Customer) => {
    const { firstName: fn, lastName: ln } = splitNameParts(c);
    setSelectedCustomer(c);
    setReturningMatch({
      first_name: fn,
      last_name: ln,
      full_name: c.full_name,
      email: c.email || '',
      nationality: c.nationality || '',
      hotel_or_stay: c.hotel_or_stay || '',
      passport_or_id: c.passport_or_id || '',
      has_id_photo: Boolean(c.id_photo_path),
      tier_name: c.current_tier_name || 'Wave Starter',
      discount_percent: c.discount_percent ?? 0,
    });
    setFirstName(fn);
    setLastName(ln);
    const dialFromNat = getDialCodeForNationality(c.nationality || '') || '+94';
    const splitWa = splitWhatsAppNumber(c.whatsapp_e164 || c.whatsapp_raw || '', dialFromNat);
    setWhatsappCode(splitWa.code);
    setWhatsappLocal(splitWa.local);
    setEmail(c.email || '');
    setNationality(c.nationality || '');
    setHotelOrStay(c.hotel_or_stay || '');
    setPassportOrId(c.passport_or_id || '');
    setIdPhotoPreview('');
    setReturningQuery('');
    setLookupDropdownOpen(false);
    setError('');
  };

  const clearCustomerForm = () => {
    setSelectedCustomer(null);
    setReturningMatch(null);
    setReturningQuery('');
    setLookupDropdownOpen(false);
    setFirstName('');
    setLastName('');
    setWhatsappCode('+94');
    setWhatsappLocal('');
    setEmail('');
    setNationality('');
    setHotelOrStay('');
    setPassportOrId('');
    setIdPhotoPreview('');
    setError('');
  };

  const resetEntirePos = (lastPeriod: PeriodType = periodType) => {
    clearCustomerForm();
    setCartBoardIds([]);
    setCustomDeposit('');
    setNotes('');
    setCollectPaymentNow(true);
    setBoardQuery('');
    setCatFilter(0);
    setStep(1);
    const freshPickup = new Date();
    setPickupTime(toLocalDateTimeInput(freshPickup));
    setReturnTime(
      toLocalDateTimeInput(
        new Date(freshPickup.getTime() + getHoursPerPeriod(lastPeriod) * Math.max(1, durationUnits) * 3600 * 1000),
      ),
    );
  };

  const availableBoards = useMemo(() => boards.filter((b) => b.status === 'AVAILABLE'), [boards]);

  const filteredBoards = useMemo(() => {
    return availableBoards.filter((b) => {
      if (catFilter > 0 && b.category_id !== catFilter) return false;
      if (boardQuery.trim()) {
        const q = boardQuery.toLowerCase();
        return (
          b.board_number.toLowerCase().includes(q) ||
          b.brand.toLowerCase().includes(q) ||
          b.model.toLowerCase().includes(q) ||
          (b.category_name ?? '').toLowerCase().includes(q)
        );
      }
      return true;
    });
  }, [availableBoards, catFilter, boardQuery]);

  const cartBoards = useMemo(
    () => cartBoardIds.map((id) => boards.find((b) => b.id === id)).filter((b): b is Surfboard => Boolean(b)),
    [cartBoardIds, boards],
  );

  const effectiveUnits = useMemo(
    () => computeUnitsFromWindow(periodType, pickupTime, returnTime, durationUnits),
    [periodType, pickupTime, returnTime, durationUnits],
  );

  const hasBioPhotoOnFile = Boolean(selectedCustomer?.id_photo_path || returningMatch?.has_id_photo);
  const activeTierName = selectedCustomer?.current_tier_name ?? returningMatch?.tier_name ?? 'Wave Starter';
  const activeDiscountPct = selectedCustomer?.discount_percent ?? returningMatch?.discount_percent ?? 0;

  const ticketTotals = useMemo(() => {
    let subtotal = 0;
    let suggestedDeposit = 0;
    const itemPrices: Record<number, number> = {};

    for (const b of cartBoards) {
      const cat = categories.find((c) => c.id === b.category_id);
      if (!cat) continue;
      suggestedDeposit += currency === 'USD' ? cat.default_deposit_usd : cat.default_deposit_lkr;
      const rate = cat.rates?.find((r) => r.period_type === periodType) || cat.rates?.[0];
      const unitRate = rate ? (currency === 'USD' ? rate.price_usd : rate.price_lkr) : 0;
      const lineTotal = Number((unitRate * effectiveUnits).toFixed(2));
      itemPrices[b.id] = lineTotal;
      subtotal += lineTotal;
    }

    const discountAmt = Number(((subtotal * activeDiscountPct) / 100).toFixed(2));
    const total = Math.max(0, Number((subtotal - discountAmt).toFixed(2)));
    const deposit = collectDeposit
      ? customDeposit !== ''
        ? Math.max(0, Number(customDeposit))
        : suggestedDeposit
      : 0;

    return { itemPrices, subtotal, discountPct: activeDiscountPct, discountAmt, total, suggestedDeposit, deposit };
  }, [cartBoards, categories, currency, periodType, effectiveUnits, activeDiscountPct, collectDeposit, customDeposit]);

  const toggleBoardInCart = (boardId: number) => {
    setError('');
    setCartBoardIds((prev) => (prev.includes(boardId) ? prev.filter((id) => id !== boardId) : [...prev, boardId]));
  };

  const syncReturnFromPeriod = (nextPeriod: PeriodType, nextUnits: number, basePickup = pickupTime) => {
    const startMs = new Date(basePickup).getTime();
    const validStart = Number.isFinite(startMs) ? startMs : Date.now();
    const endMs = validStart + getHoursPerPeriod(nextPeriod) * Math.max(1, nextUnits) * 3600 * 1000;
    setReturnTime(toLocalDateTimeInput(new Date(endMs)));
  };

  const handlePhotoUpload = async (e: React.ChangeEvent<HTMLInputElement>) => {
    const file = e.target.files?.[0];
    if (!file) return;
    try {
      const compressed = await fileToCompressedDataUrl(file, 1200, 0.8);
      setIdPhotoPreview(compressed);
      setError('');
    } catch {
      setError('Could not process selected passport bio page image.');
    }
  };

  const validateStep1 = (): string => {
    if (!firstName.trim() || !lastName.trim()) return 'Please enter both first name and last name.';
    if (!whatsapp.trim() || whatsapp.replace(/\D/g, '').length < 7) return 'Please enter a valid WhatsApp number.';
    if (!email.trim() || !/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(email.trim())) return 'Please enter a valid email address.';
    if (!nationality.trim()) return 'Please enter nationality.';
    if (!hotelOrStay.trim()) return 'Please enter hotel / stay location.';
    if (!passportOrId.trim()) return 'Please enter passport number.';
    if (!idPhotoPreview && !hasBioPhotoOnFile) return 'Please upload or take a photo of the passport bio page.';
    return '';
  };

  const goToStep = (target: PosStep) => {
    setError('');
    if (target === 1) {
      setStep(1);
      return;
    }
    const s1Err = validateStep1();
    if (s1Err) {
      setError(s1Err);
      setStep(1);
      return;
    }
    if (target === 3 && cartBoardIds.length === 0) {
      setError('Select at least one available surfboard before continuing to schedule.');
      setStep(2);
      return;
    }
    setStep(target);
  };

  // Registers a new guest, or updates a returning one, from the Customer Info step.
  const saveGuest = async (): Promise<Customer | null> => {
    const combinedName = `${firstName.trim()} ${lastName.trim()}`.trim();
    const custResp = await fetch('/api/customers', {
      method: 'POST',
      headers: {
        Authorization: `Bearer ${authToken}`,
        'Content-Type': 'application/json',
      },
      body: JSON.stringify({
        first_name: firstName.trim(),
        last_name: lastName.trim(),
        full_name: combinedName,
        whatsapp: whatsapp.trim(),
        email: email.trim(),
        nationality: nationality.trim(),
        hotel_or_stay: hotelOrStay.trim(),
        passport_or_id: passportOrId.trim(),
        id_photo_data_url: idPhotoPreview,
        privacy_consent: privacyConsent,
        whatsapp_opt_in: whatsappOptIn,
        update_if_exists: true,
      }),
    });
    const custData = await custResp.json();
    if (!custResp.ok) {
      setError(custData.error || 'Could not save guest details.');
      setStep(1);
      return null;
    }

    return custData.customer as Customer;
  };

  // Saves the booking to the QR Queue instead of opening the rental now, so any
  // staff member can allocate the boards and hand them over later.
  const handleSaveToQueue = async () => {
    setError('');
    setNotice('');
    const s1Err = validateStep1();
    if (s1Err) {
      setError(s1Err);
      setStep(1);
      return;
    }
    // Boards, schedule and payment are settled by whoever hands over; use the defaults for now.
    let startDate = new Date(pickupTime);
    let endDate = new Date(returnTime);
    if (!Number.isFinite(startDate.getTime()) || !Number.isFinite(endDate.getTime()) || endDate <= startDate) {
      startDate = new Date();
      endDate = new Date(startDate.getTime() + 24 * 3600 * 1000);
    }
    setBusy(true);
    try {
      const savedGuest = await saveGuest();
      if (!savedGuest) return;
      const resp = await fetch('/api/requests', {
        method: 'POST',
        headers: { Authorization: `Bearer ${authToken}`, 'Content-Type': 'application/json' },
        body: JSON.stringify({
          customerId: savedGuest.id,
          preferredBoardIds: cartBoardIds,
          periodType,
          currency,
          requestedStart: startDate.toISOString(),
          requestedEnd: endDate.toISOString(),
          notes: notes.trim(),
        }),
      });
      const data = await resp.json().catch(() => ({}));
      if (!resp.ok) {
        setError(data.error || 'Could not save to the QR Queue.');
        return;
      }
      const name = `${firstName.trim()} ${lastName.trim()}`.trim();
      resetEntirePos(periodType);
      await onRefreshAll();
      setNotice(`Saved ${data.requestCode} for ${name} to the QR Queue. Any staff member can pick and hand over the boards from there.`);
    } catch {
      setError('Network error while saving to the QR Queue. Please try again.');
    } finally {
      setBusy(false);
    }
  };
  const handleCompleteCheckout = async () => {
    setError('');
    setNotice('');
    const s1Err = validateStep1();
    if (s1Err) {
      setError(s1Err);
      setStep(1);
      return;
    }
    if (cartBoardIds.length === 0) {
      setError('Select at least one available surfboard.');
      setStep(2);
      return;
    }
    if (!termsAccepted || !privacyConsent) {
      setError('Please confirm the Rental Terms & Damage Policy and privacy consent.');
      return;
    }

    const startDate = new Date(pickupTime);
    const endDate = new Date(returnTime);
    if (!Number.isFinite(startDate.getTime()) || !Number.isFinite(endDate.getTime()) || endDate <= startDate) {
      setError('Return time must be after pickup time.');
      return;
    }

    const combinedName = `${firstName.trim()} ${lastName.trim()}`.trim();
    setBusy(true);
    try {
      // 1. Register new guest or update returning guest details
      const savedGuest = await saveGuest();
      if (!savedGuest) return;

      const trimmedNotes = notes.trim();
      const rentalNotes = collectPaymentNow
        ? trimmedNotes
        : `[PAY AT RETURN]${trimmedNotes ? ` ${trimmedNotes}` : ''}`;

      // 2. Create rental & lock boards atomically
      const rentResp = await fetch('/api/rentals', {
        method: 'POST',
        headers: {
          Authorization: `Bearer ${authToken}`,
          'Content-Type': 'application/json',
        },
        body: JSON.stringify({
          customerId: savedGuest.id,
          boardIds: cartBoardIds,
          periodType,
          currency,
          startTime: startDate.toISOString(),
          expectedReturnTime: endDate.toISOString(),
          depositAmount: ticketTotals.deposit,
          depositMethod: paymentMethod,
          notes: rentalNotes,
        }),
      });
      const rentData = await rentResp.json();
      if (!rentResp.ok) {
        setError(rentData.error || 'Checkout failed.');
        return;
      }

      let rental: RentalDetail = rentData.rental;
      const authoritativeTotal = Number(rental.invoice?.total_due ?? rental.total_amount ?? 0);

      // 3. Record immediate payment if toggled
      if (collectPaymentNow && authoritativeTotal > 0) {
        const payResp = await fetch(`/api/rentals/${rental.id}/payments`, {
          method: 'POST',
          headers: {
            Authorization: `Bearer ${authToken}`,
            'Content-Type': 'application/json',
          },
          body: JSON.stringify({
            amount: authoritativeTotal,
            method: paymentMethod,
            reference: 'POS-COUNTER',
          }),
        });
        if (payResp.ok) {
          const payData = await payResp.json();
          rental = payData.rental;
        }
      }

      resetEntirePos(periodType);
      await onRefreshAll();
      onRentalCreated(rental);
    } catch {
      setError('Network error while creating rental. Please try again.');
    } finally {
      setBusy(false);
    }
  };

  const guestDisplayName = `${firstName.trim()} ${lastName.trim()}`.trim();

  return (
    <div className="space-y-3">
      {/* Compact Mode Bar: Walk-In Check-In vs Incoming QR Queue */}
      <div className="flex flex-wrap items-center justify-between gap-2 bg-white border border-slate-200 rounded-xl px-3 py-2">
        <div className="flex items-center gap-1 p-1 bg-[#F5F7F6] rounded-lg">
          <button
            type="button"
            onClick={() => setPosMode('walkin')}
            className={`px-3 py-1.5 text-xs font-semibold rounded-md transition-colors whitespace-nowrap ${
              posMode === 'walkin' ? 'bg-[#159A9C] text-white shadow-xs' : 'text-[#263238] hover:text-[#123B50]'
            }`}
          >
            New Walk-In Rental
          </button>
          <button
            type="button"
            onClick={() => setPosMode('queue')}
            className={`px-3 py-1.5 text-xs font-semibold rounded-md transition-colors whitespace-nowrap flex items-center gap-1.5 ${
              posMode === 'queue' ? 'bg-[#159A9C] text-white shadow-xs' : 'text-[#263238] hover:text-[#123B50]'
            }`}
          >
            <QrCode className={`w-3.5 h-3.5 ${posMode === 'queue' ? 'text-[#F2C078]' : 'text-[#159A9C]'}`} />
            QR Check-Ins ({pendingRequests.length})
          </button>
        </div>

        {posMode === 'walkin' && (
          <div className="hidden sm:flex items-center gap-2 text-xs text-slate-500">
            <span>{availableBoards.length} boards ready</span>
            <span>·</span>
            <span>{customers.length} guests on file</span>
          </div>
        )}
      </div>

      {notice && (
        <div className="rounded-lg border border-[#16A34A]/30 bg-[#16A34A]/10 px-3 py-2 text-xs font-semibold text-[#16A34A] flex items-center justify-between gap-2">
          <span>{notice}</span>
          <button type="button" onClick={() => setPosMode('queue')} className="shrink-0 underline">
            Open QR Queue
          </button>
        </div>
      )}

      {posMode === 'queue' ? (
        <div className="space-y-2.5">
          {pendingRequests.length === 0 ? (
            <div className="py-12 text-center bg-white rounded-2xl border border-slate-200 text-xs text-slate-500">
              No pending QR guest check-ins right now.
            </div>
          ) : (
            pendingRequests.map((req) => (
              <div
                key={req.id}
                onClick={() => (onOpenRequest ? onOpenRequest(req) : onOpenApproveRequest(req))}
                className="rounded-xl border border-slate-200 bg-white p-4 flex flex-col sm:flex-row sm:items-center justify-between gap-3 cursor-pointer hover:border-[#159A9C]/60 transition-colors"
              >
                <div className="space-y-1">
                  <div className="flex flex-wrap items-center gap-2">
                    <span className="font-mono text-sm font-bold text-[#123B50]">{req.request_code}</span>
                    <span className="text-sm font-semibold text-[#263238]">{req.customer_name}</span>
                    {req.source === 'STAFF_COUNTER' ? (
                      <span className="rounded-full bg-[#123B50]/10 px-2 py-0.5 text-[10px] font-bold text-[#123B50]">
                        Counter{req.created_by_name ? ` · saved by ${req.created_by_name}` : ''}
                      </span>
                    ) : (
                      <span className="rounded-full bg-[#159A9C]/15 px-2 py-0.5 text-[10px] font-bold text-[#159A9C]">QR</span>
                    )}
                    <StatusLabel status={req.status} />
                  </div>
                  <p className="text-xs text-slate-600">
                    {req.customer_whatsapp} · {req.items.length ? req.items.map((i) => `${i.quantity}x ${i.category_name}`).join(', ') : 'Boards chosen at handover'} ·{' '}
                    {periodLabel(req.period_type)} ({req.currency})
                  </p>
                </div>
                <Button
                  size="sm"
                  onClick={(e) => {
                    e.stopPropagation();
                    if (onOpenRequest) onOpenRequest(req);
                    else onOpenApproveRequest(req);
                  }}
                >
                  Open Ticket
                </Button>
              </div>
            ))
          )}
        </div>
      ) : (
        <div className="grid grid-cols-1 xl:grid-cols-12 gap-4 items-start">
          {/* MAIN 3-STEP POS WIZARD CARD */}
          <div className="xl:col-span-8 rounded-2xl border border-slate-200 bg-white shadow-2xs overflow-visible">
            {/* Horizontal 3-Step Stepper Header */}
            <div className="px-4 sm:px-6 pt-5 pb-4 border-b border-slate-100">
              <div className="flex items-center w-full">
                {STEPS.map((s, idx) => {
                  const isActive = step === s.step;
                  const isDone = step > s.step;
                  return (
                    <React.Fragment key={s.step}>
                      <button
                        type="button"
                        onClick={() => goToStep(s.step)}
                        className="flex items-center gap-2 sm:gap-2.5 group shrink-0 focus:outline-none"
                      >
                        <span
                          className={`w-8 h-8 rounded-full flex items-center justify-center text-xs font-bold transition-colors ${
                            isActive
                              ? 'bg-[#0097B2] text-white shadow-xs'
                              : isDone
                              ? 'bg-[#159A9C] text-white'
                              : 'bg-[#EEF2F6] text-slate-500 group-hover:bg-slate-200'
                          }`}
                        >
                          {isDone ? <Check className="w-4 h-4 stroke-[2.5]" /> : s.step}
                        </span>
                        <span
                          className={`text-xs sm:text-sm font-semibold whitespace-nowrap transition-colors ${
                            isActive
                              ? 'text-[#123B50]'
                              : isDone
                              ? 'text-[#159A9C]'
                              : 'text-slate-400 group-hover:text-slate-600'
                          }`}
                        >
                          {s.label}
                        </span>
                      </button>
                      {idx < STEPS.length - 1 && (
                        <div
                          className={`flex-1 h-[1.5px] mx-3 sm:mx-5 transition-colors ${
                            step > s.step ? 'bg-[#159A9C]' : 'bg-slate-200'
                          }`}
                        />
                      )}
                    </React.Fragment>
                  );
                })}
              </div>
            </div>

            {/* STEP BODY */}
            <div className="p-4 sm:p-6 space-y-5">
              {/* STEP 1: CUSTOMER INFO (Matches QR Check-In Form + Highlighted Returning Customer Box) */}
              {step === 1 && (
                <div className="space-y-4">
                  {/* Dedicated Returning Customer Instant Fill Space */}
                  <div className="relative rounded-xl border border-dashed border-[#0097B2]/45 bg-[#E6F8FB]/60 p-4 space-y-2.5">
                    <div className="flex items-center justify-between gap-2">
                      <label htmlFor="pos-returning-search" className="text-sm font-bold text-[#007C91]">
                        Loyalty customer
                      </label>
                      {(selectedCustomer || returningMatch) && (
                        <button
                          type="button"
                          onClick={clearCustomerForm}
                          className="text-xs font-semibold text-[#123B50] hover:text-[#DC2626] underline"
                        >
                          Clear / New Guest
                        </button>
                      )}
                    </div>

                    <div className="relative">
                      <Search className="w-4 h-4 text-slate-400 absolute left-3.5 top-1/2 -translate-y-1/2 pointer-events-none" />
                      <input
                        id="pos-returning-search"
                        type="text"
                        placeholder="Type name, phone or passport to fill details instantly"
                        value={returningQuery}
                        onFocus={() => setLookupDropdownOpen(true)}
                        onBlur={() => setTimeout(() => setLookupDropdownOpen(false), 180)}
                        onChange={(e) => {
                          setReturningQuery(e.target.value);
                          setLookupDropdownOpen(true);
                        }}
                        className="w-full h-11 pl-10 pr-9 rounded-lg border border-slate-200 bg-white text-sm text-[#263238] placeholder:text-slate-400 focus:outline-none focus:ring-2 focus:ring-[#0097B2]/35 focus:border-[#0097B2]"
                      />
                      {returningQuery && (
                        <button
                          type="button"
                          onClick={() => setReturningQuery('')}
                          className="absolute right-2.5 top-1/2 -translate-y-1/2 p-1 text-slate-400 hover:text-slate-600"
                          aria-label="Clear search"
                        >
                          <X className="w-4 h-4" />
                        </button>
                      )}

                      {lookupDropdownOpen && returningQuery.trim().length > 0 && (
                        <div className="absolute left-0 right-0 top-[calc(100%+6px)] z-30 rounded-xl border border-slate-200 bg-white shadow-lg max-h-64 overflow-y-auto divide-y divide-slate-100">
                          {returningSearchResults.length === 0 ? (
                            <div className="px-4 py-3 text-xs text-slate-500">
                              No matching guest found — fill the new guest form below.
                            </div>
                          ) : (
                            returningSearchResults.map((c) => (
                              <button
                                key={c.id}
                                type="button"
                                onMouseDown={(e) => {
                                  e.preventDefault();
                                  applyReturningCustomer(c);
                                }}
                                className="w-full px-4 py-2.5 text-left hover:bg-[#E6F8FB]/60 transition-colors flex items-center justify-between gap-3"
                              >
                                <div className="min-w-0">
                                  <p className="text-sm font-bold text-[#123B50] truncate">{c.full_name}</p>
                                  <p className="text-[11px] text-slate-500 truncate">
                                    <span className="font-mono">{c.whatsapp_e164}</span>
                                    {c.passport_or_id ? ` · Passport: ${c.passport_or_id}` : ''}
                                    {c.hotel_or_stay ? ` · ${c.hotel_or_stay}` : ''}
                                  </p>
                                </div>
                                <div className="text-right shrink-0">
                                  <span className="text-[11px] font-bold text-[#159A9C] block">
                                    {c.current_tier_name || 'Wave Starter'}
                                  </span>
                                  <span className="text-[10px] text-slate-500">
                                    {c.discount_percent ?? 0}% off
                                    {c.id_photo_path ? ' · Bio ID saved' : ''}
                                  </span>
                                </div>
                              </button>
                            ))
                          )}
                        </div>
                      )}
                    </div>

                    {(selectedCustomer || returningMatch) && (
                      <div className="flex flex-wrap items-center gap-2 pt-0.5 text-xs text-[#123B50]">
                        <span className="inline-flex items-center gap-1.5 font-semibold text-[#007C91]">
                          <UserCheck className="w-3.5 h-3.5" />
                          Loaded: {selectedCustomer?.full_name || returningMatch?.full_name}
                        </span>
                        <span className="inline-flex items-center gap-1 text-[#159A9C] font-semibold">
                          <Sparkles className="w-3 h-3 text-[#F2C078]" />
                          {activeTierName} ({activeDiscountPct}% off)
                        </span>
                        {hasBioPhotoOnFile && (
                          <span className="inline-flex items-center gap-1 text-[#16A34A] font-semibold">
                            <CheckCircle2 className="w-3.5 h-3.5" />
                            Bio page on file
                          </span>
                        )}
                      </div>
                    )}
                  </div>

                  {/* Exact Same 8 Mandatory Fields as QR Guest Check-In */}
                  <div className="grid grid-cols-1 sm:grid-cols-2 gap-3.5">
                    <div>
                      <FieldLabel htmlFor="pos-first-name" required>
                        First Name
                      </FieldLabel>
                      <Input
                        id="pos-first-name"
                        placeholder="Alex"
                        value={firstName}
                        onChange={(e) => setFirstName(e.target.value)}
                      />
                    </div>
                    <div>
                      <FieldLabel htmlFor="pos-last-name" required>
                        Last Name
                      </FieldLabel>
                      <Input
                        id="pos-last-name"
                        placeholder="Fernando"
                        value={lastName}
                        onChange={(e) => setLastName(e.target.value)}
                      />
                    </div>
                  </div>

                  <div className="grid grid-cols-1 sm:grid-cols-2 gap-3.5">
                    <div>
                      <FieldLabel htmlFor="pos-nat" required>
                        Nationality
                      </FieldLabel>
                      <NationalityInput
                        id="pos-nat"
                        placeholder="Start typing nationality..."
                        value={nationality}
                        onChange={(val) => {
                          setNationality(val);
                          const dial = getDialCodeForNationality(val);
                          if (dial) setWhatsappCode(dial);
                        }}
                      />
                    </div>
                    <div>
                      <FieldLabel htmlFor="pos-email" required>
                        Email
                      </FieldLabel>
                      <Input
                        id="pos-email"
                        type="email"
                        placeholder="guest@example.com"
                        value={email}
                        onChange={(e) => setEmail(e.target.value)}
                      />
                    </div>
                  </div>

                  <div className="grid grid-cols-1 sm:grid-cols-2 gap-3.5">
                    <div>
                      <FieldLabel htmlFor="pos-wa" required>
                        WhatsApp Number
                      </FieldLabel>
                      <div className="flex items-center gap-2">
                        <Input
                          id="pos-wa-code"
                          aria-label="WhatsApp country code"
                          placeholder="+94"
                          value={whatsappCode}
                          onChange={(e) => {
                            const next = e.target.value.trim();
                            setWhatsappCode(next ? (next.startsWith('+') ? next : `+${next.replace(/\D/g, '')}`) : '');
                            if (selectedCustomer) setSelectedCustomer(null);
                          }}
                          onBlur={() => setWhatsappCode((prev) => normalizeCountryCode(prev) || '+94')}
                          className="w-20 shrink-0 font-mono text-center font-semibold text-[#123B50]"
                        />
                        <Input
                          id="pos-wa"
                          placeholder="77 123 4567"
                          value={whatsappLocal}
                          onChange={(e) => {
                            const val = e.target.value;
                            if (val.trim().startsWith('+')) {
                              const parsed = splitWhatsAppNumber(val, whatsappCode || '+94');
                              setWhatsappCode(parsed.code);
                              setWhatsappLocal(parsed.local);
                            } else {
                              setWhatsappLocal(val);
                            }
                            if (selectedCustomer) setSelectedCustomer(null);
                          }}
                          className="flex-1 font-mono"
                        />
                      </div>
                    </div>
                    <div>
                      <FieldLabel htmlFor="pos-hotel" required>
                        Hotel / Stay At
                      </FieldLabel>
                      <Input
                        id="pos-hotel"
                        placeholder="Hotel, villa, or guesthouse name"
                        value={hotelOrStay}
                        onChange={(e) => setHotelOrStay(e.target.value)}
                      />
                    </div>
                  </div>

                  <div className="grid grid-cols-1 sm:grid-cols-2 gap-3.5 items-start">
                    <div>
                      <FieldLabel htmlFor="pos-passport" required>
                        Passport Number
                      </FieldLabel>
                      <Input
                        id="pos-passport"
                        placeholder="Passport number"
                        value={passportOrId}
                        onChange={(e) => setPassportOrId(e.target.value)}
                      />
                    </div>
                    <div>
                      <FieldLabel htmlFor="pos-bio-photo" required={!hasBioPhotoOnFile}>
                        Passport Bio Page Image
                      </FieldLabel>
                      <div className="flex flex-wrap items-center gap-2.5">
                        <label
                          htmlFor="pos-bio-photo"
                          className="inline-flex min-h-[40px] items-center gap-2 rounded-lg border border-slate-200 bg-[#F5F7F6] px-3 py-2 text-xs font-semibold text-[#263238] hover:bg-slate-200/60 cursor-pointer"
                        >
                          <Camera className="w-4 h-4 text-[#159A9C] shrink-0" />
                          <span>{idPhotoPreview ? 'Replace Bio Page Photo' : 'Upload / Snap Bio Page'}</span>
                          <input
                            id="pos-bio-photo"
                            type="file"
                            accept="image/*"
                            capture="environment"
                            className="hidden"
                            onChange={handlePhotoUpload}
                          />
                        </label>
                        {idPhotoPreview && (
                          <div className="relative inline-flex items-center gap-1.5">
                            <img
                              src={idPhotoPreview}
                              alt="Passport bio page preview"
                              className="h-10 w-14 rounded border border-slate-200 object-cover"
                            />
                            <button
                              type="button"
                              onClick={() => setIdPhotoPreview('')}
                              className="inline-flex items-center justify-center h-6 w-6 rounded-full bg-slate-200 text-[#263238] hover:bg-[#DC2626] hover:text-white transition-colors"
                              aria-label="Remove passport bio page image"
                            >
                              <X className="w-3.5 h-3.5" />
                            </button>
                          </div>
                        )}
                      </div>
                      {!idPhotoPreview && hasBioPhotoOnFile && (
                        <p className="mt-1 text-[11px] font-semibold text-[#16A34A] flex items-center gap-1">
                          <CheckCircle2 className="w-3 h-3" />
                          Passport bio page on file (upload to replace)
                        </p>
                      )}
                    </div>
                  </div>
                </div>
              )}

              {/* STEP 2: SELECT SURFBOARD(S) */}
              {step === 2 && (
                <div className="space-y-4">
                  <div className="flex flex-col sm:flex-row sm:items-center justify-between gap-2.5">
                    <div>
                      <h2 className="text-sm font-bold text-[#123B50]">
                        Select Surfboard(s) for {guestDisplayName || 'Guest'}
                      </h2>
                      <p className="text-xs text-slate-500">
                        Tap one or more ready boards to add them to this rental.
                      </p>
                    </div>
                    <div className="relative w-full sm:w-64">
                      <Search className="w-4 h-4 text-slate-400 absolute left-3 top-1/2 -translate-y-1/2" />
                      <Input
                        placeholder="Scan or type board # (49)..."
                        value={boardQuery}
                        onChange={(e) => setBoardQuery(e.target.value)}
                        className="pl-9 h-9 text-xs"
                      />
                    </div>
                  </div>

                  {/* Selected Boards Strip */}
                  {cartBoards.length > 0 && (
                    <div className="rounded-xl border border-[#159A9C]/35 bg-[#E6F8FB]/50 p-3 flex flex-wrap items-center gap-2">
                      <span className="text-[11px] font-bold uppercase tracking-wide text-[#007C91] mr-1">
                        Selected ({cartBoards.length}):
                      </span>
                      {cartBoards.map((b) => (
                        <span
                          key={b.id}
                          className="inline-flex items-center gap-1.5 rounded-md border border-[#159A9C]/40 bg-white px-2.5 py-1 text-xs font-semibold text-[#123B50]"
                        >
                          <span className="font-mono font-extrabold">{b.board_number}</span>
                          <span className="text-slate-500 font-normal truncate max-w-[130px]">
                            {b.brand} {b.model}
                          </span>
                          <button
                            type="button"
                            onClick={() => toggleBoardInCart(b.id)}
                            className="text-slate-400 hover:text-[#DC2626]"
                            aria-label={`Remove ${b.board_number}`}
                          >
                            <X className="w-3.5 h-3.5" />
                          </button>
                        </span>
                      ))}
                    </div>
                  )}

                  {/* Category Filters */}
                  <div className="flex items-center gap-1.5 overflow-x-auto pb-1">
                    <button
                      type="button"
                      onClick={() => setCatFilter(0)}
                      className={`px-3 py-2 rounded-lg text-xs font-semibold border whitespace-nowrap transition-colors ${
                        catFilter === 0
                          ? 'bg-[#123B50] text-white border-[#123B50]'
                          : 'bg-white text-[#263238] border-slate-200 hover:bg-[#F5F7F6]'
                      }`}
                    >
                      All Categories ({availableBoards.length})
                    </button>
                    {categories.map((c) => (
                      <button
                        key={c.id}
                        type="button"
                        onClick={() => setCatFilter(c.id)}
                        className={`px-3 py-2 rounded-lg text-xs font-semibold border whitespace-nowrap transition-colors ${
                          catFilter === c.id
                            ? 'bg-[#159A9C] text-white border-[#159A9C]'
                            : 'bg-white text-[#263238] border-slate-200 hover:bg-[#F5F7F6]'
                        }`}
                      >
                        {c.name} ({c.available_count ?? 0})
                      </button>
                    ))}
                  </div>

                  {/* Tactile Numbered Board Grid */}
                  <div className="grid grid-cols-2 sm:grid-cols-3 md:grid-cols-4 gap-2.5 max-h-[50vh] overflow-y-auto pr-1">
                    {filteredBoards.map((b) => {
                      const selected = cartBoardIds.includes(b.id);
                      const cat = categories.find((c) => c.id === b.category_id);
                      const rate = cat?.rates?.find((r) => r.period_type === periodType) || cat?.rates?.[0];
                      const price = rate ? (currency === 'USD' ? rate.price_usd : rate.price_lkr) : 0;

                      return (
                        <button
                          key={b.id}
                          type="button"
                          onClick={() => toggleBoardInCart(b.id)}
                          className={`text-left rounded-xl border p-3 transition-all active:scale-[0.98] min-h-[96px] flex flex-col justify-between ${
                            selected
                              ? 'border-[#159A9C] bg-[#159A9C]/10 ring-2 ring-[#159A9C]/30'
                              : 'border-slate-200 bg-white hover:border-[#159A9C]/50 hover:bg-[#F5F7F6]'
                          }`}
                        >
                          <div className="flex items-center justify-between gap-1">
                            <span className="font-mono text-sm font-extrabold text-[#123B50] flex items-center gap-1.5">
                              <span className="w-2 h-2 rounded-full bg-[#16A34A]" />
                              {b.board_number}
                            </span>
                            {selected ? (
                              <CheckCircle2 className="w-4 h-4 text-[#159A9C] shrink-0" />
                            ) : (
                              <span className="text-[11px] font-mono text-slate-500">{b.length_ft}</span>
                            )}
                          </div>
                          <div className="mt-1">
                            <p className="text-xs font-semibold text-[#263238] truncate">
                              {b.brand} {b.model}
                            </p>
                            <p className="text-[11px] text-slate-500 truncate">{b.category_name}</p>
                          </div>
                          <div className="mt-2 pt-1.5 border-t border-slate-100 flex items-center justify-between text-[11px]">
                            <span className="text-slate-500">{b.volume_liters}L</span>
                            <span className="font-mono font-bold text-[#123B50] tabular-nums">
                              {formatMoney(price, currency)}
                              <AltAmount amount={price} currency={currency} exchangeRate={exchangeRate} className="text-right" />
                            </span>
                          </div>
                        </button>
                      );
                    })}
                    {filteredBoards.length === 0 && (
                      <div className="col-span-full py-12 text-center bg-[#F5F7F6] rounded-xl border border-slate-200 text-xs text-slate-500">
                        <Waves className="w-5 h-5 mx-auto mb-1 text-slate-300" />
                        No available surfboards match this filter.
                      </div>
                    )}
                  </div>
                </div>
              )}

              {/* STEP 3: SCHEDULE, RENTAL TYPE, PAYMENT METHOD & DEPOSIT */}
              {step === 3 && (
                <div className="space-y-5">
                  <div>
                    <h2 className="text-sm font-bold text-[#123B50] flex items-center gap-1.5">
                      <CalendarClock className="w-4 h-4 text-[#159A9C]" />
                      Rental Schedule &amp; Payment
                    </h2>
                    <p className="text-xs text-slate-500">
                      Choose rental type, pickup/return schedule, deposit, and payment method.
                    </p>
                  </div>

                  {/* Rental Type & Currency / Units */}
                  <div className="grid grid-cols-1 sm:grid-cols-2 gap-4">
                    <div>
                      <FieldLabel required>Rental Type</FieldLabel>
                      <div className="grid grid-cols-4 gap-1.5 bg-[#F5F7F6] border border-slate-200 p-1 rounded-xl">
                        {PERIOD_TYPES.map((pt) => (
                          <button
                            key={pt}
                            type="button"
                            onClick={() => {
                              setPeriodType(pt);
                              syncReturnFromPeriod(pt, durationUnits, pickupTime);
                            }}
                            className={`py-2.5 text-xs font-bold rounded-lg transition-colors ${
                              periodType === pt
                                ? 'bg-[#0097B2] text-white shadow-xs'
                                : 'text-[#263238] hover:bg-white'
                            }`}
                          >
                            {PERIOD_LABELS[pt]}
                          </button>
                        ))}
                      </div>
                    </div>

                    <div className="grid grid-cols-2 gap-2.5">
                      <div>
                        <FieldLabel>Currency</FieldLabel>
                        <div className="flex bg-[#F5F7F6] border border-slate-200 p-1 rounded-xl">
                          {(['USD', 'LKR'] as Currency[]).map((cur) => (
                            <button
                              key={cur}
                              type="button"
                              onClick={() => switchCurrency(cur)}
                              className={`flex-1 py-2.5 text-xs font-bold rounded-lg transition-colors ${
                                currency === cur ? 'bg-[#123B50] text-white shadow-xs' : 'text-[#263238] hover:bg-white'
                              }`}
                            >
                              {cur}
                            </button>
                          ))}
                        </div>
                      </div>
                      <div>
                        <FieldLabel htmlFor="pos-units">Duration Units</FieldLabel>
                        <Input
                          id="pos-units"
                          type="number"
                          min={1}
                          max={30}
                          value={durationUnits}
                          onChange={(e) => {
                            const nextUnits = Math.max(1, Number(e.target.value));
                            setDurationUnits(nextUnits);
                            syncReturnFromPeriod(periodType, nextUnits, pickupTime);
                          }}
                          className="h-[46px] text-sm font-mono font-bold text-center text-[#123B50]"
                        />
                      </div>
                    </div>
                  </div>

                  {/* Pickup & Return Dates */}
                  <div className="grid grid-cols-1 sm:grid-cols-2 gap-3.5">
                    <div>
                      <FieldLabel htmlFor="pos-pickup" required>
                        Pickup Date &amp; Time
                      </FieldLabel>
                      <Input
                        id="pos-pickup"
                        type="datetime-local"
                        value={pickupTime}
                        onChange={(e) => {
                          const nextPickup = e.target.value;
                          setPickupTime(nextPickup);
                          syncReturnFromPeriod(periodType, durationUnits, nextPickup);
                        }}
                      />
                    </div>
                    <div>
                      <FieldLabel htmlFor="pos-return" required>
                        Expected Return Date &amp; Time
                      </FieldLabel>
                      <Input
                        id="pos-return"
                        type="datetime-local"
                        value={returnTime}
                        onChange={(e) => {
                          const nextReturn = e.target.value;
                          setReturnTime(nextReturn);
                          setDurationUnits(computeUnitsFromWindow(periodType, pickupTime, nextReturn, durationUnits));
                        }}
                      />
                    </div>
                  </div>

                  {/* Payment Timing, Method & Security Deposit */}
                  <div className="rounded-xl border border-slate-200 bg-[#F5F7F6]/70 p-4 space-y-4">
                    <div>
                      <FieldLabel required>Payment Timing</FieldLabel>
                      <div className="grid grid-cols-2 gap-2">
                        <button
                          type="button"
                          onClick={() => setCollectPaymentNow(true)}
                          className={`py-2.5 px-3 rounded-lg border text-xs font-bold transition-colors flex items-center justify-center gap-1.5 ${
                            collectPaymentNow
                              ? 'border-[#159A9C] bg-[#159A9C] text-white shadow-xs'
                              : 'border-slate-200 bg-white text-[#263238] hover:border-[#159A9C]/50'
                          }`}
                        >
                          <CreditCard className="w-3.5 h-3.5" />
                          Pay Now
                        </button>
                        <button
                          type="button"
                          onClick={() => setCollectPaymentNow(false)}
                          className={`py-2.5 px-3 rounded-lg border text-xs font-bold transition-colors flex items-center justify-center gap-1.5 ${
                            !collectPaymentNow
                              ? 'border-[#D97706] bg-[#FEF3C7] text-[#92400E] shadow-xs'
                              : 'border-slate-200 bg-white text-[#263238] hover:border-[#D97706]/50'
                          }`}
                        >
                          <Clock className="w-3.5 h-3.5" />
                          Pay at Return
                        </button>
                      </div>
                      {!collectPaymentNow && (
                        <div className="mt-2.5 rounded-lg border border-[#D97706]/35 bg-[#FEF3C7]/70 px-3 py-2 text-[11px] font-semibold text-[#92400E] flex items-start gap-2">
                          <Clock className="w-3.5 h-3.5 shrink-0 mt-0.5 text-[#D97706]" />
                          <span>
                            Reminder enabled: Staff will be prompted to collect{' '}
                            <span className="font-mono font-bold">{formatMoney(ticketTotals.total, currency)}</span> when the board comes back.
                          </span>
                        </div>
                      )}
                    </div>

                    {(collectPaymentNow || collectDeposit) && (
                      <div className="pt-2 border-t border-slate-200/80">
                        <FieldLabel required>
                          {collectPaymentNow ? 'Payment Method' : 'Deposit Method'}
                        </FieldLabel>
                        <div className="grid grid-cols-3 gap-2">
                          {(
                            [
                              ['CASH', 'Cash'],
                              ['CARD', 'Card POS'],
                              ['BANK_TRANSFER', 'Bank Transfer'],
                            ] as [PaymentMethod, string][]
                          ).map(([method, label]) => (
                            <button
                              key={method}
                              type="button"
                              onClick={() => setPaymentMethod(method)}
                              className={`py-2.5 px-3 rounded-lg border text-xs font-bold transition-colors ${
                                paymentMethod === method
                                  ? 'border-[#159A9C] bg-[#159A9C] text-white shadow-xs'
                                  : 'border-slate-200 bg-white text-[#263238] hover:border-[#159A9C]/50'
                              }`}
                            >
                              {label}
                            </button>
                          ))}
                        </div>
                      </div>
                    )}

                    <div className="pt-2 border-t border-slate-200/80 space-y-2">
                      <label className="flex items-center gap-2 text-xs font-bold text-[#123B50] cursor-pointer">
                        <input
                          type="checkbox"
                          checked={collectDeposit}
                          onChange={(e) => setCollectDeposit(e.target.checked)}
                          className="h-4 w-4 rounded border-slate-300 accent-[#159A9C]"
                        />
                        Hold Security Deposit
                      </label>
                      {collectDeposit && (
                        <MoneyPairInput
                          min={0}
                          placeholder={`Default: ${ticketTotals.suggestedDeposit}`}
                          pairPlaceholder={
                            currency === 'USD'
                              ? usdToLkr(String(ticketTotals.suggestedDeposit), exchangeRate)
                              : lkrToUsd(String(ticketTotals.suggestedDeposit), exchangeRate)
                          }
                          value={customDeposit}
                          onChange={setCustomDeposit}
                          currency={currency}
                          exchangeRate={exchangeRate}
                          className="bg-white font-mono font-bold text-[#123B50]"
                        />
                      )}
                    </div>
                  </div>

                  {/* Notes & Terms */}
                  <Textarea
                    placeholder="Optional counter note (fin setup, leash, skill level, special request)..."
                    value={notes}
                    onChange={(e) => setNotes(e.target.value)}
                    className="min-h-[68px]"
                  />

                  <div className="space-y-2 text-xs text-[#263238]">
                    <label className="flex items-start gap-2 cursor-pointer">
                      <input
                        type="checkbox"
                        checked={termsAccepted}
                        onChange={(e) => setTermsAccepted(e.target.checked)}
                        className="mt-0.5 h-4 w-4 rounded border-slate-300 accent-[#159A9C]"
                      />
                      <span>
                        Guest accepted the{' '}
                        <button
                          type="button"
                          onClick={() => setShowTermsModal(true)}
                          className="font-semibold text-[#159A9C] underline"
                        >
                          Rental Terms &amp; Damage Policy
                        </button>
                      </span>
                    </label>
                    <label className="flex items-start gap-2 cursor-pointer">
                      <input
                        type="checkbox"
                        checked={privacyConsent}
                        onChange={(e) => setPrivacyConsent(e.target.checked)}
                        className="mt-0.5 h-4 w-4 rounded border-slate-300 accent-[#159A9C]"
                      />
                      <span>Guest consented to storing check-in &amp; WhatsApp details for rental safety and invoicing.</span>
                    </label>
                    <label className="flex items-start gap-2 cursor-pointer">
                      <input
                        type="checkbox"
                        checked={whatsappOptIn}
                        onChange={(e) => setWhatsappOptIn(e.target.checked)}
                        className="mt-0.5 h-4 w-4 rounded border-slate-300 accent-[#16A34A]"
                      />
                      <span>Guest agreed to receive their invoice and rental updates on WhatsApp (optional).</span>
                    </label>
                  </div>
                </div>
              )}

              {error && (
                <div className="rounded-lg border border-[#DC2626]/30 bg-[#DC2626]/10 px-3 py-2 text-xs font-semibold text-[#DC2626]">
                  {error}
                </div>
              )}

              {/* Stepper Footer Navigation */}
              <div className="flex flex-wrap items-center justify-between gap-2 pt-4 border-t border-slate-100">
                {step > 1 ? (
                  <Button
                    type="button"
                    variant="outline"
                    onClick={() => {
                      setError('');
                      setStep((prev) => (prev === 3 ? 2 : 1));
                    }}
                    disabled={busy}
                  >
                    <ArrowLeft className="w-4 h-4" />
                    Back to {step === 3 ? 'Boards' : 'Customer Info'}
                  </Button>
                ) : (
                  <span className="text-xs text-slate-400">Step 1 of 3 · All fields required</span>
                )}

                {step === 1 && (
                  <Button
                    type="button"
                    size="lg"
                    variant="outline"
                    onClick={handleSaveToQueue}
                    disabled={busy}
                    title="Register the customer and add them to the QR Queue; another staff member picks and hands over the boards"
                  >
                    <QrCode className="w-4 h-4" />
                    {busy ? 'Saving...' : 'Save'}
                  </Button>
                )}

                {step === 1 && (
                  <Button type="button" size="lg" onClick={() => goToStep(2)}>
                    Next: Select Board
                    <ArrowRight className="w-4 h-4" />
                  </Button>
                )}

                {step === 2 && (
                  <Button type="button" size="lg" onClick={() => goToStep(3)} disabled={cartBoards.length === 0}>
                    Next: Schedule &amp; Payment ({cartBoards.length})
                    <ArrowRight className="w-4 h-4" />
                  </Button>
                )}

                {step === 3 && (
                  <Button type="button" size="lg" onClick={handleCompleteCheckout} disabled={busy || cartBoards.length === 0}>
                    <CreditCard className="w-4 h-4" />
                    {busy ? 'Creating Rental...' : 'Complete & Open Handover'}
                  </Button>
                )}
              </div>
            </div>
          </div>

          {/* RIGHT LIVE SUMMARY PANEL */}
          <div className="xl:col-span-4 rounded-2xl border border-slate-200 bg-white shadow-2xs overflow-hidden xl:sticky xl:top-4">
            <div className="px-4 py-3 bg-[#123B50] text-white flex items-center justify-between">
              <h3 className="text-sm font-bold">Rental Summary</h3>
              <span className="text-[11px] font-mono font-semibold text-[#F2C078]">
                {periodLabel(periodType)} · {currency}
              </span>
            </div>

            <div className="p-4 space-y-4 text-xs">
              {/* Guest Summary */}
              <div className="space-y-1">
                <div className="flex items-center justify-between">
                  <span className="text-[11px] font-bold uppercase tracking-wide text-slate-400">Guest</span>
                  {step !== 1 && (
                    <button
                      type="button"
                      onClick={() => setStep(1)}
                      className="text-[11px] font-semibold text-[#159A9C] hover:underline"
                    >
                      Edit
                    </button>
                  )}
                </div>
                {guestDisplayName ? (
                  <div className="rounded-lg border border-slate-200 bg-[#F5F7F6] p-2.5 space-y-1">
                    <div className="flex items-center justify-between gap-2">
                      <p className="font-bold text-[#123B50] truncate">{guestDisplayName}</p>
                      <span className="text-[11px] font-semibold text-[#159A9C] shrink-0">
                        {activeDiscountPct > 0 ? `${activeDiscountPct}% off` : activeTierName}
                      </span>
                    </div>
                    {whatsapp && <p className="font-mono text-[11px] text-slate-600">{whatsapp}</p>}
                    {(hotelOrStay || passportOrId) && (
                      <div className="flex flex-wrap items-center gap-x-3 gap-y-0.5 text-[11px] text-slate-500 pt-0.5">
                        {hotelOrStay && (
                          <span className="inline-flex items-center gap-1 truncate max-w-full">
                            <Building2 className="w-3 h-3 shrink-0" />
                            {hotelOrStay}
                          </span>
                        )}
                        {passportOrId && (
                          <span className="inline-flex items-center gap-1 font-mono">
                            <FileText className="w-3 h-3 shrink-0" />
                            {passportOrId}
                          </span>
                        )}
                      </div>
                    )}
                  </div>
                ) : (
                  <p className="text-slate-400 italic">Fill customer info or pick a returning guest.</p>
                )}
              </div>

              {/* Boards Summary */}
              <div className="space-y-1.5">
                <div className="flex items-center justify-between">
                  <span className="text-[11px] font-bold uppercase tracking-wide text-slate-400">
                    Boards ({cartBoards.length})
                  </span>
                  <button
                    type="button"
                    onClick={() => goToStep(2)}
                    className="inline-flex items-center gap-0.5 text-[11px] font-semibold text-[#159A9C] hover:underline"
                  >
                    <Plus className="w-3 h-3" />
                    {cartBoards.length > 0 ? 'Add / Edit' : 'Select'}
                  </button>
                </div>
                {cartBoards.length === 0 ? (
                  <p className="text-slate-400 italic">No boards selected yet.</p>
                ) : (
                  <div className="divide-y divide-slate-100 rounded-lg border border-slate-200 bg-[#F5F7F6]/60">
                    {cartBoards.map((b) => (
                      <div key={b.id} className="px-2.5 py-2 flex items-center justify-between gap-2">
                        <div className="min-w-0">
                          <span className="font-mono font-extrabold text-[#123B50]">{b.board_number}</span>
                          <span className="ml-1.5 text-slate-600 truncate">
                            {b.brand} {b.model}
                          </span>
                        </div>
                        <div className="flex items-center gap-1.5 shrink-0">
                          <span className="font-mono font-bold text-[#123B50] tabular-nums">
                            {formatMoney(ticketTotals.itemPrices[b.id] ?? 0, currency)}
                          </span>
                          <button
                            type="button"
                            onClick={() => toggleBoardInCart(b.id)}
                            className="text-slate-400 hover:text-[#DC2626] p-0.5"
                            aria-label={`Remove ${b.board_number}`}
                          >
                            <Trash2 className="w-3.5 h-3.5" />
                          </button>
                        </div>
                      </div>
                    ))}
                  </div>
                )}
              </div>

              {/* Schedule Summary */}
              <div className="space-y-1 pt-2 border-t border-slate-100 text-[11px] text-slate-600">
                <div className="flex items-center justify-between">
                  <span className="font-bold uppercase tracking-wide text-slate-400">Schedule</span>
                  {step !== 3 && (
                    <button
                      type="button"
                      onClick={() => goToStep(3)}
                      className="font-semibold text-[#159A9C] hover:underline"
                    >
                      Edit
                    </button>
                  )}
                </div>
                <p>
                  <span className="font-semibold text-[#123B50]">Out:</span> {formatDateTime(pickupTime)}
                </p>
                <p>
                  <span className="font-semibold text-[#123B50]">Back:</span> {formatDateTime(returnTime)} ({effectiveUnits} unit
                  {effectiveUnits === 1 ? '' : 's'})
                </p>
                <p>
                  <span className="font-semibold text-[#123B50]">Payment:</span>{' '}
                  {collectPaymentNow ? (
                    `${paymentMethod.replace('_', ' ')} · Pay upfront`
                  ) : (
                    <span className="font-bold text-[#B45309]">Pay at return (reminder set)</span>
                  )}
                </p>
              </div>

              {/* Totals */}
              <div className="space-y-1.5 pt-3 border-t border-slate-200">
                <div className="flex justify-between text-slate-600 font-medium">
                  <span>Subtotal</span>
                  <span className="font-mono tabular-nums text-[#263238]">
                    {formatMoney(ticketTotals.subtotal, currency)}
                    <AltAmount amount={ticketTotals.subtotal} currency={currency} exchangeRate={exchangeRate} />
                  </span>
                </div>
                {ticketTotals.discountAmt > 0 && (
                  <div className="flex justify-between text-[#159A9C] font-semibold">
                    <span>Loyalty ({ticketTotals.discountPct}%)</span>
                    <span className="font-mono tabular-nums text-right">
                      - {formatMoney(ticketTotals.discountAmt, currency)}
                      <AltAmount amount={ticketTotals.discountAmt} currency={currency} exchangeRate={exchangeRate} />
                    </span>
                  </div>
                )}
                {collectDeposit && (
                  <div className="flex justify-between text-slate-600 font-medium">
                    <span>Refundable Deposit</span>
                    <span className="font-mono tabular-nums text-[#263238]">
                      {formatMoney(ticketTotals.deposit, currency)}
                      <AltAmount amount={ticketTotals.deposit} currency={currency} exchangeRate={exchangeRate} />
                    </span>
                  </div>
                )}
              </div>

              <div className="flex items-center justify-between rounded-lg bg-[#123B50] px-3.5 py-2.5 text-white">
                <span className="text-xs font-bold uppercase tracking-wide text-slate-200">Rental Total</span>
                <span className="text-lg font-extrabold font-mono text-[#F2C078] tabular-nums">
                  {formatMoney(ticketTotals.total, currency)}
                  <AltAmount amount={ticketTotals.total} currency={currency} exchangeRate={exchangeRate} className="text-[11px] text-slate-300 text-right" />
                </span>
              </div>

              {step === 3 && (
                <Button
                  size="lg"
                  className="w-full"
                  onClick={handleCompleteCheckout}
                  disabled={busy || cartBoards.length === 0}
                >
                  <CreditCard className="w-4 h-4" />
                  {busy ? 'Creating Rental...' : 'Complete & Open Handover'}
                </Button>
              )}
            </div>
          </div>
        </div>
      )}

      {showTermsModal && (
        <Modal
          open={showTermsModal}
          onClose={() => setShowTermsModal(false)}
          title={`Rental Terms & Conditions (v${shopTerms.version})`}
          maxWidthClass="max-w-lg"
        >
          <div className="space-y-4">
            <pre className="whitespace-pre-wrap text-xs text-[#263238] font-sans leading-relaxed bg-[#F5F7F6] p-4 rounded-lg border border-slate-200 max-h-72 overflow-y-auto">
              {shopTerms.text || 'Standard surfboard rental terms & damage responsibility apply.'}
            </pre>
            <div className="flex justify-end gap-2">
              <Button variant="outline" onClick={() => setShowTermsModal(false)}>
                Close
              </Button>
              <Button
                onClick={() => {
                  setTermsAccepted(true);
                  setShowTermsModal(false);
                }}
              >
                Accept Terms
              </Button>
            </div>
          </div>
        </Modal>
      )}
    </div>
  );
};
