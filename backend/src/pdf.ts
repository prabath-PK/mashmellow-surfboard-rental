import PDFDocument from 'pdfkit';
import type { RentalDetail } from '@mashmellow/shared';
import { periodLabel } from '@mashmellow/shared';
import { getSetting } from './utils.ts';

function formatMoney(amount: number, currency: string): string {
  if (currency === 'LKR') {
    return `LKR ${amount.toLocaleString('en-US', { minimumFractionDigits: 0, maximumFractionDigits: 0 })}`;
  }
  return `$${amount.toLocaleString('en-US', { minimumFractionDigits: 2, maximumFractionDigits: 2 })}`;
}

export function generateInvoicePdfBuffer(rental: RentalDetail): Promise<Buffer> {
  return new Promise((resolve, reject) => {
    const doc = new PDFDocument({ margin: 48, size: 'A4' });
    const chunks: Buffer[] = [];
    doc.on('data', (chunk: Buffer) => chunks.push(chunk));
    doc.on('end', () => resolve(Buffer.concat(chunks)));
    doc.on('error', reject);

    const shop = getSetting('shop_profile', {
      shop_name: 'Mashmellow Surfboard Rental',
      location_name: '',
      phone_whatsapp: '',
      business_email: '',
      tax_id: '',
      invoice_footer: '',
    });
    const inv = rental.invoice;
    const currency = rental.currency;

    // Header
    doc.fillColor('#159A9C').fontSize(20).font('Helvetica-Bold').text(shop.shop_name, 48, 48);
    doc.fillColor('#475569').fontSize(9).font('Helvetica');
    if (shop.location_name) doc.text(shop.location_name, 48, 72);
    const contactParts: string[] = [];
    if (shop.phone_whatsapp) contactParts.push(`WhatsApp: ${shop.phone_whatsapp}`);
    if (shop.business_email) contactParts.push(shop.business_email);
    if (shop.tax_id) contactParts.push(`Reg/Tax: ${shop.tax_id}`);
    if (contactParts.length) doc.text(contactParts.join(' · '), 48, 85);

    doc.fillColor('#0F172A').fontSize(16).font('Helvetica-Bold').text('RENTAL INVOICE', 360, 48, { align: 'right' });
    doc.fontSize(10).font('Helvetica').fillColor('#334155');
    doc.text(`Invoice #: ${inv?.invoice_number ?? rental.rental_code}`, 360, 70, { align: 'right' });
    doc.text(`Rental Code: ${rental.rental_code}`, 360, 84, { align: 'right' });
    doc.text(`Status: ${inv?.status ?? 'ISSUED'}`, 360, 98, { align: 'right' });
    doc.text(`Currency: ${currency} (1 USD = ${rental.exchange_rate_lkr_per_usd} LKR)`, 320, 112, { align: 'right' });

    doc.moveTo(48, 134).lineTo(547, 134).strokeColor('#E2E8F0').stroke();

    // Customer & Rental Period
    doc.fillColor('#0F172A').fontSize(10).font('Helvetica-Bold').text('Billed To:', 48, 150);
    doc.font('Helvetica').fillColor('#334155').fontSize(9.5);
    doc.text(rental.customer.full_name, 48, 165);
    doc.text(`WhatsApp: ${rental.customer.whatsapp_e164}`, 48, 179);
    if (rental.customer.email) doc.text(`Email: ${rental.customer.email}`, 48, 193);
    if (rental.customer.passport_or_id) doc.text(`ID / Passport: ${rental.customer.passport_or_id}`, 48, 207);

    doc.fillColor('#0F172A').fontSize(10).font('Helvetica-Bold').text('Rental Schedule:', 330, 150);
    doc.font('Helvetica').fillColor('#334155').fontSize(9.5);
    doc.text(`Start: ${new Date(rental.start_time).toLocaleString()}`, 330, 165);
    doc.text(`Expected Return: ${new Date(rental.expected_return_time).toLocaleString()}`, 330, 179);
    if (rental.actual_return_time) {
      doc.text(`Actual Return: ${new Date(rental.actual_return_time).toLocaleString()}`, 330, 193);
    }
    doc.text(`Loyalty Tier: ${rental.customer.current_tier_name ?? 'Wave Starter'} (${rental.customer.discount_percent ?? 0}%)`, 330, 207);

    // Table Header
    let y = 240;
    doc.rect(48, y, 499, 24).fill('#F1F5F9');
    doc.fillColor('#0F172A').font('Helvetica-Bold').fontSize(9);
    doc.text('Board #', 56, y + 7);
    doc.text('Equipment & Category', 120, y + 7);
    doc.text('Period', 330, y + 7);
    doc.text('Status', 400, y + 7);
    doc.text('Agreed Rate', 465, y + 7, { width: 74, align: 'right' });
    y += 30;

    doc.font('Helvetica').fontSize(9).fillColor('#1E293B');
    for (const item of rental.items) {
      doc.text(item.board_number, 56, y);
      doc.text(`${item.brand} ${item.model} (${item.length_ft}) — ${item.category_name}`, 120, y, { width: 200 });
      doc.text(periodLabel(item.period_type), 330, y);
      doc.text(item.item_status, 400, y);
      doc.text(formatMoney(item.agreed_rate, currency), 465, y, { width: 74, align: 'right' });
      y += 22;
      doc.moveTo(48, y - 4).lineTo(547, y - 4).strokeColor('#F1F5F9').stroke();
    }

    // Damages if any
    const newDamages = rental.items.flatMap((it) =>
      it.inspections
        .filter((ins) => ins.inspection_type === 'RETURN')
        .flatMap((ins) => ins.damages.filter((d) => !d.is_pre_existing).map((d) => ({ ...d, board: it.board_number }))),
    );
    if (newDamages.length > 0) {
      y += 8;
      doc.fillColor('#B91C1C').font('Helvetica-Bold').fontSize(9.5).text('Assessed Return Damages:', 48, y);
      y += 16;
      doc.font('Helvetica').fontSize(9).fillColor('#334155');
      for (const dmg of newDamages) {
        doc.text(`${dmg.board} — ${dmg.zone} (${dmg.severity}): ${dmg.description || dmg.damage_name || 'Damage'}`, 56, y, { width: 390 });
        doc.text(formatMoney(dmg.assessed_fee, currency), 465, y, { width: 74, align: 'right' });
        y += 16;
      }
    }

    // Totals block
    y += 16;
    doc.moveTo(310, y).lineTo(547, y).strokeColor('#CBD5E1').stroke();
    y += 10;

    const addSummaryRow = (label: string, val: string, bold = false, color = '#0F172A') => {
      doc.fillColor(color).font(bold ? 'Helvetica-Bold' : 'Helvetica').fontSize(9.5);
      doc.text(label, 310, y);
      doc.text(val, 445, y, { width: 94, align: 'right' });
      y += 18;
    };

    const subtotal = inv?.rental_subtotal ?? rental.subtotal_amount;
    const discount = inv?.loyalty_discount ?? rental.discount_amount;
    const lateFee = inv?.late_fee_total ?? rental.late_fee_amount;
    const dmgTotal = inv?.damage_total ?? rental.damage_amount;
    const adjTotal = inv?.adjustment_total ?? 0;
    const totalDue = inv?.total_due ?? rental.total_amount;
    const amountPaid = inv?.amount_paid ?? 0;
    const balanceDue = inv?.balance_due ?? Math.max(0, totalDue - amountPaid);

    addSummaryRow('Rental Subtotal', formatMoney(subtotal, currency));
    if (discount > 0) addSummaryRow('Loyalty Discount', `- ${formatMoney(discount, currency)}`, false, '#0F766E');
    if (lateFee > 0) addSummaryRow('Late Return Fee', formatMoney(lateFee, currency), false, '#B45309');
    if (dmgTotal > 0) addSummaryRow('Damage Charges', formatMoney(dmgTotal, currency), false, '#B91C1C');
    if (adjTotal !== 0) addSummaryRow('Adjustments', formatMoney(adjTotal, currency));
    doc.moveTo(310, y - 4).lineTo(547, y - 4).strokeColor('#94A3B8').stroke();
    addSummaryRow('Total Due', formatMoney(totalDue, currency), true);
    addSummaryRow('Amount Paid', formatMoney(amountPaid, currency), false, '#15803D');
    addSummaryRow('Balance Due', formatMoney(balanceDue, currency), true, balanceDue > 0 ? '#B91C1C' : '#0F766E');

    if (rental.deposit) {
      y += 6;
      doc.fillColor('#475569').font('Helvetica').fontSize(8.5);
      doc.text(
        `Security Deposit (${rental.deposit.status}): ${formatMoney(rental.deposit.amount, rental.deposit.currency)} · Refunded: ${formatMoney(rental.deposit.refunded_amount, rental.deposit.currency)}`,
        48,
        y,
      );
    }

    doc.fillColor('#64748B').font('Helvetica').fontSize(8).text(
      shop.invoice_footer?.trim() ||
        `Thank you for surfing with ${shop.shop_name}. Digital inspection records and invoice snapshots are archived securely.`,
      48,
      760,
      { align: 'center', width: 499 },
    );

    doc.end();
  });
}
