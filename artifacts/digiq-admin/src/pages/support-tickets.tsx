import { useCallback, useEffect, useMemo, useState } from 'react';
import {
  Building2,
  CheckCircle2,
  Clock,
  LifeBuoy,
  Loader2,
  MessageSquare,
  MessageSquareReply,
  RefreshCw,
  Search,
  UserRound,
} from 'lucide-react';
import { PageHeader, Panel, StatCard } from '@/components/kit';
import { useAdminPermission } from '@/components/app-shell';
import {
  SupportEmptySelection,
  SupportTicketThread,
  TicketStatusBadge,
} from '@/components/support-ticket-thread';
import { Button } from '@/components/ui/button';
import { Input } from '@/components/ui/input';
import {
  Select,
  SelectContent,
  SelectItem,
  SelectTrigger,
  SelectValue,
} from '@/components/ui/select';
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
};

export default function SupportTicketsPage() {
  const { can } = useAdminPermission();
  const canReplyTickets = can('support_tickets', 'edit');
  const canResolveTickets = can('support_tickets', 'status');
  const [meta, setMeta] = useState<AdminSupportMetaResponse | null>(null);
  const [tickets, setTickets] = useState<SupportTicketItem[]>([]);
  const [summary, setSummary] = useState<AdminTicketSummaryCounts>(EMPTY_SUMMARY);
  const [sourceFilter, setSourceFilter] = useState<'all' | 'patient' | 'clinic'>('all');
  const [statusFilter, setStatusFilter] = useState<'all' | TicketStatus>('all');
  const [categoryFilter, setCategoryFilter] = useState<string>('all');
  const [search, setSearch] = useState('');
  const [loading, setLoading] = useState(true);
  const [refreshing, setRefreshing] = useState(false);
  const [error, setError] = useState<string | null>(null);

  const [selectedTicketId, setSelectedTicketId] = useState<string | null>(null);
  const [selectedTicket, setSelectedTicket] = useState<SupportTicketItem | null>(null);
  const [loadingDetail, setLoadingDetail] = useState(false);
  const [sendingReply, setSendingReply] = useState(false);
  const [resolving, setResolving] = useState(false);

  const loadTickets = useCallback(
    async (silent = false) => {
      if (silent) setRefreshing(true);
      else setLoading(true);
      setError(null);
      try {
        const res = await adminSupportApi.listTickets({
          source: sourceFilter,
          status: statusFilter,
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
    [sourceFilter, statusFilter, categoryFilter, search],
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
    const list =
      sourceFilter === 'patient'
        ? meta.categories.patientToSystem
        : sourceFilter === 'clinic'
          ? meta.categories.clinicToSystem
          : [...meta.categories.patientToSystem, ...meta.categories.clinicToSystem];
    for (const c of list) {
      if (!merged.has(c.key)) merged.set(c.key, c.label);
    }
    return Array.from(merged.entries()).map(([key, label]) => ({ key, label }));
  }, [meta, sourceFilter]);

  async function handleSendReply(message: string) {
    if (!selectedTicket) return;
    setSendingReply(true);
    try {
      const res = await adminSupportApi.replyTicket(selectedTicket.id, message);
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

  return (
    <div className="space-y-6" data-testid="admin-support-tickets-page">
      <PageHeader
        title="Support Tickets"
        description="Manage all system support queries raised by patients, clinics, and clinic groups."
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
          label="Total System Tickets"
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
            {(['all', 'patient', 'clinic'] as const).map((src) => (
              <button
                key={src}
                type="button"
                onClick={() => {
                  setSourceFilter(src);
                  setCategoryFilter('all');
                }}
                data-testid={`filter-admin-source-${src}`}
                className={cn(
                  'rounded-xl px-3.5 py-1.5 text-xs font-bold transition-colors',
                  sourceFilter === src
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
            ))}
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
            System Tickets ({tickets.length})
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
              <p className="mt-3 text-sm font-extrabold text-[#172B4D]">No matching tickets</p>
              <p className="mt-1 text-xs text-[#718096]">
                System support tickets from patients and clinics will appear here.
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
                    onClick={() => setSelectedTicketId(t.id)}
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
              sendingReply={sendingReply}
              resolving={resolving}
              canReply={canReplyTickets}
              canResolve={canResolveTickets}
            />
          ) : (
            <SupportEmptySelection label="Select a patient or clinic system ticket to read the full thread, reply, or mark it resolved." />
          )}
        </Panel>
      </div>
    </div>
  );
}
