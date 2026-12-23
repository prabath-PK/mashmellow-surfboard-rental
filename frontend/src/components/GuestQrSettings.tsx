import React, { useCallback, useEffect, useState } from 'react';
import {
  Check,
  Copy,
  Download,
  ExternalLink,
  MessageCircle,
  Printer,
  RotateCcw,
  Share2,
} from 'lucide-react';
import {
  buildQrWhatsAppUrl,
  downloadQrOnlyPng,
  downloadQrPosterPng,
  printQrPoster,
  renderQrPosterBlob,
  type QrPayload,
} from '../lib/qrTools.ts';
import { Button, Card, FieldLabel, Input } from './ui/primitives.tsx';

interface GuestQrSettingsProps {
  authToken: string;
  isOwner: boolean;
}

export const GuestQrSettings: React.FC<GuestQrSettingsProps> = ({ authToken, isOwner }) => {
  const [qr, setQr] = useState<QrPayload | null>(null);
  const [customUrl, setCustomUrl] = useState('');
  const [heading, setHeading] = useState('Scan to rent a board');
  const [subtitle, setSubtitle] = useState('Fill in your rental form on your phone');
  const [whatsappNumber, setWhatsappNumber] = useState('');
  const [loading, setLoading] = useState(true);
  const [saving, setSaving] = useState(false);
  const [copied, setCopied] = useState(false);
  const [statusMessage, setStatusMessage] = useState('');
  const [errorMessage, setErrorMessage] = useState('');

  const loadQr = useCallback(async () => {
    setLoading(true);
    try {
      const resp = await fetch('/api/public/qr');
      const data = await resp.json();
      if (!resp.ok) {
        setErrorMessage(data?.error || 'Could not load Guest QR code.');
        return;
      }
      setQr(data);
      setCustomUrl(data.customUrl || '');
      setHeading(data.heading || 'Scan to rent a board');
      setSubtitle(data.subtitle || 'Fill in your rental form on your phone');
    } catch {
      setErrorMessage('Could not load Guest QR code.');
    } finally {
      setLoading(false);
    }
  }, []);

  useEffect(() => {
    loadQr();
  }, [loadQr]);

  const handleSave = async (e?: React.FormEvent, overrideCustomUrl?: string) => {
    if (e) e.preventDefault();
    setSaving(true);
    setErrorMessage('');
    setStatusMessage('');
    const nextUrl = overrideCustomUrl !== undefined ? overrideCustomUrl : customUrl.trim();
    try {
      const resp = await fetch('/api/admin/qr-settings', {
        method: 'PUT',
        headers: {
          Authorization: `Bearer ${authToken}`,
          'Content-Type': 'application/json',
        },
        body: JSON.stringify({
          custom_url: nextUrl,
          heading: heading.trim() || 'Scan to rent a board',
          subtitle: subtitle.trim() || 'Fill in your rental form on your phone',
        }),
      });
      const json = await resp.json();
      if (!resp.ok) {
        setErrorMessage(json?.error || 'Could not save QR settings.');
        return;
      }
      setCustomUrl(json.qrSettings?.custom_url || '');
      setStatusMessage(
        nextUrl
          ? 'Guest QR link and poster text saved for all counter devices.'
          : 'Reset to default guest rental kiosk link for all counter devices.',
      );
      await loadQr();
    } catch {
      setErrorMessage('Could not save QR settings.');
    } finally {
      setSaving(false);
    }
  };

  const handleCopy = async () => {
    if (!qr?.url) return;
    try {
      await navigator.clipboard.writeText(qr.url);
      setCopied(true);
      setStatusMessage('Guest rental link copied to clipboard.');
      setTimeout(() => setCopied(false), 2000);
    } catch {
      setErrorMessage('Could not copy automatically. Select and copy the link above.');
    }
  };

  const handleShare = async () => {
    if (!qr) return;
    setErrorMessage('');
    setStatusMessage('');
    try {
      const shareData: ShareData = {
        title: `${qr.shopName} — ${qr.heading}`,
        text: `${qr.heading}\n${qr.subtitle}\n${qr.url}`,
        url: qr.url,
      };
      if (navigator.share) {
        const posterBlob = await renderQrPosterBlob(qr);
        if (posterBlob && typeof File !== 'undefined') {
          const file = new File([posterBlob], 'guest-qr-poster.png', { type: 'image/png' });
          if (navigator.canShare && navigator.canShare({ files: [file] })) {
            await navigator.share({ ...shareData, files: [file] });
            setStatusMessage('Shared QR poster and link.');
            return;
          }
        }
        await navigator.share(shareData);
        setStatusMessage('Shared guest rental link.');
        return;
      }
      await handleCopy();
    } catch {
      // User dismissed share sheet — ignore quietly
    }
  };

  if (loading && !qr) {
    return <div className="py-12 text-center text-sm text-slate-500">Generating Guest QR code...</div>;
  }

  if (!qr) {
    return (
      <Card className="p-6 text-center text-sm text-[#DC2626]">
        {errorMessage || 'Unable to generate Guest QR code.'}
      </Card>
    );
  }

  const livePreviewQr: QrPayload = {
    ...qr,
    heading: heading.trim() || 'Scan to rent a board',
    subtitle: subtitle.trim() || 'Fill in your rental form on your phone',
  };

  const whatsappHref = buildQrWhatsAppUrl({
    phone: whatsappNumber,
    shopName: qr.shopName,
    heading: livePreviewQr.heading,
    url: qr.url,
  });

  return (
    <div className="space-y-4">
      {statusMessage && (
        <div className="rounded-lg border border-[#16A34A]/30 bg-[#16A34A]/10 px-4 py-2.5 text-xs font-medium text-[#123B50]">
          {statusMessage}
        </div>
      )}
      {errorMessage && (
        <div className="rounded-lg border border-[#DC2626]/30 bg-[#DC2626]/10 px-4 py-2.5 text-xs font-medium text-[#DC2626]">
          {errorMessage}
        </div>
      )}

      <div className="grid grid-cols-1 lg:grid-cols-12 gap-5 items-start">
        {/* LEFT: Printable QR Poster Preview */}
        <div className="lg:col-span-5 space-y-3">
          <Card className="p-6 sm:p-8 text-center space-y-5 bg-white">
            <div className="space-y-1.5">
              <p className="text-[11px] font-bold tracking-[0.14em] uppercase text-[#159A9C]">
                {qr.shopName}
              </p>
              <h3 className="text-2xl font-extrabold text-[#123B50] leading-tight">
                {livePreviewQr.heading}
              </h3>
            </div>

            <div className="mx-auto w-64 max-w-full rounded-2xl border-2 border-[#123B50] p-4 bg-white">
              {qr.pngDataUrl ? (
                <img src={qr.pngDataUrl} alt="Guest rental QR code" className="w-full h-auto block" />
              ) : (
                <div className="w-full" dangerouslySetInnerHTML={{ __html: qr.svg }} />
              )}
            </div>

            <p className="text-sm text-slate-600">{livePreviewQr.subtitle}</p>
          </Card>

          <div className="grid grid-cols-2 gap-2.5">
            <Button onClick={() => printQrPoster(livePreviewQr)} className="w-full">
              <Printer className="w-4 h-4" />
              Print poster
            </Button>
            <Button variant="outline" onClick={() => downloadQrPosterPng(livePreviewQr)} className="w-full bg-white">
              <Download className="w-4 h-4" />
              Download PNG
            </Button>
          </div>

          <div className="grid grid-cols-2 gap-2.5">
            <Button
              size="sm"
              variant="outline"
              onClick={() => downloadQrOnlyPng(livePreviewQr)}
              className="w-full bg-white"
            >
              <Download className="w-3.5 h-3.5" />
              QR image only
            </Button>
            <Button size="sm" variant="outline" onClick={handleShare} className="w-full bg-white">
              <Share2 className="w-3.5 h-3.5" />
              Share QR &amp; link
            </Button>
          </div>
        </div>

        {/* RIGHT: Guest Rental Link, WhatsApp Send & Settings */}
        <div className="lg:col-span-7 space-y-4">
          <Card className="p-5 space-y-4">
            <div>
              <h3 className="text-base font-bold text-[#123B50]">Guest rental link</h3>
              <p className="text-xs text-slate-600 mt-1">
                Guests scan the QR code and fill in the rental form on their own phone. Their request appears in{' '}
                <strong className="text-[#123B50]">QR Queue</strong>.
              </p>
            </div>

            <div className="rounded-xl border border-slate-200 bg-[#F5F7F6] p-4 space-y-2.5">
              <p className="text-[11px] font-bold uppercase tracking-wider text-slate-500">
                Link in the QR code
              </p>
              <a
                href={qr.url}
                target="_blank"
                rel="noreferrer"
                className="block font-mono text-sm font-bold text-[#159A9C] hover:underline break-all"
              >
                {qr.url}
              </a>
              <div className="flex flex-wrap items-center gap-4 pt-1 text-xs font-semibold text-[#123B50]">
                <button
                  type="button"
                  onClick={handleCopy}
                  className="inline-flex items-center gap-1.5 hover:text-[#159A9C] transition-colors"
                >
                  {copied ? <Check className="w-3.5 h-3.5 text-[#16A34A]" /> : <Copy className="w-3.5 h-3.5" />}
                  {copied ? 'Copied!' : 'Copy link'}
                </button>
                <a
                  href={qr.url}
                  target="_blank"
                  rel="noreferrer"
                  className="inline-flex items-center gap-1.5 hover:text-[#159A9C] transition-colors"
                >
                  Open form
                  <ExternalLink className="w-3.5 h-3.5" />
                </a>
              </div>
            </div>

            {/* Send via WhatsApp */}
            <div className="rounded-xl border border-[#16A34A]/25 bg-[#16A34A]/5 p-4 space-y-2.5">
              <FieldLabel>Send QR link on WhatsApp</FieldLabel>
              <div className="flex flex-col sm:flex-row gap-2">
                <Input
                  placeholder="Guest WhatsApp # (optional, e.g. +94 77 123 4567)"
                  value={whatsappNumber}
                  onChange={(e) => setWhatsappNumber(e.target.value)}
                  className="flex-1 bg-white text-xs font-mono"
                />
                <a
                  href={whatsappHref}
                  target="_blank"
                  rel="noreferrer"
                  className="inline-flex items-center justify-center gap-2 rounded-lg bg-[#16A34A] hover:bg-[#15803D] px-4 py-2 text-xs font-semibold text-white transition-colors shrink-0 min-h-[40px]"
                >
                  <MessageCircle className="w-4 h-4" />
                  Send on WhatsApp
                </a>
              </div>
              <p className="text-[11px] text-slate-600">
                Leave the number blank to choose any contact or group inside WhatsApp. Use <strong>Download PNG</strong> or <strong>Share QR &amp; link</strong> to attach the poster image too.
              </p>
            </div>

            {/* Custom Link & Poster Text Settings */}
            <form onSubmit={(e) => handleSave(e)} className="space-y-3 pt-1">
              <div>
                <div className="flex items-center justify-between gap-2 mb-1">
                  <label className="text-[11px] font-bold uppercase tracking-wider text-slate-600">
                    Custom link <span className="font-normal normal-case text-slate-400">(optional — e.g. your website)</span>
                  </label>
                  {isOwner && qr.customUrl && (
                    <button
                      type="button"
                      disabled={saving}
                      onClick={() => handleSave(undefined, '')}
                      className="inline-flex items-center gap-1 text-[11px] font-semibold text-[#159A9C] hover:underline"
                    >
                      <RotateCcw className="w-3 h-3" />
                      Reset to default
                    </button>
                  )}
                </div>
                <div className="flex flex-col sm:flex-row gap-2">
                  <Input
                    placeholder={qr.defaultUrl || 'https://yourshop.com/rent'}
                    value={customUrl}
                    onChange={(e) => setCustomUrl(e.target.value)}
                    disabled={!isOwner || saving}
                    className="flex-1 text-xs font-mono"
                  />
                  <Button type="submit" disabled={!isOwner || saving} className="sm:w-24 shrink-0">
                    {saving ? 'Saving...' : 'Save'}
                  </Button>
                </div>
              </div>

              <div className="grid grid-cols-1 sm:grid-cols-2 gap-3 pt-1">
                <div>
                  <FieldLabel>Poster heading</FieldLabel>
                  <Input
                    value={heading}
                    onChange={(e) => setHeading(e.target.value)}
                    disabled={!isOwner || saving}
                    placeholder="Scan to rent a board"
                    className="text-xs"
                  />
                </div>
                <div>
                  <FieldLabel>Poster subtitle</FieldLabel>
                  <Input
                    value={subtitle}
                    onChange={(e) => setSubtitle(e.target.value)}
                    disabled={!isOwner || saving}
                    placeholder="Fill in your rental form on your phone"
                    className="text-xs"
                  />
                </div>
              </div>

              {!isOwner && (
                <p className="text-[11px] text-slate-500">
                  Only the Owner account can change the QR link and poster wording. You can still print, download, copy, and share the QR code.
                </p>
              )}
            </form>
          </Card>

          <Card className="p-5 space-y-2.5">
            <h3 className="text-sm font-bold text-[#123B50]">Tips</h3>
            <ul className="space-y-1.5 text-xs text-slate-600 list-disc pl-5">
              <li>Test it: scan the printed poster with your own phone before putting it up.</li>
              <li>If you change the link later, reprint the poster — old posters keep the old link.</li>
              <li>The link is saved on the server, so all counter devices automatically show the same QR code.</li>
            </ul>
          </Card>
        </div>
      </div>
    </div>
  );
};
