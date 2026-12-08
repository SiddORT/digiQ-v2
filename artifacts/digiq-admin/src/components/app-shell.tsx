import { createContext, useContext, useEffect, useState, type ReactNode } from 'react';
import { Link, useLocation } from 'wouter';
import { useQueryClient } from '@tanstack/react-query';
import {
  useGetCurrentAdmin, getGetCurrentAdminQueryKey, useLogoutCurrentDevice, useLogoutAllDevices,
  type CurrentAdminResponse,
} from '@workspace/api-client-react';
import {
  LayoutDashboard, Building2, Stethoscope, Users, CalendarClock, QrCode, ListOrdered, Bell, Mail,
  MessageSquareText, Radio, BarChart3, ScrollText, UserCog, Settings, MonitorSmartphone, LogOut,
  ChevronsLeft, ChevronsRight, Menu, ShieldCheck, ChevronDown, ChevronRight, X, Power,
} from 'lucide-react';
import { cn } from '@/lib/utils';
import { DigiQWordmark, DigiQMark } from '@/components/brand-logo';
import { initials, errorMessage } from '@/lib/auth';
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
      { href: '/patients', label: 'Patients', icon: Users },
      { href: '/appointments', label: 'Appointments', icon: CalendarClock },
      { href: '/qr-management', label: 'QR Management', icon: QrCode },
      { href: '/queue-management', label: 'Queue Management', icon: ListOrdered },
    ],
  },
  {
    id: 'communications',
    label: 'Communications',
    items: [
      { href: '/notifications', label: 'Notifications', icon: Bell },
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
    setLocation('/login');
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
            ? 'bg-[#EAF3FF]/90 font-semibold text-[#172C83] shadow-[inset_0_0_0_1px_rgba(49,92,235,0.14)]'
            : 'font-medium text-[#4A5975] hover:bg-[#EEF4FC]/85 hover:text-[#172B4D]',
          collapsed && 'justify-center px-0',
        )}
      >
        {active && (
          <span className="absolute left-0 top-1/2 h-5 w-[3px] -translate-y-1/2 rounded-r-full bg-gradient-to-b from-[#315CEB] to-[#12BFD0]" />
        )}
        <Icon
          className={cn(
            'h-[17px] w-[17px] shrink-0 transition-colors',
            active ? 'text-[#315CEB]' : 'text-[#718096] group-hover:text-[#315CEB]',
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
  const [confirm, setConfirm] = useState<null | 'current' | 'all'>(null);
  return (
    <>
      <DropdownMenu>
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
        <DropdownMenuContent align="end" className="w-64 rounded-xl">
          <DropdownMenuLabel>
            <div className="text-[13px] font-semibold text-[#172B4D]">{admin.user.name}</div>
            <div className="text-xs font-normal text-[#718096]">Role ID {admin.user.roleId} · {admin.user.roleName}</div>
          </DropdownMenuLabel>
          <DropdownMenuSeparator />
          <DropdownMenuItem asChild><Link href="/sessions" data-testid="menu-sessions"><MonitorSmartphone className="mr-2 h-4 w-4" />Active Sessions</Link></DropdownMenuItem>
          <DropdownMenuItem asChild><Link href="/settings" data-testid="menu-settings"><Settings className="mr-2 h-4 w-4" />Security Settings</Link></DropdownMenuItem>
          <DropdownMenuSeparator />
          <DropdownMenuItem onSelect={() => setConfirm('current')} data-testid="menu-logout-current"><LogOut className="mr-2 h-4 w-4" />Logout this device</DropdownMenuItem>
          <DropdownMenuItem onSelect={() => setConfirm('all')} className="text-rose-600 focus:text-rose-700" data-testid="menu-logout-all"><Power className="mr-2 h-4 w-4" />Logout all devices</DropdownMenuItem>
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
  const [collapsed, setCollapsed] = useState(false);
  const [mobileOpen, setMobileOpen] = useState(false);
  const { data: admin, isLoading, isError } = useGetCurrentAdmin({ query: { queryKey: getGetCurrentAdminQueryKey(), retry: false } });

  useEffect(() => { if (isError) setLocation('/login'); }, [isError, setLocation]);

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

  const current = [...NAV, { href: '/sessions', label: 'Active Sessions' }].find((n) => n.href === location);

  return (
    <AdminCtx.Provider value={admin}>
      <div className="app-bg flex min-h-[100dvh]">
        <aside className={cn('sidebar-bg sticky top-0 hidden h-[100dvh] shrink-0 flex-col transition-[width] duration-300 md:flex', collapsed ? 'w-[76px]' : 'w-[264px]')}>
          <div className={cn('flex h-16 items-center border-b border-[#E2EAF6]', collapsed ? 'justify-center' : 'px-5')}>
            <DigiQWordmark collapsed={collapsed} />
          </div>
          <SidebarContent collapsed={collapsed} />
          <button
            onClick={() => setCollapsed((c) => !c)}
            className="flex h-11 items-center justify-center gap-2 border-t border-[#E2EAF6] text-xs font-medium text-[#64748B] transition-colors hover:bg-[#EEF4FC]/70 hover:text-[#172B4D]"
            data-testid="button-toggle-sidebar"
          >
            {collapsed ? <ChevronsRight className="h-4 w-4" /> : <><ChevronsLeft className="h-4 w-4" />Collapse</>}
          </button>
        </aside>

        {mobileOpen && (
          <div className="fixed inset-0 z-50 md:hidden">
            <div className="absolute inset-0 bg-[#10235D]/35 backdrop-blur-[2px]" onClick={() => setMobileOpen(false)} />
            <aside className="sidebar-bg relative flex h-full w-[274px] flex-col bg-white/95">
              <div className="flex h-16 items-center justify-between border-b border-[#E2EAF6] px-5">
                <DigiQWordmark />
                <button onClick={() => setMobileOpen(false)} className="rounded-lg p-1 text-[#64748B] hover:bg-[#EEF4FC] hover:text-[#172B4D]" data-testid="button-close-mobile-nav"><X className="h-5 w-5" /></button>
              </div>
              <SidebarContent collapsed={false} onNavigate={() => setMobileOpen(false)} />
            </aside>
          </div>
        )}

        <div className="flex min-w-0 flex-1 flex-col">
          <header className="sticky top-0 z-30 flex h-16 items-center justify-between gap-3 border-b border-[#E6ECF7] bg-[#F4F7FC]/80 px-4 backdrop-blur-md md:px-8">
            <div className="flex items-center gap-3">
              <button className="rounded-lg p-2 text-[#172B4D] md:hidden" onClick={() => setMobileOpen(true)} data-testid="button-open-mobile-nav"><Menu className="h-5 w-5" /></button>
              <div className="text-[13px] text-[#718096]">
                <span className="hidden sm:inline">Super Admin / </span>
                <span className="font-semibold text-[#172B4D]">{current?.label ?? 'Console'}</span>
              </div>
            </div>
            <div className="flex items-center gap-2">
              <Link href="/sessions" data-testid="link-header-sessions" className="hidden items-center gap-2 rounded-xl border border-[#E6ECF7] bg-white/80 px-3 py-2 text-[12px] font-semibold text-[#172C83] transition-colors hover:bg-white sm:flex">
                <span className="live-dot h-2 w-2 rounded-full bg-[#12BFD0]" />
                Sessions
              </Link>
              <span className="hidden items-center gap-1.5 rounded-xl border border-[#D5E3F8] bg-white/85 px-3 py-2 text-[12px] font-semibold text-[#172C83] lg:flex" data-testid="badge-role">
                <ShieldCheck className="h-3.5 w-3.5 text-[#12BFD0]" />Role {admin.user.roleId} · {admin.user.roleName}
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
