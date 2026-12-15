import { useCallback, useEffect, useRef, useState, type FormEvent } from 'react';
import { useQueryClient } from '@tanstack/react-query';
import {
  Headphones,
  Layers,
  LifeBuoy,
  Loader2,
  MessageSquare,
  Plus,
  RefreshCw,
  Search,
  Users,
  X,
} from 'lucide-react';
import { Button } from '@/components/ui/button';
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
import { Tabs, TabsList, TabsTrigger } from '@/components/ui/tabs';
import { Textarea } from '@/components/ui/textarea';
import {
  SupportEmptySelection,
  SupportTicketThread,
  TicketStatusBadge,
  SupportAttachmentPicker,
} from '@/components/support-ticket-thread';
import { formatRelativeTime } from '@/lib/notifications-api';
import {
  clinicSupportApi,
  type ClinicSupportMetaResponse,
  type SupportTicketItem,
  type TicketStatus,
  type TicketSummaryCounts,
} from '@/lib/support-api';
import { cn } from '@/lib/utils';

import { useToast } from '@/hooks/use-toast';

export interface SupportTicketPrefill {
  key: string;
  categoryKey?: string;
  subject: string;
  description: string;
  requestedPlanId?: string | null;
  requestedPlanName?: string | null;
  planRequestType?: 'plan_switch' | 'plan_enquiry';
}

interface ClinicSupportViewProps {
  clinicName: string;
  branchName?: string | null;
  initialTicketPrefill?: SupportTicketPrefill | null;
  onConsumeTicketPrefill?: () => void;
}

const EMPTY_SUMMARY: TicketSummaryCounts = { total: 0, open: 0, replied: 0, resolved: 0 };

export function ClinicSupportView({
  clinicName,
  branchName,
  initialTicketPrefill = null,
  onConsumeTicketPrefill,
}: ClinicSupportViewProps) {
  const queryClient = useQueryClient();
  const { toast } = useToast();
  const [activeSubTab, setActiveSubTab] = useState<'patient' | 'system'>('patient');
  const [meta, setMeta] = useState<ClinicSupportMetaResponse | null>(null);
  const [loadingMeta, setLoadingMeta] = useState(true);

  const [patientTickets, setPatientTickets] = useState<SupportTicketItem[]>([]);
  const [patientSummary, setPatientSummary] = useState<TicketSummaryCounts>(EMPTY_SUMMARY);
  const [systemTickets, setSystemTickets] = useState<SupportTicketItem[]>([]);
  const [systemSummary, setSystemSummary] = useState<TicketSummaryCounts>(EMPTY_SUMMARY);

  const [statusFilter, setStatusFilter] = useState<'all' | TicketStatus>('all');
  const [search, setSearch] = useState('');
  const [loading, setLoading] = useState(true);
  const [refreshing, setRefreshing] = useState(false);
  const [error, setError] = useState<string | null>(null);

  const [selectedTicketId, setSelectedTicketId] = useState<string | null>(null);
  const [selectedTicket, setSelectedTicket] = useState<SupportTicketItem | null>(null);
  const [loadingDetail, setLoadingDetail] = useState(false);
  const [sendingReply, setSendingReply] = useState(false);
  const [resolving, setResolving] = useState(false);
  const [reopening, setReopening] = useState(false);

  // Raise System Ticket Dialog
  const [createOpen, setCreateOpen] = useState(false);
  const [categoryKey, setCategoryKey] = useState('');
  const [subject, setSubject] = useState('');
  const [description, setDescription] = useState('');
  const [createFiles, setCreateFiles] = useState<File[]>([]);
  const [createFilesError, setCreateFilesError] = useState<string | null>(null);
  const [requestedPlanId, setRequestedPlanId] = useState<string | null>(null);
  const [requestedPlanName, setRequestedPlanName] = useState<string | null>(null);
  const [planRequestType, setPlanRequestType] = useState<'plan_switch' | 'plan_enquiry' | undefined>(
    undefined,
  );
  const [formError, setFormError] = useState<string | null>(null);
  const [submitting, setSubmitting] = useState(false);
  const lastAppliedPrefillKeyRef = useRef<string | null>(null);

  const loadData = useCallback(
    async (silent = false) => {
      if (silent) setRefreshing(true);
      else setLoading(true);
      setError(null);
      try {
        const [pRes, sRes] = await Promise.all([
          clinicSupportApi.listPatientTickets({
            status: activeSubTab === 'patient' ? statusFilter : 'all',
            search: activeSubTab === 'patient' ? search : undefined,
          }),
          clinicSupportApi.listSystemTickets({
            status: activeSubTab === 'system' ? statusFilter : 'all',
            search: activeSubTab === 'system' ? search : undefined,
          }),
        ]);
        setPatientTickets(pRes.tickets);
        setPatientSummary(pRes.summary);
        setSystemTickets(sRes.tickets);
        setSystemSummary(sRes.summary);
        if (typeof sRes.summary.unreadAdminReplies === 'number') {
          queryClient.setQueryData(['support', 'clinic', 'unread-count'], {
            unreadCount: sRes.summary.unreadAdminReplies,
          });
        }
      } catch (err: any) {
        setError(err?.message || 'Unable to load support tickets.');
      } finally {
        setLoading(false);
        setRefreshing(false);
      }
    },
    [activeSubTab, statusFilter, search, queryClient],
  );

  const loadDetail = useCallback(
    async (id: string) => {
      setLoadingDetail(true);
      try {
        const res = await clinicSupportApi.getTicket(id);
        setSelectedTicket(res.ticket);
        if (res.ticket.requesterType === 'clinic' && res.ticket.targetType === 'system') {
          setSystemTickets((prev) =>
            prev.map((item) =>
              item.id === id ? { ...item, unreadAdminReplyCount: 0 } : item,
            ),
          );
          clinicSupportApi
            .getUnreadCount()
            .then(({ unreadCount }) => {
              setSystemSummary((prev) => ({ ...prev, unreadAdminReplies: unreadCount }));
              queryClient.setQueryData(['support', 'clinic', 'unread-count'], { unreadCount });
            })
            .catch(() => {
              queryClient.invalidateQueries({ queryKey: ['support', 'clinic', 'unread-count'] });
            });
        }
      } catch {
        setSelectedTicket(null);
      } finally {
        setLoadingDetail(false);
      }
    },
    [queryClient],
  );

  useEffect(() => {
    clinicSupportApi
      .getMeta()
      .then((res) => {
        setMeta(res);
        if (res.categories.clinicToSystem.length > 0) {
          setCategoryKey((prev) => {
            if (prev && res.categories.clinicToSystem.some((c) => c.key === prev)) {
              return prev;
            }
            return res.categories.clinicToSystem[0].key;
          });
        }
      })
      .catch(() => {})
      .finally(() => setLoadingMeta(false));
  }, []);

  useEffect(() => {
    if (!initialTicketPrefill) return;
    if (lastAppliedPrefillKeyRef.current === initialTicketPrefill.key) return;
    lastAppliedPrefillKeyRef.current = initialTicketPrefill.key;

    setActiveSubTab('system');
    if (initialTicketPrefill.categoryKey) {
      const availableCategories = meta?.categories.clinicToSystem ?? [];
      if (
        availableCategories.length === 0 ||
        availableCategories.some((c) => c.key === initialTicketPrefill.categoryKey)
      ) {
        setCategoryKey(initialTicketPrefill.categoryKey);
      }
    }
    setSubject(initialTicketPrefill.subject);
    setDescription(initialTicketPrefill.description);
    setRequestedPlanId(initialTicketPrefill.requestedPlanId ?? null);
    setRequestedPlanName(initialTicketPrefill.requestedPlanName ?? null);
    setPlanRequestType(initialTicketPrefill.planRequestType);
    setFormError(null);
    setCreateOpen(true);
    onConsumeTicketPrefill?.();
  }, [initialTicketPrefill, meta, onConsumeTicketPrefill]);

  useEffect(() => {
    loadData();
  }, [loadData]);

  useEffect(() => {
    if (selectedTicketId) {
      loadDetail(selectedTicketId);
    } else {
      setSelectedTicket(null);
    }
  }, [selectedTicketId, loadDetail]);

  const currentList = activeSubTab === 'patient' ? patientTickets : systemTickets;
  const currentSummary = activeSubTab === 'patient' ? patientSummary : systemSummary;
  const systemCategories = meta?.categories.clinicToSystem ?? [];
  const effectiveCategoryKey = categoryKey || (systemCategories[0]?.key ?? '');
  const selectedCategoryLabel =
    systemCategories.find((c) => c.key === effectiveCategoryKey)?.label ?? '';

  async function handleCreateSystemTicket(e: FormEvent) {
    e.preventDefault();
    setFormError(null);
    if (!effectiveCategoryKey) {
      setFormError('Please choose a category.');
      return;
    }
    setSubmitting(true);
    try {
      const res = await clinicSupportApi.createSystemTicket(
        {
          categoryKey: effectiveCategoryKey,
          subject: subject.trim(),
          description: description.trim(),
          ...(requestedPlanId ? { requestedPlanId, planRequestType } : {}),
        },
        createFiles,
      );
      setCreateOpen(false);
      setSubject('');
      setDescription('');
      setCreateFiles([]);
      setCreateFilesError(null);
      setRequestedPlanId(null);
      setRequestedPlanName(null);
      setPlanRequestType(undefined);
      setActiveSubTab('system');
      await loadData(true);
      setSelectedTicketId(res.ticket.id);
      setSelectedTicket(res.ticket);
    } catch (err: any) {
      setFormError(err?.message || 'Could not submit ticket.');
    } finally {
      setSubmitting(false);
    }
  }

  async function handleSendReply(message: string, files: File[]) {
    if (!selectedTicket) return;
    setSendingReply(true);
    try {
      const res = await clinicSupportApi.replyTicket(selectedTicket.id, message, files);
      setSelectedTicket(res.ticket);
      await loadData(true);
      queryClient.invalidateQueries({ queryKey: ['support', 'clinic', 'unread-count'] });
    } finally {
      setSendingReply(false);
    }
  }

  async function handleResolve() {
    if (!selectedTicket) return;
    setResolving(true);
    try {
      const res = await clinicSupportApi.resolveTicket(selectedTicket.id);
      setSelectedTicket(res.ticket);
      await loadData(true);
      queryClient.invalidateQueries({ queryKey: ['support', 'clinic', 'unread-count'] });
    } finally {
      setResolving(false);
    }
  }

  async function handleReopen() {
    if (!selectedTicket) return;
    setReopening(true);
    try {
      const res = await clinicSupportApi.reopenTicket(selectedTicket.id);
      setSelectedTicket(res.ticket);
      await loadData(true);
      queryClient.invalidateQueries({ queryKey: ['support', 'clinic', 'unread-count'] });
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

  return (
    <div className="space-y-5" data-testid="clinic-support-view">
      {/* Header Banner */}
      <div className="portal-glass-panel flex flex-col gap-3 rounded-2xl p-5 sm:flex-row sm:items-center sm:justify-between">
        <div>
          <div className="flex items-center gap-2">
            <LifeBuoy className="h-5 w-5 text-[#172C83]" />
            <h1 className="text-lg font-extrabold text-[#172B4D]">Support Tickets</h1>
          </div>
          <p className="mt-1 text-xs text-[#5F6F86]">
            {branchName
              ? `Showing patient queries and DigiQ System Support tickets scoped to ${branchName} (${clinicName}).`
              : `Respond to incoming patient queries for ${clinicName} or raise system support tickets to DigiQ Super Admin.`}
          </p>
        </div>

        <div className="flex flex-wrap items-center gap-2">
          <Button
            type="button"
            variant="outline"
            size="sm"
            disabled={refreshing}
            onClick={() => loadData(true)}
            className="h-9 rounded-xl border-white/85 bg-white/75 text-xs font-semibold text-[#4A5975] hover:bg-white"
          >
            <RefreshCw className={cn('mr-1.5 h-3.5 w-3.5', refreshing && 'animate-spin')} />
            Refresh
          </Button>
          <Button
            type="button"
            size="sm"
            onClick={() => {
              setSubject('');
              setDescription('');
              setRequestedPlanId(null);
              setRequestedPlanName(null);
              setPlanRequestType(undefined);
              setFormError(null);
              setCreateFiles([]);
              setCreateFilesError(null);
              setCreateOpen(true);
            }}
            data-testid="button-clinic-new-system-ticket"
            className="h-9 rounded-xl bg-gradient-to-r from-[#172C83] via-[#315CEB] to-[#087DE5] px-4 text-xs font-bold text-white hover:opacity-95"
          >
            <Plus className="mr-1.5 h-3.5 w-3.5" />
            Raise System Ticket
          </Button>
        </div>
      </div>

      {/* Sub-tabs: Patient Queries vs System Support */}
      <div className="flex flex-col gap-3 sm:flex-row sm:items-center sm:justify-between">
        <Tabs
          value={activeSubTab}
          onValueChange={(v) => {
            setActiveSubTab(v as 'patient' | 'system');
            setSelectedTicketId(null);
          }}
          className="w-full sm:w-auto"
        >
          <TabsList className="portal-glass-pill grid h-auto w-full grid-cols-2 rounded-xl p-1 sm:inline-flex sm:w-auto">
            <TabsTrigger
              value="patient"
              data-testid="tab-clinic-patient-queries"
              className="rounded-lg px-2 py-1.5 text-xs font-bold data-[state=active]:bg-gradient-to-r data-[state=active]:from-[#172C83] data-[state=active]:to-[#087DE5] data-[state=active]:text-white sm:px-3"
            >
              <Users className="mr-1.5 h-3.5 w-3.5 shrink-0" />
              <span className="truncate">Patient Queries</span>
              <span className="ml-1.5 shrink-0 rounded-full bg-black/10 px-1.5 py-0.5 text-[10px]">
                {patientSummary.total}
              </span>
            </TabsTrigger>
            <TabsTrigger
              value="system"
              data-testid="tab-clinic-system-support"
              className="rounded-lg px-2 py-1.5 text-xs font-bold data-[state=active]:bg-gradient-to-r data-[state=active]:from-[#172C83] data-[state=active]:to-[#087DE5] data-[state=active]:text-white sm:px-3"
            >
              <Headphones className="mr-1.5 h-3.5 w-3.5 shrink-0" />
              <span className="truncate">System Support</span>
              <span className="ml-1.5 shrink-0 rounded-full bg-black/10 px-1.5 py-0.5 text-[10px]">
                {systemSummary.total}
              </span>
              {(systemSummary.unreadAdminReplies ?? 0) > 0 && (
                <span
                  data-testid="badge-clinic-system-support-unread"
                  title={`${systemSummary.unreadAdminReplies} unread admin ${systemSummary.unreadAdminReplies === 1 ? 'reply' : 'replies'}`}
                  className="ml-1.5 inline-flex min-w-[18px] shrink-0 items-center justify-center rounded-full bg-rose-500 px-1.5 py-0.5 text-[10px] font-extrabold text-white tabular-nums shadow-xs"
                >
                  {systemSummary.unreadAdminReplies}
                </span>
              )}
            </TabsTrigger>
          </TabsList>
        </Tabs>

        {/* Status filter + Search */}
        <div className="flex w-full flex-col gap-2 sm:w-auto sm:flex-row sm:items-center">
          <div className="relative w-full sm:w-56">
            <Search className="pointer-events-none absolute left-2.5 top-2.5 h-3.5 w-3.5 text-[#8A9BB5]" />
            <Input
              value={search}
              onChange={(e) => setSearch(e.target.value)}
              placeholder="Search tickets..."
              className="portal-glass-input h-9 w-full rounded-xl pl-8 text-xs"
            />
          </div>
          <Select
            value={statusFilter}
            onValueChange={(v) => setStatusFilter(v as 'all' | TicketStatus)}
          >
            <SelectTrigger className="portal-glass-input h-9 w-full rounded-xl text-xs font-semibold sm:w-36">
              <SelectValue />
            </SelectTrigger>
            <SelectContent>
              <SelectItem value="all">All ({currentSummary.total})</SelectItem>
              <SelectItem value="open">Open ({currentSummary.open})</SelectItem>
              <SelectItem value="replied">Replied ({currentSummary.replied})</SelectItem>
              <SelectItem value="resolved">Resolved ({currentSummary.resolved})</SelectItem>
            </SelectContent>
          </Select>
        </div>
      </div>

      {error && (
        <div className="rounded-xl border border-rose-200 bg-rose-50/90 px-4 py-3 text-xs font-semibold text-rose-700 backdrop-blur-sm">
          {error}
        </div>
      )}

      {/* Split Master-Detail */}
      <div className="grid gap-4 lg:grid-cols-12">
        <div className="portal-glass-panel overflow-hidden rounded-2xl lg:col-span-5">
          <div className="border-b border-white/70 bg-white/45 px-4 py-3 text-xs font-extrabold uppercase tracking-wider text-[#5F6F86]">
            {activeSubTab === 'patient'
              ? `Incoming Patient Queries (${currentList.length})`
              : `Your System Tickets (${currentList.length})`}
          </div>
          {loading ? (
            <div className="flex items-center justify-center gap-2 py-14 text-xs text-[#718096]">
              <Loader2 className="h-4 w-4 animate-spin text-[#315CEB]" />
              Loading tickets...
            </div>
          ) : currentList.length === 0 ? (
            <div className="p-8 text-center" data-testid="empty-clinic-tickets">
              <div className="mx-auto grid h-11 w-11 place-items-center rounded-2xl bg-[#F4F7FC] text-[#8A9BB5]">
                <LifeBuoy className="h-5 w-5" />
              </div>
              <p className="mt-3 text-sm font-extrabold text-[#172B4D]">
                {activeSubTab === 'patient'
                  ? 'No patient queries found'
                  : 'No system support tickets yet'}
              </p>
              <p className="mt-1 text-xs text-[#718096]">
                {activeSubTab === 'patient'
                  ? 'When patients submit support queries to your clinic, they will appear here.'
                  : 'Need assistance from DigiQ Super Admin? Click Raise System Ticket above.'}
              </p>
            </div>
          ) : (
            <div className="max-h-[560px] divide-y divide-[#EEF2FA] overflow-y-auto">
              {currentList.map((t) => {
                const isSelected = selectedTicketId === t.id;
                const unreadAdminCount =
                  activeSubTab === 'system' ? (t.unreadAdminReplyCount ?? 0) : 0;
                const hasUnread = unreadAdminCount > 0;
                return (
                  <button
                    key={t.id}
                    type="button"
                    onClick={() => setSelectedTicketId(t.id)}
                    data-testid={`clinic-ticket-row-${t.id}`}
                    className={cn(
                      'w-full px-4 py-3.5 text-left transition-colors',
                      isSelected
                        ? 'bg-[#EAF3FF]/70'
                        : hasUnread
                          ? 'bg-rose-50/45 hover:bg-rose-50/75'
                          : 'hover:bg-[#F8FAFE]',
                    )}
                  >
                    <div className="flex items-center justify-between gap-2">
                      <div className="flex items-center gap-2">
                        {hasUnread && (
                          <span
                            className="h-2 w-2 shrink-0 rounded-full bg-rose-500"
                            aria-hidden="true"
                          />
                        )}
                        <span className="font-mono text-[11px] font-extrabold text-[#172C83]">
                          {t.ticketNumber}
                        </span>
                      </div>
                      <div className="flex items-center gap-1.5">
                        {hasUnread && (
                          <span
                            data-testid={`clinic-ticket-unread-badge-${t.id}`}
                            className="inline-flex items-center rounded-full bg-rose-500 px-1.5 py-0.5 text-[10px] font-extrabold text-white tabular-nums"
                          >
                            {unreadAdminCount} new
                          </span>
                        )}
                        <TicketStatusBadge status={t.status} />
                      </div>
                    </div>
                    <p className="mt-1.5 line-clamp-1 text-sm font-bold text-[#172B4D]">
                      {t.subject}
                    </p>
                    <div className="mt-1 flex flex-wrap items-center gap-1.5 text-[11px] text-[#5F6F86]">
                      <span className="font-semibold text-[#172B4D]">
                        {activeSubTab === 'patient' ? t.requester.name : t.categoryLabel}
                      </span>
                      {activeSubTab === 'patient' && (
                        <>
                          <span>·</span>
                          <span>{t.categoryLabel}</span>
                        </>
                      )}
                      {t.target.branchName && activeSubTab === 'patient' && (
                        <span className="rounded bg-[#F1F5FD] px-1.5 py-0.5 text-[10px] font-semibold text-[#172C83]">
                          {t.target.branchName}
                        </span>
                      )}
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
        </div>

        <div className="portal-glass-panel min-h-[280px] overflow-hidden rounded-2xl lg:col-span-7 lg:min-h-[500px]">
          {loadingDetail ? (
            <div className="flex h-full min-h-[220px] items-center justify-center gap-2 text-xs text-[#718096] lg:min-h-[360px]">
              <Loader2 className="h-4 w-4 animate-spin text-[#315CEB]" />
              Loading conversation...
            </div>
          ) : selectedTicket ? (
            <SupportTicketThread
              ticket={selectedTicket}
              viewerRole="clinic"
              onSendReply={handleSendReply}
              onResolve={handleResolve}
              onReopen={handleReopen}
              sendingReply={sendingReply}
              resolving={resolving}
              reopening={reopening}
            />
          ) : (
            <SupportEmptySelection />
          )}
        </div>
      </div>

      {/* Raise System Ticket Dialog */}
      <Dialog open={createOpen} onOpenChange={setCreateOpen}>
        <DialogContent className="max-h-[90vh] overflow-y-auto rounded-2xl sm:max-w-lg">
          <DialogHeader>
            <DialogTitle className="text-lg font-extrabold text-[#172B4D]">
              Raise System Support Ticket
            </DialogTitle>
            <DialogDescription className="text-xs text-[#5F6F86]">
              Send a support request directly to DigiQ Super Admin.
            </DialogDescription>
          </DialogHeader>

          {loadingMeta ? (
            <div className="flex items-center justify-center gap-2 py-10 text-xs text-[#5F6F86]">
              <Loader2 className="h-4 w-4 animate-spin text-[#087DE5]" />
              Loading support categories...
            </div>
          ) : (
            <form onSubmit={handleCreateSystemTicket} className="space-y-4">
              {requestedPlanId && (
                <div
                  data-testid="clinic-ticket-linked-plan-badge"
                  className="flex items-center justify-between gap-2 rounded-xl border border-[#C7DBFA] bg-[#EAF3FF]/70 px-3 py-2 text-xs text-[#172C83]"
                >
                  <div className="flex min-w-0 items-center gap-2">
                    <Layers className="h-3.5 w-3.5 shrink-0 text-[#315CEB]" />
                    <span className="truncate font-semibold">
                      {planRequestType === 'plan_switch' ? 'Requested Plan Switch:' : 'Requested Plan:'}{' '}
                      <span className="font-extrabold">
                        {requestedPlanName || 'Selected Plan'}
                      </span>
                    </span>
                  </div>
                  <button
                    type="button"
                    onClick={() => {
                      setRequestedPlanId(null);
                      setRequestedPlanName(null);
                      setPlanRequestType(undefined);
                    }}
                    aria-label="Remove linked plan"
                    className="rounded-md p-0.5 text-[#5F6F86] transition-colors hover:bg-white/70 hover:text-[#172B4D]"
                  >
                    <X className="h-3.5 w-3.5" />
                  </button>
                </div>
              )}

              <div className="space-y-1.5">
                <Label className="text-xs font-bold text-[#172B4D]">Category *</Label>
                {systemCategories.length > 0 ? (
                  <Select value={effectiveCategoryKey} onValueChange={setCategoryKey}>
                    <SelectTrigger className="rounded-xl" data-testid="select-clinic-ticket-category">
                      <SelectValue placeholder="Choose a category">
                        {selectedCategoryLabel}
                      </SelectValue>
                    </SelectTrigger>
                    <SelectContent>
                      {systemCategories.map((c) => (
                        <SelectItem key={c.key} value={c.key}>
                          {c.label}
                        </SelectItem>
                      ))}
                    </SelectContent>
                  </Select>
                ) : (
                  <div className="rounded-xl border border-amber-200 bg-amber-50 px-3 py-2 text-xs text-amber-800">
                    Support categories could not be loaded. Please refresh and try again.
                  </div>
                )}
              </div>

            <div className="space-y-1.5">
              <Label className="text-xs font-bold text-[#172B4D]">Subject *</Label>
              <Input
                value={subject}
                onChange={(e) => setSubject(e.target.value)}
                placeholder="Brief summary of the issue"
                maxLength={200}
                required
                className="rounded-xl"
                data-testid="input-clinic-ticket-subject"
              />
            </div>

            <div className="space-y-1.5">
              <Label className="text-xs font-bold text-[#172B4D]">Description *</Label>
              <Textarea
                value={description}
                onChange={(e) => setDescription(e.target.value)}
                placeholder="Describe what you need help with..."
                rows={4}
                maxLength={4000}
                required
                className="rounded-xl"
                data-testid="input-clinic-ticket-description"
              />
            </div>

            <div className="space-y-1.5">
              <Label className="text-xs font-bold text-[#172B4D]">Attachments (optional)</Label>
              <SupportAttachmentPicker
                files={createFiles}
                onChange={setCreateFiles}
                error={createFilesError}
                onErrorChange={setCreateFilesError}
                disabled={submitting}
                testIdPrefix="clinic-ticket-attachment"
              />
            </div>

            {formError && (
              <div className="rounded-xl border border-rose-200 bg-rose-50 px-3 py-2 text-xs font-semibold text-rose-700">
                {formError}
              </div>
            )}

            <DialogFooter>
              <Button
                type="button"
                variant="outline"
                onClick={() => setCreateOpen(false)}
                className="rounded-xl"
              >
                Cancel
              </Button>
              <Button
                type="submit"
                disabled={submitting || systemCategories.length === 0}
                data-testid="button-submit-clinic-ticket"
                className="rounded-xl bg-gradient-to-r from-[#172C83] via-[#315CEB] to-[#087DE5] font-bold text-white"
              >
                {submitting && <Loader2 className="mr-1.5 h-3.5 w-3.5 animate-spin" />}
                Submit Ticket
              </Button>
            </DialogFooter>
          </form>
          )}
        </DialogContent>
      </Dialog>
    </div>
  );
}
