// Minimal WhatsApp Business Cloud API client (official Meta Graph API).
// Reusable: takes its settings as arguments and has no database or app
// imports. Uses Node's built-in fetch, FormData and Blob; no extra packages.
import { WhatsAppCloudError, errorFromGraphResponse } from './errors.ts';

export interface CloudClientOptions {
  accessToken: string;
  phoneNumberId: string;
  businessAccountId?: string;
  /** e.g. "v26.0" */
  apiVersion: string;
  baseUrl?: string;
  timeoutMs?: number;
  fetchImpl?: typeof fetch;
}

export interface PhoneNumberInfo {
  id: string;
  display_phone_number?: string;
  verified_name?: string;
  quality_rating?: string;
  code_verification_status?: string;
}

export interface TemplateComponent {
  type: string; // HEADER | BODY | FOOTER | BUTTONS
  format?: string; // for HEADER: TEXT | IMAGE | VIDEO | DOCUMENT | LOCATION
  text?: string;
  [key: string]: unknown;
}

export interface MessageTemplate {
  id: string;
  name: string;
  language: string;
  status: string; // APPROVED | PENDING | REJECTED | PAUSED | DISABLED ...
  category: string; // UTILITY | MARKETING | AUTHENTICATION
  parameter_format?: string; // POSITIONAL | NAMED
  components: TemplateComponent[];
}

export interface SendTemplateParams {
  /** E.164 with or without "+". */
  to: string;
  templateName: string;
  languageCode: string;
  components: unknown[];
  /** Echoed back in status webhooks; lets a timed-out send be matched later. */
  bizOpaqueCallbackData?: string;
}

/** Connection-level errors that prove nothing reached Meta. */
const NOT_SENT_CODES = new Set(['ENOTFOUND', 'EAI_AGAIN', 'ECONNREFUSED', 'EHOSTUNREACH', 'ENETUNREACH', 'CERT_HAS_EXPIRED']);

export function createCloudClient(opts: CloudClientOptions) {
  const base = (opts.baseUrl ?? 'https://graph.facebook.com').replace(/\/+$/, '');
  const timeoutMs = opts.timeoutMs ?? 15_000;
  const doFetch = opts.fetchImpl ?? fetch;

  async function call<T>(method: string, path: string, body?: RequestInit['body'], contentType?: string): Promise<T> {
    const headers: Record<string, string> = { Authorization: `Bearer ${opts.accessToken}` };
    if (contentType) headers['Content-Type'] = contentType;
    let resp: Response;
    try {
      resp = await doFetch(`${base}/${opts.apiVersion}/${path}`, {
        method,
        headers,
        body,
        signal: AbortSignal.timeout(timeoutMs),
      });
    } catch (err) {
      const name = (err as { name?: string })?.name ?? '';
      if (name === 'TimeoutError' || name === 'AbortError') {
        throw new WhatsAppCloudError({
          kind: 'TIMEOUT',
          message: `Graph API ${method} ${path.split('?')[0]} timed out after ${timeoutMs} ms`,
          userMessage: `WhatsApp did not answer within ${Math.round(timeoutMs / 1000)} seconds.`,
          maybeProcessed: true,
        });
      }
      const causeCode = String((err as { cause?: { code?: string } })?.cause?.code ?? '');
      throw new WhatsAppCloudError({
        kind: 'NETWORK',
        message: `Graph API ${method} ${path.split('?')[0]} network error ${causeCode || name}`,
        userMessage: 'Could not reach WhatsApp. Check the server internet connection and try again.',
        maybeProcessed: !NOT_SENT_CODES.has(causeCode),
      });
    }

    const text = await resp.text().catch(() => '');
    let json: unknown = null;
    if (text) {
      try {
        json = JSON.parse(text);
      } catch {
        json = null;
      }
    }
    if (!resp.ok) throw errorFromGraphResponse(resp.status, json);
    if (json === null && text) {
      throw new WhatsAppCloudError({
        kind: 'INVALID_RESPONSE',
        message: `Graph API ${method} ${path.split('?')[0]} returned non-JSON`,
        userMessage: 'WhatsApp returned an unexpected answer.',
        maybeProcessed: true,
      });
    }
    return json as T;
  }

  return {
    /** Uploads a file to Meta and returns its media ID (kept by Meta for up to 30 days). */
    async uploadMedia(file: { data: Buffer; mimeType: string; filename: string }): Promise<{ id: string }> {
      const form = new FormData();
      form.append('messaging_product', 'whatsapp');
      form.append('type', file.mimeType);
      form.append('file', new Blob([new Uint8Array(file.data)], { type: file.mimeType }), file.filename);
      const out = await call<{ id?: string }>('POST', `${encodeURIComponent(opts.phoneNumberId)}/media`, form);
      if (!out?.id) {
        throw new WhatsAppCloudError({
          kind: 'INVALID_RESPONSE',
          message: 'Media upload returned no id',
          userMessage: 'WhatsApp accepted the upload but returned no media ID.',
          maybeProcessed: false,
        });
      }
      return { id: out.id };
    },

    /** Sends an approved template message. Returns Meta's message ID ("wamid..."). */
    async sendTemplate(p: SendTemplateParams): Promise<{ messageId: string; waId: string | null }> {
      const payload: Record<string, unknown> = {
        messaging_product: 'whatsapp',
        recipient_type: 'individual',
        to: p.to.replace(/[^\d]/g, ''),
        type: 'template',
        template: { name: p.templateName, language: { code: p.languageCode }, components: p.components },
      };
      if (p.bizOpaqueCallbackData) payload.biz_opaque_callback_data = p.bizOpaqueCallbackData.slice(0, 512);
      const out = await call<{ messages?: Array<{ id?: string }>; contacts?: Array<{ wa_id?: string }> }>(
        'POST',
        `${encodeURIComponent(opts.phoneNumberId)}/messages`,
        JSON.stringify(payload),
        'application/json',
      );
      const messageId = out?.messages?.[0]?.id;
      if (!messageId) {
        throw new WhatsAppCloudError({
          kind: 'INVALID_RESPONSE',
          message: 'Send returned no message id',
          userMessage: 'WhatsApp answered without a message ID, so the send could not be confirmed.',
          maybeProcessed: true,
        });
      }
      return { messageId, waId: out.contacts?.[0]?.wa_id ?? null };
    },

    /** Read-only check of the business phone number. Sends nothing. */
    async getPhoneNumber(): Promise<PhoneNumberInfo> {
      return call<PhoneNumberInfo>(
        'GET',
        `${encodeURIComponent(opts.phoneNumberId)}?fields=display_phone_number,verified_name,quality_rating,code_verification_status`,
      );
    },

    /** Finds a template by exact name and language in the WhatsApp Business Account. */
    async getTemplate(name: string, language: string): Promise<MessageTemplate | null> {
      if (!opts.businessAccountId) {
        throw new WhatsAppCloudError({
          kind: 'API',
          message: 'No WhatsApp Business Account ID configured',
          userMessage: 'META_WHATSAPP_BUSINESS_ACCOUNT_ID is not set, so the template cannot be checked.',
          maybeProcessed: false,
        });
      }
      const q = new URLSearchParams({
        name,
        fields: 'id,name,language,status,category,parameter_format,components',
        limit: '100',
      });
      const out = await call<{ data?: MessageTemplate[] }>(
        'GET',
        `${encodeURIComponent(opts.businessAccountId)}/message_templates?${q.toString()}`,
      );
      // The name filter is a partial match, so pick the exact one.
      return out?.data?.find((t) => t.name === name && t.language === language) ?? null;
    },

    /** Deletes uploaded media from Meta. A media ID that is already gone counts as deleted. */
    async deleteMedia(mediaId: string): Promise<void> {
      try {
        await call('DELETE', `${encodeURIComponent(mediaId)}?phone_number_id=${encodeURIComponent(opts.phoneNumberId)}`);
      } catch (err) {
        if (err instanceof WhatsAppCloudError && (err.httpStatus === 404 || err.code === 100)) return;
        throw err;
      }
    },
  };
}

export type CloudClient = ReturnType<typeof createCloudClient>;
