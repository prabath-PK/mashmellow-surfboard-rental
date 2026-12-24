import type { StaffRoleName } from './types.ts';

// The single list of staff permissions. The owner's Role Permissions screen,
// the server's route checks and the staff dashboard's tabs all read it.
export const STAFF_PERMISSIONS = [
  { key: 'dashboard:view', label: 'Summary & Metrics tabs' },
  { key: 'requests:manage', label: 'QR Queue Approval' },
  { key: 'rentals:manage', label: 'POS Checkout & Active Rentals' },
  { key: 'inventory:view', label: 'View Fleet & Boards' },
  { key: 'inventory:manage', label: 'Edit Fleet & Categories' },
  { key: 'customers:manage', label: 'Customers & Loyalty' },
  { key: 'inspections:manage', label: 'Handover & Return Inspections' },
  { key: 'billing:manage', label: 'Payments, Deposits & Refunds' },
  { key: 'whatsapp:send_invoice', label: 'Send Invoices via WhatsApp' },
  { key: 'reports:view', label: 'Financial & Utilization Reports' },
  { key: 'settings:view', label: 'View Owner Admin (read-only)' },
] as const;

export type StaffPermission = (typeof STAFF_PERMISSIONS)[number]['key'];

export const STAFF_PERMISSION_KEYS: readonly string[] = STAFF_PERMISSIONS.map((p) => p.key);

// Having the key on the left also grants the ones on the right.
const IMPLIED: Partial<Record<string, string[]>> = {
  'inventory:manage': ['inventory:view'],
};

/**
 * Whether a staff user may do something. The owner (and anyone holding '*')
 * may do everything; '*' itself means "owner only".
 */
export function hasPermission(
  user: { role: StaffRoleName | string; permissions: readonly string[] } | null | undefined,
  permission: string,
): boolean {
  if (!user) return false;
  if (user.role === 'OWNER' || user.permissions.includes('*')) return true;
  if (permission === '*') return false;
  if (user.permissions.includes(permission)) return true;
  return user.permissions.some((held) => IMPLIED[held]?.includes(permission) ?? false);
}
