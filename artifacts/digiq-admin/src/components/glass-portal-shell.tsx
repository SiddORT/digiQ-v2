import { useEffect, useState, type ComponentType, type ReactNode } from 'react';
import { Link } from 'wouter';
import { Menu, X } from 'lucide-react';
import { DigiQLogo } from '@/components/brand-logo';
import { cn } from '@/lib/utils';

export interface GlassPortalNavItem {
  key: string;
  label: string;
  icon: ComponentType<{ className?: string }>;
  active: boolean;
  onClick: () => void;
  badge?: number | string;
  badgeTone?: 'default' | 'alert';
  testId?: string;
  mobileTestId?: string;
}

export interface GlassPortalNavGroup {
  label: string;
  items: GlassPortalNavItem[];
}

interface GlassPortalShellProps {
  theme: 'royal' | 'teal';
  brandHref: string;
  portalLabel: string;
  identityTitle: string;
  identitySubtitle?: string;
  identityPill?: ReactNode;
  identityTestId?: string;
  navGroups: GlassPortalNavGroup[];
  navAriaLabel?: string;
  desktopNavTestId?: string;
  mobileNavTestId?: string;
  sidebarFooter?: ReactNode;
  headerTitle?: string;
  headerSubtitle?: string;
  headerActions?: ReactNode;
  topBanner?: ReactNode;
  children: ReactNode;
  contentClassName?: string;
}

export function GlassPortalShell({
  theme,
  brandHref,
  portalLabel,
  identityTitle,
  identitySubtitle,
  identityPill,
  identityTestId,
  navGroups,
  navAriaLabel = 'Portal navigation',
  desktopNavTestId,
  mobileNavTestId,
  sidebarFooter,
  headerTitle,
  headerSubtitle,
  headerActions,
  topBanner,
  children,
  contentClassName,
}: GlassPortalShellProps) {
  const [drawerOpen, setDrawerOpen] = useState(false);
  const isTeal = theme === 'teal';

  useEffect(() => {
    if (!drawerOpen) return;
    const onKeyDown = (e: KeyboardEvent) => {
      if (e.key === 'Escape') setDrawerOpen(false);
    };
    window.addEventListener('keydown', onKeyDown);
    return () => window.removeEventListener('keydown', onKeyDown);
  }, [drawerOpen]);

  const activePillClass = isTeal
    ? 'bg-gradient-to-r from-[#087DE5] to-[#12BFD0] text-white shadow-[0_10px_22px_-10px_rgba(8,125,229,0.68)]'
    : 'bg-gradient-to-r from-[#172C83] via-[#2B52D9] to-[#087DE5] text-white shadow-[0_10px_22px_-10px_rgba(23,44,131,0.65)]';

  const inactiveHoverClass = isTeal
    ? 'text-[#3F556D] hover:bg-white/70 hover:text-[#0C4A5E]'
    : 'text-[#3F5270] hover:bg-white/70 hover:text-[#172C83]';

  const renderNavGroups = (isMobile: boolean) => (
    <nav
      aria-label={isMobile ? `${navAriaLabel} mobile` : navAriaLabel}
      data-testid={isMobile ? mobileNavTestId : desktopNavTestId}
      className="flex-1 space-y-5 overflow-y-auto px-3 py-2"
    >
      {navGroups.map((group) => {
        if (group.items.length === 0) return null;
        return (
          <div key={group.label} className="space-y-1">
            <div className="px-3 pb-1 text-[10px] font-extrabold uppercase tracking-[0.16em] text-[#6B7F99]">
              {group.label}
            </div>
            {group.items.map((item) => {
              const Icon = item.icon;
              return (
                <button
                  key={item.key}
                  type="button"
                  aria-current={item.active ? 'page' : undefined}
                  data-testid={isMobile ? item.mobileTestId : item.testId}
                  onClick={() => {
                    item.onClick();
                    if (isMobile) setDrawerOpen(false);
                  }}
                  className={cn(
                    'group flex w-full cursor-pointer items-center gap-2.5 rounded-xl px-3 py-2.5 text-left text-[13px] font-semibold transition-all duration-150',
                    isMobile && 'min-h-[44px]',
                    item.active ? activePillClass : inactiveHoverClass,
                  )}
                >
                  <span
                    className={cn(
                      'grid h-7 w-7 shrink-0 place-items-center rounded-lg transition-colors',
                      item.active
                        ? 'bg-white/20 text-white'
                        : isTeal
                          ? 'bg-white/70 text-[#0A7D8C] ring-1 ring-[#D4ECF2] group-hover:bg-white'
                          : 'bg-white/70 text-[#2B52D9] ring-1 ring-[#DCE8FA] group-hover:bg-white',
                    )}
                  >
                    <Icon className="h-4 w-4" />
                  </span>
                  <span className="min-w-0 flex-1 truncate">{item.label}</span>
                  {item.badge !== undefined && item.badge !== null && (
                    <span
                      className={cn(
                        'inline-flex min-w-[20px] items-center justify-center rounded-full px-1.5 py-0.5 text-[10px] font-extrabold tabular-nums',
                        item.active
                          ? 'bg-white/22 text-white'
                          : item.badgeTone === 'alert'
                            ? 'bg-rose-500 text-white shadow-xs'
                            : isTeal
                              ? 'bg-[#E2F7FA] text-[#0A6C7A]'
                              : 'bg-[#E8F1FF] text-[#172C83]',
                      )}
                    >
                      {item.badge}
                    </span>
                  )}
                </button>
              );
            })}
          </div>
        );
      })}
    </nav>
  );

  const renderSidebarHeader = (onClose?: () => void) => (
    <div className="px-4 pb-3 pt-4">
      <div className="flex items-center justify-between gap-2">
        <Link href={brandHref} className="shrink-0" onClick={onClose}>
          <DigiQLogo imgClassName="h-9" />
        </Link>
        {onClose ? (
          <button
            type="button"
            onClick={onClose}
            aria-label="Close navigation menu"
            className="grid h-10 w-10 cursor-pointer place-items-center rounded-xl border border-white/80 bg-white/70 text-[#4A5975] transition-colors hover:bg-white hover:text-[#172B4D]"
          >
            <X className="h-4 w-4" />
          </button>
        ) : (
          <span
            className={cn(
              'rounded-full px-2.5 py-0.5 text-[9.5px] font-extrabold uppercase tracking-[0.14em]',
              isTeal
                ? 'border border-[#BFEAEF] bg-[#E8FAFC]/90 text-[#0A6C7A]'
                : 'border border-[#D0E2FC] bg-[#EDF4FF]/90 text-[#172C83]',
            )}
          >
            {portalLabel}
          </span>
        )}
      </div>

      {/* Compact Identity Frosted Card */}
      <div className="portal-glass-tile mt-3.5 rounded-2xl px-3.5 py-2.5">
        <div className="flex items-center justify-between gap-2">
          <div
            className="min-w-0 truncate text-[13px] font-extrabold text-[#172B4D]"
            data-testid={onClose ? undefined : identityTestId}
          >
            {identityTitle}
          </div>
        </div>
        {identitySubtitle && (
          <div className="mt-0.5 truncate text-[11px] font-medium text-[#5A6C86]">
            {identitySubtitle}
          </div>
        )}
        {identityPill && <div className="mt-2">{identityPill}</div>}
      </div>
    </div>
  );

  return (
    <div
      className={cn(
        'portal-glass-scope relative min-h-[100dvh] w-full text-[#172B4D]',
        isTeal ? 'portal-glass-canvas-teal' : 'portal-glass-canvas',
      )}
    >
      {/* Mobile Slide-Over Frosted Drawer */}
      {drawerOpen && (
        <div
          className="fixed inset-0 z-50 lg:hidden"
          role="dialog"
          aria-modal="true"
          aria-label="Portal navigation drawer"
          data-testid="portal-mobile-drawer"
        >
          <div
            className="fixed inset-0 bg-[#0F2147]/28 backdrop-blur-sm transition-opacity"
            onClick={() => setDrawerOpen(false)}
          />
          <aside className="portal-glass-sidebar relative z-10 flex h-full w-[284px] max-w-[85vw] flex-col rounded-r-[26px]">
            {renderSidebarHeader(() => setDrawerOpen(false))}
            {renderNavGroups(true)}
            {sidebarFooter && (
              <div className="border-t border-white/75 p-3">{sidebarFooter}</div>
            )}
          </aside>
        </div>
      )}

      <div className="mx-auto flex min-h-[100dvh] max-w-[1440px] gap-4 p-3 sm:p-4 lg:gap-5 lg:p-5">
        {/* Desktop Floating Frosted-Glass Left Sidebar */}
        <aside className="hidden w-[264px] shrink-0 lg:block">
          <div className="portal-glass-sidebar sticky top-5 flex h-[calc(100dvh-2.5rem)] flex-col rounded-[24px]">
            {renderSidebarHeader()}
            {renderNavGroups(false)}
            {sidebarFooter && (
              <div className="border-t border-white/75 p-3">{sidebarFooter}</div>
            )}
          </div>
        </aside>

        {/* Main Column: Floating Frosted Topbar + Page Content */}
        <div className="flex min-w-0 flex-1 flex-col gap-4 lg:gap-5">
          <div className="portal-glass-topbar-sticky sticky top-0 z-30 -mx-1 -mt-3 px-1 pt-3 sm:-mt-4 sm:pt-4 lg:-mt-5 lg:pt-5">
            <header className="portal-glass-topbar relative z-10 flex items-center justify-between gap-2 rounded-[20px] px-3 py-2.5 sm:gap-3 sm:px-5">
              <div className="flex min-w-0 items-center gap-2 sm:gap-2.5">
                <button
                  type="button"
                  onClick={() => setDrawerOpen(true)}
                  aria-label="Open navigation menu"
                  data-testid="button-portal-mobile-menu"
                  className="grid h-10 w-10 shrink-0 cursor-pointer place-items-center rounded-xl border border-white/90 bg-white/75 text-[#172C83] shadow-xs transition-colors hover:bg-white lg:hidden"
                >
                  <Menu className="h-4.5 w-4.5" />
                </button>

                <Link href={brandHref} className="shrink-0 lg:hidden">
                  <DigiQLogo imgClassName="h-7 sm:h-8" />
                </Link>

                <div className="hidden min-w-0 lg:block">
                  {headerTitle && (
                    <div className="truncate text-[15px] font-extrabold tracking-tight text-[#172B4D]">
                      {headerTitle}
                    </div>
                  )}
                  {headerSubtitle && (
                    <div className="truncate text-[11.5px] font-medium text-[#5A6C86]">
                      {headerSubtitle}
                    </div>
                  )}
                </div>
              </div>

              {headerActions && (
                <div className="flex shrink-0 items-center gap-1.5 sm:gap-2">{headerActions}</div>
              )}
            </header>
          </div>

          {topBanner && <div className="min-w-0">{topBanner}</div>}

          <main className={cn('min-w-0 flex-1 pb-8', contentClassName)}>
            {children}
          </main>
        </div>
      </div>
    </div>
  );
}
