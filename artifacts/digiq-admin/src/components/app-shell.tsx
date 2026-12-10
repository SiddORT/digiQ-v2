import { createContext, useContext, useEffect, useState, type ReactNode } from 'react';
import { Link, useLocation } from 'wouter';
import { useQueryClient } from '@tanstack/react-query';
import {
  useGetCurrentAdmin, getGetCurrentAdminQueryKey, useLogoutCurrentDevice, useLogoutAllDevices,
  useListSessions, getListSessionsQueryKey, useListLoginAttempts, getListLoginAttemptsQueryKey,
  type CurrentAdminResponse,
} from '@workspace/api-client-react';
import {
  LayoutDashboard, Building2, CreditCard, Inbox, Star, Stethoscope, Award, LifeBuoy, Mail,
  MessageSquareText, Radio, FileClock, BarChart3, ScrollText, UserCog, Shield, Settings, KeyRound, MonitorSmartphone, LogOut,
  ChevronsLeft, ChevronsRight, Menu, ShieldCheck, ChevronDown, ChevronRight, X, Power,
  CheckCircle2, XCircle, Clock, ShieldOff, BookOpen,
} from 'lucide-react';
import { cn } from '@/lib/utils';
import { DigiQWordmark, DigiQMark } from '@/components/brand-logo';
import { NotificationsBell } from '@/components/notifications-bell';
import { initials, errorMessage, fmtRelative } from '@/lib/auth';
import {
  hasAdminPermission,
  isAdminSuperAdmin,
  type AdminActionKey,
  type AdminClinicScope,
  type AdminModuleKey,
  type AdminPermissionMatrix,
} from '@/lib/admin-rbac';
import { Skeleton } from '@/components/ui/skeleton';
import { Button } from '@/components/ui/button';
import {
  DropdownMenu, DropdownMenuContent, DropdownMenuItem, DropdownMenuLabel, DropdownMenuSeparator, DropdownMenuTrigger,
} from '@/components/ui/dropdown-menu';
import {
  AlertDialog, AlertDialogAction, AlertDialogCancel, AlertDialogContent, AlertDialogDescription, AlertDialogFooter, AlertDialogHeader, AlertDialogTitle,
} from '@/components/ui/alert-dialog';
import { Tooltip, TooltipContent, TooltipTrigger } from '@/components/ui/tooltip';
import { useToast } from '@/hooks/use-toast';

export type EnrichedAdminResponse = CurrentAdminResponse & {
  isSuperAdmin?: boolean;
  permissions?: AdminPermissionMatrix;
  clinicScope?: AdminClinicScope;
};

type NavItemDef = {
  href: string;
  label: string;
  icon: typeof LayoutDashboard;
  moduleKey?: AdminModuleKey;
  superAdminOnly?: boolean;
};

export const NAV_GROUPS: Array<{ id: string; label: string; items: NavItemDef[] }> = [
  {
    id: 'operations',
    label: 'Operations',
    items: [
      { href: '/dashboard', label: 'Dashboard', icon: LayoutDashboard, moduleKey: 'dashboard' },
      { href: '/clinics', label: 'Clinics', icon: Building2, moduleKey: 'clinics' },
      { href: '/plans', label: 'Plans', icon: CreditCard, superAdminOnly: true },
      { href: '/enquiries', label: 'Enquiries', icon: Inbox, superAdminOnly: true },
      { href: '/feedbacks', label: 'Feedbacks', icon: Star, superAdminOnly: true },
      { href: '/doctors', label: 'Doctors', icon: Stethoscope, moduleKey: 'doctors' },
      { href: '/specializations', label: 'Specializations', icon: Award, moduleKey: 'specializations' },
      { href: '/support-tickets', label: 'Support Tickets', icon: LifeBuoy, moduleKey: 'support_tickets' },
    ],
  },
  {
    id: 'communications',
    label: 'Communications',
    items: [
      { href: '/email-templates', label: 'Email Templates', icon: Mail, moduleKey: 'email_templates' },
      { href: '/sms-templates', label: 'SMS Templates', icon: MessageSquareText, moduleKey: 'sms_templates' },
      { href: '/communication-settings', label: 'Communication Settings', icon: Radio, moduleKey: 'communication_settings' },
    ],
  },
  {
    id: 'governance',
    label: 'Security & Governance',
    items: [
      { href: '/reports-analytics', label: 'Reports & Analytics', icon: BarChart3, moduleKey: 'reports_analytics' },
      { href: '/audit-logs', label: 'Audit Logs', icon: ScrollText, moduleKey: 'audit_logs' },
      { href: '/admin-users', label: 'Admin Users', icon: UserCog, moduleKey: 'admin_users' },
      { href: '/role-master', label: 'Role Master', icon: Shield, moduleKey: 'role_master' },
      { href: '/change-password', label: 'Change Password', icon: KeyRound, moduleKey: 'settings' },
    ],
  },
];

export const NAV = NAV_GROUPS.flatMap((g) => g.items);

const ROUTE_PERMISSION_RULES: Array<{ prefix: string; moduleKey?: AdminModuleKey; anyOf?: AdminModuleKey[]; superAdminOnly?: boolean }> = [
  { prefix: '/dashboard', moduleKey: 'dashboard' },
  { prefix: '/clinics', moduleKey: 'clinics' },
  { prefix: '/plans', superAdminOnly: true },
  { prefix: '/enquiries', superAdminOnly: true },
  { prefix: '/feedbacks', superAdminOnly: true },
  { prefix: '/doctors', moduleKey: 'doctors' },
  { prefix: '/specializations', moduleKey: 'specializations' },
  { prefix: '/support-tickets', moduleKey: 'support_tickets' },
  { prefix: '/email-templates', moduleKey: 'email_templates' },
  { prefix: '/sms-templates', moduleKey: 'sms_templates' },
  { prefix: '/communication-settings', moduleKey: 'communication_settings' },
  { prefix: '/communication-logs', moduleKey: 'communication_logs' },
  { prefix: '/notifications', moduleKey: 'notifications' },
  { prefix: '/audit-logs', moduleKey: 'audit_logs' },
  { prefix: '/sessions', moduleKey: 'sessions' },
  { prefix: '/admin-users', anyOf: ['admin_users', 'role_master'] },
  { prefix: '/role-master', moduleKey: 'role_master' },
  { prefix: '/reports-analytics', moduleKey: 'reports_analytics' },
  { prefix: '/settings', moduleKey: 'settings' },
  { prefix: '/change-password', moduleKey: 'settings' },
  { prefix: '/patients', superAdminOnly: true },
  { prefix: '/appointments', superAdminOnly: true },
  { prefix: '/qr-management', superAdminOnly: true },
  { prefix: '/queue-management', superAdminOnly: true },
];

const AdminCtx = createContext<EnrichedAdminResponse | null>(null);
export const useAdmin = () => useContext(AdminCtx);

export function useAdminPermission() {
  const admin = useAdmin();
  const isSuperAdmin = isAdminSuperAdmin(admin);
  const can = (moduleKey: AdminModuleKey, action: AdminActionKey = 'view') =>
    hasAdminPermission(admin, moduleKey, action);
  return { admin, isSuperAdmin, can };
}

function canAccessRoute(admin: EnrichedAdminResponse, path: string): boolean {
  if (isAdminSuperAdmin(admin)) return true;
  const rule = ROUTE_PERMISSION_RULES.find(
    (r) => path === r.prefix || path.startsWith(`${r.prefix}/`),
  );
  if (!rule) return true;
  if (rule.superAdminOnly) return false;
  if (rule.anyOf) {
    return rule.anyOf.some((mod) => hasAdminPermission(admin, mod, 'view'));
  }
  if (rule.moduleKey) {
    return hasAdminPermission(admin, rule.moduleKey, 'view');
  }
  return true;
}

function firstPermittedRoute(admin: EnrichedAdminResponse): string | null {
  for (const item of NAV) {
    if (item.superAdminOnly) {
      if (isAdminSuperAdmin(admin)) return item.href;
      continue;
    }
    if (!item.moduleKey || hasAdminPermission(admin, item.moduleKey, 'view')) {
      return item.href;
    }
  }
  if (hasAdminPermission(admin, 'sessions', 'view')) return '/sessions';
  if (hasAdminPermission(admin, 'notifications', 'view')) return '/notifications';
  return null;
}

/** Shared sign-out helpers: clears the cache and routes to /admin. */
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

function SidebarContent({
  collapsed,
  admin,
  onNavigate,
}: {
  collapsed: boolean;
  admin: EnrichedAdminResponse;
  onNavigate?: () => void;
}) {
  const [location] = useLocation();
  const [openGroups, setOpenGroups] = useState<Record<string, boolean>>({
    operations: true,
    communications: true,
    governance: true,
  });

  const superAdmin = isAdminSuperAdmin(admin);
  const canViewSessions = hasAdminPermission(admin, 'sessions', 'view');

  const visibleGroups = NAV_GROUPS.map((group) => ({
    ...group,
    items: group.items.filter((n) => {
      if (n.superAdminOnly) return superAdmin;
      if (!n.moduleKey) return true;
      return hasAdminPermission(admin, n.moduleKey, 'view');
    }),
  })).filter((g) => g.items.length > 0);

  const toggleGroup = (id: string) =>
    setOpenGroups((prev) => ({ ...prev, [id]: !prev[id] }));

  const item = (href: string, label: string, Icon: typeof LayoutDashboard, testId: string) => {
    const active = location === href || location.startsWith(`${href}/`);
    const link = (
      <Link
        href={href}
        onClick={onNavigate}
        data-testid={testId}
        className={cn(
          'group relative flex items-center gap-3 rounded-xl px-3 py-2.5 text-[13px] transition-all duration-150 lg:py-2',
          onNavigate && 'min-h-[44px]',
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
        {visibleGroups.map((group, idx) => {
          const isOpen = collapsed || openGroups[group.id] !== false;
          return (
            <div key={group.id} className={cn(collapsed && idx > 0 && 'border-t border-[#E2EAF6] pt-3')}>
              {!collapsed && (
                <button
                  type="button"
                  onClick={() => toggleGroup(group.id)}
                  data-testid={`button-group-${group.id}`}
                  className="mb-1.5 flex w-full items-center justify-between rounded-lg px-3 py-2 text-[10px] font-bold uppercase tracking-[0.16em] text-[#718096] transition-colors hover:bg-[#EEF4FC]/60 hover:text-[#172B4D] lg:py-1"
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
      {canViewSessions && (
        <div className="border-t border-[#E2EAF6] px-3 py-3">
          {!collapsed && (
            <div className="px-3 pb-1.5 text-[10px] font-bold uppercase tracking-[0.16em] text-[#718096]">
              Session Control
            </div>
          )}
          {item('/sessions', 'Active Sessions', MonitorSmartphone, 'link-nav-sessions')}
        </div>
      )}
    </>
  );
}

function HeaderUserMenu({ admin }: { admin: EnrichedAdminResponse }) {
  const signOut = useSignOut();
  const [menuOpen, setMenuOpen] = useState(false);
  const [confirm, setConfirm] = useState<null | 'current' | 'all'>(null);

  const canViewSettings = hasAdminPermission(admin, 'settings', 'view');
  const canViewSessions = hasAdminPermission(admin, 'sessions', 'view');
  const canViewAudit = hasAdminPermission(admin, 'audit_logs', 'view');
  const canViewCommLogs = hasAdminPermission(admin, 'communication_logs', 'view');
  const canViewCommSettings = hasAdminPermission(admin, 'communication_settings', 'view');

  const sessionsParams = { status: 'active' as const };
  const attemptsParams = { limit: 4 };

  const { data: sessionsData, isLoading: sessionsLoading } = useListSessions(sessionsParams, {
    query: {
      queryKey: getListSessionsQueryKey(sessionsParams),
      enabled: menuOpen && canViewSessions,
      staleTime: 15_000,
    },
  });

  const { data: attemptsData, isLoading: attemptsLoading } = useListLoginAttempts(attemptsParams, {
    query: {
      queryKey: getListLoginAttemptsQueryKey(attemptsParams),
      enabled: menuOpen && canViewAudit,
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
        <DropdownMenuContent align="end" className="w-[min(336px,calc(100vw-1.5rem))] rounded-2xl border-[#DCE6F7] p-0 shadow-xl sm:w-[368px]">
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

          {canViewSessions && (
            <>
              <DropdownMenuSeparator className="my-0" />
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
                    <div className="mt-1 flex flex-wrap items-center justify-between gap-x-2 gap-y-0.5 text-[11px] text-[#718096]">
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
            </>
          )}

          {canViewAudit && (
            <>
              <DropdownMenuSeparator className="my-0" />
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
            </>
          )}

          <DropdownMenuSeparator className="my-0" />

          <div className="p-1.5">
            {canViewSettings && (
              <DropdownMenuItem asChild className="rounded-lg">
                <Link href="/settings" data-testid="menu-security-settings">
                  <Settings className="mr-2 h-4 w-4 text-[#315CEB]" />
                  Security & Account Settings
                </Link>
              </DropdownMenuItem>
            )}
            {canViewSessions && (
              <DropdownMenuItem asChild className="rounded-lg">
                <Link href="/sessions" data-testid="menu-sessions">
                  <MonitorSmartphone className="mr-2 h-4 w-4 text-[#315CEB]" />
                  Active Sessions
                </Link>
              </DropdownMenuItem>
            )}
            {canViewAudit && (
              <DropdownMenuItem asChild className="rounded-lg">
                <Link href="/audit-logs?tab=attempts" data-testid="menu-login-activity">
                  <ScrollText className="mr-2 h-4 w-4 text-[#315CEB]" />
                  Admin Login Activity Logs
                </Link>
              </DropdownMenuItem>
            )}
            {canViewCommLogs && (
              <DropdownMenuItem asChild className="rounded-lg">
                <Link href="/communication-logs" data-testid="menu-communication-logs">
                  <FileClock className="mr-2 h-4 w-4 text-[#315CEB]" />
                  Communication Logs
                </Link>
              </DropdownMenuItem>
            )}
            {canViewCommSettings && (
              <DropdownMenuItem asChild className="rounded-lg">
                <Link href="/communication-settings" data-testid="menu-communication-settings">
                  <Radio className="mr-2 h-4 w-4 text-[#315CEB]" />
                  Communication Settings
                </Link>
              </DropdownMenuItem>
            )}
            <DropdownMenuItem asChild className="rounded-lg">
              <Link href="/documentation" onClick={() => setMenuOpen(false)} data-testid="menu-documentation">
                <BookOpen className="mr-2 h-4 w-4 text-[#315CEB]" />
                Documentation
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
        title="Sign out of every device?" description="All active admin sessions for your account, including this one, will be revoked immediately."
        confirmLabel="Logout all devices" onConfirm={signOut.logoutAll} pending={signOut.pendingAll}
      />
    </>
  );
}

function AccessDeniedScreen({ admin }: { admin: EnrichedAdminResponse }) {
  const [, setLocation] = useLocation();
  const signOut = useSignOut();
  const fallbackRoute = firstPermittedRoute(admin);

  return (
    <div
      className="mx-auto flex max-w-lg flex-col items-center justify-center rounded-2xl border border-[#DCE6F7] bg-white p-8 text-center shadow-sm"
      data-testid="screen-access-denied"
    >
      <div className="mb-4 grid h-14 w-14 place-items-center rounded-2xl bg-rose-50 text-rose-600">
        <ShieldOff className="h-7 w-7" />
      </div>
      <h2 className="text-xl font-bold text-[#172B4D]">Access Denied</h2>
      <p className="mt-2 text-sm text-[#718096]">
        Your assigned role (<span className="font-semibold text-[#172B4D]">{admin.user.roleName}</span>) does not include permission to view this page. Contact a Super Admin if you need access.
      </p>
      <div className="mt-6 flex flex-wrap items-center justify-center gap-3">
        {fallbackRoute && (
          <Button
            type="button"
            onClick={() => setLocation(fallbackRoute)}
            className="rounded-xl bg-[#172C83] text-white hover:bg-[#10235D]"
            data-testid="button-go-permitted-home"
          >
            Go to permitted page
          </Button>
        )}
        <Button
          type="button"
          variant="outline"
          onClick={signOut.logoutCurrent}
          className="rounded-xl"
        >
          Sign out
        </Button>
      </div>
    </div>
  );
}

export function ProtectedShell({ children }: { children: ReactNode }) {
  const [location, setLocation] = useLocation();
  const [collapsed, setCollapsed] = useState<boolean>(() => {
    try { return localStorage.getItem('digiq_sidebar_collapsed') === 'true'; } catch { return false; }
  });
  const [mobileOpen, setMobileOpen] = useState(false);
  const { data: rawAdmin, isLoading, isError } = useGetCurrentAdmin({
    query: { queryKey: getGetCurrentAdminQueryKey(), retry: false },
  });
  const admin = rawAdmin as EnrichedAdminResponse | undefined;

  const toggleCollapsed = () => {
    setCollapsed((prev) => {
      const next = !prev;
      try { localStorage.setItem('digiq_sidebar_collapsed', String(next)); } catch { /* ignore */ }
      return next;
    });
  };

  useEffect(() => { if (isError) setLocation('/admin'); }, [isError, setLocation]);

  // If a non-Super Admin lands on /dashboard without dashboard:view, redirect to their first permitted page
  useEffect(() => {
    if (!admin) return;
    if (location === '/dashboard' && !canAccessRoute(admin, '/dashboard')) {
      const first = firstPermittedRoute(admin);
      if (first && first !== '/dashboard') {
        setLocation(first);
      }
    }
  }, [admin, location, setLocation]);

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
    { href: '/settings', label: 'Security & Account Settings' },
    { href: '/notifications', label: 'Notifications' },
    { href: '/sessions', label: 'Active Sessions' },
    { href: '/communication-logs', label: 'Communication Logs' },
    { href: '/documentation', label: 'Documentation' },
  ].find((n) => location === n.href || location.startsWith(`${n.href}/`));

  const permitted = canAccessRoute(admin, location);
  const canViewNotifications = hasAdminPermission(admin, 'notifications', 'view');

  return (
    <AdminCtx.Provider value={admin}>
      <div className="app-bg flex min-h-[100dvh]">
        <aside className={cn('sidebar-bg sticky top-0 hidden h-[100dvh] shrink-0 flex-col transition-[width] duration-300 lg:flex print:hidden', collapsed ? 'w-[72px]' : 'w-[264px]')}>
          <div className={cn('flex h-[76px] items-center justify-center border-b border-[#C5DCF8]/75', collapsed ? 'px-2' : 'px-5')}>
            <DigiQWordmark collapsed={collapsed} />
          </div>
          <SidebarContent collapsed={collapsed} admin={admin} />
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
          <div className="fixed inset-0 z-50 lg:hidden" role="dialog" aria-modal="true" aria-label="Admin navigation menu">
            <div className="absolute inset-0 bg-[#10235D]/35 backdrop-blur-[2px]" onClick={() => setMobileOpen(false)} />
            <aside className="sidebar-bg relative flex h-full w-[274px] max-w-[85vw] flex-col">
              <div className="relative flex h-[76px] items-center justify-center border-b border-[#C5DCF8]/75 px-5">
                <DigiQWordmark />
                <button
                  type="button"
                  onClick={() => setMobileOpen(false)}
                  aria-label="Close navigation menu"
                  className="absolute right-3 grid h-10 w-10 place-items-center rounded-xl text-[#455E87] hover:bg-white/60 hover:text-[#172C83]"
                  data-testid="button-close-mobile-nav"
                >
                  <X className="h-5 w-5" />
                </button>
              </div>
              <SidebarContent collapsed={false} admin={admin} onNavigate={() => setMobileOpen(false)} />
            </aside>
          </div>
        )}

        <div className="flex min-w-0 flex-1 flex-col">
          <header className="sticky top-0 z-30 flex h-16 items-center justify-between gap-2.5 border-b border-[#E6ECF7] bg-[#F4F7FC]/80 px-3 backdrop-blur-md sm:gap-3 sm:px-6 lg:px-8 print:hidden">
            <div className="flex min-w-0 flex-1 items-center gap-2 sm:gap-2.5">
              <button
                type="button"
                aria-label="Open navigation menu"
                className="grid h-10 w-10 shrink-0 place-items-center rounded-xl text-[#172B4D] hover:bg-white/70 lg:hidden"
                onClick={() => setMobileOpen(true)}
                data-testid="button-open-mobile-nav"
              >
                <Menu className="h-5 w-5" />
              </button>
              <button
                type="button"
                onClick={toggleCollapsed}
                aria-label={collapsed ? 'Expand sidebar' : 'Collapse sidebar to icons'}
                title={collapsed ? 'Expand sidebar' : 'Collapse to icons'}
                className="hidden h-9 w-9 shrink-0 items-center justify-center rounded-xl border border-[#DCE6F7] bg-white/80 text-[#455E87] transition-colors hover:bg-white hover:text-[#172C83] lg:inline-flex"
                data-testid="button-header-toggle-sidebar"
              >
                {collapsed ? <ChevronsRight className="h-4 w-4" /> : <ChevronsLeft className="h-4 w-4" />}
              </button>
              <div className="min-w-0 truncate text-[13px] text-[#718096]">
                <span className="hidden sm:inline">{isAdminSuperAdmin(admin) ? 'Super Admin' : 'Admin'} / </span>
                <span className="font-semibold text-[#172B4D]">{current?.label ?? 'Console'}</span>
              </div>
            </div>
            <div className="flex shrink-0 items-center gap-1.5 sm:gap-2">
              {canViewNotifications && (
                <NotificationsBell
                  scope="super_admin"
                  onViewAll={() => setLocation('/notifications')}
                  onNavigate={(href) => setLocation(href)}
                />
              )}
              <span className="hidden items-center gap-1.5 rounded-xl border border-[#D5E3F8] bg-white/85 px-3 py-2 text-[12px] font-semibold text-[#172C83] lg:flex" data-testid="badge-role">
                <ShieldCheck className="h-3.5 w-3.5 text-[#12BFD0]" />Role - {admin.user.roleName}
              </span>
              <HeaderUserMenu admin={admin} />
            </div>
          </header>
          <main className="mx-auto w-full max-w-[1400px] flex-1 px-4 py-6 md:px-8 md:py-8">
            {permitted ? children : <AccessDeniedScreen admin={admin} />}
          </main>
        </div>
      </div>
    </AdminCtx.Provider>
  );
}
