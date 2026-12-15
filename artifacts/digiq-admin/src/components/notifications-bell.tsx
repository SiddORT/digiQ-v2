import { useState } from 'react';
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import {
  AlertTriangle,
  Bell,
  Building2,
  CalendarCheck2,
  CalendarX2,
  CheckCheck,
  CheckCircle2,
  LifeBuoy,
  Loader2,
  Mail,
  MailOpen,
  MessageSquareReply,
  Network,
  RotateCcw,
  ShieldAlert,
  Stethoscope,
  UserPlus,
  ArrowRight,
} from 'lucide-react';
import { Popover, PopoverContent, PopoverTrigger } from '@/components/ui/popover';
import { cn } from '@/lib/utils';
import {
  fetchNotifications,
  fetchUnreadCount,
  formatRelativeTime,
  getEventLabel,
  markAllNotificationsRead,
  setNotificationReadState,
  type InAppNotificationItem,
  type NotificationScope,
} from '@/lib/notifications-api';

export function NotificationEventIcon({
  eventType,
  className,
}: {
  eventType: string;
  className?: string;
}) {
  switch (eventType) {
    case 'clinic_registered':
      return <Building2 className={cn('h-4 w-4 text-[#16A34A]', className)} />;
    case 'clinic_status_changed':
      return <ShieldAlert className={cn('h-4 w-4 text-[#D97706]', className)} />;
    case 'clinic_branch_added':
      return <Network className={cn('h-4 w-4 text-[#315CEB]', className)} />;
    case 'clinic_doctor_added':
      return <Stethoscope className={cn('h-4 w-4 text-[#0D9488]', className)} />;
    case 'appointment_booked_online':
      return <CalendarCheck2 className={cn('h-4 w-4 text-[#0D9488]', className)} />;
    case 'appointment_booked_manual':
      return <UserPlus className={cn('h-4 w-4 text-[#315CEB]', className)} />;
    case 'appointment_cancelled':
      return <CalendarX2 className={cn('h-4 w-4 text-[#DC2626]', className)} />;
    case 'support_ticket_created':
      return <LifeBuoy className={cn('h-4 w-4 text-[#315CEB]', className)} />;
    case 'support_ticket_replied':
      return <MessageSquareReply className={cn('h-4 w-4 text-[#0D9488]', className)} />;
    case 'support_ticket_resolved':
      return <CheckCircle2 className={cn('h-4 w-4 text-[#16A34A]', className)} />;
    case 'support_ticket_reopened':
      return <RotateCcw className={cn('h-4 w-4 text-[#D97706]', className)} />;
    case 'daily_summary_failed':
      return <AlertTriangle className={cn('h-4 w-4 text-[#DC2626]', className)} />;
    default:
      return <Bell className={cn('h-4 w-4 text-[#315CEB]', className)} />;
  }
}

export function getEventIconBg(eventType: string): string {
  switch (eventType) {
    case 'clinic_registered':
    case 'support_ticket_resolved':
      return 'bg-[#DCFCE7] border-[#BBF7D0]';
    case 'clinic_status_changed':
    case 'support_ticket_reopened':
      return 'bg-[#FEF3C7] border-[#FDE68A]';
    case 'clinic_branch_added':
    case 'appointment_booked_manual':
    case 'support_ticket_created':
      return 'bg-[#E8F1FF] border-[#C9DEFF]';
    case 'clinic_doctor_added':
    case 'appointment_booked_online':
    case 'support_ticket_replied':
      return 'bg-[#CCFBF1] border-[#99F6E4]';
    case 'appointment_cancelled':
    case 'daily_summary_failed':
      return 'bg-[#FEE2E2] border-[#FECACA]';
    default:
      return 'bg-[#F1F5FD] border-[#DCE6F7]';
  }
}

interface NotificationsBellProps {
  scope: NotificationScope;
  onViewAll?: () => void;
  onNavigate?: (href: string) => void;
  className?: string;
  glass?: boolean;
}

export function NotificationsBell({
  scope,
  onViewAll,
  onNavigate,
  className,
  glass = false,
}: NotificationsBellProps) {
  const [open, setOpen] = useState(false);
  const [filter, setFilter] = useState<'all' | 'unread'>('all');
  const queryClient = useQueryClient();

  const unreadQuery = useQuery({
    queryKey: ['notifications', scope, 'unread-count'],
    queryFn: () => fetchUnreadCount(scope),
    refetchInterval: 20_000,
    refetchOnWindowFocus: true,
    retry: false,
  });

  const listQuery = useQuery({
    queryKey: ['notifications', scope, 'dropdown', filter],
    queryFn: () =>
      fetchNotifications(scope, {
        status: filter,
        page: 1,
        pageSize: 12,
      }),
    enabled: open,
    refetchOnWindowFocus: true,
    retry: false,
  });

  const toggleReadMutation = useMutation({
    mutationFn: ({ id, isRead }: { id: string; isRead: boolean }) =>
      setNotificationReadState(scope, id, isRead),
    onSuccess: (data) => {
      queryClient.setQueryData(['notifications', scope, 'unread-count'], {
        unreadCount: data.unreadCount,
      });
      queryClient.invalidateQueries({ queryKey: ['notifications', scope] });
    },
  });

  const markAllMutation = useMutation({
    mutationFn: () => markAllNotificationsRead(scope),
    onSuccess: () => {
      queryClient.setQueryData(['notifications', scope, 'unread-count'], {
        unreadCount: 0,
      });
      queryClient.invalidateQueries({ queryKey: ['notifications', scope] });
    },
  });

  const unreadCount = listQuery.data?.unreadCount ?? unreadQuery.data?.unreadCount ?? 0;
  const items = listQuery.data?.items ?? [];

  function handleOpenChange(nextOpen: boolean) {
    setOpen(nextOpen);
    if (nextOpen) {
      queryClient.invalidateQueries({ queryKey: ['notifications', scope, 'dropdown'] });
      queryClient.invalidateQueries({ queryKey: ['notifications', scope, 'unread-count'] });
    }
  }

  function handleItemClick(item: InAppNotificationItem) {
    if (!item.isRead) {
      toggleReadMutation.mutate({ id: item.id, isRead: true });
    }
    const target = item.metadata?.linkTarget;
    if (target && onNavigate) {
      setOpen(false);
      onNavigate(target);
    }
  }

  const bellTestId =
    scope === 'super_admin'
      ? 'button-admin-notifications-bell'
      : scope === 'patient'
        ? 'button-patient-notifications-bell'
        : 'button-clinic-notifications-bell';
  const badgeTestId =
    scope === 'super_admin'
      ? 'badge-admin-unread-count'
      : scope === 'patient'
        ? 'badge-patient-unread-count'
        : 'badge-clinic-unread-count';

  return (
    <Popover open={open} onOpenChange={handleOpenChange}>
      <PopoverTrigger asChild>
        <button
          type="button"
          aria-label={
            unreadCount > 0
              ? `Notifications (${unreadCount} unread)`
              : 'Notifications'
          }
          data-testid={bellTestId}
          className={cn(
            'relative inline-flex h-9 w-9 items-center justify-center rounded-xl border transition-colors focus:outline-none focus:ring-2 focus:ring-[#315CEB]/30',
            glass
              ? 'border-white/90 bg-white/75 text-[#172C83] shadow-xs backdrop-blur-md hover:bg-white'
              : 'border-[#DCE6F7] bg-white/90 text-[#172C83] hover:bg-[#EAF3FF]',
            open && (glass ? 'border-[#315CEB]/45 bg-white' : 'border-[#315CEB]/40 bg-[#EAF3FF]'),
            className,
          )}
        >
          <Bell className="h-[18px] w-[18px]" />
          {unreadCount > 0 && (
            <span
              data-testid={badgeTestId}
              className="absolute -right-1.5 -top-1.5 flex h-[18px] min-w-[18px] items-center justify-center rounded-full bg-[#DC2626] px-1 text-[10px] font-extrabold leading-none text-white ring-2 ring-white"
            >
              {unreadCount > 99 ? '99+' : unreadCount}
            </span>
          )}
        </button>
      </PopoverTrigger>

      <PopoverContent
        align="end"
        sideOffset={8}
        className={cn(
          'w-[min(380px,calc(100vw-1.5rem))] overflow-hidden rounded-2xl p-0',
          glass
            ? 'portal-glass-popover'
            : 'border border-[#DCE6F7] bg-white shadow-xl shadow-[#172C83]/12',
        )}
        data-testid="notifications-popover"
      >
        {/* Header */}
        <div
          className={cn(
            'flex flex-wrap items-center justify-between gap-2 border-b px-4 py-3',
            glass ? 'border-white/70 bg-white/55' : 'border-[#E6ECF7] bg-[#F8FAFE]',
          )}
        >
          <div className="flex items-center gap-2">
            <span className="text-sm font-extrabold text-[#172B4D]">Notifications</span>
            {unreadCount > 0 && (
              <span className="rounded-full bg-[#172C83] px-2 py-0.5 text-[10px] font-bold text-white">
                {unreadCount} unread
              </span>
            )}
          </div>
          <button
            type="button"
            disabled={unreadCount === 0 || markAllMutation.isPending}
            onClick={() => markAllMutation.mutate()}
            data-testid="button-notifications-mark-all-read"
            className="inline-flex items-center gap-1 rounded-lg px-2 py-1 text-[11px] font-semibold text-[#315CEB] transition-colors hover:bg-[#EAF3FF] disabled:cursor-not-allowed disabled:opacity-45"
          >
            {markAllMutation.isPending ? (
              <Loader2 className="h-3 w-3 animate-spin" />
            ) : (
              <CheckCheck className="h-3.5 w-3.5" />
            )}
            Mark all read
          </button>
        </div>

        {/* Filter bar */}
        <div className="flex items-center gap-1.5 border-b border-[#EEF2FA] bg-white px-4 py-2">
          <button
            type="button"
            onClick={() => setFilter('all')}
            data-testid="button-notifications-filter-all"
            className={cn(
              'rounded-lg px-3 py-1 text-xs font-semibold transition-colors',
              filter === 'all'
                ? 'bg-[#172C83] text-white'
                : 'text-[#4A5975] hover:bg-[#F1F5FD]',
            )}
          >
            All
          </button>
          <button
            type="button"
            onClick={() => setFilter('unread')}
            data-testid="button-notifications-filter-unread"
            className={cn(
              'inline-flex items-center gap-1.5 rounded-lg px-3 py-1 text-xs font-semibold transition-colors',
              filter === 'unread'
                ? 'bg-[#172C83] text-white'
                : 'text-[#4A5975] hover:bg-[#F1F5FD]',
            )}
          >
            Unread
            {unreadCount > 0 && (
              <span
                className={cn(
                  'rounded-full px-1.5 py-0.2 text-[10px] font-bold',
                  filter === 'unread'
                    ? 'bg-white/20 text-white'
                    : 'bg-[#EAF3FF] text-[#172C83]',
                )}
              >
                {unreadCount}
              </span>
            )}
          </button>
        </div>

        {/* List */}
        <div className="max-h-[360px] overflow-y-auto divide-y divide-[#EEF2FA]">
          {listQuery.isLoading ? (
            <div className="flex items-center justify-center gap-2 py-10 text-xs font-medium text-[#718096]">
              <Loader2 className="h-4 w-4 animate-spin text-[#315CEB]" />
              Loading notifications…
            </div>
          ) : listQuery.isError ? (
            <div className="px-4 py-8 text-center text-xs text-[#DC2626]">
              Unable to load notifications right now.
            </div>
          ) : items.length === 0 ? (
            <div className="px-6 py-10 text-center">
              <div className="mx-auto mb-2.5 flex h-10 w-10 items-center justify-center rounded-2xl bg-[#F1F5FD] text-[#718096]">
                <Bell className="h-5 w-5" />
              </div>
              <p className="text-xs font-bold text-[#172B4D]">
                {filter === 'unread' ? 'All caught up!' : 'No notifications yet'}
              </p>
              <p className="mt-1 text-[11px] text-[#718096]">
                {filter === 'unread'
                  ? 'You have no unread notifications.'
                  : scope === 'super_admin'
                    ? 'Clinic registrations, status changes, and support ticket updates will appear here.'
                    : scope === 'patient'
                      ? 'Replies and resolutions on your support tickets will appear here.'
                      : 'Appointments, cancellations, and support ticket updates will appear here.'}
              </p>
            </div>
          ) : (
            items.map((item) => (
              <div
                key={item.id}
                onClick={() => handleItemClick(item)}
                data-testid={`notification-dropdown-item-${item.id}`}
                className={cn(
                  'group flex items-start gap-3 px-4 py-3 transition-colors',
                  !item.isRead ? 'bg-[#F4F8FF] hover:bg-[#EAF3FF]/70' : 'bg-white hover:bg-[#F8FAFE]',
                  item.metadata?.linkTarget && onNavigate && 'cursor-pointer',
                )}
              >
                <div
                  className={cn(
                    'mt-0.5 flex h-8 w-8 shrink-0 items-center justify-center rounded-xl border',
                    getEventIconBg(item.eventType),
                  )}
                >
                  <NotificationEventIcon eventType={item.eventType} />
                </div>

                <div className="min-w-0 flex-1">
                  <div className="flex items-start justify-between gap-2">
                    <p
                      className={cn(
                        'text-xs leading-snug text-[#172B4D]',
                        !item.isRead ? 'font-bold' : 'font-semibold',
                      )}
                    >
                      {item.title}
                    </p>
                    {!item.isRead && (
                      <span
                        className="mt-1 h-2 w-2 shrink-0 rounded-full bg-[#315CEB]"
                        title="Unread"
                      />
                    )}
                  </div>
                  <p className="mt-0.5 line-clamp-2 text-[11px] leading-relaxed text-[#4A5975]">
                    {item.message}
                  </p>
                  <div className="mt-1.5 flex flex-wrap items-center gap-1.5 text-[10px] text-[#718096]">
                    <span className="rounded-md bg-[#EEF2FA] px-1.5 py-0.5 font-semibold text-[#172C83]">
                      {getEventLabel(item.eventType)}
                    </span>
                    {item.metadata?.tokenCode && (
                      <span className="rounded-md bg-[#E8F1FF] px-1.5 py-0.5 font-mono font-bold text-[#172C83]">
                        {item.metadata.tokenCode}
                      </span>
                    )}
                    {item.metadata?.ticketNumber && (
                      <span className="rounded-md bg-[#E8F1FF] px-1.5 py-0.5 font-mono font-bold text-[#172C83]">
                        {item.metadata.ticketNumber}
                      </span>
                    )}
                    {item.metadata?.clinicName && scope === 'super_admin' && (
                      <span className="max-w-[140px] truncate font-medium text-[#4A5975]">
                        {item.metadata.clinicName}
                      </span>
                    )}
                    <span>·</span>
                    <span>{formatRelativeTime(item.createdAt)}</span>
                  </div>
                </div>

                <button
                  type="button"
                  title={item.isRead ? 'Mark as unread' : 'Mark as read'}
                  aria-label={item.isRead ? 'Mark as unread' : 'Mark as read'}
                  disabled={toggleReadMutation.isPending}
                  onClick={(e) => {
                    e.stopPropagation();
                    toggleReadMutation.mutate({ id: item.id, isRead: !item.isRead });
                  }}
                  data-testid={`button-toggle-read-${item.id}`}
                  className="mt-0.5 shrink-0 rounded-lg p-1.5 text-[#718096] transition-colors hover:bg-white hover:text-[#172C83]"
                >
                  {item.isRead ? (
                    <Mail className="h-3.5 w-3.5" />
                  ) : (
                    <MailOpen className="h-3.5 w-3.5 text-[#315CEB]" />
                  )}
                </button>
              </div>
            ))
          )}
        </div>

        {/* Footer */}
        {onViewAll && (
          <div className="border-t border-[#E6ECF7] bg-[#F8FAFE] px-3 py-2.5">
            <button
              type="button"
              onClick={() => {
                setOpen(false);
                onViewAll();
              }}
              data-testid="button-notifications-view-all"
              className="flex w-full items-center justify-center gap-1.5 rounded-xl bg-white py-2 text-xs font-bold text-[#172C83] ring-1 ring-[#DCE6F7] transition-colors hover:bg-[#EAF3FF]"
            >
              View all notifications
              <ArrowRight className="h-3.5 w-3.5" />
            </button>
          </div>
        )}
      </PopoverContent>
    </Popover>
  );
}
