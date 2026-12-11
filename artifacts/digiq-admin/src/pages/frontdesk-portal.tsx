import { useCallback, useEffect, useMemo, useState } from 'react';
import { useLocation } from 'wouter';
import {
  Building2,
  Headset,
  ListOrdered,
  Loader2,
  LogOut,
  Stethoscope,
} from 'lucide-react';
import { ClinicQueueWorkspace } from '@/components/clinic-queue-workspace';
import { GlassPortalShell, type GlassPortalNavGroup } from '@/components/glass-portal-shell';
import { EmptyState } from '@/components/kit';
import { Button } from '@/components/ui/button';
import { useToast } from '@/hooks/use-toast';
import { type ClinicMeResponse } from '@/lib/clinic-api';
import {
  frontDeskAuthApi,
  frontDeskQueueApi,
  type FrontDeskMeResponse,
} from '@/lib/frontdesk-api';

export default function FrontDeskPortalPage() {
  const [, setLocation] = useLocation();
  const { toast } = useToast();

  const [me, setMe] = useState<FrontDeskMeResponse | null>(null);
  const [loading, setLoading] = useState(true);
  const [signingOut, setSigningOut] = useState(false);

  const loadSession = useCallback(async () => {
    setLoading(true);
    try {
      const res = await frontDeskAuthApi.me();
      setMe(res);
    } catch {
      setMe(null);
      setLocation('/frontdesk-login');
    } finally {
      setLoading(false);
    }
  }, [setLocation]);

  useEffect(() => {
    loadSession();
  }, [loadSession]);

  async function handleLogout() {
    setSigningOut(true);
    try {
      await frontDeskAuthApi.logout();
      toast({ title: 'Signed out', description: 'You have been signed out of Front Desk Portal.' });
    } catch {
      // Ignore error and redirect to login
    } finally {
      setSigningOut(false);
      setLocation('/frontdesk-login');
    }
  }

  const adaptedClinicMe: ClinicMeResponse | null = useMemo(() => {
    if (!me) return null;
    return {
      clinic: me.clinic,
      sessionScope: me.sessionScope,
      branch: me.branch,
      csrfToken: me.csrfToken,
      sessionExpiresAt: me.sessionExpiresAt,
      shareUrl: me.shareUrl,
      stats: me.stats,
    };
  }, [me]);

  const navGroups: GlassPortalNavGroup[] = useMemo(
    () => [
      {
        label: 'Operations',
        items: [
          {
            key: 'queue',
            label: 'Live Queue',
            icon: ListOrdered,
            active: true,
            onClick: () => setLocation('/frontdesk-portal'),
            badge: me?.doctors.length || undefined,
            testId: 'nav-frontdesk-live-queue',
            mobileTestId: 'mobile-nav-frontdesk-live-queue',
          },
        ],
      },
    ],
    [me?.doctors.length, setLocation],
  );

  if (loading || !me || !adaptedClinicMe) {
    return (
      <div className="flex min-h-[100dvh] items-center justify-center bg-[#F4F7FC]">
        <div className="flex items-center gap-2.5 rounded-2xl border border-[#DCE6F7] bg-white px-5 py-3.5 text-sm font-semibold text-[#172B4D] shadow-sm">
          <Loader2 className="h-4 w-4 animate-spin text-[#315CEB]" />
          Loading Front Desk Portal...
        </div>
      </div>
    );
  }

  const subtitle = me.branch
    ? `${me.clinic.clinicName} · ${me.branch.branchName} · ${me.doctors.length} assigned doctor${me.doctors.length === 1 ? '' : 's'}`
    : `${me.clinic.clinicName} · ${me.doctors.length} assigned doctor${me.doctors.length === 1 ? '' : 's'}`;

  return (
    <GlassPortalShell
      theme="royal"
      brandHref="/frontdesk-portal"
      portalLabel="Front Desk Portal"
      identityTitle={me.user.displayName}
      identitySubtitle={`@${me.user.username}`}
      navGroups={navGroups}
      headerTitle="Live Queue Management"
      headerSubtitle={subtitle}
      headerActions={
        <div className="flex items-center gap-2.5">
          <div
            className="hidden items-center gap-2 rounded-xl border border-[#DCE6F7] bg-white/90 px-3 py-1.5 text-xs sm:inline-flex"
            data-testid="badge-frontdesk-identity"
          >
            <Headset className="h-3.5 w-3.5 text-[#315CEB]" />
            <span className="font-semibold text-[#172B4D]">{me.user.displayName}</span>
            <span className="font-mono text-[#718096]">@{me.user.username}</span>
          </div>
          <Button
            type="button"
            variant="outline"
            size="sm"
            disabled={signingOut}
            onClick={handleLogout}
            className="rounded-xl border-[#D8E2F2] bg-white/90 text-xs font-semibold text-[#172B4D] hover:bg-rose-50 hover:text-rose-700"
            data-testid="button-frontdesk-logout"
          >
            {signingOut ? (
              <Loader2 className="mr-1.5 h-3.5 w-3.5 animate-spin" />
            ) : (
              <LogOut className="mr-1.5 h-3.5 w-3.5" />
            )}
            Sign Out
          </Button>
        </div>
      }
      sidebarFooter={
        <div className="space-y-2 rounded-xl border border-white/15 bg-white/10 p-3 text-xs text-white/90">
          <div className="flex items-center gap-2 font-semibold">
            <Building2 className="h-3.5 w-3.5 shrink-0 text-[#5CE1EE]" />
            <span className="truncate">{me.clinic.clinicName}</span>
          </div>
          {me.branch && (
            <div className="truncate text-[11px] text-white/75">Branch: {me.branch.branchName}</div>
          )}
          <div className="flex items-center gap-1.5 text-[11px] text-white/75">
            <Stethoscope className="h-3 w-3 text-[#5CE1EE]" />
            <span>
              {me.doctors.length} assigned doctor{me.doctors.length === 1 ? '' : 's'}
            </span>
          </div>
        </div>
      }
    >
      {me.doctors.length === 0 ? (
        <EmptyState
          icon={<Stethoscope className="h-6 w-6" />}
          title="No doctors assigned to your Front Desk account"
          description="Ask your Clinic Administrator to assign one or more doctors to your login so you can manage their live OPD queues."
        />
      ) : (
        <ClinicQueueWorkspace
          me={adaptedClinicMe}
          doctors={me.doctors}
          branches={me.branches}
          api={frontDeskQueueApi}
          canEdit
        />
      )}
    </GlassPortalShell>
  );
}
