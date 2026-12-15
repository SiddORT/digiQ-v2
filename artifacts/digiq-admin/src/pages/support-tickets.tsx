import { useCallback, useEffect, useMemo, useState, type FormEvent } from 'react';
import { useLocation, useSearch } from 'wouter';
import {
  Building2,
  CheckCircle2,
  Clock,
  Coins,
  Layers,
  LifeBuoy,
  Loader2,
  MessageSquare,
  MessageSquareReply,
  RefreshCw,
  Search,
  UserRound,
  Zap,
} from 'lucide-react';
import { PageHeader, Panel, StatCard } from '@/components/kit';
import { useAdminPermission } from '@/components/app-shell';
import {
  SupportEmptySelection,
  SupportTicketThread,
  TicketStatusBadge,
} from '@/components/support-ticket-thread';
import { Button } from '@/components/ui/button';
import { Checkbox } from '@/components/ui/checkbox';
import {
  Dialog,
  DialogContent,
  DialogDescription,
  DialogFooter,
  DialogHeader,
  DialogTitle,
} from '@/components/ui/dialog';
import { Input } from '@/components/ui/input';
import { Label } from '@/components/ui/label';
import {
  Select,
  SelectContent,
  SelectItem,
  SelectTrigger,
  SelectValue,
} from '@/components/ui/select';
import { Textarea } from '@/components/ui/textarea';
import { ToastAction } from '@/components/ui/toast';
import { useToast } from '@/hooks/use-toast';
import { formatRelativeTime } from '@/lib/notifications-api';
import {
  adminSupportApi,
  type AdminSupportMetaResponse,
  type AdminTicketSummaryCounts,
  type SupportTicketItem,
  type TicketStatus,
} from '@/lib/support-api';
import { cn } from '@/lib/utils';

const EMPTY_SUMMARY: AdminTicketSummaryCounts = {
  total: 0,
  open: 0,
  replied: 0,
  resolved: 0,
  fromPatients: 0,
  fromClinics: 0,
  pendingTopups: 0,
  creditedTopups: 0,
};

type TopupFilter = 'all' | 'pending' | 'credited';

function parseTopupFilterParam(searchString: string): TopupFilter {
  const params = new URLSearchParams(searchString);
  const value = params.get('topup')?.trim().toLowerCase();
  if (value === 'pending') return 'pending';
  if (value === 'credited') return 'credited';
  return 'all';
}

function parseTicketIdParam(searchString: string): string | null {
  const params = new URLSearchParams(searchString);
  const raw = params.get('ticket')?.trim();
  return raw ? raw : null;
}

function computeDefaultPlanExpiryInput(
  billingCycle: 'monthly' | 'quarterly' | 'yearly' | undefined,
): string {
  const now = new Date();
  const monthsToAdd = billingCycle === 'yearly' ? 12 : billingCycle === 'quarterly' ? 3 : 1;
  const totalMonth = now.getMonth() + monthsToAdd;
  const targetYear = now.getFullYear() + Math.floor(totalMonth / 12);
  const targetMonth = totalMonth % 12;
  const lastDay = new Date(targetYear, targetMonth + 1, 0).getDate();
  const targetDay = Math.min(now.getDate(), lastDay);
  const mm = String(targetMonth + 1).padStart(2, '0');
  const dd = String(targetDay).padStart(2, '0');
  return `${targetYear}-${mm}-${dd}`;
}

function planBillingCycleLabel(cycle: string | undefined): string {
  if (cycle === 'yearly') return 'Yearly';
  if (cycle === 'quarterly') return 'Quarterly';
  return 'Monthly';
}

export default function SupportTicketsPage() {
  const [location, setLocation] = useLocation();
  const searchString = useSearch();
  const { can } = useAdminPermission();
  const { toast } = useToast();
  const canReplyTickets = can('support_tickets', 'edit');
  const canResolveTickets = can('support_tickets', 'status');
  const canViewClinics = can('clinics', 'view');
  const canCreditTopup = can('clinics', 'edit');
  const [meta, setMeta] = useState<AdminSupportMetaResponse | null>(null);
  const [tickets, setTickets] = useState<SupportTicketItem[]>([]);
  const [summary, setSummary] = useState<AdminTicketSummaryCounts>(EMPTY_SUMMARY);
  const [sourceFilter, setSourceFilter] = useState<'all' | 'patient' | 'clinic'>('all');
  const [topupFilter, setTopupFilter] = useState<TopupFilter>(() =>
    parseTopupFilterParam(searchString),
  );
  const [statusFilter, setStatusFilter] = useState<'all' | TicketStatus>('all');
  const [categoryFilter, setCategoryFilter] = useState<string>('all');
  const [search, setSearch] = useState('');
  const [loading, setLoading] = useState(true);
  const [refreshing, setRefreshing] = useState(false);
  const [error, setError] = useState<string | null>(null);

  const [selectedTicketId, setSelectedTicketId] = useState<string | null>(() =>
    parseTicketIdParam(searchString),
  );
  const [selectedTicket, setSelectedTicket] = useState<SupportTicketItem | null>(null);
  const [loadingDetail, setLoadingDetail] = useState(false);
  const [sendingReply, setSendingReply] = useState(false);
  const [resolving, setResolving] = useState(false);
  const [reopening, setReopening] = useState(false);

  const syncUrlParams = useCallback(
    (nextTopup: TopupFilter, nextTicketId: string | null) => {
      const params = new URLSearchParams(searchString);
      if (nextTopup === 'pending' || nextTopup === 'credited') {
        params.set('topup', nextTopup);
      } else {
        params.delete('topup');
      }
      if (nextTicketId) {
        params.set('ticket', nextTicketId);
      } else {
        params.delete('ticket');
      }
      const nextSearch = params.toString();
      if (nextSearch === searchString) return;
      const basePath = location || '/support-tickets';
      setLocation(nextSearch ? `${basePath}?${nextSearch}` : basePath, { replace: true });
    },
    [location, searchString, setLocation],
  );

  useEffect(() => {
    const urlTopup = parseTopupFilterParam(searchString);
    const urlTicketId = parseTicketIdParam(searchString);
    setTopupFilter((prev) => (prev === urlTopup ? prev : urlTopup));
    setSelectedTicketId((prev) => (prev === urlTicketId ? prev : urlTicketId));
    if (urlTopup === 'pending') {
      setSourceFilter('all');
      setCategoryFilter('all');
      setStatusFilter((prev) => (prev === 'resolved' ? 'all' : prev));
    } else if (urlTopup === 'credited') {
      setSourceFilter('all');
      setCategoryFilter('all');
    }
  }, [searchString]);

  // Credit Top-Up modal state
  const [topupModalOpen, setTopupModalOpen] = useState(false);
  const [topupQty, setTopupQty] = useState('');
  const [topupAmount, setTopupAmount] = useState('');
  const [topupNote, setTopupNote] = useState('');
  const [topupReply, setTopupReply] = useState('');
  const [topupResolve, setTopupResolve] = useState(true);
  const [creditingTopup, setCreditingTopup] = useState(false);
  const [topupError, setTopupError] = useState<string | null>(null);

  // Assign Plan modal state
  const [assignPlanModalOpen, setAssignPlanModalOpen] = useState(false);
  const [assignPlanExpiry, setAssignPlanExpiry] = useState('');
  const [assignPlanReply, setAssignPlanReply] = useState('');
  const [assignPlanResolve, setAssignPlanResolve] = useState(true);
  const [assigningPlan, setAssigningPlan] = useState(false);
  const [assignPlanError, setAssignPlanError] = useState<string | null>(null);

  const loadTickets = useCallback(
    async (silent = false) => {
      if (silent) setRefreshing(true);
      else setLoading(true);
      setError(null);
      try {
        const res = await adminSupportApi.listTickets({
          source: sourceFilter,
          status: statusFilter,
          topup: topupFilter,
          category: categoryFilter !== 'all' ? categoryFilter : undefined,
          search: search.trim() || undefined,
          page: 1,
          pageSize: 50,
        });
        setTickets(res.items);
        setSummary(res.summary);
      } catch (err: any) {
        setError(err?.message || 'Unable to load support tickets.');
      } finally {
        setLoading(false);
        setRefreshing(false);
      }
    },
    [sourceFilter, topupFilter, statusFilter, categoryFilter, search],
  );

  const loadDetail = useCallback(async (id: string) => {
    setLoadingDetail(true);
    try {
      const res = await adminSupportApi.getTicket(id);
      setSelectedTicket(res.ticket);
    } catch {
      setSelectedTicket(null);
    } finally {
      setLoadingDetail(false);
    }
  }, []);

  useEffect(() => {
    adminSupportApi.getMeta().then(setMeta).catch(() => {});
  }, []);

  useEffect(() => {
    loadTickets();
  }, [loadTickets]);

  useEffect(() => {
    if (selectedTicketId) {
      loadDetail(selectedTicketId);
    } else {
      setSelectedTicket(null);
    }
  }, [selectedTicketId, loadDetail]);

  const categoryOptions = useMemo(() => {
    if (!meta) return [];
    const merged = new Map<string, string>();
    const patientCategories = [
      ...(meta.categories.patientToClinic ?? []),
      ...meta.categories.patientToSystem,
    ];
    const list =
      sourceFilter === 'patient'
        ? patientCategories
        : sourceFilter === 'clinic'
          ? meta.categories.clinicToSystem
          : [...patientCategories, ...meta.categories.clinicToSystem];
    for (const c of list) {
      if (!merged.has(c.key)) merged.set(c.key, c.label);
    }
    return Array.from(merged.entries()).map(([key, label]) => ({ key, label }));
  }, [meta, sourceFilter]);

  async function handleSendReply(message: string, files: File[]) {
    if (!selectedTicket) return;
    setSendingReply(true);
    try {
      const res = await adminSupportApi.replyTicket(selectedTicket.id, message, files);
      setSelectedTicket(res.ticket);
      await loadTickets(true);
    } finally {
      setSendingReply(false);
    }
  }

  async function handleResolve() {
    if (!selectedTicket) return;
    setResolving(true);
    try {
      const res = await adminSupportApi.resolveTicket(selectedTicket.id);
      setSelectedTicket(res.ticket);
      await loadTickets(true);
    } finally {
      setResolving(false);
    }
  }

  async function handleReopen() {
    if (!selectedTicket) return;
    setReopening(true);
    try {
      const res = await adminSupportApi.reopenTicket(selectedTicket.id);
      setSelectedTicket(res.ticket);
      await loadTickets(true);
      toast({
        title: 'Ticket reopened',
        description: res.message || `Ticket ${res.ticket.ticketNumber} is open for replies again.`,
      });
    } catch (err: any) {
      toast({
        title: 'Could not reopen ticket',
        description: err?.message || 'Please try again.',
        variant: 'destructive',
      });
    } finally {
      setReopening(false);
    }
  }

  function openCreditTopupDialog(ticket: SupportTicketItem) {
    const req = ticket.topupRequest;
    if (!req) return;
    const chLabel = req.channel === 'sms' ? 'SMS' : 'Email';
    const monthLabel = req.usageMonthLabel || req.usageMonth;
    setTopupQty(String(req.quantity));
    setTopupAmount(req.estimatedAmount !== null ? String(req.estimatedAmount) : '');
    setTopupNote('');
    setTopupReply(
      canReplyTickets && ticket.status !== 'resolved'
        ? `Your +${req.quantity.toLocaleString('en-IN')} ${chLabel} top-up for ${monthLabel} has been credited to your monthly allowance.`
        : '',
    );
    setTopupResolve(canResolveTickets && ticket.status !== 'resolved');
    setTopupError(null);
    setTopupModalOpen(true);
  }

  const jumpToCreditedTopup = useCallback(
    (creditedTicket: SupportTicketItem) => {
      setTopupFilter('credited');
      setSourceFilter('all');
      setCategoryFilter('all');
      setStatusFilter((prev) =>
        prev === 'all' || prev === creditedTicket.status ? prev : 'all',
      );
      setSelectedTicketId(creditedTicket.id);
      setSelectedTicket(creditedTicket);

      const params = new URLSearchParams(window.location.search);
      params.set('topup', 'credited');
      params.set('ticket', creditedTicket.id);
      const nextSearch = params.toString();
      const basePath = location || '/support-tickets';
      setLocation(`${basePath}?${nextSearch}`, { replace: true });
    },
    [location, setLocation],
  );

  async function handleCreditTopupSubmit(e: FormEvent) {
    e.preventDefault();
    if (!selectedTicket?.topupRequest) return;
    const parsedQty = Number.parseInt(topupQty, 10);
    if (!Number.isFinite(parsedQty) || parsedQty < 1) {
      setTopupError('Please enter a valid top-up quantity of at least 1.');
      return;
    }
    const trimmedAmt = topupAmount.trim();
    let parsedAmt: number | undefined;
    if (trimmedAmt !== '') {
      const numAmt = Number(trimmedAmt);
      if (!Number.isFinite(numAmt) || numAmt < 0) {
        setTopupError('Estimated amount must be 0 or greater.');
        return;
      }
      parsedAmt = numAmt;
    }

    setCreditingTopup(true);
    setTopupError(null);
    try {
      const res = await adminSupportApi.creditTicketTopup(selectedTicket.id, {
        quantity: parsedQty,
        amount: parsedAmt,
        note: topupNote.trim() || undefined,
        replyMessage:
          canReplyTickets && selectedTicket.status !== 'resolved' && topupReply.trim()
            ? topupReply.trim()
            : undefined,
        resolveTicket: canResolveTickets && selectedTicket.status !== 'resolved' && topupResolve,
      });
      const creditedTicket = res.ticket;
      setSelectedTicket(creditedTicket);
      setTopupModalOpen(false);
      toast({
        title: 'Top-up credited',
        description: res.message,
        duration: 8000,
        className: 'flex-col items-start gap-3 space-x-0',
        action: (
          <ToastAction
            altText="View in Credited Top-Ups"
            data-testid="toast-action-view-credited-topups"
            onClick={() => jumpToCreditedTopup(creditedTicket)}
            className="rounded-lg border-[#C7DBFA] bg-[#EAF3FF] px-3 text-xs font-bold text-[#172C83] hover:bg-[#DCEAFE]"
          >
            View in Credited Top-Ups
          </ToastAction>
        ),
      });
      await loadTickets(true);
    } catch (err: any) {
      setTopupError(err?.message || 'Unable to credit top-up.');
    } finally {
      setCreditingTopup(false);
    }
  }

  function openAssignPlanDialog(ticket: SupportTicketItem) {
    const req = ticket.planRequest;
    if (!req) return;
    const cycleLabel = planBillingCycleLabel(req.billingCycle);
    const planLabel = req.requestedPlanCode
      ? `${req.requestedPlanName} (${req.requestedPlanCode})`
      : req.requestedPlanName;
    setAssignPlanExpiry(computeDefaultPlanExpiryInput(req.billingCycle));
    setAssignPlanReply(
      canReplyTickets && ticket.status !== 'resolved'
        ? req.requestType === 'plan_switch'
          ? `Your clinic has been switched to the ${planLabel} plan (${cycleLabel} billing cycle). Your new plan is now active.`
          : `The ${planLabel} plan (${cycleLabel} billing cycle) has been assigned and activated for your clinic.`
        : '',
    );
    setAssignPlanResolve(canResolveTickets && ticket.status !== 'resolved');
    setAssignPlanError(null);
    setAssignPlanModalOpen(true);
  }

  async function handleAssignPlanSubmit(e: FormEvent) {
    e.preventDefault();
    if (!selectedTicket?.planRequest) return;
    setAssigningPlan(true);
    setAssignPlanError(null);
    try {
      const res = await adminSupportApi.assignTicketPlan(selectedTicket.id, {
        planId: selectedTicket.planRequest.requestedPlanId,
        planExpiresAt: assignPlanExpiry.trim() || undefined,
        replyMessage:
          canReplyTickets && selectedTicket.status !== 'resolved' && assignPlanReply.trim()
            ? assignPlanReply.trim()
            : undefined,
        resolveTicket:
          canResolveTickets && selectedTicket.status !== 'resolved' && assignPlanResolve,
      });
      setSelectedTicket(res.ticket);
      setAssignPlanModalOpen(false);
      toast({
        title:
          selectedTicket.planRequest.requestType === 'plan_switch'
            ? 'Plan switched'
            : 'Plan assigned',
        description: res.message,
      });
      await loadTickets(true);
    } catch (err: any) {
      setAssignPlanError(err?.message || 'Unable to assign subscription plan.');
    } finally {
      setAssigningPlan(false);
    }
  }

  return (
    <div className="space-y-6" data-testid="admin-support-tickets-page">
      <PageHeader
        title="Support Tickets"
        description="Manage all support queries raised by patients, clinics, and clinic groups."
        actions={
          <Button
            type="button"
            variant="outline"
            size="sm"
            disabled={refreshing}
            onClick={() => loadTickets(true)}
            className="h-9 rounded-xl border-[#DCE6F7] text-xs font-semibold text-[#172C83]"
            data-testid="button-admin-support-refresh"
          >
            <RefreshCw className={cn('mr-1.5 h-3.5 w-3.5', refreshing && 'animate-spin')} />
            Refresh
          </Button>
        }
      />

      {/* Summary KPI Cards */}
      <div className="grid gap-4 sm:grid-cols-2 lg:grid-cols-4">
        <StatCard
          label="Total Support Tickets"
          value={summary.total}
          hint={`${summary.fromPatients} patients · ${summary.fromClinics} clinics`}
          icon={<LifeBuoy className="h-5 w-5" />}
          accent="bg-[#EAF3FF] text-[#172C83]"
          testId="stat-support-total"
        />
        <StatCard
          label="Open"
          value={summary.open}
          hint="Awaiting support response"
          icon={<Clock className="h-5 w-5" />}
          accent="bg-amber-50 text-amber-700"
          testId="stat-support-open"
        />
        <StatCard
          label="Replied"
          value={summary.replied}
          hint="Active conversations"
          icon={<MessageSquareReply className="h-5 w-5" />}
          accent="bg-sky-50 text-sky-700"
          testId="stat-support-replied"
        />
        <StatCard
          label="Resolved"
          value={summary.resolved}
          hint="Completed tickets"
          icon={<CheckCircle2 className="h-5 w-5" />}
          accent="bg-emerald-50 text-emerald-700"
          testId="stat-support-resolved"
        />
      </div>

      {/* Filter Toolbar */}
      <Panel className="p-4">
        <div className="flex flex-col gap-3 lg:flex-row lg:items-center lg:justify-between">
          <div className="flex flex-wrap items-center gap-1.5">
            {(['all', 'patient', 'clinic'] as const).map((src) => {
              const isActive = topupFilter === 'all' && sourceFilter === src;
              return (
                <button
                  key={src}
                  type="button"
                  onClick={() => {
                    setTopupFilter('all');
                    setSourceFilter(src);
                    setCategoryFilter('all');
                    syncUrlParams('all', selectedTicketId);
                  }}
                  aria-pressed={isActive}
                  data-testid={`filter-admin-source-${src}`}
                  className={cn(
                    'rounded-xl px-3.5 py-1.5 text-xs font-bold transition-colors',
                    isActive
                      ? 'bg-[#172C83] text-white'
                      : 'bg-[#F4F7FC] text-[#4A5975] hover:bg-[#EAF3FF]',
                  )}
                >
                  {src === 'all'
                    ? `All (${summary.total})`
                    : src === 'patient'
                      ? `Patients (${summary.fromPatients})`
                      : `Clinics (${summary.fromClinics})`}
                </button>
              );
            })}
            <button
              type="button"
              onClick={() => {
                if (topupFilter === 'pending') {
                  setTopupFilter('all');
                  syncUrlParams('all', selectedTicketId);
                } else {
                  setTopupFilter('pending');
                  setSourceFilter('all');
                  setCategoryFilter('all');
                  if (statusFilter === 'resolved') {
                    setStatusFilter('all');
                  }
                  syncUrlParams('pending', selectedTicketId);
                }
              }}
              aria-pressed={topupFilter === 'pending'}
              data-testid="filter-admin-pending-topups"
              className={cn(
                'inline-flex items-center gap-1.5 rounded-xl px-3.5 py-1.5 text-xs font-bold transition-colors',
                topupFilter === 'pending'
                  ? 'bg-[#172C83] text-white'
                  : summary.pendingTopups > 0
                    ? 'bg-amber-50 text-amber-800 ring-1 ring-amber-200 hover:bg-amber-100'
                    : 'bg-[#F4F7FC] text-[#4A5975] hover:bg-[#EAF3FF]',
              )}
            >
              <Zap className="h-3.5 w-3.5" />
              Pending Top-Ups ({summary.pendingTopups})
            </button>
            <button
              type="button"
              onClick={() => {
                if (topupFilter === 'credited') {
                  setTopupFilter('all');
                  syncUrlParams('all', selectedTicketId);
                } else {
                  setTopupFilter('credited');
                  setSourceFilter('all');
                  setCategoryFilter('all');
                  syncUrlParams('credited', selectedTicketId);
                }
              }}
              aria-pressed={topupFilter === 'credited'}
              data-testid="filter-admin-credited-topups"
              className={cn(
                'inline-flex items-center gap-1.5 rounded-xl px-3.5 py-1.5 text-xs font-bold transition-colors',
                topupFilter === 'credited'
                  ? 'bg-[#172C83] text-white'
                  : (summary.creditedTopups ?? 0) > 0
                    ? 'bg-emerald-50 text-emerald-800 ring-1 ring-emerald-200 hover:bg-emerald-100'
                    : 'bg-[#F4F7FC] text-[#4A5975] hover:bg-[#EAF3FF]',
              )}
            >
              <CheckCircle2 className="h-3.5 w-3.5" />
              Credited Top-Ups ({summary.creditedTopups ?? 0})
            </button>
          </div>

          <div className="flex flex-wrap items-center gap-2">
            <div className="relative w-full sm:w-56">
              <Search className="pointer-events-none absolute left-2.5 top-2.5 h-3.5 w-3.5 text-[#8A9BB5]" />
              <Input
                value={search}
                onChange={(e) => setSearch(e.target.value)}
                placeholder="Search ticket #, subject, sender..."
                className="h-9 w-full rounded-xl border-[#DCE6F7] pl-8 text-xs"
                data-testid="input-admin-support-search"
              />
            </div>

            <Select
              value={statusFilter}
              onValueChange={(v) => setStatusFilter(v as 'all' | TicketStatus)}
            >
              <SelectTrigger
                className="h-9 w-full rounded-xl border-[#DCE6F7] text-xs font-semibold sm:w-36"
                data-testid="select-admin-support-status"
              >
                <SelectValue placeholder="Status" />
              </SelectTrigger>
              <SelectContent>
                <SelectItem value="all">All Statuses</SelectItem>
                <SelectItem value="open">Open</SelectItem>
                <SelectItem value="replied">Replied</SelectItem>
                <SelectItem value="resolved">Resolved</SelectItem>
              </SelectContent>
            </Select>

            <Select value={categoryFilter} onValueChange={setCategoryFilter}>
              <SelectTrigger
                className="h-9 w-full rounded-xl border-[#DCE6F7] text-xs font-semibold sm:w-48"
                data-testid="select-admin-support-category"
              >
                <SelectValue placeholder="All Categories" />
              </SelectTrigger>
              <SelectContent>
                <SelectItem value="all">All Categories</SelectItem>
                {categoryOptions.map((c) => (
                  <SelectItem key={c.key} value={c.key}>
                    {c.label}
                  </SelectItem>
                ))}
              </SelectContent>
            </Select>
          </div>
        </div>
      </Panel>

      {error && (
        <div className="rounded-xl border border-rose-200 bg-rose-50 px-4 py-3 text-xs font-semibold text-rose-700">
          {error}
        </div>
      )}

      {/* Split Master-Detail */}
      <div className="grid gap-4 lg:grid-cols-12">
        <Panel className="overflow-hidden p-0 lg:col-span-5">
          <div className="border-b border-[#EEF2FA] bg-[#F8FAFE] px-4 py-3 text-xs font-extrabold uppercase tracking-wider text-[#5F6F86]">
            {topupFilter === 'pending'
              ? `Pending Top-Up Requests (${tickets.length})`
              : topupFilter === 'credited'
                ? `Credited Top-Up Requests (${tickets.length})`
                : `Support Tickets (${tickets.length})`}
          </div>
          {loading ? (
            <div className="flex items-center justify-center gap-2 py-14 text-xs text-[#718096]">
              <Loader2 className="h-4 w-4 animate-spin text-[#315CEB]" />
              Loading tickets...
            </div>
          ) : tickets.length === 0 ? (
            <div className="p-8 text-center" data-testid="empty-admin-tickets">
              <div className="mx-auto grid h-11 w-11 place-items-center rounded-2xl bg-[#F4F7FC] text-[#8A9BB5]">
                <LifeBuoy className="h-5 w-5" />
              </div>
              <p className="mt-3 text-sm font-extrabold text-[#172B4D]">
                {topupFilter === 'pending'
                  ? 'No pending top-up requests'
                  : topupFilter === 'credited'
                    ? 'No credited top-up requests'
                    : 'No matching tickets'}
              </p>
              <p className="mt-1 text-xs text-[#718096]">
                {topupFilter === 'pending'
                  ? 'All clinic SMS and Email top-up requests have been fulfilled or resolved.'
                  : topupFilter === 'credited'
                    ? 'Fulfilled clinic SMS and Email top-up requests will appear here once credited.'
                    : 'Support tickets from patients and clinics will appear here.'}
              </p>
            </div>
          ) : (
            <div className="max-h-[600px] divide-y divide-[#EEF2FA] overflow-y-auto">
              {tickets.map((t) => {
                const isSelected = selectedTicketId === t.id;
                return (
                  <button
                    key={t.id}
                    type="button"
                    onClick={() => {
                      setSelectedTicketId(t.id);
                      syncUrlParams(topupFilter, t.id);
                    }}
                    data-testid={`admin-ticket-row-${t.id}`}
                    className={cn(
                      'w-full px-4 py-3.5 text-left transition-colors',
                      isSelected ? 'bg-[#EAF3FF]/70' : 'hover:bg-[#F8FAFE]',
                    )}
                  >
                    <div className="flex items-center justify-between gap-2">
                      <div className="flex items-center gap-1.5">
                        <span className="font-mono text-[11px] font-extrabold text-[#172C83]">
                          {t.ticketNumber}
                        </span>
                        <span
                          className={cn(
                            'inline-flex items-center gap-1 rounded-md px-1.5 py-0.5 text-[10px] font-bold',
                            t.requesterType === 'patient'
                              ? 'bg-sky-50 text-sky-700'
                              : 'bg-indigo-50 text-indigo-700',
                          )}
                        >
                          {t.requesterType === 'patient' ? (
                            <UserRound className="h-2.5 w-2.5" />
                          ) : (
                            <Building2 className="h-2.5 w-2.5" />
                          )}
                          {t.requesterType === 'patient' ? 'Patient' : 'Clinic'}
                        </span>
                      </div>
                      <TicketStatusBadge status={t.status} />
                    </div>
                    <p className="mt-1.5 line-clamp-1 text-sm font-bold text-[#172B4D]">
                      {t.subject}
                    </p>
                    <div className="mt-1 flex flex-wrap items-center gap-1.5 text-[11px] text-[#5F6F86]">
                      <span className="font-semibold text-[#172B4D]">
                        {t.requester.name}
                        {t.requester.branchName ? ` · ${t.requester.branchName}` : ''}
                      </span>
                      <span>·</span>
                      <span>{t.categoryLabel}</span>
                    </div>
                    <div className="mt-1.5 flex flex-wrap items-center gap-1.5">
                      <span
                        data-testid={`admin-ticket-target-${t.id}`}
                        className={cn(
                          'inline-flex max-w-full items-center gap-1 rounded-md px-1.5 py-0.5 text-[10px] font-bold',
                          t.targetType === 'system'
                            ? 'bg-indigo-50 text-indigo-700'
                            : 'bg-teal-50 text-teal-700',
                        )}
                      >
                        {t.targetType === 'system' ? (
                          <>
                            <LifeBuoy className="h-2.5 w-2.5 shrink-0" />
                            <span>DigiQ System</span>
                          </>
                        ) : (
                          <>
                            <Building2 className="h-2.5 w-2.5 shrink-0" />
                            <span className="truncate">
                              {t.target.clinicName || 'Clinic'}
                              {t.target.branchName ? ` · ${t.target.branchName}` : ''}
                            </span>
                          </>
                        )}
                      </span>
                    </div>
                    {t.topupRequest && (
                      <div className="mt-1.5 flex flex-wrap items-center gap-1.5">
                        <span
                          className={cn(
                            'inline-flex items-center gap-1 rounded-md px-2 py-0.5 text-[10px] font-bold',
                            t.topupRequest.status === 'credited'
                              ? 'bg-emerald-50 text-emerald-700 ring-1 ring-emerald-200'
                              : 'bg-[#EAF3FF] text-[#172C83] ring-1 ring-[#C7DBFA]',
                          )}
                        >
                          {t.topupRequest.status === 'credited' ? (
                            <CheckCircle2 className="h-2.5 w-2.5" />
                          ) : (
                            <Zap className="h-2.5 w-2.5" />
                          )}
                          {t.topupRequest.status === 'credited' ? 'Credited' : 'Top-Up'} · +
                          {t.topupRequest.quantity.toLocaleString('en-IN')}{' '}
                          {t.topupRequest.channel === 'sms' ? 'SMS' : 'Email'}
                          {t.topupRequest.usageMonth ? ` · ${t.topupRequest.usageMonth}` : ''}
                        </span>
                      </div>
                    )}
                    {t.planRequest && (
                      <div className="mt-1.5 flex flex-wrap items-center gap-1.5">
                        <span
                          data-testid={`admin-ticket-plan-badge-${t.id}`}
                          className={cn(
                            'inline-flex items-center gap-1 rounded-md px-2 py-0.5 text-[10px] font-bold',
                            t.planRequest.status === 'assigned'
                              ? 'bg-emerald-50 text-emerald-700 ring-1 ring-emerald-200'
                              : 'bg-[#EAF3FF] text-[#172C83] ring-1 ring-[#C7DBFA]',
                          )}
                        >
                          {t.planRequest.status === 'assigned' ? (
                            <CheckCircle2 className="h-2.5 w-2.5" />
                          ) : (
                            <Layers className="h-2.5 w-2.5" />
                          )}
                          {t.planRequest.status === 'assigned'
                            ? 'Plan Assigned'
                            : t.planRequest.requestType === 'plan_switch'
                              ? 'Plan Switch'
                              : 'Plan Enquiry'}{' '}
                          · {t.planRequest.requestedPlanName}
                        </span>
                      </div>
                    )}
                    <div className="mt-2 flex items-center justify-between text-[11px] text-[#718096]">
                      <span className="inline-flex items-center gap-1">
                        <MessageSquare className="h-3 w-3" />
                        {t.replyCount} {t.replyCount === 1 ? 'reply' : 'replies'}
                      </span>
                      <span>{formatRelativeTime(t.updatedAt || t.createdAt)}</span>
                    </div>
                  </button>
                );
              })}
            </div>
          )}
        </Panel>

        <Panel className="min-h-[280px] overflow-hidden p-0 lg:col-span-7 lg:min-h-[520px]">
          {loadingDetail ? (
            <div className="flex h-full min-h-[220px] items-center justify-center gap-2 text-xs text-[#718096] lg:min-h-[360px]">
              <Loader2 className="h-4 w-4 animate-spin text-[#315CEB]" />
              Loading conversation...
            </div>
          ) : selectedTicket ? (
            <SupportTicketThread
              ticket={selectedTicket}
              viewerRole="super_admin"
              onSendReply={handleSendReply}
              onResolve={handleResolve}
              onReopen={handleReopen}
              sendingReply={sendingReply}
              resolving={resolving}
              reopening={reopening}
              canReply={canReplyTickets}
              canResolve={canResolveTickets}
              canReopen={canResolveTickets}
              canCreditTopup={canCreditTopup}
              onOpenCreditTopup={() => openCreditTopupDialog(selectedTicket)}
              canAssignPlan={canCreditTopup}
              onOpenAssignPlan={() => openAssignPlanDialog(selectedTicket)}
              clinicQuotaHref={
                canViewClinics &&
                (selectedTicket.topupRequest || selectedTicket.planRequest) &&
                selectedTicket.requester.type === 'clinic' &&
                selectedTicket.requester.id
                  ? `/clinics/${encodeURIComponent(selectedTicket.requester.id)}?tab=plan-quota`
                  : undefined
              }
            />
          ) : (
            <SupportEmptySelection label="Select a patient or clinic support ticket to read the full thread, reply, or mark it resolved." />
          )}
        </Panel>
      </div>

      {/* Credit Top-Up Confirmation Modal */}
      <Dialog open={topupModalOpen} onOpenChange={(open) => !creditingTopup && setTopupModalOpen(open)}>
        <DialogContent className="sm:max-w-lg" data-testid="dialog-credit-ticket-topup">
          {selectedTicket?.topupRequest && (
            <form onSubmit={handleCreditTopupSubmit} className="space-y-4">
              <DialogHeader>
                <DialogTitle className="flex items-center gap-2 text-base font-extrabold text-[#172B4D]">
                  <span className="inline-flex h-8 w-8 items-center justify-center rounded-xl bg-[#EAF3FF] text-[#172C83]">
                    <Coins className="h-4 w-4" />
                  </span>
                  Credit {selectedTicket.topupRequest.channel === 'sms' ? 'SMS' : 'Email'} Top-Up
                </DialogTitle>
                <DialogDescription className="text-xs text-[#5F6F86]">
                  Credit {selectedTicket.requester.name}&apos;s{' '}
                  {selectedTicket.topupRequest.usageMonthLabel ||
                    selectedTicket.topupRequest.usageMonth}{' '}
                  allowance directly from ticket {selectedTicket.ticketNumber}.
                </DialogDescription>
              </DialogHeader>

              <div className="rounded-xl border border-[#DCE6F7] bg-[#F8FAFE] p-3 text-xs">
                <div className="flex flex-wrap items-center justify-between gap-2">
                  <span className="font-bold text-[#172B4D]">
                    {selectedTicket.requester.name}
                    {selectedTicket.requester.branchName
                      ? ` · ${selectedTicket.requester.branchName}`
                      : ''}
                  </span>
                  <span className="rounded-md bg-[#EAF3FF] px-2 py-0.5 font-mono text-[11px] font-bold text-[#172C83]">
                    {selectedTicket.topupRequest.usageMonthLabel ||
                      selectedTicket.topupRequest.usageMonth}
                  </span>
                </div>
                <div className="mt-1 text-[#5F6F86]">
                  Requested:{' '}
                  <span className="font-semibold text-[#172B4D]">
                    {selectedTicket.topupRequest.packLabel} (+
                    {selectedTicket.topupRequest.quantity.toLocaleString('en-IN')}{' '}
                    {selectedTicket.topupRequest.channel === 'sms' ? 'SMS' : 'Emails'})
                  </span>
                </div>
              </div>

              {topupError && (
                <div
                  className="rounded-xl border border-rose-200 bg-rose-50 px-3 py-2 text-xs font-semibold text-rose-700"
                  data-testid="credit-topup-error"
                >
                  {topupError}
                </div>
              )}

              <div className="grid grid-cols-1 gap-3 sm:grid-cols-2">
                <div className="space-y-1.5">
                  <Label htmlFor="ticket-topup-qty" className="text-xs font-bold text-[#172B4D]">
                    Quantity ({selectedTicket.topupRequest.channel === 'sms' ? 'SMS' : 'Emails'})
                  </Label>
                  <Input
                    id="ticket-topup-qty"
                    type="number"
                    min={1}
                    max={10000000}
                    required
                    value={topupQty}
                    onChange={(e) => setTopupQty(e.target.value)}
                    className="h-9 rounded-xl border-[#DCE6F7] text-sm"
                    data-testid="input-credit-topup-quantity"
                  />
                </div>
                <div className="space-y-1.5">
                  <Label htmlFor="ticket-topup-amount" className="text-xs font-bold text-[#172B4D]">
                    Amount ({selectedTicket.topupRequest.currency || 'INR'})
                  </Label>
                  <Input
                    id="ticket-topup-amount"
                    type="number"
                    min={0}
                    step="0.01"
                    value={topupAmount}
                    onChange={(e) => setTopupAmount(e.target.value)}
                    placeholder="Optional"
                    className="h-9 rounded-xl border-[#DCE6F7] text-sm"
                    data-testid="input-credit-topup-amount"
                  />
                </div>
              </div>

              <div className="space-y-1.5">
                <Label htmlFor="ticket-topup-note" className="text-xs font-bold text-[#172B4D]">
                  Billing Note <span className="font-normal text-[#718096]">(optional)</span>
                </Label>
                <Input
                  id="ticket-topup-note"
                  value={topupNote}
                  onChange={(e) => setTopupNote(e.target.value)}
                  maxLength={500}
                  placeholder={`Credited via Support Ticket ${selectedTicket.ticketNumber}`}
                  className="h-9 rounded-xl border-[#DCE6F7] text-xs"
                  data-testid="input-credit-topup-note"
                />
              </div>

              {selectedTicket.status !== 'resolved' && canReplyTickets && (
                <div className="space-y-1.5">
                  <Label htmlFor="ticket-topup-reply" className="text-xs font-bold text-[#172B4D]">
                    Reply to Clinic <span className="font-normal text-[#718096]">(optional)</span>
                  </Label>
                  <Textarea
                    id="ticket-topup-reply"
                    rows={3}
                    maxLength={4000}
                    value={topupReply}
                    onChange={(e) => setTopupReply(e.target.value)}
                    placeholder="Leave blank to credit without posting a reply..."
                    className="resize-none rounded-xl border-[#DCE6F7] text-xs"
                    data-testid="input-credit-topup-reply"
                  />
                </div>
              )}

              {selectedTicket.status !== 'resolved' && canResolveTickets && (
                <label className="flex cursor-pointer items-center gap-2.5 rounded-xl border border-[#DCE6F7] bg-[#F8FAFE] px-3 py-2.5">
                  <Checkbox
                    checked={topupResolve}
                    onCheckedChange={(checked) => setTopupResolve(Boolean(checked))}
                    data-testid="checkbox-credit-topup-resolve"
                  />
                  <span className="text-xs font-semibold text-[#172B4D]">
                    Mark ticket as resolved after crediting top-up
                  </span>
                </label>
              )}

              <DialogFooter className="gap-2 sm:gap-2">
                <Button
                  type="button"
                  variant="outline"
                  disabled={creditingTopup}
                  onClick={() => setTopupModalOpen(false)}
                  className="h-9 rounded-xl border-[#DCE6F7] text-xs font-semibold"
                >
                  Cancel
                </Button>
                <Button
                  type="submit"
                  disabled={creditingTopup}
                  data-testid="button-confirm-credit-topup"
                  className="h-9 rounded-xl bg-gradient-to-r from-[#172C83] via-[#315CEB] to-[#087DE5] px-4 text-xs font-bold text-white hover:opacity-95"
                >
                  {creditingTopup ? (
                    <Loader2 className="mr-1.5 h-3.5 w-3.5 animate-spin" />
                  ) : (
                    <Coins className="mr-1.5 h-3.5 w-3.5" />
                  )}
                  {topupResolve && selectedTicket.status !== 'resolved' && canResolveTickets
                    ? 'Credit Top-Up & Resolve'
                    : 'Credit Top-Up'}
                </Button>
              </DialogFooter>
            </form>
          )}
        </DialogContent>
      </Dialog>

      {/* Assign / Switch Plan Confirmation Modal */}
      <Dialog
        open={assignPlanModalOpen}
        onOpenChange={(open) => !assigningPlan && setAssignPlanModalOpen(open)}
      >
        <DialogContent className="sm:max-w-lg" data-testid="dialog-assign-ticket-plan">
          {selectedTicket?.planRequest && (
            <form onSubmit={handleAssignPlanSubmit} className="space-y-4">
              <DialogHeader>
                <DialogTitle className="flex items-center gap-2 text-base font-extrabold text-[#172B4D]">
                  <span className="inline-flex h-8 w-8 items-center justify-center rounded-xl bg-[#EAF3FF] text-[#172C83]">
                    <Layers className="h-4 w-4" />
                  </span>
                  {selectedTicket.planRequest.requestType === 'plan_switch'
                    ? 'Switch Clinic Subscription Plan'
                    : 'Assign Clinic Subscription Plan'}
                </DialogTitle>
                <DialogDescription className="text-xs text-[#5F6F86]">
                  Assign {selectedTicket.planRequest.requestedPlanName} to{' '}
                  {selectedTicket.requester.name} directly from ticket {selectedTicket.ticketNumber}
                  .
                </DialogDescription>
              </DialogHeader>

              <div className="rounded-xl border border-[#DCE6F7] bg-[#F8FAFE] p-3 text-xs">
                <div className="flex flex-wrap items-center justify-between gap-2">
                  <span className="font-bold text-[#172B4D]">
                    {selectedTicket.requester.name}
                    {selectedTicket.requester.branchName
                      ? ` · ${selectedTicket.requester.branchName}`
                      : ''}
                  </span>
                  <span className="rounded-md bg-[#EAF3FF] px-2 py-0.5 font-mono text-[11px] font-bold text-[#172C83]">
                    {planBillingCycleLabel(selectedTicket.planRequest.billingCycle)}
                  </span>
                </div>
                <div className="mt-1 text-[#5F6F86]">
                  Requested Plan:{' '}
                  <span className="font-semibold text-[#172B4D]">
                    {selectedTicket.planRequest.requestedPlanName}
                    {selectedTicket.planRequest.requestedPlanCode
                      ? ` (${selectedTicket.planRequest.requestedPlanCode})`
                      : ''}
                  </span>
                </div>
                {selectedTicket.planRequest.currentPlanName && (
                  <div className="mt-0.5 text-[#5F6F86]">
                    Current Plan:{' '}
                    <span className="font-semibold text-[#172B4D]">
                      {selectedTicket.planRequest.currentPlanName}
                      {selectedTicket.planRequest.currentPlanCode
                        ? ` (${selectedTicket.planRequest.currentPlanCode})`
                        : ''}
                    </span>
                  </div>
                )}
              </div>

              {assignPlanError && (
                <div
                  className="rounded-xl border border-rose-200 bg-rose-50 px-3 py-2 text-xs font-semibold text-rose-700"
                  data-testid="assign-plan-error"
                >
                  {assignPlanError}
                </div>
              )}

              <div className="space-y-1.5">
                <Label htmlFor="ticket-plan-expiry" className="text-xs font-bold text-[#172B4D]">
                  Plan Expiry Date{' '}
                  <span className="font-normal text-[#718096]">
                    (leave blank for default {planBillingCycleLabel(selectedTicket.planRequest.billingCycle).toLowerCase()} cycle)
                  </span>
                </Label>
                <Input
                  id="ticket-plan-expiry"
                  type="date"
                  value={assignPlanExpiry}
                  onChange={(e) => setAssignPlanExpiry(e.target.value)}
                  className="h-9 rounded-xl border-[#DCE6F7] text-xs font-semibold"
                  data-testid="input-assign-plan-expiry"
                />
              </div>

              {selectedTicket.status !== 'resolved' && canReplyTickets && (
                <div className="space-y-1.5">
                  <Label htmlFor="ticket-plan-reply" className="text-xs font-bold text-[#172B4D]">
                    Reply to Clinic <span className="font-normal text-[#718096]">(optional)</span>
                  </Label>
                  <Textarea
                    id="ticket-plan-reply"
                    rows={3}
                    maxLength={4000}
                    value={assignPlanReply}
                    onChange={(e) => setAssignPlanReply(e.target.value)}
                    placeholder="Leave blank to assign plan without posting a reply..."
                    className="resize-none rounded-xl border-[#DCE6F7] text-xs"
                    data-testid="input-assign-plan-reply"
                  />
                </div>
              )}

              {selectedTicket.status !== 'resolved' && canResolveTickets && (
                <label className="flex cursor-pointer items-center gap-2.5 rounded-xl border border-[#DCE6F7] bg-[#F8FAFE] px-3 py-2.5">
                  <Checkbox
                    checked={assignPlanResolve}
                    onCheckedChange={(checked) => setAssignPlanResolve(Boolean(checked))}
                    data-testid="checkbox-assign-plan-resolve"
                  />
                  <span className="text-xs font-semibold text-[#172B4D]">
                    Mark ticket as resolved after assigning plan
                  </span>
                </label>
              )}

              <DialogFooter className="gap-2 sm:gap-2">
                <Button
                  type="button"
                  variant="outline"
                  disabled={assigningPlan}
                  onClick={() => setAssignPlanModalOpen(false)}
                  className="h-9 rounded-xl border-[#DCE6F7] text-xs font-semibold"
                >
                  Cancel
                </Button>
                <Button
                  type="submit"
                  disabled={assigningPlan}
                  data-testid="button-confirm-assign-plan"
                  className="h-9 rounded-xl bg-gradient-to-r from-[#172C83] via-[#315CEB] to-[#087DE5] px-4 text-xs font-bold text-white hover:opacity-95"
                >
                  {assigningPlan ? (
                    <Loader2 className="mr-1.5 h-3.5 w-3.5 animate-spin" />
                  ) : (
                    <Layers className="mr-1.5 h-3.5 w-3.5" />
                  )}
                  {assignPlanResolve && selectedTicket.status !== 'resolved' && canResolveTickets
                    ? selectedTicket.planRequest.requestType === 'plan_switch'
                      ? 'Switch Plan & Resolve'
                      : 'Assign Plan & Resolve'
                    : selectedTicket.planRequest.requestType === 'plan_switch'
                      ? 'Switch Plan'
                      : 'Assign Plan'}
                </Button>
              </DialogFooter>
            </form>
          )}
        </DialogContent>
      </Dialog>
    </div>
  );
}
