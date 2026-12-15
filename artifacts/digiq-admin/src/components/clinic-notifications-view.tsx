import { useState } from 'react';
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { ArrowLeft, CheckCheck, RotateCw } from 'lucide-react';
import { StatusPill } from '@/components/kit';
import {
  NotificationInboxList,
  NotificationInboxToolbar,
  type NotificationEventFilterOption,
} from '@/components/notification-inbox';
import { Button } from '@/components/ui/button';
import { useToast } from '@/hooks/use-toast';
import type { ClinicBranch } from '@/lib/clinic-api';
import {
  fetchNotifications,
  markAllNotificationsRead,
  setNotificationReadState,
  type InAppNotificationItem,
  type NotificationStatusFilter,
} from '@/lib/notifications-api';
import { cn } from '@/lib/utils';

const CLINIC_EVENT_OPTIONS: NotificationEventFilterOption[] = [
  { value: 'all', label: 'All Activity' },
  { value: 'appointment_booked_online', label: 'Online / QR Bookings' },
  { value: 'appointment_booked_manual', label: 'Manual Phone & Walk-in' },
  { value: 'appointment_cancelled', label: 'Cancellations' },
  { value: 'support_ticket_created', label: 'New Support Tickets' },
  { value: 'support_ticket_replied', label: 'Support Ticket Replies' },
  { value: 'support_ticket_resolved', label: 'Support Tickets Resolved' },
  { value: 'support_ticket_reopened', label: 'Support Tickets Reopened' },
];

interface ClinicNotificationsViewProps {
  clinicName: string;
  scopedBranch: ClinicBranch | null;
  onBackToQueue: () => void;
  onNavigate?: (href: string) => void;
}

export function ClinicNotificationsView({
  clinicName,
  scopedBranch,
  onBackToQueue,
  onNavigate,
}: ClinicNotificationsViewProps) {
  const { toast } = useToast();
  const queryClient = useQueryClient();

  const [statusFilter, setStatusFilter] = useState<NotificationStatusFilter>('all');
  const [eventType, setEventType] = useState<string>('all');
  const [search, setSearch] = useState('');
  const [page, setPage] = useState(1);
  const pageSize = 25;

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
  const totalAll = data?.totalAll ?? 0;
  const unreadCount = data?.unreadCount ?? 0;
  const readCount = Math.max(0, totalAll - unreadCount);

  function handleOpenTarget(item: InAppNotificationItem) {
    if (!item.isRead) {
      toggleReadMutation.mutate({ id: item.id, isRead: true });
    }
    const target = item.metadata?.linkTarget;
    if (!target) return;
    if (onNavigate) {
      onNavigate(target);
    } else if (target === '/clinic-portal/queue') {
      onBackToQueue();
    }
  }

  return (
    <div
      className="space-y-4"
      data-testid="clinic-notifications-page"
    >
      {/* Compact Header Row */}
      <div className="portal-glass-panel flex flex-col gap-3 rounded-2xl px-4 py-3.5 sm:flex-row sm:items-center sm:justify-between sm:px-5">
        <div className="flex min-w-0 flex-wrap items-center gap-2.5">
          <Button
            type="button"
            variant="outline"
            size="sm"
            onClick={onBackToQueue}
            className="h-8 rounded-xl border-white/85 bg-white/75 px-2.5 text-xs font-semibold text-[#172C83] hover:bg-white"
            data-testid="button-notifications-back-queue"
          >
            <ArrowLeft className="mr-1 h-3.5 w-3.5" />
            Queue
          </Button>
          <div className="min-w-0">
            <div className="flex flex-wrap items-center gap-2">
              <h1 className="text-xl font-extrabold tracking-tight text-[#172B4D]">
                Notifications
              </h1>
              {scopedBranch ? (
                <StatusPill tone="teal" dot={false}>
                  {scopedBranch.branchName}
                </StatusPill>
              ) : (
                <span className="truncate text-xs font-medium text-[#64748B]">
                  {clinicName}
                </span>
              )}
            </div>
          </div>
        </div>

        <div className="flex flex-wrap items-center gap-2">
          <Button
            type="button"
            variant="outline"
            size="sm"
            onClick={() => listQuery.refetch()}
            disabled={listQuery.isFetching}
            className="h-8 rounded-xl border-white/85 bg-white/75 px-2.5 text-xs font-semibold text-[#172C83] hover:bg-white"
            data-testid="button-clinic-notifications-refresh"
          >
            <RotateCw
              className={cn('mr-1.5 h-3.5 w-3.5', listQuery.isFetching && 'animate-spin')}
            />
            Refresh
          </Button>
          <Button
            type="button"
            size="sm"
            disabled={unreadCount === 0 || markAllMutation.isPending}
            onClick={() => markAllMutation.mutate()}
            className="h-8 rounded-xl bg-gradient-to-r from-[#172C83] via-[#315CEB] to-[#087DE5] px-3 text-xs font-semibold text-white"
            data-testid="button-clinic-notifications-mark-all"
          >
            <CheckCheck className="mr-1.5 h-3.5 w-3.5" />
            Mark all read
          </Button>
        </div>
      </div>

      {/* Unified Compact Inbox Card */}
      <section className="glass-card overflow-hidden">
        <NotificationInboxToolbar
          statusFilter={statusFilter}
          onStatusChange={(next) => {
            setStatusFilter(next);
            setPage(1);
          }}
          totalAll={totalAll}
          unreadCount={unreadCount}
          readCount={readCount}
          eventType={eventType}
          onEventTypeChange={(val) => {
            setEventType(val);
            setPage(1);
          }}
          eventOptions={CLINIC_EVENT_OPTIONS}
          search={search}
          onSearchChange={(val) => {
            setSearch(val);
            setPage(1);
          }}
          searchPlaceholder="Search patient, doctor, token, ticket..."
          tabTestIdPrefix="tab-clinic-notifications"
          eventSelectTestId="select-clinic-notifications-event-type"
          searchInputTestId="input-clinic-notifications-search"
        />

        <NotificationInboxList
          items={items}
          isLoading={listQuery.isLoading}
          isError={listQuery.isError}
          errorMessage={(listQuery.error as Error)?.message || 'Failed to load clinic notifications.'}
          onRetry={() => listQuery.refetch()}
          emptyTitle={
            statusFilter === 'unread'
              ? 'No unread notifications'
              : 'No notifications match your filters'
          }
          emptyDescription={
            statusFilter === 'unread'
              ? 'All appointment and support alerts have been reviewed.'
              : 'Bookings, cancellations, and support ticket updates will appear here.'
          }
          rowTestIdPrefix="clinic-notification-row"
          toggleTestIdPrefix="button-clinic-toggle-read"
          isToggling={toggleReadMutation.isPending}
          onToggleRead={(item) =>
            toggleReadMutation.mutate({ id: item.id, isRead: !item.isRead })
          }
          onOpenTarget={handleOpenTarget}
          page={data?.page ?? page}
          totalPages={data?.totalPages ?? 1}
          total={data?.total ?? 0}
          onPageChange={setPage}
        />
      </section>
    </div>
  );
}
