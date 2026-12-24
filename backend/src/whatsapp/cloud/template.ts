// Checks that an approved template fits a "document header + body fields"
// message, and builds its components. Reusable; no app imports.
import type { MessageTemplate } from './client.ts';

export interface TemplateRequirements {
  category: 'UTILITY' | 'MARKETING' | 'AUTHENTICATION';
  headerFormat: 'DOCUMENT' | 'IMAGE' | 'VIDEO' | 'TEXT' | 'NONE';
  bodyParameterCount: number;
}

export interface TemplateValidation {
  ok: boolean;
  problems: string[];
  status: string;
  category: string;
  hasDocumentHeader: boolean;
  bodyParameterCount: number;
}

/** Number of distinct {{1}}, {{2}} ... placeholders in a text. */
export function countPositionalPlaceholders(text: string): number {
  const nums = new Set<number>();
  for (const m of text.matchAll(/\{\{\s*(\d+)\s*\}\}/g)) nums.add(Number(m[1]));
  return nums.size;
}

export function validateTemplate(tpl: MessageTemplate, req: TemplateRequirements): TemplateValidation {
  const problems: string[] = [];
  const header = tpl.components.find((c) => c.type?.toUpperCase() === 'HEADER');
  const body = tpl.components.find((c) => c.type?.toUpperCase() === 'BODY');
  const headerFormat = (header?.format ?? 'NONE').toUpperCase();
  const bodyText = String(body?.text ?? '');
  const bodyCount = countPositionalPlaceholders(bodyText);

  if (tpl.status !== 'APPROVED') {
    problems.push(`Template "${tpl.name}" is ${tpl.status.toLowerCase()}, not approved. Wait for Meta's approval.`);
  }
  if (tpl.category !== req.category) {
    problems.push(`Template category is ${tpl.category}; it must be ${req.category}.`);
  }
  if (headerFormat !== req.headerFormat) {
    problems.push(
      req.headerFormat === 'DOCUMENT'
        ? 'Template needs a Document header so the PDF can be attached.'
        : `Template header must be ${req.headerFormat}.`,
    );
  }
  if ((tpl.parameter_format ?? 'POSITIONAL').toUpperCase() === 'NAMED' || /\{\{\s*[a-z_]+\s*\}\}/i.test(bodyText)) {
    problems.push('Template body must use numbered fields like {{1}}, {{2}}, {{3}}, not named fields.');
  } else if (bodyCount !== req.bodyParameterCount) {
    problems.push(
      `Template body has ${bodyCount} field${bodyCount === 1 ? '' : 's'}; it needs exactly ${req.bodyParameterCount} ({{1}} guest name, {{2}} invoice number, {{3}} amount).`,
    );
  }
  return {
    ok: problems.length === 0,
    problems,
    status: tpl.status,
    category: tpl.category,
    hasDocumentHeader: headerFormat === 'DOCUMENT',
    bodyParameterCount: bodyCount,
  };
}

/** Components for a template with a document header and positional body fields. */
export function buildDocumentTemplateComponents(p: {
  mediaId: string;
  filename: string;
  bodyParams: string[];
}): unknown[] {
  return [
    {
      type: 'header',
      parameters: [{ type: 'document', document: { id: p.mediaId, filename: p.filename } }],
    },
    {
      type: 'body',
      // WhatsApp rejects new lines, tabs and 4+ spaces inside template fields.
      parameters: p.bodyParams.map((text) => ({
        type: 'text',
        text: String(text).replace(/[\r\n\t]+/g, ' ').replace(/ {4,}/g, '   ').trim().slice(0, 1024) || '-',
      })),
    },
  ];
}
