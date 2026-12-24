import React, { useCallback, useEffect, useState } from 'react';
import { CheckCircle2, CircleSlash, Copy, PlugZap, RefreshCw, XCircle } from 'lucide-react';
import type { WhatsAppAdminStatus } from '@mashmellow/shared';
import { formatDateTime } from '../lib/utils.ts';
import { Button, Card, FieldLabel, Input } from './ui/primitives.tsx';

const ENV_NAMES: Array<[keyof WhatsAppAdminStatus['env'], string, string]> = [
  ['accessToken', 'META_WHATSAPP_ACCESS_TOKEN', 'Access token'],
  ['phoneNumberId', 'META_WHATSAPP_PHONE_NUMBER_ID', 'Phone number ID'],
  ['businessAccountId', 'META_WHATSAPP_BUSINESS_ACCOUNT_ID', 'WhatsApp Business Account ID'],
  ['appSecret', 'META_WHATSAPP_APP_SECRET', 'App secret (webhook signatures)'],
  ['webhookVerifyToken', 'META_WHATSAPP_WEBHOOK_VERIFY_TOKEN', 'Webhook verify token'],
];

const Dot: React.FC<{ ok: boolean | null }> = ({ ok }) =>
  ok === null ? (
    <CircleSlash className="w-4 h-4 text-slate-400 shrink-0" />
  ) : ok ? (
    <CheckCircle2 className="w-4 h-4 text-[#16A34A] shrink-0" />
  ) : (
    <XCircle className="w-4 h-4 text-[#DC2626] shrink-0" />
  );

/**
 * WhatsApp Cloud API status for the owner: which server settings are present
 * (never their values), the business number, the invoice template, webhook
 * activity and a read-only connection test.
 */
export const WhatsAppSettingsPanel: React.FC<{ authToken: string; isOwner: boolean }> = ({ authToken, isOwner }) => {
  const [status, setStatus] = useState<WhatsAppAdminStatus | null>(null);
  const [error, setError] = useState('');
  const [busy, setBusy] = useState(false);
  const [tplName, setTplName] = useState('');
  const [tplLang, setTplLang] = useState('');
  const [saved, setSaved] = useState('');
  const [copied, setCopied] = useState(false);

  const authedFetch = useCallback(
    (url: string, init: RequestInit = {}) => {
      const headers = new Headers(init.headers);
      headers.set('Authorization', `Bearer ${authToken}`);
      if (init.body) headers.set('Content-Type', 'application/json');
      return fetch(url, { ...init, headers });
    },
    [authToken],
  );

  const apply = (s: WhatsAppAdminStatus) => {
    setStatus(s);
    setTplName(s.templateSource === 'settings' ? s.templateName : '');
    setTplLang(s.templateSource === 'settings' ? s.templateLanguage : '');
  };

  const load = useCallback(async () => {
    const resp = await authedFetch('/api/admin/whatsapp/status');
    const data = await resp.json().catch(() => ({}));
    if (!resp.ok) {
      setError(data.error || 'Could not load WhatsApp status.');
      return;
    }
    setError('');
    apply(data as WhatsAppAdminStatus);
  }, [authedFetch]);

  useEffect(() => {
    void load();
  }, [load]);

  const test = async () => {
    setBusy(true);
    setError('');
    try {
      const resp = await authedFetch('/api/admin/whatsapp/test', { method: 'POST' });
      const data = await resp.json().catch(() => ({}));
      if (!resp.ok) setError(data.error || 'Connection test failed.');
      else apply(data as WhatsAppAdminStatus);
    } finally {
      setBusy(false);
    }
  };

  const saveTemplate = async (e: React.FormEvent) => {
    e.preventDefault();
    setBusy(true);
    setSaved('');
    setError('');
    try {
      const resp = await authedFetch('/api/admin/whatsapp/settings', {
        method: 'PUT',
        body: JSON.stringify({ templateName: tplName.trim(), templateLanguage: tplLang.trim() }),
      });
      const data = await resp.json().catch(() => ({}));
      if (!resp.ok) setError(data.error || 'Could not save.');
      else {
        apply(data as WhatsAppAdminStatus);
        setSaved('Saved. Use Test connection to check the template with Meta.');
      }
    } finally {
      setBusy(false);
    }
  };

  const callbackUrl = `${window.location.origin}${status?.webhook.callbackPath ?? '/api/whatsapp/webhook'}`;

  return (
    <Card className="p-6 space-y-4">
      <div className="flex flex-wrap items-start justify-between gap-3">
        <div>
          <h3 className="text-sm font-bold text-[#123B50]">WhatsApp Cloud API (invoice PDFs)</h3>
          <p className="text-xs text-slate-500 mt-0.5">
            Invoices are sent from your business WhatsApp number through Meta's official API. Secret values stay on the server and are
            never shown here.
          </p>
        </div>
        <div className="flex items-center gap-2">
          <Button size="sm" variant="outline" onClick={() => void load()} disabled={busy}>
            <RefreshCw className="w-3.5 h-3.5" /> Refresh
          </Button>
          {isOwner && (
            <Button size="sm" onClick={() => void test()} disabled={busy}>
              <PlugZap className="w-3.5 h-3.5" /> {busy ? 'Checking...' : 'Test connection'}
            </Button>
          )}
        </div>
      </div>

      {error && <p className="rounded-md border border-[#DC2626]/30 bg-[#DC2626]/5 px-3 py-2 text-xs text-[#DC2626]">{error}</p>}

      {status && (
        <div className="grid grid-cols-1 lg:grid-cols-2 gap-4 text-xs">
          <div className="space-y-3">
            <div className="rounded-lg border border-slate-200 p-3 space-y-2">
              <p className="font-semibold text-[#123B50] flex items-center gap-2">
                <Dot ok={status.configured} />
                {status.configured ? 'Ready to send (server settings present)' : 'Not set up yet: invoices cannot be sent'}
              </p>
              <ul className="space-y-1">
                {ENV_NAMES.map(([k, envName, label]) => (
                  <li key={k} className="flex items-center gap-2">
                    <Dot ok={status.env[k]} />
                    <span>{label}</span>
                    <code className="ml-auto text-[10px] text-slate-500">{envName}</code>
                    <span className={status.env[k] ? 'text-[#16A34A]' : 'text-[#DC2626]'}>{status.env[k] ? 'set' : 'missing'}</span>
                  </li>
                ))}
              </ul>
              <p className="text-slate-500">API version: {status.apiVersion}</p>
              {status.usingLegacyVariables && (
                <p className="text-[#B45309]">
                  The server uses the old WHATSAPP_ACCESS_TOKEN / WHATSAPP_PHONE_NUMBER_ID names. Rename them to the META_ names above.
                </p>
              )}
            </div>

            <div className="rounded-lg border border-slate-200 p-3 space-y-1.5">
              <p className="font-semibold text-[#123B50] flex items-center gap-2">
                <Dot ok={status.connection.ok} /> Connection to WhatsApp
              </p>
              {status.connection.checkedAt ? (
                <>
                  {status.connection.ok ? (
                    <p>
                      Business number <strong className="font-mono">{status.connection.displayPhoneNumber ?? '—'}</strong>
                      {status.connection.verifiedName ? ` (${status.connection.verifiedName})` : ''}
                      {status.connection.qualityRating ? ` · quality ${status.connection.qualityRating}` : ''}
                    </p>
                  ) : (
                    <p className="text-[#DC2626]">{status.connection.error}</p>
                  )}
                  <p className="text-slate-500">Last checked {formatDateTime(status.connection.checkedAt)}</p>
                </>
              ) : (
                <p className="text-slate-500">Not tested yet. The test only reads your number and template; it sends no message.</p>
              )}
            </div>
          </div>

          <div className="space-y-3">
            <div className="rounded-lg border border-slate-200 p-3 space-y-2">
              <p className="font-semibold text-[#123B50] flex items-center gap-2">
                <Dot ok={status.template ? status.template.ok : null} /> Invoice template
              </p>
              <p>
                <code className="font-mono">{status.templateName || '(none)'}</code> · language <code>{status.templateLanguage}</code>
                <span className="text-slate-500">
                  {' '}
                  (
                  {status.templateSource === 'settings'
                    ? 'set here'
                    : status.templateSource === 'environment'
                      ? 'from WHATSAPP_INVOICE_TEMPLATE_NAME'
                      : 'not set'}
                  )
                </span>
              </p>
              {status.template ? (
                status.template.ok ? (
                  <p className="text-[#16A34A]">Approved Utility template with a PDF document header and 3 fields.</p>
                ) : (
                  <ul className="text-[#B45309] space-y-0.5">
                    {status.template.problems.map((p) => (
                      <li key={p}>• {p}</li>
                    ))}
                  </ul>
                )
              ) : (
                <p className="text-slate-500">Not checked yet. Use Test connection.</p>
              )}
              {isOwner && (
                <form onSubmit={saveTemplate} className="grid grid-cols-1 sm:grid-cols-[1fr_120px_auto] gap-2 items-end pt-1">
                  <div>
                    <FieldLabel>Template name</FieldLabel>
                    <Input
                      value={tplName}
                      onChange={(e) => setTplName(e.target.value)}
                      placeholder="use server default"
                      spellCheck={false}
                    />
                  </div>
                  <div>
                    <FieldLabel>Language</FieldLabel>
                    <Input value={tplLang} onChange={(e) => setTplLang(e.target.value)} placeholder="en" spellCheck={false} />
                  </div>
                  <Button type="submit" size="sm" variant="outline" disabled={busy}>
                    Save
                  </Button>
                </form>
              )}
              {saved && <p className="text-[#16A34A]">{saved}</p>}
              <p className="text-slate-500">
                The template needs a Document header and a body with {'{{1}}'} guest name, {'{{2}}'} invoice number and {'{{3}}'} amount.
              </p>
            </div>

            <div className="rounded-lg border border-slate-200 p-3 space-y-1.5">
              <p className="font-semibold text-[#123B50] flex items-center gap-2">
                <Dot ok={status.webhook.lastReceivedAt ? true : status.webhook.verifiedAt ? true : null} /> Delivery updates (webhook)
              </p>
              <div className="flex items-center gap-2">
                <code className="font-mono text-[11px] break-all">{callbackUrl}</code>
                <button
                  type="button"
                  onClick={() => {
                    void navigator.clipboard?.writeText(callbackUrl);
                    setCopied(true);
                    setTimeout(() => setCopied(false), 1500);
                  }}
                  className="text-[#159A9C]"
                  aria-label="Copy callback URL"
                >
                  <Copy className="w-3.5 h-3.5" />
                </button>
                {copied && <span className="text-[#16A34A]">copied</span>}
              </div>
              <p className="text-slate-500">
                Callback URL for Meta (must be public HTTPS). Verified: {status.webhook.verifiedAt ? formatDateTime(status.webhook.verifiedAt) : 'not yet'} ·
                Last update received: {status.webhook.lastReceivedAt ? formatDateTime(status.webhook.lastReceivedAt) : 'none yet'}
                {status.webhook.lastRejectedAt ? ` · Last rejected request: ${formatDateTime(status.webhook.lastRejectedAt)}` : ''}
              </p>
            </div>

            <p className="text-slate-500">
              Retention: copies of sent PDFs are kept privately for {status.retention.pdfDays} days; uploaded media is removed from Meta
              after {status.retention.mediaDays} days.
            </p>
          </div>
        </div>
      )}
    </Card>
  );
};
