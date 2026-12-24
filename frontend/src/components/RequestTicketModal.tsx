import React, { useEffect, useState } from 'react';
import { Building2, CalendarDays, CheckCircle2, FileText, Globe, Mail, MessageCircle, Package, ShieldCheck, XCircle } from 'lucide-react';
import type { RentalRequestRecord, Surfboard } from '@mashmellow/shared';
import { periodLabel } from '@mashmellow/shared';
import { formatDateTime } from '../lib/utils.ts';
import { Button, FieldLabel, Input, Modal, StatusLabel } from './ui/primitives.tsx';

interface RequestTicketModalProps {
  request: RentalRequestRecord | null;
  boards: Surfboard[];
  onClose: () => void;
  onAssign: (request: RentalRequestRecord) => void;
  onDecline: (requestId: number, reason: string) => Promise<void>;
}

export const RequestTicketModal: React.FC<RequestTicketModalProps> = ({
  request,
  boards,
  onClose,
  onAssign,
  onDecline,
}) => {
  const [confirmingDecline, setConfirmingDecline] = useState(false);
  const [declineReason, setDeclineReason] = useState('Unavailable at requested time');
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState('');

  useEffect(() => {
    setConfirmingDecline(false);
    setDeclineReason('Unavailable at requested time');
    setBusy(false);
    setError('');
  }, [request?.id]);

  const handleConfirmDecline = async () => {
    if (!request) return;
    setBusy(true);
    setError('');
    try {
      await onDecline(request.id, declineReason.trim() || 'Declined at counter');
      onClose();
    } catch {
      setError('Could not decline request. Please try again.');
    } finally {
      setBusy(false);
    }
  };

  const whatsappDigits = request ? request.customer_whatsapp.replace(/\D/g, '') : '';
  const isPending = request?.status === 'PENDING';

  return (
    <Modal
      open={Boolean(request)}
      onClose={onClose}
      title={request ? `QR Request Ticket · ${request.request_code}` : 'QR Request Ticket'}
      subtitle={request ? `Submitted ${formatDateTime(request.created_at)}` : undefined}
      maxWidthClass="max-w-xl"
    >
      {request && (
        <div className="space-y-4">
          {/* Status + Summary Banner */}
          <div className="flex flex-wrap items-center justify-between gap-2 pb-3 border-b border-slate-200">
            <div className="flex items-center gap-2.5">
              <StatusLabel status={request.status} />
              <span className="text-xs font-mono font-semibold text-slate-500">
                {periodLabel(request.period_type)} · {request.currency}
              </span>
            </div>
            {request.terms_accepted && (
              <span className="inline-flex items-center gap-1 text-[11px] font-semibold text-[#16A34A]">
                <ShieldCheck className="w-3.5 h-3.5" />
                Terms Accepted
              </span>
            )}
          </div>

          {error && (
            <div className="rounded-lg border border-[#DC2626]/30 bg-[#DC2626]/10 px-3 py-2 text-xs font-medium text-[#DC2626]">
              {error}
            </div>
          )}

          {/* Guest Details */}
          <div className="rounded-xl border border-slate-200 bg-[#F5F7F6] p-3.5 space-y-2 text-xs">
            <div className="flex items-start justify-between gap-2">
              <div>
                <p className="text-[11px] font-semibold uppercase tracking-wide text-slate-500">Guest</p>
                <p className="text-sm font-bold text-[#123B50] mt-0.5">{request.customer_name}</p>
              </div>
              <div className="text-right">
                <span className="text-[11px] font-semibold text-[#159A9C] block">
                  {request.customer_loyalty_tier || 'Wave Starter'}
                </span>
                {request.customer_discount_percent > 0 && (
                  <span className="text-[11px] text-slate-500">
                    {request.customer_discount_percent}% loyalty discount
                  </span>
                )}
              </div>
            </div>

            <div className="grid grid-cols-1 sm:grid-cols-2 gap-2 pt-2 border-t border-slate-200/80 text-slate-600">
              <div className="flex items-center gap-2 min-w-0">
                <MessageCircle className="w-3.5 h-3.5 text-[#16A34A] shrink-0" />
                {whatsappDigits ? (
                  <a
                    href={`https://wa.me/${whatsappDigits}`}
                    target="_blank"
                    rel="noreferrer"
                    className="font-mono font-semibold text-[#123B50] hover:text-[#159A9C] hover:underline truncate"
                  >
                    {request.customer_whatsapp}
                  </a>
                ) : (
                  <span className="font-mono truncate">{request.customer_whatsapp}</span>
                )}
              </div>

              {request.customer_email && (
                <div className="flex items-center gap-2 min-w-0">
                  <Mail className="w-3.5 h-3.5 text-slate-400 shrink-0" />
                  <span className="truncate">{request.customer_email}</span>
                </div>
              )}

              {request.customer_nationality && (
                <div className="flex items-center gap-2 min-w-0">
                  <Globe className="w-3.5 h-3.5 text-slate-400 shrink-0" />
                  <span className="truncate">{request.customer_nationality}</span>
                </div>
              )}

              {request.customer_hotel_or_stay && (
                <div className="flex items-center gap-2 min-w-0">
                  <Building2 className="w-3.5 h-3.5 text-slate-400 shrink-0" />
                  <span className="truncate">{request.customer_hotel_or_stay}</span>
                </div>
              )}

              {request.customer_passport_or_id && (
                <div className="flex items-center gap-2 min-w-0">
                  <FileText className="w-3.5 h-3.5 text-slate-400 shrink-0" />
                  <span className="font-mono truncate">{request.customer_passport_or_id}</span>
                </div>
              )}

              {request.customer_has_id_photo && (
                <div className="flex items-center gap-1.5 text-[#16A34A] font-semibold">
                  <CheckCircle2 className="w-3.5 h-3.5 shrink-0" />
                  <span>Bio page image on file</span>
                </div>
              )}
            </div>
          </div>

          {/* Requested Boards */}
          <div className="space-y-2">
            <h3 className="text-xs font-bold text-[#123B50] flex items-center gap-1.5">
              <Package className="w-4 h-4 text-[#159A9C]" />
              Requested Boards
            </h3>
            <div className="rounded-xl border border-slate-200 divide-y divide-slate-100 bg-white">
              {request.items.map((item, idx) => {
                const availableInCat = boards.filter(
                  (b) => b.category_id === item.category_id && b.status === 'AVAILABLE',
                ).length;
                const enough = availableInCat >= item.quantity;
                return (
                  <div key={`${item.category_id}-${idx}`} className="px-3.5 py-2.5 flex items-center justify-between gap-2 text-xs">
                    <div>
                      <span className="font-mono font-bold text-[#123B50] mr-1.5">{item.quantity}×</span>
                      <span className="font-semibold text-[#263238]">
                        {item.category_name || `Category #${item.category_id}`}
                      </span>
                    </div>
                    <span className={`font-semibold tabular-nums ${enough ? 'text-[#16A34A]' : 'text-[#DC2626]'}`}>
                      {availableInCat} ready
                    </span>
                  </div>
                );
              })}
            </div>
          </div>

          {/* Rental Window */}
          <div className="rounded-xl border border-slate-200 bg-white p-3.5 grid grid-cols-1 sm:grid-cols-2 gap-3 text-xs">
            <div>
              <p className="text-[11px] font-semibold uppercase tracking-wide text-slate-500 flex items-center gap-1">
                <CalendarDays className="w-3.5 h-3.5 text-[#159A9C]" />
                Requested Pickup
              </p>
              <p className="font-semibold text-[#123B50] mt-1 tabular-nums">
                {formatDateTime(request.requested_start)}
              </p>
            </div>
            <div>
              <p className="text-[11px] font-semibold uppercase tracking-wide text-slate-500 flex items-center gap-1">
                <CalendarDays className="w-3.5 h-3.5 text-[#159A9C]" />
                Requested Return
              </p>
              <p className="font-semibold text-[#123B50] mt-1 tabular-nums">
                {formatDateTime(request.requested_end)}
              </p>
            </div>
          </div>

          {/* Notes / Decline Reason */}
          {request.notes && (
            <div className="rounded-xl border border-slate-200 bg-white p-3.5 text-xs space-y-1">
              <p className="text-[11px] font-semibold uppercase tracking-wide text-slate-500">
                {request.status === 'REJECTED' ? 'Decline Note' : 'Guest Notes'}
              </p>
              <p className="text-[#263238] whitespace-pre-wrap">{request.notes}</p>
            </div>
          )}

          {/* Action Area */}
          {isPending ? (
            confirmingDecline ? (
              <div className="rounded-xl border border-[#DC2626]/30 bg-[#DC2626]/5 p-3.5 space-y-3">
                <div>
                  <FieldLabel htmlFor="decline-reason-input">Reason for declining (optional)</FieldLabel>
                  <Input
                    id="decline-reason-input"
                    value={declineReason}
                    onChange={(e) => setDeclineReason(e.target.value)}
                    placeholder="e.g. Fully booked at requested time"
                  />
                </div>
                <div className="flex items-center justify-end gap-2">
                  <Button
                    type="button"
                    size="sm"
                    variant="outline"
                    disabled={busy}
                    onClick={() => setConfirmingDecline(false)}
                  >
                    Back
                  </Button>
                  <Button
                    type="button"
                    size="sm"
                    variant="destructive"
                    disabled={busy}
                    onClick={handleConfirmDecline}
                  >
                    <XCircle className="w-4 h-4" />
                    {busy ? 'Declining...' : 'Confirm Decline'}
                  </Button>
                </div>
              </div>
            ) : (
              <div className="flex flex-col-reverse sm:flex-row sm:items-center justify-end gap-2 pt-3 border-t border-slate-200">
                <Button type="button" variant="outline" onClick={onClose} className="sm:mr-auto">
                  Close
                </Button>
                <Button
                  type="button"
                  variant="destructive"
                  onClick={() => setConfirmingDecline(true)}
                >
                  <XCircle className="w-4 h-4" />
                  Decline Request
                </Button>
                <Button
                  type="button"
                  onClick={() => {
                    onClose();
                    onAssign(request);
                  }}
                >
                  <CheckCircle2 className="w-4 h-4" />
                  Assign Boards
                </Button>
              </div>
            )
          ) : (
            <div className="flex justify-end pt-3 border-t border-slate-200">
              <Button type="button" variant="outline" onClick={onClose}>
                Close
              </Button>
            </div>
          )}
        </div>
      )}
    </Modal>
  );
};
