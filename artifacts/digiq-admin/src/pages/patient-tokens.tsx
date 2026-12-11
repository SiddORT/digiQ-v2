import { useCallback, useEffect, useMemo, useRef, useState, type FormEvent } from 'react';
import { formatDoctorName } from '@/lib/doctor-name';
import { Link, useLocation, useRoute, useSearch } from 'wouter';
import {
  AlertCircle,
  ArrowRight,
  Building2,
  Calendar,
  CalendarCheck2,
  CalendarClock,
  CalendarPlus,
  CalendarX2,
  CheckCircle2,
  Clock,
  History,
  LayoutDashboard,
  LifeBuoy,
  Loader2,
  LogOut,
  MapPin,
  MessageSquareHeart,
  Phone,
  RefreshCw,
  RotateCcw,
  Stethoscope,
  Ticket,
  UserRound,
  XCircle,
} from 'lucide-react';
import { GlassPortalShell, type GlassPortalNavGroup } from '@/components/glass-portal-shell';
import { NotificationsBell } from '@/components/notifications-bell';
import { PatientSupportView } from '@/components/patient-support-view';
import { PortalFeedbackSection } from '@/components/portal-feedback-section';
import { Button } from '@/components/ui/button';
import { CheckInQrPass } from '@/components/checkin-qr-pass';
import { Input } from '@/components/ui/input';
import { Label } from '@/components/ui/label';
import { useToast } from '@/hooks/use-toast';
import {
  patientApi,
  type BookingStatus,
  type PatientAccount,
  type PatientBookingScope,
  type PatientBookingSummary,
  type QueueBookingItem,
} from '@/lib/patient-api';
import { formatIsoDateLong, formatSlotRange } from '@/lib/schedule-utils';
import { patientSupportApi, type TicketSummaryCounts } from '@/lib/support-api';
import { cn } from '@/lib/utils';

type HubTab = 'all' | 'upcoming' | 'visited' | 'cancelled';
type PortalSection = 'overview' | 'appointments' | 'doctors' | 'feedback' | 'support' | 'profile';

const ACTIVE_STATUSES: BookingStatus[] = ['booked', 'checked_in', 'in_consultation'];
const LIVE_POLL_INTERVAL_SECONDS = 60;

function getScheduleStatusBadge(b: QueueBookingItem): {
  label: string;
  className: string;
  dotClass: string;
} | null {
  if (!b.isToday || !ACTIVE_STATUSES.includes(b.status) || !b.scheduleStatus) {
    return null;
  }
  const label = b.scheduleStatusLabel || '';
  switch (b.scheduleStatus) {
    case 'on_time':
      return {
        label: label || 'On Time',
        className: 'bg-emerald-50 text-emerald-800 border-emerald-200',
        dotClass: 'bg-emerald-500',
      };
    case 'delayed':
      return {
        label: label || `Delayed by ~${Math.max(1, b.delayMinutes ?? 5)} min`,
        className:
          (b.delayMinutes ?? 0) >= 20
            ? 'bg-rose-50 text-rose-800 border-rose-200'
            : 'bg-amber-50 text-amber-900 border-amber-200',
        dotClass: (b.delayMinutes ?? 0) >= 20 ? 'bg-rose-500' : 'bg-amber-500',
      };
    case 'early':
      return {
        label: label || `Running ~${Math.abs(b.delayMinutes ?? 5)} min early`,
        className: 'bg-sky-50 text-sky-800 border-sky-200',
        dotClass: 'bg-sky-500',
      };
    case 'in_consultation':
      return {
        label: label || 'In Consultation',
        className: 'bg-indigo-50 text-indigo-800 border-indigo-200',
        dotClass: 'bg-indigo-500',
      };
    case 'paused':
      return {
        label: label || 'Queue Paused',
        className: 'bg-amber-50 text-amber-800 border-amber-200',
        dotClass: 'bg-amber-500',
      };
    case 'stopped':
      return {
        label: label || 'Queue Stopped',
        className: 'bg-rose-50 text-rose-800 border-rose-200',
        dotClass: 'bg-rose-500',
      };
    case 'ended':
      return {
        label: label || 'Queue Ended',
        className: 'bg-slate-100 text-slate-700 border-slate-300',
        dotClass: 'bg-slate-500',
      };
    case 'not_started':
      return {
        label: label || 'Not Started',
        className:
          (b.delayMinutes ?? 0) > 5
            ? 'bg-amber-50 text-amber-900 border-amber-200'
            : 'bg-slate-50 text-slate-700 border-slate-200',
        dotClass: (b.delayMinutes ?? 0) > 5 ? 'bg-amber-500' : 'bg-slate-400',
      };
    default:
      return null;
  }
}

interface QueueStatusBannerMeta {
  title: string;
  subtitle: string | null;
  className: string;
  dotClass: string;
}

function getQueueStatusBannerMeta(b: QueueBookingItem): QueueStatusBannerMeta | null {
  const isActive = ACTIVE_STATUSES.includes(b.status);
  const qStatus = b.queueStatus || 'active';

  if (qStatus === 'ended') {
    return {
      title: 'Queue Ended',
      subtitle: b.queueStatusReason || 'This OPD slot queue has concluded.',
      className: 'border-slate-300 bg-slate-100/90 text-slate-800',
      dotClass: 'bg-slate-500',
    };
  }
  if (qStatus === 'stopped') {
    return {
      title: 'Queue Stopped',
      subtitle: b.queueStatusReason || 'Queue stopped by clinic.',
      className: 'border-rose-200 bg-rose-50 text-rose-900',
      dotClass: 'bg-rose-500',
    };
  }
  if (qStatus === 'paused') {
    return {
      title: 'Queue Paused',
      subtitle: b.queueStatusReason || 'Queue temporarily paused by clinic.',
      className: 'border-amber-200 bg-amber-50 text-amber-900',
      dotClass: 'bg-amber-500',
    };
  }
  if (!isActive) return null;

  if (b.isToday) {
    const isStarted = Boolean(
      b.queueStarted || b.status === 'in_consultation' || b.currentlyServingToken,
    );
    if (isStarted) {
      const parts: string[] = [];
      if (b.queueStartedAtDisplay) {
        parts.push(`Started at ${b.queueStartedAtDisplay}`);
      }
      if ((b.lateStartMinutes ?? 0) > 0) {
        parts.push(`Started ${b.lateStartMinutes} min late`);
      }
      if (b.queueStatusReason) {
        parts.push(b.queueStatusReason);
      }
      return {
        title: 'Queue Started · Live',
        subtitle: parts.length > 0 ? parts.join(' · ') : 'Consultations are underway.',
        className: 'border-emerald-200 bg-emerald-50/85 text-emerald-900',
        dotClass: 'bg-emerald-500',
      };
    }
    const delayMins = b.delayMinutes ?? 0;
    return {
      title: 'Queue Not Started',
      subtitle:
        delayMins > 5
          ? `Waiting for clinic to start · Running ~${delayMins} min behind schedule`
          : 'Waiting for clinic to start this OPD slot.',
      className:
        delayMins > 5
          ? 'border-amber-200 bg-amber-50/80 text-amber-950'
          : 'border-sky-200 bg-sky-50/80 text-sky-950',
      dotClass: delayMins > 5 ? 'bg-amber-500' : 'bg-sky-500',
    };
  }

  return {
    title: 'Queue Not Started',
    subtitle: 'Scheduled for an upcoming date.',
    className: 'border-slate-200 bg-slate-50/85 text-slate-700',
    dotClass: 'bg-slate-400',
  };
}

function formatCurrentTokenLabel(b: QueueBookingItem): string {
  if (b.currentlyServingToken) return b.currentlyServingToken;
  if (b.queueStatus === 'ended') return 'Ended';
  if (b.queueStatus === 'stopped') return 'Stopped';
  if (b.queueStatus === 'paused') return 'Paused';
  if (b.isToday && b.queueStarted) return 'Queue live';
  return 'Not started';
}

function formatPatientsAheadLabel(b: QueueBookingItem): string {
  if (b.status === 'in_consultation') return 'In consultation';
  if (b.patientsAhead === null || b.patientsAhead === undefined) return '—';
  if (b.patientsAhead === 0) return 'You are next';
  return `${b.patientsAhead} ${b.patientsAhead === 1 ? 'patient' : 'patients'} ahead`;
}

const STATUS_BADGE: Record<
  BookingStatus,
  { label: string; className: string; dotClass: string }
> = {
  booked: {
    label: 'Booked',
    className: 'bg-sky-50 text-sky-800 border-sky-200',
    dotClass: 'bg-sky-500',
  },
  checked_in: {
    label: 'Checked In',
    className: 'bg-teal-50 text-teal-800 border-teal-200',
    dotClass: 'bg-teal-500',
  },
  in_consultation: {
    label: 'In Consultation',
    className: 'bg-indigo-50 text-indigo-800 border-indigo-200',
    dotClass: 'bg-indigo-500',
  },
  completed: {
    label: 'Visited',
    className: 'bg-emerald-50 text-emerald-800 border-emerald-200',
    dotClass: 'bg-emerald-500',
  },
  missed: {
    label: 'Missed Turn',
    className: 'bg-amber-50 text-amber-800 border-amber-200',
    dotClass: 'bg-amber-500',
  },
  cancelled: {
    label: 'Cancelled',
    className: 'bg-rose-50 text-rose-700 border-rose-200',
    dotClass: 'bg-rose-500',
  },
  no_show: {
    label: 'Missed Turn',
    className: 'bg-amber-50 text-amber-800 border-amber-200',
    dotClass: 'bg-amber-500',
  },
};

const EMPTY_SUMMARY: PatientBookingSummary = {
  total: 0,
  booked: 0,
  visited: 0,
  cancelledOrMissed: 0,
};

interface QuickRebookDoctor {
  key: string;
  doctorId: string;
  doctorName: string;
  specialization: string;
  clinicSlug: string;
  clinicName: string;
  branchId: string | null;
  branchName: string | null;
  lastDate: string;
  visitedCount: number;
  totalVisits: number;
}

function doctorBookingHref(b: QueueBookingItem): string {
  if (b.clinic?.slug && b.doctor?.id) {
    return `/c/${b.clinic.slug}/doctors/${b.doctor.id}${
      b.branch?.id ? `?branch=${b.branch.id}` : ''
    }`;
  }
  return '/guest-booking';
}

export default function PatientTokensPage() {
  const [, setLocation] = useLocation();
  const [hasSectionRoute, sectionParams] = useRoute('/my-tokens/:section');
  const search = useSearch();
  const { toast } = useToast();

  const [patient, setPatient] = useState<PatientAccount | null>(null);
  const [bookings, setBookings] = useState<QueueBookingItem[]>([]);
  const [allBookings, setAllBookings] = useState<QueueBookingItem[]>([]);
  const [summary, setSummary] = useState<PatientBookingSummary>(EMPTY_SUMMARY);
  const [scope, setScope] = useState<HubTab>('all');
  const [loading, setLoading] = useState(true);
  const [refreshing, setRefreshing] = useState(false);
  const [secondsUntilRefresh, setSecondsUntilRefresh] = useState(LIVE_POLL_INTERVAL_SECONDS);
  const [lastUpdatedAt, setLastUpdatedAt] = useState<Date | null>(null);
  const isFetchingRef = useRef(false);
  const [cancellingId, setCancellingId] = useState<string | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [supportSummary, setSupportSummary] = useState<TicketSummaryCounts | null>(null);

  const searchParams = useMemo(() => new URLSearchParams(search), [search]);

  const activeSection = useMemo<PortalSection>(() => {
    if (hasSectionRoute && sectionParams?.section) {
      const sec = sectionParams.section.toLowerCase();
      if (
        sec === 'overview' ||
        sec === 'appointments' ||
        sec === 'doctors' ||
        sec === 'feedback' ||
        sec === 'support' ||
        sec === 'profile'
      ) {
        return sec;
      }
      return 'overview';
    }
    if (searchParams.get('tab') === 'support') return 'support';
    return 'overview';
  }, [hasSectionRoute, sectionParams?.section, searchParams]);

  const urlTicketId = searchParams.get('ticket');
  const [initialSupportTicketId, setInitialSupportTicketId] = useState<string | null>(urlTicketId);

  useEffect(() => {
    if (urlTicketId) {
      setInitialSupportTicketId(urlTicketId);
    }
  }, [urlTicketId]);

  const navigateSection = useCallback(
    (section: PortalSection) => {
      if (section === 'overview') {
        setLocation('/my-tokens');
      } else {
        setLocation(`/my-tokens/${section}`);
      }
    },
    [setLocation],
  );

  // Inline Profile form state
  const [profileFullName, setProfileFullName] = useState('');
  const [profileEmail, setProfileEmail] = useState('');
  const [profileAge, setProfileAge] = useState('');
  const [profileGender, setProfileGender] = useState('');
  const [savingProfile, setSavingProfile] = useState(false);
  const [profileError, setProfileError] = useState<string | null>(null);

  const syncProfileForm = useCallback((account: PatientAccount | null) => {
    if (!account) return;
    setProfileFullName(account.fullName || '');
    setProfileEmail(account.email || '');
    setProfileAge(account.age != null ? String(account.age) : '');
    setProfileGender(account.gender || '');
    setProfileError(null);
  }, []);

  useEffect(() => {
    syncProfileForm(patient);
  }, [patient, syncProfileForm]);

  const handleSaveProfile = async (e: FormEvent) => {
    e.preventDefault();
    const trimmedName = profileFullName.trim();
    if (trimmedName.length < 2) {
      setProfileError('Please enter your full name (at least 2 characters).');
      return;
    }

    const trimmedEmail = profileEmail.trim();
    const trimmedAge = profileAge.trim();
    let parsedAge: number | null = null;
    if (trimmedAge !== '') {
      if (!/^\d+$/.test(trimmedAge)) {
        setProfileError('Age must be a whole number between 0 and 120.');
        return;
      }
      parsedAge = Number(trimmedAge);
      if (!Number.isInteger(parsedAge) || parsedAge < 0 || parsedAge > 120) {
        setProfileError('Age must be a whole number between 0 and 120.');
        return;
      }
    }

    setSavingProfile(true);
    setProfileError(null);
    try {
      const res = await patientApi.updateProfile({
        fullName: trimmedName,
        email: trimmedEmail || null,
        age: parsedAge,
        gender: profileGender || null,
      });
      setPatient(res.patient);
      toast({
        title: 'Profile updated',
        description: 'Your saved details will be pre-filled on your next appointment booking.',
      });
    } catch (err: any) {
      if (err?.status === 401) {
        setLocation('/patient-login');
        return;
      }
      setProfileError(err?.message || 'Unable to save your profile changes.');
    } finally {
      setSavingProfile(false);
    }
  };

  const loadBookings = useCallback(
    async (targetScope: HubTab, silent = false) => {
      isFetchingRef.current = true;
      if (silent) setRefreshing(true);
      else setLoading(true);
      setError(null);
      try {
        if (targetScope === 'all') {
          const res = await patientApi.listMyBookings('all');
          setPatient(res.patient);
          setBookings(res.bookings);
          setAllBookings(res.bookings);
          setSummary(res.summary ?? EMPTY_SUMMARY);
          setLastUpdatedAt(new Date());
        } else {
          const [scopedRes, allRes] = await Promise.all([
            patientApi.listMyBookings(targetScope as PatientBookingScope),
            patientApi.listMyBookings('all'),
          ]);
          setPatient(scopedRes.patient);
          setBookings(scopedRes.bookings);
          setAllBookings(allRes.bookings);
          setSummary(scopedRes.summary ?? allRes.summary ?? EMPTY_SUMMARY);
          setLastUpdatedAt(new Date());
        }
      } catch (err: any) {
        if (err?.status === 401) {
          setLocation('/patient-login');
          return;
        }
        setError(err?.message || 'Unable to load your appointments.');
      } finally {
        isFetchingRef.current = false;
        setLoading(false);
        setRefreshing(false);
        setSecondsUntilRefresh(LIVE_POLL_INTERVAL_SECONDS);
      }
    },
    [setLocation],
  );

  useEffect(() => {
    loadBookings(scope);
  }, [scope, loadBookings]);

  const isLiveRefreshSection = activeSection === 'overview' || activeSection === 'appointments';
  const isFetchingQueue = loading || refreshing;

  // Tick down the 1-minute auto-refresh countdown while on Overview or Appointments with a visible tab
  useEffect(() => {
    if (!isLiveRefreshSection || isFetchingQueue) return;

    const intervalId = window.setInterval(() => {
      if (typeof document !== 'undefined' && document.hidden) return;
      setSecondsUntilRefresh((prev) => (prev > 0 ? prev - 1 : 0));
    }, 1000);

    return () => {
      window.clearInterval(intervalId);
    };
  }, [isLiveRefreshSection, isFetchingQueue]);

  // Trigger a silent queue refresh when the countdown reaches zero
  useEffect(() => {
    if (!isLiveRefreshSection || isFetchingQueue) return;
    if (secondsUntilRefresh > 0) return;
    if (typeof document !== 'undefined' && document.hidden) return;

    loadBookings(scope, true);
  }, [isLiveRefreshSection, isFetchingQueue, secondsUntilRefresh, scope, loadBookings]);

  // Refresh immediately and reset countdown when returning to the tab from the background
  useEffect(() => {
    if (!isLiveRefreshSection) return;

    const onVisibilityChange = () => {
      if (!document.hidden && !isFetchingRef.current) {
        loadBookings(scope, true);
      }
    };
    document.addEventListener('visibilitychange', onVisibilityChange);
    return () => {
      document.removeEventListener('visibilitychange', onVisibilityChange);
    };
  }, [isLiveRefreshSection, scope, loadBookings]);

  // Preload support ticket counts once patient session is confirmed so the Support nav badge reflects open/replied queries
  useEffect(() => {
    if (!patient?.id) return;
    let active = true;
    patientSupportApi
      .listTickets({ targetType: 'all', status: 'all' })
      .then((res) => {
        if (active && res?.summary) setSupportSummary(res.summary);
      })
      .catch(() => {});
    return () => {
      active = false;
    };
  }, [patient?.id]);

  const handleCancel = async (bookingId: string) => {
    setCancellingId(bookingId);
    setError(null);
    try {
      await patientApi.cancelMyBooking(bookingId);
      await loadBookings(scope, true);
    } catch (err: any) {
      setError(err?.message || 'Could not cancel this appointment.');
    } finally {
      setCancellingId(null);
    }
  };

  const handleLogout = async () => {
    try {
      await patientApi.logout();
    } finally {
      setLocation('/patient-login');
    }
  };

  const handleStatCardClick = (tab: HubTab) => {
    setScope(tab);
    navigateSection('appointments');
  };

  // Next active appointment spotlight (soonest booked / checked-in / in-consultation)
  const spotlightBooking = useMemo<QueueBookingItem | null>(() => {
    const active = allBookings.filter((b) => ACTIVE_STATUSES.includes(b.status));
    if (active.length === 0) return null;
    const sorted = [...active].sort((a, b) => {
      if (a.status === 'in_consultation' && b.status !== 'in_consultation') return -1;
      if (b.status === 'in_consultation' && a.status !== 'in_consultation') return 1;
      if (a.isToday && !b.isToday) return -1;
      if (b.isToday && !a.isToday) return 1;
      const dateCmp = a.bookingDate.localeCompare(b.bookingDate);
      if (dateCmp !== 0) return dateCmp;
      return a.slotStartTime.localeCompare(b.slotStartTime);
    });
    return sorted[0] ?? null;
  }, [allBookings]);

  // Previously visited and booked doctors for one-click re-booking
  const quickRebookDoctors = useMemo<QuickRebookDoctor[]>(() => {
    const map = new Map<string, QuickRebookDoctor>();
    for (const b of allBookings) {
      if (!b.clinic?.slug || !b.doctor?.id) continue;
      const key = `${b.clinic.slug}:${b.doctor.id}:${b.branch?.id ?? ''}`;
      const existing = map.get(key);
      const isVisited = b.status === 'completed';
      if (!existing) {
        map.set(key, {
          key,
          doctorId: b.doctor.id,
          doctorName: formatDoctorName(b.doctor),
          specialization: b.doctor.specialization,
          clinicSlug: b.clinic.slug,
          clinicName: b.clinic.clinicName,
          branchId: b.branch?.id ?? null,
          branchName: b.branch?.branchName ?? null,
          lastDate: b.bookingDate,
          visitedCount: isVisited ? 1 : 0,
          totalVisits: 1,
        });
      } else {
        existing.totalVisits += 1;
        if (isVisited) existing.visitedCount += 1;
        if (b.bookingDate > existing.lastDate) existing.lastDate = b.bookingDate;
      }
    }
    return Array.from(map.values()).sort((a, b) => {
      if (b.visitedCount !== a.visitedCount) return b.visitedCount - a.visitedCount;
      return b.lastDate.localeCompare(a.lastDate);
    });
  }, [allBookings]);

  const openSupportCount = supportSummary ? supportSummary.open + supportSummary.replied : 0;

  const navItems: Array<{
    key: PortalSection;
    label: string;
    icon: typeof LayoutDashboard;
    badge?: number;
    testId: string;
  }> = [
    {
      key: 'overview',
      label: 'Overview',
      icon: LayoutDashboard,
      testId: 'nav-patient-overview',
    },
    {
      key: 'appointments',
      label: 'Appointments',
      icon: Ticket,
      badge: summary.total,
      testId: 'nav-patient-appointments',
    },
    {
      key: 'doctors',
      label: 'My Doctors',
      icon: Stethoscope,
      testId: 'nav-patient-doctors',
    },
    {
      key: 'feedback',
      label: 'Feedback',
      icon: MessageSquareHeart,
      testId: 'nav-patient-feedback',
    },
    {
      key: 'support',
      label: 'Support',
      icon: LifeBuoy,
      badge: openSupportCount > 0 ? openSupportCount : undefined,
      testId: 'nav-patient-support',
    },
    {
      key: 'profile',
      label: 'Profile',
      icon: UserRound,
      testId: 'nav-patient-profile',
    },
  ];

  const statCards: Array<{
    tab: HubTab;
    label: string;
    value: number;
    hint: string;
    icon: typeof Calendar;
    accentClass: string;
    iconBgClass: string;
  }> = [
    {
      tab: 'all',
      label: 'Total',
      value: summary.total,
      hint: 'All appointments',
      icon: Calendar,
      accentClass: 'border-[#DCE6F7] hover:border-[#315CEB]',
      iconBgClass: 'bg-[#EAF3FF] text-[#172C83]',
    },
    {
      tab: 'upcoming',
      label: 'Booked',
      value: summary.booked,
      hint: 'Active & upcoming',
      icon: CalendarClock,
      accentClass: 'border-sky-200/80 hover:border-sky-400',
      iconBgClass: 'bg-sky-50 text-sky-700',
    },
    {
      tab: 'visited',
      label: 'Visited',
      value: summary.visited,
      hint: 'Completed visits',
      icon: CalendarCheck2,
      accentClass: 'border-emerald-200/80 hover:border-emerald-400',
      iconBgClass: 'bg-emerald-50 text-emerald-700',
    },
    {
      tab: 'cancelled',
      label: 'Cancelled / Missed',
      value: summary.cancelledOrMissed,
      hint: 'Cancelled or missed',
      icon: CalendarX2,
      accentClass: 'border-rose-200/80 hover:border-rose-400',
      iconBgClass: 'bg-rose-50 text-rose-700',
    },
  ];

  const filterTabs: Array<{ key: HubTab; label: string; count: number; testId: string }> = [
    { key: 'all', label: 'All', count: summary.total, testId: 'tab-tokens-all' },
    { key: 'upcoming', label: 'Booked', count: summary.booked, testId: 'tab-tokens-upcoming' },
    { key: 'visited', label: 'Visited', count: summary.visited, testId: 'tab-tokens-visited' },
    {
      key: 'cancelled',
      label: 'Cancelled & Missed',
      count: summary.cancelledOrMissed,
      testId: 'tab-tokens-cancelled',
    },
  ];

  const patientNavGroups: GlassPortalNavGroup[] = [
    {
      label: 'My Care',
      items: navItems
        .filter((item) => item.key === 'overview' || item.key === 'appointments' || item.key === 'doctors')
        .map((item) => ({
          key: item.key,
          label: item.label,
          icon: item.icon,
          active: activeSection === item.key,
          onClick: () => navigateSection(item.key),
          badge: item.badge,
          testId: item.testId,
          mobileTestId: `mobile-${item.testId}`,
        })),
    },
    {
      label: 'Account & Help',
      items: navItems
        .filter((item) => item.key === 'feedback' || item.key === 'support' || item.key === 'profile')
        .map((item) => ({
          key: item.key,
          label: item.label,
          icon: item.icon,
          active: activeSection === item.key,
          onClick: () => navigateSection(item.key),
          badge: item.badge,
          testId: item.testId,
          mobileTestId: `mobile-${item.testId}`,
        })),
    },
  ];

  const sectionHeaderMeta: Record<PortalSection, { title: string; subtitle: string }> = {
    overview: {
      title: 'Patient Overview',
      subtitle: 'Live queue status, active token spotlight, and quick appointment summary.',
    },
    appointments: {
      title: 'My Appointments',
      subtitle: 'Track active queue tokens, filter past visits, or cancel upcoming bookings.',
    },
    doctors: {
      title: 'My Doctors',
      subtitle: 'Previously visited and booked doctors for one-click re-booking.',
    },
    feedback: {
      title: 'Feedback & Reviews',
      subtitle: 'Share your DigiQ rating, check approval status, and manage your submitted reviews.',
    },
    support: {
      title: 'Support & Queries',
      subtitle: 'Contact clinics or DigiQ System Support and follow conversation updates.',
    },
    profile: {
      title: 'Patient Profile',
      subtitle: 'Keep your saved contact details up to date for instant pre-filled bookings.',
    },
  };

  return (
    <GlassPortalShell
      theme="teal"
      brandHref="/my-tokens"
      portalLabel="Patient"
      identityTitle={patient ? patient.fullName : 'Patient Portal'}
      identitySubtitle={
        patient
          ? [patient.phone, patient.email].filter(Boolean).join(' · ')
          : 'Live Queue & Appointments'
      }
      navGroups={patientNavGroups}
      navAriaLabel="Patient portal navigation"
      desktopNavTestId="patient-desktop-nav"
      mobileNavTestId="patient-mobile-nav"
      headerTitle={sectionHeaderMeta[activeSection].title}
      headerSubtitle={sectionHeaderMeta[activeSection].subtitle}
      headerActions={
        <>
          <Link href="/guest-booking">
            <Button
              size="sm"
              className="h-9 rounded-xl bg-gradient-to-r from-[#087DE5] to-[#12BFD0] px-3 text-xs font-bold text-white shadow-xs hover:opacity-95 sm:px-3.5"
              data-testid="button-header-book-next"
            >
              <CalendarPlus className="h-3.5 w-3.5 sm:mr-1.5" />
              <span className="ml-1 sm:ml-0">Book Next</span>
            </Button>
          </Link>
          <NotificationsBell
            scope="patient"
            glass
            onNavigate={(href) => {
              try {
                const parsed = new URL(href, window.location.origin);
                if (
                  parsed.searchParams.get('tab') === 'support' ||
                  parsed.pathname === '/my-tokens/support'
                ) {
                  const tid = parsed.searchParams.get('ticket');
                  if (tid) setInitialSupportTicketId(tid);
                  setLocation(
                    tid
                      ? `/my-tokens/support?ticket=${encodeURIComponent(tid)}`
                      : '/my-tokens/support',
                  );
                  return;
                }
              } catch {
                // fallback
              }
              setLocation(href);
            }}
          />
          <Button
            type="button"
            variant="outline"
            size="sm"
            onClick={handleLogout}
            className="h-9 rounded-xl border-white/90 bg-white/75 px-2.5 text-xs font-semibold text-[#4A5975] shadow-xs backdrop-blur-md hover:bg-white hover:text-[#172B4D] sm:px-3"
            data-testid="button-patient-logout"
          >
            <LogOut className="h-3.5 w-3.5 sm:mr-1.5" />
            <span className="hidden sm:inline">Sign Out</span>
          </Button>
        </>
      }
      sidebarFooter={
        <Link href="/guest-booking" className="block">
          <Button
            size="sm"
            className="h-9 w-full rounded-xl bg-gradient-to-r from-[#087DE5] to-[#12BFD0] text-xs font-bold text-white shadow-xs hover:opacity-95"
          >
            <CalendarPlus className="mr-1.5 h-3.5 w-3.5" />
            Book New Appointment
          </Button>
        </Link>
      }
      contentClassName="space-y-5"
    >
      {/* SECTION: OVERVIEW */}
      {activeSection === 'overview' && (
        <div className="space-y-5" data-testid="patient-section-overview">
          {/* Compact Greeting Bar */}
          <section className="portal-glass-panel flex flex-col gap-3 rounded-2xl px-4 py-4 sm:flex-row sm:items-center sm:justify-between sm:px-5">
            <div className="flex min-w-0 items-center gap-3">
              <div className="grid h-10 w-10 shrink-0 place-items-center rounded-xl bg-gradient-to-br from-[#063647] to-[#087DE5] text-white shadow-xs">
                <UserRound className="h-5 w-5" />
              </div>
              <div className="min-w-0">
                <h1
                  className="truncate text-lg font-extrabold tracking-tight text-[#172B4D] sm:text-xl"
                  data-testid="patient-portal-name"
                >
                  {patient ? `Welcome back, ${patient.fullName}` : 'Patient Portal'}
                </h1>
                {patient && (
                  <p
                    className="truncate text-xs text-[#5F6F86]"
                    data-testid="patient-portal-meta"
                  >
                    {patient.phone}
                    {patient.email ? ` · ${patient.email}` : ''}
                    {patient.age != null ? ` · ${patient.age} yrs` : ''}
                    {patient.gender ? ` · ${patient.gender}` : ''}
                  </p>
                )}
              </div>
            </div>

            <div className="flex flex-wrap items-start gap-2">
              <div className="flex flex-col items-center">
                <Button
                  type="button"
                  variant="outline"
                  size="sm"
                  disabled={isFetchingQueue}
                  onClick={() => loadBookings(scope, true)}
                  className="h-9 rounded-xl border-white/85 bg-white/75 text-xs font-semibold text-[#172C83] hover:bg-white"
                  data-testid="button-refresh-tokens"
                >
                  <RefreshCw className={cn('mr-1.5 h-3.5 w-3.5', isFetchingQueue && 'animate-spin')} />
                  Refresh Live Queue
                </Button>
                <span
                  className="mt-1 inline-flex items-center gap-1 text-[11px] font-medium text-[#5F6F86] tabular-nums"
                  data-testid="text-auto-refresh-countdown"
                >
                  <Clock className="h-3 w-3 text-[#087DE5]" />
                  {isFetchingQueue ? 'Refreshing...' : `Auto-refresh in ${secondsUntilRefresh}s`}
                </span>
              </div>
              <Link href="/guest-booking">
                <Button
                  size="sm"
                  className="h-9 rounded-xl bg-gradient-to-r from-[#087DE5] to-[#12BFD0] text-xs font-bold text-white shadow-xs hover:opacity-95"
                  data-testid="button-hero-book-next"
                >
                  <CalendarPlus className="mr-1.5 h-3.5 w-3.5" />
                  Book Next Appointment
                </Button>
              </Link>
            </div>
          </section>

          {error && (
            <div className="rounded-xl border border-rose-200 bg-rose-50/90 px-4 py-3 text-xs font-semibold text-rose-700 backdrop-blur-sm">
              {error}
            </div>
          )}

          {/* Four Clickable Summary Stat Cards -> jump to filtered Appointments */}
          <section
            className="grid grid-cols-2 gap-3 sm:gap-4 lg:grid-cols-4"
            data-testid="appointments-summary-grid"
          >
            {statCards.map((card) => {
              const Icon = card.icon;
              return (
                <button
                  key={card.tab}
                  type="button"
                  onClick={() => handleStatCardClick(card.tab)}
                  className={cn(
                    'portal-glass-panel portal-glass-hover group flex min-w-0 flex-col justify-between rounded-2xl p-3.5 text-left sm:p-4',
                    card.accentClass,
                  )}
                  data-testid={`summary-card-${card.tab}`}
                >
                  <div className="flex items-start justify-between gap-2">
                    <span className="min-w-0 text-xs font-bold leading-snug text-[#5F6F86]">{card.label}</span>
                    <span
                      className={cn(
                        'grid h-8 w-8 shrink-0 place-items-center rounded-xl',
                        card.iconBgClass,
                      )}
                    >
                      <Icon className="h-4 w-4" />
                    </span>
                  </div>
                  <div className="mt-3 flex items-end justify-between gap-2">
                    <div className="min-w-0">
                      <div
                        className="text-2xl font-black tracking-tight text-[#172B4D] sm:text-3xl"
                        data-testid={`summary-count-${card.tab}`}
                      >
                        {card.value}
                      </div>
                      <div className="mt-0.5 truncate text-[11px] font-medium text-[#718096]">
                        {card.hint}
                      </div>
                    </div>
                    <ArrowRight className="h-4 w-4 shrink-0 text-[#9AA8BE] transition-transform group-hover:translate-x-0.5 group-hover:text-[#087DE5]" />
                  </div>
                </button>
              );
            })}
          </section>

          {/* Live Next Active Appointment Spotlight */}
          {loading ? (
            <div className="portal-glass-panel flex flex-col items-center justify-center rounded-2xl py-12 text-sm text-[#718096]">
              <Loader2 className="mb-2.5 h-6 w-6 animate-spin text-[#087DE5]" />
              Loading your live queue status...
            </div>
          ) : spotlightBooking ? (
            <section
              className="portal-glass-panel overflow-hidden rounded-2xl border-[#BFEAEF]/90"
              data-testid="active-appointment-spotlight"
            >
              <div className="flex flex-wrap items-center justify-between gap-2 border-b border-white/75 bg-gradient-to-r from-[#E4F8FA]/80 via-[#EEF6FF]/70 to-white/50 px-5 py-3">
                  <div className="flex items-center gap-2 text-xs font-extrabold uppercase tracking-wider text-[#0A7D8C]">
                    <span className="relative flex h-2.5 w-2.5">
                      <span className="absolute inline-flex h-full w-full animate-ping rounded-full bg-teal-400 opacity-75" />
                      <span className="relative inline-flex h-2.5 w-2.5 rounded-full bg-teal-500" />
                    </span>
                    {spotlightBooking.isToday
                      ? "Today's Active Appointment"
                      : 'Next Upcoming Appointment'}
                  </div>
                  <div className="flex flex-wrap items-center gap-2">
                    {(() => {
                      const schedBadge = getScheduleStatusBadge(spotlightBooking);
                      return schedBadge ? (
                        <span
                          className={cn(
                            'inline-flex items-center gap-1.5 rounded-full border px-2.5 py-0.5 text-[11px] font-bold',
                            schedBadge.className,
                          )}
                          data-testid="spotlight-schedule-status"
                        >
                          <span className={cn('h-1.5 w-1.5 rounded-full', schedBadge.dotClass)} />
                          {schedBadge.label}
                        </span>
                      ) : null;
                    })()}
                    <span
                      className={cn(
                        'inline-flex items-center gap-1.5 rounded-full border px-2.5 py-0.5 text-[11px] font-bold',
                        (STATUS_BADGE[spotlightBooking.status] || STATUS_BADGE.booked).className,
                      )}
                    >
                      <span
                        className={cn(
                          'h-1.5 w-1.5 rounded-full',
                          (STATUS_BADGE[spotlightBooking.status] || STATUS_BADGE.booked).dotClass,
                        )}
                      />
                      {(STATUS_BADGE[spotlightBooking.status] || STATUS_BADGE.booked).label}
                    </span>
                    <button
                      type="button"
                      onClick={() => handleStatCardClick('upcoming')}
                      className="inline-flex items-center gap-1 text-xs font-bold text-[#315CEB] hover:text-[#172C83]"
                    >
                      All Appointments
                      <ArrowRight className="h-3.5 w-3.5" />
                    </button>
                  </div>
                </div>

                <div className="p-5">
                  <div className="flex flex-col gap-4 md:flex-row md:items-center md:justify-between">
                    <div className="flex min-w-0 items-start gap-3 sm:gap-3.5">
                      <div className="flex min-h-16 min-w-[76px] max-w-[116px] shrink-0 flex-col items-center justify-center rounded-2xl bg-gradient-to-br from-[#172C83] via-[#315CEB] to-[#087DE5] px-2.5 py-2 text-center text-white shadow-sm sm:min-w-24 sm:max-w-none sm:px-3">
                        <span className="text-[9px] font-bold uppercase tracking-widest text-white/80">
                          Token
                        </span>
                        <span className="mt-0.5 break-all font-mono text-sm font-black tracking-tight sm:whitespace-nowrap sm:text-lg">
                          {spotlightBooking.tokenCode}
                        </span>
                      </div>
                      <div className="min-w-0 flex-1">
                        <h2 className="text-base font-extrabold text-[#172B4D] sm:text-lg">
                          {spotlightBooking.doctor?.fullName || 'Doctor'}
                        </h2>
                        {spotlightBooking.doctor?.specialization && (
                          <p className="text-xs font-semibold text-[#315CEB]">
                            {spotlightBooking.doctor.specialization}
                          </p>
                        )}
                        <div className="mt-1 flex flex-wrap items-center gap-x-3 gap-y-1 text-xs text-[#5F6F86]">
                          <span className="inline-flex items-center gap-1">
                            <Building2 className="h-3.5 w-3.5 text-[#718096]" />
                            {spotlightBooking.clinic?.clinicName}
                            {spotlightBooking.branch
                              ? ` · ${spotlightBooking.branch.branchName}`
                              : ''}
                          </span>
                          {(spotlightBooking.branch?.city || spotlightBooking.clinic?.city) && (
                            <span className="inline-flex items-center gap-1">
                              <MapPin className="h-3.5 w-3.5 text-[#718096]" />
                              {spotlightBooking.branch?.city || spotlightBooking.clinic?.city}
                            </span>
                          )}
                        </div>
                      </div>
                    </div>

                    {spotlightBooking.isToday && lastUpdatedAt && (
                      <div className="inline-flex items-center gap-1.5 self-start rounded-full border border-[#CBE8EE] bg-[#F0FBFD] px-3 py-1 text-[11px] font-semibold text-[#0A7D8C] md:self-center">
                        <span className="h-1.5 w-1.5 rounded-full bg-teal-500" />
                        Auto-refreshing ·{' '}
                        {lastUpdatedAt.toLocaleTimeString([], {
                          hour: 'numeric',
                          minute: '2-digit',
                        })}
                      </div>
                    )}
                  </div>

                  {/* Queue session status banner in Live Spotlight */}
                  {(() => {
                    const qBanner = getQueueStatusBannerMeta(spotlightBooking);
                    if (!qBanner) return null;
                    return (
                      <div
                        className={cn(
                          'mt-3.5 flex items-start gap-2.5 rounded-xl border px-3.5 py-2.5 text-xs',
                          qBanner.className,
                        )}
                        data-testid="spotlight-queue-status-banner"
                      >
                        <span
                          className={cn(
                            'mt-1 h-2 w-2 shrink-0 rounded-full',
                            qBanner.dotClass,
                          )}
                        />
                        <div className="min-w-0">
                          <div className="font-bold">{qBanner.title}</div>
                          {qBanner.subtitle && (
                            <div className="mt-0.5 text-[11.5px] opacity-90">
                              {qBanner.subtitle}
                            </div>
                          )}
                        </div>
                      </div>
                    );
                  })()}

                  {/* Live Queue Tracker Strip: Your Token, Current Token, Patients Ahead, Cabin/Room */}
                  <div
                    className="mt-4 grid grid-cols-2 gap-2.5 sm:grid-cols-4"
                    data-testid="spotlight-live-tracker"
                  >
                    <div className="min-w-0 rounded-xl border border-[#D4E6FA] bg-[#F4F8FF] px-3 py-2.5">
                      <div className="text-[10px] font-bold uppercase tracking-wider text-[#4A5975]">
                        Your Token
                      </div>
                      <div className="mt-0.5 break-all font-mono text-sm font-black text-[#172C83] sm:text-base">
                        {spotlightBooking.tokenCode}
                      </div>
                    </div>

                    <div className="min-w-0 rounded-xl border border-[#BFEAEF] bg-[#EFFBFC] px-3 py-2.5">
                      <div className="text-[10px] font-bold uppercase tracking-wider text-[#0A7D8C]">
                        Current Token
                      </div>
                      <div className="mt-0.5 break-all font-mono text-sm font-black text-[#103948] sm:text-base">
                        {formatCurrentTokenLabel(spotlightBooking)}
                      </div>
                    </div>

                    <div className="min-w-0 rounded-xl border border-[#BFEAEF] bg-[#EFFBFC] px-3 py-2.5">
                      <div className="text-[10px] font-bold uppercase tracking-wider text-[#0A7D8C]">
                        Patients Ahead
                      </div>
                      <div className="mt-0.5 break-words text-sm font-extrabold text-[#103948]">
                        {formatPatientsAheadLabel(spotlightBooking)}
                      </div>
                      {spotlightBooking.isToday &&
                        spotlightBooking.estimatedWaitMinutes !== null &&
                        spotlightBooking.estimatedWaitMinutes !== undefined &&
                        spotlightBooking.status !== 'in_consultation' && (
                          <div className="text-[10.5px] font-semibold text-[#3C5C69]">
                            Est. wait ~{spotlightBooking.estimatedWaitMinutes} min
                          </div>
                        )}
                    </div>

                    <div className="min-w-0 rounded-xl border border-[#DCE7FB] bg-[#F7FAFF] px-3 py-2.5">
                      <div className="text-[10px] font-bold uppercase tracking-wider text-[#4A5975]">
                        OPD Cabin / Room
                      </div>
                      <div className="mt-0.5 break-words text-sm font-extrabold text-[#172C83]">
                        {spotlightBooking.roomName || 'Assigned at desk'}
                      </div>
                      {(spotlightBooking.roomCode || spotlightBooking.floorOrWing) && (
                        <div className="text-[10.5px] font-semibold text-[#5F6F86]">
                          {[
                            spotlightBooking.roomCode ? `Code: ${spotlightBooking.roomCode}` : null,
                            spotlightBooking.floorOrWing || null,
                          ]
                            .filter(Boolean)
                            .join(' · ')}
                        </div>
                      )}
                    </div>
                  </div>

                  {/* Spotlight timing & 10-minute early arrival guidance */}
                  <div className="mt-4 grid gap-3 sm:grid-cols-3">
                    <div className="rounded-xl border border-[#E6ECF7] bg-[#F8FAFE] p-3">
                      <div className="flex items-center gap-1 text-[10.5px] font-bold uppercase tracking-wider text-[#718096]">
                        <Calendar className="h-3 w-3 text-[#315CEB]" />
                        Date & Slot
                      </div>
                      <div className="mt-0.5 text-sm font-bold text-[#172B4D]">
                        {formatIsoDateLong(spotlightBooking.bookingDate)}
                      </div>
                      <div className="text-[11px] text-[#5F6F86]">
                        {formatSlotRange(
                          spotlightBooking.slotStartTime,
                          spotlightBooking.slotEndTime,
                        )}
                      </div>
                    </div>

                    <div className="rounded-xl border border-[#D4E6FA] bg-[#EFF6FF] p-3">
                      <div className="flex items-center gap-1 text-[10.5px] font-bold uppercase tracking-wider text-[#172C83]">
                        <Clock className="h-3 w-3 text-[#087DE5]" />
                        {spotlightBooking.isToday &&
                        spotlightBooking.liveEstimatedTimeDisplay &&
                        spotlightBooking.liveEstimatedTimeDisplay !==
                          spotlightBooking.tentativeTimeDisplay
                          ? 'Updated Est. Time'
                          : 'Given Tentative Time'}
                      </div>
                      <div className="mt-0.5 flex items-baseline gap-2">
                        <span className="text-base font-black text-[#172C83]">
                          {spotlightBooking.isToday && spotlightBooking.liveEstimatedTimeDisplay
                            ? spotlightBooking.liveEstimatedTimeDisplay
                            : spotlightBooking.tentativeTimeDisplay}
                        </span>
                        {spotlightBooking.isToday &&
                          spotlightBooking.liveEstimatedTimeDisplay &&
                          spotlightBooking.liveEstimatedTimeDisplay !==
                            spotlightBooking.tentativeTimeDisplay && (
                            <span className="text-[11px] font-semibold text-[#5F6F86] line-through">
                              {spotlightBooking.tentativeTimeDisplay}
                            </span>
                          )}
                      </div>
                      <div className="text-[11px] text-[#4A5975]">
                        {spotlightBooking.isToday &&
                        spotlightBooking.liveEstimatedTimeDisplay &&
                        spotlightBooking.liveEstimatedTimeDisplay !==
                          spotlightBooking.tentativeTimeDisplay
                          ? `Given time: ${spotlightBooking.tentativeTimeDisplay} · Pos #${spotlightBooking.queuePosition}`
                          : `Queue position #${spotlightBooking.queuePosition}`}
                      </div>
                    </div>

                    {(() => {
                      const hasUpdatedArrival =
                        spotlightBooking.isToday &&
                        Boolean(spotlightBooking.liveRecommendedArrivalTimeDisplay) &&
                        spotlightBooking.liveRecommendedArrivalTimeDisplay !==
                          spotlightBooking.recommendedArrivalTimeDisplay;
                      const delayMins = spotlightBooking.delayMinutes ?? 0;
                      return (
                        <div
                          className="rounded-xl border border-amber-200 bg-amber-50/90 p-3"
                          data-testid="spotlight-reaching-tile"
                        >
                          <div className="flex flex-wrap items-center justify-between gap-1">
                            <div className="flex items-center gap-1 text-[10.5px] font-bold uppercase tracking-wider text-amber-800">
                              <AlertCircle className="h-3 w-3 text-amber-600" />
                              {hasUpdatedArrival ? 'Updated Reaching Time' : 'Arrive 10 Mins Early'}
                            </div>
                            {hasUpdatedArrival && delayMins !== 0 && (
                              <span
                                className={cn(
                                  'rounded-full px-1.5 py-0.5 text-[10px] font-bold',
                                  delayMins > 0
                                    ? 'bg-rose-100 text-rose-800'
                                    : 'bg-sky-100 text-sky-800',
                                )}
                                data-testid="spotlight-reaching-delay-badge"
                              >
                                {delayMins > 0 ? `+${delayMins} min` : `${Math.abs(delayMins)} min early`}
                              </span>
                            )}
                          </div>
                          <div className="mt-0.5 flex items-baseline gap-2">
                            <span
                              className="text-base font-black text-amber-950"
                              data-testid="spotlight-reaching-time"
                            >
                              {hasUpdatedArrival
                                ? spotlightBooking.liveRecommendedArrivalTimeDisplay
                                : spotlightBooking.recommendedArrivalTimeDisplay}
                            </span>
                            {hasUpdatedArrival && (
                              <span
                                className="text-[11px] font-semibold text-amber-800/75 line-through"
                                data-testid="spotlight-original-reaching-time"
                              >
                                {spotlightBooking.recommendedArrivalTimeDisplay}
                              </span>
                            )}
                          </div>
                          <div className="text-[11px] text-amber-900/85">
                            {hasUpdatedArrival
                              ? `Originally ${spotlightBooking.recommendedArrivalTimeDisplay} · Arrive 10 mins early`
                              : 'Recommended clinic arrival time'}
                          </div>
                        </div>
                      );
                    })()}
                  </div>
                </div>
              </section>
            ) : (
              <section
                className="portal-glass-panel flex flex-col items-center justify-between gap-4 rounded-2xl p-6 text-center sm:flex-row sm:text-left"
                data-testid="empty-spotlight-state"
              >
                <div className="flex flex-col items-center gap-3 sm:flex-row">
                  <div className="grid h-11 w-11 shrink-0 place-items-center rounded-2xl bg-[#F4F7FC] text-[#087DE5]">
                    <CalendarClock className="h-5 w-5" />
                  </div>
                  <div>
                    <h2 className="text-sm font-extrabold text-[#172B4D]">
                      No active upcoming appointment
                    </h2>
                    <p className="mt-0.5 text-xs text-[#5F6F86]">
                      Book a consultation slot to track your live queue token here, or review your
                      past visits.
                    </p>
                  </div>
                </div>
                <div className="flex shrink-0 flex-wrap items-center justify-center gap-2">
                  {summary.total > 0 && (
                    <Button
                      type="button"
                      variant="outline"
                      size="sm"
                      onClick={() => handleStatCardClick('all')}
                      className="h-9 rounded-xl border-[#DCE6F7] text-xs font-semibold text-[#172C83]"
                    >
                      View Appointments
                    </Button>
                  )}
                  <Link href="/guest-booking">
                    <Button
                      size="sm"
                      className="h-9 rounded-xl bg-gradient-to-r from-[#087DE5] to-[#12BFD0] text-xs font-bold text-white shadow-xs hover:opacity-95"
                    >
                      <CalendarPlus className="mr-1.5 h-3.5 w-3.5" />
                      Book Appointment
                    </Button>
                  </Link>
                </div>
              </section>
            )}
          </div>
        )}

        {/* SECTION: APPOINTMENTS */}
        {activeSection === 'appointments' && (
          <section className="space-y-4" data-testid="patient-section-appointments">
            <div className="portal-glass-panel flex flex-col gap-3 rounded-2xl px-4 py-4 sm:flex-row sm:items-center sm:justify-between sm:px-5">
              <div>
                <h1 className="text-lg font-extrabold tracking-tight text-[#172B4D]">
                  My Appointments
                </h1>
                <p className="mt-0.5 text-xs text-[#5F6F86]">
                  Track active queue tokens, filter past visits, or cancel upcoming bookings.
                </p>
              </div>
              <div className="flex flex-wrap items-start gap-2">
                <div className="flex flex-col items-center">
                  <Button
                    type="button"
                    variant="outline"
                    size="sm"
                    disabled={refreshing}
                    onClick={() => loadBookings(scope, true)}
                    className="h-9 rounded-xl border-white/85 bg-white/75 text-xs font-semibold text-[#172C83] hover:bg-white"
                    data-testid="button-refresh-tokens"
                  >
                    <RefreshCw className={cn('mr-1.5 h-3.5 w-3.5', refreshing && 'animate-spin')} />
                    Refresh Live Queue
                  </Button>
                  <span
                    className="mt-1 inline-flex items-center gap-1 text-[11px] font-medium text-[#5F6F86] tabular-nums"
                    data-testid="text-auto-refresh-countdown"
                  >
                    <Clock className="h-3 w-3 text-[#087DE5]" />
                    {isFetchingQueue ? 'Refreshing...' : `Auto-refresh in ${secondsUntilRefresh}s`}
                  </span>
                </div>
              </div>
            </div>

            <div className="flex flex-col gap-3 sm:flex-row sm:items-center sm:justify-between">
              <div
                className="portal-glass-pill flex gap-1.5 overflow-x-auto rounded-2xl p-1.5"
                role="tablist"
                aria-label="Filter appointments"
              >
                {filterTabs.map((tab) => {
                  const isSelected = scope === tab.key;
                  return (
                    <button
                      key={tab.key}
                      type="button"
                      role="tab"
                      aria-selected={isSelected}
                      onClick={() => setScope(tab.key)}
                      className={cn(
                        'inline-flex shrink-0 items-center gap-1.5 rounded-xl px-3.5 py-2 text-xs font-bold transition-all',
                        isSelected
                          ? 'bg-gradient-to-r from-[#087DE5] to-[#12BFD0] text-white shadow-xs'
                          : 'text-[#5F6F86] hover:bg-white/70 hover:text-[#172B4D]',
                      )}
                      data-testid={tab.testId}
                    >
                      <span>{tab.label}</span>
                      <span
                        className={cn(
                          'rounded-full px-1.5 py-0.5 text-[10px] font-extrabold',
                          isSelected
                            ? 'bg-white/20 text-white'
                            : 'bg-[#EEF2F9] text-[#4A5975]',
                        )}
                      >
                        {tab.count}
                      </span>
                    </button>
                  );
                })}
              </div>

              <span className="text-xs font-semibold text-[#718096]">
                Showing {bookings.length}{' '}
                {bookings.length === 1 ? 'appointment' : 'appointments'}
              </span>
            </div>

            {error && (
              <div className="rounded-xl border border-rose-200 bg-rose-50 px-4 py-3 text-xs font-semibold text-rose-700">
                {error}
              </div>
            )}

            {loading ? (
              <div className="portal-glass-panel flex flex-col items-center justify-center rounded-2xl py-16 text-sm text-[#718096]">
                <Loader2 className="mb-3 h-7 w-7 animate-spin text-[#087DE5]" />
                Loading your appointments...
              </div>
            ) : bookings.length === 0 ? (
              <div
                className="portal-glass-panel rounded-2xl p-10 text-center"
                data-testid="empty-tokens-state"
              >
                <div className="mx-auto grid h-12 w-12 place-items-center rounded-2xl bg-[#F4F7FC] text-[#8A9BB5]">
                  {scope === 'visited' ? (
                    <CheckCircle2 className="h-6 w-6" />
                  ) : scope === 'cancelled' ? (
                    <History className="h-6 w-6" />
                  ) : (
                    <Ticket className="h-6 w-6" />
                  )}
                </div>
                <h2 className="mt-3 text-base font-extrabold text-[#172B4D]">
                  {scope === 'upcoming'
                    ? 'No active booked appointments'
                    : scope === 'visited'
                      ? 'No visited appointments yet'
                      : scope === 'cancelled'
                        ? 'No cancelled or missed appointments'
                        : 'No appointments yet'}
                </h2>
                <p className="mx-auto mt-1 max-w-md text-xs text-[#718096]">
                  {scope === 'upcoming' || scope === 'all'
                    ? 'Browse DigiQ clinics or scan a doctor QR code to book your next consultation slot and receive an instant queue token.'
                    : 'Your appointment history in this category will appear here automatically.'}
                </p>
                <Link href="/guest-booking" className="mt-5 inline-block">
                  <Button className="rounded-xl bg-gradient-to-r from-[#087DE5] to-[#12BFD0] text-xs font-bold text-white shadow-xs hover:opacity-95">
                    <CalendarPlus className="mr-1.5 h-4 w-4" />
                    Book Next Appointment
                  </Button>
                </Link>
              </div>
            ) : (
              <div className="space-y-4">
                {bookings.map((b) => {
                  const badge = STATUS_BADGE[b.status] || STATUS_BADGE.booked;
                  const isActive = ACTIVE_STATUSES.includes(b.status);
                  const nextHref = doctorBookingHref(b);

                  return (
                    <article
                      key={b.id}
                      className="portal-glass-panel portal-glass-hover overflow-hidden rounded-2xl p-4 sm:p-5"
                      data-testid={`patient-token-card-${b.id}`}
                    >
                      <div className="flex flex-col gap-3 sm:flex-row sm:items-start sm:justify-between">
                        <div className="flex min-w-0 items-start gap-3 sm:gap-3.5">
                          <div
                            className={cn(
                              'flex min-h-14 min-w-[72px] max-w-[112px] shrink-0 flex-col items-center justify-center rounded-xl px-2 py-2 text-center text-white shadow-xs sm:min-w-20 sm:max-w-none sm:px-2.5',
                              isActive
                                ? 'bg-gradient-to-br from-[#172C83] to-[#087DE5]'
                                : b.status === 'completed'
                                  ? 'bg-gradient-to-br from-emerald-600 to-teal-600'
                                  : 'bg-gradient-to-br from-slate-500 to-slate-600',
                            )}
                          >
                            <span className="text-[9px] font-bold uppercase tracking-wider text-white/80">
                              Token
                            </span>
                            <span className="mt-0.5 break-all font-mono text-xs font-black tracking-tight sm:whitespace-nowrap sm:text-base">
                              {b.tokenCode}
                            </span>
                          </div>

                          <div className="min-w-0 flex-1">
                            <div className="flex flex-wrap items-center gap-2">
                              <h3 className="text-base font-extrabold text-[#172B4D]">
                                {b.doctor?.fullName || 'Doctor'}
                              </h3>
                              <span
                                className={cn(
                                  'inline-flex items-center gap-1.5 rounded-full border px-2.5 py-0.5 text-[11px] font-bold',
                                  badge.className,
                                )}
                                data-testid={`status-badge-${b.id}`}
                              >
                                <span
                                  className={cn('h-1.5 w-1.5 rounded-full', badge.dotClass)}
                                />
                                {badge.label}
                              </span>
                              {b.isToday && isActive && (
                                <span className="inline-flex items-center gap-1 rounded-full bg-teal-50 px-2 py-0.5 text-[10.5px] font-bold text-teal-700">
                                  <span className="h-1.5 w-1.5 rounded-full bg-teal-500" />
                                  Today
                                </span>
                              )}
                              {(() => {
                                const schedBadge = getScheduleStatusBadge(b);
                                return schedBadge ? (
                                  <span
                                    className={cn(
                                      'inline-flex items-center gap-1.5 rounded-full border px-2.5 py-0.5 text-[11px] font-bold',
                                      schedBadge.className,
                                    )}
                                    data-testid={`schedule-status-badge-${b.id}`}
                                  >
                                    <span
                                      className={cn('h-1.5 w-1.5 rounded-full', schedBadge.dotClass)}
                                    />
                                    {schedBadge.label}
                                  </span>
                                ) : null;
                              })()}
                            </div>
                            {b.doctor?.specialization && (
                              <p className="text-xs font-semibold text-[#315CEB]">
                                {b.doctor.specialization}
                              </p>
                            )}
                            <div className="mt-1 flex flex-wrap items-center gap-x-3 gap-y-1 text-xs text-[#5F6F86]">
                              <span className="inline-flex items-center gap-1">
                                <Building2 className="h-3.5 w-3.5 text-[#718096]" />
                                {b.clinic?.clinicName}
                                {b.branch ? ` · ${b.branch.branchName}` : ''}
                              </span>
                              {(b.branch?.city || b.clinic?.city) && (
                                <span className="inline-flex items-center gap-1">
                                  <MapPin className="h-3.5 w-3.5 text-[#718096]" />
                                  {b.branch?.city || b.clinic?.city}
                                </span>
                              )}
                            </div>
                          </div>
                        </div>

                        {isActive && b.patientsAhead !== null && (
                          <div className="self-start rounded-xl border border-[#CDE7EE] bg-[#EFFBFC] px-3 py-1.5 sm:text-right">
                            <div className="text-[10px] font-bold uppercase tracking-wider text-[#0A7D8C]">
                              Live Queue
                            </div>
                            <div className="text-xs font-extrabold text-[#103948]">
                              {formatPatientsAheadLabel(b)}
                              {b.currentlyServingToken ? ` · Now ${b.currentlyServingToken}` : ''}
                            </div>
                            {b.roomName && (
                              <div className="text-[10.5px] font-semibold text-[#172C83]">
                                Cabin: {b.roomName}
                              </div>
                            )}
                          </div>
                        )}
                      </div>

                      {/* Compact live queue strip for active appointments */}
                      {isActive && b.patientsAhead !== null && (
                        <div className="mt-3.5 grid grid-cols-2 gap-2 sm:grid-cols-4">
                          <div className="rounded-lg border border-[#DCE7FB] bg-[#F6F9FF] px-2.5 py-1.5">
                            <div className="text-[9.5px] font-bold uppercase tracking-wider text-[#5F6F86]">
                              Your Token
                            </div>
                            <div className="font-mono text-xs font-black text-[#172C83]">
                              {b.tokenCode}
                            </div>
                          </div>
                          <div className="rounded-lg border border-[#CDE7EE] bg-[#F2FBFC] px-2.5 py-1.5">
                            <div className="text-[9.5px] font-bold uppercase tracking-wider text-[#0A7D8C]">
                              Current Token
                            </div>
                            <div className="font-mono text-xs font-black text-[#103948]">
                              {formatCurrentTokenLabel(b)}
                            </div>
                          </div>
                          <div className="rounded-lg border border-[#CDE7EE] bg-[#F2FBFC] px-2.5 py-1.5">
                            <div className="text-[9.5px] font-bold uppercase tracking-wider text-[#0A7D8C]">
                              Patients Ahead
                            </div>
                            <div className="text-xs font-extrabold text-[#103948]">
                              {formatPatientsAheadLabel(b)}
                            </div>
                          </div>
                          <div className="rounded-lg border border-[#DCE7FB] bg-[#F6F9FF] px-2.5 py-1.5">
                            <div className="text-[9.5px] font-bold uppercase tracking-wider text-[#5F6F86]">
                              OPD Cabin / Room
                            </div>
                            <div className="text-xs font-extrabold text-[#172C83]">
                              {b.roomName || 'Assigned at desk'}
                            </div>
                          </div>
                        </div>
                      )}

                      {/* Queue session status notice for Not Started, Live, Paused, Stopped, or Ended */}
                      {(() => {
                        const qBanner = getQueueStatusBannerMeta(b);
                        if (!qBanner) return null;
                        return (
                          <div
                            className={cn(
                              'mt-3.5 flex items-start gap-2.5 rounded-xl border px-3.5 py-2.5 text-xs',
                              qBanner.className,
                            )}
                            data-testid={`patient-token-queue-status-${b.id}`}
                          >
                            <span
                              className={cn(
                                'mt-1 h-2 w-2 shrink-0 rounded-full',
                                qBanner.dotClass,
                              )}
                            />
                            <div className="min-w-0">
                              <div className="font-bold">{qBanner.title}</div>
                              {qBanner.subtitle && (
                                <div className="mt-0.5 text-[11.5px] opacity-90">
                                  {qBanner.subtitle}
                                </div>
                              )}
                            </div>
                          </div>
                        );
                      })()}

                      {b.cancelReason && b.status === 'cancelled' && (
                        <div className="mt-3 rounded-xl border border-rose-200 bg-rose-50/70 px-3.5 py-2 text-xs text-rose-800">
                          <span className="font-bold">Cancellation note:</span> {b.cancelReason}
                        </div>
                      )}

                      {/* Timing grid */}
                      <div className="portal-glass-tile mt-4 grid gap-2.5 rounded-xl p-3.5 text-xs sm:grid-cols-3">
                        <div>
                          <div className="flex items-center gap-1 text-[10.5px] font-bold uppercase tracking-wider text-[#718096]">
                            <Calendar className="h-3 w-3 text-[#315CEB]" />
                            Date & Slot
                          </div>
                          <div className="mt-0.5 font-bold text-[#172B4D]">
                            {formatIsoDateLong(b.bookingDate)}
                          </div>
                          <div className="text-[11px] text-[#5F6F86]">
                            {formatSlotRange(b.slotStartTime, b.slotEndTime)}
                          </div>
                          {b.roomName && (
                            <div className="mt-1 inline-flex items-center rounded-md bg-[#EAF3FF] px-2 py-0.5 text-[10.5px] font-bold text-[#172C83]">
                              {b.roomName}
                            </div>
                          )}
                        </div>

                        <div>
                          <div className="flex items-center gap-1 text-[10.5px] font-bold uppercase tracking-wider text-[#718096]">
                            <Clock className="h-3 w-3 text-[#087DE5]" />
                            {b.isToday &&
                            isActive &&
                            b.liveEstimatedTimeDisplay &&
                            b.liveEstimatedTimeDisplay !== b.tentativeTimeDisplay
                              ? 'Updated Est. Time'
                              : 'Tentative Consultation'}
                          </div>
                          <div className="mt-0.5 flex items-baseline gap-1.5">
                            <span className="text-sm font-extrabold text-[#172C83]">
                              {b.isToday && isActive && b.liveEstimatedTimeDisplay
                                ? b.liveEstimatedTimeDisplay
                                : b.tentativeTimeDisplay}
                            </span>
                            {b.isToday &&
                              isActive &&
                              b.liveEstimatedTimeDisplay &&
                              b.liveEstimatedTimeDisplay !== b.tentativeTimeDisplay && (
                                <span className="text-[11px] font-semibold text-[#5F6F86] line-through">
                                  {b.tentativeTimeDisplay}
                                </span>
                              )}
                          </div>
                          <div className="text-[11px] text-[#5F6F86]">
                            {b.isToday &&
                            isActive &&
                            b.liveEstimatedTimeDisplay &&
                            b.liveEstimatedTimeDisplay !== b.tentativeTimeDisplay
                              ? `Given ${b.tentativeTimeDisplay}${
                                  b.estimatedWaitMinutes !== null &&
                                  b.estimatedWaitMinutes !== undefined
                                    ? ` · ~${b.estimatedWaitMinutes}m wait`
                                    : ''
                                }`
                              : `Position #${b.queuePosition} in slot`}
                          </div>
                        </div>

                        {(() => {
                          const hasUpdatedArrival =
                            b.isToday &&
                            isActive &&
                            Boolean(b.liveRecommendedArrivalTimeDisplay) &&
                            b.liveRecommendedArrivalTimeDisplay !== b.recommendedArrivalTimeDisplay;
                          const delayMins = b.delayMinutes ?? 0;
                          return (
                            <div>
                              <div className="flex flex-wrap items-center gap-1.5">
                                <div className="flex items-center gap-1 text-[10.5px] font-bold uppercase tracking-wider text-amber-800">
                                  <AlertCircle className="h-3 w-3 text-amber-600" />
                                  {hasUpdatedArrival ? 'Updated Reaching Time' : 'Recommended Arrival'}
                                </div>
                                {hasUpdatedArrival && delayMins !== 0 && (
                                  <span
                                    className={cn(
                                      'rounded-full px-1.5 py-0.5 text-[9.5px] font-bold',
                                      delayMins > 0
                                        ? 'bg-rose-100 text-rose-800'
                                        : 'bg-sky-100 text-sky-800',
                                    )}
                                  >
                                    {delayMins > 0 ? `+${delayMins}m` : `-${Math.abs(delayMins)}m`}
                                  </span>
                                )}
                              </div>
                              <div className="mt-0.5 flex items-baseline gap-1.5">
                                <span
                                  className="text-sm font-extrabold text-amber-900"
                                  data-testid={`token-reaching-time-${b.id}`}
                                >
                                  {hasUpdatedArrival
                                    ? b.liveRecommendedArrivalTimeDisplay
                                    : b.recommendedArrivalTimeDisplay}
                                </span>
                                {hasUpdatedArrival && (
                                  <span
                                    className="text-[11px] font-semibold text-amber-800/75 line-through"
                                    data-testid={`token-original-reaching-time-${b.id}`}
                                  >
                                    {b.recommendedArrivalTimeDisplay}
                                  </span>
                                )}
                              </div>
                              <div className="text-[11px] text-amber-800/80">
                                {hasUpdatedArrival
                                  ? `Originally ${b.recommendedArrivalTimeDisplay} · Arrive 10 mins early`
                                  : 'Arrive 10 mins early'}
                              </div>
                            </div>
                          );
                        })()}
                      </div>

                      {b.checkInQrPayload &&
                        ((isActive && (b.isToday || b.isUpcoming)) || (b.status === 'missed' && b.isToday)) && (
                          <div className="mt-3.5">
                            <CheckInQrPass
                              payload={b.checkInQrPayload}
                              tokenCode={b.tokenCode}
                              patientName={b.patientName}
                              subtitle={`${formatIsoDateLong(b.bookingDate)} · ${formatDoctorName(b.doctor)}`}
                              variant="inline"
                              testIdSuffix={b.id}
                            />
                          </div>
                        )}

                      {/* Footer Actions */}
                      <div className="mt-3.5 flex flex-wrap items-center justify-between gap-2 border-t border-[#F1F5FB] pt-3">
                        <div className="flex items-center gap-2 text-[11px] text-[#718096]">
                          <Stethoscope className="h-3.5 w-3.5 text-[#315CEB]" />
                          <span>Booked for {b.patientName}</span>
                        </div>

                        <div className="flex flex-wrap items-center gap-2">
                          {b.status === 'booked' && b.isUpcoming && (
                            <Button
                              type="button"
                              variant="outline"
                              size="sm"
                              disabled={cancellingId === b.id}
                              onClick={() => handleCancel(b.id)}
                              className="h-8 rounded-lg border-rose-200 text-xs font-semibold text-rose-700 hover:bg-rose-50"
                              data-testid={`button-cancel-token-${b.id}`}
                            >
                              {cancellingId === b.id ? (
                                <Loader2 className="mr-1 h-3 w-3 animate-spin" />
                              ) : (
                                <XCircle className="mr-1 h-3 w-3" />
                              )}
                              Cancel
                            </Button>
                          )}

                          <Link href={nextHref}>
                            <Button
                              type="button"
                              size="sm"
                              className="h-8 rounded-lg bg-gradient-to-r from-[#087DE5] to-[#12BFD0] px-3 text-xs font-bold text-white hover:opacity-95"
                              data-testid={`button-book-next-${b.id}`}
                            >
                              <CalendarPlus className="mr-1 h-3.5 w-3.5" />
                              Book Next
                            </Button>
                          </Link>
                        </div>
                      </div>
                    </article>
                  );
                })}
              </div>
            )}
          </section>
        )}

        {/* SECTION: MY DOCTORS */}
        {activeSection === 'doctors' && (
          <section className="space-y-4" data-testid="patient-section-doctors">
            <div className="portal-glass-panel flex flex-col gap-3 rounded-2xl px-4 py-4 sm:flex-row sm:items-center sm:justify-between sm:px-5">
              <div>
                <div className="flex items-center gap-2">
                  <RotateCcw className="h-4 w-4 text-[#087DE5]" />
                  <h1 className="text-lg font-extrabold tracking-tight text-[#172B4D]">
                    My Doctors
                  </h1>
                </div>
                <p className="mt-0.5 text-xs text-[#5F6F86]">
                  Previously visited and booked doctors for one-click re-booking.
                </p>
              </div>
              <Link
                href="/guest-booking"
                className="portal-glass-pill inline-flex items-center gap-1.5 rounded-xl px-3.5 py-2 text-xs font-bold text-[#172C83] transition-colors hover:bg-white"
                data-testid="link-browse-all-clinics"
              >
                Browse all clinics
                <ArrowRight className="h-3.5 w-3.5" />
              </Link>
            </div>

            {loading ? (
              <div className="portal-glass-panel flex flex-col items-center justify-center rounded-2xl py-16 text-sm text-[#718096]">
                <Loader2 className="mb-3 h-7 w-7 animate-spin text-[#087DE5]" />
                Loading your doctors...
              </div>
            ) : quickRebookDoctors.length === 0 ? (
              <div
                className="portal-glass-panel rounded-2xl p-10 text-center"
                data-testid="empty-doctors-state"
              >
                <div className="mx-auto grid h-12 w-12 place-items-center rounded-2xl bg-[#F4F7FC] text-[#8A9BB5]">
                  <Stethoscope className="h-6 w-6" />
                </div>
                <h2 className="mt-3 text-base font-extrabold text-[#172B4D]">
                  No doctors saved yet
                </h2>
                <p className="mx-auto mt-1 max-w-md text-xs text-[#718096]">
                  Once you book or complete an appointment, your doctors will appear here for quick
                  one-click re-booking.
                </p>
                <Link href="/guest-booking" className="mt-5 inline-block">
                  <Button className="rounded-xl bg-gradient-to-r from-[#087DE5] to-[#12BFD0] text-xs font-bold text-white shadow-xs hover:opacity-95">
                    <CalendarPlus className="mr-1.5 h-4 w-4" />
                    Browse All Clinics
                  </Button>
                </Link>
              </div>
            ) : (
              <div
                className="grid gap-4 sm:grid-cols-2 lg:grid-cols-3"
                data-testid="quick-rebook-strip"
              >
                {quickRebookDoctors.map((doc) => (
                  <div
                    key={doc.key}
                    className="portal-glass-panel portal-glass-hover flex flex-col justify-between rounded-2xl p-4"
                    data-testid={`quick-rebook-card-${doc.doctorId}`}
                  >
                    <div>
                      <div className="flex items-start justify-between gap-2">
                        <div className="grid h-10 w-10 shrink-0 place-items-center rounded-xl bg-[#EAF3FF] text-[#172C83]">
                          <Stethoscope className="h-4 w-4" />
                        </div>
                        <span className="rounded-full bg-[#F4F7FC] px-2.5 py-0.5 text-[10.5px] font-bold text-[#5F6F86]">
                          {doc.visitedCount > 0
                            ? `${doc.visitedCount} ${doc.visitedCount === 1 ? 'visit' : 'visits'}`
                            : `${doc.totalVisits} ${doc.totalVisits === 1 ? 'booking' : 'bookings'}`}
                        </span>
                      </div>
                      <h3 className="mt-3 truncate text-sm font-extrabold text-[#172B4D]">
                        {doc.doctorName}
                      </h3>
                      <p className="truncate text-xs font-semibold text-[#315CEB]">
                        {doc.specialization}
                      </p>
                      <p className="mt-1 truncate text-[11px] text-[#5F6F86]">
                        {doc.clinicName}
                        {doc.branchName ? ` · ${doc.branchName}` : ''}
                      </p>
                    </div>

                    <Link
                      href={`/c/${doc.clinicSlug}/doctors/${doc.doctorId}${
                        doc.branchId ? `?branch=${doc.branchId}` : ''
                      }`}
                      className="mt-4 inline-flex w-full items-center justify-center gap-1.5 rounded-xl border border-[#CBEFF3] bg-[#EFFBFC] px-3 py-2 text-xs font-bold text-[#0A7D8C] transition-colors hover:border-[#087DE5] hover:bg-[#087DE5] hover:text-white"
                      data-testid={`button-quick-rebook-${doc.doctorId}`}
                    >
                      <CalendarPlus className="h-3.5 w-3.5" />
                      Book Next
                    </Link>
                  </div>
                ))}
              </div>
            )}
          </section>
        )}

        {/* SECTION: SUPPORT */}
        {activeSection === 'support' && (
          <div data-testid="patient-section-support">
            <PatientSupportView
              bookings={allBookings}
              initialTicketId={initialSupportTicketId}
              onSummaryChange={setSupportSummary}
            />
          </div>
        )}

        {/* SECTION: PROFILE */}
        {activeSection === 'profile' && (
          <section className="mx-auto max-w-2xl space-y-4" data-testid="patient-profile-section">
            <div className="portal-glass-panel rounded-2xl p-5 sm:p-6">
              <div className="flex items-start gap-3 border-b border-white/75 pb-4">
                <div className="grid h-10 w-10 shrink-0 place-items-center rounded-xl bg-[#EAF3FF] text-[#172C83]">
                  <UserRound className="h-5 w-5" />
                </div>
                <div>
                  <h1 className="text-lg font-extrabold tracking-tight text-[#172B4D]">
                    Patient Profile
                  </h1>
                  <p className="mt-0.5 text-xs text-[#5F6F86]">
                    Keep your saved details current so future appointment bookings pre-fill
                    automatically.
                  </p>
                </div>
              </div>

              {loading && !patient ? (
                <div className="flex items-center justify-center gap-2 py-12 text-xs text-[#718096]">
                  <Loader2 className="h-4 w-4 animate-spin text-[#087DE5]" />
                  Loading your profile...
                </div>
              ) : (
                <form onSubmit={handleSaveProfile} className="mt-5 space-y-4">
                  {patient && (
                    <div
                      className="flex items-center justify-between rounded-xl border border-[#E6ECF7] bg-[#F8FAFE] px-4 py-3"
                      data-testid="profile-verified-phone"
                    >
                      <div className="flex items-center gap-2.5 text-sm font-semibold text-[#172B4D]">
                        <Phone className="h-4 w-4 text-[#087DE5]" />
                        <span>{patient.phone}</span>
                      </div>
                      <span className="rounded-full bg-emerald-50 px-2.5 py-0.5 text-[11px] font-bold text-emerald-700">
                        Verified Mobile
                      </span>
                    </div>
                  )}

                  <div className="space-y-1.5">
                    <Label
                      htmlFor="profile-full-name"
                      className="text-xs font-semibold text-[#4A5975]"
                    >
                      Full Name <span className="text-rose-500">*</span>
                    </Label>
                    <Input
                      id="profile-full-name"
                      type="text"
                      required
                      minLength={2}
                      maxLength={160}
                      value={profileFullName}
                      onChange={(e) => setProfileFullName(e.target.value)}
                      placeholder="Enter your full name"
                      className="h-10 rounded-xl border-[#D8E2F2] bg-white"
                      data-testid="input-profile-full-name"
                    />
                  </div>

                  <div className="space-y-1.5">
                    <Label
                      htmlFor="profile-email"
                      className="text-xs font-semibold text-[#4A5975]"
                    >
                      Email Address (optional)
                    </Label>
                    <Input
                      id="profile-email"
                      type="email"
                      maxLength={255}
                      value={profileEmail}
                      onChange={(e) => setProfileEmail(e.target.value)}
                      placeholder="you@example.com"
                      className="h-10 rounded-xl border-[#D8E2F2] bg-white"
                      data-testid="input-profile-email"
                    />
                  </div>

                  <div className="grid gap-3 sm:grid-cols-2">
                    <div className="space-y-1.5">
                      <Label
                        htmlFor="profile-age"
                        className="text-xs font-semibold text-[#4A5975]"
                      >
                        Age (optional)
                      </Label>
                      <Input
                        id="profile-age"
                        type="number"
                        min={0}
                        max={120}
                        value={profileAge}
                        onChange={(e) => setProfileAge(e.target.value)}
                        placeholder="e.g. 32"
                        className="h-10 rounded-xl border-[#D8E2F2] bg-white"
                        data-testid="input-profile-age"
                      />
                    </div>

                    <div className="space-y-1.5">
                      <Label
                        htmlFor="profile-gender"
                        className="text-xs font-semibold text-[#4A5975]"
                      >
                        Gender (optional)
                      </Label>
                      <select
                        id="profile-gender"
                        value={profileGender}
                        onChange={(e) => setProfileGender(e.target.value)}
                        className="h-10 w-full rounded-xl border border-[#D8E2F2] bg-white px-3 text-sm text-[#172B4D] focus:outline-none focus:ring-2 focus:ring-[#087DE5]/30"
                        data-testid="select-profile-gender"
                      >
                        <option value="">Prefer not to say</option>
                        <option value="Female">Female</option>
                        <option value="Male">Male</option>
                        <option value="Other">Other</option>
                      </select>
                    </div>
                  </div>

                  {profileError && (
                    <div
                      className="rounded-xl border border-rose-200 bg-rose-50 px-3.5 py-2.5 text-xs font-semibold text-rose-700"
                      data-testid="profile-error-banner"
                    >
                      {profileError}
                    </div>
                  )}

                  <div className="flex flex-wrap items-center justify-end gap-2 pt-2">
                    <Button
                      type="button"
                      variant="outline"
                      onClick={() => syncProfileForm(patient)}
                      disabled={savingProfile || !patient}
                      className="h-10 rounded-xl border-[#DCE6F7] text-xs font-semibold text-[#4A5975]"
                      data-testid="button-reset-profile"
                    >
                      Reset
                    </Button>
                    <Button
                      type="submit"
                      disabled={savingProfile}
                      className="h-10 rounded-xl bg-gradient-to-r from-[#087DE5] to-[#12BFD0] px-5 text-xs font-bold text-white shadow-xs hover:opacity-95"
                      data-testid="button-save-profile"
                    >
                      {savingProfile ? (
                        <>
                          <Loader2 className="mr-1.5 h-3.5 w-3.5 animate-spin" />
                          Saving...
                        </>
                      ) : (
                        'Save Changes'
                      )}
                    </Button>
                  </div>
                </form>
              )}
            </div>
          </section>
        )}
        {/* SECTION: FEEDBACK */}
        {activeSection === 'feedback' && (
          <PortalFeedbackSection
            role="patient"
            theme="teal"
            contextLabel={patient ? `${patient.fullName} · ${patient.phone}` : null}
            onUnauthorized={() => setLocation('/patient-login')}
          />
        )}

    </GlassPortalShell>
  );
}
