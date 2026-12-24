import React, { useCallback, useEffect, useRef, useState } from 'react';
import { AlertTriangle, CheckCheck, CheckCircle2, Clock, ExternalLink, FileText, MessageCircle, ShieldOff, XCircle } from 'lucide-react';
import type { InvoiceWhatsAppContext, WhatsAppMessageRecord, WhatsAppMessageStatus } from '@mashmellow/shared';
import { WHATSAPP_STATUS_LABELS } from '@mashmellow/shared';
import { formatDateTime, formatMoney } from '../lib/utils.ts';
import { Button, Modal } from './ui/primitives.tsx';

/** Window event the dashboard fires when the server reports a WhatsApp status change. */
export const WHATSAPP_UPDATED_EVENT = 'mashmellow:whatsapp-updated';

// SQLite stores UTC as "YYYY-MM-DD HH:MM:SS" without a zone.
function utc(s: string | null | undefined): string | null {
  if (!s) return null;
  return /[zZ]|[+-]\d\d:?\d\d$/.test(s) ? s : `${s.replace(' ', 'T')}Z`;
}

function newRequestKey(): string {
  // getRandomValues also works on plain-http LAN addresses, unlike randomUUID.
  const bytes = new Uint8Array(16);
  crypto.getRandomValues(bytes);
  return Array.from(bytes, (b) => b.toString(16).padStart(2, '0')).join('');
}

const DELIVERED_LIKE: WhatsAppMessageStatus[] = ['ACCEPTED', 'SENT', 'DELIVERED', 'READ', 'UNKNOWN'];

const CONSENT_SOURCE_LABELS: Record<string, string> = {
  GUEST_CHECKIN: 'guest check-in',
  POS: 'counter registration',
  STAFF_CONFIRMED: 'confirmed by staff',
  OWNER_RECONFIRMED: 'reconfirmed by owner',
  WHATSAPP_REPLY: 'WhatsApp reply',
  STAFF_RECORDED_OPT_OUT: 'recorded by staff',
};

export const WhatsAppStatusBadge: React.FC<{ status: WhatsAppMessageStatus }> = ({ status }) => {
  const styles: Record<WhatsAppMessageStatus, { cls: string; icon: React.ReactNode }> = {
    PENDING: { cls: 'bg-[#D97706]/12 text-[#B45309]', icon: <Clock className="w-3.5 h-3.5" /> },
    ACCEPTED: { cls: 'bg-[#2563EB]/10 text-[#2563EB]', icon: <Clock className="w-3.5 h-3.5" /> },
    SENT: { cls: 'bg-[#2563EB]/10 text-[#2563EB]', icon: <CheckCircle2 className="w-3.5 h-3.5" /> },
    DELIVERED: { cls: 'bg-[#16A34A]/10 text-[#16A34A]', icon: <CheckCheck className="w-3.5 h-3.5" /> },
    READ: { cls: 'bg-[#159A9C]/15 text-[#0F766E]', icon: <CheckCheck className="w-3.5 h-3.5" /> },
    FAILED: { cls: 'bg-[#DC2626]/10 text-[#DC2626]', icon: <XCircle className="w-3.5 h-3.5" /> },
    UNKNOWN: { cls: 'bg-[#D97706]/12 text-[#B45309]', icon: <AlertTriangle className="w-3.5 h-3.5" /> },
  };
  const s = styles[status] ?? styles.UNKNOWN;
  return (
    <span className={`inline-flex items-center gap-1 rounded-md px-2 py-0.5 text-[11px] font-semibold whitespace-nowrap ${s.cls}`}>
      {s.icon}
      {WHATSAPP_STATUS_LABELS[status] ?? status}
    </span>
  );
};

interface Props {
  invoiceId: number;
  authToken: string;
}

export const InvoiceWhatsAppPanel: React.FC<Props> = ({ invoiceId, authToken }) => {
  const [ctx, setCtx] = useState<InvoiceWhatsAppContext | null>(null);
  const [loadError, setLoadError] = useState('');
  const [notice, setNotice] = useState<{ tone: 'ok' | 'warn' | 'error'; text: string } | null>(null);
  const [dialogOpen, setDialogOpen] = useState(false);
  const [sending, setSending] = useState(false);
  const [dialogError, setDialogError] = useState('');
  const [consentChecked, setConsentChecked] = useState(false);
  const [resendChecked, setResendChecked] = useState(false);
  const [pdfUrl, setPdfUrl] = useState<string | null>(null);
  const [pdfError, setPdfError] = useState('');
  const requestKey = useRef(newRequestKey());

  const authedFetch = useCallback(
    (url: string, init: RequestInit = {}) => {
      const headers = new Headers(init.headers);
      headers.set('Authorization', `Bearer ${authToken}`);
      if (init.body && !headers.has('Content-Type')) headers.set('Content-Type', 'application/json');
      return fetch(url, { ...init, headers });
    },
    [authToken],
  );

  const load = useCallback(async () => {
    try {
      const resp = await authedFetch(`/api/invoices/${invoiceId}/whatsapp`);
      const data = await resp.json().catch(() => ({}));
      if (!resp.ok) {
        setLoadError(resp.status === 403 ? '' : data.error || 'Could not load WhatsApp details.');
        setCtx(null);
        return;
      }
      setLoadError('');
      setCtx(data as InvoiceWhatsAppContext);
    } catch {
      setLoadError('Could not load WhatsApp details.');
    }
  }, [authedFetch, invoiceId]);

  useEffect(() => {
    void load();
  }, [load]);

  useEffect(() => {
    const onUpdate = (e: Event) => {
      const id = (e as CustomEvent<{ invoiceId?: number }>).detail?.invoiceId;
      if (!id || id === invoiceId) void load();
    };
    window.addEventListener(WHATSAPP_UPDATED_EVENT, onUpdate);
    return () => window.removeEventListener(WHATSAPP_UPDATED_EVENT, onUpdate);
  }, [invoiceId, load]);

  useEffect(() => {
    return () => {
      if (pdfUrl) URL.revokeObjectURL(pdfUrl);
    };
  }, [pdfUrl]);

  const previous = ctx?.messages.find((m) => DELIVERED_LIKE.includes(m.status)) ?? null;

  const openDialog = async () => {
    if (!ctx) return;
    setDialogError('');
    setConsentChecked(false);
    setResendChecked(false);
    requestKey.current = newRequestKey();
    setDialogOpen(true);
    setPdfError('');
    try {
      const resp = await authedFetch(`/api/invoices/${invoiceId}/pdf`);
      if (!resp.ok) throw new Error();
      const blob = await resp.blob();
      setPdfUrl((old) => {
        if (old) URL.revokeObjectURL(old);
        return URL.createObjectURL(blob);
      });
    } catch {
      setPdfError('Could not load the PDF preview.');
    }
  };

  const send = async () => {
    if (!ctx) return;
    setSending(true);
    setDialogError('');
    try {
      const resp = await authedFetch(`/api/invoices/${invoiceId}/whatsapp`, {
        method: 'POST',
        body: JSON.stringify({
          requestKey: requestKey.current,
          consentConfirmed: consentChecked,
          confirmResend: resendChecked,
        }),
      });
      const data = await resp.json().catch(() => ({}));
      // A key that produced a record is used up; a new attempt needs a new one.
      if (data?.message) requestKey.current = newRequestKey();
      if (resp.ok) {
        setDialogOpen(false);
        setNotice({
          tone: 'ok',
          text: `Invoice ${ctx.invoiceNumber} was accepted by WhatsApp for ${ctx.phone.e164}. The status below updates when WhatsApp reports delivery.`,
        });
      } else if (resp.status === 504) {
        setDialogOpen(false);
        setNotice({ tone: 'warn', text: data.error || 'WhatsApp did not confirm the send.' });
      } else {
        setDialogError(data.error || 'Could not send the invoice.');
        if (data.code === 'ALREADY_SENT') setResendChecked(false);
      }
      await load();
    } catch {
      setDialogError('The server could not be reached. Nothing new was sent; try again when the connection is back.');
    } finally {
      setSending(false);
    }
  };

  const setConsent = async (consent: 'OPTED_IN' | 'OPTED_OUT') => {
    if (!ctx) return;
    const what =
      consent === 'OPTED_OUT'
        ? `Record that ${ctx.customerName} does not want WhatsApp messages? Invoices will not be sent to them on WhatsApp.`
        : `Record that ${ctx.customerName} agreed to receive WhatsApp messages?`;
    if (!window.confirm(what)) return;
    const resp = await authedFetch(`/api/customers/${ctx.customerId}/whatsapp-consent`, {
      method: 'PUT',
      body: JSON.stringify({ consent }),
    });
    const data = await resp.json().catch(() => ({}));
    if (!resp.ok) setNotice({ tone: 'error', text: data.error || 'Could not update consent.' });
    await load();
  };

  const openSentCopy = async (m: WhatsAppMessageRecord) => {
    const resp = await authedFetch(`/api/whatsapp/messages/${m.id}/document`);
    if (!resp.ok) {
      setNotice({ tone: 'error', text: 'That PDF copy is no longer kept.' });
      return;
    }
    const url = URL.createObjectURL(await resp.blob());
    window.open(url, '_blank', 'noopener,noreferrer');
    setTimeout(() => URL.revokeObjectURL(url), 60_000);
  };

  if (!ctx) {
    return loadError ? <p className="text-xs text-[#DC2626]">{loadError}</p> : null;
  }

  const optedOut = ctx.consent === 'OPTED_OUT';
  const needsConsentTick = ctx.consent === 'UNKNOWN' || (optedOut && ctx.isOwner);
  const blockedByOptOut = optedOut && !ctx.isOwner;
  const canOpen = ctx.canSend && ctx.blockers.length === 0 && !blockedByOptOut;
  const readyToConfirm = (!needsConsentTick || consentChecked) && (!previous || resendChecked) && !sending;

  return (
    <div className="rounded-lg border border-slate-200 bg-white p-3 space-y-3 text-xs">
      <div className="flex flex-wrap items-center justify-between gap-2">
        <div className="space-y-0.5">
          <p className="font-bold text-[#123B50] flex items-center gap-1.5">
            <MessageCircle className="w-4 h-4 text-[#16A34A]" /> WhatsApp invoice
          </p>
          <p className="text-slate-600">
            {ctx.consent === 'OPTED_IN' && (
              <span className="text-[#16A34A] font-semibold">
                Guest agreed to WhatsApp messages
                {ctx.consentSource ? ` (${CONSENT_SOURCE_LABELS[ctx.consentSource] ?? ctx.consentSource}` : ''}
                {ctx.consentAt ? `, ${formatDateTime(utc(ctx.consentAt))})` : ctx.consentSource ? ')' : ''}
              </span>
            )}
            {ctx.consent === 'UNKNOWN' && <span>WhatsApp consent not recorded yet. You will be asked to confirm it before sending.</span>}
            {optedOut && (
              <span className="text-[#DC2626] font-semibold inline-flex items-center gap-1">
                <ShieldOff className="w-3.5 h-3.5" /> Guest opted out of WhatsApp
                {ctx.consentAt ? ` on ${formatDateTime(utc(ctx.consentAt))}` : ''}
              </span>
            )}
            {ctx.canManageConsent && !optedOut && (
              <button type="button" onClick={() => void setConsent('OPTED_OUT')} className="ml-2 underline text-slate-500 hover:text-[#DC2626]">
                Record opt-out
              </button>
            )}
            {ctx.canManageConsent && optedOut && ctx.isOwner && (
              <button type="button" onClick={() => void setConsent('OPTED_IN')} className="ml-2 underline text-slate-500 hover:text-[#123B50]">
                Guest asked again
              </button>
            )}
          </p>
        </div>
        {ctx.canSend && (
          <Button size="sm" onClick={() => void openDialog()} disabled={!canOpen} className="bg-[#16A34A] hover:bg-[#15803D] text-white">
            <MessageCircle className="w-4 h-4" />
            Send via WhatsApp
          </Button>
        )}
      </div>

      {!ctx.canSend && <p className="text-slate-500">You can see this invoice's WhatsApp history, but your role cannot send invoices.</p>}
      {ctx.canSend && (ctx.blockers.length > 0 || blockedByOptOut) && (
        <ul className="rounded-md border border-[#D97706]/30 bg-[#FEF3C7]/70 px-3 py-2 space-y-1 text-[#92400E]">
          {ctx.blockers.map((b) => (
            <li key={b}>• {b}</li>
          ))}
          {blockedByOptOut && <li>• The guest opted out. Only the owner can send after the guest asks again.</li>}
        </ul>
      )}

      {notice && (
        <div
          className={`rounded-md px-3 py-2 ${
            notice.tone === 'ok'
              ? 'border border-[#16A34A]/30 bg-[#16A34A]/10 text-[#166534]'
              : notice.tone === 'warn'
                ? 'border border-[#D97706]/30 bg-[#FEF3C7]/80 text-[#92400E]'
                : 'border border-[#DC2626]/30 bg-[#DC2626]/5 text-[#DC2626]'
          }`}
        >
          {notice.text}
        </div>
      )}

      {ctx.messages.length > 0 && (
        <div className="space-y-1.5">
          <p className="font-semibold text-slate-600">Message history</p>
          <ul className="divide-y divide-slate-100 rounded-md border border-slate-200">
            {ctx.messages.map((m) => (
              <li key={m.id} className="px-3 py-2 space-y-1">
                <div className="flex flex-wrap items-center gap-2">
                  <WhatsAppStatusBadge status={m.status} />
                  <span className="text-slate-600 tabular-nums">{formatDateTime(utc(m.created_at))}</span>
                  <span className="text-slate-400">·</span>
                  <span className="font-mono text-slate-600">{m.recipient_e164}</span>
                  <span className="text-slate-400">·</span>
                  <span className="text-slate-600">by {m.sent_by_name || 'staff'}</span>
                  {m.document_available && (
                    <button type="button" onClick={() => void openSentCopy(m)} className="ml-auto inline-flex items-center gap-1 text-[#159A9C] hover:underline">
                      <FileText className="w-3.5 h-3.5" /> Sent PDF
                    </button>
                  )}
                </div>
                <p className="text-[11px] text-slate-500">
                  {m.read_at
                    ? `Read ${formatDateTime(utc(m.read_at))}`
                    : m.delivered_at
                      ? `Delivered ${formatDateTime(utc(m.delivered_at))}`
                      : m.sent_at
                        ? `Sent ${formatDateTime(utc(m.sent_at))}`
                        : m.accepted_at
                          ? 'Waiting for WhatsApp to report delivery'
                          : ''}
                  {m.template_name ? ` · template ${m.template_name} (${m.template_language})` : ''}
                </p>
                {m.error_message && (
                  <p className={m.status === 'FAILED' ? 'text-[#DC2626]' : 'text-[#B45309]'}>
                    {m.error_message}
                    {m.error_code && /^\d+$/.test(m.error_code) ? ` (code ${m.error_code})` : ''}
                  </p>
                )}
              </li>
            ))}
          </ul>
        </div>
      )}

      <Modal
        open={dialogOpen}
        onClose={() => !sending && setDialogOpen(false)}
        title="Send invoice via WhatsApp"
        subtitle="Check the details and the PDF, then confirm. It is sent from the business WhatsApp number."
        maxWidthClass="max-w-3xl"
      >
        <div className="space-y-4 text-xs">
          <dl className="grid grid-cols-2 sm:grid-cols-4 gap-3 rounded-lg border border-slate-200 bg-[#F5F7F6] p-3">
            <div>
              <dt className="text-slate-500">Guest</dt>
              <dd className="font-semibold text-[#123B50]">{ctx.customerName}</dd>
            </div>
            <div>
              <dt className="text-slate-500">WhatsApp number</dt>
              <dd className="font-mono font-semibold text-[#123B50] flex items-center gap-1">
                {ctx.phone.e164}
                {ctx.phone.valid && <CheckCircle2 className="w-3.5 h-3.5 text-[#16A34A]" aria-label="valid number" />}
              </dd>
            </div>
            <div>
              <dt className="text-slate-500">Invoice</dt>
              <dd className="font-mono font-semibold text-[#123B50]">{ctx.invoiceNumber}</dd>
            </div>
            <div>
              <dt className="text-slate-500">Amount</dt>
              <dd className="font-semibold text-[#123B50] tabular-nums">
                {formatMoney(ctx.amount, ctx.currency)}
                {ctx.balanceDue > 0 && (
                  <span className="block text-[11px] text-[#B45309]">Balance due {formatMoney(ctx.balanceDue, ctx.currency)}</span>
                )}
              </dd>
            </div>
          </dl>

          <div className="rounded-lg border border-slate-200 overflow-hidden">
            <div className="flex items-center justify-between px-3 py-1.5 bg-[#F5F7F6] border-b border-slate-200">
              <span className="font-semibold text-slate-600">PDF that will be attached</span>
              {pdfUrl && (
                <a href={pdfUrl} target="_blank" rel="noreferrer" className="inline-flex items-center gap-1 text-[#159A9C] hover:underline">
                  Open <ExternalLink className="w-3 h-3" />
                </a>
              )}
            </div>
            {pdfUrl ? (
              <iframe title="Invoice PDF preview" src={pdfUrl} className="w-full h-[340px] bg-slate-100" />
            ) : (
              <p className="p-4 text-slate-500">{pdfError || 'Loading preview...'}</p>
            )}
          </div>

          {needsConsentTick && (
            <label className="flex items-start gap-2 rounded-lg border border-slate-200 p-3 cursor-pointer">
              <input
                type="checkbox"
                checked={consentChecked}
                onChange={(e) => setConsentChecked(e.target.checked)}
                className="mt-0.5 h-4 w-4 accent-[#16A34A]"
              />
              <span>
                {optedOut
                  ? `${ctx.customerName} opted out earlier but has asked again to receive messages. This is recorded under your name.`
                  : `${ctx.customerName} agreed to receive their invoice and rental messages on WhatsApp. This is recorded under your name.`}
              </span>
            </label>
          )}

          {previous && (
            <label className="flex items-start gap-2 rounded-lg border border-[#D97706]/40 bg-[#FEF3C7]/60 p-3 cursor-pointer text-[#92400E]">
              <input
                type="checkbox"
                checked={resendChecked}
                onChange={(e) => setResendChecked(e.target.checked)}
                className="mt-0.5 h-4 w-4 accent-[#D97706]"
              />
              <span>
                {previous.status === 'UNKNOWN'
                  ? `An earlier send on ${formatDateTime(utc(previous.created_at))} was not confirmed and may have reached the guest.`
                  : `This invoice was already sent on ${formatDateTime(utc(previous.created_at))} (${WHATSAPP_STATUS_LABELS[previous.status]}).`}{' '}
                Send it again anyway.
              </span>
            </label>
          )}

          {dialogError && <p className="rounded-md border border-[#DC2626]/30 bg-[#DC2626]/5 px-3 py-2 text-[#DC2626]">{dialogError}</p>}

          <div className="flex flex-wrap justify-end gap-2">
            <Button variant="outline" onClick={() => setDialogOpen(false)} disabled={sending}>
              Cancel
            </Button>
            <Button onClick={() => void send()} disabled={!readyToConfirm} className="bg-[#16A34A] hover:bg-[#15803D] text-white">
              <MessageCircle className="w-4 h-4" />
              {sending ? 'Sending...' : 'Confirm & Send'}
            </Button>
          </div>
        </div>
      </Modal>
    </div>
  );
};
