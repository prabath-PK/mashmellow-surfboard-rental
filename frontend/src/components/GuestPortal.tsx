import React, { useEffect, useMemo, useState } from 'react';
import {
  Camera,
  CheckCircle2,
  ClipboardCheck,
  FileText,
  QrCode,
  ShieldCheck,
  Sparkles,
  Waves,
  X,
} from 'lucide-react';
import type { Currency, PeriodType, RentalDetail, SurfboardCategory } from '@mashmellow/shared';
import { PERIOD_LABELS, PERIOD_TYPES } from '@mashmellow/shared';
import { AltAmount } from './ui/AltAmount.tsx';
import { fileToCompressedDataUrl, formatDateTime, formatMoney } from '../lib/utils.ts';
import { Button, Card, FieldLabel, Input, Select, StatusLabel, Textarea } from './ui/primitives.tsx';
import { PWAInstallButton } from './PWAInstallButton.tsx';
import { SignaturePad } from './SignaturePad.tsx';
import { applyThemeConfig } from '../lib/theme.ts';
import { NationalityInput } from './NationalityInput.tsx';
import {
  combineWhatsAppNumber,
  getDialCodeForNationality,
  normalizeCountryCode,
  splitWhatsAppNumber,
} from '../lib/countries.ts';

interface GuestPortalProps {
  initialToken: string;
  onOpenStaffLogin: () => void;
  isStaffAuthenticated: boolean;
}

interface ShopProfile {
  shop_name: string;
  location_name: string;
  phone_whatsapp: string;
  default_currency: Currency;
  default_country_code: string;
  terms_version: string;
  terms_text: string;
}

type KioskTab = 'checkin' | 'pass' | 'rates';

export const GuestPortal: React.FC<GuestPortalProps> = ({
  initialToken,
  onOpenStaffLogin,
  isStaffAuthenticated,
}) => {
  const [kioskTab, setKioskTab] = useState<KioskTab>(initialToken ? 'pass' : 'checkin');
  const [shop, setShop] = useState<ShopProfile | null>(null);
  const [categories, setCategories] = useState<SurfboardCategory[]>([]);
  const [exchangeRate, setExchangeRate] = useState<number>(300);
  const [loyaltyTiers, setLoyaltyTiers] = useState<Array<{ name: string; min_usd: number; discount_percent: number }>>([]);
  const [currency, setCurrency] = useState<Currency>('USD');
  const altCurrency: Currency = currency === 'USD' ? 'LKR' : 'USD';
  const [periodType, setPeriodType] = useState<PeriodType>('DAILY');

  // Guest Check-In Form State
  const [whatsappCode, setWhatsappCode] = useState('+94');
  const [whatsappLocal, setWhatsappLocal] = useState('');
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
  const [email, setEmail] = useState('');
  const [nationality, setNationality] = useState('');
  const [hotelOrStay, setHotelOrStay] = useState('');
  const [passportOrId, setPassportOrId] = useState('');
  const [idPhotoPreview, setIdPhotoPreview] = useState('');
  const whatsapp = combineWhatsAppNumber(whatsappCode, whatsappLocal);
  const [startTime, setStartTime] = useState(() => {
    const d = new Date();
    d.setMinutes(0, 0, 0);
    return d.toISOString().slice(0, 16);
  });
  const [endTime, setEndTime] = useState(() => {
    const d = new Date(Date.now() + 24 * 3600 * 1000);
    d.setMinutes(0, 0, 0);
    return d.toISOString().slice(0, 16);
  });
  const [selectedQuantities, setSelectedQuantities] = useState<Record<number, number>>({});
  const [notes, setNotes] = useState('');
  const [termsAccepted, setTermsAccepted] = useState(false);
  const [privacyConsent, setPrivacyConsent] = useState(false);
  const [whatsappOptIn, setWhatsappOptIn] = useState(false);
  const [submitting, setSubmitting] = useState(false);
  const [submitError, setSubmitError] = useState('');
  const [submittedRequest, setSubmittedRequest] = useState<{ requestCode: string; whatsappE164: string } | null>(null);
  const [showTermsModal, setShowTermsModal] = useState(false);

  // Guest Pass / Inspection / Invoice Lookup State
  const [passToken, setPassToken] = useState(initialToken);
  const [rentalPass, setRentalPass] = useState<RentalDetail | null>(null);
  const [passError, setPassError] = useState('');
  const [loadingPass, setLoadingPass] = useState(false);
  const [ackName, setAckName] = useState('');
  const [signatureData, setSignatureData] = useState('');
  const [ackBusy, setAckBusy] = useState(false);
  const [ackMessage, setAckMessage] = useState('');

  useEffect(() => {
    fetch('/api/public/catalog')
      .then((r) => r.json())
      .then((data) => {
        setShop(data.shop);
        if (data.theme) applyThemeConfig(data.theme);
        setCategories(data.categories || []);
        setExchangeRate(data.exchangeRate || 300);
        setLoyaltyTiers(data.loyaltyTiers || []);
        if (data.shop?.default_currency === 'LKR') setCurrency('LKR');
        if (data.categories?.length > 0) {
          setSelectedQuantities({ [data.categories[0].id]: 1 });
        }
      });
  }, []);

  useEffect(() => {
    if (initialToken) {
      setKioskTab('pass');
      loadGuestPass(initialToken);
    }
  }, [initialToken]);

  const loadGuestPass = async (tokenValue: string) => {
    const clean = tokenValue.trim();
    if (!clean) return;
    setLoadingPass(true);
    setPassError('');
    try {
      const resp = await fetch(`/api/public/rentals/${encodeURIComponent(clean)}`);
      const data = await resp.json();
      if (!resp.ok) {
        setRentalPass(null);
        setPassError(data.error || 'Rental pass not found.');
      } else {
        setRentalPass(data.rental);
        setAckName(data.rental.customer.full_name);
      }
    } catch {
      setPassError('Could not load rental pass.');
    } finally {
      setLoadingPass(false);
    }
  };

  useEffect(() => {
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
          if (!firstName && data.customer.first_name) setFirstName(data.customer.first_name);
          if (!lastName && data.customer.last_name) setLastName(data.customer.last_name);
          if (!email && data.customer.email) setEmail(data.customer.email);
          if (!nationality && data.customer.nationality) {
            setNationality(data.customer.nationality);
            const dial = getDialCodeForNationality(data.customer.nationality);
            if (dial) setWhatsappCode(dial);
          }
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
  }, [whatsapp]);

  const estimatedQuote = useMemo(() => {
    const startMs = new Date(startTime).getTime();
    const endMs = new Date(endTime).getTime();
    const diffHours = Math.max(1, (endMs - startMs) / (1000 * 60 * 60));
    const discountPct = returningMatch?.discount_percent ?? 0;

    // Worked out in both currencies from the saved prices, so the second
    // figure is exactly what the guest would pay in that currency.
    const quoteIn = (cur: Currency) => {
      let subtotal = 0;
      let deposit = 0;
      let boardCount = 0;
      for (const cat of categories) {
        const qty = selectedQuantities[cat.id] ?? 0;
        if (qty <= 0) continue;
        boardCount += qty;
        deposit += qty * (cur === 'USD' ? cat.default_deposit_usd : cat.default_deposit_lkr);
        const rate = cat.rates?.find((r) => r.period_type === periodType) || cat.rates?.[0];
        if (!rate) continue;
        const base = cur === 'USD' ? rate.price_usd : rate.price_lkr;
        let units = 1;
        if (periodType === 'HOURLY') units = Math.max(1, Math.ceil(diffHours));
        else if (periodType === 'DAILY') units = Math.max(1, Math.ceil(diffHours / 24));
        else if (periodType === 'WEEKLY') units = Math.max(1, Math.ceil(diffHours / 168));
        else units = Math.max(1, Math.ceil(diffHours / Math.max(1, rate.duration_hours)));
        subtotal += qty * base * units;
      }
      const discountAmt = Number(((subtotal * discountPct) / 100).toFixed(2));
      return { boardCount, subtotal, discountAmt, total: Math.max(0, subtotal - discountAmt), deposit };
    };

    const main = quoteIn(currency);
    const alt = quoteIn(currency === 'USD' ? 'LKR' : 'USD');
    return { ...main, discountPct, alt };
  }, [categories, selectedQuantities, periodType, currency, startTime, endTime, returningMatch]);

  const handlePhotoUpload = async (e: React.ChangeEvent<HTMLInputElement>) => {
    const file = e.target.files?.[0];
    if (!file) return;
    try {
      const compressed = await fileToCompressedDataUrl(file, 1200, 0.8);
      setIdPhotoPreview(compressed);
    } catch {
      setSubmitError('Could not process selected photo.');
    }
  };

  const handleSubmitRequest = async (e: React.FormEvent) => {
    e.preventDefault();
    setSubmitError('');
    const items = Object.entries(selectedQuantities)
      .filter(([, qty]) => qty > 0)
      .map(([catId, quantity]) => ({ category_id: Number(catId), quantity }));

    if (!firstName.trim() || !lastName.trim()) {
      setSubmitError('Please enter both your first name and last name.');
      return;
    }
    if (!email.trim()) {
      setSubmitError('Please enter your email address.');
      return;
    }
    if (!nationality.trim()) {
      setSubmitError('Please enter your nationality.');
      return;
    }
    if (!hotelOrStay.trim()) {
      setSubmitError('Please enter your hotel or where you are staying.');
      return;
    }
    if (!passportOrId.trim()) {
      setSubmitError('Please enter your passport number.');
      return;
    }
    if (!idPhotoPreview && !returningMatch?.has_id_photo) {
      setSubmitError('Please upload or take a photo of your passport bio page.');
      return;
    }
    if (items.length === 0) {
      setSubmitError('Select at least one surfboard category.');
      return;
    }
    if (!termsAccepted || !privacyConsent) {
      setSubmitError('Please accept the rental terms and privacy consent.');
      return;
    }

    const combinedName = `${firstName.trim()} ${lastName.trim()}`.trim();
    setSubmitting(true);
    try {
      const resp = await fetch('/api/public/requests', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          first_name: firstName.trim(),
          last_name: lastName.trim(),
          full_name: combinedName,
          whatsapp,
          email: email.trim(),
          nationality: nationality.trim(),
          hotel_or_stay: hotelOrStay.trim(),
          passport_or_id: passportOrId.trim(),
          id_photo_data_url: idPhotoPreview,
          privacy_consent: privacyConsent,
          whatsapp_opt_in: whatsappOptIn,
          terms_accepted: termsAccepted,
          period_type: periodType,
          currency,
          requested_start: new Date(startTime).toISOString(),
          requested_end: new Date(endTime).toISOString(),
          notes,
          items,
        }),
      });
      const data = await resp.json();
      if (!resp.ok) setSubmitError(data.error || 'Could not submit request.');
      else setSubmittedRequest({ requestCode: data.requestCode, whatsappE164: data.whatsappE164 });
    } catch {
      setSubmitError('Network error while submitting request.');
    } finally {
      setSubmitting(false);
    }
  };

  const handleGuestConfirmHandover = async () => {
    if (!rentalPass) return;
    setAckBusy(true);
    setAckMessage('');
    try {
      const resp = await fetch(`/api/public/rentals/${encodeURIComponent(rentalPass.guest_access_token)}/confirm-handover`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ guestAckName: ackName, signatureData }),
      });
      const data = await resp.json();
      if (!resp.ok) setAckMessage(data.error || 'Confirmation failed.');
      else {
        setRentalPass(data.rental);
        setAckMessage('Handover condition digitally confirmed.');
      }
    } finally {
      setAckBusy(false);
    }
  };

  const handleGuestAcknowledgeReturn = async () => {
    if (!rentalPass) return;
    setAckBusy(true);
    setAckMessage('');
    try {
      const resp = await fetch(`/api/public/rentals/${encodeURIComponent(rentalPass.guest_access_token)}/acknowledge-return`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ guestAckName: ackName, signatureData }),
      });
      const data = await resp.json();
      if (!resp.ok) setAckMessage(data.error || 'Acknowledgement failed.');
      else {
        setRentalPass(data.rental);
        setAckMessage('Return inspection acknowledged.');
      }
    } finally {
      setAckBusy(false);
    }
  };

  const pendingHandover = rentalPass?.items.some((it) =>
    it.inspections.some((ins) => ins.inspection_type === 'HANDOVER' && ins.staff_confirmed_at && !ins.guest_confirmed_at),
  );
  const pendingReturn = rentalPass?.items.some((it) =>
    it.inspections.some((ins) => ins.inspection_type === 'RETURN' && !ins.guest_confirmed_at),
  );

  return (
    <div className="min-h-[100dvh] bg-[#F5F7F6] text-[#263238] flex flex-col">
      {/* Compact App Top Bar */}
      <header className="sticky top-0 z-30 border-b border-[#0E2E3F] bg-[#123B50] text-white pt-safe">
        <div className="h-14 px-3 sm:px-4 flex items-center justify-between gap-2">
          <div className="flex items-center gap-2.5 min-w-0">
            <span className="h-2.5 w-2.5 rounded-full bg-[#F2C078] shrink-0" aria-hidden="true" />
            <span className="text-base font-extrabold tracking-tight text-white truncate">
              Mashmellow Kiosk
            </span>
            <span className="hidden md:inline text-xs text-slate-300 truncate">
              {shop?.location_name || 'Guest Check-In & Pass'}
            </span>
          </div>

          <div className="hidden sm:flex items-center gap-1 p-1 bg-[#0E2E3F] rounded-lg">
            {(
              [
                ['checkin', 'QR Check-In'],
                ['pass', 'My Pass'],
                ['rates', 'Rates'],
              ] as [KioskTab, string][]
            ).map(([k, label]) => (
              <button
                key={k}
                type="button"
                onClick={() => setKioskTab(k)}
                className={`px-3 py-1.5 text-xs font-semibold rounded-md transition-colors whitespace-nowrap ${
                  kioskTab === k ? 'bg-[#159A9C] text-white shadow-xs' : 'text-slate-200 hover:text-white'
                }`}
              >
                {label}
              </button>
            ))}
          </div>

          <div className="flex items-center gap-1.5 sm:gap-2 shrink-0">
            <PWAInstallButton showFallbackGuide tone="navy" compact />
            <Button size="sm" variant="primary" onClick={onOpenStaffLogin}>
              {isStaffAuthenticated ? 'POS' : 'Staff'}
            </Button>
          </div>
        </div>

        {/* Mobile Tab Row */}
        <div className="sm:hidden grid grid-cols-3 gap-1.5 px-3 pb-2.5">
          {(
            [
              ['checkin', 'QR Check-In'],
              ['pass', 'My Pass'],
              ['rates', 'Rates'],
            ] as [KioskTab, string][]
          ).map(([k, label]) => (
            <button
              key={k}
              type="button"
              onClick={() => setKioskTab(k)}
              className={`min-h-[38px] px-2 py-1.5 text-xs font-semibold rounded-lg border transition-colors ${
                kioskTab === k
                  ? 'bg-[#159A9C] text-white border-[#159A9C]'
                  : 'bg-white/10 text-slate-200 border-white/15 hover:bg-white/15'
              }`}
            >
              {label}
            </button>
          ))}
        </div>
      </header>

      <main className="flex-1 mx-auto w-full max-w-5xl p-3 sm:p-6 pb-safe">
        {/* TAB 1: QR CHECK-IN APP FORM */}
        {kioskTab === 'checkin' && (
          <div className="grid grid-cols-1 lg:grid-cols-12 gap-4 sm:gap-5 items-start">
            <Card className="lg:col-span-7 p-4 sm:p-6">
              <div className="flex items-center justify-between pb-4 border-b border-slate-200">
                <div>
                  <h1 className="text-lg font-bold text-[#123B50]">Guest Rental Check-In</h1>
                  <p className="text-xs text-slate-500">
                    Submit your details and desired boards — staff approve at the counter.
                  </p>
                </div>
                <QrCode className="w-5 h-5 text-[#159A9C] shrink-0" />
              </div>

              {submittedRequest ? (
                <div className="py-8 space-y-4">
                  <div className="flex items-center gap-2.5 text-[#16A34A]">
                    <CheckCircle2 className="w-6 h-6 shrink-0" />
                    <h2 className="text-lg font-bold text-[#123B50]">Request Sent: {submittedRequest.requestCode}</h2>
                  </div>
                  <p className="text-sm text-[#263238]">
                    Show code <strong className="font-mono text-[#123B50]">{submittedRequest.requestCode}</strong> at the Mashmellow POS
                    counter. Staff will assign your board numbers and send your digital pass via WhatsApp (
                    <span className="font-mono">{submittedRequest.whatsappE164}</span>).
                  </p>
                  <Button variant="outline" onClick={() => setSubmittedRequest(null)}>
                    New Check-In
                  </Button>
                </div>
              ) : (
                <form onSubmit={handleSubmitRequest} className="mt-4 space-y-4">
                  <div className="grid grid-cols-1 sm:grid-cols-2 gap-3">
                    <div>
                      <FieldLabel htmlFor="k-first-name" required>
                        First Name
                      </FieldLabel>
                      <Input
                        id="k-first-name"
                        placeholder="Alex"
                        value={firstName}
                        onChange={(e) => setFirstName(e.target.value)}
                        required
                      />
                    </div>
                    <div>
                      <FieldLabel htmlFor="k-last-name" required>
                        Last Name
                      </FieldLabel>
                      <Input
                        id="k-last-name"
                        placeholder="Fernando"
                        value={lastName}
                        onChange={(e) => setLastName(e.target.value)}
                        required
                      />
                    </div>
                  </div>

                  <div className="grid grid-cols-1 sm:grid-cols-2 gap-3">
                    <div>
                      <FieldLabel htmlFor="k-nat" required>
                        Nationality
                      </FieldLabel>
                      <NationalityInput
                        id="k-nat"
                        placeholder="Start typing nationality..."
                        value={nationality}
                        onChange={(val) => {
                          setNationality(val);
                          const dial = getDialCodeForNationality(val);
                          if (dial) setWhatsappCode(dial);
                        }}
                        required
                      />
                    </div>
                    <div>
                      <FieldLabel htmlFor="k-email" required>
                        Email
                      </FieldLabel>
                      <Input
                        id="k-email"
                        type="email"
                        placeholder="guest@example.com"
                        value={email}
                        onChange={(e) => setEmail(e.target.value)}
                        required
                      />
                    </div>
                  </div>

                  <div className="grid grid-cols-1 sm:grid-cols-2 gap-3">
                    <div>
                      <FieldLabel htmlFor="k-wa" required>
                        WhatsApp Number
                      </FieldLabel>
                      <div className="flex items-center gap-2">
                        <Input
                          id="k-wa-code"
                          aria-label="WhatsApp country code"
                          placeholder="+94"
                          value={whatsappCode}
                          onChange={(e) => {
                            const next = e.target.value.trim();
                            setWhatsappCode(next ? (next.startsWith('+') ? next : `+${next.replace(/\D/g, '')}`) : '');
                          }}
                          onBlur={() => setWhatsappCode((prev) => normalizeCountryCode(prev) || '+94')}
                          className="w-20 shrink-0 font-mono text-center font-semibold text-[#123B50]"
                          required
                        />
                        <Input
                          id="k-wa"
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
                          }}
                          className="flex-1 font-mono"
                          required
                        />
                      </div>
                      {returningMatch && (
                        <p className="mt-1 text-[11px] font-semibold text-[#159A9C] flex items-center gap-1">
                          <Sparkles className="w-3 h-3 text-[#F2C078]" />
                          {returningMatch.tier_name} ({returningMatch.discount_percent}% off)
                        </p>
                      )}
                    </div>
                    <div>
                      <FieldLabel htmlFor="k-hotel" required>
                        Hotel / Stay At
                      </FieldLabel>
                      <Input
                        id="k-hotel"
                        placeholder="Hotel, villa, or guesthouse name"
                        value={hotelOrStay}
                        onChange={(e) => setHotelOrStay(e.target.value)}
                        required
                      />
                    </div>
                  </div>

                  <div className="grid grid-cols-1 sm:grid-cols-2 gap-3 items-start">
                    <div>
                      <FieldLabel htmlFor="k-id" required>
                        Passport Number
                      </FieldLabel>
                      <Input
                        id="k-id"
                        placeholder="Passport number"
                        value={passportOrId}
                        onChange={(e) => setPassportOrId(e.target.value)}
                        required
                      />
                    </div>
                    <div>
                      <FieldLabel htmlFor="k-bio-photo" required={!returningMatch?.has_id_photo}>
                        Passport Bio Page Image
                      </FieldLabel>
                      <div className="flex flex-wrap items-center gap-2.5">
                        <label
                          htmlFor="k-bio-photo"
                          className="inline-flex min-h-[40px] items-center gap-2 rounded-lg border border-slate-200 bg-[#F5F7F6] px-3 py-2 text-xs font-semibold text-[#263238] hover:bg-slate-200/60 cursor-pointer"
                        >
                          <Camera className="w-4 h-4 text-[#159A9C] shrink-0" />
                          <span>{idPhotoPreview ? 'Replace Bio Page Photo' : 'Upload / Snap Bio Page'}</span>
                          <input
                            id="k-bio-photo"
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
                      {!idPhotoPreview && returningMatch?.has_id_photo && (
                        <p className="mt-1 text-[11px] font-semibold text-[#16A34A] flex items-center gap-1">
                          <CheckCircle2 className="w-3 h-3" />
                          Passport bio page on file (upload to replace)
                        </p>
                      )}
                    </div>
                  </div>

                  <div className="grid grid-cols-1 sm:grid-cols-2 md:grid-cols-4 gap-3">
                    <div>
                      <FieldLabel>Period</FieldLabel>
                      <Select value={periodType} onChange={(e) => setPeriodType(e.target.value as PeriodType)}>
                        {PERIOD_TYPES.map((pt) => (<option key={pt} value={pt}>{PERIOD_LABELS[pt]}</option>))}
                      </Select>
                    </div>
                    <div>
                      <FieldLabel>Currency</FieldLabel>
                      <Select value={currency} onChange={(e) => setCurrency(e.target.value as Currency)}>
                        <option value="USD">USD ($)</option>
                        <option value="LKR">LKR</option>
                      </Select>
                    </div>
                    <div>
                      <FieldLabel>Pickup</FieldLabel>
                      <Input type="datetime-local" value={startTime} onChange={(e) => setStartTime(e.target.value)} required />
                    </div>
                    <div>
                      <FieldLabel>Return</FieldLabel>
                      <Input type="datetime-local" value={endTime} onChange={(e) => setEndTime(e.target.value)} required />
                    </div>
                  </div>

                  <Textarea
                    placeholder="Board preferences (height, skill level, fin setup)..."
                    value={notes}
                    onChange={(e) => setNotes(e.target.value)}
                    className="min-h-[68px]"
                  />

                  <div className="space-y-2 pt-2 border-t border-slate-200 text-xs text-[#263238]">
                    <label className="flex items-start gap-2 cursor-pointer">
                      <input
                        type="checkbox"
                        checked={termsAccepted}
                        onChange={(e) => setTermsAccepted(e.target.checked)}
                        className="mt-0.5 h-4 w-4 rounded border-slate-300 text-[#159A9C] accent-[#159A9C]"
                      />
                      <span>
                        I accept the{' '}
                        <button
                          type="button"
                          onClick={() => setShowTermsModal(true)}
                          className="font-semibold text-[#159A9C] underline"
                        >
                          Rental Terms & Damage Policy
                        </button>
                      </span>
                    </label>
                    <label className="flex items-start gap-2 cursor-pointer">
                      <input
                        type="checkbox"
                        checked={privacyConsent}
                        onChange={(e) => setPrivacyConsent(e.target.checked)}
                        className="mt-0.5 h-4 w-4 rounded border-slate-300 text-[#159A9C] accent-[#159A9C]"
                      />
                      <span>I consent to storing my check-in & WhatsApp details for rental safety and invoicing.</span>
                    </label>
                    <label className="flex items-start gap-2 cursor-pointer">
                      <input
                        type="checkbox"
                        checked={whatsappOptIn}
                        onChange={(e) => setWhatsappOptIn(e.target.checked)}
                        className="mt-0.5 h-4 w-4 rounded border-slate-300 text-[#16A34A] accent-[#16A34A]"
                      />
                      <span>
                        Optional: send my invoice and rental updates to me on WhatsApp. Reply STOP at any time to stop messages.
                      </span>
                    </label>
                  </div>

                  {submitError && (
                    <div className="rounded-lg border border-[#DC2626]/30 bg-[#DC2626]/10 px-3 py-2 text-xs font-medium text-[#DC2626]">
                      {submitError}
                    </div>
                  )}

                  <Button type="submit" size="lg" className="w-full" disabled={submitting}>
                    {submitting ? 'Submitting...' : 'Submit Check-In Request'}
                  </Button>
                </form>
              )}
            </Card>

            {/* Right Column: Board Category Picker + Live Estimate */}
            <Card className="lg:col-span-5 p-5 space-y-4">
              <h2 className="text-sm font-bold text-[#123B50]">Select Boards ({estimatedQuote.boardCount})</h2>
              <div className="divide-y divide-slate-100 border border-slate-200 rounded-lg">
                {categories.map((cat) => {
                  const rate = cat.rates?.find((r) => r.period_type === periodType) || cat.rates?.[0];
                  const price = rate ? (currency === 'USD' ? rate.price_usd : rate.price_lkr) : 0;
                  const altPrice = rate ? (currency === 'USD' ? rate.price_lkr : rate.price_usd) : 0;
                  const qty = selectedQuantities[cat.id] ?? 0;
                  return (
                    <div key={cat.id} className="p-3 flex items-center justify-between gap-2">
                      <div className="min-w-0">
                        <p className="text-xs font-bold text-[#123B50] truncate">{cat.name}</p>
                        <p className="text-[11px] text-slate-500 font-mono">
                          {formatMoney(price, currency)}{' '}
                          <span className="text-slate-400">(≈ {formatMoney(altPrice, altCurrency)})</span> ·{' '}
                          {cat.available_count} ready
                        </p>
                      </div>
                      <div className="flex items-center gap-1.5 shrink-0">
                        <button
                          type="button"
                          onClick={() =>
                            setSelectedQuantities((p) => ({ ...p, [cat.id]: Math.max(0, (p[cat.id] ?? 0) - 1) }))
                          }
                          className="w-10 h-10 rounded-lg border border-slate-200 text-sm font-bold text-[#123B50] hover:bg-[#F5F7F6] active:scale-95"
                        >
                          -
                        </button>
                        <span className="w-6 text-center font-mono text-xs font-bold tabular-nums text-[#263238]">{qty}</span>
                        <button
                          type="button"
                          onClick={() =>
                            setSelectedQuantities((p) => ({ ...p, [cat.id]: Math.min(10, (p[cat.id] ?? 0) + 1) }))
                          }
                          className="w-10 h-10 rounded-lg border border-slate-200 text-sm font-bold text-[#123B50] hover:bg-[#F5F7F6] active:scale-95"
                        >
                          +
                        </button>
                      </div>
                    </div>
                  );
                })}
              </div>

              <div className="pt-2 border-t border-slate-200 space-y-1.5 text-xs">
                <div className="flex justify-between text-slate-600">
                  <span>Subtotal</span>
                  <span className="font-mono tabular-nums text-right">
                    {formatMoney(estimatedQuote.subtotal, currency)}
                    <AltAmount amount={estimatedQuote.subtotal} currency={currency} otherAmount={estimatedQuote.alt.subtotal} />
                  </span>
                </div>
                {estimatedQuote.discountAmt > 0 && (
                  <div className="flex justify-between text-[#159A9C] font-semibold">
                    <span>Loyalty ({estimatedQuote.discountPct}%)</span>
                    <span className="font-mono tabular-nums text-right">
                      - {formatMoney(estimatedQuote.discountAmt, currency)}
                      <AltAmount amount={estimatedQuote.discountAmt} currency={currency} otherAmount={estimatedQuote.alt.discountAmt} />
                    </span>
                  </div>
                )}
                <div className="flex justify-between text-sm font-bold text-[#123B50] pt-1">
                  <span>Estimated Total</span>
                  <span className="font-mono tabular-nums text-right">
                    {formatMoney(estimatedQuote.total, currency)}
                    <AltAmount amount={estimatedQuote.total} currency={currency} otherAmount={estimatedQuote.alt.total} />
                  </span>
                </div>
                <div className="flex justify-between text-slate-500">
                  <span>Optional Deposit</span>
                  <span className="font-mono tabular-nums text-right">
                    {formatMoney(estimatedQuote.deposit, currency)}
                    <AltAmount amount={estimatedQuote.deposit} currency={currency} otherAmount={estimatedQuote.alt.deposit} />
                  </span>
                </div>
              </div>
            </Card>
          </div>
        )}

        {/* TAB 2: GUEST PASS, DIGITAL SIGN-OFF & INVOICE */}
        {kioskTab === 'pass' && (
          <div className="space-y-4">
            <Card className="p-4 flex flex-col sm:flex-row sm:items-center justify-between gap-3">
              <div>
                <h1 className="text-base font-bold text-[#123B50]">Rental Pass & Digital Inspection</h1>
                <p className="text-xs text-slate-500">Enter your WhatsApp pass token to sign inspections or download PDF.</p>
              </div>
              <div className="flex items-center gap-2">
                <Input
                  placeholder="Paste pass token..."
                  value={passToken}
                  onChange={(e) => setPassToken(e.target.value)}
                  className="sm:w-64 font-mono text-xs h-9"
                />
                <Button size="sm" onClick={() => loadGuestPass(passToken)} disabled={loadingPass}>
                  {loadingPass ? 'Loading...' : 'Open Pass'}
                </Button>
              </div>
            </Card>

            {passError && (
              <div className="rounded-lg border border-[#DC2626]/30 bg-[#DC2626]/10 px-4 py-3 text-xs font-medium text-[#DC2626]">
                {passError}
              </div>
            )}

            {rentalPass && (
              <Card className="p-5 space-y-5">
                <div className="flex flex-col sm:flex-row sm:items-center justify-between gap-3 pb-4 border-b border-slate-200">
                  <div>
                    <div className="flex items-center gap-2.5">
                      <span className="font-mono text-base font-bold text-[#123B50]">{rentalPass.rental_code}</span>
                      <StatusLabel status={rentalPass.status} />
                    </div>
                    <p className="text-xs text-slate-500 mt-1">
                      {rentalPass.customer.full_name} · {formatDateTime(rentalPass.start_time)} →{' '}
                      {formatDateTime(rentalPass.expected_return_time)}
                    </p>
                  </div>
                  <a
                    href={`/api/public/rentals/${encodeURIComponent(rentalPass.guest_access_token)}/invoice.pdf`}
                    target="_blank"
                    rel="noreferrer"
                    className="inline-flex items-center gap-2 rounded-lg border border-slate-200 bg-white px-4 py-2 text-xs font-semibold text-[#123B50] hover:bg-[#F5F7F6]"
                  >
                    <FileText className="w-4 h-4 text-[#159A9C]" />
                    Download PDF Invoice
                  </a>
                </div>

                <div className="grid grid-cols-1 md:grid-cols-2 gap-3">
                  {rentalPass.items.map((item) => {
                    const handover = item.inspections.find((i) => i.inspection_type === 'HANDOVER');
                    const ret = item.inspections.find((i) => i.inspection_type === 'RETURN');
                    return (
                      <div key={item.id} className="rounded-lg border border-slate-200 p-4 space-y-2 bg-[#F5F7F6] text-xs">
                        <div className="flex items-center justify-between">
                          <span className="font-mono font-bold text-[#123B50]">
                            {item.board_number} — {item.brand} {item.model}
                          </span>
                          <StatusLabel status={item.item_status} />
                        </div>
                        {handover && (
                          <p className="text-slate-600">
                            Handover: <strong className="text-[#263238]">{handover.overall_condition}</strong> ·{' '}
                            {handover.guest_confirmed_at ? 'Guest Signed' : 'Pending Guest Sign-Off'}
                          </p>
                        )}
                        {ret && (
                          <p className="text-slate-600">
                            Return: <strong className="text-[#263238]">{ret.overall_condition}</strong> ({ret.damages.length} damages) ·{' '}
                            {ret.guest_confirmed_at ? 'Acknowledged' : 'Pending Acknowledgement'}
                          </p>
                        )}
                      </div>
                    );
                  })}
                </div>

                {(pendingHandover || pendingReturn) && (
                  <div className="rounded-xl border border-[#159A9C]/30 bg-[#159A9C]/10 p-4 space-y-3">
                    <h3 className="text-sm font-bold text-[#123B50] flex items-center gap-2">
                      <ClipboardCheck className="w-4 h-4 text-[#159A9C]" />
                      {pendingHandover ? 'Confirm Board Handover Condition' : 'Acknowledge Return Inspection'}
                    </h3>
                    <div className="grid grid-cols-1 md:grid-cols-2 gap-4">
                      <div>
                        <FieldLabel required>Full Name</FieldLabel>
                        <Input value={ackName} onChange={(e) => setAckName(e.target.value)} />
                      </div>
                      <SignaturePad onChange={setSignatureData} />
                    </div>
                    <div className="flex items-center gap-3">
                      {pendingHandover && (
                        <Button onClick={handleGuestConfirmHandover} disabled={ackBusy}>
                          Confirm Handover
                        </Button>
                      )}
                      {pendingReturn && (
                        <Button onClick={handleGuestAcknowledgeReturn} disabled={ackBusy}>
                          Acknowledge Return
                        </Button>
                      )}
                      {ackMessage && <span className="text-xs font-semibold text-[#159A9C]">{ackMessage}</span>}
                    </div>
                  </div>
                )}
              </Card>
            )}
          </div>
        )}

        {/* TAB 3: COMPACT RATES & LOYALTY */}
        {kioskTab === 'rates' && (
          <div className="grid grid-cols-1 lg:grid-cols-3 gap-5">
            <Card className="lg:col-span-2 p-5 space-y-3">
              <div className="flex items-center justify-between">
                <h1 className="text-base font-bold text-[#123B50] flex items-center gap-2">
                  <Waves className="w-4 h-4 text-[#159A9C]" />
                  Live Quiver & Rates (1 USD = {exchangeRate} LKR)
                </h1>
                <div className="flex bg-[#F5F7F6] border border-slate-200 p-1 rounded-lg">
                  {(['USD', 'LKR'] as Currency[]).map((cur) => (
                    <button
                      key={cur}
                      type="button"
                      onClick={() => setCurrency(cur)}
                      className={`px-3 py-1 text-xs font-semibold rounded-md transition-colors ${
                        currency === cur ? 'bg-[#159A9C] text-white shadow-xs' : 'text-[#263238]'
                      }`}
                    >
                      {cur}
                    </button>
                  ))}
                </div>
              </div>
              <div className="overflow-x-auto">
                <table className="w-full text-xs text-left">
                  <thead className="border-b border-slate-200 text-slate-500">
                    <tr>
                      <th className="py-2">Category</th>
                      <th className="py-2">Ready</th>
                      {PERIOD_TYPES.map((pt) => (<th key={pt} className="py-2 text-right">{PERIOD_LABELS[pt]}</th>))}
                    </tr>
                  </thead>
                  <tbody className="divide-y divide-slate-100">
                    {categories.map((cat) => {
                      const getPrice = (pt: PeriodType) => {
                        const r = cat.rates?.find((x) => x.period_type === pt);
                        if (!r) return '—';
                        const main = currency === 'USD' ? r.price_usd : r.price_lkr;
                        return (
                          <>
                            {formatMoney(main, currency)}
                            <AltAmount
                              amount={main}
                              currency={currency}
                              otherAmount={currency === 'USD' ? r.price_lkr : r.price_usd}
                            />
                          </>
                        );
                      };
                      return (
                        <tr key={cat.id}>
                          <td className="py-2.5 font-semibold text-[#123B50]">{cat.name}</td>
                          <td className="py-2.5 font-mono tabular-nums font-semibold text-[#16A34A]">{cat.available_count}</td>
                          {PERIOD_TYPES.map((pt) => (<td key={pt} className="py-2.5 text-right font-mono tabular-nums text-[#263238]">{getPrice(pt)}</td>))}
                        </tr>
                      );
                    })}
                  </tbody>
                </table>
              </div>
            </Card>

            <Card className="p-5 space-y-3">
              <h2 className="text-sm font-bold text-[#123B50] flex items-center gap-2">
                <ShieldCheck className="w-4 h-4 text-[#159A9C]" />
                Loyalty Tiers
              </h2>
              <div className="divide-y divide-slate-100 text-xs">
                {loyaltyTiers.map((t) => (
                  <div key={t.name} className="py-2.5 flex justify-between">
                    <span>
                      <strong className="text-[#123B50]">{t.name}</strong> (${t.min_usd}+)
                    </span>
                    <span className="font-mono font-bold text-[#159A9C]">{t.discount_percent}% off</span>
                  </div>
                ))}
              </div>
            </Card>
          </div>
        )}
      </main>

      {showTermsModal && (
        <div className="fixed inset-0 z-50 flex items-center justify-center bg-[#123B50]/60 backdrop-blur-[1px] p-4">
          <div className="w-full max-w-lg rounded-xl bg-white border border-slate-200 p-6 space-y-4 shadow-xl">
            <h3 className="text-base font-bold text-[#123B50]">
              Rental Terms & Conditions (v{shop?.terms_version ?? '2026.1'})
            </h3>
            <pre className="whitespace-pre-wrap text-xs text-[#263238] font-sans leading-relaxed bg-[#F5F7F6] p-4 rounded-lg border border-slate-200 max-h-72 overflow-y-auto">
              {shop?.terms_text}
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
        </div>
      )}
    </div>
  );
};
