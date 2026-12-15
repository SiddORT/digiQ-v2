import { useState } from 'react';
import { useLocation } from 'wouter';
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { CheckCheck, RotateCw } from 'lucide-react';
import {
  NotificationInboxList,
  NotificationInboxToolbar,
  type NotificationEventFilterOption,
} from '@/components/notification-inbox';
import { Button } from '@/components/ui/button';
import { useToast } from '@/hooks/use-toast';
import { useAdminPermission } from '@/components/app-shell';
import {
  fetchNotifications,
  markAllNotificationsRead,
  setNotificationReadState,
  type InAppNotificationItem,
  type NotificationStatusFilter,
} from '@/lib/notifications-api';
import { cn } from '@/lib/utils';

const ADMIN_EVENT_OPTIONS: NotificationEventFilterOption[] = [
  { value: 'all', label: 'All Events' },
  { value: 'clinic_registered', label: 'New Clinic Registrations' },
  { value: 'clinic_status_changed', label: 'Clinic Status Changes' },
  { value: 'clinic_branch_added', label: 'New Clinic Branches' },
  { value: 'clinic_doctor_added', label: 'New Doctors Added' },
  { value: 'support_ticket_created', label: 'New Support Tickets' },
  { value: 'support_ticket_replied', label: 'Support Ticket Replies' },
  { value: 'support_ticket_resolved', label: 'Support Tickets Resolved' },
  { value: 'support_ticket_reopened', label: 'Support Tickets Reopened' },
  { value: 'daily_summary_failed', label: 'Daily Summary Failures' },
];

export default function NotificationsPage() {
  const [, setLocation] = useLocation();
  const { toast } = useToast();
  const queryClient = useQueryClient();
  const { can } = useAdminPermission();
  const canEditNotifications = can('notifications', 'edit');

  const [statusFilter, setStatusFilter] = useState<NotificationStatusFilter>('all');
  const [eventType, setEventType] = useState<string>('all');
  const [search, setSearch] = useState('');
  const [page, setPage] = useState(1);
  const pageSize = 25;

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
    <div className="space-y-4" data-testid="page-admin-notifications">
      {/* Compact Header Row */}
      <div className="rise flex flex-col gap-3 sm:flex-row sm:items-end sm:justify-between">
        <div>
          <div className="mb-0.5 text-[11px] font-bold uppercase tracking-[0.16em] text-[#087DE5]">
            Platform Activity
          </div>
          <h1
            className="text-2xl font-extrabold tracking-tight text-[#172B4D]"
            data-testid="text-page-title"
          >
            Notifications
          </h1>
        </div>

        <div className="flex flex-wrap items-center gap-2">
          <Button
            type="button"
            variant="outline"
            size="sm"
            onClick={() => listQuery.refetch()}
            disabled={listQuery.isFetching}
            className="h-8 rounded-lg border-[#DCE6F7] bg-white px-2.5 text-xs font-semibold text-[#172C83] hover:bg-[#EAF3FF]"
            data-testid="button-admin-notifications-refresh"
          >
            <RotateCw
              className={cn('mr-1.5 h-3.5 w-3.5', listQuery.isFetching && 'animate-spin')}
            />
            Refresh
          </Button>
          {canEditNotifications && (
            <Button
              type="button"
              size="sm"
              disabled={unreadCount === 0 || markAllMutation.isPending}
              onClick={() => markAllMutation.mutate()}
              className="h-8 rounded-lg bg-gradient-to-r from-[#172C83] via-[#315CEB] to-[#087DE5] px-3 text-xs font-semibold text-white"
              data-testid="button-admin-notifications-mark-all"
            >
              <CheckCheck className="mr-1.5 h-3.5 w-3.5" />
              Mark all read
            </Button>
          )}
        </div>
      </div>

      {/* Unified Compact Inbox Card */}
      <section className="glass-card rise overflow-hidden">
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
          eventOptions={ADMIN_EVENT_OPTIONS}
          search={search}
          onSearchChange={(val) => {
            setSearch(val);
            setPage(1);
          }}
          searchPlaceholder="Search clinic, doctor, branch, ticket..."
          tabTestIdPrefix="tab-admin-notifications"
          countTestIds={{
            all: 'stat-admin-notifications-total',
            unread: 'stat-admin-notifications-unread',
            read: 'stat-admin-notifications-read',
          }}
          eventSelectTestId="select-admin-notifications-event-type"
          searchInputTestId="input-admin-notifications-search"
        />

        <NotificationInboxList
          items={items}
          isLoading={listQuery.isLoading}
          isError={listQuery.isError}
          errorMessage={(listQuery.error as Error)?.message || 'Failed to load notifications.'}
          onRetry={() => listQuery.refetch()}
          emptyTitle={
            statusFilter === 'unread'
              ? 'No unread notifications'
              : 'No notifications match your filters'
          }
          emptyDescription={
            statusFilter === 'unread'
              ? 'You are all caught up on clinic platform activity.'
              : 'Clinic registrations, status changes, branches, doctors, and support tickets will appear here.'
          }
          rowTestIdPrefix="admin-notification-row"
          toggleTestIdPrefix="button-admin-toggle-read"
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
