// WhatsApp status for the owner's settings screen, the connection test and
// the clean-up of old PDFs and Meta media.
import fs from 'node:fs';
import path from 'node:path';
import { dataDir, db } from '@mashmellow/database';
import type { WhatsAppAdminStatus, WhatsAppTemplateCheck } from '@mashmellow/shared';
import { getSetting } from '../utils.ts';
import { WhatsAppCloudError } from './cloud/index.ts';
import {
  MEDIA_RETENTION_DAYS,
  PDF_RETENTION_DAYS,
  isSendingConfigured,
  readWhatsAppEnv,
  resolveTemplate,
} from './config.ts';
import { checkInvoiceTemplate, cloudClientFor } from './invoiceSender.ts';
import { saveSetting } from './store.ts';

export const WEBHOOK_PATH = '/api/whatsapp/webhook';

interface ConnectionState {
  checkedAt?: string;
  ok?: boolean;
  displayPhoneNumber?: string | null;
  verifiedName?: string | null;
  qualityRating?: string | null;
  error?: string | null;
}

export function getAdminStatus(): WhatsAppAdminStatus {
  const cfg = readWhatsAppEnv();
  const tpl = resolveTemplate(cfg);
  const conn = getSetting<ConnectionState>('whatsapp_connection_state', {});
  const tplCheck = getSetting<(WhatsAppTemplateCheck & { templateName?: string; templateLanguage?: string }) | null>(
    'whatsapp_template_check',
    null,
  );
  const hook = getSetting<{ verifiedAt?: string; lastReceivedAt?: string; lastRejectedAt?: string }>('whatsapp_webhook_state', {});
  const tplCheckCurrent =
    tplCheck && tplCheck.templateName === tpl.name && tplCheck.templateLanguage === tpl.language ? tplCheck : null;
  return {
    env: {
      accessToken: Boolean(cfg.accessToken),
      phoneNumberId: Boolean(cfg.phoneNumberId),
      businessAccountId: Boolean(cfg.businessAccountId),
      appSecret: Boolean(cfg.appSecret),
      webhookVerifyToken: Boolean(cfg.webhookVerifyToken),
    },
    usingLegacyVariables: cfg.usingLegacyVariables,
    configured: isSendingConfigured(cfg),
    apiVersion: cfg.apiVersion,
    templateName: tpl.name,
    templateLanguage: tpl.language,
    templateSource: tpl.source,
    connection: {
      checkedAt: conn.checkedAt ?? null,
      ok: conn.ok ?? null,
      displayPhoneNumber: conn.displayPhoneNumber ?? null,
      verifiedName: conn.verifiedName ?? null,
      qualityRating: conn.qualityRating ?? null,
      error: conn.error ?? null,
    },
    template: tplCheckCurrent
      ? {
          checkedAt: tplCheckCurrent.checkedAt,
          found: tplCheckCurrent.found,
          status: tplCheckCurrent.status,
          category: tplCheckCurrent.category,
          hasDocumentHeader: tplCheckCurrent.hasDocumentHeader,
          bodyParameterCount: tplCheckCurrent.bodyParameterCount,
          ok: tplCheckCurrent.ok,
          problems: tplCheckCurrent.problems,
        }
      : null,
    webhook: {
      callbackPath: WEBHOOK_PATH,
      verifiedAt: hook.verifiedAt ?? null,
      lastReceivedAt: hook.lastReceivedAt ?? null,
      lastRejectedAt: hook.lastRejectedAt ?? null,
    },
    retention: { pdfDays: PDF_RETENTION_DAYS, mediaDays: MEDIA_RETENTION_DAYS },
  };
}

/** Read-only checks against Meta: the phone number, then the template. Sends no message. */
export async function testConnection(): Promise<WhatsAppAdminStatus> {
  const cfg = readWhatsAppEnv();
  const checkedAt = new Date().toISOString();
  if (!cfg.accessToken || !cfg.phoneNumberId) {
    saveSetting('whatsapp_connection_state', {
      checkedAt,
      ok: false,
      error: 'META_WHATSAPP_ACCESS_TOKEN and META_WHATSAPP_PHONE_NUMBER_ID must be set on the server first.',
    });
    return getAdminStatus();
  }
  try {
    const info = await cloudClientFor(cfg).getPhoneNumber();
    saveSetting('whatsapp_connection_state', {
      checkedAt,
      ok: true,
      displayPhoneNumber: info.display_phone_number ?? null,
      verifiedName: info.verified_name ?? null,
      qualityRating: info.quality_rating ?? null,
      error: null,
    });
  } catch (err) {
    saveSetting('whatsapp_connection_state', {
      checkedAt,
      ok: false,
      error: err instanceof WhatsAppCloudError ? err.userMessage : 'Could not reach WhatsApp.',
    });
    return getAdminStatus();
  }
  try {
    await checkInvoiceTemplate(true, cfg);
  } catch (err) {
    saveSetting('whatsapp_template_check', {
      checkedAt,
      found: false,
      ok: false,
      problems: [err instanceof WhatsAppCloudError ? err.userMessage : 'Could not check the template.'],
      templateName: resolveTemplate(cfg).name,
      templateLanguage: resolveTemplate(cfg).language,
    });
  }
  return getAdminStatus();
}

/**
 * Retention: private PDF copies are deleted after PDF_RETENTION_DAYS. Media
 * uploaded to Meta is deleted when a send failed, or after
 * MEDIA_RETENTION_DAYS (Meta removes it after 30 days anyway).
 */
export async function runRetention(): Promise<{ filesDeleted: number; mediaDeleted: number }> {
  let filesDeleted = 0;
  let mediaDeleted = 0;

  const oldFiles = db
    .prepare(
      `SELECT id, document_path FROM whatsapp_messages
       WHERE document_path IS NOT NULL AND created_at < datetime('now', ?)`,
    )
    .all(`-${PDF_RETENTION_DAYS} days`) as Array<{ id: number; document_path: string }>;
  const root = path.resolve(dataDir, 'private', 'whatsapp');
  for (const f of oldFiles) {
    const abs = path.resolve(dataDir, f.document_path);
    if (abs.startsWith(root + path.sep)) {
      try {
        fs.unlinkSync(abs);
      } catch (err) {
        if ((err as NodeJS.ErrnoException).code !== 'ENOENT') {
          console.warn(`[whatsapp] could not delete ${f.document_path}: ${(err as Error).message}`);
          continue;
        }
      }
    }
    db.prepare(
      "UPDATE whatsapp_messages SET document_path = NULL, document_deleted_at = datetime('now') WHERE id = ?",
    ).run(f.id);
    filesDeleted++;
  }

  const cfg = readWhatsAppEnv();
  if (cfg.accessToken && cfg.phoneNumberId) {
    const media = db
      .prepare(
        `SELECT id, meta_media_id FROM whatsapp_messages
         WHERE meta_media_id IS NOT NULL AND meta_media_deleted_at IS NULL
           AND (status = 'FAILED' OR created_at < datetime('now', ?))
         ORDER BY id ASC LIMIT 50`,
      )
      .all(`-${MEDIA_RETENTION_DAYS} days`) as Array<{ id: number; meta_media_id: string }>;
    const client = cloudClientFor(cfg);
    for (const m of media) {
      try {
        await client.deleteMedia(m.meta_media_id);
        db.prepare("UPDATE whatsapp_messages SET meta_media_deleted_at = datetime('now') WHERE id = ?").run(m.id);
        mediaDeleted++;
      } catch (err) {
        console.warn(`[whatsapp] media clean-up paused: ${err instanceof WhatsAppCloudError ? err.message : (err as Error).message}`);
        break; // try the rest next time
      }
    }
  }
  if (filesDeleted || mediaDeleted) console.info(`[whatsapp] retention: ${filesDeleted} PDF copies and ${mediaDeleted} media removed`);
  return { filesDeleted, mediaDeleted };
}

let retentionTimer: NodeJS.Timeout | null = null;

/** Runs the clean-up a minute after start-up, then every 6 hours. */
export function scheduleRetention(): void {
  if (retentionTimer) return;
  const run = () => void runRetention().catch((err) => console.warn(`[whatsapp] retention failed: ${(err as Error).message}`));
  setTimeout(run, 60_000).unref();
  retentionTimer = setInterval(run, 6 * 60 * 60 * 1000);
  retentionTimer.unref();
}
