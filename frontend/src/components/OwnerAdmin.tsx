import React, { useEffect, useState } from 'react';
import {
  Building2,
  CheckCircle2,
  Coins,
  Database,
  Fingerprint,
  KeyRound,
  Lock,
  MessageCircle,
  Moon,
  Pencil,
  Plus,
  QrCode,
  ShieldAlert,
  ShieldCheck,
  Sun,
  Trash2,
  Users,
} from 'lucide-react';
import type {
  DamageSeverity,
  DamageType,
  LoyaltyTier,
  StaffRoleName,
  StaffRoleRecord,
  StaffUserPublic,
  SurfboardCategory,
  ThemeConfig,
  ThemeMode,
} from '@mashmellow/shared';
import { periodLabel } from '@mashmellow/shared';
import { lkrToUsd, usdToLkr } from '../lib/currency.ts';
import { MoneyPairInput } from './ui/MoneyPairInput.tsx';
import { WhatsAppSettingsPanel } from './WhatsAppSettingsPanel.tsx';
import { formatDateTime, formatMoney } from '../lib/utils.ts';
import { applyThemeConfig, DEFAULT_THEME, normalizeThemeConfig } from '../lib/theme.ts';
import { Button, Card, FieldLabel, Input, Modal, Select, StatusLabel, Textarea } from './ui/primitives.tsx';
import { GuestQrSettings } from './GuestQrSettings.tsx';
import { DataManagementPanel } from './DataManagementPanel.tsx';
import { ReportsPanel } from './ReportsPanel.tsx';

export type AdminSection =
  | 'settings'
  | 'qr'
  | 'whatsapp'
  | 'theme'
  | 'staff'
  | 'rates'
  | 'damages'
  | 'currency'
  | 'reports'
  | 'data';

interface OwnerAdminProps {
  authToken: string;
  isOwner: boolean;
  /** 'settings:view': may open the admin sections (read-only unless owner). */
  canViewSettings?: boolean;
  /** 'reports:view': may open Reports. */
  canViewReports?: boolean;
  initialSection?: AdminSection;
  onSessionUpdated?: (token: string, user: StaffUserPublic) => void;
}

export const OwnerAdmin: React.FC<OwnerAdminProps> = ({
  authToken,
  isOwner,
  canViewSettings = true,
  canViewReports = true,
  initialSection,
  onSessionUpdated,
}) => {
  const reportsOnly = !canViewSettings;
  const [section, setSection] = useState<AdminSection>(reportsOnly ? 'reports' : initialSection ?? 'settings');

  useEffect(() => {
    if (reportsOnly) setSection('reports');
    else if (initialSection) setSection(initialSection);
  }, [initialSection, reportsOnly]);

  useEffect(() => {
    if (section === 'reports' && !canViewReports && !reportsOnly) setSection('settings');
  }, [section, canViewReports, reportsOnly]);
  const [data, setData] = useState<any>(null);
  const [loading, setLoading] = useState(true);
  const [message, setMessage] = useState('');
  const [error, setError] = useState('');

  // Editable states
  const [newExRate, setNewExRate] = useState('');
  const [tiersDraft, setTiersDraft] = useState<LoyaltyTier[]>([]);
  const [shopDraft, setShopDraft] = useState<any>({});
  const [whatsappDraft, setWhatsappDraft] = useState<any>({
    enabled: true,
    auto_send_confirmation: true,
    auto_send_handover: true,
  });
  const [themeDraft, setThemeDraft] = useState<ThemeConfig>(DEFAULT_THEME);
  const [rolesDraft, setRolesDraft] = useState<StaffRoleRecord[]>([]);

  // New & editable damage types
  const [dmgName, setDmgName] = useState('');
  const [dmgSev, setDmgSev] = useState<DamageSeverity>('MINOR');
  const [dmgUsd, setDmgUsd] = useState('15');
  const [dmgLkr, setDmgLkr] = useState('4500');
  const [dmgDesc, setDmgDesc] = useState('');
  const [dmgActive, setDmgActive] = useState(true);
  const [confirmDeleteDamageId, setConfirmDeleteDamageId] = useState<number | null>(null);
  const [editingDamage, setEditingDamage] = useState<{
    id: number;
    name: string;
    severity: DamageSeverity;
    default_fee_usd: string;
    default_fee_lkr: string;
    description: string;
    active: boolean;
  } | null>(null);

  // New staff user
  const [staffName, setStaffName] = useState('');
  const [staffEmail, setStaffEmail] = useState('');
  const [staffPin, setStaffPin] = useState('');
  const [staffPass, setStaffPass] = useState('');
  const [staffRole, setStaffRole] = useState<StaffRoleName>('STAFF');

  // Edit user account modal
  const [editingUser, setEditingUser] = useState<{
    id: number;
    name: string;
    email: string;
    role: StaffRoleName;
    active: boolean;
    has_pin: boolean;
    newPin: string;
    clearPin: boolean;
    newPassword: string;
  } | null>(null);

  // Enable POS Login (Claim Owner at end of development)
  const [ownerName, setOwnerName] = useState('');
  const [ownerEmail, setOwnerEmail] = useState('');
  const [ownerPin, setOwnerPin] = useState('');
  const [ownerPass, setOwnerPass] = useState('');

  const loadAdmin = async () => {
    setLoading(true);
    try {
      const resp = await fetch('/api/admin/overview', {
        headers: { Authorization: `Bearer ${authToken}` },
      });
      const json = await resp.json();
      setData(json);
      setTiersDraft(json.loyaltyTiers || []);
      setShopDraft(json.shopProfile || {});
      setWhatsappDraft(
        json.whatsappConfig || {
          enabled: true,
          auto_send_confirmation: true,
          auto_send_handover: true,
        },
      );
      if (json.themeConfig) {
        const normalized = normalizeThemeConfig(json.themeConfig);
        setThemeDraft(normalized);
        applyThemeConfig(normalized);
      }
      setRolesDraft(json.roles || []);
      if (json.exchangeRates?.[0]) setNewExRate(String(json.exchangeRates[0].rate));
    } finally {
      setLoading(false);
    }
  };

  useEffect(() => {
    // Without 'settings:view' the admin data is not loaded at all; only Reports is shown.
    if (reportsOnly) return;
    loadAdmin();
  }, [authToken, reportsOnly]);

  const authedJson = async (url: string, method: string, body: unknown) => {
    setError('');
    setMessage('');
    const resp = await fetch(url, {
      method,
      headers: {
        Authorization: `Bearer ${authToken}`,
        'Content-Type': 'application/json',
      },
      body: JSON.stringify(body),
    });
    const json = await resp.json();
    if (!resp.ok) {
      setError(json.error || 'Action failed.');
      return null;
    }
    return json;
  };

  const handleSaveRate = async (rateId: number, updates: Record<string, number>) => {
    const ok = await authedJson(`/api/admin/rates/${rateId}`, 'PUT', updates);
    if (ok) {
      setMessage('Rental rate updated.');
      loadAdmin();
    }
  };

  const activeExchangeRate = Number(data?.exchangeRates?.[0]?.rate) || 300;

  const handleSyncAllLkrRates = async () => {
    const json = await authedJson('/api/admin/rates/sync-lkr', 'POST', {});
    if (json) {
      setMessage(
        `Recalculated ${json.updatedCount ?? 'all'} rate rows using 1 USD = ${json.rate ?? activeExchangeRate} LKR.`,
      );
      loadAdmin();
    }
  };

  const handleCreateDamage = async (e: React.FormEvent) => {
    e.preventDefault();
    const ok = await authedJson('/api/admin/damage-types', 'POST', {
      name: dmgName,
      severity: dmgSev,
      default_fee_usd: Number(dmgUsd),
      default_fee_lkr: Number(dmgLkr),
      description: dmgDesc,
      active: dmgActive,
    });
    if (ok) {
      setDmgName('');
      setDmgDesc('');
      setDmgActive(true);
      setMessage('Damage schedule item added.');
      loadAdmin();
    }
  };

  const handleSaveEditDamage = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!editingDamage) return;
    const ok = await authedJson(`/api/admin/damage-types/${editingDamage.id}`, 'PUT', {
      name: editingDamage.name,
      severity: editingDamage.severity,
      default_fee_usd: Number(editingDamage.default_fee_usd),
      default_fee_lkr: Number(editingDamage.default_fee_lkr),
      description: editingDamage.description,
      active: editingDamage.active,
    });
    if (ok) {
      setEditingDamage(null);
      setMessage('Damage fee item updated.');
      loadAdmin();
    }
  };

  const handleToggleDamageActive = async (dt: DamageType) => {
    const ok = await authedJson(`/api/admin/damage-types/${dt.id}`, 'PUT', {
      active: !dt.active,
    });
    if (ok) {
      setMessage(`"${dt.name}" marked ${!dt.active ? 'active' : 'inactive'}.`);
      loadAdmin();
    }
  };

  const handleDeleteDamage = async (id: number) => {
    const ok = await authedJson(`/api/admin/damage-types/${id}`, 'DELETE', {});
    setConfirmDeleteDamageId(null);
    if (ok) {
      setMessage('Damage schedule item removed.');
      loadAdmin();
    }
  };

  const handleUpdateExchangeRate = async (e: React.FormEvent) => {
    e.preventDefault();
    const ok = await authedJson('/api/admin/exchange-rate', 'POST', { rate: Number(newExRate) });
    if (ok) {
      setMessage('USD to LKR exchange rate updated and archived.');
      loadAdmin();
    }
  };

  const handleSaveTiers = async () => {
    const ok = await authedJson('/api/admin/loyalty-tiers', 'PUT', { tiers: tiersDraft });
    if (ok) {
      setMessage('Loyalty thresholds updated.');
      loadAdmin();
    }
  };

  const handleCreateStaff = async (e: React.FormEvent) => {
    e.preventDefault();
    const cleanPin = staffPin.trim();
    if (!cleanPin && !staffPass) {
      setError('Enter a 4-digit PIN or a password (8+ characters).');
      return;
    }
    if (cleanPin && !/^\d{4}$/.test(cleanPin)) {
      setError('Login PIN must be exactly 4 digits.');
      return;
    }
    const ok = await authedJson('/api/admin/staff', 'POST', {
      name: staffName,
      email: staffEmail,
      pin: cleanPin || undefined,
      password: staffPass || undefined,
      role: staffRole,
    });
    if (ok) {
      setStaffName('');
      setStaffEmail('');
      setStaffPin('');
      setStaffPass('');
      setMessage('User account created.');
      loadAdmin();
    }
  };

  const handleSaveEditUser = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!editingUser) return;
    const cleanPin = editingUser.newPin.trim();
    if (cleanPin && !/^\d{4}$/.test(cleanPin)) {
      setError('Login PIN must be exactly 4 digits.');
      return;
    }
    const payload: Record<string, unknown> = {
      name: editingUser.name,
      email: editingUser.email,
      role: editingUser.role,
      active: editingUser.active,
    };
    if (cleanPin) {
      payload.pin = cleanPin;
    } else if (editingUser.clearPin) {
      payload.clearPin = true;
    }
    if (editingUser.newPassword.trim()) {
      payload.password = editingUser.newPassword.trim();
    }
    const ok = await authedJson(`/api/admin/staff/${editingUser.id}`, 'PUT', payload);
    if (ok) {
      setEditingUser(null);
      setMessage('User account updated.');
      loadAdmin();
    }
  };

  const toggleRolePermission = (roleId: number, permKey: string) => {
    setRolesDraft((prev) =>
      prev.map((r) => {
        if (r.id !== roleId || r.name === 'OWNER') return r;
        const exists = r.permissions.includes(permKey);
        return {
          ...r,
          permissions: exists ? r.permissions.filter((p) => p !== permKey) : [...r.permissions, permKey],
        };
      }),
    );
  };

  const handleSaveRolePermissions = async (role: StaffRoleRecord) => {
    const ok = await authedJson(`/api/admin/roles/${role.id}`, 'PUT', { permissions: role.permissions });
    if (ok) {
      setMessage(`${role.name} role permissions updated.`);
      loadAdmin();
    }
  };

  const handleEnableOwnerLogin = async (e: React.FormEvent) => {
    e.preventDefault();
    setError('');
    setMessage('');
    const cleanPin = ownerPin.trim();
    if (!cleanPin && !ownerPass) {
      setError('Set a 4-digit PIN or a password (8+ characters).');
      return;
    }
    if (cleanPin && !/^\d{4}$/.test(cleanPin)) {
      setError('Login PIN must be exactly 4 digits.');
      return;
    }
    const resp = await fetch('/api/auth/claim-owner', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({
        name: ownerName,
        email: ownerEmail,
        pin: cleanPin || undefined,
        password: ownerPass || undefined,
      }),
    });
    const json = await resp.json();
    if (!resp.ok) {
      setError(json.error || 'Could not enable owner login.');
      return;
    }
    setOwnerName('');
    setOwnerEmail('');
    setOwnerPin('');
    setOwnerPass('');
    setMessage('POS authentication is now enabled. Future sessions require login.');
    if (onSessionUpdated && json.token && json.user) {
      onSessionUpdated(json.token, json.user);
    } else {
      loadAdmin();
    }
  };

  const handleSaveSettings = async (e: React.FormEvent) => {
    e.preventDefault();
    const ok = await authedJson('/api/admin/settings', 'PUT', {
      shopProfile: shopDraft,
      whatsappConfig: whatsappDraft,
    });
    if (ok) {
      setMessage('Business profile and settings saved.');
      loadAdmin();
    }
  };

  const handleSelectThemeMode = async (mode: ThemeMode) => {
    const nextTheme: ThemeConfig = { mode };
    setThemeDraft(nextTheme);
    applyThemeConfig(nextTheme);
    if (!isOwner) return;
    const resp = await authedJson('/api/admin/theme', 'PUT', nextTheme);
    if (resp?.themeConfig) {
      const normalized = normalizeThemeConfig(resp.themeConfig);
      setThemeDraft(normalized);
      applyThemeConfig(normalized);
      setMessage(`${mode === 'dark' ? 'Dark' : 'Light'} theme activated across POS & Guest Kiosk.`);
    }
  };

  if (reportsOnly) {
    return canViewReports ? <ReportsPanel authToken={authToken} /> : null;
  }

  if (loading || !data) {
    return <div className="py-12 text-center text-sm text-slate-500">Loading administration workspace...</div>;
  }

  return (
    <div className="space-y-6">
      <div className="flex flex-col gap-3">
        <div>
          <h2 className="text-xl font-bold text-[#123B50]">Owner Administration &amp; App Settings</h2>
          <p className="text-xs text-slate-600 mt-0.5">
            Configure your Business Profile, Guest QR, Light/Dark theme, users &amp; roles, rates, damage fees, loyalty rules, reports, and data backup.
          </p>
        </div>
        <div className="w-full">
          <div className="flex flex-wrap items-center gap-1 p-1 bg-slate-200/70 rounded-lg">
            {(
              [
                ['settings', 'Business Profile'],
                ['qr', 'Guest QR'],
                ['whatsapp', 'WhatsApp'],
                ['theme', 'Theme'],
                ['staff', 'Users & Roles'],
                ['rates', 'Rates'],
                ['damages', 'Damage Pricing'],
                ['currency', 'Currency & Loyalty'],
                ['reports', 'Reports'],
                ['data', 'Data'],
              ] as const
            )
              .filter(([k]) => k !== 'reports' || canViewReports)
              .map(([k, label]) => (
              <button
                key={k}
                type="button"
                onClick={() => setSection(k)}
                className={`px-3 py-2 sm:py-1.5 min-h-[38px] sm:min-h-0 text-xs font-semibold rounded-md whitespace-nowrap transition-colors inline-flex items-center gap-1.5 ${
                  section === k ? 'bg-[#159A9C] text-white shadow-xs' : 'text-[#263238] hover:text-[#123B50]'
                }`}
              >
                {k === 'qr' && <QrCode className="w-3.5 h-3.5" />}
                {k === 'whatsapp' && <MessageCircle className="w-3.5 h-3.5" />}
                {k === 'data' && <Database className="w-3.5 h-3.5" />}
                {label}
              </button>
            ))}
          </div>
        </div>
      </div>

      {data.devBypass && (
        <div className="rounded-lg border border-[#F2C078]/70 bg-[#F2C078]/15 px-4 py-3 text-xs text-[#123B50] flex flex-col sm:flex-row sm:items-center justify-between gap-2">
          <span>
            <strong>Development Mode Active:</strong> Login credentials are currently bypassed for quick testing. Add an Owner account when ready to lock the POS.
          </span>
          {section !== 'staff' && (
            <Button size="sm" variant="outline" onClick={() => setSection('staff')}>
              <Lock className="w-3.5 h-3.5 text-[#159A9C]" />
              Enable Login
            </Button>
          )}
        </div>
      )}

      {message && (
        <div className="rounded-lg border border-[#16A34A]/30 bg-[#16A34A]/10 px-4 py-2.5 text-xs font-semibold text-[#16A34A] flex items-center gap-2">
          <CheckCircle2 className="w-4 h-4" />
          {message}
        </div>
      )}
      {error && (
        <div className="rounded-lg border border-[#DC2626]/30 bg-[#DC2626]/10 px-4 py-2.5 text-xs font-semibold text-[#DC2626]">
          {error}
        </div>
      )}

      {/* 1. BUSINESS PROFILE & SHOP SETTINGS */}
      {section === 'settings' && (
        <>
        <form onSubmit={handleSaveSettings} className="grid grid-cols-1 lg:grid-cols-12 gap-6">
          <Card className="lg:col-span-7 p-6 space-y-4">
            <h3 className="text-sm font-bold text-[#123B50] flex items-center gap-2">
              <Building2 className="w-4 h-4 text-[#159A9C]" />
              Business Profile &amp; Contact Information
            </h3>
            <div className="grid grid-cols-1 sm:grid-cols-2 gap-4">
              <div>
                <FieldLabel required>Business / Shop Name</FieldLabel>
                <Input
                  value={shopDraft.shop_name || ''}
                  onChange={(e) => setShopDraft({ ...shopDraft, shop_name: e.target.value })}
                  required
                />
              </div>
              <div>
                <FieldLabel>Tagline / Subtitle</FieldLabel>
                <Input
                  placeholder="Beachfront Surfboard Rentals"
                  value={shopDraft.tagline || ''}
                  onChange={(e) => setShopDraft({ ...shopDraft, tagline: e.target.value })}
                />
              </div>
              <div className="sm:col-span-2">
                <FieldLabel>Physical Address / Beach Outpost</FieldLabel>
                <Input
                  value={shopDraft.location_name || ''}
                  placeholder="e.g. Beach Road, Weligama"
                  onChange={(e) => setShopDraft({ ...shopDraft, location_name: e.target.value })}
                />
              </div>
              <div>
                <FieldLabel>Shop WhatsApp Number</FieldLabel>
                <Input
                  value={shopDraft.phone_whatsapp || ''}
                  placeholder="+94 77 123 4567"
                  inputMode="tel"
                  onChange={(e) => setShopDraft({ ...shopDraft, phone_whatsapp: e.target.value })}
                />
              </div>
              <div>
                <FieldLabel>Business Email</FieldLabel>
                <Input
                  type="email"
                  placeholder="hello@mashmellowsurf.com"
                  value={shopDraft.business_email || ''}
                  onChange={(e) => setShopDraft({ ...shopDraft, business_email: e.target.value })}
                />
              </div>
              <div>
                <FieldLabel>Website / Instagram</FieldLabel>
                <Input
                  placeholder="https://mashmellowsurf.com"
                  value={shopDraft.website || ''}
                  onChange={(e) => setShopDraft({ ...shopDraft, website: e.target.value })}
                />
              </div>
              <div>
                <FieldLabel>Business Reg / Tax ID</FieldLabel>
                <Input
                  placeholder="Optional (shown on invoices)"
                  value={shopDraft.tax_id || ''}
                  onChange={(e) => setShopDraft({ ...shopDraft, tax_id: e.target.value })}
                />
              </div>
              <div>
                <FieldLabel>Default Currency</FieldLabel>
                <Select
                  value={shopDraft.default_currency || 'USD'}
                  onChange={(e) => setShopDraft({ ...shopDraft, default_currency: e.target.value })}
                >
                  <option value="USD">USD ($)</option>
                  <option value="LKR">LKR (Sri Lankan Rupee)</option>
                </Select>
              </div>
              <div>
                <FieldLabel>Default Country Code (07... → +94)</FieldLabel>
                <Input
                  value={shopDraft.default_country_code || '94'}
                  onChange={(e) => setShopDraft({ ...shopDraft, default_country_code: e.target.value })}
                />
              </div>
            </div>

            <div className="pt-2 border-t border-slate-200 space-y-3">
              <div className="grid grid-cols-1 sm:grid-cols-3 gap-3 items-end">
                <div className="sm:col-span-2">
                  <FieldLabel>Invoice / Receipt Footer Note</FieldLabel>
                  <Input
                    placeholder="Thank you for surfing with us!"
                    value={shopDraft.invoice_footer || ''}
                    onChange={(e) => setShopDraft({ ...shopDraft, invoice_footer: e.target.value })}
                  />
                </div>
                <div>
                  <FieldLabel>Terms Version</FieldLabel>
                  <Input
                    value={shopDraft.terms_version || '2026.1'}
                    onChange={(e) => setShopDraft({ ...shopDraft, terms_version: e.target.value })}
                  />
                </div>
              </div>
              <div>
                <FieldLabel>Rental Terms &amp; Conditions Text</FieldLabel>
                <Textarea
                  className="min-h-[140px]"
                  value={shopDraft.terms_text || ''}
                  onChange={(e) => setShopDraft({ ...shopDraft, terms_text: e.target.value })}
                />
              </div>
            </div>

            <Button type="submit" disabled={!isOwner}>
              Save Business Profile
            </Button>
          </Card>

          <Card className="lg:col-span-5 p-6 space-y-4 h-fit">
            <h3 className="text-sm font-bold text-[#123B50]">WhatsApp &amp; Messaging Automation</h3>
            <div className="rounded-lg border border-slate-200 bg-[#F5F7F6] p-3 text-xs text-[#263238]">
              Reminders and confirmations open a prepared wa.me message for staff to send. Invoice PDFs are sent from the
              business number through the WhatsApp Cloud API:{' '}
              <strong className="text-[#123B50]">{data.whatsappCloudConfigured ? 'ready' : 'not set up yet'}</strong>.{' '}
              <button type="button" onClick={() => setSection('whatsapp')} className="font-semibold text-[#159A9C] underline">
                Open WhatsApp settings
              </button>
            </div>

            <div className="space-y-3 text-xs">
              <label className="flex items-center justify-between gap-3 rounded-lg border border-slate-200 p-3 cursor-pointer">
                <div>
                  <span className="font-semibold text-[#123B50] block">Enable WhatsApp Notifications</span>
                  <span className="text-slate-500">Prepare or send guest links automatically</span>
                </div>
                <input
                  type="checkbox"
                  checked={Boolean(whatsappDraft.enabled)}
                  onChange={(e) => setWhatsappDraft({ ...whatsappDraft, enabled: e.target.checked })}
                  className="h-4 w-4 accent-[#159A9C]"
                />
              </label>

              <label className="flex items-center justify-between gap-3 rounded-lg border border-slate-200 p-3 cursor-pointer">
                <div>
                  <span className="font-semibold text-[#123B50] block">Auto-send Rental Confirmation</span>
                  <span className="text-slate-500">When QR request is approved or counter ticket created</span>
                </div>
                <input
                  type="checkbox"
                  checked={Boolean(whatsappDraft.auto_send_confirmation)}
                  onChange={(e) => setWhatsappDraft({ ...whatsappDraft, auto_send_confirmation: e.target.checked })}
                  className="h-4 w-4 accent-[#159A9C]"
                />
              </label>

              <label className="flex items-center justify-between gap-3 rounded-lg border border-slate-200 p-3 cursor-pointer">
                <div>
                  <span className="font-semibold text-[#123B50] block">Auto-send Handover Pass</span>
                  <span className="text-slate-500">Send inspection record when boards are released</span>
                </div>
                <input
                  type="checkbox"
                  checked={Boolean(whatsappDraft.auto_send_handover)}
                  onChange={(e) => setWhatsappDraft({ ...whatsappDraft, auto_send_handover: e.target.checked })}
                  className="h-4 w-4 accent-[#159A9C]"
                />
              </label>

            </div>
          </Card>
        </form>
        </>
      )}

      {/* WHATSAPP CLOUD API (INVOICE PDFS) */}
      {section === 'whatsapp' && <WhatsAppSettingsPanel authToken={authToken} isOwner={isOwner} />}

      {/* 2. LIGHT & DARK THEME */}
      {/* GUEST QR SETTINGS */}
      {section === 'qr' && <GuestQrSettings authToken={authToken} isOwner={isOwner} />}

      {/* DATA BACKUP & REMOVAL */}
      {section === 'data' && (
        <DataManagementPanel
          authToken={authToken}
          isOwner={isOwner}
          exchangeRate={activeExchangeRate}
          onDataChanged={() => loadAdmin()}
        />
      )}

      {section === 'theme' && (
        <div className="grid grid-cols-1 lg:grid-cols-12 gap-6">
          <Card className="lg:col-span-7 p-6 space-y-5">
            <div>
              <h3 className="text-sm font-bold text-[#123B50] flex items-center gap-2">
                {themeDraft.mode === 'dark' ? (
                  <Moon className="w-4 h-4 text-[#159A9C]" />
                ) : (
                  <Sun className="w-4 h-4 text-[#159A9C]" />
                )}
                Display Theme
              </h3>
              <p className="text-xs text-slate-500 mt-0.5">
                Choose Light or Dark theme. Surfaces, text, borders, inputs, and cards update automatically across the entire app.
              </p>
            </div>

            <div className="grid grid-cols-1 sm:grid-cols-2 gap-4">
              <button
                type="button"
                disabled={!isOwner}
                onClick={() => handleSelectThemeMode('light')}
                className={`rounded-xl border-2 p-4 text-left transition-all cursor-pointer disabled:opacity-60 ${
                  themeDraft.mode === 'light'
                    ? 'border-[#159A9C] ring-2 ring-[#159A9C]/20'
                    : 'border-slate-200 hover:border-[#159A9C]/60'
                }`}
              >
                <div className="flex items-center justify-between mb-3">
                  <span className="inline-flex items-center gap-2 text-sm font-bold text-[#123B50]">
                    <Sun className="w-4 h-4 text-[#F2C078]" />
                    Light Theme
                  </span>
                  {themeDraft.mode === 'light' && (
                    <span className="rounded-md bg-[#159A9C] px-2 py-0.5 text-[10px] font-bold text-white">
                      ACTIVE
                    </span>
                  )}
                </div>
                <div className="rounded-lg border border-slate-200 overflow-hidden bg-[#F5F7F6] p-2.5 space-y-2">
                  <div className="h-5 rounded bg-[#123B50] px-2 flex items-center justify-between">
                    <span className="w-10 h-1.5 rounded bg-white/80" />
                    <span className="w-4 h-1.5 rounded bg-[#F2C078]" />
                  </div>
                  <div className="rounded border border-slate-200 bg-white p-2 space-y-1.5">
                    <span className="block w-20 h-2 rounded bg-[#123B50]" />
                    <span className="block w-28 h-1.5 rounded bg-slate-300" />
                    <span className="inline-block w-12 h-3 rounded bg-[#159A9C]" />
                  </div>
                </div>
                <p className="text-[11px] text-slate-500 mt-2.5">
                  Bright white cards and crisp navy text for sunny outdoor counter screens.
                </p>
              </button>

              <button
                type="button"
                disabled={!isOwner}
                onClick={() => handleSelectThemeMode('dark')}
                className={`rounded-xl border-2 p-4 text-left transition-all cursor-pointer disabled:opacity-60 ${
                  themeDraft.mode === 'dark'
                    ? 'border-[#159A9C] ring-2 ring-[#159A9C]/20'
                    : 'border-slate-200 hover:border-[#159A9C]/60'
                }`}
              >
                <div className="flex items-center justify-between mb-3">
                  <span className="inline-flex items-center gap-2 text-sm font-bold text-[#123B50]">
                    <Moon className="w-4 h-4 text-[#159A9C]" />
                    Dark Theme
                  </span>
                  {themeDraft.mode === 'dark' && (
                    <span className="rounded-md bg-[#159A9C] px-2 py-0.5 text-[10px] font-bold text-white">
                      ACTIVE
                    </span>
                  )}
                </div>
                <div className="rounded-lg border border-[#243548] overflow-hidden bg-[#0B131B] p-2.5 space-y-2">
                  <div className="h-5 rounded bg-[#0B202E] px-2 flex items-center justify-between">
                    <span className="w-10 h-1.5 rounded bg-slate-200" />
                    <span className="w-4 h-1.5 rounded bg-[#F2C078]" />
                  </div>
                  <div className="rounded border border-[#243548] bg-[#111B26] p-2 space-y-1.5">
                    <span className="block w-20 h-2 rounded bg-slate-100" />
                    <span className="block w-28 h-1.5 rounded bg-slate-500" />
                    <span className="inline-block w-12 h-3 rounded bg-[#159A9C]" />
                  </div>
                </div>
                <p className="text-[11px] text-slate-500 mt-2.5">
                  Low-glare dark surfaces with high-contrast text for evening shifts.
                </p>
              </button>
            </div>
          </Card>

          <Card className="lg:col-span-5 p-6 space-y-4 h-fit">
            <h3 className="text-sm font-bold text-[#123B50]">Live Appearance Preview</h3>
            <div
              className="rounded-xl border overflow-hidden shadow-xs"
              style={{
                backgroundColor: themeDraft.mode === 'dark' ? '#0B131B' : '#F5F7F6',
                borderColor: themeDraft.mode === 'dark' ? '#243548' : '#E2E8F0',
                color: themeDraft.mode === 'dark' ? '#E2E8F0' : '#263238',
              }}
            >
              <div
                className="px-4 py-3 flex items-center justify-between text-white"
                style={{ backgroundColor: themeDraft.mode === 'dark' ? '#0B202E' : '#123B50' }}
              >
                <span className="text-xs font-extrabold flex items-center gap-2">
                  <span className="w-2 h-2 rounded-full bg-[#F2C078]" />
                  {shopDraft.shop_name || 'Mashmellow Surfboard POS'}
                </span>
                <span className="rounded px-2 py-0.5 text-[10px] font-bold bg-[#F2C078] text-[#123B50]">
                  {themeDraft.mode === 'dark' ? 'DARK' : 'LIGHT'}
                </span>
              </div>
              <div className="p-4 space-y-3">
                <div
                  className="rounded-lg border p-3 space-y-2"
                  style={{
                    backgroundColor: themeDraft.mode === 'dark' ? '#111B26' : '#FFFFFF',
                    borderColor: themeDraft.mode === 'dark' ? '#243548' : '#E2E8F0',
                  }}
                >
                  <p
                    className="text-xs font-bold"
                    style={{ color: themeDraft.mode === 'dark' ? '#F1F5F9' : '#123B50' }}
                  >
                    Counter Rental Ticket
                  </p>
                  <p
                    className="text-[11px]"
                    style={{ color: themeDraft.mode === 'dark' ? '#CBD5E1' : '#475569' }}
                  >
                    Cards, form inputs, tables, and guest kiosk views adapt automatically when you switch between Light and Dark theme.
                  </p>
                  <div className="flex items-center gap-2 pt-1">
                    <span className="rounded-lg px-3 py-1.5 text-xs font-semibold text-white bg-[#159A9C]">
                      Primary Button
                    </span>
                    <span className="rounded-lg px-3 py-1.5 text-xs font-semibold bg-[#F2C078] text-[#123B50]">
                      Accent Badge
                    </span>
                  </div>
                </div>
              </div>
            </div>
          </Card>
        </div>
      )}

      {/* 3. USER ACCOUNTS, ROLES & PERMISSIONS */}
      {section === 'staff' && (
        <div className="space-y-6">
          {data.devBypass && (
            <Card className="p-5 border-[#F2C078]/70 bg-[#F2C078]/15">
              <div className="flex flex-col md:flex-row md:items-start justify-between gap-4 mb-4">
                <div>
                  <h3 className="text-sm font-bold text-[#123B50] flex items-center gap-2">
                    <Lock className="w-4 h-4 text-[#159A9C]" />
                    Enable POS Login (Ready for Go-Live)
                  </h3>
                  <p className="text-xs text-[#263238] mt-1">
                    Create the Owner login below whenever you finish development. Passwordless dev access locks automatically right after saving.
                  </p>
                </div>
              </div>
              <form onSubmit={handleEnableOwnerLogin} className="grid grid-cols-1 sm:grid-cols-5 gap-3 items-end">
                <div>
                  <FieldLabel required>Owner Name</FieldLabel>
                  <Input
                    placeholder="Shop Owner"
                    value={ownerName}
                    onChange={(e) => setOwnerName(e.target.value)}
                    required
                  />
                </div>
                <div>
                  <FieldLabel>Owner Email (Optional)</FieldLabel>
                  <Input
                    type="email"
                    placeholder="Optional"
                    value={ownerEmail}
                    onChange={(e) => setOwnerEmail(e.target.value)}
                  />
                </div>
                <div>
                  <FieldLabel>4-Digit PIN</FieldLabel>
                  <Input
                    type="text"
                    inputMode="numeric"
                    pattern="\d{4}"
                    maxLength={4}
                    autoComplete="off"
                    placeholder="e.g. 4829"
                    value={ownerPin}
                    onChange={(e) => setOwnerPin(e.target.value.replace(/\D/g, '').slice(0, 4))}
                  />
                </div>
                <div>
                  <FieldLabel>Password (Optional)</FieldLabel>
                  <Input
                    type="password"
                    placeholder="8+ chars if no PIN"
                    value={ownerPass}
                    onChange={(e) => setOwnerPass(e.target.value)}
                    minLength={ownerPass ? 8 : undefined}
                  />
                </div>
                <Button type="submit" className="w-full">
                  Enable POS Login
                </Button>
              </form>
            </Card>
          )}

          <div className="grid grid-cols-1 lg:grid-cols-3 gap-6">
            <Card className="lg:col-span-2 p-5">
              <h3 className="text-sm font-bold text-[#123B50] mb-3 flex items-center gap-2">
                <Users className="w-4 h-4 text-[#159A9C]" />
                User Accounts ({data.staff.length})
              </h3>
              <div className="overflow-x-auto">
                <table className="w-full text-xs text-left">
                  <thead className="border-b border-slate-200 text-slate-500">
                    <tr>
                      <th className="py-2">Name</th>
                      <th className="py-2">Role</th>
                      <th className="py-2">Sign-In</th>
                      <th className="py-2">Status</th>
                      <th className="py-2 text-right">Actions</th>
                    </tr>
                  </thead>
                  <tbody className="divide-y divide-slate-100">
                    {data.staff.map((u: any) => (
                      <tr key={u.id}>
                        <td className="py-2.5">
                          <div className="font-semibold text-[#123B50]">{u.name}</div>
                          <div className="text-[11px] text-slate-400">{u.email}</div>
                        </td>
                        <td className="py-2.5 font-mono font-semibold text-[#263238]">{u.role}</td>
                        <td className="py-2.5">
                          {u.has_pin ? (
                            <span className="inline-flex items-center gap-1 text-[11px] font-semibold text-[#159A9C]">
                              <KeyRound className="w-3 h-3" />
                              4-Digit PIN
                            </span>
                          ) : (
                            <span className="text-[11px] font-medium text-slate-500">Password Only</span>
                          )}
                          {Number(u.passkey_count) > 0 && (
                            <div className="mt-1 flex flex-wrap items-center gap-1.5">
                              <span
                                className="inline-flex items-center gap-1 text-[11px] font-semibold text-[#123B50]"
                                title="Signs in with fingerprint or face on these phones"
                              >
                                <Fingerprint className="w-3 h-3 text-[#159A9C]" />
                                Fingerprint · {u.passkey_count} {Number(u.passkey_count) === 1 ? 'phone' : 'phones'}
                              </span>
                              {isOwner && (
                                <button
                                  type="button"
                                  onClick={async () => {
                                    if (
                                      !window.confirm(
                                        `Turn off fingerprint sign-in on all of ${u.name}'s phones? They can still sign in with their PIN or password.`,
                                      )
                                    )
                                      return;
                                    const ok = await authedJson(`/api/admin/staff/${u.id}/passkeys`, 'DELETE', {});
                                    if (ok) loadAdmin();
                                  }}
                                  className="text-[11px] font-semibold text-[#DC2626] hover:underline"
                                >
                                  Turn off
                                </button>
                              )}
                            </div>
                          )}
                        </td>
                        <td className="py-2.5">
                          <StatusLabel status={u.active ? 'ACTIVE' : 'DISABLED'} />
                        </td>
                        <td className="py-2.5 text-right whitespace-nowrap space-x-2">
                          {isOwner && (
                            <>
                              <button
                                type="button"
                                onClick={() =>
                                  setEditingUser({
                                    id: u.id,
                                    name: u.name,
                                    email: u.email,
                                    role: u.role,
                                    active: Boolean(u.active),
                                    has_pin: Boolean(u.has_pin),
                                    newPin: '',
                                    clearPin: false,
                                    newPassword: '',
                                  })
                                }
                                className="inline-flex items-center gap-1 rounded bg-[#F2C078] px-2 py-1 text-[11px] font-semibold text-[#123B50] hover:bg-[#E8B160]"
                              >
                                <Pencil className="w-3 h-3" />
                                Edit
                              </button>
                              <button
                                type="button"
                                onClick={async () => {
                                  const ok = await authedJson(`/api/admin/staff/${u.id}`, 'PATCH', {
                                    active: !u.active,
                                  });
                                  if (ok) loadAdmin();
                                }}
                                className="text-xs font-semibold text-[#159A9C] hover:underline"
                              >
                                {u.active ? 'Disable' : 'Enable'}
                              </button>
                            </>
                          )}
                        </td>
                      </tr>
                    ))}
                  </tbody>
                </table>
              </div>
            </Card>

            <Card className="p-5">
              <h3 className="text-sm font-bold text-[#123B50] mb-3">Create User Account</h3>
              <form onSubmit={handleCreateStaff} className="space-y-3">
                <div>
                  <FieldLabel required>Name</FieldLabel>
                  <Input
                    placeholder="e.g. Nimal"
                    value={staffName}
                    onChange={(e) => setStaffName(e.target.value)}
                    required
                  />
                </div>
                <div>
                  <FieldLabel>4-Digit Login PIN (Recommended)</FieldLabel>
                  <Input
                    type="text"
                    inputMode="numeric"
                    pattern="\d{4}"
                    maxLength={4}
                    autoComplete="off"
                    placeholder="e.g. 4829"
                    value={staffPin}
                    onChange={(e) => setStaffPin(e.target.value.replace(/\D/g, '').slice(0, 4))}
                  />
                  <p className="mt-1 text-[11px] text-slate-500">
                    Each user needs a unique 4-digit PIN to unlock the POS without typing a username.
                  </p>
                </div>
                <div>
                  <FieldLabel>User Role</FieldLabel>
                  <Select value={staffRole} onChange={(e) => setStaffRole(e.target.value as StaffRoleName)}>
                    <option value="STAFF">Counter Staff</option>
                    <option value="MANAGER">Shop Manager</option>
                    <option value="OWNER">Owner (Full Access)</option>
                  </Select>
                </div>
                <div>
                  <FieldLabel>Password (Optional, 8+ chars)</FieldLabel>
                  <Input
                    type="password"
                    placeholder="Optional if 4-digit PIN is set"
                    value={staffPass}
                    onChange={(e) => setStaffPass(e.target.value)}
                    minLength={staffPass ? 8 : undefined}
                  />
                </div>
                <div>
                  <FieldLabel>Email (Optional)</FieldLabel>
                  <Input
                    type="email"
                    placeholder="Optional"
                    value={staffEmail}
                    onChange={(e) => setStaffEmail(e.target.value)}
                  />
                </div>
                <Button type="submit" size="sm" className="w-full" disabled={!isOwner}>
                  <Plus className="w-4 h-4" />
                  Create User Account
                </Button>
              </form>
            </Card>
          </div>

          {/* Role Permissions Configuration */}
          <Card className="p-5 space-y-4">
            <div>
              <h3 className="text-sm font-bold text-[#123B50] flex items-center gap-2">
                <ShieldCheck className="w-4 h-4 text-[#159A9C]" />
                User Role Permissions
              </h3>
              <p className="text-xs text-slate-500 mt-0.5">
                Control which operations Manager and Counter Staff roles can perform. Owner always retains full access.
                Saved changes apply straight away to anyone signed in with that role.
              </p>
            </div>

            <div className="grid grid-cols-1 lg:grid-cols-3 gap-4">
              {rolesDraft.map((role) => (
                <div key={role.id} className="rounded-xl border border-slate-200 p-4 space-y-3 bg-[#F5F7F6]/60">
                  <div className="flex items-center justify-between">
                    <span className="font-mono text-sm font-extrabold text-[#123B50]">{role.name}</span>
                    {role.name === 'OWNER' ? (
                      <span className="text-[11px] font-semibold text-[#159A9C]">Full System Access (*)</span>
                    ) : (
                      <Button
                        size="sm"
                        variant="outline"
                        disabled={!isOwner}
                        onClick={() => handleSaveRolePermissions(role)}
                      >
                        Save {role.name}
                      </Button>
                    )}
                  </div>

                  {role.name === 'OWNER' ? (
                    <p className="text-xs text-slate-600">
                      Unrestricted access to POS, inventory, billing, user accounts, role permissions, theme colors, and shop settings.
                    </p>
                  ) : (
                    <div className="space-y-2">
                      {(data.availablePermissions || []).map((perm: { key: string; label: string }) => (
                        <label key={perm.key} className="flex items-center gap-2 text-xs text-[#263238] cursor-pointer">
                          <input
                            type="checkbox"
                            disabled={!isOwner}
                            checked={role.permissions.includes(perm.key)}
                            onChange={() => toggleRolePermission(role.id, perm.key)}
                            className="h-4 w-4 accent-[#159A9C]"
                          />
                          <span>{perm.label}</span>
                        </label>
                      ))}
                    </div>
                  )}
                </div>
              ))}
            </div>
          </Card>

          <Card className="p-5">
            <h3 className="text-sm font-bold text-[#123B50] mb-3">Security &amp; Operations Audit Trail</h3>
            <div className="overflow-x-auto max-h-72 overflow-y-auto">
              <table className="w-full text-xs text-left">
                <thead className="border-b border-slate-200 text-slate-500">
                  <tr>
                    <th className="py-2">Time</th>
                    <th className="py-2">Actor</th>
                    <th className="py-2">Action</th>
                    <th className="py-2">Entity</th>
                    <th className="py-2">Details</th>
                  </tr>
                </thead>
                <tbody className="divide-y divide-slate-100">
                  {data.auditLogs.map((log: any) => (
                    <tr key={log.id}>
                      <td className="py-2 font-mono text-slate-500 whitespace-nowrap">{formatDateTime(log.created_at)}</td>
                      <td className="py-2 font-medium text-[#263238]">{log.actor_name}</td>
                      <td className="py-2 font-mono font-semibold text-[#159A9C]">{log.action}</td>
                      <td className="py-2 text-slate-600">
                        {log.entity_type} #{log.entity_id}
                      </td>
                      <td className="py-2 font-mono text-slate-500 truncate max-w-xs">{log.details_json}</td>
                    </tr>
                  ))}
                </tbody>
              </table>
            </div>
          </Card>
        </div>
      )}

      {/* 4. RATES & CATEGORIES */}
      {section === 'rates' && (
        <div className="space-y-4">
          <div className="rounded-xl border border-[#159A9C]/35 bg-[#159A9C]/10 px-4 py-3 flex flex-col sm:flex-row sm:items-center justify-between gap-2 text-xs text-[#123B50]">
            <span>
              <strong>USD ⇄ LKR linked</strong> at the active exchange rate:{' '}
              <span className="font-mono font-bold">1 USD = {activeExchangeRate} LKR</span>. Type a price or late fee in
              either currency and the other one is converted automatically.
            </span>
            {isOwner && (
              <Button size="sm" variant="secondary" onClick={handleSyncAllLkrRates} className="shrink-0">
                Recalculate All LKR Rates
              </Button>
            )}
          </div>

          {(data.categories as SurfboardCategory[]).map((cat) => (
            <Card key={cat.id} className="p-5 space-y-3">
              <div className="flex items-center justify-between">
                <div>
                  <h3 className="text-sm font-bold text-[#123B50]">{cat.name}</h3>
                  <p className="text-xs text-slate-500">
                    {cat.total_count} boards · Default Deposit: ${cat.default_deposit_usd} / LKR{' '}
                    {cat.default_deposit_lkr.toLocaleString()}
                  </p>
                </div>
              </div>
              <div className="overflow-x-auto">
                <table className="w-full text-xs text-left">
                  <thead className="border-b border-slate-200 text-slate-500">
                    <tr>
                      <th className="py-2 pr-3">Period</th>
                      <th className="py-2 pr-3">USD Rate</th>
                      <th className="py-2 pr-3">LKR Rate</th>
                      <th className="py-2 pr-3">Late/hr (USD)</th>
                      <th className="py-2 pr-3">Late/hr (LKR)</th>
                      <th className="py-2 pr-3">Grace (min)</th>
                      <th className="py-2 text-right">Action</th>
                    </tr>
                  </thead>
                  <tbody className="divide-y divide-slate-100">
                    {cat.rates?.map((r) => (
                      <RateRow
                        key={r.id}
                        rate={r}
                        exchangeRate={activeExchangeRate}
                        disabled={!isOwner}
                        onSave={handleSaveRate}
                      />
                    ))}
                  </tbody>
                </table>
              </div>
            </Card>
          ))}
        </div>
      )}

      {/* 5. DAMAGE PRICING */}
      {section === 'damages' && (
        <div className="grid grid-cols-1 lg:grid-cols-3 gap-6">
          <Card className="lg:col-span-2 p-5">
            <div className="flex flex-wrap items-center justify-between gap-2 mb-3">
              <div>
                <h3 className="text-sm font-bold text-[#123B50] flex items-center gap-2">
                  <ShieldAlert className="w-4 h-4 text-[#DC2626]" />
                  Damage Fee Schedule ({data.damageTypes.length})
                </h3>
                <p className="text-[11px] text-slate-500 mt-0.5">
                  Customize repair fees, descriptions, severity levels, and inspection availability. Active rate: 1 USD = {activeExchangeRate} LKR.
                </p>
              </div>
              <span className="text-xs font-semibold text-[#159A9C]">
                {(data.damageTypes as DamageType[]).filter((d) => Boolean(d.active)).length} active in inspections
              </span>
            </div>

            <div className="overflow-x-auto">
              <table className="w-full text-xs text-left">
                <thead className="border-b border-slate-200 text-slate-500">
                  <tr>
                    <th className="py-2 pr-3">Damage Title &amp; Details</th>
                    <th className="py-2 pr-3">Severity</th>
                    <th className="py-2 pr-3 text-right">USD Fee</th>
                    <th className="py-2 pr-3 text-right">LKR Fee</th>
                    <th className="py-2 pr-3">Status</th>
                    <th className="py-2 text-right">Actions</th>
                  </tr>
                </thead>
                <tbody className="divide-y divide-slate-100">
                  {(data.damageTypes as DamageType[]).map((dt) => {
                    const isActive = Boolean(dt.active);
                    const sevBadge =
                      dt.severity === 'MAJOR'
                        ? 'bg-[#DC2626]/10 text-[#DC2626]'
                        : dt.severity === 'MODERATE'
                        ? 'bg-[#D97706]/12 text-[#D97706]'
                        : 'bg-[#159A9C]/12 text-[#159A9C]';
                    return (
                      <tr key={dt.id} className={!isActive ? 'opacity-65' : ''}>
                        <td className="py-2.5 pr-3 max-w-[260px]">
                          <p className="font-semibold text-[#123B50]">{dt.name}</p>
                          {dt.description && <p className="text-[11px] text-slate-500 mt-0.5 line-clamp-2">{dt.description}</p>}
                        </td>
                        <td className="py-2.5 pr-3">
                          <span className={`inline-flex items-center rounded-md px-2 py-0.5 text-[11px] font-bold ${sevBadge}`}>
                            {dt.severity}
                          </span>
                        </td>
                        <td className="py-2.5 pr-3 text-right font-mono tabular-nums font-semibold text-[#263238]">
                          {formatMoney(dt.default_fee_usd, 'USD')}
                        </td>
                        <td className="py-2.5 pr-3 text-right font-mono tabular-nums font-semibold text-[#263238]">
                          {formatMoney(dt.default_fee_lkr, 'LKR')}
                        </td>
                        <td className="py-2.5 pr-3">
                          <StatusLabel status={isActive ? 'ACTIVE' : 'DISABLED'} />
                        </td>
                        <td className="py-2.5 text-right whitespace-nowrap">
                          {confirmDeleteDamageId === dt.id ? (
                            <div className="inline-flex items-center gap-1.5">
                              <Button
                                size="sm"
                                variant="destructive"
                                disabled={!isOwner}
                                onClick={() => handleDeleteDamage(dt.id)}
                              >
                                Confirm
                              </Button>
                              <Button
                                size="sm"
                                variant="outline"
                                onClick={() => setConfirmDeleteDamageId(null)}
                              >
                                Cancel
                              </Button>
                            </div>
                          ) : (
                            <div className="inline-flex items-center gap-1.5">
                              <Button
                                size="sm"
                                variant="outline"
                                disabled={!isOwner}
                                onClick={() =>
                                  setEditingDamage({
                                    id: dt.id,
                                    name: dt.name,
                                    severity: dt.severity,
                                    default_fee_usd: String(dt.default_fee_usd),
                                    default_fee_lkr: String(dt.default_fee_lkr),
                                    description: dt.description || '',
                                    active: isActive,
                                  })
                                }
                              >
                                <Pencil className="w-3 h-3" />
                                Edit
                              </Button>
                              <Button
                                size="sm"
                                variant="outline"
                                disabled={!isOwner}
                                onClick={() => handleToggleDamageActive(dt)}
                              >
                                {isActive ? 'Disable' : 'Enable'}
                              </Button>
                              <Button
                                size="sm"
                                variant="ghost"
                                disabled={!isOwner}
                                title="Delete damage item"
                                onClick={() => setConfirmDeleteDamageId(dt.id)}
                                className="text-[#DC2626] hover:bg-[#DC2626]/10"
                              >
                                <Trash2 className="w-3.5 h-3.5" />
                              </Button>
                            </div>
                          )}
                        </td>
                      </tr>
                    );
                  })}
                </tbody>
              </table>
            </div>
          </Card>

          <Card className="p-5 h-fit">
            <h3 className="text-sm font-bold text-[#123B50] mb-3 flex items-center gap-2">
              <Plus className="w-4 h-4 text-[#159A9C]" />
              Add Damage Charge Item
            </h3>
            <form onSubmit={handleCreateDamage} className="space-y-3">
              <div>
                <FieldLabel required>Damage Title</FieldLabel>
                <Input
                  value={dmgName}
                  onChange={(e) => setDmgName(e.target.value)}
                  placeholder="e.g. Tail Chop / Rail Crush"
                  required
                />
              </div>
              <div>
                <FieldLabel>Severity</FieldLabel>
                <Select value={dmgSev} onChange={(e) => setDmgSev(e.target.value as DamageSeverity)}>
                  <option value="MINOR">Minor</option>
                  <option value="MODERATE">Moderate</option>
                  <option value="MAJOR">Major</option>
                </Select>
              </div>
              <div className="grid grid-cols-2 gap-2">
                <div>
                  <FieldLabel required>USD Fee</FieldLabel>
                  <Input
                    type="number"
                    min="0"
                    step="0.01"
                    value={dmgUsd}
                    onChange={(e) => {
                      const v = e.target.value;
                      setDmgUsd(v);
                      const lkr = usdToLkr(v, activeExchangeRate);
                      if (v.trim() === '' || lkr !== '') setDmgLkr(lkr);
                    }}
                    required
                  />
                </div>
                <div>
                  <FieldLabel required>LKR Fee</FieldLabel>
                  <Input
                    type="number"
                    min="0"
                    step="1"
                    value={dmgLkr}
                    onChange={(e) => {
                      const v = e.target.value;
                      setDmgLkr(v);
                      const usd = lkrToUsd(v, activeExchangeRate);
                      if (v.trim() === '' || usd !== '') setDmgUsd(usd);
                    }}
                    required
                  />
                </div>
              </div>
              <p className="text-[11px] text-slate-500 -mt-1">
                USD and LKR are linked at 1 USD = {activeExchangeRate} LKR.
              </p>
              <div>
                <FieldLabel>Description / Inspection Note</FieldLabel>
                <Textarea
                  className="min-h-[76px]"
                  value={dmgDesc}
                  onChange={(e) => setDmgDesc(e.target.value)}
                  placeholder="Explain when staff should apply this charge..."
                />
              </div>
              <label className="flex items-center gap-2 text-xs font-medium text-[#263238] cursor-pointer">
                <input
                  type="checkbox"
                  checked={dmgActive}
                  onChange={(e) => setDmgActive(e.target.checked)}
                  className="h-4 w-4 accent-[#159A9C]"
                />
                Available in Return Inspections
              </label>
              <Button type="submit" size="sm" className="w-full" disabled={!isOwner}>
                <Plus className="w-4 h-4" />
                Add to Schedule
              </Button>
            </form>
          </Card>
        </div>
      )}

      {/* 6. CURRENCY & LOYALTY */}
      {section === 'currency' && (
        <div className="grid grid-cols-1 lg:grid-cols-2 gap-6">
          <Card className="p-5 space-y-4">
            <h3 className="text-sm font-bold text-[#123B50] flex items-center gap-2">
              <Coins className="w-4 h-4 text-[#159A9C]" />
              USD ↔ LKR Exchange Rate
            </h3>
            <form onSubmit={handleUpdateExchangeRate} className="flex items-end gap-2">
              <div className="flex-1">
                <FieldLabel>1 USD = LKR</FieldLabel>
                <Input type="number" step="0.01" value={newExRate} onChange={(e) => setNewExRate(e.target.value)} required />
              </div>
              <Button type="submit" disabled={!isOwner}>
                Update Rate
              </Button>
            </form>
            <div className="border-t border-slate-100 pt-3">
              <p className="text-xs font-semibold text-[#123B50] mb-2">Historical Exchange Rate Log</p>
              <div className="space-y-1.5 text-xs">
                {data.exchangeRates.map((er: any) => (
                  <div key={er.id} className="flex justify-between text-slate-600">
                    <span>{formatDateTime(er.effective_from)}</span>
                    <span className="font-mono font-semibold text-[#263238]">1 USD = {er.rate} LKR</span>
                  </div>
                ))}
              </div>
            </div>
          </Card>

          <Card className="p-5 space-y-4">
            <div className="flex items-center justify-between">
              <h3 className="text-sm font-bold text-[#123B50]">Loyalty Discount Thresholds</h3>
              <Button size="sm" onClick={handleSaveTiers} disabled={!isOwner}>
                Save Tiers
              </Button>
            </div>
            <div className="space-y-2">
              {tiersDraft.map((t, idx) => (
                <div key={idx} className="grid grid-cols-3 gap-2">
                  <Input
                    value={t.name}
                    onChange={(e) => {
                      const next = [...tiersDraft];
                      next[idx] = { ...t, name: e.target.value };
                      setTiersDraft(next);
                    }}
                  />
                  <MoneyPairInput
                    min="0"
                    title="Minimum lifetime spend in USD"
                    value={String(t.min_usd)}
                    currency="USD"
                    exchangeRate={activeExchangeRate}
                    onChange={(v) => {
                      const next = [...tiersDraft];
                      next[idx] = { ...t, min_usd: Number(v) };
                      setTiersDraft(next);
                    }}
                  />
                  <Input
                    type="number"
                    value={t.discount_percent}
                    onChange={(e) => {
                      const next = [...tiersDraft];
                      next[idx] = { ...t, discount_percent: Number(e.target.value) };
                      setTiersDraft(next);
                    }}
                  />
                </div>
              ))}
            </div>
          </Card>
        </div>
      )}

      {/* 7. REPORTS */}
      {section === 'reports' && <ReportsPanel authToken={authToken} />}

      {/* EDIT USER ACCOUNT MODAL */}
      <Modal
        open={Boolean(editingUser)}
        onClose={() => setEditingUser(null)}
        title="Edit User Account"
        subtitle={editingUser ? `Update credentials or role for ${editingUser.name}` : undefined}
        maxWidthClass="max-w-md"
      >
        {editingUser && (
          <form onSubmit={handleSaveEditUser} className="space-y-4">
            <div>
              <FieldLabel required>Name (Sign-In Username)</FieldLabel>
              <Input
                value={editingUser.name}
                onChange={(e) => setEditingUser({ ...editingUser, name: e.target.value })}
                required
              />
            </div>
            <div>
              <FieldLabel>Email (Optional)</FieldLabel>
              <Input
                type="email"
                value={editingUser.email}
                onChange={(e) => setEditingUser({ ...editingUser, email: e.target.value })}
              />
            </div>
            <div>
              <FieldLabel>User Role</FieldLabel>
              <Select
                value={editingUser.role}
                onChange={(e) => setEditingUser({ ...editingUser, role: e.target.value as StaffRoleName })}
              >
                <option value="STAFF">Counter Staff</option>
                <option value="MANAGER">Shop Manager</option>
                <option value="OWNER">Owner (Full Access)</option>
              </Select>
            </div>
            <div>
              <FieldLabel>
                <span className="inline-flex items-center gap-1">
                  <KeyRound className="w-3.5 h-3.5 text-[#159A9C]" />
                  {editingUser.has_pin ? 'Change 4-Digit PIN (leave blank to keep current)' : 'Set 4-Digit Login PIN'}
                </span>
              </FieldLabel>
              <Input
                type="text"
                inputMode="numeric"
                pattern="\d{4}"
                maxLength={4}
                autoComplete="off"
                placeholder={editingUser.has_pin ? 'Enter 4 digits to replace' : 'e.g. 4829'}
                value={editingUser.newPin}
                disabled={editingUser.clearPin}
                onChange={(e) =>
                  setEditingUser({
                    ...editingUser,
                    newPin: e.target.value.replace(/\D/g, '').slice(0, 4),
                    clearPin: false,
                  })
                }
              />
              {editingUser.has_pin && (
                <label className="mt-2 flex items-center gap-2 text-[11px] text-slate-600 cursor-pointer">
                  <input
                    type="checkbox"
                    checked={editingUser.clearPin}
                    onChange={(e) =>
                      setEditingUser({
                        ...editingUser,
                        clearPin: e.target.checked,
                        newPin: e.target.checked ? '' : editingUser.newPin,
                      })
                    }
                    className="h-3.5 w-3.5 accent-[#DC2626]"
                  />
                  Remove 4-digit PIN (switch back to password only)
                </label>
              )}
            </div>
            <div>
              <FieldLabel>
                <span className="inline-flex items-center gap-1">
                  <Lock className="w-3.5 h-3.5 text-[#159A9C]" />
                  New Password (Optional, leave blank to keep current)
                </span>
              </FieldLabel>
              <Input
                type="password"
                placeholder="Min 8 characters to change"
                value={editingUser.newPassword}
                onChange={(e) => setEditingUser({ ...editingUser, newPassword: e.target.value })}
                minLength={editingUser.newPassword ? 8 : undefined}
              />
            </div>
            <label className="flex items-center gap-2 text-xs font-medium text-[#263238] cursor-pointer">
              <input
                type="checkbox"
                checked={editingUser.active}
                onChange={(e) => setEditingUser({ ...editingUser, active: e.target.checked })}
                className="h-4 w-4 accent-[#159A9C]"
              />
              Account Active (can sign in to POS)
            </label>
            <div className="flex items-center justify-end gap-2 pt-2 border-t border-slate-200">
              <Button type="button" variant="outline" onClick={() => setEditingUser(null)}>
                Cancel
              </Button>
              <Button type="submit">Save Changes</Button>
            </div>
          </form>
        )}
      </Modal>

      {/* EDIT DAMAGE FEE SCHEDULE ITEM MODAL */}
      <Modal
        open={Boolean(editingDamage)}
        onClose={() => setEditingDamage(null)}
        title="Customize Damage Fee Item"
        subtitle={editingDamage ? `Update pricing, severity, and notes for ${editingDamage.name}` : undefined}
        maxWidthClass="max-w-md"
      >
        {editingDamage && (
          <form onSubmit={handleSaveEditDamage} className="space-y-4">
            <div>
              <FieldLabel required>Damage Title</FieldLabel>
              <Input
                value={editingDamage.name}
                onChange={(e) => setEditingDamage({ ...editingDamage, name: e.target.value })}
                required
              />
            </div>
            <div>
              <FieldLabel>Severity</FieldLabel>
              <Select
                value={editingDamage.severity}
                onChange={(e) => setEditingDamage({ ...editingDamage, severity: e.target.value as DamageSeverity })}
              >
                <option value="MINOR">Minor</option>
                <option value="MODERATE">Moderate</option>
                <option value="MAJOR">Major</option>
              </Select>
            </div>
            <div className="grid grid-cols-2 gap-3">
              <div>
                <FieldLabel required>USD Fee</FieldLabel>
                <Input
                  type="number"
                  min="0"
                  step="0.01"
                  value={editingDamage.default_fee_usd}
                  onChange={(e) => {
                    const v = e.target.value;
                    const lkr = usdToLkr(v, activeExchangeRate);
                    setEditingDamage({
                      ...editingDamage,
                      default_fee_usd: v,
                      default_fee_lkr: v.trim() === '' || lkr !== '' ? lkr : editingDamage.default_fee_lkr,
                    });
                  }}
                  required
                />
              </div>
              <div>
                <FieldLabel required>LKR Fee</FieldLabel>
                <Input
                  type="number"
                  min="0"
                  step="1"
                  value={editingDamage.default_fee_lkr}
                  onChange={(e) => {
                    const v = e.target.value;
                    const usd = lkrToUsd(v, activeExchangeRate);
                    setEditingDamage({
                      ...editingDamage,
                      default_fee_lkr: v,
                      default_fee_usd: v.trim() === '' || usd !== '' ? usd : editingDamage.default_fee_usd,
                    });
                  }}
                  required
                />
              </div>
            </div>
            <p className="text-[11px] text-slate-500 -mt-2">
              USD and LKR are linked at 1 USD = {activeExchangeRate} LKR.
            </p>
            <div>
              <FieldLabel>Description / Repair Guidance</FieldLabel>
              <Textarea
                className="min-h-[84px]"
                value={editingDamage.description}
                onChange={(e) => setEditingDamage({ ...editingDamage, description: e.target.value })}
                placeholder="Notes shown for staff reference..."
              />
            </div>
            <label className="flex items-center gap-2 text-xs font-medium text-[#263238] cursor-pointer">
              <input
                type="checkbox"
                checked={editingDamage.active}
                onChange={(e) => setEditingDamage({ ...editingDamage, active: e.target.checked })}
                className="h-4 w-4 accent-[#159A9C]"
              />
              Active (selectable during board return inspections)
            </label>
            <div className="flex items-center justify-end gap-2 pt-2 border-t border-slate-200">
              <Button type="button" variant="outline" onClick={() => setEditingDamage(null)}>
                Cancel
              </Button>
              <Button type="submit">Save Fee Item</Button>
            </div>
          </form>
        )}
      </Modal>
    </div>
  );
};

const RateRow: React.FC<{
  rate: any;
  exchangeRate: number;
  disabled: boolean;
  onSave: (id: number, updates: Record<string, number>) => void;
}> = ({ rate, exchangeRate, disabled, onSave }) => {
  // USD and LKR are linked both ways through the active exchange rate.
  const calcLkr = (usdVal: string) => usdToLkr(usdVal, exchangeRate);
  const calcUsd = (lkrVal: string) => lkrToUsd(lkrVal, exchangeRate);
  const linked = (
    setSelf: (v: string) => void,
    setOther: (v: string) => void,
    convert: (v: string) => string,
  ) => (val: string) => {
    setSelf(val);
    if (val.trim() === '') {
      setOther('');
      return;
    }
    const next = convert(val);
    if (next !== '') setOther(next);
  };

  const [usd, setUsd] = useState(String(rate.price_usd));
  const [lkr, setLkr] = useState(String(rate.price_lkr));
  const [lateUsd, setLateUsd] = useState(String(rate.late_fee_per_hour_usd));
  const [lateLkr, setLateLkr] = useState(String(rate.late_fee_per_hour_lkr));
  const [grace, setGrace] = useState(String(rate.grace_minutes));

  useEffect(() => {
    setUsd(String(rate.price_usd));
    setLkr(String(rate.price_lkr));
    setLateUsd(String(rate.late_fee_per_hour_usd));
    setLateLkr(String(rate.late_fee_per_hour_lkr));
    setGrace(String(rate.grace_minutes));
  }, [
    rate.price_usd,
    rate.price_lkr,
    rate.late_fee_per_hour_usd,
    rate.late_fee_per_hour_lkr,
    rate.grace_minutes,
  ]);

  const handleUsdChange = linked(setUsd, setLkr, calcLkr);
  const handleLkrChange = linked(setLkr, setUsd, calcUsd);
  const handleLateUsdChange = linked(setLateUsd, setLateLkr, calcLkr);
  const handleLateLkrChange = linked(setLateLkr, setLateUsd, calcUsd);
  const linkTitle = `Linked: 1 USD = ${exchangeRate} LKR`;

  return (
    <tr>
      <td className="py-2 pr-3 font-semibold text-[#123B50]">{periodLabel(rate.period_type)}</td>
      <td className="py-2 pr-2">
        <Input
          className="h-8 text-xs font-mono w-20"
          value={usd}
          onChange={(e) => handleUsdChange(e.target.value)}
          title={linkTitle}
        />
      </td>
      <td className="py-2 pr-2">
        <Input
          className="h-8 text-xs font-mono w-24"
          value={lkr}
          onChange={(e) => handleLkrChange(e.target.value)}
          title={linkTitle}
        />
      </td>
      <td className="py-2 pr-2">
        <Input
          className="h-8 text-xs font-mono w-20"
          value={lateUsd}
          onChange={(e) => handleLateUsdChange(e.target.value)}
          title={linkTitle}
        />
      </td>
      <td className="py-2 pr-2">
        <Input
          className="h-8 text-xs font-mono w-24"
          value={lateLkr}
          onChange={(e) => handleLateLkrChange(e.target.value)}
          title={linkTitle}
        />
      </td>
      <td className="py-2 pr-2">
        <Input className="h-8 text-xs font-mono w-16" value={grace} onChange={(e) => setGrace(e.target.value)} />
      </td>
      <td className="py-2 text-right">
        <Button
          size="sm"
          variant="outline"
          disabled={disabled}
          onClick={() =>
            onSave(rate.id, {
              price_usd: Number(usd),
              price_lkr: Number(lkr),
              late_fee_per_hour_usd: Number(lateUsd),
              late_fee_per_hour_lkr: Number(lateLkr),
              grace_minutes: Number(grace),
            })
          }
        >
          Save
        </Button>
      </td>
    </tr>
  );
};
