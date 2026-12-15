import { type ReactNode, useMemo } from 'react';
import {
  Bell,
  Building2,
  CalendarClock,
  ChevronLeft,
  ChevronRight,
  Mail,
  MailOpen,
  MapPin,
  Phone,
  Search,
  Stethoscope,
  Tag,
  User,
  X,
} from 'lucide-react';
import { EmptyState, ErrorState } from '@/components/kit';
import {
  NotificationEventIcon,
  getEventIconBg,
} from '@/components/notifications-bell';
import { Button } from '@/components/ui/button';
import { Input } from '@/components/ui/input';
import {
  Select,
  SelectContent,
  SelectItem,
  SelectTrigger,
  SelectValue,
} from '@/components/ui/select';
import { fmtDateTime } from '@/lib/auth';
import {
  formatRelativeTime,
  getEventLabel,
  getEventTone,
  groupNotificationsByDate,
  type InAppNotificationItem,
  type NotificationStatusFilter,
} from '@/lib/notifications-api';
import { cn } from '@/lib/utils';

export interface NotificationEventFilterOption {
  value: string;
  label: string;
}

const COMPACT_TONE_CLASSES: Record<
  'success' | 'info' | 'warning' | 'failure' | 'teal' | 'navy',
  string
> = {
  success: 'bg-emerald-50 text-emerald-700 ring-emerald-600/15',
  info: 'bg-[#EAF0FE] text-[#2850C8] ring-[#315CEB]/15',
  warning: 'bg-amber-50 text-amber-800 ring-amber-600/20',
  failure: 'bg-rose-50 text-rose-700 ring-rose-600/15',
  teal: 'bg-[#E3F8FA] text-[#0B7C88] ring-[#12BFD0]/25',
  navy: 'bg-[#EEF2FA] text-[#172C83] ring-[#172C83]/15',
};

function containsInsensitive(haystack: string | undefined, needle: string | undefined): boolean {
  if (!haystack || !needle) return false;
  return haystack.toLowerCase().includes(needle.trim().toLowerCase());
}

interface MetaSegment {
  key: string;
  icon?: ReactNode;
  text: string;
  mono?: boolean;
  emphasis?: boolean;
}

function buildCompactDetails(item: InAppNotificationItem): {
  segments: MetaSegment[];
  fallbackMessage: string | null;
} {
  const meta = item.metadata || {};
  const segments: MetaSegment[] = [];

  const isAppointment =
    item.eventType === 'appointment_booked_online' ||
    item.eventType === 'appointment_booked_manual' ||
    item.eventType === 'appointment_cancelled';

  const isSupport =
    item.eventType === 'support_ticket_created' ||
    item.eventType === 'support_ticket_replied' ||
    item.eventType === 'support_ticket_resolved' ||
    item.eventType === 'support_ticket_reopened';

  const isClinicEvent =
    item.eventType === 'clinic_registered' ||
    item.eventType === 'clinic_status_changed' ||
    item.eventType === 'clinic_branch_added' ||
    item.eventType === 'clinic_doctor_added';

  if (isAppointment) {
    if (meta.patientName && !containsInsensitive(item.title, meta.patientName)) {
      segments.push({
        key: 'patient',
        icon: <User className="h-3 w-3 shrink-0 text-[#64748B]" />,
        text: meta.patientName,
        emphasis: true,
      });
    }
    if (meta.patientPhone) {
      segments.push({
        key: 'phone',
        icon: <Phone className="h-3 w-3 shrink-0 text-[#64748B]" />,
        text: meta.patientPhone,
        mono: true,
      });
    }
    if (meta.doctorName) {
      segments.push({
        key: 'doctor',
        icon: <Stethoscope className="h-3 w-3 shrink-0 text-[#0D9488]" />,
        text: meta.doctorName,
        emphasis: true,
      });
    }
    const slotText = [meta.bookingDate, meta.slotDisplay].filter(Boolean).join(', ');
    if (slotText) {
      segments.push({
        key: 'slot',
        icon: <CalendarClock className="h-3 w-3 shrink-0 text-[#315CEB]" />,
        text: slotText,
      });
    }
    if (meta.branchName) {
      segments.push({
        key: 'branch',
        icon: <MapPin className="h-3 w-3 shrink-0 text-[#7C3AED]" />,
        text: meta.branchName,
      });
    }
    if (item.eventType === 'appointment_cancelled') {
      const actor =
        meta.cancelledBy === 'patient'
          ? 'Cancelled by patient'
          : meta.cancelledBy === 'system'
            ? 'Auto-cancelled'
            : meta.cancelledBy
              ? 'Cancelled by staff'
              : null;
      if (actor) {
        segments.push({ key: 'cancelledBy', text: actor });
      }
      if (meta.cancelReason) {
        segments.push({ key: 'cancelReason', text: `Reason: ${meta.cancelReason}` });
      }
    }

    return {
      segments,
      fallbackMessage: segments.length === 0 ? item.message : null,
    };
  }

  if (isClinicEvent) {
    if (meta.clinicName && !containsInsensitive(item.title, meta.clinicName)) {
      segments.push({
        key: 'clinic',
        icon: <Building2 className="h-3 w-3 shrink-0 text-[#315CEB]" />,
        text: meta.clinicName,
        emphasis: true,
      });
    }
    if (meta.branchName && !containsInsensitive(item.title, meta.branchName)) {
      segments.push({
        key: 'branch',
        icon: <MapPin className="h-3 w-3 shrink-0 text-[#315CEB]" />,
        text: `Branch: ${meta.branchName}`,
      });
    }
    if (meta.doctorName) {
      const docText = meta.specialization
        ? `${meta.doctorName} (${meta.specialization})`
        : meta.doctorName;
      segments.push({
        key: 'doctor',
        icon: <Stethoscope className="h-3 w-3 shrink-0 text-[#0D9488]" />,
        text: docText,
        emphasis: true,
      });
    }
    if (meta.clinicType && item.eventType === 'clinic_registered') {
      segments.push({
        key: 'clinicType',
        text: meta.clinicType === 'group' ? 'Group Clinic' : 'Individual Clinic',
      });
    }
    const location = [meta.city, meta.state].filter(Boolean).join(', ');
    if (location) {
      segments.push({
        key: 'location',
        icon: <MapPin className="h-3 w-3 shrink-0 text-[#64748B]" />,
        text: location,
      });
    }
    if (meta.actorName) {
      segments.push({ key: 'actor', text: `by ${meta.actorName}` });
    }
    if (meta.reason) {
      segments.push({ key: 'reason', text: `Reason: ${meta.reason}` });
    }

    return {
      segments,
      fallbackMessage: segments.length === 0 ? item.message : null,
    };
  }

  if (isSupport) {
    if (meta.categoryLabel) {
      segments.push({
        key: 'category',
        icon: <Tag className="h-3 w-3 shrink-0 text-[#64748B]" />,
        text: meta.categoryLabel,
      });
    }
    if (meta.clinicName && !containsInsensitive(item.title, meta.clinicName)) {
      segments.push({
        key: 'clinic',
        icon: <Building2 className="h-3 w-3 shrink-0 text-[#315CEB]" />,
        text: meta.clinicName,
        emphasis: true,
      });
    }
    if (meta.branchName && !containsInsensitive(item.title, meta.branchName)) {
      segments.push({
        key: 'branch',
        icon: <MapPin className="h-3 w-3 shrink-0 text-[#7C3AED]" />,
        text: meta.branchName,
      });
    }
    return {
      segments,
      fallbackMessage: item.message || null,
    };
  }

  if (item.eventType === 'daily_summary_failed') {
    const dateLabel = meta.summaryDateDisplay || meta.summaryDate;
    if (dateLabel) {
      segments.push({
        key: 'summaryDate',
        icon: <CalendarClock className="h-3 w-3 shrink-0 text-[#DC2626]" />,
        text: dateLabel,
        emphasis: true,
      });
    }
    if (typeof meta.failedCount === 'number') {
      const countText =
        typeof meta.sentCount === 'number' && meta.sentCount > 0
          ? `${meta.failedCount} failed, ${meta.sentCount} sent`
          : `${meta.failedCount} failed`;
      segments.push({
        key: 'deliveryCounts',
        text: countText,
      });
    }
    return {
      segments,
      fallbackMessage:
        segments.length > 0 ? 'Open Email Templates to inspect errors and retry' : item.message || null,
    };
  }

  return {
    segments: [],
    fallbackMessage: item.message || null,
  };
}

export interface CompactNotificationRowProps {
  item: InAppNotificationItem;
  rowTestId: string;
  toggleTestId: string;
  isToggling?: boolean;
  onToggleRead: (item: InAppNotificationItem) => void;
  onOpenTarget?: (item: InAppNotificationItem) => void;
}

export function CompactNotificationRow({
  item,
  rowTestId,
  toggleTestId,
  isToggling,
  onToggleRead,
  onOpenTarget,
}: CompactNotificationRowProps) {
  const meta = item.metadata || {};
  const hasLink = Boolean(meta.linkTarget && onOpenTarget);
  const { segments, fallbackMessage } = useMemo(() => buildCompactDetails(item), [item]);
  const eventTone = getEventTone(item.eventType);
  const fullTimestamp = item.createdAt ? fmtDateTime(item.createdAt) : '';

  function handleActivate() {
    if (hasLink && onOpenTarget) {
      onOpenTarget(item);
    }
  }

  return (
    <div
      data-testid={rowTestId}
      role={hasLink ? 'button' : undefined}
      tabIndex={hasLink ? 0 : undefined}
      onClick={hasLink ? handleActivate : undefined}
      onKeyDown={
        hasLink
          ? (e) => {
              if (e.target !== e.currentTarget) return;
              if (e.key === 'Enter' || e.key === ' ') {
                e.preventDefault();
                handleActivate();
              }
            }
          : undefined
      }
      className={cn(
        'group relative flex items-start gap-2.5 px-3 py-2.5 transition-colors sm:items-center sm:gap-3 sm:px-4',
        !item.isRead
          ? 'bg-[#F4F8FF]/90 hover:bg-[#EAF3FF]/80'
          : 'bg-white hover:bg-[#F8FAFE]',
        hasLink && 'cursor-pointer focus:outline-none focus-visible:bg-[#EAF3FF]',
      )}
    >
      {/* Left unread rail + dot */}
      <div className="mt-2.5 flex w-2 shrink-0 items-center justify-center sm:mt-0">
        {!item.isRead && (
          <span
            className="h-2 w-2 rounded-full bg-[#315CEB] ring-2 ring-[#315CEB]/20"
            title="Unread"
            aria-label="Unread"
          />
        )}
      </div>

      {/* Compact Event Icon */}
      <div
        className={cn(
          'mt-0.5 flex h-8 w-8 shrink-0 items-center justify-center rounded-lg border sm:mt-0',
          getEventIconBg(item.eventType),
        )}
      >
        <NotificationEventIcon eventType={item.eventType} className="h-4 w-4" />
      </div>

      {/* Two-line scannable body */}
      <div className="min-w-0 flex-1">
        {/* Line 1: Title + Event Tag + Key Code */}
        <div className="flex flex-wrap items-center gap-x-2 gap-y-1">
          <h3
            className={cn(
              'min-w-0 truncate text-[13px] leading-snug text-[#172B4D]',
              !item.isRead ? 'font-bold' : 'font-semibold text-[#2D3D59]',
            )}
          >
            {item.title}
          </h3>
          <span
            className={cn(
              'inline-flex shrink-0 items-center whitespace-nowrap rounded-md px-1.5 py-0.5 text-[10px] font-semibold ring-1 ring-inset',
              COMPACT_TONE_CLASSES[eventTone],
            )}
          >
            {getEventLabel(item.eventType)}
          </span>
          {meta.tokenCode && !containsInsensitive(item.title, meta.tokenCode) && (
            <span className="inline-flex shrink-0 items-center rounded-md bg-[#172C83] px-1.5 py-0.5 font-mono text-[10px] font-bold text-white">
              {meta.tokenCode}
            </span>
          )}
          {meta.ticketNumber && !containsInsensitive(item.title, meta.ticketNumber) && (
            <span className="inline-flex shrink-0 items-center rounded-md bg-[#E8F1FF] px-1.5 py-0.5 font-mono text-[10px] font-bold text-[#172C83]">
              {meta.ticketNumber}
            </span>
          )}
          {meta.previousStatus && meta.newStatus && (
            <span className="inline-flex shrink-0 items-center rounded-md bg-amber-50 px-1.5 py-0.5 font-mono text-[10px] font-semibold text-amber-800 ring-1 ring-inset ring-amber-600/20">
              {meta.previousStatus} → {meta.newStatus}
            </span>
          )}
        </div>

        {/* Line 2: Deduplicated metadata or concise message */}
        <div className="mt-0.5 flex flex-wrap items-center gap-x-1.5 gap-y-0.5 text-[11.5px] leading-snug text-[#5A6A85]">
          {segments.map((seg, idx) => (
            <span key={seg.key} className="inline-flex min-w-0 items-center gap-1">
              {idx > 0 && (
                <span className="mr-0.5 text-[#CBD5E1]" aria-hidden="true">
                  ·
                </span>
              )}
              {seg.icon}
              <span
                className={cn(
                  'truncate max-w-[180px] sm:max-w-[340px]',
                  seg.mono && 'font-mono text-[11px]',
                  seg.emphasis && 'font-medium text-[#334155]',
                )}
              >
                {seg.text}
              </span>
            </span>
          ))}
          {fallbackMessage && (
            <span
              className={cn(
                'line-clamp-1 min-w-0 text-[#5A6A85]',
                segments.length > 0 && 'before:mr-1.5 before:text-[#CBD5E1] before:content-["·"]',
              )}
            >
              {fallbackMessage}
            </span>
          )}
        </div>
      </div>

      {/* Right: Timestamp + Read Toggle + Link Chevron */}
      <div className="flex shrink-0 items-center gap-1.5 self-start pt-0.5 sm:self-center sm:pt-0">
        <span
          title={fullTimestamp}
          className="whitespace-nowrap text-[11px] font-medium tabular-nums text-[#64748B]"
        >
          {formatRelativeTime(item.createdAt)}
        </span>

        <button
          type="button"
          disabled={isToggling}
          onClick={(e) => {
            e.stopPropagation();
            onToggleRead(item);
          }}
          title={item.isRead ? 'Mark as unread' : 'Mark as read'}
          aria-label={item.isRead ? 'Mark as unread' : 'Mark as read'}
          data-testid={toggleTestId}
          className={cn(
            'inline-flex h-7 w-7 items-center justify-center rounded-lg border border-transparent text-[#64748B] transition-colors hover:border-[#DCE6F7] hover:bg-white hover:text-[#172C83] disabled:opacity-45',
            !item.isRead && 'text-[#315CEB]',
          )}
        >
          {item.isRead ? (
            <Mail className="h-3.5 w-3.5" />
          ) : (
            <MailOpen className="h-3.5 w-3.5" />
          )}
        </button>

        {hasLink && (
          <ChevronRight
            className="hidden h-3.5 w-3.5 text-[#94A3B8] transition-transform group-hover:translate-x-0.5 group-hover:text-[#315CEB] sm:block"
            aria-hidden="true"
          />
        )}
      </div>
    </div>
  );
}

export interface NotificationInboxToolbarProps {
  statusFilter: NotificationStatusFilter;
  onStatusChange: (status: NotificationStatusFilter) => void;
  totalAll: number;
  unreadCount: number;
  readCount: number;
  eventType: string;
  onEventTypeChange: (value: string) => void;
  eventOptions: NotificationEventFilterOption[];
  search: string;
  onSearchChange: (value: string) => void;
  searchPlaceholder: string;
  tabTestIdPrefix: string;
  countTestIds?: {
    all?: string;
    unread?: string;
    read?: string;
  };
  eventSelectTestId: string;
  searchInputTestId: string;
}

export function NotificationInboxToolbar({
  statusFilter,
  onStatusChange,
  totalAll,
  unreadCount,
  readCount,
  eventType,
  onEventTypeChange,
  eventOptions,
  search,
  onSearchChange,
  searchPlaceholder,
  tabTestIdPrefix,
  countTestIds,
  eventSelectTestId,
  searchInputTestId,
}: NotificationInboxToolbarProps) {
  const tabCounts: Record<NotificationStatusFilter, number> = {
    all: totalAll,
    unread: unreadCount,
    read: readCount,
  };

  return (
    <div className="flex flex-col gap-2.5 border-b border-[#E6ECF7] bg-[#FAFBFD] px-3 py-2.5 sm:px-4 lg:flex-row lg:items-center lg:justify-between">
      {/* Status Tabs with inline counts */}
      <div className="inline-flex max-w-full items-center gap-0.5 overflow-x-auto rounded-xl border border-[#DCE6F7] bg-white p-0.5">
        {(['all', 'unread', 'read'] as NotificationStatusFilter[]).map((tab) => {
          const active = statusFilter === tab;
          const count = tabCounts[tab];
          const countTestId = countTestIds?.[tab];
          return (
            <button
              key={tab}
              type="button"
              onClick={() => onStatusChange(tab)}
              data-testid={`${tabTestIdPrefix}-${tab}`}
              className={cn(
                'inline-flex items-center gap-1.5 rounded-lg px-2.5 py-1 text-xs font-semibold capitalize transition-colors',
                active
                  ? 'bg-[#172C83] text-white shadow-xs'
                  : 'text-[#4A5975] hover:bg-[#F1F5FD] hover:text-[#172C83]',
              )}
            >
              <span>{tab}</span>
              <span
                data-testid={countTestId}
                className={cn(
                  'rounded-full px-1.5 py-0.2 text-[10px] font-bold tabular-nums',
                  active
                    ? 'bg-white/20 text-white'
                    : tab === 'unread' && count > 0
                      ? 'bg-[#E8F1FF] text-[#172C83]'
                      : 'bg-[#F1F5FD] text-[#64748B]',
                )}
              >
                {count}
              </span>
            </button>
          );
        })}
      </div>

      {/* Event Type Select + Search */}
      <div className="flex flex-col gap-2 sm:flex-row sm:items-center">
        <Select value={eventType} onValueChange={onEventTypeChange}>
          <SelectTrigger
            className="h-8 w-full rounded-lg border-[#DCE6F7] bg-white text-xs sm:w-[205px]"
            data-testid={eventSelectTestId}
          >
            <SelectValue placeholder="Filter by event" />
          </SelectTrigger>
          <SelectContent>
            {eventOptions.map((opt) => (
              <SelectItem key={opt.value} value={opt.value} className="text-xs">
                {opt.label}
              </SelectItem>
            ))}
          </SelectContent>
        </Select>

        <div className="relative w-full sm:w-[230px]">
          <Search className="pointer-events-none absolute left-2.5 top-1/2 h-3.5 w-3.5 -translate-y-1/2 text-[#718096]" />
          <Input
            value={search}
            onChange={(e) => onSearchChange(e.target.value)}
            placeholder={searchPlaceholder}
            className="h-8 rounded-lg border-[#DCE6F7] bg-white pl-8 pr-7 text-xs"
            data-testid={searchInputTestId}
          />
          {search && (
            <button
              type="button"
              onClick={() => onSearchChange('')}
              aria-label="Clear search"
              className="absolute right-2 top-1/2 -translate-y-1/2 rounded p-0.5 text-[#94A3B8] hover:text-[#4A5975]"
            >
              <X className="h-3 w-3" />
            </button>
          )}
        </div>
      </div>
    </div>
  );
}

export interface NotificationInboxListProps {
  items: InAppNotificationItem[];
  isLoading: boolean;
  isError: boolean;
  errorMessage?: string;
  onRetry: () => void;
  emptyTitle: string;
  emptyDescription: string;
  rowTestIdPrefix: string;
  toggleTestIdPrefix: string;
  isToggling?: boolean;
  onToggleRead: (item: InAppNotificationItem) => void;
  onOpenTarget?: (item: InAppNotificationItem) => void;
  page: number;
  totalPages: number;
  total: number;
  onPageChange: (nextPage: number) => void;
}

export function NotificationInboxList({
  items,
  isLoading,
  isError,
  errorMessage,
  onRetry,
  emptyTitle,
  emptyDescription,
  rowTestIdPrefix,
  toggleTestIdPrefix,
  isToggling,
  onToggleRead,
  onOpenTarget,
  page,
  totalPages,
  total,
  onPageChange,
}: NotificationInboxListProps) {
  const groups = useMemo(() => groupNotificationsByDate(items), [items]);

  if (isLoading) {
    return (
      <div className="divide-y divide-[#EEF2FA]">
        {[1, 2, 3, 4, 5, 6].map((i) => (
          <div key={i} className="flex items-center gap-3 px-4 py-3">
            <div className="h-2 w-2 rounded-full bg-[#E6ECF7]" />
            <div className="h-8 w-8 shrink-0 animate-pulse rounded-lg bg-[#EEF2FA]" />
            <div className="min-w-0 flex-1 space-y-1.5">
              <div className="h-3.5 w-2/5 animate-pulse rounded bg-[#EEF2FA]" />
              <div className="h-3 w-3/5 animate-pulse rounded bg-[#F4F7FC]" />
            </div>
            <div className="h-3 w-12 animate-pulse rounded bg-[#EEF2FA]" />
          </div>
        ))}
      </div>
    );
  }

  if (isError) {
    return (
      <ErrorState
        message={errorMessage || 'Failed to load notifications.'}
        onRetry={onRetry}
      />
    );
  }

  if (items.length === 0) {
    return (
      <EmptyState
        icon={<Bell className="h-5 w-5" />}
        title={emptyTitle}
        description={emptyDescription}
      />
    );
  }

  return (
    <>
      <div>
        {groups.map((group, groupIdx) => (
          <div
            key={group.label}
            className={cn(groupIdx > 0 && 'border-t border-[#E6ECF7]')}
            data-testid={`notification-group-${group.label.toLowerCase()}`}
          >
            <div className="flex items-center justify-between border-b border-[#EEF2FA] bg-[#F8FAFE] px-3 py-1.5 sm:px-4">
              <span className="text-[11px] font-bold uppercase tracking-[0.12em] text-[#64748B]">
                {group.label}
              </span>
              <span className="text-[10px] font-semibold tabular-nums text-[#94A3B8]">
                {group.items.length}
              </span>
            </div>
            <div className="divide-y divide-[#EEF2FA]">
              {group.items.map((item) => (
                <CompactNotificationRow
                  key={item.id}
                  item={item}
                  rowTestId={`${rowTestIdPrefix}-${item.id}`}
                  toggleTestId={`${toggleTestIdPrefix}-${item.id}`}
                  isToggling={isToggling}
                  onToggleRead={onToggleRead}
                  onOpenTarget={onOpenTarget}
                />
              ))}
            </div>
          </div>
        ))}
      </div>

      {totalPages > 1 && (
        <div className="flex flex-wrap items-center justify-between gap-2 border-t border-[#E6ECF7] bg-[#FAFBFD] px-3 py-2.5 text-xs text-[#64748B] sm:px-4">
          <span>
            Page <strong className="text-[#172B4D]">{page}</strong> of{' '}
            <strong className="text-[#172B4D]">{totalPages}</strong>{' '}
            <span className="hidden sm:inline">({total} total)</span>
          </span>
          <div className="flex items-center gap-1.5">
            <Button
              type="button"
              variant="outline"
              size="sm"
              disabled={page <= 1}
              onClick={() => onPageChange(Math.max(1, page - 1))}
              className="h-7 rounded-lg border-[#DCE6F7] bg-white px-2 text-xs"
            >
              <ChevronLeft className="mr-0.5 h-3.5 w-3.5" />
              Prev
            </Button>
            <Button
              type="button"
              variant="outline"
              size="sm"
              disabled={page >= totalPages}
              onClick={() => onPageChange(Math.min(totalPages, page + 1))}
              className="h-7 rounded-lg border-[#DCE6F7] bg-white px-2 text-xs"
            >
              Next
              <ChevronRight className="ml-0.5 h-3.5 w-3.5" />
            </Button>
          </div>
        </div>
      )}
    </>
  );
}
