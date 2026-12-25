import React, { useCallback, useEffect, useMemo, useState } from 'react';
import {
  AlertTriangle,
  Bell,
  CalendarDays,
  ClipboardCheck,
  Copy,
  CreditCard,
  Download,
  ExternalLink,
  LayoutDashboard,
  LogOut,
  Menu,
  MessageCircle,
  Package,
  Pencil,
  Plus,
  Printer,
  QrCode,
  RefreshCw,
  Search,
  Settings,
  SlidersHorizontal,
  Trash2,
  Users,
  Wrench,
} from 'lucide-react';
import type {
  Customer,
  DamageType,
  RentalDetail,
  RentalRequestRecord,
  StaffUserPublic,
  Surfboard,
  SurfboardCategory,
} from '@mashmellow/shared';
import { hasPermission, periodLabel } from '@mashmellow/shared';
import { MoneyPairInput } from './ui/MoneyPairInput.tsx';
import { SourceTag } from './ui/SourceTag.tsx';
import { RentalWhoLine } from './RentalActivityPanel.tsx';
import { BiometricSetting } from './BiometricSignIn.tsx';
import { WHATSAPP_UPDATED_EVENT } from './InvoiceWhatsAppPanel.tsx';
import { formatDateTime, formatMoney } from '../lib/utils.ts';
import { Button, Card, EmptyState, FieldLabel, Input, Modal, Select, StatusLabel } from './ui/primitives.tsx';
import { PWAInstallButton } from './PWAInstallButton.tsx';
import { PosCounterView } from './PosCounterView.tsx';
import { RentalWorkspaceModal } from './RentalWorkspaceModal.tsx';
import { OwnerAdmin, type AdminSection } from './OwnerAdmin.tsx';
import { DailySummaryView } from './DailySummaryView.tsx';
import { RequestTicketModal } from './RequestTicketModal.tsx';
import {
  BoardEditorModal,
  BulkBoardEditorModal,
  BulkCategoryEditorModal,
  CategoryEditorModal,
} from './FleetModals.tsx';
import { applyThemeConfig } from '../lib/theme.ts';
import {
  buildQrWhatsAppUrl,
  downloadQrPosterPng,
  printQrPoster,
  type QrPayload,
} from '../lib/qrTools.ts';

interface StaffDashboardProps {
  authToken: string;
  user: StaffUserPublic;
  onLogout: () => void;
  onSwitchToGuest: () => void;
  onSessionUpdated?: (token: string, user: StaffUserPublic) => void;
}

type NavTab = 'summary' | 'pos' | 'rentals' | 'requests' | 'inventory' | 'customers' | 'overview' | 'admin';

export const StaffDashboard: React.FC<StaffDashboardProps> = ({
  authToken,
  user,
  onLogout,
  onSwitchToGuest,
  onSessionUpdated,
}) => {
  const [tab, setTab] = useState<NavTab>('summary');
  const [wsConnected, setWsConnected] = useState(false);
  const [summaryRefreshSignal, setSummaryRefreshSignal] = useState(0);

  const [summary, setSummary] = useState<any>(null);
  const [requests, setRequests] = useState<RentalRequestRecord[]>([]);
  const [rentals, setRentals] = useState<RentalDetail[]>([]);
  const [boards, setBoards] = useState<Surfboard[]>([]);
  const [categories, setCategories] = useState<SurfboardCategory[]>([]);
  const [damageTypes, setDamageTypes] = useState<DamageType[]>([]);
  const [customers, setCustomers] = useState<Customer[]>([]);
  const [shopBrandName, setShopBrandName] = useState('Mashmellow POS');
  const [fxRate, setFxRate] = useState(300);
  const [loading, setLoading] = useState(true);

  // Filters
  // OPEN = still in progress (not completed or cancelled), so finished rentals drop off the list.
  const [rentalFilter, setRentalFilter] = useState('OPEN');
  const [queueView, setQueueView] = useState<'waiting' | 'rented' | 'rejected'>('waiting');
  const [rentalSearch, setRentalSearch] = useState('');
  const [boardSearch, setBoardSearch] = useState('');
  const [boardCatFilter, setBoardCatFilter] = useState(0);
  const [boardStatusFilter, setBoardStatusFilter] = useState('');
  const [customerSearch, setCustomerSearch] = useState('');

  // Modals
  const [selectedRental, setSelectedRental] = useState<RentalDetail | null>(null);
  const [initialReturnItemId, setInitialReturnItemId] = useState<number | null>(null);
  const [workspaceInitialTab, setWorkspaceInitialTab] = useState<'boards' | 'billing' | 'adjust'>('boards');
  const [workspaceOpenAddBoard, setWorkspaceOpenAddBoard] = useState(false);
  const [viewingRequest, setViewingRequest] = useState<RentalRequestRecord | null>(null);
  const [approvingReq, setApprovingReq] = useState<RentalRequestRecord | null>(null);
  const [selectedBoardIds, setSelectedBoardIds] = useState<number[]>([]);
  const [approveDeposit, setApproveDeposit] = useState('');
  const [approveBusy, setApproveBusy] = useState(false);
  const [approveError, setApproveError] = useState('');
  const [approvalWhatsapp, setApprovalWhatsapp] = useState<{ waLink: string; rentalCode: string } | null>(null);

  const [qrModalOpen, setQrModalOpen] = useState(false);
  const [qrPayload, setQrPayload] = useState<QrPayload | null>(null);
  const [qrModalPhone, setQrModalPhone] = useState('');
  const [qrModalCopied, setQrModalCopied] = useState(false);
  const [adminInitialSection, setAdminInitialSection] = useState<AdminSection>('settings');
  const [mobileMoreOpen, setMobileMoreOpen] = useState(false);
  const [quickActionMode, setQuickActionMode] = useState<'extend' | 'return' | 'search' | null>(null);
  const [quickActionSearch, setQuickActionSearch] = useState('');

  const [inventorySubTab, setInventorySubTab] = useState<'boards' | 'categories'>('boards');
  const [boardEditorState, setBoardEditorState] = useState<{ open: boolean; board: Surfboard | null }>({
    open: false,
    board: null,
  });
  const [categoryEditorState, setCategoryEditorState] = useState<{
    open: boolean;
    category: SurfboardCategory | null;
  }>({
    open: false,
    category: null,
  });

  // Bulk selection & actions in Fleet & Inventory
  const [selectedFleetBoardIds, setSelectedFleetBoardIds] = useState<number[]>([]);
  const [bulkBoardCatId, setBulkBoardCatId] = useState('');
  const [bulkBoardStatus, setBulkBoardStatus] = useState('');
  const [bulkBoardBusy, setBulkBoardBusy] = useState(false);
  const [bulkBoardEditorOpen, setBulkBoardEditorOpen] = useState(false);
  const [selectedCategoryIds, setSelectedCategoryIds] = useState<number[]>([]);
  const [bulkCategoryEditorOpen, setBulkCategoryEditorOpen] = useState(false);
  const [fleetBulkNotice, setFleetBulkNotice] = useState('');

  const [boardHistoryModal, setBoardHistoryModal] = useState<{ board: Surfboard; history: any[] } | null>(null);
  const [customerProfileModal, setCustomerProfileModal] = useState<{
    customer: Customer;
    rentals: RentalDetail[];
    loyaltyTransactions: any[];
    idPhotoUrl?: string;
  } | null>(null);

  const authedFetch = useCallback(
    async (url: string, init: RequestInit = {}) => {
      const headers = new Headers(init.headers);
      headers.set('Authorization', `Bearer ${authToken}`);
      if (init.body && !headers.has('Content-Type')) {
        headers.set('Content-Type', 'application/json');
      }
      const resp = await fetch(url, { ...init, headers });
      if (resp.status === 401) {
        onLogout();
      }
      return resp;
    },
    [authToken, onLogout],
  );

  const loadAll = useCallback(async () => {
    try {
      // The summary needs 'dashboard:view'; without it the other tabs still load.
      const canSeeSummary = hasPermission(user, 'dashboard:view');
      const [sumR, reqR, renR, invR, custR] = await Promise.all([
        canSeeSummary ? authedFetch('/api/dashboard/summary') : Promise.resolve(null),
        authedFetch('/api/requests'),
        authedFetch('/api/rentals'),
        authedFetch('/api/inventory'),
        authedFetch('/api/customers'),
      ]);
      const [sumD, reqD, renD, invD, custD] = await Promise.all([
        sumR && sumR.ok ? sumR.json() : Promise.resolve(null),
        reqR.json(),
        renR.json(),
        invR.json(),
        custR.json(),
      ]);
      setSummary(sumD);
      setRequests(reqD.requests || []);
      setRentals(renD.rentals || []);
      setBoards(invD.boards || []);
      setCategories(invD.categories || []);
      setDamageTypes(invD.damageTypes || []);
      setCustomers(custD.customers || []);
      setSummaryRefreshSignal((n) => n + 1);
    } finally {
      setLoading(false);
    }
  }, [authedFetch, user]);

  const loadBranding = useCallback(async () => {
    try {
      const resp = await fetch('/api/public/catalog');
      const data = await resp.json();
      if (data?.theme) applyThemeConfig(data.theme);
      if (data?.shop?.shop_name) setShopBrandName(data.shop.shop_name);
      if (Number(data?.exchangeRate) > 0) setFxRate(Number(data.exchangeRate));
    } catch {
      // silent
    }
  }, []);

  // Re-read this user's role and permissions after the owner changes them,
  // so tabs appear or disappear without signing in again.
  const refreshMyPermissions = useCallback(async () => {
    if (user.id <= 0) return; // dev-mode and passcode owners always have full access
    const resp = await authedFetch('/api/auth/me');
    if (!resp.ok) return;
    const json = await resp.json().catch(() => null);
    const next = json?.user as StaffUserPublic | undefined;
    if (!next) return;
    const changed = next.role !== user.role || [...next.permissions].sort().join() !== [...user.permissions].sort().join();
    if (changed) onSessionUpdated?.(authToken, next);
  }, [authToken, authedFetch, onSessionUpdated, user]);

  useEffect(() => {
    loadAll();
    loadBranding();
  }, [loadAll, loadBranding]);

  // Also check when the tab comes back into view (e.g. a tablet left asleep).
  useEffect(() => {
    const onVisible = () => {
      if (document.visibilityState === 'visible') refreshMyPermissions();
    };
    document.addEventListener('visibilitychange', onVisible);
    return () => document.removeEventListener('visibilitychange', onVisible);
  }, [refreshMyPermissions]);

  useEffect(() => {
    // The GitHub Pages demo has no server to push live updates.
    if (__DEMO_BUILD__) return;
    const proto = window.location.protocol === 'https:' ? 'wss:' : 'ws:';
    const ws = new WebSocket(`${proto}//${window.location.host}/ws`);
    ws.onopen = () => setWsConnected(true);
    ws.onclose = () => setWsConnected(false);
    ws.onmessage = (evt) => {
      try {
        const msg = JSON.parse(evt.data);
        if (
          ['request:created', 'request:updated', 'rental:updated', 'inventory:updated', 'notification:created'].includes(
            msg.event,
          )
        ) {
          loadAll();
        }
        if (msg.event === 'staff:permissions-updated') {
          refreshMyPermissions();
        }
        if (msg.event === 'whatsapp:updated') {
          window.dispatchEvent(new CustomEvent(WHATSAPP_UPDATED_EVENT, { detail: msg.payload ?? {} }));
        }
        if (msg.event === 'settings:updated') {
          if (msg.payload?.themeConfig) applyThemeConfig(msg.payload.themeConfig);
          if (msg.payload?.shopProfile?.shop_name) setShopBrandName(msg.payload.shopProfile.shop_name);
          loadBranding();
        }
      } catch {
        // ignore
      }
    };
    return () => ws.close();
  }, [loadAll, loadBranding, refreshMyPermissions]);

  const anyModalOpen = Boolean(
    selectedRental ||
      viewingRequest ||
      approvingReq ||
      qrModalOpen ||
      mobileMoreOpen ||
      boardEditorState.open ||
      categoryEditorState.open ||
      bulkBoardEditorOpen ||
      bulkCategoryEditorOpen ||
      boardHistoryModal ||
      customerProfileModal ||
      quickActionMode,
  );

  // Global POS keyboard shortcuts: Ctrl+N (New Rental), Ctrl+E (Extend), Ctrl+R (Return), Ctrl+Q (QR Queue), Ctrl+S (Search)
  useEffect(() => {
    const onKeyDown = (e: KeyboardEvent) => {
      if (!(e.ctrlKey || e.metaKey) || e.altKey || e.shiftKey) return;
      const target = e.target as HTMLElement | null;
      if (
        target &&
        (target.tagName === 'INPUT' || target.tagName === 'TEXTAREA' || target.tagName === 'SELECT' || target.isContentEditable)
      ) {
        return;
      }
      if (anyModalOpen) return;

      const key = e.key.toLowerCase();
      if (key === 'n') {
        e.preventDefault();
        setTab('pos');
      } else if (key === 'e') {
        e.preventDefault();
        setQuickActionSearch('');
        setQuickActionMode('extend');
      } else if (key === 'r') {
        e.preventDefault();
        setQuickActionSearch('');
        setQuickActionMode('return');
      } else if (key === 'q') {
        e.preventDefault();
        setTab('requests');
      } else if (key === 's') {
        e.preventDefault();
        setQuickActionSearch('');
        setQuickActionMode('search');
      }
    };
    window.addEventListener('keydown', onKeyDown);
    return () => window.removeEventListener('keydown', onKeyDown);
  }, [anyModalOpen]);

  const openQrCounterModal = async () => {
    setQrModalOpen(true);
    setQrModalCopied(false);
    const resp = await fetch('/api/public/qr');
    const data = await resp.json();
    setQrPayload(data);
  };

  const openQrSettingsTab = () => {
    setQrModalOpen(false);
    setAdminInitialSection('qr');
    setTab('admin');
  };

  const openApproveModal = (reqRec: RentalRequestRecord) => {
    setApprovingReq(reqRec);
    // Counter bookings carry the boards picked at the POS; tick the ones still available.
    const preferred = reqRec.items.flatMap((i) => i.preferred_board_ids ?? []);
    setSelectedBoardIds(
      preferred.filter((id) => boards.some((b) => b.id === id && b.status === 'AVAILABLE')),
    );
    setApproveError('');
    setApprovalWhatsapp(null);
    let dep = 0;
    for (const item of reqRec.items) {
      const cat = categories.find((c) => c.id === item.category_id);
      if (cat) {
        dep += item.quantity * (reqRec.currency === 'USD' ? cat.default_deposit_usd : cat.default_deposit_lkr);
      }
    }
    setApproveDeposit(String(dep));
  };

  const openRentalById = useCallback(
    async (rentalId: number, opts?: { focusReturnItemId?: number | null }) => {
      const existing = rentals.find((r) => r.id === rentalId);
      setWorkspaceInitialTab('boards');
      setWorkspaceOpenAddBoard(false);
      setInitialReturnItemId(opts?.focusReturnItemId ?? null);
      if (existing) {
        setSelectedRental(existing);
        return;
      }
      try {
        const resp = await authedFetch(`/api/rentals/${rentalId}`);
        if (resp.ok) {
          const data = await resp.json();
          if (data?.rental) setSelectedRental(data.rental);
        }
      } catch {
        // silent
      }
    },
    [rentals, authedFetch],
  );

  const openRequestById = useCallback(
    (requestId: number) => {
      const found = requests.find((r) => r.id === requestId);
      if (found) {
        setViewingRequest(found);
      } else {
        setTab('requests');
      }
    },
    [requests],
  );

  const handleConfirmApprove = async () => {
    if (!approvingReq) return;
    if (selectedBoardIds.length === 0) {
      setApproveError('Select at least one available surfboard.');
      return;
    }
    setApproveBusy(true);
    setApproveError('');
    try {
      const resp = await authedFetch(`/api/requests/${approvingReq.id}/approve`, {
        method: 'POST',
        body: JSON.stringify({
          boardIds: selectedBoardIds,
          depositAmount: Number(approveDeposit || 0),
          depositMethod: 'CASH',
        }),
      });
      const data = await resp.json();
      if (!resp.ok) {
        setApproveError(data.error || 'Could not allocate boards.');
      } else {
        setApprovalWhatsapp({ waLink: data.whatsapp?.waLink, rentalCode: data.rental.rental_code });
        setApprovingReq(null);
        await loadAll();
        setSelectedRental(data.rental);
      }
    } finally {
      setApproveBusy(false);
    }
  };

  const handleRejectRequest = async (id: number, reason = 'Unavailable at requested time') => {
    const resp = await authedFetch(`/api/requests/${id}/reject`, {
      method: 'POST',
      body: JSON.stringify({ reason }),
    });
    if (!resp.ok) {
      throw new Error('Could not decline request.');
    }
    await loadAll();
  };

  const isOwner = user.role === 'OWNER';
  const handleDeleteRequest = async (r: RentalRequestRecord) => {
    if (!window.confirm(`Delete rejected request ${r.request_code} for ${r.customer_name}? This cannot be undone.`)) return;
    const resp = await authedFetch(`/api/requests/${r.id}`, { method: 'DELETE' });
    if (!resp.ok) {
      const data = await resp.json().catch(() => ({}));
      window.alert(data.error ?? 'Could not delete request.');
      return;
    }
    if (viewingRequest?.id === r.id) setViewingRequest(null);
    await loadAll();
  };

  const handleBoardStatusChange = async (boardId: number, nextStatus: string) => {
    await authedFetch(`/api/inventory/${boardId}`, {
      method: 'PATCH',
      body: JSON.stringify({ status: nextStatus }),
    });
    loadAll();
  };

  const openBoardHistory = async (board: Surfboard) => {
    const resp = await authedFetch(`/api/inventory/${board.id}/history`);
    const data = await resp.json();
    setBoardHistoryModal({ board, history: data.history || [] });
  };

  const openCustomerProfile = async (cust: Customer) => {
    const resp = await authedFetch(`/api/customers/${cust.id}`);
    const data = await resp.json();
    let idPhotoUrl: string | undefined;
    if (cust.id_photo_path) {
      const imgResp = await authedFetch(cust.id_photo_path);
      if (imgResp.ok) {
        const blob = await imgResp.blob();
        idPhotoUrl = URL.createObjectURL(blob);
      }
    }
    setCustomerProfileModal({
      customer: data.customer,
      rentals: data.rentals || [],
      loyaltyTransactions: data.loyaltyTransactions || [],
      idPhotoUrl,
    });
  };

  const filteredRentals = useMemo(() => {
    return rentals.filter((r) => {
      const finished = r.status === 'COMPLETED' || r.status === 'CANCELLED';
      // A search looks through finished rentals too, so old bookings can still be found.
      if (rentalFilter === 'OPEN') {
        if (finished && !rentalSearch) return false;
      } else if (rentalFilter && r.status !== rentalFilter) return false;
      if (rentalSearch) {
        const q = rentalSearch.toLowerCase();
        return (
          r.rental_code.toLowerCase().includes(q) ||
          r.customer.full_name.toLowerCase().includes(q) ||
          r.customer.whatsapp_e164.toLowerCase().includes(q) ||
          r.items.some((it) => it.board_number.toLowerCase().includes(q))
        );
      }
      return true;
    });
  }, [rentals, rentalFilter, rentalSearch]);

  const filteredBoards = useMemo(() => {
    return boards.filter((b) => {
      if (boardStatusFilter && b.status !== boardStatusFilter) return false;
      if (boardCatFilter > 0 && b.category_id !== boardCatFilter) return false;
      if (boardSearch) {
        const q = boardSearch.toLowerCase();
        return (
          b.board_number.toLowerCase().includes(q) ||
          b.brand.toLowerCase().includes(q) ||
          b.model.toLowerCase().includes(q)
        );
      }
      return true;
    });
  }, [boards, boardStatusFilter, boardCatFilter, boardSearch]);

  useEffect(() => {
    const validBoardIds = new Set(boards.map((b) => b.id));
    setSelectedFleetBoardIds((prev) => prev.filter((id) => validBoardIds.has(id)));
  }, [boards]);

  useEffect(() => {
    const validCatIds = new Set(categories.map((c) => c.id));
    setSelectedCategoryIds((prev) => prev.filter((id) => validCatIds.has(id)));
  }, [categories]);

  const selectedFleetBoards = useMemo(
    () => boards.filter((b) => selectedFleetBoardIds.includes(b.id)),
    [boards, selectedFleetBoardIds],
  );

  const selectedCategories = useMemo(
    () => categories.filter((c) => selectedCategoryIds.includes(c.id)),
    [categories, selectedCategoryIds],
  );

  const filteredBoardIds = useMemo(() => filteredBoards.map((b) => b.id), [filteredBoards]);
  const allFilteredBoardsSelected =
    filteredBoardIds.length > 0 && filteredBoardIds.every((id) => selectedFleetBoardIds.includes(id));
  const someFilteredBoardsSelected =
    filteredBoardIds.some((id) => selectedFleetBoardIds.includes(id)) && !allFilteredBoardsSelected;
  const activeCategoryFilterName =
    boardCatFilter > 0 ? categories.find((c) => c.id === boardCatFilter)?.name ?? '' : '';

  const toggleFleetBoardSelection = (boardId: number) => {
    setFleetBulkNotice('');
    setSelectedFleetBoardIds((prev) =>
      prev.includes(boardId) ? prev.filter((id) => id !== boardId) : [...prev, boardId],
    );
  };

  const toggleAllFilteredBoards = () => {
    setFleetBulkNotice('');
    if (allFilteredBoardsSelected) {
      setSelectedFleetBoardIds((prev) => prev.filter((id) => !filteredBoardIds.includes(id)));
    } else {
      setSelectedFleetBoardIds((prev) => Array.from(new Set([...prev, ...filteredBoardIds])));
    }
  };

  const selectBoardsByCategory = (catId: number) => {
    setFleetBulkNotice('');
    if (!catId) return;
    setBoardCatFilter(catId);
    const idsInCat = boards.filter((b) => b.category_id === catId).map((b) => b.id);
    setSelectedFleetBoardIds(idsInCat);
  };

  const handleQuickBulkBoardUpdate = async (updates: Record<string, unknown>, label: string) => {
    if (selectedFleetBoardIds.length === 0) return;
    setBulkBoardBusy(true);
    setFleetBulkNotice('');
    try {
      const resp = await authedFetch('/api/inventory/bulk', {
        method: 'PATCH',
        body: JSON.stringify({
          boardIds: selectedFleetBoardIds,
          updates,
        }),
      });
      const json = await resp.json();
      if (!resp.ok) {
        setFleetBulkNotice(json.error || 'Could not update selected boards.');
        return;
      }
      const count = json.updatedCount ?? selectedFleetBoardIds.length;
      setFleetBulkNotice(`Updated ${count} board${count === 1 ? '' : 's'}: ${label}.`);
      setBulkBoardCatId('');
      setBulkBoardStatus('');
      setSelectedFleetBoardIds([]);
      await loadAll();
    } finally {
      setBulkBoardBusy(false);
    }
  };

  const allCategoriesSelected =
    categories.length > 0 && categories.every((c) => selectedCategoryIds.includes(c.id));

  const toggleCategorySelection = (catId: number) => {
    setFleetBulkNotice('');
    setSelectedCategoryIds((prev) =>
      prev.includes(catId) ? prev.filter((id) => id !== catId) : [...prev, catId],
    );
  };

  const toggleAllCategories = () => {
    setFleetBulkNotice('');
    if (allCategoriesSelected) {
      setSelectedCategoryIds([]);
    } else {
      setSelectedCategoryIds(categories.map((c) => c.id));
    }
  };

  const filteredCustomers = useMemo(() => {
    if (!customerSearch) return customers;
    const q = customerSearch.toLowerCase();
    return customers.filter(
      (c) =>
        c.full_name.toLowerCase().includes(q) ||
        c.whatsapp_e164.toLowerCase().includes(q) ||
        c.passport_or_id.toLowerCase().includes(q),
    );
  }, [customers, customerSearch]);

  // Tabs and buttons follow the role's permissions (Owner Admin > Users & Roles).
  const can = (permission: string) => hasPermission(user, permission);
  const canEditFleet = can('inventory:manage');
  const canOpenAdmin = can('settings:view') || can('reports:view');
  const pendingRequests = useMemo(() => requests.filter((r) => r.status === 'PENDING'), [requests]);
  const rentedRequests = useMemo(
    () => requests.filter((r) => r.status === 'CONVERTED' || r.status === 'APPROVED'),
    [requests],
  );
  const rejectedRequests = useMemo(() => requests.filter((r) => r.status === 'REJECTED'), [requests]);
  const queueList = queueView === 'waiting' ? pendingRequests : queueView === 'rented' ? rentedRequests : rejectedRequests;
  const activeCount = useMemo(
    () => rentals.filter((r) => ['ALLOCATED', 'ACTIVE', 'PARTIAL_RETURN'].includes(r.status)).length,
    [rentals],
  );

  const allNavItems: Array<{ key: NavTab; label: string; icon: React.ReactNode; permission: string | null }> = [
    { key: 'summary', label: 'Summary', icon: <CalendarDays className="w-4 h-4" />, permission: 'dashboard:view' },
    { key: 'pos', label: 'POS Counter', icon: <CreditCard className="w-4 h-4" />, permission: 'rentals:manage' },
    { key: 'rentals', label: `Active (${activeCount})`, icon: <ClipboardCheck className="w-4 h-4" />, permission: 'rentals:manage' },
    { key: 'requests', label: `QR Queue (${pendingRequests.length})`, icon: <Bell className="w-4 h-4" />, permission: 'requests:manage' },
    { key: 'inventory', label: `Fleet (${boards.length})`, icon: <Package className="w-4 h-4" />, permission: 'inventory:view' },
    { key: 'customers', label: 'Customers', icon: <Users className="w-4 h-4" />, permission: 'customers:manage' },
    { key: 'overview', label: 'Metrics', icon: <LayoutDashboard className="w-4 h-4" />, permission: 'dashboard:view' },
    { key: 'admin', label: 'Owner Admin', icon: <Settings className="w-4 h-4" />, permission: canOpenAdmin ? null : '*' },
  ];
  const navItems = allNavItems.filter((item) => item.permission === null || can(item.permission));
  const allowedTabs = navItems.map((item) => item.key).join(',');

  // If permissions change (or the default tab isn't allowed), move to the first allowed tab.
  useEffect(() => {
    const allowed = allowedTabs.split(',').filter(Boolean) as NavTab[];
    if (allowed.length > 0 && !allowed.includes(tab)) setTab(allowed[0]);
  }, [allowedTabs, tab]);

  return (
    <div className="min-h-[100dvh] bg-[#F5F7F6] text-[#263238] flex flex-col lg:flex-row pb-[calc(5.25rem+env(safe-area-inset-bottom))] lg:pb-0">
      {/* Compact POS Left Navigation Rail */}
      <aside className="hidden lg:flex lg:w-56 lg:flex-col lg:fixed lg:inset-y-0 border-r border-[#0E2E3F] bg-[#123B50] text-white">
        <div className="h-14 px-4 border-b border-white/10 flex items-center justify-between">
          <span className="text-sm font-extrabold tracking-tight text-white flex items-center gap-2 truncate">
            <span className="w-2 h-2 rounded-full bg-[#F2C078] shrink-0" />
            <span className="truncate">{shopBrandName}</span>
          </span>
        </div>

        <nav className="flex-1 p-2.5 space-y-1">
          {navItems.map((item) => (
            <button
              key={item.key}
              type="button"
              onClick={() => setTab(item.key)}
              className={`w-full flex items-center gap-2.5 px-3 py-2.5 rounded-lg text-xs font-semibold transition-colors ${
                tab === item.key
                  ? 'bg-[#159A9C] text-white shadow-xs'
                  : 'text-slate-200 hover:bg-white/10 hover:text-white'
              }`}
            >
              {item.icon}
              <span>{item.label}</span>
            </button>
          ))}
        </nav>

        <div className="p-3 border-t border-white/10 space-y-2.5">
          <div className="text-xs">
            <p className="font-semibold text-white truncate">{user.name}</p>
            <p className="text-[11px] text-slate-300 flex items-center gap-1.5">
              <span className={`w-1.5 h-1.5 rounded-full ${wsConnected ? 'bg-[#16A34A]' : 'bg-[#D97706]'}`} />
              {user.role} · {__DEMO_BUILD__ ? 'Demo' : wsConnected ? 'Live sync' : 'Offline'}
            </p>
            {user.id === -1 && (
              <button
                type="button"
                onClick={() => setTab('admin')}
                className="mt-1 text-[11px] font-semibold text-[#F2C078] hover:underline"
              >
                Dev Mode: Add Login Later →
              </button>
            )}
          </div>
          <BiometricSetting token={authToken} user={user} tone="navy" />
          <div className="flex items-center gap-1.5">
            <Button
              size="sm"
              variant="outline"
              className="flex-1 text-xs border-white/25 bg-white/10 text-white hover:bg-white/20"
              onClick={onSwitchToGuest}
            >
              Guest Kiosk
            </Button>
            <Button
              size="sm"
              variant="ghost"
              onClick={onLogout}
              aria-label="Sign out"
              className="text-slate-200 hover:bg-white/10 hover:text-white"
            >
              <LogOut className="w-4 h-4" />
            </Button>
          </div>
        </div>
      </aside>

      {/* Main POS Workspace Shell */}
      <div className="flex-1 lg:pl-56 flex flex-col min-w-0">
        <header className="sticky top-0 z-20 border-b border-[#0E2E3F] bg-[#123B50] text-white pt-safe">
          <div className="h-14 px-3 sm:px-4 flex items-center justify-between gap-2 sm:gap-4">
            <div className="flex items-center gap-2.5 text-xs min-w-0">
              <span className="font-extrabold text-sm text-white lg:hidden flex items-center gap-2 min-w-0">
                <span className="w-2 h-2 rounded-full bg-[#F2C078] shrink-0" />
                <span className="truncate">{shopBrandName}</span>
              </span>
              {summary && (
                <button
                  type="button"
                  onClick={() => setTab('summary')}
                  className="hidden sm:flex items-center gap-3 text-slate-200 hover:text-white transition-colors"
                >
                  <span>
                    Ready:{' '}
                    <strong className="font-mono text-[#F2C078] tabular-nums">
                      {summary.boardStats.available_boards}/{summary.boardStats.total_boards}
                    </strong>
                  </span>
                  <span className="text-white/25">|</span>
                  <span>
                    Out: <strong className="font-mono text-[#6EE7B7] tabular-nums">{summary.boardStats.rented_boards}</strong>
                  </span>
                  <span className="text-white/25">|</span>
                  <span>
                    Due Now: <strong className="font-mono text-[#F2C078] tabular-nums">{summary.overdueRentals}</strong>
                  </span>
                </button>
              )}
            </div>

            <div className="flex items-center gap-1.5 sm:gap-2 shrink-0">
              <PWAInstallButton tone="navy" compact />
              <Button
                size="sm"
                variant="outline"
                onClick={openQrCounterModal}
                aria-label="Counter QR"
                className="border-white/25 bg-white/10 text-white hover:bg-white/20 px-2.5 sm:px-3"
              >
                <QrCode className="w-4 h-4 text-[#F2C078]" />
                <span className="hidden sm:inline">Counter QR</span>
              </Button>
              <Button
                size="sm"
                variant="outline"
                className="hidden sm:inline-flex lg:hidden border-white/25 bg-white/10 text-white hover:bg-white/20"
                onClick={onSwitchToGuest}
              >
                Kiosk
              </Button>
              <button
                type="button"
                onClick={onLogout}
                className="hidden sm:inline-flex lg:hidden p-2 rounded-lg text-slate-200 hover:bg-white/10 hover:text-white min-w-[40px] min-h-[40px] items-center justify-center"
                aria-label="Sign out"
              >
                <LogOut className="w-4 h-4" />
              </button>
            </div>
          </div>
        </header>

        <main className="flex-1 p-3 sm:p-5 max-w-[1600px] w-full mx-auto space-y-4">
          {approvalWhatsapp && (
            <div className="rounded-xl border border-[#16A34A]/30 bg-[#16A34A]/10 p-3 flex flex-col sm:flex-row sm:items-center justify-between gap-2 text-xs text-[#123B50]">
              <span>
                <strong>{approvalWhatsapp.rentalCode} allocated.</strong> Send customer pass via WhatsApp.
              </span>
              <div className="flex items-center gap-2">
                {approvalWhatsapp.waLink && (
                  <a
                    href={approvalWhatsapp.waLink}
                    target="_blank"
                    rel="noreferrer"
                    className="inline-flex items-center gap-1 rounded-md bg-[#16A34A] px-3 py-1.5 text-xs font-semibold text-white"
                  >
                    Open WhatsApp
                    <ExternalLink className="w-3 h-3" />
                  </a>
                )}
                <button type="button" onClick={() => setApprovalWhatsapp(null)} className="px-2 font-semibold">
                  Dismiss
                </button>
              </div>
            </div>
          )}

          {loading ? (
            <div className="py-12 text-center text-sm text-slate-500">Loading POS terminal...</div>
          ) : (
            <>
              {/* TOP TAB: DAILY SUMMARY */}
              {tab === 'summary' && (
                <DailySummaryView
                  authToken={authToken}
                  refreshSignal={summaryRefreshSignal}
                  onOpenRentalById={openRentalById}
                  onNewRental={() => setTab('pos')}
                  onQuickExtend={() => {
                    setQuickActionSearch('');
                    setQuickActionMode('extend');
                  }}
                  onQuickReturn={() => {
                    setQuickActionSearch('');
                    setQuickActionMode('return');
                  }}
                  onOpenQrQueue={() => setTab('requests')}
                  onQuickSearch={() => {
                    setQuickActionSearch('');
                    setQuickActionMode('search');
                  }}
                  onOpenRequestById={openRequestById}
                  onOpenMaintenanceFleet={() => {
                    setBoardStatusFilter('MAINTENANCE');
                    setInventorySubTab('boards');
                    setTab('inventory');
                  }}
                />
              )}

              {/* PRIMARY VIEW: POS COUNTER TERMINAL */}
              {tab === 'pos' && (
                <PosCounterView
                  boards={boards}
                  categories={categories}
                  customers={customers}
                  pendingRequests={pendingRequests}
                  authToken={authToken}
                  onRentalCreated={(rental) => setSelectedRental(rental)}
                  onOpenApproveRequest={openApproveModal}
                  onOpenRequest={(req) => setViewingRequest(req)}
                  onRefreshAll={loadAll}
                />
              )}

              {/* ACTIVE & ALL RENTALS */}
              {tab === 'rentals' && (
                <div className="space-y-4">
                  <div className="flex flex-col sm:flex-row sm:items-center justify-between gap-3">
                    <h2 className="text-lg font-bold text-[#123B50]">Active Rentals, Handovers & Returns</h2>
                    <div className="flex flex-col sm:flex-row sm:items-center gap-2 w-full sm:w-auto">
                      <div className="relative flex-1 sm:flex-none">
                        <Search className="w-4 h-4 text-slate-400 absolute left-3 top-1/2 -translate-y-1/2" />
                        <Input
                          placeholder="Search code, guest, board..."
                          value={rentalSearch}
                          onChange={(e) => setRentalSearch(e.target.value)}
                          className="pl-9 w-full sm:w-56 text-xs"
                        />
                      </div>
                      <Select
                        value={rentalFilter}
                        onChange={(e) => setRentalFilter(e.target.value)}
                        className="w-full sm:w-44 text-xs"
                      >
                        <option value="OPEN">In progress</option>
                        <option value="">All Statuses</option>
                        <option value="ALLOCATED">Allocated</option>
                        <option value="ACTIVE">Active</option>
                        <option value="PARTIAL_RETURN">Partial Return</option>
                        <option value="COMPLETED">Completed</option>
                      </Select>
                    </div>
                  </div>

                  {filteredRentals.length === 0 && (
                    <EmptyState
                      title={rentalFilter === 'OPEN' ? 'No rentals in progress' : 'No rentals match'}
                      description={
                        rentalFilter === 'OPEN'
                          ? 'Finished rentals are hidden here. Pick "All Statuses" or "Completed", or search, to see them.'
                          : 'Try another status or search.'
                      }
                    />
                  )}

                  {/* Mobile Touch Cards */}
                  <div className="md:hidden space-y-2.5">
                    {filteredRentals.map((r) => {
                      const handedOverItems = r.items.filter((it) => it.item_status === 'HANDED_OVER');
                      return (
                        <Card
                          key={r.id}
                          onClick={() => {
                            setInitialReturnItemId(null);
                            setWorkspaceInitialTab('boards');
                            setWorkspaceOpenAddBoard(false);
                            setSelectedRental(r);
                          }}
                          className="p-4 space-y-2.5 active:scale-[0.99] transition-transform cursor-pointer"
                        >
                          <div className="flex items-center justify-between gap-2">
                            <span className="flex items-center gap-1.5">
                              <span className="font-mono text-sm font-bold text-[#123B50]">{r.rental_code}</span>
                              <SourceTag source={r.source} />
                            </span>
                            <StatusLabel status={r.status} />
                          </div>
                          <div className="flex items-center justify-between gap-2 text-xs">
                            <div>
                              <p className="font-semibold text-[#263238]">{r.customer.full_name}</p>
                              <p className="font-mono text-slate-500">{r.customer.whatsapp_e164}</p>
                            </div>
                            <div className="text-right">
                              <p className="font-mono font-bold text-[#123B50] tabular-nums">
                                {formatMoney(r.total_amount, r.currency)}
                              </p>
                              {(r.invoice?.balance_due ?? 0) > 0 && (
                                <p className="font-mono font-semibold text-[#DC2626] tabular-nums">
                                  Due {formatMoney(r.invoice?.balance_due ?? 0, r.currency)}
                                </p>
                              )}
                            </div>
                          </div>
                          <div className="pt-2 border-t border-slate-100 flex items-center justify-between gap-2 text-[11px] text-slate-500">
                            <span className="font-mono font-semibold text-[#263238] truncate">
                              {r.items.map((it) => it.board_number).join(', ')}
                            </span>
                            <span>Due {formatDateTime(r.expected_return_time)}</span>
                          </div>
                          <RentalWhoLine activity={r.activity} />
                          {handedOverItems.length > 0 && (
                            <div className="pt-1 flex justify-end">
                              <Button
                                size="sm"
                                variant="secondary"
                                onClick={(e) => {
                                  e.stopPropagation();
                                  setWorkspaceInitialTab('boards');
                                  setWorkspaceOpenAddBoard(false);
                                  setInitialReturnItemId(handedOverItems.length === 1 ? handedOverItems[0].id : null);
                                  setSelectedRental(r);
                                }}
                              >
                                Return Inspect
                              </Button>
                            </div>
                          )}
                        </Card>
                      );
                    })}
                  </div>

                  {/* Desktop Table */}
                  <Card className="hidden md:block overflow-x-auto">
                    <table className="w-full text-xs text-left">
                      <thead className="border-b border-slate-200 bg-[#F5F7F6] text-slate-600">
                        <tr>
                          <th className="py-3 px-4">Rental #</th>
                          <th className="py-3 px-4">Customer</th>
                          <th className="py-3 px-4">Boards</th>
                          <th className="py-3 px-4">Due</th>
                          <th className="py-3 px-4">Status</th>
                          <th className="py-3 px-4 text-right">Total</th>
                          <th className="py-3 px-4 text-right">Balance</th>
                          <th className="py-3 px-4 text-right">Action</th>
                        </tr>
                      </thead>
                      <tbody className="divide-y divide-slate-100">
                        {filteredRentals.map((r) => {
                          const handedOverItems = r.items.filter((it) => it.item_status === 'HANDED_OVER');
                          return (
                            <tr
                              key={r.id}
                              onClick={() => {
                                setInitialReturnItemId(null);
                                setWorkspaceInitialTab('boards');
                                setWorkspaceOpenAddBoard(false);
                                setSelectedRental(r);
                              }}
                              className="hover:bg-[#F5F7F6]/70 cursor-pointer"
                            >
                              <td className="py-3 px-4">
                                <div className="flex items-center gap-1.5">
                                  <span className="font-mono font-bold text-[#123B50]">{r.rental_code}</span>
                                  <SourceTag source={r.source} />
                                </div>
                                <RentalWhoLine activity={r.activity} className="mt-1" />
                              </td>
                              <td className="py-3 px-4">
                                <div className="font-semibold text-[#263238]">{r.customer.full_name}</div>
                                <div className="text-slate-500 font-mono">{r.customer.whatsapp_e164}</div>
                              </td>
                              <td className="py-3 px-4 font-mono text-[#263238]">
                                {r.items.map((it) => it.board_number).join(', ')}
                              </td>
                              <td className="py-3 px-4 text-slate-600 tabular-nums">{formatDateTime(r.expected_return_time)}</td>
                              <td className="py-3 px-4">
                                <StatusLabel status={r.status} />
                              </td>
                              <td className="py-3 px-4 text-right font-mono font-semibold tabular-nums">
                                {formatMoney(r.total_amount, r.currency)}
                              </td>
                              <td className="py-3 px-4 text-right font-mono font-semibold tabular-nums text-[#DC2626]">
                                {formatMoney(r.invoice?.balance_due ?? 0, r.currency)}
                              </td>
                              <td className="py-3 px-4 text-right">
                                <div className="inline-flex items-center gap-1.5">
                                  {handedOverItems.length > 0 && (
                                    <Button
                                      size="sm"
                                      variant="secondary"
                                      onClick={(e) => {
                                        e.stopPropagation();
                                        setWorkspaceInitialTab('boards');
                                        setWorkspaceOpenAddBoard(false);
                                        setInitialReturnItemId(
                                          handedOverItems.length === 1 ? handedOverItems[0].id : null,
                                        );
                                        setSelectedRental(r);
                                      }}
                                    >
                                      Return Inspect
                                    </Button>
                                  )}
                                  <Button
                                    size="sm"
                                    variant="outline"
                                    onClick={(e) => {
                                      e.stopPropagation();
                                      setInitialReturnItemId(null);
                                      setWorkspaceInitialTab('boards');
                                      setWorkspaceOpenAddBoard(false);
                                      setSelectedRental(r);
                                    }}
                                  >
                                    Open
                                  </Button>
                                </div>
                              </td>
                            </tr>
                          );
                        })}
                      </tbody>
                    </table>
                  </Card>
                </div>
              )}

              {/* QR REQUESTS QUEUE */}
              {tab === 'requests' && (
                <div className="space-y-4">
                  <div className="flex flex-col sm:flex-row sm:items-center justify-between gap-3">
                    <h2 className="text-lg font-bold text-[#123B50]">Guest QR Queue</h2>
                    <div className="flex items-center gap-1 p-1 bg-[#F5F7F6] border border-slate-200 rounded-lg w-full sm:w-fit">
                      {(
                        [
                          ['waiting', `Waiting (${pendingRequests.length})`],
                          ['rented', `Rented (${rentedRequests.length})`],
                          ['rejected', `Rejected (${rejectedRequests.length})`],
                        ] as const
                      ).map(([key, label]) => (
                        <button
                          key={key}
                          type="button"
                          onClick={() => setQueueView(key)}
                          className={`flex-1 sm:flex-none px-3 py-1.5 min-h-[34px] text-xs font-semibold rounded-md transition-colors whitespace-nowrap ${
                            queueView === key ? 'bg-[#159A9C] text-white shadow-xs' : 'text-[#263238] hover:text-[#123B50]'
                          }`}
                        >
                          {label}
                        </button>
                      ))}
                    </div>
                  </div>
                  {queueList.length === 0 ? (
                    <EmptyState
                      title={
                        queueView === 'waiting'
                          ? 'Nothing waiting'
                          : queueView === 'rented'
                          ? 'No rented bookings yet'
                          : 'No rejected requests'
                      }
                      description={
                        queueView === 'waiting'
                          ? 'New QR check-ins and counter bookings appear here. Once boards are given, they move to Rented.'
                          : queueView === 'rented'
                          ? 'Bookings that have become rentals are kept here for reference.'
                          : 'Rejected requests are kept here until the owner deletes them.'
                      }
                    />
                  ) : (
                    <div className="grid grid-cols-1 gap-3">
                      {queueList.map((r) => (
                        <Card
                          key={r.id}
                          onClick={() => setViewingRequest(r)}
                          className="p-4 flex flex-col sm:flex-row sm:items-center justify-between gap-4 cursor-pointer hover:border-[#159A9C]/60 transition-colors"
                        >
                          <div className="space-y-1 min-w-0">
                            <div className="flex flex-wrap items-center gap-3">
                              <span className="font-mono text-sm font-bold text-[#123B50]">{r.request_code}</span>
                              <span className="text-sm font-semibold text-[#263238]">{r.customer_name}</span>
                              {r.source === 'STAFF_COUNTER' ? (
                                <span className="rounded-full bg-[#123B50]/10 px-2 py-0.5 text-[10px] font-bold text-[#123B50]">
                                  Counter{r.created_by_name ? ` · saved by ${r.created_by_name}` : ''}
                                </span>
                              ) : (
                                <span className="rounded-full bg-[#159A9C]/15 px-2 py-0.5 text-[10px] font-bold text-[#159A9C]">QR</span>
                              )}
                              <StatusLabel status={r.status} />
                            </div>
                            <p className="text-xs text-slate-600">
                              {r.customer_whatsapp} · {r.items.length ? r.items.map((i) => `${i.quantity}x ${i.category_name}`).join(', ') : 'Boards chosen at handover'} ·{' '}
                              {periodLabel(r.period_type)} ({r.currency})
                            </p>
                            <p className="text-[11px] text-slate-400 tabular-nums">
                              Pickup {formatDateTime(r.requested_start)} · Return {formatDateTime(r.requested_end)}
                            </p>
                          </div>
                          <div className="flex items-center gap-2 shrink-0">
                            {(() => {
                              const linked = rentals.find((x) => x.request_id === r.id);
                              if (!linked) return null;
                              return (
                                <Button
                                  size="sm"
                                  variant="secondary"
                                  onClick={(e) => {
                                    e.stopPropagation();
                                    setInitialReturnItemId(null);
                                    setWorkspaceInitialTab('boards');
                                    setWorkspaceOpenAddBoard(false);
                                    setSelectedRental(linked);
                                  }}
                                >
                                  Open rental
                                </Button>
                              );
                            })()}
                            <Button
                              size="sm"
                              variant={r.status === 'PENDING' ? 'primary' : 'outline'}
                              onClick={(e) => {
                                e.stopPropagation();
                                setViewingRequest(r);
                              }}
                            >
                              {r.status === 'PENDING' ? 'Open Ticket' : 'View Details'}
                            </Button>
                            {isOwner && r.status === 'REJECTED' && (
                              <Button
                                size="sm"
                                variant="outline"
                                className="text-[#DC2626] border-[#DC2626]/40 hover:bg-[#DC2626]/5"
                                onClick={(e) => {
                                  e.stopPropagation();
                                  void handleDeleteRequest(r);
                                }}
                              >
                                <Trash2 className="w-3.5 h-3.5" /> Delete
                              </Button>
                            )}
                          </div>
                        </Card>
                      ))}
                    </div>
                  )}
                </div>
              )}

              {/* FLEET INVENTORY */}
              {tab === 'inventory' && (
                <div className="space-y-4">
                  <div className="flex flex-col sm:flex-row sm:items-center justify-between gap-3">
                    <div className="flex flex-wrap items-center gap-3">
                      <h2 className="text-lg font-bold text-[#123B50]">Fleet & Inventory</h2>
                      <div className="flex items-center gap-1 p-1 bg-slate-200/80 rounded-lg">
                        <button
                          type="button"
                          onClick={() => setInventorySubTab('boards')}
                          className={`px-3 py-1 text-xs font-semibold rounded-md transition-colors ${
                            inventorySubTab === 'boards'
                              ? 'bg-[#159A9C] text-white shadow-xs'
                              : 'text-[#263238] hover:text-[#123B50]'
                          }`}
                        >
                          Surfboards ({boards.length})
                        </button>
                        <button
                          type="button"
                          onClick={() => setInventorySubTab('categories')}
                          className={`px-3 py-1 text-xs font-semibold rounded-md transition-colors ${
                            inventorySubTab === 'categories'
                              ? 'bg-[#159A9C] text-white shadow-xs'
                              : 'text-[#263238] hover:text-[#123B50]'
                          }`}
                        >
                          Categories ({categories.length})
                        </button>
                      </div>
                    </div>

                    {inventorySubTab === 'boards' ? (
                      <div className="grid grid-cols-2 sm:flex sm:flex-wrap items-center gap-2 w-full sm:w-auto">
                        <Input
                          placeholder="Search board # or model..."
                          value={boardSearch}
                          onChange={(e) => setBoardSearch(e.target.value)}
                          className="col-span-2 sm:w-44 text-xs"
                        />
                        <Select
                          value={boardCatFilter}
                          onChange={(e) => setBoardCatFilter(Number(e.target.value))}
                          className="w-full sm:w-40 text-xs"
                        >
                          <option value={0}>All Categories</option>
                          {categories.map((c) => (
                            <option key={c.id} value={c.id}>
                              {c.name}
                            </option>
                          ))}
                        </Select>
                        <Select
                          value={boardStatusFilter}
                          onChange={(e) => setBoardStatusFilter(e.target.value)}
                          className="w-full sm:w-32 text-xs"
                        >
                          <option value="">All Status</option>
                          <option value="AVAILABLE">Available</option>
                          <option value="RESERVED">Reserved</option>
                          <option value="RENTED">Rented</option>
                          <option value="MAINTENANCE">Maintenance</option>
                          <option value="RETIRED">Retired</option>
                        </Select>
                        {canEditFleet && (
                          <Button
                            size="sm"
                            onClick={() => setBoardEditorState({ open: true, board: null })}
                            className="col-span-2 sm:col-span-1"
                          >
                            <Plus className="w-4 h-4" />
                            Add Board
                          </Button>
                        )}
                      </div>
                    ) : (
                      canEditFleet && (
                        <Button size="sm" onClick={() => setCategoryEditorState({ open: true, category: null })}>
                          <Plus className="w-4 h-4" />
                          Add Category
                        </Button>
                      )
                    )}
                  </div>

                  {fleetBulkNotice && (
                    <div className="rounded-lg border border-[#159A9C]/35 bg-[#159A9C]/10 px-3.5 py-2 text-xs font-medium text-[#123B50] flex items-center justify-between gap-2">
                      <span>{fleetBulkNotice}</span>
                      <button
                        type="button"
                        onClick={() => setFleetBulkNotice('')}
                        className="font-semibold text-[#159A9C] hover:underline shrink-0"
                      >
                        Dismiss
                      </button>
                    </div>
                  )}

                  {inventorySubTab === 'boards' ? (
                    <>
                      {/* Multi-Select & Bulk Action Bar */}
                      {selectedFleetBoardIds.length > 0 ? (
                        <div className="rounded-xl border border-[#159A9C]/45 bg-[#159A9C]/10 px-3.5 py-3 flex flex-col lg:flex-row lg:items-center justify-between gap-3">
                          <div className="flex flex-wrap items-center gap-2 text-xs">
                            <span className="font-bold text-[#123B50] font-mono">
                              {selectedFleetBoardIds.length} selected
                            </span>
                            {!allFilteredBoardsSelected && filteredBoards.length > 0 && (
                              <button
                                type="button"
                                onClick={toggleAllFilteredBoards}
                                className="font-semibold text-[#159A9C] hover:underline"
                              >
                                Select all {filteredBoards.length} shown
                                {activeCategoryFilterName ? ` in ${activeCategoryFilterName}` : ''}
                              </button>
                            )}
                            <button
                              type="button"
                              onClick={() => setSelectedFleetBoardIds([])}
                              className="font-semibold text-slate-600 hover:text-[#123B50]"
                            >
                              Clear
                            </button>
                          </div>

                          <div className="flex flex-wrap items-center gap-2">
                            {canEditFleet && (
                              <div className="flex items-center gap-1.5">
                                <Select
                                  value={bulkBoardCatId}
                                  onChange={(e) => setBulkBoardCatId(e.target.value)}
                                  className="h-8 text-xs w-40 bg-white"
                                >
                                  <option value="">Move to category...</option>
                                  {categories.map((c) => (
                                    <option key={c.id} value={c.id}>
                                      {c.name}
                                    </option>
                                  ))}
                                </Select>
                                <Button
                                  size="sm"
                                  variant="secondary"
                                  disabled={!bulkBoardCatId || bulkBoardBusy}
                                  onClick={() => {
                                    const target = categories.find((c) => String(c.id) === bulkBoardCatId);
                                    handleQuickBulkBoardUpdate(
                                      { category_id: Number(bulkBoardCatId) },
                                      `moved to ${target?.name ?? 'new category'}`,
                                    );
                                  }}
                                >
                                  Apply
                                </Button>
                              </div>
                            )}

                            <div className="flex items-center gap-1.5">
                              <Select
                                value={bulkBoardStatus}
                                onChange={(e) => setBulkBoardStatus(e.target.value)}
                                className="h-8 text-xs w-36 bg-white"
                              >
                                <option value="">Set status...</option>
                                <option value="AVAILABLE">Available</option>
                                <option value="MAINTENANCE">Maintenance</option>
                                <option value="RESERVED">Reserved</option>
                                <option value="RENTED">Rented</option>
                                <option value="RETIRED">Retired</option>
                              </Select>
                              <Button
                                size="sm"
                                variant="secondary"
                                disabled={!bulkBoardStatus || bulkBoardBusy}
                                onClick={() =>
                                  handleQuickBulkBoardUpdate(
                                    { status: bulkBoardStatus },
                                    `set status to ${bulkBoardStatus}`,
                                  )
                                }
                              >
                                Apply
                              </Button>
                            </div>

                            <Button
                              size="sm"
                              disabled={bulkBoardBusy}
                              onClick={() => setBulkBoardEditorOpen(true)}
                            >
                              <Pencil className="w-3.5 h-3.5" />
                              Bulk Edit
                            </Button>
                          </div>
                        </div>
                      ) : (
                        <div className="flex flex-wrap items-center justify-between gap-2 rounded-lg border border-slate-200 bg-white px-3.5 py-2 text-xs text-slate-600">
                          <div className="flex flex-wrap items-center gap-3">
                            <label className="flex items-center gap-2 font-semibold text-[#123B50] cursor-pointer">
                              <input
                                type="checkbox"
                                checked={allFilteredBoardsSelected}
                                onChange={toggleAllFilteredBoards}
                                className="h-4 w-4 accent-[#159A9C]"
                              />
                              Select all {filteredBoards.length} shown
                              {activeCategoryFilterName ? ` in ${activeCategoryFilterName}` : ''}
                            </label>
                          </div>
                          <div className="flex items-center gap-2">
                            <span className="text-[11px] text-slate-500">Quick select by category:</span>
                            <Select
                              value=""
                              onChange={(e) => selectBoardsByCategory(Number(e.target.value))}
                              className="h-8 text-xs w-44"
                            >
                              <option value="">Choose category...</option>
                              {categories.map((c) => {
                                const cnt = boards.filter((b) => b.category_id === c.id).length;
                                return (
                                  <option key={c.id} value={c.id}>
                                    {c.name} ({cnt})
                                  </option>
                                );
                              })}
                            </Select>
                          </div>
                        </div>
                      )}

                      {/* Mobile Fleet Touch Cards */}
                      <div className="md:hidden space-y-2.5">
                        {filteredBoards.map((b) => {
                          const checked = selectedFleetBoardIds.includes(b.id);
                          return (
                            <Card
                              key={b.id}
                              className={`p-4 space-y-2.5 transition-colors ${
                                checked ? 'border-[#159A9C] bg-[#159A9C]/5' : ''
                              }`}
                            >
                              <div className="flex items-start justify-between gap-2">
                                <div className="flex items-start gap-2.5 min-w-0">
                                  <input
                                    type="checkbox"
                                    checked={checked}
                                    onChange={() => toggleFleetBoardSelection(b.id)}
                                    aria-label={`Select board ${b.board_number}`}
                                    className="mt-1 h-4 w-4 shrink-0 accent-[#159A9C]"
                                  />
                                  <div className="min-w-0">
                                    <div className="flex items-center gap-2">
                                      <span className="font-mono text-sm font-extrabold text-[#123B50]">{b.board_number}</span>
                                      <span className="text-xs text-slate-500 truncate">{b.category_name}</span>
                                    </div>
                                    <p className="text-xs font-semibold text-[#263238] mt-0.5">
                                      {b.brand} {b.model} {b.color ? `· ${b.color}` : ''}
                                    </p>
                                  </div>
                                </div>
                                <StatusLabel status={b.status} />
                              </div>
                              <p className="text-[11px] font-mono text-slate-600 pl-6">
                                {b.length_ft} · {b.volume_liters}L · {b.fin_setup}
                              </p>
                              <div className="flex flex-wrap items-center gap-2 pt-2 border-t border-slate-100">
                                {canEditFleet && (
                                  <Button
                                    size="sm"
                                    variant="outline"
                                    onClick={() => setBoardEditorState({ open: true, board: b })}
                                  >
                                    <Pencil className="w-3.5 h-3.5" />
                                    Edit
                                  </Button>
                                )}
                                <Button size="sm" variant="ghost" onClick={() => openBoardHistory(b)}>
                                  History
                                </Button>
                                {(b.status === 'AVAILABLE' || b.status === 'MAINTENANCE') && (
                                  <Button
                                    size="sm"
                                    variant="outline"
                                    onClick={() =>
                                      handleBoardStatusChange(b.id, b.status === 'AVAILABLE' ? 'MAINTENANCE' : 'AVAILABLE')
                                    }
                                  >
                                    {b.status === 'AVAILABLE' ? 'Maintenance' : 'Mark Ready'}
                                  </Button>
                                )}
                              </div>
                            </Card>
                          );
                        })}
                      </div>

                      {/* Desktop Fleet Table */}
                      <Card className="hidden md:block overflow-x-auto">
                        <table className="w-full text-xs text-left">
                          <thead className="border-b border-slate-200 bg-[#F5F7F6] text-slate-600">
                            <tr>
                              <th className="py-2.5 pl-4 pr-2 w-10">
                                <input
                                  type="checkbox"
                                  checked={allFilteredBoardsSelected}
                                  ref={(el) => {
                                    if (el) el.indeterminate = someFilteredBoardsSelected;
                                  }}
                                  onChange={toggleAllFilteredBoards}
                                  aria-label="Select all visible boards"
                                  className="h-4 w-4 accent-[#159A9C] cursor-pointer"
                                />
                              </th>
                              <th className="py-2.5 px-4">Board #</th>
                              <th className="py-2.5 px-4">Category</th>
                              <th className="py-2.5 px-4">Make & Model</th>
                              <th className="py-2.5 px-4">Specs</th>
                              <th className="py-2.5 px-4">Status</th>
                              <th className="py-2.5 px-4 text-right">Actions</th>
                            </tr>
                          </thead>
                          <tbody className="divide-y divide-slate-100">
                            {filteredBoards.map((b) => {
                              const checked = selectedFleetBoardIds.includes(b.id);
                              return (
                                <tr
                                  key={b.id}
                                  className={checked ? 'bg-[#159A9C]/8 hover:bg-[#159A9C]/12' : 'hover:bg-[#F5F7F6]/70'}
                                >
                                  <td className="py-2 pl-4 pr-2">
                                    <input
                                      type="checkbox"
                                      checked={checked}
                                      onChange={() => toggleFleetBoardSelection(b.id)}
                                      aria-label={`Select board ${b.board_number}`}
                                      className="h-4 w-4 accent-[#159A9C] cursor-pointer"
                                    />
                                  </td>
                                  <td className="py-2 px-4 font-mono font-bold text-[#123B50]">{b.board_number}</td>
                                  <td className="py-2 px-4 text-[#263238]">{b.category_name}</td>
                                  <td className="py-2 px-4">
                                    <div className="font-medium text-[#263238]">
                                      {b.brand} {b.model}
                                    </div>
                                    {b.color && <div className="text-[11px] text-slate-500">{b.color}</div>}
                                  </td>
                                  <td className="py-2 px-4 text-slate-600 font-mono">
                                    {b.length_ft} · {b.volume_liters}L · {b.fin_setup}
                                  </td>
                                  <td className="py-2 px-4">
                                    <StatusLabel status={b.status} />
                                  </td>
                                  <td className="py-2 px-4 text-right whitespace-nowrap space-x-2.5">
                                    {canEditFleet && (
                                      <button
                                        type="button"
                                        onClick={() => setBoardEditorState({ open: true, board: b })}
                                        className="inline-flex items-center gap-1 rounded-md bg-[#F2C078] px-2.5 py-1 text-xs font-semibold text-[#123B50] hover:bg-[#E8B160] transition-colors"
                                      >
                                        <Pencil className="w-3 h-3" />
                                        Edit
                                      </button>
                                    )}
                                    <button
                                      type="button"
                                      onClick={() => openBoardHistory(b)}
                                      className="text-xs font-semibold text-slate-600 hover:text-[#123B50]"
                                    >
                                      History
                                    </button>
                                    {(b.status === 'AVAILABLE' || b.status === 'MAINTENANCE') && (
                                      <button
                                        type="button"
                                        onClick={() =>
                                          handleBoardStatusChange(b.id, b.status === 'AVAILABLE' ? 'MAINTENANCE' : 'AVAILABLE')
                                        }
                                        className="text-xs font-semibold text-[#159A9C] hover:underline"
                                      >
                                        {b.status === 'AVAILABLE' ? 'Maintenance' : 'Mark Ready'}
                                      </button>
                                    )}
                                  </td>
                                </tr>
                              );
                            })}
                          </tbody>
                        </table>
                      </Card>
                    </>
                  ) : (
                    <div className="space-y-3">
                      {canEditFleet && categories.length > 0 && (
                        <div
                          className={`rounded-xl border px-3.5 py-2.5 flex flex-wrap items-center justify-between gap-2 text-xs ${
                            selectedCategoryIds.length > 0
                              ? 'border-[#159A9C]/45 bg-[#159A9C]/10'
                              : 'border-slate-200 bg-white'
                          }`}
                        >
                          <div className="flex flex-wrap items-center gap-3">
                            <label className="flex items-center gap-2 font-semibold text-[#123B50] cursor-pointer">
                              <input
                                type="checkbox"
                                checked={allCategoriesSelected}
                                onChange={toggleAllCategories}
                                className="h-4 w-4 accent-[#159A9C]"
                              />
                              Select all {categories.length} categories
                            </label>
                            {selectedCategoryIds.length > 0 && (
                              <>
                                <span className="font-mono font-bold text-[#123B50]">
                                  {selectedCategoryIds.length} selected
                                </span>
                                <button
                                  type="button"
                                  onClick={() => setSelectedCategoryIds([])}
                                  className="font-semibold text-slate-600 hover:text-[#123B50]"
                                >
                                  Clear
                                </button>
                              </>
                            )}
                          </div>
                          {selectedCategoryIds.length > 0 && (
                            <Button size="sm" onClick={() => setBulkCategoryEditorOpen(true)}>
                              <SlidersHorizontal className="w-3.5 h-3.5" />
                              Bulk Edit Selected ({selectedCategoryIds.length})
                            </Button>
                          )}
                        </div>
                      )}

                      <div className="grid grid-cols-1 md:grid-cols-2 gap-4">
                        {categories.map((cat) => {
                          const checked = selectedCategoryIds.includes(cat.id);
                          return (
                            <Card
                              key={cat.id}
                              className={`p-5 space-y-3 transition-colors ${
                                checked ? 'border-[#159A9C] bg-[#159A9C]/5' : ''
                              }`}
                            >
                              <div className="flex items-start justify-between gap-3">
                                <div className="flex items-start gap-2.5 min-w-0">
                                  {canEditFleet && (
                                    <input
                                      type="checkbox"
                                      checked={checked}
                                      onChange={() => toggleCategorySelection(cat.id)}
                                      aria-label={`Select category ${cat.name}`}
                                      className="mt-1 h-4 w-4 shrink-0 accent-[#159A9C] cursor-pointer"
                                    />
                                  )}
                                  <div className="min-w-0">
                                    <div className="flex flex-wrap items-center gap-2">
                                      <h3 className="text-sm font-bold text-[#123B50]">{cat.name}</h3>
                                      <StatusLabel status={cat.active ? 'ACTIVE' : 'DISABLED'} />
                                    </div>
                                    <p className="text-xs text-slate-500 mt-0.5">
                                      {cat.available_count ?? 0} ready / {cat.total_count ?? 0} boards · Deposit{' '}
                                      <span className="font-mono font-semibold text-[#263238]">
                                        ${cat.default_deposit_usd} / LKR {cat.default_deposit_lkr.toLocaleString()}
                                      </span>
                                    </p>
                                  </div>
                                </div>
                                {canEditFleet && (
                                  <Button
                                    size="sm"
                                    variant="outline"
                                    onClick={() => setCategoryEditorState({ open: true, category: cat })}
                                  >
                                    <SlidersHorizontal className="w-3.5 h-3.5" />
                                    Customize
                                  </Button>
                                )}
                              </div>

                              {cat.description && <p className="text-xs text-slate-600">{cat.description}</p>}

                              <div className="grid grid-cols-2 sm:grid-cols-4 gap-2 pt-2 border-t border-slate-100 text-[11px]">
                                {cat.rates?.map((r) => (
                                  <div key={r.id} className="rounded-lg bg-[#F5F7F6] px-2.5 py-1.5 border border-slate-100">
                                    <p className="font-semibold text-slate-500">
                                      {periodLabel(r.period_type)}
                                    </p>
                                    <p className="font-mono font-bold text-[#123B50] mt-0.5">
                                      ${r.price_usd} <span className="font-normal text-slate-500">/ {r.price_lkr.toLocaleString()}</span>
                                    </p>
                                  </div>
                                ))}
                              </div>
                            </Card>
                          );
                        })}
                      </div>
                    </div>
                  )}
                </div>
              )}

              {/* CUSTOMERS */}
              {tab === 'customers' && (
                <div className="space-y-4">
                  <div className="flex flex-col sm:flex-row sm:items-center justify-between gap-3">
                    <h2 className="text-lg font-bold text-[#123B50]">Customers & Loyalty</h2>
                    <Input
                      placeholder="Search name, WhatsApp, ID..."
                      value={customerSearch}
                      onChange={(e) => setCustomerSearch(e.target.value)}
                      className="w-full sm:w-60 text-xs"
                    />
                  </div>
                  {/* Mobile Customer Cards */}
                  <div className="md:hidden space-y-2.5">
                    {filteredCustomers.map((c) => (
                      <Card key={c.id} className="p-4 flex items-center justify-between gap-3">
                        <div className="min-w-0">
                          <p className="text-sm font-bold text-[#123B50] truncate">{c.full_name}</p>
                          <p className="text-xs font-mono text-slate-500">{c.whatsapp_e164}</p>
                          <p className="text-xs font-semibold text-[#159A9C] mt-1">
                            {c.current_tier_name} ({c.discount_percent}%) · {formatMoney(c.lifetime_qualifying_usd ?? 0, 'USD')}
                          </p>
                        </div>
                        <Button size="sm" variant="outline" onClick={() => openCustomerProfile(c)}>
                          History
                        </Button>
                      </Card>
                    ))}
                  </div>

                  {/* Desktop Customer Table */}
                  <Card className="hidden md:block overflow-x-auto">
                    <table className="w-full text-xs text-left">
                      <thead className="border-b border-slate-200 bg-[#F5F7F6] text-slate-600">
                        <tr>
                          <th className="py-2.5 px-4">Customer</th>
                          <th className="py-2.5 px-4">WhatsApp</th>
                          <th className="py-2.5 px-4">Loyalty Tier</th>
                          <th className="py-2.5 px-4 text-right">Qualifying USD</th>
                          <th className="py-2.5 px-4 text-right">Rentals</th>
                          <th className="py-2.5 px-4 text-right">Profile</th>
                        </tr>
                      </thead>
                      <tbody className="divide-y divide-slate-100">
                        {filteredCustomers.map((c) => (
                          <tr key={c.id} className="hover:bg-[#F5F7F6]/70">
                            <td className="py-2.5 px-4 font-semibold text-[#263238]">{c.full_name}</td>
                            <td className="py-2.5 px-4 font-mono text-slate-700">{c.whatsapp_e164}</td>
                            <td className="py-2.5 px-4 font-semibold text-[#159A9C]">
                              {c.current_tier_name} ({c.discount_percent}%)
                            </td>
                            <td className="py-2.5 px-4 text-right font-mono tabular-nums">
                              {formatMoney(c.lifetime_qualifying_usd ?? 0, 'USD')}
                            </td>
                            <td className="py-2.5 px-4 text-right font-mono tabular-nums">{c.rental_count ?? 0}</td>
                            <td className="py-2.5 px-4 text-right">
                              <Button size="sm" variant="outline" onClick={() => openCustomerProfile(c)}>
                                History
                              </Button>
                            </td>
                          </tr>
                        ))}
                      </tbody>
                    </table>
                  </Card>
                </div>
              )}

              {/* METRICS OVERVIEW */}
              {tab === 'overview' && summary && (
                <div className="space-y-4">
                  <div className="flex flex-col sm:flex-row sm:items-center justify-between gap-2">
                    <div>
                      <h2 className="text-lg font-bold text-[#123B50]">Shift Summary & Metrics</h2>
                      <p className="text-xs text-slate-500">
                        Live fleet health, maintenance queue, damages logged today, and counter financials.
                      </p>
                    </div>
                    <Button size="sm" variant="outline" onClick={() => loadAll()}>
                      <RefreshCw className="w-3.5 h-3.5" />
                      Refresh
                    </Button>
                  </div>

                  {/* Primary Quick Summary KPI Strip */}
                  <div className="grid grid-cols-2 md:grid-cols-3 xl:grid-cols-6 border border-slate-200 rounded-xl bg-white divide-y md:divide-y-0 md:divide-x divide-slate-200 overflow-hidden">
                    <button
                      type="button"
                      onClick={() => {
                        setBoardStatusFilter('AVAILABLE');
                        setInventorySubTab('boards');
                        setTab('inventory');
                      }}
                      className="p-4 text-left hover:bg-[#F5F7F6] transition-colors"
                    >
                      <p className="text-xs text-slate-500">Available Fleet</p>
                      <p className="text-2xl font-bold text-[#16A34A] font-mono tabular-nums mt-1">
                        {summary.boardStats.available_boards}
                        <span className="text-xs font-normal text-slate-400"> / {summary.boardStats.total_boards}</span>
                      </p>
                      <p className="text-[11px] text-slate-500 mt-1">
                        {summary.boardStats.rented_boards} out · {summary.boardStats.reserved_boards} reserved
                      </p>
                    </button>

                    <button
                      type="button"
                      onClick={() => {
                        setBoardStatusFilter('MAINTENANCE');
                        setInventorySubTab('boards');
                        setTab('inventory');
                      }}
                      className="p-4 text-left hover:bg-[#F5F7F6] transition-colors"
                    >
                      <p className="text-xs text-slate-500 flex items-center gap-1.5">
                        <Wrench className="w-3.5 h-3.5 text-[#64748B]" />
                        In Maintenance
                      </p>
                      <p className="text-2xl font-bold text-[#64748B] font-mono tabular-nums mt-1">
                        {summary.boardStats.maintenance_boards ?? 0}
                      </p>
                      <p className="text-[11px] text-slate-500 mt-1">
                        {summary.boardStats.damaged_hold_items ?? 0} rental damage hold
                      </p>
                    </button>

                    <div className="p-4 text-left">
                      <p className="text-xs text-slate-500 flex items-center gap-1.5">
                        <AlertTriangle className="w-3.5 h-3.5 text-[#DC2626]" />
                        Damage Today
                      </p>
                      <p className="text-2xl font-bold text-[#DC2626] font-mono tabular-nums mt-1">
                        {summary.damageSummary?.todayIncidents ?? 0}
                      </p>
                      <p className="text-[11px] text-slate-500 mt-1 font-mono tabular-nums">
                        {summary.damageSummary?.todayBoards ?? 0} boards ·{' '}
                        {formatMoney(summary.damageSummary?.todayFeeUsd ?? 0, 'USD')}
                      </p>
                    </div>

                    <button
                      type="button"
                      onClick={() => {
                        setRentalFilter('OPEN');
                        setTab('rentals');
                      }}
                      className="p-4 text-left hover:bg-[#F5F7F6] transition-colors"
                    >
                      <p className="text-xs text-slate-500">Active & Overdue</p>
                      <p className="text-2xl font-bold text-[#159A9C] font-mono tabular-nums mt-1">
                        {summary.activeRentals}
                        <span className="text-xs font-semibold text-[#DC2626] ml-2">
                          ({summary.overdueRentals} late)
                        </span>
                      </p>
                      <p className="text-[11px] text-slate-500 mt-1">
                        {summary.dueSoonRentals ?? 0} due within 24h
                      </p>
                    </button>

                    <button
                      type="button"
                      onClick={() => setTab('requests')}
                      className="p-4 text-left hover:bg-[#F5F7F6] transition-colors"
                    >
                      <p className="text-xs text-slate-500">QR Queue</p>
                      <p className="text-2xl font-bold text-[#D97706] font-mono tabular-nums mt-1">
                        {summary.pendingRequests}
                      </p>
                      <p className="text-[11px] text-slate-500 mt-1">
                        {summary.todayStats?.qrRequests ?? 0} submitted today
                      </p>
                    </button>

                    <div className="p-4 text-left">
                      <p className="text-xs text-slate-500">Revenue Today (USD Eq.)</p>
                      <p className="text-2xl font-bold text-[#123B50] font-mono tabular-nums mt-1">
                        {formatMoney(summary.todayStats?.revenueUsdEq ?? 0, 'USD')}
                      </p>
                      <p className="text-[11px] text-slate-500 mt-1 font-mono tabular-nums">
                        Total: {formatMoney(summary.revenueUsd ?? 0, 'USD')}
                      </p>
                    </div>
                  </div>

                  {/* Detailed Quick Summary & Operational Breakdown */}
                  <div className="grid grid-cols-1 lg:grid-cols-12 gap-4">
                    {/* Left Column: Today's Activity, Fleet Breakdown & Financials */}
                    <div className="lg:col-span-5 space-y-4">
                      <Card className="overflow-hidden border-slate-200">
                        <div className="bg-[#123B50] px-4 py-3 flex items-center justify-between">
                          <h3 className="text-sm font-bold text-white">Today&apos;s Counter Activity</h3>
                          <span className="rounded-md bg-[#F2C078] px-2 py-0.5 text-[11px] font-bold font-mono text-[#123B50]">
                            {summary.todayStats?.paymentCount ?? 0} payments
                          </span>
                        </div>
                        <div className="p-4 bg-white">
                          <div className="grid grid-cols-2 sm:grid-cols-3 gap-3 text-xs">
                            <div className="rounded-lg border border-slate-200 border-l-4 border-l-[#123B50] bg-[#F5F7F6] p-3">
                              <p className="text-[11px] font-semibold uppercase tracking-wide text-slate-600">
                                New Rentals
                              </p>
                              <p className="text-2xl font-extrabold font-mono text-[#123B50] tabular-nums mt-1">
                                {summary.todayStats?.rentalsCreated ?? 0}
                              </p>
                            </div>
                            <div className="rounded-lg border border-[#159A9C]/25 border-l-4 border-l-[#159A9C] bg-[#159A9C]/10 p-3">
                              <p className="text-[11px] font-semibold uppercase tracking-wide text-[#123B50]">
                                Boards Out
                              </p>
                              <p className="text-2xl font-extrabold font-mono text-[#159A9C] tabular-nums mt-1">
                                {summary.todayStats?.handovers ?? 0}
                              </p>
                            </div>
                            <div className="rounded-lg border border-[#16A34A]/25 border-l-4 border-l-[#16A34A] bg-[#16A34A]/10 p-3">
                              <p className="text-[11px] font-semibold uppercase tracking-wide text-[#123B50]">
                                Returned
                              </p>
                              <p className="text-2xl font-extrabold font-mono text-[#16A34A] tabular-nums mt-1">
                                {summary.todayStats?.returns ?? 0}
                              </p>
                            </div>
                            <div className="rounded-lg border border-[#2563EB]/25 border-l-4 border-l-[#2563EB] bg-[#2563EB]/10 p-3">
                              <p className="text-[11px] font-semibold uppercase tracking-wide text-[#123B50]">
                                Completed
                              </p>
                              <p className="text-2xl font-extrabold font-mono text-[#2563EB] tabular-nums mt-1">
                                {summary.todayStats?.completedRentals ?? 0}
                              </p>
                            </div>
                            <div className="rounded-lg border border-[#F2C078]/70 border-l-4 border-l-[#F2C078] bg-[#F2C078]/20 p-3">
                              <p className="text-[11px] font-semibold uppercase tracking-wide text-[#123B50]">
                                Today USD
                              </p>
                              <p className="text-xl font-extrabold font-mono text-[#123B50] tabular-nums mt-1">
                                {formatMoney(summary.todayStats?.revenueUsd ?? 0, 'USD')}
                              </p>
                            </div>
                            <div className="rounded-lg border border-[#F2C078]/70 border-l-4 border-l-[#F2C078] bg-[#F2C078]/20 p-3">
                              <p className="text-[11px] font-semibold uppercase tracking-wide text-[#123B50]">
                                Today LKR
                              </p>
                              <p className="text-xl font-extrabold font-mono text-[#123B50] tabular-nums mt-1">
                                {formatMoney(summary.todayStats?.revenueLkr ?? 0, 'LKR')}
                              </p>
                            </div>
                          </div>
                        </div>
                      </Card>

                      <Card className="overflow-hidden border-slate-200">
                        <div className="bg-[#123B50] px-4 py-3 flex items-center justify-between">
                          <h3 className="text-sm font-bold text-white">Fleet & Financial Snapshot</h3>
                          <span className="text-[11px] font-mono text-[#F2C078]">
                            1 USD = {summary.exchangeRate ?? 300} LKR
                          </span>
                        </div>
                        <div className="p-4 space-y-3 bg-white">
                          <div className="grid grid-cols-3 gap-2 text-xs">
                            <div className="rounded-lg border border-[#16A34A]/25 bg-[#16A34A]/10 px-3 py-2">
                              <span className="text-[11px] font-semibold text-[#123B50] block">Available</span>
                              <span className="font-mono font-extrabold text-[#16A34A] text-base tabular-nums">
                                {summary.boardStats.available_boards ?? 0}
                              </span>
                            </div>
                            <div className="rounded-lg border border-[#159A9C]/25 bg-[#159A9C]/10 px-3 py-2">
                              <span className="text-[11px] font-semibold text-[#123B50] block">Rented</span>
                              <span className="font-mono font-extrabold text-[#159A9C] text-base tabular-nums">
                                {summary.boardStats.rented_boards ?? 0}
                              </span>
                            </div>
                            <div className="rounded-lg border border-[#2563EB]/25 bg-[#2563EB]/10 px-3 py-2">
                              <span className="text-[11px] font-semibold text-[#123B50] block">Reserved</span>
                              <span className="font-mono font-extrabold text-[#2563EB] text-base tabular-nums">
                                {summary.boardStats.reserved_boards ?? 0}
                              </span>
                            </div>
                            <div className="rounded-lg border border-slate-300 bg-[#F5F7F6] px-3 py-2">
                              <span className="text-[11px] font-semibold text-slate-600 block">Maintenance</span>
                              <span className="font-mono font-extrabold text-[#64748B] text-base tabular-nums">
                                {summary.boardStats.maintenance_boards ?? 0}
                              </span>
                            </div>
                            <div className="rounded-lg border border-slate-300 bg-[#F5F7F6] px-3 py-2">
                              <span className="text-[11px] font-semibold text-slate-600 block">Retired</span>
                              <span className="font-mono font-extrabold text-[#64748B] text-base tabular-nums">
                                {summary.boardStats.retired_boards ?? 0}
                              </span>
                            </div>
                            <div className="rounded-lg border border-[#F2C078]/60 bg-[#F2C078]/20 px-3 py-2">
                              <span className="text-[11px] font-semibold text-[#123B50] block">Guests</span>
                              <span className="font-mono font-extrabold text-[#123B50] text-base tabular-nums">
                                {summary.totalCustomers ?? customers.length}
                              </span>
                            </div>
                          </div>

                          <div className="pt-2.5 border-t border-slate-200 space-y-2 text-xs">
                            <div className="flex items-center justify-between">
                              <span className="font-medium text-[#263238]">
                                Security Deposits Held ({summary.depositsHeld?.count ?? 0})
                              </span>
                              <span className="font-mono font-bold text-[#123B50] tabular-nums">
                                {formatMoney(summary.depositsHeld?.usd ?? 0, 'USD')} ·{' '}
                                {formatMoney(summary.depositsHeld?.lkr ?? 0, 'LKR')}
                              </span>
                            </div>
                            <div className="flex items-center justify-between">
                              <span className="font-medium text-[#263238]">
                                Unpaid Invoice Balance ({summary.outstandingBalance?.invoiceCount ?? 0})
                              </span>
                              <span
                                className={`font-mono font-bold tabular-nums ${
                                  (summary.outstandingBalance?.usdEq ?? 0) > 0 ? 'text-[#DC2626]' : 'text-[#16A34A]'
                                }`}
                              >
                                {formatMoney(summary.outstandingBalance?.usdEq ?? 0, 'USD')}
                              </span>
                            </div>
                            <div className="flex items-center justify-between">
                              <span className="font-medium text-[#263238]">Unresolved Damage Records (All Time)</span>
                              <span
                                className={`font-mono font-bold tabular-nums ${
                                  (summary.damageSummary?.unresolvedTotal ?? 0) > 0 ? 'text-[#DC2626]' : 'text-[#16A34A]'
                                }`}
                              >
                                {summary.damageSummary?.unresolvedTotal ?? 0}
                              </span>
                            </div>
                          </div>
                        </div>
                      </Card>
                    </div>

                    {/* Right Column: Maintenance Queue & Today's Damages Log */}
                    <div className="lg:col-span-7 space-y-4">
                      <Card className="overflow-hidden border-slate-200">
                        <div className="bg-[#123B50] px-4 py-3 flex items-center justify-between">
                          <h3 className="text-sm font-bold text-white flex items-center gap-2">
                            <Wrench className="w-4 h-4 text-[#F2C078]" />
                            Boards in Maintenance ({summary.maintenanceBoards?.length ?? 0})
                          </h3>
                          <button
                            type="button"
                            onClick={() => {
                              setBoardStatusFilter('MAINTENANCE');
                              setInventorySubTab('boards');
                              setTab('inventory');
                            }}
                            className="text-xs font-semibold text-[#F2C078] hover:underline"
                          >
                            View in Fleet →
                          </button>
                        </div>

                        <div className="p-4 bg-white">
                          {!summary.maintenanceBoards || summary.maintenanceBoards.length === 0 ? (
                            <p className="text-xs text-slate-500 py-3">
                              No surfboards currently in maintenance.
                            </p>
                          ) : (
                            <div className="divide-y divide-slate-100 max-h-56 overflow-y-auto">
                              {summary.maintenanceBoards.map((b: any) => (
                                <div key={b.id} className="py-2.5 flex items-center justify-between gap-3 text-xs">
                                  <div className="min-w-0">
                                    <div className="flex items-center gap-2">
                                      <span className="font-mono font-bold text-[#123B50]">{b.board_number}</span>
                                      <span className="text-slate-500 truncate">{b.category_name}</span>
                                    </div>
                                    <p className="text-[#263238] truncate">
                                      {b.brand} {b.model} · {b.length_ft}
                                      {b.condition_notes ? ` — ${b.condition_notes}` : ''}
                                    </p>
                                  </div>
                                  <Button
                                    size="sm"
                                    variant="secondary"
                                    onClick={() => handleBoardStatusChange(b.id, 'AVAILABLE')}
                                    className="shrink-0"
                                  >
                                    Mark Ready
                                  </Button>
                                </div>
                              ))}
                            </div>
                          )}
                        </div>
                      </Card>

                      <Card className="overflow-hidden border-slate-200">
                        <div className="bg-[#123B50] px-4 py-3 flex items-center justify-between">
                          <h3 className="text-sm font-bold text-white flex items-center gap-2">
                            <AlertTriangle className="w-4 h-4 text-[#F2C078]" />
                            Damages Logged Today ({summary.damageSummary?.todayIncidents ?? 0})
                          </h3>
                          <span className="rounded-md bg-white/10 px-2 py-0.5 text-xs font-mono font-semibold text-[#F2C078] tabular-nums">
                            {formatMoney(summary.damageSummary?.todayFeeUsd ?? 0, 'USD')} assessed
                          </span>
                        </div>

                        <div className="p-4 bg-white">
                          {!summary.damageSummary?.todayList || summary.damageSummary.todayList.length === 0 ? (
                            <p className="text-xs text-slate-500 py-3">
                              No new board damages recorded today.
                            </p>
                          ) : (
                            <div className="overflow-x-auto max-h-60 overflow-y-auto">
                              <table className="w-full text-xs text-left">
                                <thead className="border-b border-slate-200 bg-[#F5F7F6] text-slate-600">
                                  <tr>
                                    <th className="py-2 px-2">Board</th>
                                    <th className="py-2 px-2">Damage</th>
                                    <th className="py-2 px-2">Severity</th>
                                    <th className="py-2 px-2">Rental / Guest</th>
                                    <th className="py-2 px-2 text-right">Fee</th>
                                  </tr>
                                </thead>
                                <tbody className="divide-y divide-slate-100">
                                  {summary.damageSummary.todayList.map((d: any) => (
                                    <tr key={d.id}>
                                      <td className="py-2 px-2 font-mono font-bold text-[#123B50]">{d.board_number}</td>
                                      <td className="py-2 px-2 text-[#263238]">
                                        <div className="font-medium">{d.damage_name}</div>
                                        {d.description && (
                                          <div className="text-[11px] text-slate-500 truncate max-w-[180px]">
                                            {d.description}
                                          </div>
                                        )}
                                      </td>
                                      <td className="py-2 px-2">
                                        <StatusLabel status={d.severity === 'MAJOR' ? 'DAMAGED' : 'INSPECTION'} />
                                      </td>
                                      <td className="py-2 px-2">
                                        <span className="font-mono text-[#123B50]">{d.rental_code}</span>
                                        <span className="block text-[11px] text-slate-500">{d.customer_name}</span>
                                      </td>
                                      <td className="py-2 px-2 text-right font-mono font-semibold text-[#DC2626] tabular-nums">
                                        {formatMoney(d.assessed_fee, d.currency)}
                                      </td>
                                    </tr>
                                  ))}
                                </tbody>
                              </table>
                            </div>
                          )}
                        </div>
                      </Card>
                    </div>
                  </div>
                </div>
              )}

              {/* OWNER ADMIN */}
              {tab === 'admin' && canOpenAdmin && (
                <OwnerAdmin
                  authToken={authToken}
                  isOwner={user.role === 'OWNER'}
                  canViewSettings={can('settings:view')}
                  canViewReports={can('reports:view')}
                  initialSection={adminInitialSection}
                  onSessionUpdated={onSessionUpdated}
                />
              )}
            </>
          )}
        </main>
      </div>

      {/* Mobile Bottom Thumb Bar (safe-area aware, >= 44px touch targets) */}
      <nav className="lg:hidden fixed bottom-0 left-0 right-0 z-30 min-h-[64px] pt-1 pb-[max(0.25rem,env(safe-area-inset-bottom))] px-1 border-t border-[#0E2E3F] bg-[#123B50] grid grid-cols-5 items-center">
        {navItems.slice(0, 4).map((item) => (
          <button
            key={item.key}
            type="button"
            onClick={() => setTab(item.key)}
            className={`flex flex-col items-center justify-center min-h-[48px] rounded-lg text-[11px] font-medium transition-colors active:bg-white/10 ${
              tab === item.key ? 'text-[#F2C078] font-bold' : 'text-slate-300'
            }`}
          >
            {item.icon}
            <span className="mt-0.5 truncate max-w-[68px]">{item.label.split(' ')[0]}</span>
          </button>
        ))}
        <button
          type="button"
          onClick={() => setMobileMoreOpen(true)}
          className={`flex flex-col items-center justify-center min-h-[48px] rounded-lg text-[11px] font-medium active:bg-white/10 ${
            ['inventory', 'customers', 'overview', 'admin'].includes(tab) ? 'text-[#F2C078] font-bold' : 'text-slate-300'
          }`}
        >
          <Menu className="w-4 h-4" />
          <span className="mt-0.5">More</span>
        </button>
      </nav>

      {/* Mobile More Menu Bottom Sheet */}
      <Modal
        open={mobileMoreOpen}
        onClose={() => setMobileMoreOpen(false)}
        title="POS Menu & Tools"
        subtitle={`${user.name} · ${user.role} · ${__DEMO_BUILD__ ? 'Demo' : wsConnected ? 'Live sync' : 'Offline'}`}
        maxWidthClass="max-w-md"
      >
        <div className="space-y-2">
          {navItems.slice(4).map((item) => (
            <button
              key={item.key}
              type="button"
              onClick={() => {
                setTab(item.key);
                setMobileMoreOpen(false);
              }}
              className={`w-full flex items-center justify-between px-4 py-3 rounded-xl border text-sm font-semibold ${
                tab === item.key
                  ? 'border-[#159A9C] bg-[#159A9C]/10 text-[#123B50]'
                  : 'border-slate-200 bg-white text-[#263238] hover:bg-[#F5F7F6]'
              }`}
            >
              <span className="flex items-center gap-3">
                {item.icon}
                {item.label}
              </span>
              <span className="text-xs text-[#159A9C]">Open →</span>
            </button>
          ))}

          <div className="pt-3 border-t border-slate-200 space-y-2.5">
            <div className="flex flex-wrap gap-2">
              <PWAInstallButton showFallbackGuide tone="light" />
            </div>
            <BiometricSetting token={authToken} user={user} />
            <div className="grid grid-cols-3 gap-2">
              <Button
                size="sm"
                variant="outline"
                onClick={() => {
                  setMobileMoreOpen(false);
                  openQrCounterModal();
                }}
              >
                <QrCode className="w-4 h-4 text-[#159A9C]" />
                QR Code
              </Button>
              <Button
                size="sm"
                variant="outline"
                onClick={() => {
                  setMobileMoreOpen(false);
                  onSwitchToGuest();
                }}
              >
                Kiosk
              </Button>
              <Button
                size="sm"
                variant="outline"
                onClick={() => {
                  setMobileMoreOpen(false);
                  onLogout();
                }}
              >
                <LogOut className="w-4 h-4" />
                Lock
              </Button>
            </div>
          </div>
        </div>
      </Modal>

      {/* RENTAL WORKSPACE MODAL */}
      <RentalWorkspaceModal
        rental={selectedRental}
        damageTypes={damageTypes}
        availableBoards={boards}
        categories={categories}
        authToken={authToken}
        initialReturnItemId={initialReturnItemId}
        initialTab={workspaceInitialTab}
        initialOpenAddBoard={workspaceOpenAddBoard}
        onClose={() => {
          setSelectedRental(null);
          setInitialReturnItemId(null);
          setWorkspaceInitialTab('boards');
          setWorkspaceOpenAddBoard(false);
        }}
        onUpdated={(updated, opts) => {
          if (opts?.closeModal) {
            setSelectedRental(null);
            setInitialReturnItemId(null);
            setWorkspaceInitialTab('boards');
            setWorkspaceOpenAddBoard(false);
          } else {
            setSelectedRental(updated);
          }
          if (opts?.switchToPos) {
            setTab('pos');
          }
          loadAll();
        }}
      />

      {/* QUICK EXTEND / RETURN / SEARCH PICKER MODAL (Ctrl+E / Ctrl+R / Ctrl+S) */}
      <Modal
        open={Boolean(quickActionMode)}
        onClose={() => {
          setQuickActionMode(null);
          setQuickActionSearch('');
        }}
        title={
          quickActionMode === 'search'
            ? 'Quick Search (Ctrl+S)'
            : quickActionMode === 'return'
            ? 'Quick Return Inspection (Ctrl+R)'
            : 'Quick Extend Rental (Ctrl+E)'
        }
        subtitle={
          quickActionMode === 'search'
            ? 'Search rentals, surfboards, and guests by name, board #, size, or WhatsApp number.'
            : quickActionMode === 'return'
            ? 'Select a handed-over board to open its return inspection.'
            : 'Select an active rental to extend one or more boards.'
        }
        maxWidthClass="max-w-2xl"
      >
        {quickActionMode && (() => {
          const q = quickActionSearch.trim().toLowerCase();
          const qDigits = q.replace(/\D/g, '');
          const qSizeNorm = q.replace(/[\s'"`ft]/gi, '');

          if (quickActionMode === 'search') {
            const matchText = (val?: string | null) => Boolean(val && val.toLowerCase().includes(q));
            const matchPhone = (val?: string | null) =>
              Boolean(val && qDigits.length >= 3 && val.replace(/\D/g, '').includes(qDigits));
            const matchSize = (val?: string | null) => {
              if (!val) return false;
              const lower = val.toLowerCase();
              if (lower.includes(q)) return true;
              if (qSizeNorm && lower.replace(/[\s'"`ft]/gi, '').includes(qSizeNorm)) return true;
              return false;
            };

            const matchedRentals = !q
              ? []
              : rentals
                  .filter(
                    (r) =>
                      matchText(r.rental_code) ||
                      matchText(r.customer.full_name) ||
                      matchText(r.customer.whatsapp_e164) ||
                      matchPhone(r.customer.whatsapp_e164) ||
                      matchText(r.customer.passport_or_id) ||
                      r.items.some(
                        (it) =>
                          matchText(it.board_number) ||
                          matchText(it.brand) ||
                          matchText(it.model) ||
                          matchSize(it.length_ft),
                      ),
                  )
                  .slice(0, 8);

            const matchedBoards = !q
              ? []
              : boards
                  .filter(
                    (b) =>
                      matchText(b.board_number) ||
                      matchText(b.brand) ||
                      matchText(b.model) ||
                      matchText(b.category_name) ||
                      matchSize(b.length_ft),
                  )
                  .slice(0, 8);

            const matchedCustomers = !q
              ? []
              : customers
                  .filter(
                    (c) =>
                      matchText(c.full_name) ||
                      matchText(c.first_name) ||
                      matchText(c.last_name) ||
                      matchText(c.whatsapp_e164) ||
                      matchPhone(c.whatsapp_e164) ||
                      matchText(c.email) ||
                      matchText(c.passport_or_id) ||
                      matchText(c.hotel_or_stay),
                  )
                  .slice(0, 8);

            const totalHits = matchedRentals.length + matchedBoards.length + matchedCustomers.length;

            const openFirstMatch = () => {
              if (matchedRentals.length > 0) {
                const first = matchedRentals[0];
                setQuickActionMode(null);
                setWorkspaceInitialTab('boards');
                setWorkspaceOpenAddBoard(false);
                setInitialReturnItemId(null);
                setSelectedRental(first);
              } else if (matchedBoards.length > 0) {
                setQuickActionMode(null);
                openBoardHistory(matchedBoards[0]);
              } else if (matchedCustomers.length > 0) {
                setQuickActionMode(null);
                openCustomerProfile(matchedCustomers[0]);
              }
            };

            return (
              <div className="space-y-4">
                <div className="relative">
                  <Search className="w-4 h-4 text-slate-400 absolute left-3 top-1/2 -translate-y-1/2" />
                  <Input
                    autoFocus
                    placeholder="Type guest name, board # (49), size (6'2), or WhatsApp number..."
                    value={quickActionSearch}
                    onChange={(e) => setQuickActionSearch(e.target.value)}
                    onKeyDown={(e) => {
                      if (e.key === 'Enter' && totalHits > 0) {
                        e.preventDefault();
                        openFirstMatch();
                      }
                    }}
                    className="pl-9 text-sm h-11"
                  />
                </div>

                {!q ? (
                  <p className="text-xs text-slate-500 py-8 text-center">
                    Start typing a guest name, board number, board size (e.g. <span className="font-mono font-semibold text-[#123B50]">6&apos;2</span> or <span className="font-mono font-semibold text-[#123B50]">9&apos;0</span>), or WhatsApp number.
                  </p>
                ) : totalHits === 0 ? (
                  <p className="text-xs text-slate-500 py-8 text-center">
                    No matching rentals, boards, or guests found for &ldquo;{quickActionSearch}&rdquo;.
                  </p>
                ) : (
                  <div className="max-h-[55vh] overflow-y-auto space-y-4 pr-0.5">
                    {matchedRentals.length > 0 && (
                      <div className="space-y-1.5">
                        <p className="text-[11px] font-bold uppercase tracking-wide text-slate-500">
                          Rentals ({matchedRentals.length})
                        </p>
                        <div className="divide-y divide-slate-100 border border-slate-200 rounded-xl bg-white overflow-hidden">
                          {matchedRentals.map((r) => (
                            <button
                              key={r.id}
                              type="button"
                              onClick={() => {
                                setQuickActionMode(null);
                                setWorkspaceInitialTab('boards');
                                setWorkspaceOpenAddBoard(false);
                                setInitialReturnItemId(null);
                                setSelectedRental(r);
                              }}
                              className="w-full px-3.5 py-2.5 flex items-center justify-between gap-2 text-left text-xs hover:bg-[#F5F7F6] transition-colors"
                            >
                              <div className="min-w-0">
                                <div className="flex flex-wrap items-center gap-2">
                                  <span className="font-mono font-bold text-[#123B50]">{r.rental_code}</span>
                                  <SourceTag source={r.source} />
                                  <span className="font-semibold text-[#263238] truncate">{r.customer.full_name}</span>
                                  <StatusLabel status={r.status} />
                                  {Number(r.invoice?.balance_due ?? 0) > 0 && (
                                    <span className="text-[11px] font-bold text-[#B45309]">
                                      Due {formatMoney(Number(r.invoice?.balance_due ?? 0), r.currency)}
                                    </span>
                                  )}
                                </div>
                                <p className="text-[11px] text-slate-500 truncate mt-0.5">
                                  <span className="font-mono">{r.customer.whatsapp_e164}</span> · Boards:{' '}
                                  {r.items.map((it) => `${it.board_number} (${it.length_ft})`).join(', ')}
                                </p>
                                <RentalWhoLine activity={r.activity} className="mt-0.5" />
                              </div>
                              <span className="text-xs font-semibold text-[#159A9C] shrink-0">Open →</span>
                            </button>
                          ))}
                        </div>
                      </div>
                    )}

                    {matchedBoards.length > 0 && (
                      <div className="space-y-1.5">
                        <p className="text-[11px] font-bold uppercase tracking-wide text-slate-500">
                          Surfboards ({matchedBoards.length})
                        </p>
                        <div className="divide-y divide-slate-100 border border-slate-200 rounded-xl bg-white overflow-hidden">
                          {matchedBoards.map((b) => (
                            <button
                              key={b.id}
                              type="button"
                              onClick={() => {
                                setQuickActionMode(null);
                                openBoardHistory(b);
                              }}
                              className="w-full px-3.5 py-2.5 flex items-center justify-between gap-2 text-left text-xs hover:bg-[#F5F7F6] transition-colors"
                            >
                              <div className="min-w-0">
                                <div className="flex flex-wrap items-center gap-2">
                                  <span className="font-mono font-bold text-[#123B50]">{b.board_number}</span>
                                  <span className="font-semibold text-[#263238] truncate">
                                    {b.brand} {b.model}
                                  </span>
                                  <span className="font-mono font-semibold text-[#159A9C]">{b.length_ft}</span>
                                  <StatusLabel status={b.status} />
                                </div>
                                <p className="text-[11px] text-slate-500 truncate mt-0.5">
                                  {b.category_name} · {b.volume_liters}L
                                </p>
                              </div>
                              <span className="text-xs font-semibold text-[#159A9C] shrink-0">History →</span>
                            </button>
                          ))}
                        </div>
                      </div>
                    )}

                    {matchedCustomers.length > 0 && (
                      <div className="space-y-1.5">
                        <p className="text-[11px] font-bold uppercase tracking-wide text-slate-500">
                          Guests ({matchedCustomers.length})
                        </p>
                        <div className="divide-y divide-slate-100 border border-slate-200 rounded-xl bg-white overflow-hidden">
                          {matchedCustomers.map((c) => (
                            <button
                              key={c.id}
                              type="button"
                              onClick={() => {
                                setQuickActionMode(null);
                                openCustomerProfile(c);
                              }}
                              className="w-full px-3.5 py-2.5 flex items-center justify-between gap-2 text-left text-xs hover:bg-[#F5F7F6] transition-colors"
                            >
                              <div className="min-w-0">
                                <div className="flex flex-wrap items-center gap-2">
                                  <span className="font-semibold text-[#123B50] truncate">{c.full_name}</span>
                                  <span className="font-mono text-slate-600">{c.whatsapp_e164}</span>
                                </div>
                                <p className="text-[11px] text-slate-500 truncate mt-0.5">
                                  {c.current_tier_name || 'Wave Starter'} ({c.discount_percent ?? 0}% off)
                                  {c.passport_or_id ? ` · Passport: ${c.passport_or_id}` : ''}
                                  {c.hotel_or_stay ? ` · ${c.hotel_or_stay}` : ''}
                                </p>
                              </div>
                              <span className="text-xs font-semibold text-[#159A9C] shrink-0">Profile →</span>
                            </button>
                          ))}
                        </div>
                      </div>
                    )}
                  </div>
                )}
              </div>
            );
          }

          if (quickActionMode === 'return') {
            const handedItems = rentals
              .filter((r) => ['ACTIVE', 'PARTIAL_RETURN'].includes(r.status))
              .flatMap((r) =>
                r.items
                  .filter((it) => it.item_status === 'HANDED_OVER')
                  .map((it) => {
                    const dueRaw = it.expected_return_time || r.expected_return_time;
                    const dueMs = new Date(dueRaw).getTime();
                    const isOverdue = Number.isFinite(dueMs) && dueMs < Date.now();
                    return { rental: r, item: it, dueRaw, dueMs, isOverdue };
                  }),
              )
              .filter(({ rental, item }) => {
                if (!q) return true;
                return (
                  rental.rental_code.toLowerCase().includes(q) ||
                  rental.customer.full_name.toLowerCase().includes(q) ||
                  item.board_number.toLowerCase().includes(q)
                );
              })
              .sort((a, b) => a.dueMs - b.dueMs);

            return (
              <div className="space-y-3">
                <div className="relative">
                  <Search className="w-4 h-4 text-slate-400 absolute left-3 top-1/2 -translate-y-1/2" />
                  <Input
                    autoFocus
                    placeholder="Search board #, guest, or rental code..."
                    value={quickActionSearch}
                    onChange={(e) => setQuickActionSearch(e.target.value)}
                    onKeyDown={(e) => {
                      if (e.key === 'Enter' && handedItems.length > 0) {
                        const first = handedItems[0];
                        setQuickActionMode(null);
                        setWorkspaceInitialTab('boards');
                        setWorkspaceOpenAddBoard(false);
                        setInitialReturnItemId(first.item.id);
                        setSelectedRental(first.rental);
                      }
                    }}
                    className="pl-9 text-xs"
                  />
                </div>
                {handedItems.length === 0 ? (
                  <p className="text-xs text-slate-500 py-6 text-center">
                    No handed-over boards match your search.
                  </p>
                ) : (
                  <div className="max-h-80 overflow-y-auto divide-y divide-slate-100 border border-slate-200 rounded-xl bg-white">
                    {handedItems.map(({ rental, item, dueRaw, isOverdue }) => (
                      <button
                        key={item.id}
                        type="button"
                        onClick={() => {
                          setQuickActionMode(null);
                          setWorkspaceInitialTab('boards');
                          setWorkspaceOpenAddBoard(false);
                          setInitialReturnItemId(item.id);
                          setSelectedRental(rental);
                        }}
                        className="w-full px-3.5 py-2.5 flex items-center justify-between gap-2 text-left text-xs hover:bg-[#F5F7F6] transition-colors"
                      >
                        <div className="min-w-0">
                          <div className="flex items-center gap-2">
                            <span className="font-mono font-bold text-[#123B50]">{item.board_number}</span>
                            <span className="font-semibold text-[#263238] truncate">{rental.customer.full_name}</span>
                            {isOverdue && (
                              <span className="text-[11px] font-bold text-[#DC2626]">Late</span>
                            )}
                            {Number(rental.invoice?.balance_due ?? 0) > 0 && (
                              <span className="text-[11px] font-bold text-[#B45309]">
                                Pay due {formatMoney(Number(rental.invoice?.balance_due ?? 0), rental.currency)}
                              </span>
                            )}
                          </div>
                          <p className="text-[11px] text-slate-500 truncate">
                            {rental.rental_code} · Due {formatDateTime(dueRaw)}
                          </p>
                          <RentalWhoLine activity={rental.activity} className="mt-0.5" />
                        </div>
                        <span className="text-xs font-semibold text-[#16A34A] shrink-0">Return →</span>
                      </button>
                    ))}
                  </div>
                )}
              </div>
            );
          }

          const extendableRentals = rentals
            .filter((r) => ['ALLOCATED', 'ACTIVE', 'PARTIAL_RETURN'].includes(r.status))
            .filter((r) => {
              if (!q) return true;
              return (
                r.rental_code.toLowerCase().includes(q) ||
                r.customer.full_name.toLowerCase().includes(q) ||
                r.items.some((it) => it.board_number.toLowerCase().includes(q))
              );
            });

          return (
            <div className="space-y-3">
              <div className="relative">
                <Search className="w-4 h-4 text-slate-400 absolute left-3 top-1/2 -translate-y-1/2" />
                <Input
                  autoFocus
                  placeholder="Search guest, rental code, or board #..."
                  value={quickActionSearch}
                  onChange={(e) => setQuickActionSearch(e.target.value)}
                  onKeyDown={(e) => {
                    if (e.key === 'Enter' && extendableRentals.length > 0) {
                      const first = extendableRentals[0];
                      setQuickActionMode(null);
                      setWorkspaceInitialTab('boards');
                      setWorkspaceOpenAddBoard(false);
                      setInitialReturnItemId(null);
                      setSelectedRental(first);
                    }
                  }}
                  className="pl-9 text-xs"
                />
              </div>
              {extendableRentals.length === 0 ? (
                <p className="text-xs text-slate-500 py-6 text-center">
                  No active rentals match your search.
                </p>
              ) : (
                <div className="max-h-80 overflow-y-auto divide-y divide-slate-100 border border-slate-200 rounded-xl bg-white">
                  {extendableRentals.map((r) => (
                    <button
                      key={r.id}
                      type="button"
                      onClick={() => {
                        setQuickActionMode(null);
                        setWorkspaceInitialTab('boards');
                        setWorkspaceOpenAddBoard(false);
                        setInitialReturnItemId(null);
                        setSelectedRental(r);
                      }}
                      className="w-full px-3.5 py-2.5 flex items-center justify-between gap-2 text-left text-xs hover:bg-[#F5F7F6] transition-colors"
                    >
                      <div className="min-w-0">
                        <div className="flex items-center gap-2">
                          <span className="font-mono font-bold text-[#123B50]">{r.rental_code}</span>
                          <span className="font-semibold text-[#263238] truncate">{r.customer.full_name}</span>
                        </div>
                        <p className="text-[11px] text-slate-500 truncate">
                          Boards: {r.items.map((it) => it.board_number).join(', ')} · Due{' '}
                          {formatDateTime(r.expected_return_time)}
                        </p>
                        <RentalWhoLine activity={r.activity} className="mt-0.5" />
                      </div>
                      <span className="text-xs font-semibold text-[#159A9C] shrink-0">Extend →</span>
                    </button>
                  ))}
                </div>
              )}
            </div>
          );
        })()}
      </Modal>

      {/* QR REQUEST TICKET MODAL */}
      <RequestTicketModal
        request={viewingRequest}
        boards={boards}
        onClose={() => setViewingRequest(null)}
        onAssign={(reqRec) => openApproveModal(reqRec)}
        onDecline={handleRejectRequest}
      />

      {/* APPROVE REQUEST MODAL */}
      <Modal
        open={Boolean(approvingReq)}
        onClose={() => setApprovingReq(null)}
        title={`Allocate Boards for ${approvingReq?.request_code ?? ''}`}
        subtitle={
          approvingReq
            ? approvingReq.items.length
              ? `${approvingReq.customer_name} requested: ${approvingReq.items
                  .map((i) => `${i.quantity}x ${i.category_name}`)
                  .join(', ')}`
              : `${approvingReq.customer_name} — registered at the counter; choose the boards below`
            : ''
        }
        maxWidthClass="max-w-3xl"
      >
        {approvingReq && (
          <div className="space-y-4">
            {approveError && (
              <div className="rounded-lg border border-[#DC2626]/30 bg-[#DC2626]/10 px-3 py-2 text-xs font-medium text-[#DC2626]">
                {approveError}
              </div>
            )}
            <div className="grid grid-cols-1 sm:grid-cols-2 gap-3">
              <div>
                <FieldLabel>Security Deposit ({approvingReq.currency})</FieldLabel>
                <MoneyPairInput
                  min="0"
                  value={approveDeposit}
                  onChange={setApproveDeposit}
                  currency={approvingReq.currency}
                  exchangeRate={fxRate}
                />
              </div>
              <div className="flex items-end">
                <p className="text-xs text-slate-600 pb-2">
                  Selected: <strong className="font-mono">{selectedBoardIds.length}</strong> numbered board(s)
                </p>
              </div>
            </div>

            <div className="max-h-72 overflow-y-auto border border-slate-200 rounded-lg divide-y divide-slate-100">
              {boards
                .filter((b) => b.status === 'AVAILABLE')
                .map((b) => {
                  const checked = selectedBoardIds.includes(b.id);
                  const matchesRequested = approvingReq.items.some((i) => i.category_id === b.category_id);
                  return (
                    <label
                      key={b.id}
                      className={`flex items-center justify-between px-4 py-2.5 text-xs cursor-pointer hover:bg-[#F5F7F6] ${
                        matchesRequested ? 'bg-[#159A9C]/8' : ''
                      }`}
                    >
                      <div className="flex items-center gap-3">
                        <input
                          type="checkbox"
                          checked={checked}
                          onChange={() =>
                            setSelectedBoardIds((prev) =>
                              prev.includes(b.id) ? prev.filter((id) => id !== b.id) : [...prev, b.id],
                            )
                          }
                          className="h-4 w-4 rounded border-slate-300 accent-[#159A9C]"
                        />
                        <span className="font-mono font-bold text-[#123B50]">{b.board_number}</span>
                        <span className="font-medium text-[#263238]">
                          {b.brand} {b.model} ({b.length_ft})
                        </span>
                      </div>
                      <span className="text-slate-500">{b.category_name}</span>
                    </label>
                  );
                })}
            </div>

            <div className="flex justify-end gap-2 pt-2">
              <Button variant="outline" onClick={() => setApprovingReq(null)}>
                Cancel
              </Button>
              <Button onClick={handleConfirmApprove} disabled={approveBusy}>
                {approveBusy ? 'Locking Boards...' : 'Approve & Lock Allocation'}
              </Button>
            </div>
          </div>
        )}
      </Modal>

      {/* COUNTER QR MODAL */}
      <Modal
        open={qrModalOpen}
        onClose={() => setQrModalOpen(false)}
        title={qrPayload?.heading || 'Counter QR Check-In Code'}
        subtitle={qrPayload?.subtitle || 'Guests scan to open the mobile QR Kiosk.'}
        maxWidthClass="max-w-md"
      >
        <div className="space-y-4 text-center">
          {qrPayload ? (
            <>
              <div className="mx-auto w-56 rounded-2xl border-2 border-[#123B50] p-3.5 bg-white">
                {qrPayload.pngDataUrl ? (
                  <img src={qrPayload.pngDataUrl} alt="Counter QR code" className="w-full h-auto block" />
                ) : (
                  <div dangerouslySetInnerHTML={{ __html: qrPayload.svg }} />
                )}
              </div>

              <div className="rounded-lg border border-slate-200 bg-[#F5F7F6] px-3 py-2 text-left space-y-1.5">
                <a
                  href={qrPayload.url}
                  target="_blank"
                  rel="noreferrer"
                  className="block text-xs font-mono font-semibold text-[#159A9C] hover:underline break-all"
                >
                  {qrPayload.url}
                </a>
                <div className="flex items-center gap-3 text-xs font-semibold text-[#123B50]">
                  <button
                    type="button"
                    onClick={async () => {
                      await navigator.clipboard.writeText(qrPayload.url);
                      setQrModalCopied(true);
                      setTimeout(() => setQrModalCopied(false), 2000);
                    }}
                    className="inline-flex items-center gap-1 hover:text-[#159A9C]"
                  >
                    <Copy className="w-3.5 h-3.5" />
                    {qrModalCopied ? 'Copied!' : 'Copy link'}
                  </button>
                  <a
                    href={qrPayload.url}
                    target="_blank"
                    rel="noreferrer"
                    className="inline-flex items-center gap-1 hover:text-[#159A9C]"
                  >
                    Open form
                    <ExternalLink className="w-3 h-3" />
                  </a>
                </div>
              </div>

              <div className="flex gap-2">
                <Input
                  placeholder="Guest WhatsApp # (optional)"
                  value={qrModalPhone}
                  onChange={(e) => setQrModalPhone(e.target.value)}
                  className="flex-1 text-xs font-mono"
                />
                <a
                  href={buildQrWhatsAppUrl({
                    phone: qrModalPhone,
                    shopName: qrPayload.shopName || shopBrandName,
                    heading: qrPayload.heading || 'Scan to rent a board',
                    url: qrPayload.url,
                  })}
                  target="_blank"
                  rel="noreferrer"
                  className="inline-flex items-center justify-center gap-1.5 rounded-lg bg-[#16A34A] hover:bg-[#15803D] px-3 py-2 text-xs font-semibold text-white shrink-0"
                >
                  <MessageCircle className="w-3.5 h-3.5" />
                  Send
                </a>
              </div>

              <div className="grid grid-cols-2 gap-2">
                <Button onClick={() => printQrPoster(qrPayload)}>
                  <Printer className="w-4 h-4" />
                  Print poster
                </Button>
                <Button variant="outline" onClick={() => downloadQrPosterPng(qrPayload)}>
                  <Download className="w-4 h-4" />
                  Download PNG
                </Button>
              </div>

              {can('settings:view') && (
                <div className="pt-2 border-t border-slate-100">
                  <Button variant="outline" size="sm" onClick={openQrSettingsTab} className="w-full">
                    <Settings className="w-3.5 h-3.5" />
                    QR Settings
                  </Button>
                </div>
              )}
            </>
          ) : (
            <p className="text-xs text-slate-500 py-8">Generating QR code...</p>
          )}
        </div>
      </Modal>

      {/* ADD / EDIT SURFBOARD MODAL */}
      <BoardEditorModal
        open={boardEditorState.open}
        board={boardEditorState.board}
        categories={categories}
        authToken={authToken}
        onClose={() => setBoardEditorState({ open: false, board: null })}
        onSaved={loadAll}
      />

      {/* ADD / CUSTOMIZE CATEGORY MODAL */}
      <CategoryEditorModal
        open={categoryEditorState.open}
        category={categoryEditorState.category}
        authToken={authToken}
        exchangeRate={fxRate}
        onClose={() => setCategoryEditorState({ open: false, category: null })}
        onSaved={loadAll}
      />

      {/* BULK EDIT SURFBOARDS MODAL */}
      <BulkBoardEditorModal
        open={bulkBoardEditorOpen}
        selectedBoards={selectedFleetBoards}
        categories={categories}
        authToken={authToken}
        canEditDetails={canEditFleet}
        onClose={() => setBulkBoardEditorOpen(false)}
        onSaved={async (count) => {
          setSelectedFleetBoardIds([]);
          setFleetBulkNotice(`Updated ${count} surfboard${count === 1 ? '' : 's'}.`);
          await loadAll();
        }}
        onDeleted={async ({ deletedCount, skipped }) => {
          setSelectedFleetBoardIds([]);
          const skippedNote = skipped.length
            ? ` Skipped ${skipped.map((s) => s.board_number).join(', ')} (rental history; retire instead).`
            : '';
          setFleetBulkNotice(`Deleted ${deletedCount} surfboard${deletedCount === 1 ? '' : 's'}.${skippedNote}`);
          await loadAll();
        }}
      />

      {/* BULK EDIT CATEGORIES MODAL */}
      <BulkCategoryEditorModal
        open={bulkCategoryEditorOpen}
        selectedCategories={selectedCategories}
        authToken={authToken}
        exchangeRate={fxRate}
        onClose={() => setBulkCategoryEditorOpen(false)}
        onSaved={async (count) => {
          setSelectedCategoryIds([]);
          setFleetBulkNotice(`Updated ${count} categor${count === 1 ? 'y' : 'ies'}.`);
          await loadAll();
        }}
      />

      {/* BOARD HISTORY MODAL */}
      <Modal
        open={Boolean(boardHistoryModal)}
        onClose={() => setBoardHistoryModal(null)}
        title={`Board History — ${boardHistoryModal?.board.board_number ?? ''}`}
        maxWidthClass="max-w-xl"
      >
        {boardHistoryModal && (
          <div className="space-y-3">
            {boardHistoryModal.history.length === 0 ? (
              <p className="text-xs text-slate-500 py-6 text-center">No rental history recorded yet.</p>
            ) : (
              <div className="divide-y divide-slate-100 text-xs">
                {boardHistoryModal.history.map((h) => (
                  <div key={h.id} className="py-2.5 flex justify-between items-center">
                    <div>
                      <p className="font-semibold text-[#263238]">
                        <span className="font-mono text-[#123B50]">{h.rental_code}</span> · {h.customer_name}
                      </p>
                      <p className="text-slate-500">
                        {formatDateTime(h.start_time)} → {formatDateTime(h.return_at || h.expected_return_time)}
                      </p>
                    </div>
                    <div className="text-right">
                      <StatusLabel status={h.item_status} />
                      <p className="font-mono text-[#263238] mt-0.5">{formatMoney(h.agreed_rate, h.currency)}</p>
                    </div>
                  </div>
                ))}
              </div>
            )}
          </div>
        )}
      </Modal>

      {/* CUSTOMER PROFILE MODAL */}
      <Modal
        open={Boolean(customerProfileModal)}
        onClose={() => setCustomerProfileModal(null)}
        title={customerProfileModal?.customer.full_name ?? ''}
        subtitle={`${customerProfileModal?.customer.whatsapp_e164 ?? ''} · ${
          customerProfileModal?.customer.current_tier_name ?? ''
        } (${customerProfileModal?.customer.discount_percent ?? 0}% discount)`}
        maxWidthClass="max-w-2xl"
      >
        {customerProfileModal && (
          <div className="space-y-4">
            <div className="grid grid-cols-1 sm:grid-cols-3 gap-3 text-xs rounded-lg border border-slate-200 bg-[#F5F7F6] p-4">
              <div>
                <p className="text-slate-500">Qualifying Spend</p>
                <p className="text-base font-bold font-mono text-[#159A9C] mt-0.5">
                  {formatMoney(customerProfileModal.customer.lifetime_qualifying_usd ?? 0, 'USD')}
                </p>
              </div>
              <div>
                <p className="text-slate-500">Nationality & ID</p>
                <p className="font-semibold text-[#263238] mt-0.5">
                  {customerProfileModal.customer.nationality || '—'} · {customerProfileModal.customer.passport_or_id || '—'}
                </p>
              </div>
              <div>
                <p className="text-slate-500">Email</p>
                <p className="font-semibold text-[#263238] mt-0.5">{customerProfileModal.customer.email || '—'}</p>
              </div>
            </div>

            {customerProfileModal.idPhotoUrl && (
              <div>
                <FieldLabel>Stored ID / Passport Photo</FieldLabel>
                <img
                  src={customerProfileModal.idPhotoUrl}
                  alt="Customer ID"
                  className="max-h-40 rounded-lg border border-slate-200 object-contain"
                />
              </div>
            )}

            <div className="divide-y divide-slate-100 border border-slate-200 rounded-lg text-xs">
              {customerProfileModal.rentals.map((r) => (
                <div key={r.id} className="p-3 flex items-center justify-between">
                  <div>
                    <span className="font-mono font-bold text-[#123B50]">{r.rental_code}</span>
                    <span className="text-slate-500 ml-2">{formatDateTime(r.start_time)}</span>
                  </div>
                  <div className="flex items-center gap-3">
                    <StatusLabel status={r.status} />
                    <span className="font-mono font-semibold">{formatMoney(r.total_amount, r.currency)}</span>
                  </div>
                </div>
              ))}
            </div>
          </div>
        )}
      </Modal>
    </div>
  );
};
