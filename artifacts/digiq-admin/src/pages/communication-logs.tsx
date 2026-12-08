import { useState } from 'react';
import { useQuery } from '@tanstack/react-query';
import {
  Mail, MessageSquareText, Search, RotateCw, X, Eye, CheckCircle2, XCircle, Clock,
  Building2, User, ShieldCheck, ChevronLeft, ChevronRight,
} from 'lucide-react';
import { PageHeader, Panel, StatCard, StatusPill, ErrorState, EmptyState, TableSkeleton } from '@/components/kit';
import { Input } from '@/components/ui/input';
import { Label } from '@/components/ui/label';
import { Button } from '@/components/ui/button';
import { Select, SelectContent, SelectItem, SelectTrigger, SelectValue } from '@/components/ui/select';
import { Dialog, DialogContent, DialogHeader, DialogTitle, DialogDescription } from '@/components/ui/dialog';
import { fmtDateTime } from '@/lib/auth';

interface CommunicationLogItem {
  id: string;
  channel: 'sms' | 'email';
  recipient: string;
  ownerName: string;
  ownerType: 'clinic' | 'patient' | 'admin';
  templateKey: string;
  subject: string;
  messagePreview: string;
  provider: string;
  status: 'sent' | 'failed' | 'queued';
  errorMessage: string;
  gatewayResponse: string;
  createdAt: string;
}

interface CommunicationLogsResponse {
  items: CommunicationLogItem[];
  total: number;
  page: number;
  pageSize: number;
  summary: {
    total: number;
    totalSent: number;
    totalFailed: number;
    totalSms: number;
    totalEmail: number;
  };
}

const API_BASE = `${import.meta.env.BASE_URL}api/communication-logs`;

async function fetchCommunicationLogs(params: {
  channel: string;
  ownerType: string;
  status: string;
  search: string;
  dateFrom: string;
  dateTo: string;
  page: number;
  pageSize: number;
}): Promise<CommunicationLogsResponse> {
  const qs = new URLSearchParams();
  qs.set('channel', params.channel);
  qs.set('ownerType', params.ownerType);
  qs.set('status', params.status);
  qs.set('page', String(params.page));
  qs.set('pageSize', String(params.pageSize));
  if (params.search.trim()) qs.set('search', params.search.trim());
  if (params.dateFrom) qs.set('dateFrom', new Date(params.dateFrom).toISOString());
  if (params.dateTo) qs.set('dateTo', new Date(params.dateTo).toISOString());

  const res = await fetch(`${API_BASE}?${qs.toString()}`, { credentials: 'include' });
  if (!res.ok) {
    const body = await res.json().catch(() => ({}));
    throw Object.assign(new Error(body.error || 'Failed to load communication logs.'), {
      status: res.status,
      data: body,
    });
  }
  return res.json();
}

function ownerRoleTone(role: CommunicationLogItem['ownerType']): 'info' | 'teal' | 'navy' {
  if (role === 'clinic') return 'info';
  if (role === 'patient') return 'teal';
  return 'navy';
}

function OwnerRoleIcon({ role }: { role: CommunicationLogItem['ownerType'] }) {
  if (role === 'clinic') return <Building2 className="h-3 w-3" />;
  if (role === 'patient') return <User className="h-3 w-3" />;
  return <ShieldCheck className="h-3 w-3" />;
}

function statusTone(status: CommunicationLogItem['status']): 'success' | 'failure' | 'warning' {
  if (status === 'sent') return 'success';
  if (status === 'failed') return 'failure';
  return 'warning';
}

export default function CommunicationLogsPage() {
  const [channel, setChannel] = useState<'all' | 'sms' | 'email'>('all');
  const [ownerType, setOwnerType] = useState<'all' | 'clinic' | 'patient' | 'admin'>('all');
  const [status, setStatus] = useState<'all' | 'sent' | 'failed' | 'queued'>('all');
  const [search, setSearch] = useState('');
  const [dateFrom, setDateFrom] = useState('');
  const [dateTo, setDateTo] = useState('');
  const [page, setPage] = useState(1);
  const pageSize = 25;

  const [selectedLog, setSelectedLog] = useState<CommunicationLogItem | null>(null);

  const queryParams = { channel, ownerType, status, search, dateFrom, dateTo, page, pageSize };

  const { data, isLoading, isError, error, refetch, isFetching } = useQuery({
    queryKey: ['communication-logs', queryParams],
    queryFn: () => fetchCommunicationLogs(queryParams),
  });

  const hasFilters =
    channel !== 'all' ||
    ownerType !== 'all' ||
    status !== 'all' ||
    search.trim() !== '' ||
    dateFrom !== '' ||
    dateTo !== '';

  const resetFilters = () => {
    setChannel('all');
    setOwnerType('all');
    setStatus('all');
    setSearch('');
    setDateFrom('');
    setDateTo('');
    setPage(1);
  };

  const total = data?.total ?? 0;
  const totalPages = Math.max(1, Math.ceil(total / pageSize));
  const summary = data?.summary;

  return (
    <div>
      <PageHeader
        eyebrow="Communications"
        title="Communication Logs"
        description="Track every SMS and Email sent by the system with recipient details, owner role (Clinic, Patient, or Admin), date/time range, and delivery status."
        actions={
          <Button
            type="button"
            variant="outline"
            onClick={() => refetch()}
            disabled={isFetching}
            className="rounded-xl"
            data-testid="button-refresh-comm-logs"
          >
            <RotateCw className={`mr-1.5 h-4 w-4 ${isFetching ? 'animate-spin' : ''}`} />
            Refresh
          </Button>
        }
      />

      {/* Summary metrics */}
      <div className="mb-5 grid gap-4 sm:grid-cols-2 xl:grid-cols-4">
        <StatCard
          label="Total Dispatched"
          value={summary?.total ?? 0}
          hint={`${summary?.totalSms ?? 0} SMS · ${summary?.totalEmail ?? 0} Email`}
          icon={<Mail className="h-4 w-4" />}
          accent="linear-gradient(135deg,#172C83,#315CEB)"
          loading={isLoading}
          testId="stat-comm-total"
        />
        <StatCard
          label="Delivered / Sent"
          value={summary?.totalSent ?? 0}
          hint="Accepted by gateway"
          icon={<CheckCircle2 className="h-4 w-4" />}
          accent="linear-gradient(135deg,#0D9488,#10B981)"
          loading={isLoading}
          testId="stat-comm-sent"
        />
        <StatCard
          label="Failed"
          value={summary?.totalFailed ?? 0}
          hint="Gateway or SMTP errors"
          icon={<XCircle className="h-4 w-4" />}
          accent="linear-gradient(135deg,#E11D48,#F43F5E)"
          loading={isLoading}
          testId="stat-comm-failed"
        />
        <StatCard
          label="SMS vs Email"
          value={`${summary?.totalSms ?? 0} / ${summary?.totalEmail ?? 0}`}
          hint="KIT API SMS / SMTP Email"
          icon={<MessageSquareText className="h-4 w-4" />}
          accent="linear-gradient(135deg,#087DE5,#12BFD0)"
          loading={isLoading}
          testId="stat-comm-split"
        />
      </div>

      {/* Filters Panel */}
      <Panel title="Filters" subtitle="Filter logs by channel, recipient, owner role, date/time range, and status" bodyClass="p-5" className="mb-5">
        <div className="grid gap-3.5 sm:grid-cols-2 lg:grid-cols-6">
          <div className="space-y-1.5 lg:col-span-2">
            <Label htmlFor="comm-log-search" className="text-xs font-semibold text-[#455E87]">
              Search (Email, Mobile, Owner, Template)
            </Label>
            <div className="relative">
              <Search className="pointer-events-none absolute left-3 top-1/2 h-4 w-4 -translate-y-1/2 text-[#718096]" />
              <Input
                id="comm-log-search"
                value={search}
                onChange={(e) => { setSearch(e.target.value); setPage(1); }}
                placeholder="Search email, phone number, or owner name…"
                className="h-10 rounded-xl pl-9"
                data-testid="input-comm-log-search"
              />
            </div>
          </div>

          <div className="space-y-1.5">
            <Label htmlFor="comm-log-channel" className="text-xs font-semibold text-[#455E87]">Channel</Label>
            <Select value={channel} onValueChange={(v) => { setChannel(v as typeof channel); setPage(1); }}>
              <SelectTrigger id="comm-log-channel" className="h-10 rounded-xl" data-testid="select-comm-log-channel">
                <SelectValue />
              </SelectTrigger>
              <SelectContent>
                <SelectItem value="all">All Channels</SelectItem>
                <SelectItem value="sms">SMS</SelectItem>
                <SelectItem value="email">Email</SelectItem>
              </SelectContent>
            </Select>
          </div>

          <div className="space-y-1.5">
            <Label htmlFor="comm-log-owner" className="text-xs font-semibold text-[#455E87]">Owner Type</Label>
            <Select value={ownerType} onValueChange={(v) => { setOwnerType(v as typeof ownerType); setPage(1); }}>
              <SelectTrigger id="comm-log-owner" className="h-10 rounded-xl" data-testid="select-comm-log-owner">
                <SelectValue />
              </SelectTrigger>
              <SelectContent>
                <SelectItem value="all">All Roles</SelectItem>
                <SelectItem value="clinic">Clinic</SelectItem>
                <SelectItem value="patient">Patient</SelectItem>
                <SelectItem value="admin">Admin</SelectItem>
              </SelectContent>
            </Select>
          </div>

          <div className="space-y-1.5">
            <Label htmlFor="comm-log-status" className="text-xs font-semibold text-[#455E87]">Status</Label>
            <Select value={status} onValueChange={(v) => { setStatus(v as typeof status); setPage(1); }}>
              <SelectTrigger id="comm-log-status" className="h-10 rounded-xl" data-testid="select-comm-log-status">
                <SelectValue />
              </SelectTrigger>
              <SelectContent>
                <SelectItem value="all">All Statuses</SelectItem>
                <SelectItem value="sent">Sent</SelectItem>
                <SelectItem value="failed">Failed</SelectItem>
                <SelectItem value="queued">Queued</SelectItem>
              </SelectContent>
            </Select>
          </div>

          <div className="flex items-end">
            {hasFilters && (
              <Button
                type="button"
                variant="outline"
                onClick={resetFilters}
                className="h-10 w-full rounded-xl text-xs"
                data-testid="button-clear-comm-log-filters"
              >
                <X className="mr-1 h-3.5 w-3.5" />
                Clear Filters
              </Button>
            )}
          </div>
        </div>

        <div className="mt-3.5 grid gap-3.5 sm:grid-cols-2 lg:grid-cols-4">
          <div className="space-y-1.5">
            <Label htmlFor="comm-log-from" className="text-xs font-semibold text-[#455E87]">From Date & Time</Label>
            <Input
              id="comm-log-from"
              type="datetime-local"
              value={dateFrom}
              onChange={(e) => { setDateFrom(e.target.value); setPage(1); }}
              className="h-10 rounded-xl font-mono text-xs"
              data-testid="input-comm-log-from"
            />
          </div>
          <div className="space-y-1.5">
            <Label htmlFor="comm-log-to" className="text-xs font-semibold text-[#455E87]">To Date & Time</Label>
            <Input
              id="comm-log-to"
              type="datetime-local"
              value={dateTo}
              onChange={(e) => { setDateTo(e.target.value); setPage(1); }}
              className="h-10 rounded-xl font-mono text-xs"
              data-testid="input-comm-log-to"
            />
          </div>
        </div>
      </Panel>

      {/* Logs Table */}
      <Panel
        title="Delivery History"
        subtitle={`Showing ${data?.items.length ?? 0} of ${total} matching records`}
      >
        {isLoading ? (
          <TableSkeleton rows={6} cols={8} />
        ) : isError ? (
          <ErrorState message={(error as Error)?.message || 'Failed to load logs.'} onRetry={() => refetch()} />
        ) : !data || data.items.length === 0 ? (
          <EmptyState
            title="No communication logs found"
            description={hasFilters ? 'Try clearing or widening your filters to see more results.' : 'SMS and Email messages sent from DigiQ will appear here automatically.'}
          />
        ) : (
          <>
            <div className="overflow-x-auto">
              <table className="w-full min-w-[880px] text-left text-[13px]">
                <thead>
                  <tr className="border-b border-[#E6ECF7] bg-[#F8FAFE] text-[11px] font-bold uppercase tracking-wider text-[#5A6B89]">
                    <th className="px-4 py-3">Date & Time</th>
                    <th className="px-4 py-3">Channel</th>
                    <th className="px-4 py-3">Email / Mobile</th>
                    <th className="px-4 py-3">Owner Name</th>
                    <th className="px-4 py-3">Role</th>
                    <th className="px-4 py-3">Template / Subject</th>
                    <th className="px-4 py-3">Status</th>
                    <th className="px-4 py-3 text-right">Details</th>
                  </tr>
                </thead>
                <tbody className="divide-y divide-[#EEF2FA]">
                  {data.items.map((log) => (
                    <tr key={log.id} className="transition-colors hover:bg-[#F7FAFF]" data-testid={`row-comm-log-${log.id}`}>
                      <td className="whitespace-nowrap px-4 py-3 font-mono text-[12px] text-[#5A6B89]">
                        <span className="inline-flex items-center gap-1.5">
                          <Clock className="h-3.5 w-3.5 text-[#94A3B8]" />
                          {fmtDateTime(log.createdAt)}
                        </span>
                      </td>
                      <td className="whitespace-nowrap px-4 py-3">
                        <span
                          className={`inline-flex items-center gap-1.5 rounded-lg px-2.5 py-1 text-[11.5px] font-semibold uppercase ${
                            log.channel === 'sms'
                              ? 'bg-[#E3F8FA] text-[#0B8E9B]'
                              : 'bg-[#EAF3FF] text-[#172C83]'
                          }`}
                        >
                          {log.channel === 'sms' ? <MessageSquareText className="h-3.5 w-3.5" /> : <Mail className="h-3.5 w-3.5" />}
                          {log.channel}
                        </span>
                      </td>
                      <td className="px-4 py-3 font-mono text-[12.5px] font-medium text-[#172B4D]">
                        {log.recipient}
                      </td>
                      <td className="px-4 py-3 font-semibold text-[#172B4D]">
                        {log.ownerName}
                      </td>
                      <td className="whitespace-nowrap px-4 py-3">
                        <StatusPill tone={ownerRoleTone(log.ownerType)} dot={false}>
                          <OwnerRoleIcon role={log.ownerType} />
                          {log.ownerType}
                        </StatusPill>
                      </td>
                      <td className="max-w-[240px] px-4 py-3">
                        <div className="truncate font-medium text-[#172B4D]">
                          {log.subject || log.templateKey || '—'}
                        </div>
                        {log.templateKey && log.subject && (
                          <div className="truncate font-mono text-[11px] text-[#718096]">{log.templateKey}</div>
                        )}
                      </td>
                      <td className="whitespace-nowrap px-4 py-3">
                        <StatusPill tone={statusTone(log.status)}>
                          {log.status}
                        </StatusPill>
                      </td>
                      <td className="whitespace-nowrap px-4 py-3 text-right">
                        <Button
                          type="button"
                          size="sm"
                          variant="ghost"
                          onClick={() => setSelectedLog(log)}
                          className="h-8 rounded-lg text-xs text-[#315CEB] hover:bg-[#EAF3FF]"
                          data-testid={`button-view-comm-log-${log.id}`}
                        >
                          <Eye className="mr-1 h-3.5 w-3.5" />
                          View
                        </Button>
                      </td>
                    </tr>
                  ))}
                </tbody>
              </table>
            </div>

            {totalPages > 1 && (
              <div className="flex items-center justify-between border-t border-[#E6ECF7] px-5 py-3 text-xs text-[#5A6B89]">
                <span>Page {page} of {totalPages} ({total} total)</span>
                <div className="flex items-center gap-2">
                  <Button
                    type="button"
                    size="sm"
                    variant="outline"
                    disabled={page <= 1}
                    onClick={() => setPage((p) => Math.max(1, p - 1))}
                    className="h-8 rounded-lg"
                  >
                    <ChevronLeft className="mr-1 h-3.5 w-3.5" /> Prev
                  </Button>
                  <Button
                    type="button"
                    size="sm"
                    variant="outline"
                    disabled={page >= totalPages}
                    onClick={() => setPage((p) => Math.min(totalPages, p + 1))}
                    className="h-8 rounded-lg"
                  >
                    Next <ChevronRight className="ml-1 h-3.5 w-3.5" />
                  </Button>
                </div>
              </div>
            )}
          </>
        )}
      </Panel>

      {/* Log Detail Dialog */}
      <Dialog open={Boolean(selectedLog)} onOpenChange={(o) => !o && setSelectedLog(null)}>
        <DialogContent className="max-w-xl rounded-2xl">
          <DialogHeader>
            <DialogTitle className="flex items-center gap-2 text-[#172B4D]">
              {selectedLog?.channel === 'sms' ? 'SMS' : 'Email'} Delivery Details
              {selectedLog && <StatusPill tone={statusTone(selectedLog.status)}>{selectedLog.status}</StatusPill>}
            </DialogTitle>
            <DialogDescription>
              {selectedLog ? `${fmtDateTime(selectedLog.createdAt)} · Provider: ${selectedLog.provider || '—'}` : ''}
            </DialogDescription>
          </DialogHeader>
          {selectedLog && (
            <div className="space-y-3 text-[13px]">
              <div className="grid gap-3 rounded-xl border border-[#E2EAF6] bg-[#F8FAFE] p-3.5 sm:grid-cols-2">
                <div>
                  <div className="text-[11px] font-semibold uppercase tracking-wider text-[#718096]">Recipient</div>
                  <div className="mt-0.5 font-mono font-semibold text-[#172B4D]">{selectedLog.recipient}</div>
                </div>
                <div>
                  <div className="text-[11px] font-semibold uppercase tracking-wider text-[#718096]">Owner</div>
                  <div className="mt-0.5 flex items-center gap-2 font-semibold text-[#172B4D]">
                    <span>{selectedLog.ownerName}</span>
                    <StatusPill tone={ownerRoleTone(selectedLog.ownerType)} dot={false}>
                      {selectedLog.ownerType}
                    </StatusPill>
                  </div>
                </div>
                {selectedLog.templateKey && (
                  <div>
                    <div className="text-[11px] font-semibold uppercase tracking-wider text-[#718096]">Template Key</div>
                    <div className="mt-0.5 font-mono text-[#172B4D]">{selectedLog.templateKey}</div>
                  </div>
                )}
                {selectedLog.subject && (
                  <div className="sm:col-span-2">
                    <div className="text-[11px] font-semibold uppercase tracking-wider text-[#718096]">Subject</div>
                    <div className="mt-0.5 font-medium text-[#172B4D]">{selectedLog.subject}</div>
                  </div>
                )}
              </div>

              {selectedLog.messagePreview && (
                <div>
                  <div className="mb-1 text-[11px] font-semibold uppercase tracking-wider text-[#718096]">Message Preview</div>
                  <div className="max-h-48 overflow-auto whitespace-pre-wrap rounded-xl border border-[#E2EAF6] bg-white p-3 text-[12.5px] leading-relaxed text-[#334155]">
                    {selectedLog.messagePreview}
                  </div>
                </div>
              )}

              {selectedLog.errorMessage && (
                <div>
                  <div className="mb-1 text-[11px] font-semibold uppercase tracking-wider text-rose-600">Error</div>
                  <div className="rounded-xl border border-rose-200 bg-rose-50 p-3 font-mono text-[12px] text-rose-800">
                    {selectedLog.errorMessage}
                  </div>
                </div>
              )}

              {selectedLog.gatewayResponse && (
                <div>
                  <div className="mb-1 text-[11px] font-semibold uppercase tracking-wider text-[#718096]">Gateway Response</div>
                  <div className="max-h-32 overflow-auto rounded-xl border border-[#E2EAF6] bg-[#F8FAFE] p-3 font-mono text-[11.5px] text-[#475569]">
                    {selectedLog.gatewayResponse}
                  </div>
                </div>
              )}
            </div>
          )}
        </DialogContent>
      </Dialog>
    </div>
  );
}
