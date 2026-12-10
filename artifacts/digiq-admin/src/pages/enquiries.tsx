import { useEffect, useState } from 'react';
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import {
  Building2,
  CalendarRange,
  CheckCircle2,
  Clock,
  Inbox,
  Mail,
  MapPin,
  MessageSquare,
  Phone,
  RotateCw,
  Search,
  Send,
  Sparkles,
  UserCheck,
  AlertTriangle,
  Eye,
  X,
  Download,
  Loader2,
} from 'lucide-react';
import {
  PageHeader,
  Panel,
  StatCard,
  StatusPill,
  ErrorState,
  EmptyState,
  TableSkeleton,
  th,
  td,
  type Tone,
} from '@/components/kit';
import { Input } from '@/components/ui/input';
import { Label } from '@/components/ui/label';
import { Textarea } from '@/components/ui/textarea';
import { Button } from '@/components/ui/button';
import {
  Select,
  SelectContent,
  SelectItem,
  SelectTrigger,
  SelectValue,
} from '@/components/ui/select';
import {
  Dialog,
  DialogContent,
  DialogDescription,
  DialogHeader,
  DialogTitle,
} from '@/components/ui/dialog';
import { useToast } from '@/hooks/use-toast';
import { errorMessage, isUnauthorized, triggerUnauthorized } from '@/lib/auth';
import {
  fetchAdminEnquiries,
  fetchAdminEnquiryDetail,
  sendAdminEnquiryReply,
  updateAdminEnquiry,
  type EnquiryInquiryType,
  type EnquiryStatus,
  type WebsiteEnquiry,
  exportAdminEnquiriesCsv,
} from '@/lib/enquiries-api';
import { INDIA_STATES, getCitiesForIndiaState } from '@/lib/india-locations';

function statusTone(status: EnquiryStatus): Tone {
  if (status === 'new') return 'info';
  if (status === 'in_review') return 'warning';
  if (status === 'replied') return 'teal';
  if (status === 'converted') return 'success';
  return 'expired';
}

function formatDateTime(iso: string | null): string {
  if (!iso) return '—';
  const d = new Date(iso);
  if (Number.isNaN(d.getTime())) return iso;
  return d.toLocaleString('en-IN', {
    day: '2-digit',
    month: 'short',
    year: 'numeric',
    hour: '2-digit',
    minute: '2-digit',
  });
}

type EnquiryDatePreset = 'all' | 'today' | 'last_7_days' | 'this_month' | 'last_30_days' | 'custom';

const ENQUIRY_DATE_PRESETS: Array<{ key: Exclude<EnquiryDatePreset, 'custom'>; label: string }> = [
  { key: 'all', label: 'All Dates' },
  { key: 'today', label: 'Today' },
  { key: 'last_7_days', label: 'Last 7 Days' },
  { key: 'this_month', label: 'This Month' },
  { key: 'last_30_days', label: 'Last 30 Days' },
];

function computeEnquiryPresetDates(
  preset: Exclude<EnquiryDatePreset, 'all' | 'custom'>,
): { startDate: string; endDate: string } {
  const now = new Date();
  const fmt = (d: Date) => {
    const y = d.getFullYear();
    const m = String(d.getMonth() + 1).padStart(2, '0');
    const day = String(d.getDate()).padStart(2, '0');
    return `${y}-${m}-${day}`;
  };
  const end = new Date(now.getFullYear(), now.getMonth(), now.getDate());
  if (preset === 'today') {
    const iso = fmt(end);
    return { startDate: iso, endDate: iso };
  }
  if (preset === 'last_7_days') {
    const start = new Date(end);
    start.setDate(start.getDate() - 6);
    return { startDate: fmt(start), endDate: fmt(end) };
  }
  if (preset === 'this_month') {
    const start = new Date(end.getFullYear(), end.getMonth(), 1);
    return { startDate: fmt(start), endDate: fmt(end) };
  }
  const start = new Date(end);
  start.setDate(start.getDate() - 29);
  return { startDate: fmt(start), endDate: fmt(end) };
}

export default function EnquiriesPage() {
  const qc = useQueryClient();
  const { toast } = useToast();

  const [statusFilter, setStatusFilter] = useState<'all' | EnquiryStatus>('all');
  const [typeFilter, setTypeFilter] = useState<'all' | EnquiryInquiryType>('all');
  const [stateFilter, setStateFilter] = useState<string>('all');
  const [cityFilter, setCityFilter] = useState<string>('all');
  const [search, setSearch] = useState('');
  const [datePreset, setDatePreset] = useState<EnquiryDatePreset>('all');
  const [startDate, setStartDate] = useState('');
  const [endDate, setEndDate] = useState('');
  const [page, setPage] = useState(1);
  const [exportingCsv, setExportingCsv] = useState(false);

  const availableCities = stateFilter !== 'all' ? getCitiesForIndiaState(stateFilter) : [];
  const dateRangeInvalid = Boolean(startDate && endDate && endDate < startDate);

  const [selectedId, setSelectedId] = useState<string | null>(null);
  const [editStatus, setEditStatus] = useState<EnquiryStatus>('new');
  const [editNotes, setEditNotes] = useState('');
  const [replySubject, setReplySubject] = useState('');
  const [replyBody, setReplyBody] = useState('');
  const [replyBanner, setReplyBanner] = useState<{ type: 'success' | 'error'; text: string } | null>(null);

  const listQuery = useQuery({
    queryKey: [
      'superadmin-enquiries',
      statusFilter,
      typeFilter,
      stateFilter,
      cityFilter,
      search,
      startDate,
      endDate,
      page,
    ],
    queryFn: () =>
      fetchAdminEnquiries({
        status: statusFilter,
        inquiryType: typeFilter,
        state: stateFilter,
        city: cityFilter,
        search,
        startDate: startDate || undefined,
        endDate: endDate || undefined,
        page,
        pageSize: 15,
      }),
    enabled: !dateRangeInvalid,
  });

  const detailQuery = useQuery({
    queryKey: ['superadmin-enquiry-detail', selectedId],
    queryFn: () => fetchAdminEnquiryDetail(selectedId!),
    enabled: Boolean(selectedId),
  });

  const selectedEnquiry: WebsiteEnquiry | null = detailQuery.data?.enquiry ?? null;

  useEffect(() => {
    if (selectedEnquiry) {
      setEditStatus(selectedEnquiry.status);
      setEditNotes(selectedEnquiry.adminNotes ?? '');
      setReplySubject(`Re: Your DigiQ Enquiry (${selectedEnquiry.enquiryNumber})`);
      setReplyBody('');
      setReplyBanner(null);
    }
  }, [selectedEnquiry?.id]);

  const updateMutation = useMutation({
    mutationFn: ({ id, status, adminNotes }: { id: string; status: EnquiryStatus; adminNotes: string }) =>
      updateAdminEnquiry(id, { status, adminNotes }),
    onSuccess: (res) => {
      qc.invalidateQueries({ queryKey: ['superadmin-enquiries'] });
      qc.setQueryData(['superadmin-enquiry-detail', res.enquiry.id], { enquiry: res.enquiry });
      toast({ title: 'Enquiry updated', description: res.message });
    },
    onError: (err) => {
      if (isUnauthorized(err)) {
        triggerUnauthorized();
        return;
      }
      toast({ title: 'Update failed', description: errorMessage(err), variant: 'destructive' });
    },
  });

  const replyMutation = useMutation({
    mutationFn: ({ id, subject, body }: { id: string; subject: string; body: string }) =>
      sendAdminEnquiryReply(id, { subject, body }),
    onSuccess: (res) => {
      qc.invalidateQueries({ queryKey: ['superadmin-enquiries'] });
      qc.setQueryData(['superadmin-enquiry-detail', res.enquiry.id], { enquiry: res.enquiry });
      setEditStatus(res.enquiry.status);
      if (res.delivered) {
        setReplyBody('');
        setReplyBanner({ type: 'success', text: res.message });
        toast({ title: 'Email reply sent', description: res.message });
      } else {
        setReplyBanner({ type: 'error', text: res.message });
        toast({ title: 'Email delivery failed', description: res.message, variant: 'destructive' });
      }
    },
    onError: (err) => {
      if (isUnauthorized(err)) {
        triggerUnauthorized();
        return;
      }
      const msg = errorMessage(err);
      setReplyBanner({ type: 'error', text: msg });
      toast({ title: 'Could not send reply', description: msg, variant: 'destructive' });
    },
  });

  const summary = listQuery.data?.summary;
  const items = listQuery.data?.items ?? [];

  function handleSaveDetails() {
    if (!selectedEnquiry) return;
    updateMutation.mutate({
      id: selectedEnquiry.id,
      status: editStatus,
      adminNotes: editNotes,
    });
  }

  function handleDatePresetSelect(nextPreset: Exclude<EnquiryDatePreset, 'custom'>) {
    setDatePreset(nextPreset);
    if (nextPreset === 'all') {
      setStartDate('');
      setEndDate('');
    } else {
      const range = computeEnquiryPresetDates(nextPreset);
      setStartDate(range.startDate);
      setEndDate(range.endDate);
    }
    setPage(1);
  }

  function handleClearDates() {
    setDatePreset('all');
    setStartDate('');
    setEndDate('');
    setPage(1);
  }

  async function handleExportCsv() {
    if (exportingCsv || dateRangeInvalid) return;
    setExportingCsv(true);
    try {
      const filename = await exportAdminEnquiriesCsv({
        status: statusFilter,
        inquiryType: typeFilter,
        state: stateFilter,
        city: cityFilter,
        search,
        startDate: startDate || undefined,
        endDate: endDate || undefined,
      });
      toast({
        title: 'Enquiries exported',
        description: `Downloaded ${filename}`,
      });
    } catch (err) {
      if (isUnauthorized(err)) {
        triggerUnauthorized();
        return;
      }
      toast({
        title: 'Export failed',
        description: errorMessage(err),
        variant: 'destructive',
      });
    } finally {
      setExportingCsv(false);
    }
  }

  function handleSendReply(e: React.FormEvent) {
    e.preventDefault();
    if (!selectedEnquiry) return;
    if (replySubject.trim().length < 2 || replyBody.trim().length < 2) {
      setReplyBanner({ type: 'error', text: 'Please enter both a subject and a reply message.' });
      return;
    }
    setReplyBanner(null);
    replyMutation.mutate({
      id: selectedEnquiry.id,
      subject: replySubject.trim(),
      body: replyBody.trim(),
    });
  }

  return (
    <div>
      <PageHeader
        eyebrow="Website Leads"
        title="Website Enquiries"
        description="Manage incoming demo, pricing, and onboarding requests submitted from the DigiQ public website and reply via SMTP email."
        actions={
          <div className="flex items-center gap-2">
            <Button
              variant="outline"
              size="sm"
              onClick={handleExportCsv}
              disabled={
                exportingCsv ||
                dateRangeInvalid ||
                listQuery.isLoading ||
                (listQuery.data?.total ?? 0) === 0
              }
              data-testid="button-export-enquiries-csv"
            >
              {exportingCsv ? (
                <Loader2 className="mr-1.5 h-3.5 w-3.5 animate-spin" />
              ) : (
                <Download className="mr-1.5 h-3.5 w-3.5" />
              )}
              Export CSV
            </Button>
            <Button
              variant="outline"
              size="sm"
              onClick={() => listQuery.refetch()}
              disabled={listQuery.isFetching}
              data-testid="button-refresh-enquiries"
            >
              <RotateCw className={`mr-1.5 h-3.5 w-3.5 ${listQuery.isFetching ? 'animate-spin' : ''}`} />
              Refresh
            </Button>
          </div>
        }
      />

      {/* KPI Summary Cards */}
      <div className="mb-6 grid gap-4 sm:grid-cols-2 lg:grid-cols-5">
        <StatCard
          label="Total Enquiries"
          value={summary?.total}
          icon={<Inbox className="h-4 w-4" />}
          accent="linear-gradient(135deg,#172C83,#315CEB)"
          loading={listQuery.isLoading}
          testId="stat-enquiries-total"
        />
        <StatCard
          label="New"
          value={summary?.new}
          icon={<Sparkles className="h-4 w-4" />}
          accent="linear-gradient(135deg,#315CEB,#087DE5)"
          loading={listQuery.isLoading}
          testId="stat-enquiries-new"
        />
        <StatCard
          label="In Review"
          value={summary?.inReview}
          icon={<Clock className="h-4 w-4" />}
          accent="linear-gradient(135deg,#D97706,#F59E0B)"
          loading={listQuery.isLoading}
          testId="stat-enquiries-review"
        />
        <StatCard
          label="Replied"
          value={summary?.replied}
          icon={<Mail className="h-4 w-4" />}
          accent="linear-gradient(135deg,#0B8E9B,#12BFD0)"
          loading={listQuery.isLoading}
          testId="stat-enquiries-replied"
        />
        <StatCard
          label="Converted"
          value={summary?.converted}
          icon={<UserCheck className="h-4 w-4" />}
          accent="linear-gradient(135deg,#059669,#10B981)"
          loading={listQuery.isLoading}
          testId="stat-enquiries-converted"
        />
      </div>

      {/* Filters + Table */}
      <Panel
        title="Incoming Enquiries"
        subtitle={
          startDate || endDate
            ? `${listQuery.data?.total ?? 0} matching enquiry record(s) · ${startDate || 'Start'} to ${endDate || 'Today'}`
            : `${listQuery.data?.total ?? 0} matching enquiry record(s)`
        }
        actions={
          <div className="flex flex-wrap items-center gap-2">
            <div className="relative w-56">
              <Search className="pointer-events-none absolute left-3 top-1/2 h-3.5 w-3.5 -translate-y-1/2 text-[#94A3B8]" />
              <Input
                value={search}
                onChange={(e) => {
                  setSearch(e.target.value);
                  setPage(1);
                }}
                placeholder="Search name, clinic, city, state..."
                className="h-9 pl-8 text-xs"
                data-testid="input-search-enquiries"
              />
              {search && (
                <button
                  type="button"
                  onClick={() => {
                    setSearch('');
                    setPage(1);
                  }}
                  className="absolute right-2.5 top-1/2 -translate-y-1/2 text-[#94A3B8] hover:text-[#172B4D]"
                >
                  <X className="h-3.5 w-3.5" />
                </button>
              )}
            </div>

            <Select
              value={statusFilter}
              onValueChange={(v) => {
                setStatusFilter(v as 'all' | EnquiryStatus);
                setPage(1);
              }}
            >
              <SelectTrigger className="h-9 w-36 text-xs" data-testid="select-filter-status">
                <SelectValue placeholder="Status" />
              </SelectTrigger>
              <SelectContent>
                <SelectItem value="all">All Statuses</SelectItem>
                <SelectItem value="new">New</SelectItem>
                <SelectItem value="in_review">In Review</SelectItem>
                <SelectItem value="replied">Replied</SelectItem>
                <SelectItem value="converted">Converted</SelectItem>
                <SelectItem value="closed">Closed</SelectItem>
              </SelectContent>
            </Select>

            <Select
              value={typeFilter}
              onValueChange={(v) => {
                setTypeFilter(v as 'all' | EnquiryInquiryType);
                setPage(1);
              }}
            >
              <SelectTrigger className="h-9 w-40 text-xs" data-testid="select-filter-type">
                <SelectValue placeholder="Enquiry Type" />
              </SelectTrigger>
              <SelectContent>
                <SelectItem value="all">All Types</SelectItem>
                <SelectItem value="demo">Product Demo</SelectItem>
                <SelectItem value="pricing">Pricing & Plans</SelectItem>
                <SelectItem value="onboarding">Clinic Onboarding</SelectItem>
                <SelectItem value="enterprise">Multi-Branch</SelectItem>
                <SelectItem value="support">General Support</SelectItem>
                <SelectItem value="other">Other</SelectItem>
              </SelectContent>
            </Select>

            <Select
              value={stateFilter}
              onValueChange={(v) => {
                setStateFilter(v);
                setCityFilter('all');
                setPage(1);
              }}
            >
              <SelectTrigger className="h-9 w-44 text-xs" data-testid="select-filter-state">
                <SelectValue placeholder="State" />
              </SelectTrigger>
              <SelectContent className="max-h-72">
                <SelectItem value="all">All States</SelectItem>
                {INDIA_STATES.map((stateName) => (
                  <SelectItem key={stateName} value={stateName}>
                    {stateName}
                  </SelectItem>
                ))}
              </SelectContent>
            </Select>

            <Select
              value={cityFilter}
              onValueChange={(v) => {
                setCityFilter(v);
                setPage(1);
              }}
              disabled={stateFilter === 'all'}
            >
              <SelectTrigger
                className="h-9 w-44 text-xs"
                data-testid="select-filter-city"
                title={
                  stateFilter === 'all'
                    ? 'Select a state first to filter by city'
                    : 'Filter by city'
                }
              >
                <SelectValue placeholder="All Cities" />
              </SelectTrigger>
              <SelectContent className="max-h-72">
                <SelectItem value="all">All Cities</SelectItem>
                {availableCities.map((cityName) => (
                  <SelectItem key={cityName} value={cityName}>
                    {cityName}
                  </SelectItem>
                ))}
              </SelectContent>
            </Select>
          </div>
        }
      >
        {/* Submission Date Range Toolbar */}
        <div
          className="flex flex-wrap items-center justify-between gap-3 border-b border-[#E6ECF7] bg-[#F8FAFE] px-5 py-3"
          data-testid="enquiries-date-filter-bar"
        >
          <div className="flex flex-wrap items-center gap-1.5">
            <span className="mr-1 inline-flex items-center gap-1.5 text-xs font-semibold text-[#455E87]">
              <CalendarRange className="h-3.5 w-3.5 text-[#315CEB]" />
              Submitted:
            </span>
            {ENQUIRY_DATE_PRESETS.map((preset) => {
              const active = datePreset === preset.key;
              return (
                <button
                  key={preset.key}
                  type="button"
                  onClick={() => handleDatePresetSelect(preset.key)}
                  data-testid={`button-enquiry-date-preset-${preset.key}`}
                  className={`rounded-lg px-2.5 py-1 text-xs font-semibold transition-all ${
                    active
                      ? 'bg-[#172C83] text-white shadow-sm'
                      : 'border border-[#DCE6F7] bg-white text-[#455E87] hover:border-[#315CEB]/40 hover:text-[#172C83]'
                  }`}
                >
                  {preset.label}
                </button>
              );
            })}
          </div>

          <div className="flex flex-wrap items-center gap-2">
            <div className="flex items-center gap-1.5">
              <Label htmlFor="enquiries-start-date" className="text-xs font-medium text-[#64748B]">
                From
              </Label>
              <Input
                id="enquiries-start-date"
                type="date"
                value={startDate}
                max={endDate || undefined}
                onChange={(e) => {
                  const nextStart = e.target.value;
                  setStartDate(nextStart);
                  setDatePreset(nextStart || endDate ? 'custom' : 'all');
                  setPage(1);
                }}
                className="h-8 w-36 bg-white font-mono text-xs"
                data-testid="input-enquiries-start-date"
              />
            </div>

            <div className="flex items-center gap-1.5">
              <Label htmlFor="enquiries-end-date" className="text-xs font-medium text-[#64748B]">
                To
              </Label>
              <Input
                id="enquiries-end-date"
                type="date"
                value={endDate}
                min={startDate || undefined}
                onChange={(e) => {
                  const nextEnd = e.target.value;
                  setEndDate(nextEnd);
                  setDatePreset(startDate || nextEnd ? 'custom' : 'all');
                  setPage(1);
                }}
                className="h-8 w-36 bg-white font-mono text-xs"
                data-testid="input-enquiries-end-date"
              />
            </div>

            {(startDate || endDate) && (
              <Button
                type="button"
                variant="ghost"
                size="sm"
                onClick={handleClearDates}
                className="h-8 px-2 text-xs text-[#315CEB] hover:bg-[#EAF3FF] hover:text-[#172C83]"
                data-testid="button-clear-enquiries-dates"
              >
                <X className="mr-1 h-3.5 w-3.5" />
                Clear
              </Button>
            )}
          </div>

          {dateRangeInvalid && (
            <div
              role="alert"
              data-testid="enquiries-date-range-error"
              className="flex w-full items-center gap-1.5 text-xs font-medium text-rose-600"
            >
              <AlertTriangle className="h-3.5 w-3.5 shrink-0" />
              End date must be on or after the start date.
            </div>
          )}
        </div>

        {dateRangeInvalid ? (
          <EmptyState
            title="Invalid date range"
            description="Adjust the start or end date so the end date is on or after the start date."
            icon={<CalendarRange className="h-5 w-5" />}
          />
        ) : listQuery.isLoading ? (
          <TableSkeleton rows={6} cols={6} />
        ) : listQuery.isError ? (
          <ErrorState message={errorMessage(listQuery.error)} onRetry={() => listQuery.refetch()} />
        ) : items.length === 0 ? (
          <EmptyState
            title="No enquiries found"
            description="Website enquiries submitted from the DigiQ landing page will appear here."
            icon={<Inbox className="h-5 w-5" />}
          />
        ) : (
          <>
            <div className="overflow-x-auto">
              <table className="w-full border-collapse" data-testid="table-enquiries">
                <thead>
                  <tr className="border-b border-[#E6ECF7] bg-[#F8FAFE]">
                    <th className={th}>Reference</th>
                    <th className={th}>Contact</th>
                    <th className={th}>Clinic & Location</th>
                    <th className={th}>Type & Plan</th>
                    <th className={th}>Status</th>
                    <th className={th}>Replies</th>
                    <th className={`${th} text-right`}>Action</th>
                  </tr>
                </thead>
                <tbody className="divide-y divide-[#EEF2F9]">
                  {items.map((item) => (
                    <tr
                      key={item.id}
                      data-testid={`enquiry-row-${item.id}`}
                      className="cursor-pointer transition-colors hover:bg-[#F7FAFF]"
                      onClick={() => setSelectedId(item.id)}
                    >
                      <td className={td}>
                        <div className="font-mono text-xs font-bold text-[#172C83]">
                          {item.enquiryNumber}
                        </div>
                        <div className="text-[11px] text-[#718096]">
                          {formatDateTime(item.createdAt)}
                        </div>
                      </td>
                      <td className={td}>
                        <div className="font-semibold text-[#172B4D]">{item.fullName}</div>
                        <div className="text-xs text-[#64748B]">{item.email}</div>
                        {item.phone && <div className="text-[11px] text-[#64748B]">{item.phone}</div>}
                      </td>
                      <td className={td}>
                        <div className="font-medium text-[#172B4D]">{item.clinicName || '—'}</div>
                        <div className="text-xs text-[#64748B]">
                          {[
                            item.clinicType,
                            [item.city, item.state].filter(Boolean).join(', '),
                          ]
                            .filter(Boolean)
                            .join(' · ') || '—'}
                        </div>
                      </td>
                      <td className={td}>
                        <div className="text-xs font-semibold text-[#172B4D]">
                          {item.inquiryTypeLabel}
                        </div>
                        {item.planName && (
                          <div className="mt-0.5 inline-block rounded-full bg-[#EAF0FE] px-2 py-0.5 text-[10.5px] font-semibold text-[#315CEB]">
                            {item.planName}
                          </div>
                        )}
                      </td>
                      <td className={td}>
                        <StatusPill tone={statusTone(item.status)}>{item.statusLabel}</StatusPill>
                      </td>
                      <td className={td}>
                        <span className="font-mono text-xs font-semibold text-[#475569]">
                          {item.replyCount}
                        </span>
                      </td>
                      <td className={`${td} text-right`}>
                        <Button
                          variant="outline"
                          size="sm"
                          onClick={(e) => {
                            e.stopPropagation();
                            setSelectedId(item.id);
                          }}
                          data-testid={`button-view-enquiry-${item.id}`}
                          className="h-8 text-xs"
                        >
                          <Eye className="mr-1.5 h-3.5 w-3.5" />
                          Inspect
                        </Button>
                      </td>
                    </tr>
                  ))}
                </tbody>
              </table>
            </div>

            {listQuery.data && listQuery.data.totalPages > 1 && (
              <div className="flex items-center justify-between border-t border-[#E6ECF7] px-5 py-3 text-xs text-[#64748B]">
                <span>
                  Page {listQuery.data.page} of {listQuery.data.totalPages} ({listQuery.data.total} total)
                </span>
                <div className="flex gap-2">
                  <Button
                    variant="outline"
                    size="sm"
                    disabled={page <= 1}
                    onClick={() => setPage((p) => Math.max(1, p - 1))}
                  >
                    Previous
                  </Button>
                  <Button
                    variant="outline"
                    size="sm"
                    disabled={page >= listQuery.data.totalPages}
                    onClick={() => setPage((p) => p + 1)}
                  >
                    Next
                  </Button>
                </div>
              </div>
            )}
          </>
        )}
      </Panel>

      {/* Enquiry Detail & Email Reply Dialog */}
      <Dialog open={Boolean(selectedId)} onOpenChange={(open) => !open && setSelectedId(null)}>
        <DialogContent className="max-h-[90vh] max-w-3xl overflow-y-auto">
          {detailQuery.isLoading || !selectedEnquiry ? (
            <div className="py-12 text-center text-sm text-[#64748B]">Loading enquiry details...</div>
          ) : (
            <div className="space-y-6">
              <DialogHeader>
                <div className="flex flex-wrap items-center gap-2">
                  <span className="rounded-full bg-[#EAF0FE] px-2.5 py-0.5 font-mono text-xs font-bold text-[#172C83]">
                    {selectedEnquiry.enquiryNumber}
                  </span>
                  <StatusPill tone={statusTone(selectedEnquiry.status)}>
                    {selectedEnquiry.statusLabel}
                  </StatusPill>
                  <span className="rounded-full bg-slate-100 px-2.5 py-0.5 text-[11px] font-semibold text-slate-700">
                    {selectedEnquiry.inquiryTypeLabel}
                  </span>
                </div>
                <DialogTitle className="mt-1 text-xl font-extrabold text-[#172B4D]">
                  {selectedEnquiry.fullName}
                </DialogTitle>
                <DialogDescription>
                  Submitted {formatDateTime(selectedEnquiry.createdAt)}
                  {selectedEnquiry.planName ? ` · Interested in ${selectedEnquiry.planName}` : ''}
                </DialogDescription>
              </DialogHeader>

              {/* Contact & Clinic Details */}
              <div className="grid gap-3 rounded-2xl border border-[#E6ECF7] bg-[#F8FAFE] p-4 sm:grid-cols-2">
                <div className="flex items-center gap-2 text-xs text-[#334155]">
                  <Mail className="h-3.5 w-3.5 text-[#315CEB]" />
                  <span className="font-semibold">{selectedEnquiry.email}</span>
                </div>
                <div className="flex items-center gap-2 text-xs text-[#334155]">
                  <Phone className="h-3.5 w-3.5 text-[#315CEB]" />
                  <span>{selectedEnquiry.phone || 'No phone provided'}</span>
                </div>
                <div className="flex items-center gap-2 text-xs text-[#334155]">
                  <Building2 className="h-3.5 w-3.5 text-[#315CEB]" />
                  <span>
                    {selectedEnquiry.clinicName || 'No clinic name'}
                    {selectedEnquiry.clinicType ? ` (${selectedEnquiry.clinicType})` : ''}
                  </span>
                </div>
                <div className="flex items-center gap-2 text-xs text-[#334155]">
                  <MapPin className="h-3.5 w-3.5 text-[#315CEB]" />
                  <span>
                    {[selectedEnquiry.city, selectedEnquiry.state].filter(Boolean).join(', ') ||
                      'No location provided'}
                  </span>
                </div>
              </div>

              {/* Visitor Message */}
              <div className="rounded-2xl border border-[#E6ECF7] bg-white p-4">
                <div className="mb-1.5 flex items-center justify-between">
                  <span className="text-[11px] font-bold uppercase tracking-wider text-[#64748B]">
                    Visitor Message
                  </span>
                  {selectedEnquiry.ackEmailStatus && (
                    <span className="text-[11px] font-medium text-[#64748B]">
                      Auto-Ack Email:{' '}
                      <strong className="capitalize text-[#172B4D]">
                        {selectedEnquiry.ackEmailStatus}
                      </strong>
                    </span>
                  )}
                </div>
                <p className="whitespace-pre-wrap text-sm leading-relaxed text-[#172B4D]">
                  {selectedEnquiry.message}
                </p>
              </div>

              {/* Status & Internal Notes */}
              <div className="rounded-2xl border border-[#E6ECF7] bg-[#F8FAFE] p-4 space-y-3">
                <div className="text-xs font-bold uppercase tracking-wider text-[#475569]">
                  Status & Internal Notes
                </div>
                <div className="grid gap-3 sm:grid-cols-3">
                  <div className="space-y-1">
                    <Label className="text-xs">Status</Label>
                    <Select
                      value={editStatus}
                      onValueChange={(v) => setEditStatus(v as EnquiryStatus)}
                    >
                      <SelectTrigger className="bg-white text-xs" data-testid="select-detail-status">
                        <SelectValue />
                      </SelectTrigger>
                      <SelectContent>
                        <SelectItem value="new">New</SelectItem>
                        <SelectItem value="in_review">In Review</SelectItem>
                        <SelectItem value="replied">Replied</SelectItem>
                        <SelectItem value="converted">Converted</SelectItem>
                        <SelectItem value="closed">Closed</SelectItem>
                      </SelectContent>
                    </Select>
                  </div>
                  <div className="space-y-1 sm:col-span-2">
                    <Label className="text-xs">Internal Notes (Admin Only)</Label>
                    <Textarea
                      value={editNotes}
                      onChange={(e) => setEditNotes(e.target.value)}
                      rows={2}
                      placeholder="Add follow-up notes, call summary, or qualification details..."
                      className="bg-white text-xs"
                      data-testid="textarea-detail-notes"
                    />
                  </div>
                </div>
                <div className="flex justify-end">
                  <Button
                    type="button"
                    size="sm"
                    onClick={handleSaveDetails}
                    disabled={updateMutation.isPending}
                    data-testid="button-save-enquiry-details"
                  >
                    {updateMutation.isPending ? 'Saving...' : 'Save Status & Notes'}
                  </Button>
                </div>
              </div>

              {/* Reply via Email Form */}
              <form
                onSubmit={handleSendReply}
                className="rounded-2xl border border-[#D4E3FA] bg-white p-4 space-y-3"
                data-testid="form-enquiry-reply"
              >
                <div className="flex items-center gap-2 text-xs font-bold uppercase tracking-wider text-[#172C83]">
                  <Mail className="h-4 w-4" />
                  Reply via Email to {selectedEnquiry.email}
                </div>

                {replyBanner && (
                  <div
                    role="alert"
                    data-testid="reply-status-banner"
                    className={`flex items-start gap-2 rounded-xl border px-3.5 py-2.5 text-xs font-medium ${
                      replyBanner.type === 'success'
                        ? 'border-emerald-200 bg-emerald-50 text-emerald-800'
                        : 'border-rose-200 bg-rose-50 text-rose-800'
                    }`}
                  >
                    {replyBanner.type === 'success' ? (
                      <CheckCircle2 className="mt-0.5 h-4 w-4 shrink-0" />
                    ) : (
                      <AlertTriangle className="mt-0.5 h-4 w-4 shrink-0" />
                    )}
                    <span>{replyBanner.text}</span>
                  </div>
                )}

                <div className="space-y-1">
                  <Label className="text-xs">Subject</Label>
                  <Input
                    value={replySubject}
                    onChange={(e) => setReplySubject(e.target.value)}
                    placeholder="Subject line"
                    className="text-xs"
                    data-testid="input-reply-subject"
                  />
                </div>
                <div className="space-y-1">
                  <Label className="text-xs">Message</Label>
                  <Textarea
                    value={replyBody}
                    onChange={(e) => setReplyBody(e.target.value)}
                    rows={4}
                    placeholder="Write your branded email response..."
                    className="text-xs"
                    data-testid="textarea-reply-body"
                  />
                </div>
                <div className="flex justify-end">
                  <Button
                    type="submit"
                    size="sm"
                    disabled={replyMutation.isPending}
                    data-testid="button-send-enquiry-reply"
                    className="bg-[#172C83] text-white hover:bg-[#10235D]"
                  >
                    <Send className="mr-1.5 h-3.5 w-3.5" />
                    {replyMutation.isPending ? 'Sending Email...' : 'Send Email Reply'}
                  </Button>
                </div>
              </form>

              {/* Reply History */}
              <div className="space-y-2.5">
                <div className="flex items-center gap-2 text-xs font-bold uppercase tracking-wider text-[#64748B]">
                  <MessageSquare className="h-3.5 w-3.5" />
                  Reply History ({selectedEnquiry.replies?.length ?? 0})
                </div>

                {!selectedEnquiry.replies || selectedEnquiry.replies.length === 0 ? (
                  <div className="rounded-xl border border-dashed border-[#DCE6F7] px-4 py-6 text-center text-xs text-[#718096]">
                    No email replies sent yet.
                  </div>
                ) : (
                  <div className="space-y-2.5" data-testid="enquiry-reply-history">
                    {selectedEnquiry.replies.map((r) => (
                      <div
                        key={r.id}
                        className="rounded-xl border border-[#E6ECF7] bg-[#FAFBFD] p-3.5 text-xs"
                      >
                        <div className="flex flex-wrap items-center justify-between gap-2">
                          <div className="font-bold text-[#172B4D]">{r.subject}</div>
                          <StatusPill tone={r.deliveryStatus === 'sent' ? 'success' : 'failure'}>
                            {r.deliveryStatus}
                          </StatusPill>
                        </div>
                        <div className="mt-1 text-[11px] text-[#64748B]">
                          By {r.senderName} · {formatDateTime(r.createdAt)} → {r.toEmail}
                        </div>
                        <p className="mt-2 whitespace-pre-wrap text-[12.5px] leading-relaxed text-[#334155]">
                          {r.body}
                        </p>
                        {r.errorMessage && (
                          <div className="mt-2 rounded-lg bg-rose-50 px-2.5 py-1.5 text-[11px] font-medium text-rose-700">
                            Delivery error: {r.errorMessage}
                          </div>
                        )}
                      </div>
                    ))}
                  </div>
                )}
              </div>
            </div>
          )}
        </DialogContent>
      </Dialog>
    </div>
  );
}
