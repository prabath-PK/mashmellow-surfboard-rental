// Types for sending invoices through the WhatsApp Business Cloud API.
// Only safe, non-secret values ever reach the browser.

export type WhatsAppConsent = 'UNKNOWN' | 'OPTED_IN' | 'OPTED_OUT';

/**
 * PENDING: being sent right now. ACCEPTED: Meta accepted it (not yet on the phone).
 * SENT / DELIVERED / READ / FAILED: reported by Meta's status webhook.
 * UNKNOWN: Meta did not answer in time, so it may or may not have gone out.
 */
export type WhatsAppMessageStatus = 'PENDING' | 'ACCEPTED' | 'SENT' | 'DELIVERED' | 'READ' | 'FAILED' | 'UNKNOWN';

export const WHATSAPP_STATUS_LABELS: Record<WhatsAppMessageStatus, string> = {
  PENDING: 'Sending',
  ACCEPTED: 'Accepted by WhatsApp',
  SENT: 'Sent',
  DELIVERED: 'Delivered',
  READ: 'Read',
  FAILED: 'Failed',
  UNKNOWN: 'Unconfirmed',
};

export interface WhatsAppMessageRecord {
  id: number;
  business_id: number;
  rental_id: number | null;
  invoice_id: number | null;
  customer_id: number | null;
  message_type: string;
  recipient_e164: string;
  template_name: string;
  template_language: string;
  document_filename: string;
  document_sha256: string;
  /** True while the private copy of the sent PDF is still kept on the server. */
  document_available: boolean;
  meta_message_id: string | null;
  status: WhatsAppMessageStatus;
  error_code: string | null;
  error_message: string | null;
  sent_by: number | null;
  sent_by_name: string;
  created_at: string;
  updated_at: string;
  accepted_at: string | null;
  sent_at: string | null;
  delivered_at: string | null;
  read_at: string | null;
  failed_at: string | null;
}

/** Everything the "Send via WhatsApp" dialog needs, worked out by the server. */
export interface InvoiceWhatsAppContext {
  invoiceId: number;
  invoiceNumber: string;
  finalized: boolean;
  amount: number;
  balanceDue: number;
  currency: string;
  customerId: number;
  customerName: string;
  /** Stored number, as saved on the customer. */
  storedNumber: string;
  phone: { valid: boolean; e164: string; error?: string };
  consent: WhatsAppConsent;
  consentAt: string | null;
  consentSource: string;
  configured: boolean;
  /** Problems that stop sending right now, in plain words. Empty when ready. */
  blockers: string[];
  canSend: boolean;
  canManageConsent: boolean;
  isOwner: boolean;
  templateName: string;
  templateLanguage: string;
  messages: WhatsAppMessageRecord[];
}

export interface WhatsAppTemplateCheck {
  checkedAt: string;
  found: boolean;
  status?: string;
  category?: string;
  hasDocumentHeader?: boolean;
  bodyParameterCount?: number;
  ok: boolean;
  problems: string[];
}

export interface WhatsAppAdminStatus {
  /** Each value is only "set" or "missing"; secrets are never returned. */
  env: {
    accessToken: boolean;
    phoneNumberId: boolean;
    businessAccountId: boolean;
    appSecret: boolean;
    webhookVerifyToken: boolean;
  };
  usingLegacyVariables: boolean;
  configured: boolean;
  apiVersion: string;
  templateName: string;
  templateLanguage: string;
  /** Where the template name/language came from. */
  templateSource: 'settings' | 'environment' | 'default';
  connection: {
    checkedAt: string | null;
    ok: boolean | null;
    displayPhoneNumber: string | null;
    verifiedName: string | null;
    qualityRating: string | null;
    error: string | null;
  };
  template: WhatsAppTemplateCheck | null;
  webhook: {
    callbackPath: string;
    verifiedAt: string | null;
    lastReceivedAt: string | null;
    lastRejectedAt: string | null;
  };
  retention: { pdfDays: number; mediaDays: number };
}
