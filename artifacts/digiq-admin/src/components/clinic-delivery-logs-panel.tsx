import { useEffect, useState } from 'react';
import {
  AlertCircle,
  CheckCircle2,
  ChevronLeft,
  ChevronRight,
  Clock,
  Mail,
  MessageSquare,
  RotateCw,
  Search,
  Send,
  X,
} from 'lucide-react';
import { Button } from '@/components/ui/button';
import { Input } from '@/components/ui/input';
import { cn } from '@/lib/utils';
import {
  clinicApi,
  type ClinicCommunicationLogItem,
  type ClinicCommunicationLogsResponse,
} from '@/lib/clinic-api';

function fmtIstDateTime(iso: string | null | undefined): string {
  if (!iso) return '—';
  const d = new Date(iso);
  if (Number.isNaN(d.getTime())) return '—';
  return d.toLocaleString('en-IN', {
    day: '2-digit',
    month: 'short',
    year: 'numeric',
    hour: '2-digit',
    minute: '2-digit',
    hour12: true,
    timeZone: 'Asia/Kolkata',
  });
}

function ownerTypeLabel(t: ClinicCommunicationLogItem['ownerType']): string {
  if (t === 'patient') return 'Patient';
  if (t === 'doctor') return 'Doctor';
  if (t === 'clinic') return 'Clinic';
  return 'Admin';
}

export function ClinicDeliveryLogsPanel({
  selectedMonth,
  onMonthChange,
}: {
  selectedMonth: string;
  onMonthChange?: (month: string) => void;
}) {
  const [channel, setChannel] = useState<'all' | 'sms' | 'email'>('all');
  const [status, setStatus] = useState<'all' | 'sent' | 'failed' | 'queued'>('all');
  const [searchInput, setSearchInput] = useState('');
  const [debouncedSearch, setDebouncedSearch] = useState('');
  const [page, setPage] = useState(1);
  const pageSize = 15;

  const [data, setData] = useState<ClinicCommunicationLogsResponse | null>(null);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState<string | null>(null);
  const [reloadTick, setReloadTick] = useState(0);

  useEffect(() => {
    const timer = window.setTimeout(() => {
      setDebouncedSearch(searchInput.trim());
      setPage(1);
    }, 250);
    return () => window.clearTimeout(timer);
  }, [searchInput]);

  useEffect(() => {
    setPage(1);
  }, [selectedMonth, channel, status]);

  useEffect(() => {
    let cancelled = false;
    setLoading(true);
    setError(null);
    clinicApi
      .getCommunicationLogs({
        channel,
        status,
        month: selectedMonth || undefined,
        search: debouncedSearch || undefined,
        page,
        pageSize,
      })
      .then((res) => {
        if (!cancelled) setData(res);
      })
      .catch((err) => {
        if (!cancelled) {
          setError(err instanceof Error ? err.message : 'Unable to load SMS & Email delivery logs.');
        }
      })
      .finally(() => {
        if (!cancelled) setLoading(false);
      });

    return () => {
      cancelled = true;
    };
  }, [selectedMonth, channel, status, debouncedSearch, page, reloadTick]);

  const items = data?.items ?? [];
  const total = data?.total ?? 0;
  const totalPages = Math.max(1, Math.ceil(total / pageSize));
  const summary = data?.summary;
  const hasFilters = channel !== 'all' || status !== 'all' || searchInput.trim() !== '';

  return (
    <div
      className="space-y-4 rounded-2xl border border-[#DCE6F7] bg-white/95 p-4 shadow-xs sm:p-5"
      data-testid="clinic-delivery-logs-panel"
    >
      {/* Header */}
      <div className="flex flex-wrap items-center justify-between gap-3">
        <div className="flex items-center gap-3">
          <div className="grid h-10 w-10 place-items-center rounded-xl bg-gradient-to-br from-[#0B8E9B] to-[#087DE5] text-white shadow-xs">
            <Send className="h-4.5 w-4.5" />
          </div>
          <div>
            <h3 className="text-sm font-extrabold text-[#172B4D]">
              SMS &amp; Email Triggered Log
            </h3>
            <p className="text-xs text-[#718096]">
              Every SMS and Email dispatched for your clinic, showing recipient, contact name, event, and delivery status.
            </p>
          </div>
        </div>

        <div className="flex flex-wrap items-center gap-2">
          {onMonthChange && (
            <Input
              type="month"
              value={selectedMonth}
              onChange={(e) => {
                if (e.target.value) onMonthChange(e.target.value);
              }}
              className="h-9 w-38 rounded-xl border-[#DCE6F7] bg-white text-xs font-semibold text-[#172B4D]"
              data-testid="input-delivery-logs-month"
            />
          )}
          <Button
            type="button"
            variant="outline"
            size="sm"
            onClick={() => setReloadTick((n) => n + 1)}
            disabled={loading}
            className="h-9 rounded-xl border-[#DCE6F7] text-xs font-bold text-[#172C83]"
            data-testid="button-refresh-delivery-logs"
          >
            <RotateCw className={cn('mr-1.5 h-3.5 w-3.5', loading && 'animate-spin')} />
            Refresh
          </Button>
        </div>
      </div>

      {/* Summary strip */}
      <div className="grid grid-cols-2 gap-2.5 sm:grid-cols-4">
        <div className="rounded-xl border border-[#E6ECF7] bg-[#F8FAFF] px-3 py-2">
          <div className="text-[10.5px] font-bold uppercase tracking-wider text-[#5F6F86]">
            Total Triggered
          </div>
          <div className="mt-0.5 font-mono text-lg font-extrabold text-[#172B4D] tabular-nums" data-testid="delivery-logs-summary-total">
            {(summary?.total ?? 0).toLocaleString('en-IN')}
          </div>
        </div>
        <div className="rounded-xl border border-[#E6ECF7] bg-[#F8FAFF] px-3 py-2">
          <div className="flex items-center gap-1 text-[10.5px] font-bold uppercase tracking-wider text-[#5F6F86]">
            <MessageSquare className="h-3 w-3 text-[#315CEB]" />
            SMS
          </div>
          <div className="mt-0.5 font-mono text-lg font-extrabold text-[#172C83] tabular-nums" data-testid="delivery-logs-summary-sms">
            {(summary?.totalSms ?? 0).toLocaleString('en-IN')}
          </div>
        </div>
        <div className="rounded-xl border border-[#E6ECF7] bg-[#F8FAFF] px-3 py-2">
          <div className="flex items-center gap-1 text-[10.5px] font-bold uppercase tracking-wider text-[#5F6F86]">
            <Mail className="h-3 w-3 text-[#0B8E9B]" />
            Email
          </div>
          <div className="mt-0.5 font-mono text-lg font-extrabold text-[#0A7D8C] tabular-nums" data-testid="delivery-logs-summary-email">
            {(summary?.totalEmail ?? 0).toLocaleString('en-IN')}
          </div>
        </div>
        <div className="rounded-xl border border-[#E6ECF7] bg-[#F8FAFF] px-3 py-2">
          <div className="text-[10.5px] font-bold uppercase tracking-wider text-[#5F6F86]">
            Sent / Failed
          </div>
          <div className="mt-0.5 flex items-baseline gap-1.5 font-mono text-lg font-extrabold tabular-nums">
            <span className="text-emerald-700">{(summary?.totalSent ?? 0).toLocaleString('en-IN')}</span>
            <span className="text-xs font-normal text-[#718096]">/</span>
            <span className={cn((summary?.totalFailed ?? 0) > 0 ? 'text-rose-600' : 'text-[#718096]')}>
              {(summary?.totalFailed ?? 0).toLocaleString('en-IN')}
            </span>
          </div>
        </div>
      </div>

      {/* Filters */}
      <div className="flex flex-wrap items-center gap-2.5">
        <div className="relative min-w-[220px] flex-1">
          <Search className="pointer-events-none absolute left-3 top-1/2 h-3.5 w-3.5 -translate-y-1/2 text-[#718096]" />
          <Input
            type="text"
            value={searchInput}
            onChange={(e) => setSearchInput(e.target.value)}
            placeholder="Search by recipient phone/email, contact name, or event…"
            className="h-9 rounded-xl border-[#DCE6F7] pl-8.5 text-xs"
            data-testid="input-delivery-logs-search"
          />
        </div>

        <select
          value={channel}
          onChange={(e) => setChannel(e.target.value as 'all' | 'sms' | 'email')}
          className="h-9 rounded-xl border border-[#DCE6F7] bg-white px-3 text-xs font-semibold text-[#172B4D]"
          data-testid="select-delivery-logs-channel"
        >
          <option value="all">All Channels</option>
          <option value="sms">SMS Only</option>
          <option value="email">Email Only</option>
        </select>

        <select
          value={status}
          onChange={(e) => setStatus(e.target.value as 'all' | 'sent' | 'failed' | 'queued')}
          className="h-9 rounded-xl border border-[#DCE6F7] bg-white px-3 text-xs font-semibold text-[#172B4D]"
          data-testid="select-delivery-logs-status"
        >
          <option value="all">All Statuses</option>
          <option value="sent">Sent</option>
          <option value="failed">Failed</option>
          <option value="queued">Queued</option>
        </select>

        {hasFilters && (
          <Button
            type="button"
            variant="ghost"
            size="sm"
            onClick={() => {
              setChannel('all');
              setStatus('all');
              setSearchInput('');
            }}
            className="h-9 rounded-xl text-xs font-semibold text-[#5F6F86]"
            data-testid="button-clear-delivery-logs-filters"
          >
            <X className="mr-1 h-3.5 w-3.5" />
            Clear
          </Button>
        )}
      </div>

      {/* Table */}
      {error ? (
        <div
          role="alert"
          className="flex items-center gap-2 rounded-xl border border-rose-200 bg-rose-50 px-3.5 py-3 text-xs font-semibold text-rose-700"
        >
          <AlertCircle className="h-4 w-4 shrink-0" />
          <span>{error}</span>
        </div>
      ) : loading && items.length === 0 ? (
        <div className="space-y-2">
          {[1, 2, 3, 4].map((n) => (
            <div key={n} className="h-12 animate-pulse rounded-xl bg-[#F4F8FF]" />
          ))}
        </div>
      ) : items.length === 0 ? (
        <div className="rounded-xl border border-dashed border-[#DCE6F7] bg-[#FAFCFF] px-4 py-8 text-center">
          <Send className="mx-auto h-6 w-6 text-[#94A3B8]" />
          <div className="mt-2 text-xs font-bold text-[#172B4D]">
            No SMS or Email deliveries found
          </div>
          <p className="mt-0.5 text-[11.5px] text-[#718096]">
            {hasFilters
              ? 'Try clearing your channel, status, or search filter.'
              : 'Triggered booking confirmations, OTPs, and reminders for this month will appear here.'}
          </p>
        </div>
      ) : (
        <div className="overflow-x-auto rounded-xl border border-[#E6ECF7]">
          <table className="w-full min-w-[720px] border-collapse text-left text-xs">
            <thead>
              <tr className="border-b border-[#E6ECF7] bg-[#F8FAFF] text-[10.5px] font-extrabold uppercase tracking-wider text-[#5F6F86]">
                <th className="px-3.5 py-2.5">Timestamp (IST)</th>
                <th className="px-3.5 py-2.5">Channel</th>
                <th className="px-3.5 py-2.5">Sent To (Contact)</th>
                <th className="px-3.5 py-2.5">Recipient</th>
                <th className="px-3.5 py-2.5">Event / Message</th>
                <th className="px-3.5 py-2.5 text-right">Status</th>
              </tr>
            </thead>
            <tbody className="divide-y divide-[#EEF4FF] bg-white">
              {items.map((row) => (
                <tr key={row.id} className="hover:bg-[#F9FBFF]" data-testid={`delivery-log-row-${row.id}`}>
                  <td className="whitespace-nowrap px-3.5 py-2.5 font-mono text-[11px] text-[#5F6F86]">
                    {fmtIstDateTime(row.createdAt)}
                  </td>
                  <td className="whitespace-nowrap px-3.5 py-2.5">
                    <span
                      className={cn(
                        'inline-flex items-center gap-1 rounded-lg px-2 py-0.5 text-[10.5px] font-extrabold uppercase',
                        row.channel === 'sms'
                          ? 'bg-sky-50 text-sky-700 ring-1 ring-sky-200/70'
                          : 'bg-indigo-50 text-indigo-700 ring-1 ring-indigo-200/70',
                      )}
                    >
                      {row.channel === 'sms' ? (
                        <MessageSquare className="h-3 w-3" />
                      ) : (
                        <Mail className="h-3 w-3" />
                      )}
                      {row.channel}
                    </span>
                  </td>
                  <td className="px-3.5 py-2.5">
                    <div className="font-bold text-[#172B4D]">{row.ownerName || '—'}</div>
                    <span className="inline-block rounded bg-[#F1F5FB] px-1.5 py-0.2 text-[10px] font-semibold text-[#5F6F86]">
                      {ownerTypeLabel(row.ownerType)}
                    </span>
                  </td>
                  <td className="whitespace-nowrap px-3.5 py-2.5 font-mono text-[11.5px] font-semibold text-[#172C83]">
                    {row.recipient}
                  </td>
                  <td className="max-w-[260px] px-3.5 py-2.5">
                    <div className="font-bold text-[#172B4D]">{row.eventLabel}</div>
                    {(row.subject || row.messagePreview) && (
                      <p className="truncate text-[11px] text-[#5F6F86]" title={row.subject || row.messagePreview}>
                        {row.subject || row.messagePreview}
                      </p>
                    )}
                    {row.status === 'failed' && row.errorMessage && (
                      <p className="truncate text-[10.5px] font-semibold text-rose-600" title={row.errorMessage}>
                        {row.errorMessage}
                      </p>
                    )}
                  </td>
                  <td className="whitespace-nowrap px-3.5 py-2.5 text-right">
                    <span
                      className={cn(
                        'inline-flex items-center gap-1 rounded-full px-2.5 py-0.5 text-[10.5px] font-bold ring-1',
                        row.status === 'sent'
                          ? 'bg-emerald-50 text-emerald-700 ring-emerald-200'
                          : row.status === 'failed'
                            ? 'bg-rose-50 text-rose-700 ring-rose-200'
                            : 'bg-amber-50 text-amber-800 ring-amber-200',
                      )}
                    >
                      {row.status === 'sent' ? (
                        <CheckCircle2 className="h-3 w-3" />
                      ) : row.status === 'failed' ? (
                        <AlertCircle className="h-3 w-3" />
                      ) : (
                        <Clock className="h-3 w-3" />
                      )}
                      {row.status}
                    </span>
                  </td>
                </tr>
              ))}
            </tbody>
          </table>
        </div>
      )}

      {/* Pagination */}
      {total > pageSize && (
        <div className="flex flex-wrap items-center justify-between gap-2 pt-1 text-xs text-[#5F6F86]">
          <span>
            Showing {(page - 1) * pageSize + 1}–{Math.min(page * pageSize, total)} of{' '}
            {total.toLocaleString('en-IN')} deliveries
          </span>
          <div className="flex items-center gap-1.5">
            <Button
              type="button"
              variant="outline"
              size="sm"
              disabled={page <= 1 || loading}
              onClick={() => setPage((p) => Math.max(1, p - 1))}
              className="h-8 rounded-lg border-[#DCE6F7] px-2.5 text-xs"
              data-testid="button-delivery-logs-prev"
            >
              <ChevronLeft className="h-3.5 w-3.5" />
              Prev
            </Button>
            <span className="px-2 font-mono text-[11px] font-bold text-[#172B4D]">
              Page {page} / {totalPages}
            </span>
            <Button
              type="button"
              variant="outline"
              size="sm"
              disabled={page >= totalPages || loading}
              onClick={() => setPage((p) => Math.min(totalPages, p + 1))}
              className="h-8 rounded-lg border-[#DCE6F7] px-2.5 text-xs"
              data-testid="button-delivery-logs-next"
            >
              Next
              <ChevronRight className="h-3.5 w-3.5" />
            </Button>
          </div>
        </div>
      )}
    </div>
  );
}
