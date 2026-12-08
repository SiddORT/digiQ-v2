import { createContext, useContext, useEffect, useState, type ReactNode } from 'react';
import { Link, useLocation } from 'wouter';
import { useQueryClient } from '@tanstack/react-query';
import {
  useGetCurrentAdmin, getGetCurrentAdminQueryKey, useLogoutCurrentDevice, useLogoutAllDevices,
  useListSessions, getListSessionsQueryKey, useListLoginAttempts, getListLoginAttemptsQueryKey,
  type CurrentAdminResponse,
} from '@workspace/api-client-react';
import {
  LayoutDashboard, Building2, Stethoscope, Award, Users, CalendarClock, QrCode, ListOrdered, LifeBuoy, Mail,
  MessageSquareText, Radio, FileClock, BarChart3, ScrollText, UserCog, Settings, MonitorSmartphone, LogOut,
  ChevronsLeft, ChevronsRight, Menu, ShieldCheck, ChevronDown, ChevronRight, X, Power,
  CheckCircle2, XCircle, Clock,
} from 'lucide-react';
import { cn } from '@/lib/utils';
import { DigiQWordmark, DigiQMark } from '@/components/brand-logo';
import { NotificationsBell } from '@/components/notifications-bell';
import { initials, errorMessage, fmtRelative } from '@/lib/auth';
import { Skeleton } from '@/components/ui/skeleton';
import {
  DropdownMenu, DropdownMenuContent, DropdownMenuItem, DropdownMenuLabel, DropdownMenuSeparator, DropdownMenuTrigger,
} from '@/components/ui/dropdown-menu';
import {
  AlertDialog, AlertDialogAction, AlertDialogCancel, AlertDialogContent, AlertDialogDescription, AlertDialogFooter, AlertDialogHeader, AlertDialogTitle,
} from '@/components/ui/alert-dialog';
import { Tooltip, TooltipContent, TooltipTrigger } from '@/components/ui/tooltip';
import { useToast } from '@/hooks/use-toast';

export const NAV_GROUPS = [
  {
    id: 'operations',
    label: 'Operations',
    items: [
      { href: '/dashboard', label: 'Dashboard', icon: LayoutDashboard },
      { href: '/clinics', label: 'Clinics', icon: Building2 },
      { href: '/doctors', label: 'Doctors', icon: Stethoscope },
      { href: '/specializations', label: 'Specializations', icon: Award },
      { href: '/patients', label: 'Patients', icon: Users },
      { href: '/appointments', label: 'Appointments', icon: CalendarClock },
      { href: '/qr-management', label: 'QR Management', icon: QrCode },
      { href: '/queue-management', label: 'Queue Management', icon: ListOrdered },
      { href: '/support-tickets', label: 'Support Tickets', icon: LifeBuoy },
    ],
  },
  {
    id: 'communications',
    label: 'Communications',
    items: [
      { href: '/email-templates', label: 'Email Templates', icon: Mail },
      { href: '/sms-templates', label: 'SMS Templates', icon: MessageSquareText },
      { href: '/communication-settings', label: 'Communication Settings', icon: Radio },
    ],
  },
  {
    id: 'governance',
    label: 'Security & Governance',
    items: [
      { href: '/reports-analytics', label: 'Reports & Analytics', icon: BarChart3 },
      { href: '/audit-logs', label: 'Audit Logs', icon: ScrollText },
      { href: '/admin-users', label: 'Admin Users', icon: UserCog },
      { href: '/settings', label: 'Settings', icon: Settings },
    ],
  },
];

export const NAV = NAV_GROUPS.flatMap((g) => g.items);

const AdminCtx = createContext<CurrentAdminResponse | null>(null);
export const useAdmin = () => useContext(AdminCtx);

/** Shared sign-out helpers: clears the cache and routes to /login. */
export function useSignOut() {
  const qc = useQueryClient();
  const [, setLocation] = useLocation();
  const { toast } = useToast();
  const logoutCurrent = useLogoutCurrentDevice();
  const logoutAll = useLogoutAllDevices();
  const finish = (msg: string) => {
    qc.clear();
    setLocation('/admin');
    toast({ title: 'Signed out', description: msg });
  };
  return {
    logoutCurrent: () => logoutCurrent.mutate(undefined, {
      onSuccess: (r) => finish(r.message || 'This device has been signed out.'),
      onError: (e) => toast({ title: 'Logout failed', description: errorMessage(e), variant: 'destructive' }),
    }),
    logoutAll: () => logoutAll.mutate(undefined, {
      onSuccess: (r) => finish(`${r.revokedCount ?? 'All'} session(s) revoked across every device.`),
      onError: (e) => toast({ title: 'Logout failed', description: errorMessage(e), variant: 'destructive' }),
    }),
    pendingCurrent: logoutCurrent.isPending,
    pendingAll: logoutAll.isPending,
  };
}

export function ConfirmDialog({ open, onOpenChange, title, description, confirmLabel, onConfirm, pending, testId }: {
  open: boolean; onOpenChange: (o: boolean) => void; title: string; description: string; confirmLabel: string; onConfirm: () => void; pending?: boolean; testId: string;
}) {
  return (
    <AlertDialog open={open} onOpenChange={onOpenChange}>
      <AlertDialogContent className="rounded-2xl">
        <AlertDialogHeader>
          <div className="mb-2 grid h-11 w-11 place-items-center rounded-2xl bg-rose-50 text-rose-600"><Power className="h-5 w-5" /></div>
          <AlertDialogTitle className="text-[#172B4D]">{title}</AlertDialogTitle>
          <AlertDialogDescription>{description}</AlertDialogDescription>
        </AlertDialogHeader>
        <AlertDialogFooter>
          <AlertDialogCancel data-testid={`button-cancel-${testId}`}>Cancel</AlertDialogCancel>
          <AlertDialogAction
            data-testid={`button-confirm-${testId}`}
            disabled={pending}
            className="bg-rose-600 text-white hover:bg-rose-700"
            onClick={(e) => { e.preventDefault(); onConfirm(); }}
          >
            {pending ? 'Working…' : confirmLabel}
          </AlertDialogAction>
        </AlertDialogFooter>
      </AlertDialogContent>
    </AlertDialog>
  );
}

function SidebarContent({ collapsed, onNavigate }: { collapsed: boolean; onNavigate?: () => void }) {
  const [location] = useLocation();
  const [openGroups, setOpenGroups] = useState<Record<string, boolean>>({
    operations: true,
    communications: true,
    governance: true,
  });

  const toggleGroup = (id: string) =>
    setOpenGroups((prev) => ({ ...prev, [id]: !prev[id] }));

  const item = (href: string, label: string, Icon: typeof LayoutDashboard, testId: string) => {
    const active = location === href;
    const link = (
      <Link
        href={href}
        onClick={onNavigate}
        data-testid={testId}
        className={cn(
          'group relative flex items-center gap-3 rounded-xl px-3 py-2 text-[13px] transition-all duration-150',
          active
            ? 'bg-white/85 font-semibold text-[#172C83] shadow-[0_4px_14px_-6px_rgba(23,44,131,0.22),inset_0_0_0_1px_rgba(255,255,255,0.9)]'
            : 'font-medium text-[#2E4268] hover:bg-white/55 hover:text-[#172C83]',
          collapsed && 'mx-auto h-10 w-10 justify-center px-0 py-0',
        )}
      >
        {active && (
          <span className="absolute left-0 top-1/2 h-5 w-[3px] -translate-y-1/2 rounded-r-full bg-gradient-to-b from-[#315CEB] to-[#12BFD0]" />
        )}
        <Icon
          className={cn(
            'h-[17px] w-[17px] shrink-0 transition-colors',
            active ? 'text-[#315CEB]' : 'text-[#526B94] group-hover:text-[#315CEB]',
          )}
        />
        {!collapsed && <span className="truncate">{label}</span>}
      </Link>
    );
    return collapsed ? (
      <Tooltip key={href}><TooltipTrigger asChild>{link}</TooltipTrigger><TooltipContent side="right">{label}</TooltipContent></Tooltip>
    ) : <div key={href}>{link}</div>;
  };

  return (
    <>
      <nav className="flex-1 space-y-4 overflow-y-auto px-3 py-4">
        {NAV_GROUPS.map((group, idx) => {
          const isOpen = collapsed || openGroups[group.id] !== false;
          return (
            <div key={group.id} className={cn(collapsed && idx > 0 && 'border-t border-[#E2EAF6] pt-3')}>
              {!collapsed && (
                <button
                  type="button"
                  onClick={() => toggleGroup(group.id)}
                  data-testid={`button-group-${group.id}`}
                  className="mb-1.5 flex w-full items-center justify-between rounded-lg px-3 py-1 text-[10px] font-bold uppercase tracking-[0.16em] text-[#718096] transition-colors hover:bg-[#EEF4FC]/60 hover:text-[#172B4D]"
                >
                  <span>{group.label}</span>
                  <ChevronRight
                    className={cn(
                      'h-3.5 w-3.5 text-[#94A3B8] transition-transform duration-150',
                      isOpen && 'rotate-90',
                    )}
                  />
                </button>
              )}
              {isOpen && (
                <div className="space-y-0.5">
                  {group.items.map((n) => item(n.href, n.label, n.icon, `link-nav-${n.href.slice(1)}`))}
                </div>
              )}
            </div>
          );
        })}
      </nav>
      <div className="border-t border-[#E2EAF6] px-3 py-3">
        {!collapsed && (
          <div className="px-3 pb-1.5 text-[10px] font-bold uppercase tracking-[0.16em] text-[#718096]">
            Session Control
          </div>
        )}
        {item('/sessions', 'Active Sessions', MonitorSmartphone, 'link-nav-sessions')}
      </div>
    </>
  );
}

function HeaderUserMenu({ admin }: { admin: CurrentAdminResponse }) {
  const signOut = useSignOut();
  const [menuOpen, setMenuOpen] = useState(false);
  const [confirm, setConfirm] = useState<null | 'current' | 'all'>(null);

  const sessionsParams = { status: 'active' as const };
  const attemptsParams = { limit: 4 };

  const { data: sessionsData, isLoading: sessionsLoading } = useListSessions(sessionsParams, {
    query: {
      queryKey: getListSessionsQueryKey(sessionsParams),
      enabled: menuOpen,
      staleTime: 15_000,
    },
  });

  const { data: attemptsData, isLoading: attemptsLoading } = useListLoginAttempts(attemptsParams, {
    query: {
      queryKey: getListLoginAttemptsQueryKey(attemptsParams),
      enabled: menuOpen,
      staleTime: 15_000,
    },
  });

  const currentSession = sessionsData?.sessions.find((s) => s.isCurrent) ?? sessionsData?.sessions[0];
  const otherActiveCount = Math.max(0, (sessionsData?.activeCount ?? 0) - (currentSession ? 1 : 0));

  return (
    <>
      <DropdownMenu open={menuOpen} onOpenChange={setMenuOpen}>
        <DropdownMenuTrigger asChild>
          <button className="flex items-center gap-2.5 rounded-xl border border-[#E6ECF7] bg-white/80 py-1.5 pl-1.5 pr-2.5 transition-colors hover:bg-white" data-testid="button-user-menu">
            <span className="grid h-8 w-8 place-items-center rounded-lg bg-gradient-to-br from-[#172C83] to-[#315CEB] text-xs font-bold text-white">{initials(admin.user.name)}</span>
            <span className="hidden text-left leading-tight sm:block">
              <span className="block text-[13px] font-semibold text-[#172B4D]" data-testid="text-admin-name">{admin.user.name}</span>
              <span className="block text-[11px] text-[#718096]">{admin.user.email}</span>
            </span>
            <ChevronDown className="h-4 w-4 text-[#718096]" />
          </button>
        </DropdownMenuTrigger>
        <DropdownMenuContent align="end" className="w-[336px] rounded-2xl border-[#DCE6F7] p-0 shadow-xl sm:w-[368px]">
          <DropdownMenuLabel className="px-4 py-3">
            <div className="flex items-center justify-between gap-2">
              <div className="min-w-0">
                <div className="truncate text-[13px] font-semibold text-[#172B4D]">{admin.user.name}</div>
                <div className="truncate text-[11px] font-normal text-[#718096]">{admin.user.email}</div>
              </div>
              <span className="shrink-0 rounded-full border border-[#D5E3F8] bg-[#F4F8FF] px-2 py-0.5 text-[10px] font-semibold text-[#172C83]">
                Role - {admin.user.roleName}
              </span>
            </div>
          </DropdownMenuLabel>

          <DropdownMenuSeparator className="my-0" />

          {/* Live Active Session Summary */}
          <div className="px-3.5 py-2.5" data-testid="profile-session-summary">
            <div className="mb-1.5 flex items-center justify-between">
              <span className="text-[10px] font-bold uppercase tracking-[0.14em] text-[#718096]">
                Active Session
              </span>
              <Link
                href="/sessions"
                onClick={() => setMenuOpen(false)}
                className="text-[11px] font-semibold text-[#315CEB] hover:text-[#172C83]"
                data-testid="profile-link-manage-sessions"
              >
                {sessionsData ? `${sessionsData.activeCount} active · Manage` : 'Manage'}
              </Link>
            </div>
            {sessionsLoading ? (
              <div className="space-y-1.5 rounded-xl bg-[#F8FAFE] p-2.5">
                <Skeleton className="h-3.5 w-40" />
                <Skeleton className="h-3 w-28" />
              </div>
            ) : currentSession ? (
              <div className="rounded-xl border border-[#E6ECF7] bg-[#F8FAFE] px-3 py-2 text-[12px]">
                <div className="flex items-center justify-between gap-2">
                  <span className="flex items-center gap-1.5 truncate font-semibold text-[#172B4D]">
                    <span className="live-dot h-2 w-2 shrink-0 rounded-full bg-[#12BFD0]" />
                    <span className="truncate">{currentSession.browser || 'Browser'} · {currentSession.operatingSystem || currentSession.deviceName || 'This device'}</span>
                  </span>
                  <span className="shrink-0 rounded bg-[#EAF3FF] px-1.5 py-0.5 text-[10px] font-semibold text-[#172C83]">
                    Current
                  </span>
                </div>
                <div className="mt-1 flex items-center justify-between text-[11px] text-[#718096]">
                  <span className="font-mono">{currentSession.ipAddress || '—'}</span>
                  <span>
                    Active {fmtRelative(currentSession.lastActivityAt)}
                    {otherActiveCount > 0 ? ` · +${otherActiveCount} other` : ''}
                  </span>
                </div>
              </div>
            ) : (
              <div className="rounded-xl bg-[#F8FAFE] px-3 py-2 text-[11px] text-[#718096]">
                Session details unavailable
              </div>
            )}
          </div>

          <DropdownMenuSeparator className="my-0" />

          {/* Recent Admin Login Activity */}
          <div className="px-3.5 py-2.5" data-testid="profile-login-activity">
            <div className="mb-1.5 flex items-center justify-between">
              <span className="text-[10px] font-bold uppercase tracking-[0.14em] text-[#718096]">
                Admin Login Activity
              </span>
              <Link
                href="/audit-logs?tab=attempts"
                onClick={() => setMenuOpen(false)}
                className="text-[11px] font-semibold text-[#315CEB] hover:text-[#172C83]"
                data-testid="profile-link-all-activity"
              >
                View all
              </Link>
            </div>
            {attemptsLoading ? (
              <div className="space-y-1.5">
                <Skeleton className="h-9 w-full rounded-lg" />
                <Skeleton className="h-9 w-full rounded-lg" />
              </div>
            ) : attemptsData?.items.length ? (
              <div className="max-h-[168px] space-y-1 overflow-y-auto pr-0.5">
                {attemptsData.items.map((a) => (
                  <div
                    key={a.id}
                    className="flex items-start justify-between gap-2 rounded-lg border border-transparent bg-[#F8FAFE]/80 px-2.5 py-1.5 text-[11px] transition-colors hover:border-[#E2EAF6]"
                    data-testid={`profile-attempt-${a.id}`}
                  >
                    <div className="flex min-w-0 items-start gap-2">
                      {a.success ? (
                        <CheckCircle2 className="mt-0.5 h-3.5 w-3.5 shrink-0 text-emerald-600" />
                      ) : (
                        <XCircle className="mt-0.5 h-3.5 w-3.5 shrink-0 text-rose-600" />
                      )}
                      <div className="min-w-0">
                        <div className="flex items-center gap-1.5">
                          <span className={cn('font-semibold', a.success ? 'text-[#172B4D]' : 'text-rose-700')}>
                            {a.success ? 'Sign-in succeeded' : 'Sign-in failed'}
                          </span>
                          {a.isSuspicious && (
                            <span className="rounded bg-amber-100 px-1 py-0.2 text-[9px] font-semibold text-amber-800">
                              Suspicious
                            </span>
                          )}
                        </div>
                        <div className="truncate text-[10px] text-[#718096]">
                          <span className="font-mono">{a.ipAddress}</span>
                          {a.browser ? ` · ${a.browser}` : ''}
                          {!a.success && a.failureReason ? ` · ${a.failureReason}` : ''}
                        </div>
                      </div>
                    </div>
                    <span className="flex shrink-0 items-center gap-1 whitespace-nowrap text-[10px] text-[#718096]">
                      <Clock className="h-2.5 w-2.5" />
                      {fmtRelative(a.createdAt)}
                    </span>
                  </div>
                ))}
              </div>
            ) : (
              <div className="rounded-lg bg-[#F8FAFE] px-3 py-2 text-[11px] text-[#718096]">
                No recent login activity
              </div>
            )}
          </div>

          <DropdownMenuSeparator className="my-0" />

          <div className="p-1.5">
            <DropdownMenuItem asChild className="rounded-lg">
              <Link href="/sessions" data-testid="menu-sessions">
                <MonitorSmartphone className="mr-2 h-4 w-4 text-[#315CEB]" />
                Active Sessions
              </Link>
            </DropdownMenuItem>
            <DropdownMenuItem asChild className="rounded-lg">
              <Link href="/audit-logs?tab=attempts" data-testid="menu-login-activity">
                <ScrollText className="mr-2 h-4 w-4 text-[#315CEB]" />
                Admin Login Activity Logs
              </Link>
            </DropdownMenuItem>
            <DropdownMenuItem asChild className="rounded-lg">
              <Link href="/communication-logs" data-testid="menu-communication-logs">
                <FileClock className="mr-2 h-4 w-4 text-[#315CEB]" />
                Communication Logs
              </Link>
            </DropdownMenuItem>
            <DropdownMenuItem asChild className="rounded-lg">
              <Link href="/communication-settings" data-testid="menu-communication-settings">
                <Radio className="mr-2 h-4 w-4 text-[#315CEB]" />
                Communication Settings
              </Link>
            </DropdownMenuItem>
            <DropdownMenuSeparator />
            <DropdownMenuItem onSelect={() => setConfirm('current')} className="rounded-lg" data-testid="menu-logout-current">
              <LogOut className="mr-2 h-4 w-4" />
              Logout this device
            </DropdownMenuItem>
            <DropdownMenuItem onSelect={() => setConfirm('all')} className="rounded-lg text-rose-600 focus:text-rose-700" data-testid="menu-logout-all">
              <Power className="mr-2 h-4 w-4" />
              Logout all devices
            </DropdownMenuItem>
          </div>
        </DropdownMenuContent>
      </DropdownMenu>
      <ConfirmDialog
        open={confirm === 'current'} onOpenChange={(o) => !o && setConfirm(null)} testId="logout-current"
        title="Sign out of this device?" description="Your current session will be revoked and you will be returned to the sign-in screen."
        confirmLabel="Logout this device" onConfirm={signOut.logoutCurrent} pending={signOut.pendingCurrent}
      />
      <ConfirmDialog
        open={confirm === 'all'} onOpenChange={(o) => !o && setConfirm(null)} testId="logout-all"
        title="Sign out of every device?" description="All active Super Admin sessions, including this one, will be revoked immediately. Anyone signed in elsewhere will be forced to re-authenticate."
        confirmLabel="Logout all devices" onConfirm={signOut.logoutAll} pending={signOut.pendingAll}
      />
    </>
  );
}

export function ProtectedShell({ children }: { children: ReactNode }) {
  const [location, setLocation] = useLocation();
  const [collapsed, setCollapsed] = useState<boolean>(() => {
    try { return localStorage.getItem('digiq_sidebar_collapsed') === 'true'; } catch { return false; }
  });
  const [mobileOpen, setMobileOpen] = useState(false);
  const { data: admin, isLoading, isError } = useGetCurrentAdmin({ query: { queryKey: getGetCurrentAdminQueryKey(), retry: false } });

  const toggleCollapsed = () => {
    setCollapsed((prev) => {
      const next = !prev;
      try { localStorage.setItem('digiq_sidebar_collapsed', String(next)); } catch { /* ignore */ }
      return next;
    });
  };

  useEffect(() => { if (isError) setLocation('/admin'); }, [isError, setLocation]);

  if (isLoading || !admin) {
    return (
      <div className="app-bg flex min-h-[100dvh] items-center justify-center">
        <div className="flex flex-col items-center gap-4">
          <DigiQMark className="h-12 w-12 live-dot" />
          <Skeleton className="h-3 w-40" />
          <span className="text-xs font-medium text-[#718096]">Verifying secure session…</span>
        </div>
      </div>
    );
  }

  const current = [
    ...NAV,
    { href: '/notifications', label: 'Notifications' },
    { href: '/sessions', label: 'Active Sessions' },
    { href: '/communication-logs', label: 'Communication Logs' },
  ].find((n) => n.href === location);

  return (
    <AdminCtx.Provider value={admin}>
      <div className="app-bg flex min-h-[100dvh]">
        <aside className={cn('sidebar-bg sticky top-0 hidden h-[100dvh] shrink-0 flex-col transition-[width] duration-300 md:flex', collapsed ? 'w-[72px]' : 'w-[264px]')}>
          <div className={cn('flex h-[76px] items-center justify-center border-b border-[#C5DCF8]/75', collapsed ? 'px-2' : 'px-5')}>
            <DigiQWordmark collapsed={collapsed} />
          </div>
          <SidebarContent collapsed={collapsed} />
          <Tooltip>
            <TooltipTrigger asChild>
              <button
                onClick={toggleCollapsed}
                aria-label={collapsed ? 'Expand sidebar' : 'Collapse sidebar to icons'}
                className="flex h-11 items-center justify-center gap-2 border-t border-[#C5DCF8]/75 text-xs font-medium text-[#455E87] transition-colors hover:bg-white/55 hover:text-[#172C83]"
                data-testid="button-toggle-sidebar"
              >
                {collapsed ? <ChevronsRight className="h-4 w-4" /> : <><ChevronsLeft className="h-4 w-4" />Collapse</>}
              </button>
            </TooltipTrigger>
            {collapsed && <TooltipContent side="right">Expand sidebar</TooltipContent>}
          </Tooltip>
        </aside>

        {mobileOpen && (
          <div className="fixed inset-0 z-50 md:hidden">
            <div className="absolute inset-0 bg-[#10235D]/35 backdrop-blur-[2px]" onClick={() => setMobileOpen(false)} />
            <aside className="sidebar-bg relative flex h-full w-[274px] flex-col">
              <div className="relative flex h-[76px] items-center justify-center border-b border-[#C5DCF8]/75 px-5">
                <DigiQWordmark />
                <button onClick={() => setMobileOpen(false)} className="absolute right-4 rounded-lg p-1 text-[#455E87] hover:bg-white/60 hover:text-[#172C83]" data-testid="button-close-mobile-nav"><X className="h-5 w-5" /></button>
              </div>
              <SidebarContent collapsed={false} onNavigate={() => setMobileOpen(false)} />
            </aside>
          </div>
        )}

        <div className="flex min-w-0 flex-1 flex-col">
          <header className="sticky top-0 z-30 flex h-16 items-center justify-between gap-3 border-b border-[#E6ECF7] bg-[#F4F7FC]/80 px-4 backdrop-blur-md md:px-8">
            <div className="flex items-center gap-2.5">
              <button className="rounded-lg p-2 text-[#172B4D] md:hidden" onClick={() => setMobileOpen(true)} data-testid="button-open-mobile-nav"><Menu className="h-5 w-5" /></button>
              <button
                type="button"
                onClick={toggleCollapsed}
                aria-label={collapsed ? 'Expand sidebar' : 'Collapse sidebar to icons'}
                title={collapsed ? 'Expand sidebar' : 'Collapse to icons'}
                className="hidden h-9 w-9 items-center justify-center rounded-xl border border-[#DCE6F7] bg-white/80 text-[#455E87] transition-colors hover:bg-white hover:text-[#172C83] md:inline-flex"
                data-testid="button-header-toggle-sidebar"
              >
                {collapsed ? <ChevronsRight className="h-4 w-4" /> : <ChevronsLeft className="h-4 w-4" />}
              </button>
              <div className="text-[13px] text-[#718096]">
                <span className="hidden sm:inline">Super Admin / </span>
                <span className="font-semibold text-[#172B4D]">{current?.label ?? 'Console'}</span>
              </div>
            </div>
            <div className="flex items-center gap-2">
              <NotificationsBell
                scope="super_admin"
                onViewAll={() => setLocation('/notifications')}
                onNavigate={(href) => setLocation(href)}
              />
              <Link href="/sessions" data-testid="link-header-sessions" className="hidden items-center gap-2 rounded-xl border border-[#E6ECF7] bg-white/80 px-3 py-2 text-[12px] font-semibold text-[#172C83] transition-colors hover:bg-white sm:flex">
                <span className="live-dot h-2 w-2 rounded-full bg-[#12BFD0]" />
                Sessions
              </Link>
              <span className="hidden items-center gap-1.5 rounded-xl border border-[#D5E3F8] bg-white/85 px-3 py-2 text-[12px] font-semibold text-[#172C83] lg:flex" data-testid="badge-role">
                <ShieldCheck className="h-3.5 w-3.5 text-[#12BFD0]" />Role - {admin.user.roleName}
              </span>
              <HeaderUserMenu admin={admin} />
            </div>
          </header>
          <main className="mx-auto w-full max-w-[1400px] flex-1 px-4 py-6 md:px-8 md:py-8">{children}</main>
        </div>
      </div>
    </AdminCtx.Provider>
  );
}
