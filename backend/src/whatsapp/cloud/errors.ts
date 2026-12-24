// Errors from the WhatsApp Cloud API, turned into messages staff can act on.
// Part of the reusable cloud module: no database or app imports.

export type CloudErrorKind = 'API' | 'TIMEOUT' | 'NETWORK' | 'INVALID_RESPONSE';

export class WhatsAppCloudError extends Error {
  readonly kind: CloudErrorKind;
  readonly httpStatus?: number;
  readonly code?: number;
  readonly subcode?: number;
  readonly fbtraceId?: string;
  /** Short message for staff. Never contains credentials. */
  readonly userMessage: string;
  /**
   * True when the request may have reached Meta before it failed (timeout or a
   * dropped connection). A send that fails like this must not be retried
   * automatically, since the guest may already have the message.
   */
  readonly maybeProcessed: boolean;

  constructor(init: {
    kind: CloudErrorKind;
    message: string;
    userMessage: string;
    maybeProcessed: boolean;
    httpStatus?: number;
    code?: number;
    subcode?: number;
    fbtraceId?: string;
  }) {
    super(init.message);
    this.name = 'WhatsAppCloudError';
    this.kind = init.kind;
    this.userMessage = init.userMessage;
    this.maybeProcessed = init.maybeProcessed;
    this.httpStatus = init.httpStatus;
    this.code = init.code;
    this.subcode = init.subcode;
    this.fbtraceId = init.fbtraceId;
  }

  /** "131047" style code for storage, or the kind when there is no Meta code. */
  get codeLabel(): string {
    return this.code !== undefined ? String(this.code) : this.kind;
  }
}

const KNOWN_CODES: Record<number, string> = {
  0: 'WhatsApp could not authenticate the request. Check the access token.',
  3: 'The access token does not have permission for this action (needs whatsapp_business_messaging).',
  10: 'The access token does not have permission for this action (needs whatsapp_business_messaging).',
  100: 'WhatsApp rejected a value in the request. Check the phone number ID and template settings.',
  190: 'The WhatsApp access token has expired or is invalid. Create a new system-user token in Meta Business Manager.',
  200: 'The access token does not have permission for this action.',
  368: 'The business account is temporarily blocked by Meta for policy reasons.',
  4: 'Too many requests to WhatsApp. Wait a few minutes and try again.',
  80007: 'WhatsApp rate limit reached for this business account. Wait a few minutes and try again.',
  130429: 'WhatsApp sending limit reached. Wait a few minutes and try again.',
  130472: "The guest's number is part of a WhatsApp experiment and could not receive this message.",
  131000: 'WhatsApp had an internal error. Try again in a few minutes.',
  131005: 'The access token is not allowed to send from this phone number.',
  131008: 'A required value is missing from the message.',
  131009: 'A value in the message is not valid (often the document or a template field).',
  131016: 'WhatsApp is temporarily unavailable. Try again shortly.',
  131021: 'The recipient is the business number itself.',
  131026:
    'The message could not be delivered. The number may not be on WhatsApp, or the guest needs to update WhatsApp or accept the latest terms.',
  131031: 'The WhatsApp business account is locked. Check Meta Business Manager.',
  131042: 'There is a payment problem on the WhatsApp business account. Check billing in Meta Business Manager.',
  131045: 'The business phone number is not registered with the Cloud API.',
  131047: 'More than 24 hours have passed since the guest last replied, so only an approved template can be sent.',
  131048: 'Message blocked by WhatsApp spam limits for this number. Wait before sending more.',
  131049: 'WhatsApp chose not to deliver this message to keep the guest experience healthy. Try again later.',
  131050: 'The guest has stopped marketing messages from this business.',
  131051: 'WhatsApp does not support this message type.',
  131052: 'WhatsApp could not download the uploaded PDF.',
  131053: 'WhatsApp could not process the uploaded PDF.',
  131056: 'Too many messages to this guest in a short time. Wait a minute and try again.',
  132000: 'The number of template fields does not match the approved template.',
  132001: 'The template does not exist in that language, or is not approved yet.',
  132005: 'The template text is too long after filling in the fields.',
  132007: 'The template content breaks WhatsApp policy.',
  132012: 'A template field has the wrong format (for example the document header).',
  132015: 'The template is paused because of low quality ratings.',
  132016: 'The template is disabled because of low quality ratings.',
  133010: 'The business phone number is not registered with the Cloud API.',
};

/** Plain-language explanation for a Meta error code. */
export function describeMetaError(code: number | undefined, fallback: string): string {
  if (code !== undefined && KNOWN_CODES[code]) return KNOWN_CODES[code];
  const clean = (fallback || '').replace(/\s+/g, ' ').trim().slice(0, 300);
  return clean ? `WhatsApp error: ${clean}` : 'WhatsApp returned an error.';
}

/** Error from a Graph API JSON error body, e.g. { error: { message, code, error_subcode, fbtrace_id } }. */
export function errorFromGraphResponse(httpStatus: number, body: unknown): WhatsAppCloudError {
  const err = (body as { error?: Record<string, unknown> } | null)?.error ?? {};
  const code = typeof err.code === 'number' ? err.code : undefined;
  const subcode = typeof err.error_subcode === 'number' ? err.error_subcode : undefined;
  const details =
    typeof (err.error_data as { details?: unknown } | undefined)?.details === 'string'
      ? String((err.error_data as { details: string }).details)
      : '';
  const message = typeof err.message === 'string' ? err.message : `HTTP ${httpStatus}`;
  return new WhatsAppCloudError({
    kind: 'API',
    message: `Graph API ${httpStatus}${code !== undefined ? ` code ${code}` : ''}: ${message}${details ? ` (${details})` : ''}`,
    userMessage: describeMetaError(code, details || message),
    maybeProcessed: false,
    httpStatus,
    code,
    subcode,
    fbtraceId: typeof err.fbtrace_id === 'string' ? err.fbtrace_id : undefined,
  });
}
