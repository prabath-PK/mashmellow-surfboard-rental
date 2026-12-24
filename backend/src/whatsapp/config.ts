// WhatsApp Cloud API settings. Secrets come only from server environment
// variables (.env locally, the host's secret store in production) and never
// leave the server; the admin screen only learns whether each one is set.
import { getSetting } from '../utils.ts';

export const DEFAULT_API_VERSION = 'v26.0';
export const DEFAULT_TEMPLATE_LANGUAGE = 'en';
export const PDF_RETENTION_DAYS = 30;
export const MEDIA_RETENTION_DAYS = 7;

export interface WhatsAppEnvConfig {
  accessToken: string;
  phoneNumberId: string;
  businessAccountId: string;
  appSecret: string;
  webhookVerifyToken: string;
  apiVersion: string;
  templateName: string;
  templateLanguage: string;
  /** Graph API address. Only changeable in automated tests. */
  graphBaseUrl: string;
  timeoutMs: number;
  usingLegacyVariables: boolean;
}

/** Owner-editable, non-secret choices saved in the database. */
export interface WhatsAppTemplateSettings {
  invoice_template_name?: string;
  template_language?: string;
}

const TEMPLATE_NAME_RE = /^[a-z0-9_]{1,512}$/;
const LANGUAGE_RE = /^[a-z]{2,3}(_[A-Z]{2})?$/;
const API_VERSION_RE = /^v\d{1,3}\.\d$/;

export function isValidTemplateName(name: string): boolean {
  return TEMPLATE_NAME_RE.test(name);
}

export function isValidTemplateLanguage(code: string): boolean {
  return LANGUAGE_RE.test(code);
}

function env(name: string, source: NodeJS.ProcessEnv): string {
  return (source[name] ?? '').trim();
}

let warnedLegacy = false;

export function readWhatsAppEnv(source: NodeJS.ProcessEnv = process.env): WhatsAppEnvConfig {
  const legacyToken = env('WHATSAPP_ACCESS_TOKEN', source);
  const legacyPhone = env('WHATSAPP_PHONE_NUMBER_ID', source);
  const accessToken = env('META_WHATSAPP_ACCESS_TOKEN', source) || legacyToken;
  const phoneNumberId = env('META_WHATSAPP_PHONE_NUMBER_ID', source) || legacyPhone;
  const usingLegacyVariables =
    (!env('META_WHATSAPP_ACCESS_TOKEN', source) && Boolean(legacyToken)) ||
    (!env('META_WHATSAPP_PHONE_NUMBER_ID', source) && Boolean(legacyPhone));
  if (usingLegacyVariables && !warnedLegacy) {
    warnedLegacy = true;
    console.warn(
      '[whatsapp] WHATSAPP_ACCESS_TOKEN / WHATSAPP_PHONE_NUMBER_ID are deprecated. Rename them to META_WHATSAPP_ACCESS_TOKEN / META_WHATSAPP_PHONE_NUMBER_ID.',
    );
  }

  const rawVersion = env('META_WHATSAPP_API_VERSION', source);
  const apiVersion = API_VERSION_RE.test(rawVersion) ? rawVersion : DEFAULT_API_VERSION;

  // Pointing the client at another address would hand it the access token, so
  // this override is honoured only while the automated tests run.
  const testBase = source.NODE_ENV === 'test' ? env('META_GRAPH_BASE_URL', source) : '';
  const timeout = Number(env('WHATSAPP_API_TIMEOUT_MS', source));

  return {
    accessToken,
    phoneNumberId,
    businessAccountId: env('META_WHATSAPP_BUSINESS_ACCOUNT_ID', source),
    appSecret: env('META_WHATSAPP_APP_SECRET', source),
    webhookVerifyToken: env('META_WHATSAPP_WEBHOOK_VERIFY_TOKEN', source),
    apiVersion,
    templateName: env('WHATSAPP_INVOICE_TEMPLATE_NAME', source),
    templateLanguage: env('WHATSAPP_TEMPLATE_LANGUAGE', source),
    graphBaseUrl: testBase || 'https://graph.facebook.com',
    timeoutMs: Number.isFinite(timeout) && timeout >= 100 && timeout <= 60_000 ? timeout : 15_000,
    usingLegacyVariables,
  };
}

/** Template name and language: the owner's saved choice first, then the environment. */
export function resolveTemplate(cfg: WhatsAppEnvConfig = readWhatsAppEnv()): {
  name: string;
  language: string;
  source: 'settings' | 'environment' | 'default';
} {
  const saved = getSetting<WhatsAppTemplateSettings>('whatsapp_template', {});
  const savedName = (saved.invoice_template_name ?? '').trim();
  const savedLang = (saved.template_language ?? '').trim();
  if (savedName) {
    return { name: savedName, language: savedLang || cfg.templateLanguage || DEFAULT_TEMPLATE_LANGUAGE, source: 'settings' };
  }
  if (cfg.templateName) {
    return { name: cfg.templateName, language: savedLang || cfg.templateLanguage || DEFAULT_TEMPLATE_LANGUAGE, source: 'environment' };
  }
  return { name: '', language: savedLang || cfg.templateLanguage || DEFAULT_TEMPLATE_LANGUAGE, source: 'default' };
}

/** Enough to send: token, phone number ID, WhatsApp Business Account ID and a template name. */
export function isSendingConfigured(cfg: WhatsAppEnvConfig = readWhatsAppEnv()): boolean {
  return Boolean(cfg.accessToken && cfg.phoneNumberId && cfg.businessAccountId && resolveTemplate(cfg).name);
}
