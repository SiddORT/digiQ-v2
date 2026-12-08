import { useState } from 'react';
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import {
  ArrowLeft,
  Bell,
  CalendarClock,
  CheckCheck,
  ChevronLeft,
  ChevronRight,
  Mail,
  MailOpen,
  MapPin,
  Phone,
  RotateCw,
  Search,
  Stethoscope,
  User,
} from 'lucide-react';
import { EmptyState, ErrorState, Panel, StatusPill } from '@/components/kit';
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
import { useToast } from '@/hooks/use-toast';
import { fmtDateTime } from '@/lib/auth';
import type { ClinicBranch } from '@/lib/clinic-api';
import {
  fetchNotifications,
  formatRelativeTime,
  getEventLabel,
  getEventTone,
  markAllNotificationsRead,
  setNotificationReadState,
  type NotificationStatusFilter,
} from '@/lib/notifications-api';
import { cn } from '@/lib/utils';

const CLINIC_EVENT_OPTIONS = [
  { value: 'all', label: 'All Activity' },
  { value: 'appointment_booked_online', label: 'Online / QR Bookings' },
  { value: 'appointment_booked_manual', label: 'Manual Phone & Walk-in' },
  { value: 'appointment_cancelled', label: 'Cancellations' },
];

interface ClinicNotificationsViewProps {
  clinicName: string;
  scopedBranch: ClinicBranch | null;
  onBackToQueue: () => void;
}

export function ClinicNotificationsView({
  clinicName,
  scopedBranch,
  onBackToQueue,
}: ClinicNotificationsViewProps) {
  const { toast } = useToast();
  const queryClient = useQueryClient();

  const [statusFilter, setStatusFilter] = useState<NotificationStatusFilter>('all');
  const [eventType, setEventType] = useState<string>('all');
  const [search, setSearch] = useState('');
  const [page, setPage] = useState(1);
  const pageSize = 20;

  const listQuery = useQuery({
    queryKey: ['notifications', 'clinic', 'page', statusFilter, eventType, search, page],
    queryFn: () =>
      fetchNotifications('clinic', {
        status: statusFilter,
        eventType,
        search,
        page,
        pageSize,
      }),
    refetchInterval: 25_000,
  });

  const toggleReadMutation = useMutation({
    mutationFn: ({ id, isRead }: { id: string; isRead: boolean }) =>
      setNotificationReadState('clinic', id, isRead),
    onSuccess: (data) => {
      queryClient.setQueryData(['notifications', 'clinic', 'unread-count'], {
        unreadCount: data.unreadCount,
      });
      queryClient.invalidateQueries({ queryKey: ['notifications', 'clinic'] });
    },
    onError: (err: Error) => {
      toast({
        title: 'Unable to update notification',
        description: err.message,
        variant: 'destructive',
      });
    },
  });

  const markAllMutation = useMutation({
    mutationFn: () => markAllNotificationsRead('clinic'),
    onSuccess: (data) => {
      queryClient.setQueryData(['notifications', 'clinic', 'unread-count'], {
        unreadCount: 0,
      });
      queryClient.invalidateQueries({ queryKey: ['notifications', 'clinic'] });
      toast({
        title: 'Notifications updated',
        description:
          data.updatedCount > 0
            ? `Marked ${data.updatedCount} notification${data.updatedCount === 1 ? '' : 's'} as read.`
            : 'All notifications are already read.',
      });
    },
    onError: (err: Error) => {
      toast({
        title: 'Unable to mark all as read',
        description: err.message,
        variant: 'destructive',
      });
    },
  });

  const data = listQuery.data;
  const items = data?.items ?? [];
  const unreadCount = data?.unreadCount ?? 0;

  return (
    <main className="mx-auto max-w-6xl px-4 py-6 sm:px-6 sm:py-8" data-testid="clinic-notifications-page">
      {/* Header Row */}
      <div className="mb-6 flex flex-col gap-3 sm:flex-row sm:items-center sm:justify-between">
        <div className="space-y-1">
          <div className="flex flex-wrap items-center gap-2">
            <Button
              type="button"
              variant="outline"
              size="sm"
              onClick={onBackToQueue}
              className="h-8 rounded-xl border-[#DCE6F7] bg-white text-xs font-semibold text-[#172C83] hover:bg-[#EAF3FF]"
              data-testid="button-notifications-back-queue"
            >
              <ArrowLeft className="mr-1.5 h-3.5 w-3.5" />
              Back to Queue
            </Button>
            {scopedBranch && (
              <StatusPill tone="teal" dot={false}>
                Branch Scope · {scopedBranch.branchName}
              </StatusPill>
            )}
          </div>
          <h1 className="text-2xl font-extrabold tracking-tight text-[#172B4D]">
            Clinic Notifications
          </h1>
          <p className="text-xs text-[#4A5975]">
            {scopedBranch
              ? `Live appointment and queue alerts for ${scopedBranch.branchName} (${clinicName}).`
              : `Live appointment bookings, manual tokens, and cancellations for ${clinicName}.`}
          </p>
        </div>

        <div className="flex flex-wrap items-center gap-2">
          <Button
            type="button"
            variant="outline"
            size="sm"
            onClick={() => listQuery.refetch()}
            disabled={listQuery.isFetching}
            className="h-9 rounded-xl border-[#DCE6F7] bg-white text-xs font-semibold text-[#172C83]"
            data-testid="button-clinic-notifications-refresh"
          >
            <RotateCw className={cn('mr-1.5 h-3.5 w-3.5', listQuery.isFetching && 'animate-spin')} />
            Refresh
          </Button>
          <Button
            type="button"
            size="sm"
            disabled={unreadCount === 0 || markAllMutation.isPending}
            onClick={() => markAllMutation.mutate()}
            className="h-9 rounded-xl bg-gradient-to-r from-[#172C83] via-[#315CEB] to-[#087DE5] text-xs font-semibold text-white"
            data-testid="button-clinic-notifications-mark-all"
          >
            <CheckCheck className="mr-1.5 h-3.5 w-3.5" />
            Mark all as read
          </Button>
        </div>
      </div>

      <Panel
        title="Appointment & Booking Alerts"
        subtitle="Filter by read status, booking type, or search by patient, doctor, or token code."
      >
        <div className="mb-5 flex flex-col gap-3 lg:flex-row lg:items-center lg:justify-between">
          <div className="inline-flex w-fit items-center gap-1 rounded-xl border border-[#DCE6F7] bg-[#F8FAFE] p-1">
            {(['all', 'unread', 'read'] as NotificationStatusFilter[]).map((tab) => (
              <button
                key={tab}
                type="button"
                onClick={() => {
                  setStatusFilter(tab);
                  setPage(1);
                }}
                data-testid={`tab-clinic-notifications-${tab}`}
                className={cn(
                  'rounded-lg px-3 py-1.5 text-xs font-bold capitalize transition-colors',
                  statusFilter === tab
                    ? 'bg-[#172C83] text-white shadow-sm'
                    : 'text-[#4A5975] hover:bg-white hover:text-[#172C83]',
                )}
              >
                {tab}
                {tab === 'unread' && unreadCount > 0 && (
                  <span
                    className={cn(
                      'ml-1.5 rounded-full px-1.5 py-0.5 text-[10px]',
                      statusFilter === 'unread'
                        ? 'bg-white/20 text-white'
                        : 'bg-[#EAF3FF] text-[#172C83]',
                    )}
                  >
                    {unreadCount}
                  </span>
                )}
              </button>
            ))}
          </div>

          <div className="flex flex-col gap-2 sm:flex-row sm:items-center">
            <Select
              value={eventType}
              onValueChange={(val) => {
                setEventType(val);
                setPage(1);
              }}
            >
              <SelectTrigger
                className="h-9 w-full rounded-xl border-[#DCE6F7] bg-white text-xs sm:w-[210px]"
                data-testid="select-clinic-notifications-event-type"
              >
                <SelectValue placeholder="Filter by event" />
              </SelectTrigger>
              <SelectContent>
                {CLINIC_EVENT_OPTIONS.map((opt) => (
                  <SelectItem key={opt.value} value={opt.value}>
                    {opt.label}
                  </SelectItem>
                ))}
              </SelectContent>
            </Select>

            <div className="relative w-full sm:w-[240px]">
              <Search className="pointer-events-none absolute left-3 top-1/2 h-3.5 w-3.5 -translate-y-1/2 text-[#718096]" />
              <Input
                value={search}
                onChange={(e) => {
                  setSearch(e.target.value);
                  setPage(1);
                }}
                placeholder="Search patient, doctor, token..."
                className="h-9 rounded-xl border-[#DCE6F7] bg-white pl-8 text-xs"
                data-testid="input-clinic-notifications-search"
              />
            </div>
          </div>
        </div>

        {listQuery.isLoading ? (
          <div className="space-y-3">
            {[1, 2, 3, 4].map((i) => (
              <div
                key={i}
                className="h-24 animate-pulse rounded-2xl border border-[#EEF2FA] bg-[#F8FAFE]"
              />
            ))}
          </div>
        ) : listQuery.isError ? (
          <ErrorState
            message={(listQuery.error as Error)?.message || 'Failed to load clinic notifications.'}
            onRetry={() => listQuery.refetch()}
          />
        ) : items.length === 0 ? (
          <EmptyState
            icon={<Bell className="h-6 w-6" />}
            title={
              statusFilter === 'unread'
                ? 'No unread notifications'
                : 'No appointment notifications yet'
            }
            description={
              statusFilter === 'unread'
                ? 'All appointment alerts have been reviewed.'
                : 'Patient QR/online bookings, manual phone/walk-in tokens, and cancellations will appear here.'
            }
          />
        ) : (
          <div className="space-y-2.5">
            {items.map((item) => {
              const meta = item.metadata || {};
              return (
                <div
                  key={item.id}
                  data-testid={`clinic-notification-row-${item.id}`}
                  className={cn(
                    'flex flex-col gap-3 rounded-2xl border p-4 transition-colors sm:flex-row sm:items-start sm:justify-between',
                    !item.isRead
                      ? 'border-[#C5DCF8] bg-[#F4F8FF]'
                      : 'border-[#E6ECF7] bg-white hover:bg-[#FAFBFD]',
                  )}
                >
                  <div className="flex min-w-0 items-start gap-3.5">
                    <div
                      className={cn(
                        'mt-0.5 flex h-10 w-10 shrink-0 items-center justify-center rounded-xl border',
                        getEventIconBg(item.eventType),
                      )}
                    >
                      <NotificationEventIcon eventType={item.eventType} className="h-5 w-5" />
                    </div>

                    <div className="min-w-0 flex-1 space-y-1.5">
                      <div className="flex flex-wrap items-center gap-2">
                        {!item.isRead && (
                          <span className="h-2 w-2 rounded-full bg-[#315CEB]" title="Unread" />
                        )}
                        <h3 className="text-sm font-bold text-[#172B4D]">{item.title}</h3>
                        <StatusPill tone={getEventTone(item.eventType)} dot={false}>
                          {getEventLabel(item.eventType)}
                        </StatusPill>
                        {meta.tokenCode && (
                          <span className="rounded-lg bg-[#172C83] px-2 py-0.5 font-mono text-[11px] font-bold text-white">
                            {meta.tokenCode}
                          </span>
                        )}
                      </div>

                      <p className="text-xs leading-relaxed text-[#4A5975]">{item.message}</p>

                      <div className="flex flex-wrap items-center gap-2 pt-0.5 text-[11px] text-[#718096]">
                        {meta.patientName && (
                          <span className="inline-flex items-center gap-1 rounded-lg bg-[#EEF2FA] px-2 py-0.5 font-semibold text-[#172B4D]">
                            <User className="h-3 w-3 text-[#315CEB]" />
                            {meta.patientName}
                          </span>
                        )}
                        {meta.patientPhone && (
                          <span className="inline-flex items-center gap-1 rounded-lg bg-[#F1F5FD] px-2 py-0.5 font-mono text-[#4A5975]">
                            <Phone className="h-3 w-3" />
                            {meta.patientPhone}
                          </span>
                        )}
                        {meta.doctorName && (
                          <span className="inline-flex items-center gap-1 rounded-lg bg-[#CCFBF1] px-2 py-0.5 font-semibold text-[#0F766E]">
                            <Stethoscope className="h-3 w-3" />
                            {meta.doctorName}
                          </span>
                        )}
                        {(meta.bookingDate || meta.slotDisplay) && (
                          <span className="inline-flex items-center gap-1 rounded-lg bg-[#E8F1FF] px-2 py-0.5 font-medium text-[#172C83]">
                            <CalendarClock className="h-3 w-3" />
                            {[meta.bookingDate, meta.slotDisplay].filter(Boolean).join(' · ')}
                          </span>
                        )}
                        {meta.branchName && (
                          <span className="inline-flex items-center gap-1 rounded-lg bg-[#F3E8FF] px-2 py-0.5 font-medium text-[#6B21A8]">
                            <MapPin className="h-3 w-3" />
                            {meta.branchName}
                          </span>
                        )}
                        <span title={item.createdAt ? fmtDateTime(item.createdAt) : ''}>
                          {formatRelativeTime(item.createdAt)}
                        </span>
                      </div>
                    </div>
                  </div>

                  <div className="flex shrink-0 items-center gap-2 self-end sm:self-center">
                    <Button
                      type="button"
                      variant="outline"
                      size="sm"
                      disabled={toggleReadMutation.isPending}
                      onClick={() =>
                        toggleReadMutation.mutate({ id: item.id, isRead: !item.isRead })
                      }
                      data-testid={`button-clinic-toggle-read-${item.id}`}
                      className="h-8 rounded-lg border-[#DCE6F7] bg-white px-2.5 text-[11px] font-semibold text-[#4A5975] hover:bg-[#F1F5FD] hover:text-[#172C83]"
                    >
                      {item.isRead ? (
                        <>
                          <Mail className="mr-1 h-3.5 w-3.5" />
                          Mark unread
                        </>
                      ) : (
                        <>
                          <MailOpen className="mr-1 h-3.5 w-3.5 text-[#315CEB]" />
                          Mark read
                        </>
                      )}
                    </Button>
                  </div>
                </div>
              );
            })}
          </div>
        )}

        {data && data.totalPages > 1 && (
          <div className="mt-5 flex items-center justify-between border-t border-[#EEF2FA] pt-4 text-xs text-[#718096]">
            <span>
              Page <strong className="text-[#172B4D]">{data.page}</strong> of{' '}
              <strong className="text-[#172B4D]">{data.totalPages}</strong> ({data.total} total)
            </span>
            <div className="flex items-center gap-2">
              <Button
                type="button"
                variant="outline"
                size="sm"
                disabled={page <= 1}
                onClick={() => setPage((p) => Math.max(1, p - 1))}
                className="h-8 rounded-lg border-[#DCE6F7] px-2.5 text-xs"
              >
                <ChevronLeft className="mr-1 h-3.5 w-3.5" />
                Previous
              </Button>
              <Button
                type="button"
                variant="outline"
                size="sm"
                disabled={page >= data.totalPages}
                onClick={() => setPage((p) => Math.min(data.totalPages, p + 1))}
                className="h-8 rounded-lg border-[#DCE6F7] px-2.5 text-xs"
              >
                Next
                <ChevronRight className="ml-1 h-3.5 w-3.5" />
              </Button>
            </div>
          </div>
        )}
      </Panel>
    </main>
  );
}
