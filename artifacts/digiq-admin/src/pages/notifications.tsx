import { useState } from 'react';
import { useLocation } from 'wouter';
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import {
  Bell,
  Building2,
  CheckCheck,
  ChevronLeft,
  ChevronRight,
  ExternalLink,
  Mail,
  MailOpen,
  RotateCw,
  Search,
} from 'lucide-react';
import {
  EmptyState,
  ErrorState,
  PageHeader,
  Panel,
  StatCard,
  StatusPill,
} from '@/components/kit';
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
import {
  fetchNotifications,
  formatRelativeTime,
  getEventLabel,
  getEventTone,
  markAllNotificationsRead,
  setNotificationReadState,
  type InAppNotificationItem,
  type NotificationStatusFilter,
} from '@/lib/notifications-api';
import { cn } from '@/lib/utils';

const ADMIN_EVENT_OPTIONS = [
  { value: 'all', label: 'All Events' },
  { value: 'clinic_registered', label: 'New Clinic Registrations' },
  { value: 'clinic_status_changed', label: 'Clinic Status Changes' },
  { value: 'clinic_branch_added', label: 'New Clinic Branches' },
  { value: 'clinic_doctor_added', label: 'New Doctors Added' },
];

export default function NotificationsPage() {
  const [, setLocation] = useLocation();
  const { toast } = useToast();
  const queryClient = useQueryClient();

  const [statusFilter, setStatusFilter] = useState<NotificationStatusFilter>('all');
  const [eventType, setEventType] = useState<string>('all');
  const [search, setSearch] = useState('');
  const [page, setPage] = useState(1);
  const pageSize = 20;

  const listQuery = useQuery({
    queryKey: ['notifications', 'super_admin', 'page', statusFilter, eventType, search, page],
    queryFn: () =>
      fetchNotifications('super_admin', {
        status: statusFilter,
        eventType,
        search,
        page,
        pageSize,
      }),
    refetchInterval: 30_000,
  });

  const toggleReadMutation = useMutation({
    mutationFn: ({ id, isRead }: { id: string; isRead: boolean }) =>
      setNotificationReadState('super_admin', id, isRead),
    onSuccess: (data) => {
      queryClient.setQueryData(['notifications', 'super_admin', 'unread-count'], {
        unreadCount: data.unreadCount,
      });
      queryClient.invalidateQueries({ queryKey: ['notifications', 'super_admin'] });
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
    mutationFn: () => markAllNotificationsRead('super_admin'),
    onSuccess: (data) => {
      queryClient.setQueryData(['notifications', 'super_admin', 'unread-count'], {
        unreadCount: 0,
      });
      queryClient.invalidateQueries({ queryKey: ['notifications', 'super_admin'] });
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
  const totalAll = data?.totalAll ?? 0;
  const unreadCount = data?.unreadCount ?? 0;
  const readCount = Math.max(0, totalAll - unreadCount);

  function handleOpenTarget(item: InAppNotificationItem) {
    if (!item.isRead) {
      toggleReadMutation.mutate({ id: item.id, isRead: true });
    }
    if (item.metadata?.linkTarget) {
      setLocation(item.metadata.linkTarget);
    }
  }

  return (
    <div className="space-y-6" data-testid="page-admin-notifications">
      <PageHeader
        eyebrow="Platform Activity"
        title="Notifications"
        description="Track new clinic registrations, status updates, group branches, and doctor onboarding across the DigiQ platform."
        actions={
          <div className="flex flex-wrap items-center gap-2">
            <Button
              type="button"
              variant="outline"
              size="sm"
              onClick={() => listQuery.refetch()}
              disabled={listQuery.isFetching}
              className="h-9 rounded-xl border-[#DCE6F7] bg-white text-xs font-semibold text-[#172C83]"
              data-testid="button-admin-notifications-refresh"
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
              data-testid="button-admin-notifications-mark-all"
            >
              <CheckCheck className="mr-1.5 h-3.5 w-3.5" />
              Mark all as read
            </Button>
          </div>
        }
      />

      {/* Summary Stats */}
      <div className="grid gap-4 sm:grid-cols-3">
        <StatCard
          label="Total Notifications"
          value={totalAll}
          hint="All clinic platform events"
          icon={<Bell className="h-5 w-5" />}
          accent="blue"
          testId="stat-admin-notifications-total"
        />
        <StatCard
          label="Unread"
          value={unreadCount}
          hint="Needs your attention"
          icon={<Mail className="h-5 w-5" />}
          accent="amber"
          testId="stat-admin-notifications-unread"
        />
        <StatCard
          label="Read"
          value={readCount}
          hint="Reviewed activity"
          icon={<MailOpen className="h-5 w-5" />}
          accent="teal"
          testId="stat-admin-notifications-read"
        />
      </div>

      {/* Filters + List */}
      <Panel
        title="Activity Feed"
        subtitle="Filter by read state, event category, or search by clinic or doctor name."
      >
        <div className="mb-5 flex flex-col gap-3 lg:flex-row lg:items-center lg:justify-between">
          {/* Status Filter Pills */}
          <div className="inline-flex w-fit items-center gap-1 rounded-xl border border-[#DCE6F7] bg-[#F8FAFE] p-1">
            {(['all', 'unread', 'read'] as NotificationStatusFilter[]).map((tab) => (
              <button
                key={tab}
                type="button"
                onClick={() => {
                  setStatusFilter(tab);
                  setPage(1);
                }}
                data-testid={`tab-admin-notifications-${tab}`}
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
                data-testid="select-admin-notifications-event-type"
              >
                <SelectValue placeholder="Filter by event" />
              </SelectTrigger>
              <SelectContent>
                {ADMIN_EVENT_OPTIONS.map((opt) => (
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
                placeholder="Search clinic, doctor, branch..."
                className="h-9 rounded-xl border-[#DCE6F7] bg-white pl-8 text-xs"
                data-testid="input-admin-notifications-search"
              />
            </div>
          </div>
        </div>

        {listQuery.isLoading ? (
          <div className="space-y-3">
            {[1, 2, 3, 4].map((i) => (
              <div
                key={i}
                className="h-20 animate-pulse rounded-2xl border border-[#EEF2FA] bg-[#F8FAFE]"
              />
            ))}
          </div>
        ) : listQuery.isError ? (
          <ErrorState
            message={(listQuery.error as Error)?.message || 'Failed to load notifications.'}
            onRetry={() => listQuery.refetch()}
          />
        ) : items.length === 0 ? (
          <EmptyState
            icon={<Bell className="h-6 w-6" />}
            title={
              statusFilter === 'unread'
                ? 'No unread notifications'
                : 'No notifications match your filters'
            }
            description={
              statusFilter === 'unread'
                ? 'You are all caught up on clinic platform activity.'
                : 'New clinic registrations, status changes, branches, and doctors will automatically appear here.'
            }
          />
        ) : (
          <div className="space-y-2.5">
            {items.map((item) => {
              const meta = item.metadata || {};
              return (
                <div
                  key={item.id}
                  data-testid={`admin-notification-row-${item.id}`}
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
                      </div>

                      <p className="text-xs leading-relaxed text-[#4A5975]">{item.message}</p>

                      <div className="flex flex-wrap items-center gap-2 pt-0.5 text-[11px] text-[#718096]">
                        {meta.clinicName && (
                          <span className="inline-flex items-center gap-1 rounded-lg bg-[#EEF2FA] px-2 py-0.5 font-semibold text-[#172C83]">
                            <Building2 className="h-3 w-3" />
                            {meta.clinicName}
                          </span>
                        )}
                        {meta.branchName && (
                          <span className="rounded-lg bg-[#E8F1FF] px-2 py-0.5 font-medium text-[#172C83]">
                            Branch: {meta.branchName}
                          </span>
                        )}
                        {meta.doctorName && (
                          <span className="rounded-lg bg-[#CCFBF1] px-2 py-0.5 font-medium text-[#0F766E]">
                            {meta.doctorName}
                            {meta.specialization ? ` · ${meta.specialization}` : ''}
                          </span>
                        )}
                        {meta.previousStatus && meta.newStatus && (
                          <span className="rounded-lg bg-[#FEF3C7] px-2 py-0.5 font-semibold text-[#92400E]">
                            {meta.previousStatus} → {meta.newStatus}
                          </span>
                        )}
                        <span title={item.createdAt ? fmtDateTime(item.createdAt) : ''}>
                          {formatRelativeTime(item.createdAt)}
                        </span>
                        {item.createdAt && (
                          <span className="hidden text-[#94A3B8] sm:inline">
                            ({fmtDateTime(item.createdAt)})
                          </span>
                        )}
                      </div>
                    </div>
                  </div>

                  <div className="flex shrink-0 items-center gap-2 self-end sm:self-center">
                    {meta.linkTarget && (
                      <Button
                        type="button"
                        variant="outline"
                        size="sm"
                        onClick={() => handleOpenTarget(item)}
                        className="h-8 rounded-lg border-[#DCE6F7] bg-white px-2.5 text-[11px] font-semibold text-[#172C83] hover:bg-[#EAF3FF]"
                      >
                        Open
                        <ExternalLink className="ml-1 h-3 w-3" />
                      </Button>
                    )}
                    <Button
                      type="button"
                      variant="outline"
                      size="sm"
                      disabled={toggleReadMutation.isPending}
                      onClick={() =>
                        toggleReadMutation.mutate({ id: item.id, isRead: !item.isRead })
                      }
                      data-testid={`button-admin-toggle-read-${item.id}`}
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

        {/* Pagination */}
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
    </div>
  );
}
