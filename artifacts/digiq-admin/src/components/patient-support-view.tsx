import { useCallback, useEffect, useMemo, useState, type FormEvent } from 'react';
import { formatDoctorName } from '@/lib/doctor-name';
import {
  Building2,
  Headphones,
  LifeBuoy,
  Loader2,
  MessageSquare,
  Plus,
  RefreshCw,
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
import { Textarea } from '@/components/ui/textarea';
import {
  SupportEmptySelection,
  SupportTicketThread,
  TicketStatusBadge,
  SupportAttachmentPicker,
} from '@/components/support-ticket-thread';
import { useToast } from '@/hooks/use-toast';
import { formatRelativeTime } from '@/lib/notifications-api';
import type { QueueBookingItem } from '@/lib/patient-api';
import {
  patientSupportApi,
  type PatientSupportMetaResponse,
  type SupportTicketItem,
  type TicketStatus,
  type TicketSummaryCounts,
  type TicketTargetType,
} from '@/lib/support-api';
import { cn } from '@/lib/utils';

interface PatientSupportViewProps {
  bookings: QueueBookingItem[];
  initialTicketId?: string | null;
  onSummaryChange?: (summary: TicketSummaryCounts) => void;
}

const EMPTY_SUMMARY: TicketSummaryCounts = { total: 0, open: 0, replied: 0, resolved: 0 };

export function PatientSupportView({
  bookings,
  initialTicketId = null,
  onSummaryChange,
}: PatientSupportViewProps) {
  const { toast } = useToast();
  const [meta, setMeta] = useState<PatientSupportMetaResponse | null>(null);
  const [loadingMeta, setLoadingMeta] = useState(true);
  const [tickets, setTickets] = useState<SupportTicketItem[]>([]);
  const [summary, setSummary] = useState<TicketSummaryCounts>(EMPTY_SUMMARY);
  const [targetFilter, setTargetFilter] = useState<'all' | 'clinic' | 'system'>('all');
  const [statusFilter, setStatusFilter] = useState<'all' | TicketStatus>('all');
  const [loading, setLoading] = useState(true);
  const [refreshing, setRefreshing] = useState(false);
  const [error, setError] = useState<string | null>(null);

  const [selectedTicketId, setSelectedTicketId] = useState<string | null>(initialTicketId);
  const [selectedTicket, setSelectedTicket] = useState<SupportTicketItem | null>(null);
  const [loadingDetail, setLoadingDetail] = useState(false);
  const [sendingReply, setSendingReply] = useState(false);
  const [resolving, setResolving] = useState(false);
  const [reopening, setReopening] = useState(false);

  // Create Ticket Dialog State
  const [createOpen, setCreateOpen] = useState(false);
  const [targetType, setTargetType] = useState<TicketTargetType>('clinic');
  const [clinicId, setClinicId] = useState<string>('');
  const [branchId, setBranchId] = useState<string>('none');
  const [bookingId, setBookingId] = useState<string>('none');
  const [categoryKey, setCategoryKey] = useState<string>('');
  const [subject, setSubject] = useState('');
  const [description, setDescription] = useState('');
  const [createFiles, setCreateFiles] = useState<File[]>([]);
  const [createFilesError, setCreateFilesError] = useState<string | null>(null);
  const [formError, setFormError] = useState<string | null>(null);
  const [submitting, setSubmitting] = useState(false);

  const loadTickets = useCallback(
    async (silent = false) => {
      if (silent) setRefreshing(true);
      else setLoading(true);
      setError(null);
      try {
        const res = await patientSupportApi.listTickets({
          targetType: targetFilter,
          status: statusFilter,
        });
        setTickets(res.tickets);
        setSummary(res.summary);
        onSummaryChange?.(res.summary);
      } catch (err: any) {
        setError(err?.message || 'Unable to load support tickets.');
      } finally {
        setLoading(false);
        setRefreshing(false);
      }
    },
    [targetFilter, statusFilter, onSummaryChange],
  );

  const loadTicketDetail = useCallback(async (id: string) => {
    setLoadingDetail(true);
    try {
      const res = await patientSupportApi.getTicket(id);
      setSelectedTicket(res.ticket);
    } catch {
      setSelectedTicket(null);
    } finally {
      setLoadingDetail(false);
    }
  }, []);

  useEffect(() => {
    patientSupportApi
      .getMeta()
      .then((res) => {
        setMeta(res);
        if (res.clinics.length > 0) {
          setClinicId((prev) => prev || res.clinics[0].id);
        }
        if (res.categories.clinic.length > 0) {
          setCategoryKey((prev) => prev || res.categories.clinic[0].key);
        }
      })
      .catch(() => {})
      .finally(() => setLoadingMeta(false));
  }, []);

  useEffect(() => {
    loadTickets();
  }, [loadTickets]);

  useEffect(() => {
    if (initialTicketId) {
      setSelectedTicketId(initialTicketId);
    }
  }, [initialTicketId]);

  useEffect(() => {
    if (selectedTicketId) {
      loadTicketDetail(selectedTicketId);
    } else {
      setSelectedTicket(null);
    }
  }, [selectedTicketId, loadTicketDetail]);

  const availableClinics = meta?.clinics ?? [];

  const activeCategories = useMemo(() => {
    if (!meta) return [];
    return targetType === 'clinic' ? meta.categories.clinic : meta.categories.system;
  }, [meta, targetType]);

  const effectiveClinicId =
    clinicId && availableClinics.some((c) => c.id === clinicId)
      ? clinicId
      : (availableClinics[0]?.id ?? '');

  const effectiveCategoryKey =
    categoryKey && activeCategories.some((c) => c.key === categoryKey)
      ? categoryKey
      : (activeCategories[0]?.key ?? '');

  const selectedClinicObj = useMemo(
    () => availableClinics.find((c) => c.id === effectiveClinicId) ?? null,
    [availableClinics, effectiveClinicId],
  );

  const selectedClinicLabel = selectedClinicObj
    ? `${selectedClinicObj.clinicName}${selectedClinicObj.hasVisited ? ' (Visited)' : ''}`
    : '';

  const selectedCategoryLabel =
    activeCategories.find((c) => c.key === effectiveCategoryKey)?.label ?? '';

  function handleTargetTypeSwitch(next: TicketTargetType) {
    setTargetType(next);
    const cats = next === 'clinic' ? meta?.categories.clinic : meta?.categories.system;
    setCategoryKey(cats?.[0]?.key ?? '');
    if (next === 'system') {
      setBranchId('none');
    }
  }

  function openCreateDialog() {
    setFormError(null);
    setSubject('');
    setDescription('');
    setCreateFiles([]);
    setCreateFilesError(null);
    setBookingId('none');
    if (meta) {
      const cats = targetType === 'clinic' ? meta.categories.clinic : meta.categories.system;
      if (!categoryKey || !cats.some((c) => c.key === categoryKey)) {
        setCategoryKey(cats[0]?.key ?? '');
      }
      if (targetType === 'clinic' && !clinicId && meta.clinics.length > 0) {
        setClinicId(meta.clinics[0].id);
      }
    }
    setCreateOpen(true);
  }

  async function handleCreateSubmit(e: FormEvent) {
    e.preventDefault();
    setFormError(null);
    if (targetType === 'clinic' && !effectiveClinicId) {
      setFormError('Please select a clinic.');
      return;
    }
    if (!effectiveCategoryKey) {
      setFormError('Please select a category.');
      return;
    }
    setSubmitting(true);
    try {
      const res = await patientSupportApi.createTicket(
        {
          targetType,
          categoryKey: effectiveCategoryKey,
          subject: subject.trim(),
          description: description.trim(),
          clinicId: targetType === 'clinic' ? effectiveClinicId : null,
          branchId: targetType === 'clinic' && branchId !== 'none' ? branchId : null,
          bookingId: bookingId !== 'none' ? bookingId : null,
        },
        createFiles,
      );
      setCreateOpen(false);
      setCreateFiles([]);
      setCreateFilesError(null);
      await loadTickets(true);
      setSelectedTicketId(res.ticket.id);
      setSelectedTicket(res.ticket);
    } catch (err: any) {
      setFormError(err?.message || 'Could not submit your support query.');
    } finally {
      setSubmitting(false);
    }
  }

  async function handleSendReply(message: string, files: File[]) {
    if (!selectedTicket) return;
    setSendingReply(true);
    try {
      const res = await patientSupportApi.replyTicket(selectedTicket.id, message, files);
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
      const res = await patientSupportApi.resolveTicket(selectedTicket.id);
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
      const res = await patientSupportApi.reopenTicket(selectedTicket.id);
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

  return (
    <section className="space-y-5" data-testid="patient-support-view">
      {/* Header & Quick Actions */}
      <div className="portal-glass-panel flex flex-col gap-3 rounded-2xl p-5 sm:flex-row sm:items-center sm:justify-between">
        <div>
          <div className="flex items-center gap-2">
            <LifeBuoy className="h-5 w-5 text-[#087DE5]" />
            <h2 className="text-base font-extrabold text-[#172B4D]">Support & Queries</h2>
          </div>
          <p className="mt-1 text-xs text-[#5F6F86]">
            Raise a query directly to a clinic or to DigiQ System Support, track replies, and mark issues resolved.
          </p>
        </div>
        <div className="flex flex-wrap items-center gap-2">
          <Button
            type="button"
            variant="outline"
            size="sm"
            disabled={refreshing}
            onClick={() => loadTickets(true)}
            className="h-9 rounded-xl border-white/85 bg-white/75 text-xs font-semibold text-[#172C83] hover:bg-white"
          >
            <RefreshCw className={cn('mr-1.5 h-3.5 w-3.5', refreshing && 'animate-spin')} />
            Refresh
          </Button>
          <Button
            type="button"
            size="sm"
            onClick={openCreateDialog}
            data-testid="button-patient-new-ticket"
            className="h-9 rounded-xl bg-gradient-to-r from-[#087DE5] to-[#12BFD0] px-4 text-xs font-bold text-white hover:opacity-95"
          >
            <Plus className="mr-1.5 h-3.5 w-3.5" />
            Raise Support Ticket
          </Button>
        </div>
      </div>

      {/* Filters */}
      <div className="flex flex-wrap items-center justify-between gap-3">
        <div className="portal-glass-pill flex flex-wrap items-center gap-1.5 rounded-xl p-1">
          {(['all', 'clinic', 'system'] as const).map((t) => (
            <button
              key={t}
              type="button"
              onClick={() => setTargetFilter(t)}
              data-testid={`filter-patient-target-${t}`}
              className={cn(
                'rounded-lg px-3 py-1.5 text-xs font-bold transition-colors',
                targetFilter === t
                  ? 'bg-gradient-to-r from-[#087DE5] to-[#12BFD0] text-white'
                  : 'text-[#5F6F86] hover:bg-white/70',
              )}
            >
              {t === 'all' ? 'All Queries' : t === 'clinic' ? 'To Clinics' : 'To DigiQ System'}
            </button>
          ))}
        </div>

        <div className="flex flex-wrap items-center gap-1.5">
          {(['all', 'open', 'replied', 'resolved'] as const).map((st) => (
            <button
              key={st}
              type="button"
              onClick={() => setStatusFilter(st)}
              data-testid={`filter-patient-status-${st}`}
              className={cn(
                'rounded-lg border px-2.5 py-1 text-xs font-semibold transition-colors',
                statusFilter === st
                  ? 'border-[#087DE5] bg-[#E8F8FB] text-[#0A6C7A]'
                  : 'border-white/85 bg-white/70 text-[#5F6F86] hover:bg-white',
              )}
            >
              {st === 'all'
                ? `All (${summary.total})`
                : st === 'open'
                  ? `Open (${summary.open})`
                  : st === 'replied'
                    ? `Replied (${summary.replied})`
                    : `Resolved (${summary.resolved})`}
            </button>
          ))}
        </div>
      </div>

      {error && (
        <div className="rounded-xl border border-rose-200 bg-rose-50/90 px-4 py-3 text-xs font-semibold text-rose-700 backdrop-blur-sm">
          {error}
        </div>
      )}

      {/* Split Master-Detail Layout */}
      <div className="grid gap-4 lg:grid-cols-12">
        {/* Ticket List */}
        <div className="portal-glass-panel overflow-hidden rounded-2xl lg:col-span-5">
          <div className="border-b border-white/75 bg-white/45 px-4 py-3 text-xs font-extrabold uppercase tracking-wider text-[#5F6F86]">
            Your Tickets ({tickets.length})
          </div>
          {loading ? (
            <div className="flex items-center justify-center gap-2 py-14 text-xs text-[#718096]">
              <Loader2 className="h-4 w-4 animate-spin text-[#087DE5]" />
              Loading tickets...
            </div>
          ) : tickets.length === 0 ? (
            <div className="p-8 text-center" data-testid="empty-patient-tickets">
              <div className="mx-auto grid h-11 w-11 place-items-center rounded-2xl bg-[#F4F7FC] text-[#8A9BB5]">
                <LifeBuoy className="h-5 w-5" />
              </div>
              <p className="mt-3 text-sm font-extrabold text-[#172B4D]">No support tickets yet</p>
              <p className="mt-1 text-xs text-[#718096]">
                Have a question about an appointment, wait time, or your DigiQ account? Raise a ticket above.
              </p>
            </div>
          ) : (
            <div className="max-h-[560px] divide-y divide-[#EEF2FA] overflow-y-auto">
              {tickets.map((t) => {
                const isSelected = selectedTicketId === t.id;
                return (
                  <button
                    key={t.id}
                    type="button"
                    onClick={() => setSelectedTicketId(t.id)}
                    data-testid={`patient-ticket-row-${t.id}`}
                    className={cn(
                      'w-full px-4 py-3.5 text-left transition-colors',
                      isSelected ? 'bg-[#EAF3FF]/70' : 'hover:bg-[#F8FAFE]',
                    )}
                  >
                    <div className="flex items-center justify-between gap-2">
                      <span className="font-mono text-[11px] font-extrabold text-[#172C83]">
                        {t.ticketNumber}
                      </span>
                      <TicketStatusBadge status={t.status} />
                    </div>
                    <p className="mt-1.5 line-clamp-1 text-sm font-bold text-[#172B4D]">
                      {t.subject}
                    </p>
                    <div className="mt-1 flex flex-wrap items-center gap-1.5 text-[11px] text-[#5F6F86]">
                      <span className="rounded bg-[#F1F5FD] px-1.5 py-0.5 font-semibold text-[#172C83]">
                        {t.targetType === 'system'
                          ? 'DigiQ System'
                          : t.target.clinicName || 'Clinic'}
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
        </div>

        {/* Thread Detail Panel */}
        <div className="portal-glass-panel min-h-[280px] overflow-hidden rounded-2xl lg:col-span-7 lg:min-h-[480px]">
          {loadingDetail ? (
            <div className="flex h-full min-h-[220px] items-center justify-center gap-2 text-xs text-[#718096] lg:min-h-[360px]">
              <Loader2 className="h-4 w-4 animate-spin text-[#087DE5]" />
              Loading conversation...
            </div>
          ) : selectedTicket ? (
            <SupportTicketThread
              ticket={selectedTicket}
              viewerRole="patient"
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

      {/* Create Ticket Modal */}
      <Dialog open={createOpen} onOpenChange={setCreateOpen}>
        <DialogContent className="max-h-[90vh] overflow-y-auto rounded-2xl sm:max-w-lg">
          <DialogHeader>
            <DialogTitle className="text-lg font-extrabold text-[#172B4D]">
              Raise a Support Ticket
            </DialogTitle>
            <DialogDescription className="text-xs text-[#5F6F86]">
              Choose whether your query is for a specific clinic or for DigiQ System Support.
            </DialogDescription>
          </DialogHeader>

          {loadingMeta ? (
            <div className="flex items-center justify-center gap-2 py-10 text-xs text-[#5F6F86]">
              <Loader2 className="h-4 w-4 animate-spin text-[#087DE5]" />
              Loading clinics and support categories...
            </div>
          ) : (
            <form onSubmit={handleCreateSubmit} className="space-y-4">
            {/* Target Toggle */}
            <div className="space-y-1.5">
              <Label className="text-xs font-bold text-[#172B4D]">Who is this query for?</Label>
              <div className="grid grid-cols-2 gap-2">
                <button
                  type="button"
                  onClick={() => handleTargetTypeSwitch('clinic')}
                  data-testid="button-target-clinic"
                  className={cn(
                    'flex items-center justify-center gap-2 rounded-xl border px-3 py-2.5 text-xs font-bold transition-all',
                    targetType === 'clinic'
                      ? 'border-[#087DE5] bg-[#EAF3FF] text-[#172C83] ring-1 ring-[#087DE5]/30'
                      : 'border-[#DCE6F7] bg-white text-[#5F6F86] hover:bg-[#F8FAFE]',
                  )}
                >
                  <Building2 className="h-4 w-4" />
                  A Clinic
                </button>
                <button
                  type="button"
                  onClick={() => handleTargetTypeSwitch('system')}
                  data-testid="button-target-system"
                  className={cn(
                    'flex items-center justify-center gap-2 rounded-xl border px-3 py-2.5 text-xs font-bold transition-all',
                    targetType === 'system'
                      ? 'border-[#087DE5] bg-[#EAF3FF] text-[#172C83] ring-1 ring-[#087DE5]/30'
                      : 'border-[#DCE6F7] bg-white text-[#5F6F86] hover:bg-[#F8FAFE]',
                  )}
                >
                  <Headphones className="h-4 w-4" />
                  DigiQ System
                </button>
              </div>
            </div>

            {/* Clinic & optional Branch selectors */}
            {targetType === 'clinic' && (
              <div className="grid gap-3 sm:grid-cols-2">
                <div className="space-y-1.5">
                  <Label className="text-xs font-bold text-[#172B4D]">Clinic *</Label>
                  {availableClinics.length > 0 ? (
                    <Select
                      value={effectiveClinicId}
                      onValueChange={(val) => {
                        setClinicId(val);
                        setBranchId('none');
                      }}
                    >
                      <SelectTrigger className="rounded-xl" data-testid="select-ticket-clinic">
                        <SelectValue placeholder="Select a clinic">
                          {selectedClinicLabel}
                        </SelectValue>
                      </SelectTrigger>
                      <SelectContent>
                        {availableClinics.map((c) => (
                          <SelectItem key={c.id} value={c.id}>
                            {c.clinicName}
                            {c.hasVisited ? ' (Visited)' : ''}
                          </SelectItem>
                        ))}
                      </SelectContent>
                    </Select>
                  ) : (
                    <div className="rounded-xl border border-amber-200 bg-amber-50 px-3 py-2 text-xs text-amber-800">
                      No clinics available to select right now.
                    </div>
                  )}
                </div>

                {selectedClinicObj && selectedClinicObj.branches.length > 0 && (
                  <div className="space-y-1.5">
                    <Label className="text-xs font-bold text-[#172B4D]">Branch (optional)</Label>
                    <Select value={branchId} onValueChange={setBranchId}>
                      <SelectTrigger className="rounded-xl" data-testid="select-ticket-branch">
                        <SelectValue placeholder="All / General" />
                      </SelectTrigger>
                      <SelectContent>
                        <SelectItem value="none">General / Main Clinic</SelectItem>
                        {selectedClinicObj.branches.map((b) => (
                          <SelectItem key={b.id} value={b.id}>
                            {b.branchName} ({b.city})
                          </SelectItem>
                        ))}
                      </SelectContent>
                    </Select>
                  </div>
                )}
              </div>
            )}

            {/* Category */}
            <div className="space-y-1.5">
              <Label className="text-xs font-bold text-[#172B4D]">Category *</Label>
              {activeCategories.length > 0 ? (
                <Select value={effectiveCategoryKey} onValueChange={setCategoryKey}>
                  <SelectTrigger className="rounded-xl" data-testid="select-ticket-category">
                    <SelectValue placeholder="Choose a category">
                      {selectedCategoryLabel}
                    </SelectValue>
                  </SelectTrigger>
                  <SelectContent>
                    {activeCategories.map((c) => (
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

            {/* Optional Linked Booking */}
            {bookings.length > 0 && (
              <div className="space-y-1.5">
                <Label className="text-xs font-bold text-[#172B4D]">
                  Related Appointment (optional)
                </Label>
                <Select value={bookingId} onValueChange={setBookingId}>
                  <SelectTrigger className="rounded-xl">
                    <SelectValue placeholder="None" />
                  </SelectTrigger>
                  <SelectContent>
                    <SelectItem value="none">Not tied to a specific appointment</SelectItem>
                    {bookings.slice(0, 15).map((b) => (
                      <SelectItem key={b.id} value={b.id}>
                        {b.tokenCode} · {formatDoctorName(b.doctor)} ({b.bookingDate})
                      </SelectItem>
                    ))}
                  </SelectContent>
                </Select>
              </div>
            )}

            {/* Subject */}
            <div className="space-y-1.5">
              <Label className="text-xs font-bold text-[#172B4D]">Subject *</Label>
              <Input
                value={subject}
                onChange={(e) => setSubject(e.target.value)}
                placeholder="Brief summary of your query"
                maxLength={200}
                required
                className="rounded-xl"
                data-testid="input-ticket-subject"
              />
            </div>

            {/* Message */}
            <div className="space-y-1.5">
              <Label className="text-xs font-bold text-[#172B4D]">Message *</Label>
              <Textarea
                value={description}
                onChange={(e) => setDescription(e.target.value)}
                placeholder="Share details so we can help you quickly..."
                rows={4}
                maxLength={4000}
                required
                className="rounded-xl"
                data-testid="input-ticket-description"
              />
            </div>

            {/* Optional Attachments */}
            <div className="space-y-1.5">
              <Label className="text-xs font-bold text-[#172B4D]">Attachments (optional)</Label>
              <SupportAttachmentPicker
                files={createFiles}
                onChange={setCreateFiles}
                error={createFilesError}
                onErrorChange={setCreateFilesError}
                disabled={submitting}
                testIdPrefix="patient-ticket-attachment"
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
                disabled={submitting || activeCategories.length === 0 || (targetType === 'clinic' && availableClinics.length === 0)}
                data-testid="button-submit-patient-ticket"
                className="rounded-xl bg-gradient-to-r from-[#087DE5] to-[#12BFD0] font-bold text-white"
              >
                {submitting && <Loader2 className="mr-1.5 h-3.5 w-3.5 animate-spin" />}
                Submit Ticket
              </Button>
            </DialogFooter>
          </form>
          )}
        </DialogContent>
      </Dialog>
    </section>
  );
}
