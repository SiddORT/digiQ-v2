import { useCallback, useEffect, useMemo, useRef, useState, type FormEvent } from 'react';
import { Link, useLocation, useRoute } from 'wouter';
import {
  Activity,
  AlertCircle,
  ArrowRight,
  BarChart3,
  Building2,
  Calendar,
  CalendarOff,
  CalendarPlus,
  Check,
  CheckCircle2,
  ChevronDown,
  ChevronUp,
  Clock,
  Copy,
  ExternalLink,
  Eye,
  EyeOff,
  KeyRound,
  LayoutDashboard,
  ListOrdered,
  Loader2,
  LogOut,
  MailCheck,
  MapPin,
  MessageSquareHeart,
  PauseCircle,
  Phone,
  PlayCircle,
  RefreshCw,
  Search,
  ShieldAlert,
  Square,
  Stethoscope,
  StopCircle,
  Ticket,
  Trash2,
  Tv,
  User,
  UserCheck,
  Users,
  UserX,
  X,
  XCircle,
  DoorOpen,
  Settings,
  Ban,
  Globe,
} from 'lucide-react';
import { DigiQLogo } from '@/components/brand-logo';
import {
  isFinishedQueueTokenStatus,
  SESSION_REASON_PRESETS,
} from '@/components/clinic-queue-workspace';
import { DigiQFeedbackModal } from '@/components/digiq-feedback-modal';
import { DoctorOpdAnalytics } from '@/components/doctor-opd-analytics';
import {
  DoctorScheduleEditor,
  type EditableSlot,
} from '@/components/doctor-schedule-editor';
import { EmptyState, Panel, StatCard, StatusPill, type Tone } from '@/components/kit';
import { PortalChangePasswordSection } from '@/components/portal-change-password-section';
import { PortalFeedbackSection } from '@/components/portal-feedback-section';
import { TokensBookingsView } from '@/components/tokens-bookings-view';
import { Button } from '@/components/ui/button';
import {
  Dialog,
  DialogContent,
  DialogDescription,
  DialogFooter,
  DialogHeader,
  DialogTitle,
} from '@/components/ui/dialog';
import { Input } from '@/components/ui/input';
import { Label } from '@/components/ui/label';
import {
  Select,
  SelectContent,
  SelectItem,
  SelectTrigger,
  SelectValue,
} from '@/components/ui/select';
import {
  buildWaitingRoomDisplayUrls,
  type ClinicQueueToken,
  type ClinicSlotQueueResponse,
  type DayOfWeek,
  type DoctorSlot,
  QueueSessionCancelMode,
} from '@/lib/clinic-api';
import {
  DoctorApiError,
  doctorAuthApi,
  doctorPortalApi,
  type DoctorClinicOverview,
  type DoctorPatientRecord,
  type DoctorPortalOverviewResponse,
} from '@/lib/doctor-api';
import { doctorFeedbackApi } from '@/lib/feedback-api';

import { DailySummaryPreferencesCard } from '@/components/daily-summary-preferences-card';
import { DoctorSalutationSelect } from '@/components/doctor-salutation-select';
import { useToast } from '@/hooks/use-toast';
import { formatDoctorName } from '@/lib/doctor-name';

import { Checkbox } from '@/components/ui/checkbox';
import { formatEarlyQueueStartCopy, formatSlotRange, getTodayIsoIst } from '@/lib/schedule-utils';
import { cn } from '@/lib/utils';

import { QueueCloseCancelOptions } from '@/components/queue-close-cancel-options';
import { PriorityCallInDialog } from '@/components/priority-call-in-dialog';
import {
  DoctorManualBookingDialog,
  type DoctorBookingPrefill,
} from '@/components/doctor-manual-booking-dialog';

type SectionKey =
  | 'overview'
  | 'opd'
  | 'tokens'
  | 'schedule'
  | 'patients'
  | 'analytics'
  | 'feedback'
  | 'profile'
  | 'settings'
  | 'change-password';

const VALID_DAYS_JS: DayOfWeek[] = ['Sun', 'Mon', 'Tue', 'Wed', 'Thu', 'Fri', 'Sat'];

function toEditableSlots(slots: DoctorSlot[]): EditableSlot[] {
  return slots.map((s, idx) => ({
    clientKey: s.id || `slot-${idx}-${s.dayOfWeek}-${s.startTime}`,
    id: s.id,
    dayOfWeek: s.dayOfWeek,
    startTime: s.startTime,
    endTime: s.endTime,
    label: s.label ?? null,
    roomId: s.roomId ?? null,
    onlineBookingEnabled: s.onlineBookingEnabled !== false,
  }));
}

function opdStatusTone(status: string): Tone {
  if (status === 'active') return 'active';
  if (status === 'paused') return 'warning';
  return 'expired';
}

function queueSessionStatusLabel(status: string, isNotStarted: boolean): string {
  if (isNotStarted) return 'Queue Not Started';
  switch (status) {
    case 'active':
      return 'Queue Active';
    case 'paused':
      return 'Queue Paused';
    case 'stopped':
      return 'Queue Stopped';
    case 'ended':
      return 'Queue Ended';
    default:
      return `Queue ${status.charAt(0).toUpperCase()}${status.slice(1)}`;
  }
}

function tokenStatusTone(status: string): Tone {
  if (status === 'in_consultation') return 'info';
  if (status === 'checked_in' || status === 'completed') return 'active';
  if (status === 'missed') return 'warning';
  if (status === 'cancelled' || status === 'no_show') return 'revoked';
  return 'navy';
}

function tokenStatusLabel(status: string): string {
  switch (status) {
    case 'booked':
      return 'Booked';
    case 'checked_in':
      return 'Arrived';
    case 'in_consultation':
      return 'In Consultation';
    case 'completed':
      return 'Completed';
    case 'missed':
      return 'Missed (Requeued)';
    case 'cancelled':
      return 'Cancelled';
    case 'no_show':
      return 'No Show';
    default:
      return status;
  }
}

export default function DoctorPortalPage() {
  const [, setLocation] = useLocation();
  const [matchSection, paramsSection] = useRoute('/doctor-portal/:section');
  const { toast } = useToast();

  const activeSection: SectionKey = useMemo(() => {
    const raw = matchSection ? paramsSection?.section : 'overview';
    if (
      raw === 'opd' ||
      raw === 'tokens' ||
      raw === 'schedule' ||
      raw === 'patients' ||
      raw === 'analytics' ||
      raw === 'feedback' ||
      raw === 'profile' ||
      raw === 'settings' ||
      raw === 'change-password' ||
      raw === 'overview'
    ) {
      return raw;
    }
    return 'overview';
  }, [matchSection, paramsSection]);

  const [overview, setOverview] = useState<DoctorPortalOverviewResponse | null>(null);
  const [loading, setLoading] = useState(true);
  const [refreshing, setRefreshing] = useState(false);
  const [signingOut, setSigningOut] = useState(false);
  const [banner, setBanner] = useState<{ type: 'success' | 'error'; text: string } | null>(null);

  // Doctor Profile form state
  const [profileSalutation, setProfileSalutation] = useState<string | null>(null);
  const [profileFullName, setProfileFullName] = useState('');
  const [savingProfile, setSavingProfile] = useState(false);
  const [profileError, setProfileError] = useState<string | null>(null);
  const [profileSuccess, setProfileSuccess] = useState<string | null>(null);

  // Invitation action state
  const [respondingInviteId, setRespondingInviteId] = useState<string | null>(null);

  // Selected clinic/branch for OPD & Schedule
  const [selectedClinicDocId, setSelectedClinicDocId] = useState<string>('');
  const [selectedBranchId, setSelectedBranchId] = useState<string>('');

  // Live OPD state
  const [opdDate, setOpdDate] = useState<string>(() => getTodayIsoIst());
  const [selectedSlotId, setSelectedSlotId] = useState<string>('');
  const [hideFinishedTokens, setHideFinishedTokens] = useState(false);
  const [queueData, setQueueData] = useState<ClinicSlotQueueResponse | null>(null);
  const [loadingQueue, setLoadingQueue] = useState(false);
  const [mutatingTokenId, setMutatingTokenId] = useState<string | null>(null);
  const [priorityToken, setPriorityToken] = useState<ClinicQueueToken | null>(null);
  const [savingPriority, setSavingPriority] = useState(false);
  const [priorityError, setPriorityError] = useState<string | null>(null);
  const [sessionDialog, setSessionDialog] = useState<{
    action: 'pause' | 'stop' | 'end';
    title: string;
    description: string;
  } | null>(null);
  const [sessionReason, setSessionReason] = useState('');
  const [sessionCancelMode, setSessionCancelMode] = useState<QueueSessionCancelMode>('none');
  const [sessionCancelBookingIds, setSessionCancelBookingIds] = useState<string[]>([]);
  const [sessionDialogError, setSessionDialogError] = useState<string | null>(null);
  const [updatingSession, setUpdatingSession] = useState(false);
  const [updatingRoom, setUpdatingRoom] = useState(false);
  const [roomError, setRoomError] = useState<string | null>(null);
  const [notifyOnRoomSwitch, setNotifyOnRoomSwitch] = useState(false);

  // Schedule & Unavailability state
  const [editableSlots, setEditableSlots] = useState<EditableSlot[]>([]);
  const [avgMinutes, setAvgMinutes] = useState<number>(15);
  const [savingSchedule, setSavingSchedule] = useState(false);
  const [unavailDate, setUnavailDate] = useState<string>(() => getTodayIsoIst());
  const [unavailEndDate, setUnavailEndDate] = useState<string>('');
  const [unavailFullDay, setUnavailFullDay] = useState(true);
  const [unavailSlotIds, setUnavailSlotIds] = useState<string[]>([]);
  const [unavailReason, setUnavailReason] = useState('');
  const [savingUnavail, setSavingUnavail] = useState(false);
  const [deletingUnavailId, setDeletingUnavailId] = useState<string | null>(null);

  // Patients state
  const [patients, setPatients] = useState<DoctorPatientRecord[]>([]);
  const [loadingPatients, setLoadingPatients] = useState(false);
  const [patientSearch, setPatientSearch] = useState('');
  const [patientClinicFilter, setPatientClinicFilter] = useState<string>('all');
  const [patientActiveOnly, setPatientActiveOnly] = useState(false);
  const [expandedPatientKey, setExpandedPatientKey] = useState<string | null>(null);
  const [analyticsRefreshSignal, setAnalyticsRefreshSignal] = useState(0);
  const [tokensRefreshSignal, setTokensRefreshSignal] = useState(0);
  const [dailyFeedbackOpen, setDailyFeedbackOpen] = useState(false);
  const [feedbackRefreshSignal, setFeedbackRefreshSignal] = useState(0);
  const [stopOnlineModalOpen, setStopOnlineModalOpen] = useState(false);
  const [stopOnlineReason, setStopOnlineReason] = useState('');
  const [updatingOnlineBooking, setUpdatingOnlineBooking] = useState(false);
  const [onlineBookingError, setOnlineBookingError] = useState<string | null>(null);
  const [bookingDialogOpen, setBookingDialogOpen] = useState(false);
  const [bookingPrefill, setBookingPrefill] = useState<DoctorBookingPrefill | null>(null);
  const checkedDailyPromptRef = useRef(false);
  const navContainerRef = useRef<HTMLDivElement | null>(null);

  useEffect(() => {
    const container = navContainerRef.current;
    if (!container) return;
    const activeEl = container.querySelector<HTMLElement>('[data-active="true"]');
    if (activeEl && typeof activeEl.scrollIntoView === 'function') {
      activeEl.scrollIntoView({ behavior: 'smooth', block: 'nearest', inline: 'center' });
    }
  }, [activeSection]);

  const loadOverview = useCallback(
    async (silent = false) => {
      if (!silent) setLoading(true);
      else setRefreshing(true);
      try {
        const data = await doctorPortalApi.getOverview();
        setOverview(data);
        setProfileSalutation(data.doctor.salutation ?? null);
        setProfileFullName(data.doctor.fullName);
        if (data.clinics.length > 0) {
          setSelectedClinicDocId((prev) => {
            if (prev && data.clinics.some((c) => c.clinicDoctorId === prev)) return prev;
            return data.clinics[0].clinicDoctorId;
          });
        }
      } catch (err) {
        if (err instanceof DoctorApiError && err.status === 401) {
          setLocation('/doctor-login');
          return;
        }
        setBanner({
          type: 'error',
          text: err instanceof DoctorApiError ? err.message : 'Failed to load Doctor Portal.',
        });
      } finally {
        setLoading(false);
        setRefreshing(false);
      }
    },
    [setLocation],
  );

  useEffect(() => {
    loadOverview(false);
  }, [loadOverview]);

  // Check once-per-day doctor feedback prompt eligibility after portal loads
  useEffect(() => {
    if (!overview || checkedDailyPromptRef.current) return;
    checkedDailyPromptRef.current = true;
    let active = true;
    let timerId: number | null = null;
    doctorFeedbackApi
      .getPromptStatus()
      .then((res) => {
        if (active && res.shouldPrompt) {
          timerId = window.setTimeout(() => {
            if (active) setDailyFeedbackOpen(true);
          }, 800);
        }
      })
      .catch(() => {
        // Non-fatal
      });
    return () => {
      active = false;
      if (timerId) window.clearTimeout(timerId);
    };
  }, [overview]);

  const selectedClinic: DoctorClinicOverview | null = useMemo(() => {
    if (!overview || overview.clinics.length === 0) return null;
    return (
      overview.clinics.find((c) => c.clinicDoctorId === selectedClinicDocId) ||
      overview.clinics[0]
    );
  }, [overview, selectedClinicDocId]);

  // Keep selectedBranchId synced when switching clinic
  useEffect(() => {
    if (!selectedClinic) {
      setSelectedBranchId('');
      return;
    }
    const realBranches = selectedClinic.branches.filter((b) => b.branchId);
    if (realBranches.length > 0) {
      setSelectedBranchId((prev) => {
        if (prev && realBranches.some((b) => b.branchId === prev)) return prev;
        return realBranches[0].branchId || '';
      });
    } else {
      setSelectedBranchId('');
    }
  }, [selectedClinic]);

  // Keep schedule editor synced with selected clinic + branch
  const selectedScopeBranch = useMemo(() => {
    if (!selectedClinic) return null;
    if (selectedBranchId) {
      return selectedClinic.branches.find((b) => b.branchId === selectedBranchId) || null;
    }
    return selectedClinic.branches[0] || null;
  }, [selectedClinic, selectedBranchId]);

  useEffect(() => {
    if (!selectedClinic) return;
    setAvgMinutes(selectedClinic.avgConsultationMinutes || 15);
    const scopeSlots = selectedScopeBranch ? selectedScopeBranch.slots : selectedClinic.slots;
    setEditableSlots(toEditableSlots(scopeSlots));
  }, [selectedClinic, selectedScopeBranch]);

  // Load Live OPD Queue
  const loadQueue = useCallback(
    async (overrideSlotId?: string | null) => {
      if (!selectedClinic) {
        setQueueData(null);
        return;
      }
      setLoadingQueue(true);
      try {
        const res = await doctorPortalApi.getSlotQueue({
          clinicDoctorId: selectedClinic.clinicDoctorId,
          date: opdDate,
          slotId: overrideSlotId !== undefined ? overrideSlotId : selectedSlotId || null,
          branchId: selectedBranchId || null,
        });
        setQueueData(res);
        setRoomError(null);
        setNotifyOnRoomSwitch(false);
        if (res.selectedSlot?.id) {
          setSelectedSlotId(res.selectedSlot.id);
        } else {
          setSelectedSlotId('');
        }
      } catch (err) {
        setBanner({
          type: 'error',
          text: err instanceof DoctorApiError ? err.message : 'Unable to load OPD queue.',
        });
      } finally {
        setLoadingQueue(false);
      }
    },
    [selectedClinic, opdDate, selectedSlotId, selectedBranchId],
  );

  useEffect(() => {
    if (activeSection === 'opd' && selectedClinic) {
      loadQueue(null);
    }
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [activeSection, selectedClinic?.clinicDoctorId, selectedBranchId, opdDate]);

  const tvBranchScope = useMemo(() => {
    if (!selectedClinic || selectedClinic.clinicType !== 'group') return null;
    const validBranches = selectedClinic.branches.filter((b) => b.branchId);
    if (validBranches.length === 0) return null;
    if (selectedBranchId && validBranches.some((b) => b.branchId === selectedBranchId)) {
      return selectedBranchId;
    }
    return validBranches[0].branchId || null;
  }, [selectedClinic, selectedBranchId]);
  const queueMatchesSelection = Boolean(
    selectedClinic &&
      queueData &&
      queueData.doctor.id === selectedClinic.clinicDoctorId &&
      queueData.date === opdDate &&
      (!tvBranchScope || queueData.branch?.id === tvBranchScope),
  );
  const activeTvSlot = queueMatchesSelection ? (queueData?.selectedSlot ?? null) : null;
  const tvSlotScope = activeTvSlot?.id || selectedSlotId || null;
  const tvSlotScopeSummary = useMemo(() => {
    if (!activeTvSlot) return null;
    const doctorLabel =
      queueData?.doctor.displayName ||
      queueData?.doctor.fullName ||
      selectedClinic?.doctorName ||
      null;
    return [
      doctorLabel,
      formatSlotRange(activeTvSlot.startTime, activeTvSlot.endTime),
      activeTvSlot.label,
    ]
      .filter(Boolean)
      .join(' · ');
  }, [
    activeTvSlot,
    queueData?.doctor.displayName,
    queueData?.doctor.fullName,
    selectedClinic?.doctorName,
  ]);
  const tvDisplayUrls = useMemo(() => {
    if (!selectedClinic?.clinicSlug) return null;
    return buildWaitingRoomDisplayUrls(selectedClinic.clinicSlug, tvBranchScope, tvSlotScope);
  }, [selectedClinic?.clinicSlug, tvBranchScope, tvSlotScope]);

  async function handleCopyTvLink() {
    if (!tvDisplayUrls) return;
    try {
      await navigator.clipboard.writeText(tvDisplayUrls.fullUrl);
      toast({
        title: tvSlotScopeSummary
          ? 'Session Waiting Room TV link copied'
          : 'Waiting Room Display link copied',
        description: tvSlotScopeSummary
          ? `Scoped to ${tvSlotScopeSummary}. Open this link on any waiting-room TV or monitor.`
          : 'Open this link on any waiting-room TV or monitor.',
      });
    } catch {
      toast({
        title: 'Display link ready',
        description: tvDisplayUrls.fullUrl,
      });
    }
  }

  function openDoctorBookingModal(prefill?: DoctorBookingPrefill) {
    setBookingPrefill(
      prefill ?? {
        mode: 'manual',
        clinicDoctorId: selectedClinic?.clinicDoctorId ?? null,
        branchId: selectedBranchId || null,
        date: opdDate,
        slotId: selectedSlotId || null,
      },
    );
    setBookingDialogOpen(true);
  }

  // Load Patients
  const loadPatients = useCallback(async () => {
    setLoadingPatients(true);
    try {
      const res = await doctorPortalApi.listPatients({
        clinicDoctorId: patientClinicFilter !== 'all' ? patientClinicFilter : undefined,
        search: patientSearch || undefined,
        activeOnly: patientActiveOnly,
      });
      setPatients(res.patients);
    } catch (err) {
      setBanner({
        type: 'error',
        text: err instanceof DoctorApiError ? err.message : 'Unable to load patients.',
      });
    } finally {
      setLoadingPatients(false);
    }
  }, [patientClinicFilter, patientSearch, patientActiveOnly]);

  useEffect(() => {
    if (activeSection === 'patients' && overview) {
      loadPatients();
    }
  }, [activeSection, overview, loadPatients]);

  async function handleRespondInvitation(clinicDoctorId: string, action: 'accept' | 'decline') {
    setRespondingInviteId(clinicDoctorId);
    setBanner(null);
    try {
      const res = await doctorPortalApi.respondInvitation(clinicDoctorId, action);
      setBanner({ type: 'success', text: res.message });
      await loadOverview(true);
    } catch (err) {
      setBanner({
        type: 'error',
        text: err instanceof DoctorApiError ? err.message : 'Could not update invitation.',
      });
    } finally {
      setRespondingInviteId(null);
    }
  }

  async function handleTokenAction(
    token: ClinicQueueToken,
    action: 'arrived' | 'start_consultation' | 'complete' | 'missed' | 'cancel',
  ) {
    setMutatingTokenId(token.id);
    setBanner(null);
    try {
      const res = await doctorPortalApi.performTokenAction(token.id, { action });
      setBanner({ type: 'success', text: res.message });
      await loadQueue(selectedSlotId || null);
      await loadOverview(true);
    } catch (err) {
      setBanner({
        type: 'error',
        text: err instanceof DoctorApiError ? err.message : 'Could not update token status.',
      });
    } finally {
      setMutatingTokenId(null);
    }
  }

  async function handleConfirmPriorityCallIn(reason: string) {
    if (!priorityToken) return;
    setSavingPriority(true);
    setPriorityError(null);
    setMutatingTokenId(priorityToken.id);
    setBanner(null);
    try {
      const res = await doctorPortalApi.performTokenAction(priorityToken.id, {
        action: 'start_consultation',
        priorityOverride: true,
        reason,
      });
      setBanner({ type: 'success', text: `${res.message} Reason logged: ${reason}` });
      setPriorityToken(null);
      await loadQueue(selectedSlotId || null);
      await loadOverview(true);
    } catch (err) {
      setPriorityError(
        err instanceof DoctorApiError
          ? err.message
          : 'Could not call patient in via priority override.',
      );
    } finally {
      setSavingPriority(false);
      setMutatingTokenId(null);
    }
  }

  const waitingQueueTokens = useMemo(
    () =>
      (queueData?.tokens ?? []).filter(
        (t) => t.status === 'booked' || t.status === 'checked_in' || t.status === 'missed',
      ),
    [queueData],
  );

  const earliestArrivedQueueToken = useMemo(
    () => waitingQueueTokens.find((t) => t.status === 'checked_in') ?? null,
    [waitingQueueTokens],
  );

  function openDoctorSessionDialog(dialog: {
    action: 'pause' | 'stop' | 'end';
    title: string;
    description: string;
  }) {
    setSessionDialog(dialog);
    setSessionReason('');
    setSessionCancelMode('none');
    setSessionCancelBookingIds([]);
    setSessionDialogError(null);
  }

  async function handleSessionStatusAction(
    action: 'start' | 'pause' | 'resume' | 'stop' | 'end',
    reason?: string,
    cancelOptions?: {
      cancelMode: QueueSessionCancelMode;
      cancelBookingIds?: string[];
    },
  ) {
    if (!selectedClinic || !queueData?.selectedSlot) return;
    const isCloseAction = action === 'stop' || action === 'end';
    const effectiveCancelMode: QueueSessionCancelMode =
      isCloseAction && waitingQueueTokens.length > 0
        ? (cancelOptions?.cancelMode ?? 'none')
        : 'none';
    if (
      effectiveCancelMode === 'selected' &&
      (!cancelOptions?.cancelBookingIds || cancelOptions.cancelBookingIds.length === 0)
    ) {
      setSessionDialogError(
        'Please select at least one remaining patient to cancel, or choose another option.',
      );
      return;
    }
    setUpdatingSession(true);
    setSessionDialogError(null);
    setBanner(null);
    try {
      const res = await doctorPortalApi.updateSessionStatus({
        clinicDoctorId: selectedClinic.clinicDoctorId,
        branchId: selectedBranchId || null,
        bookingDate: queueData.date,
        slotId: queueData.selectedSlot.id,
        action,
        reason: reason?.trim() || null,
        cancelMode: effectiveCancelMode,
        cancelBookingIds:
          effectiveCancelMode === 'selected' ? cancelOptions?.cancelBookingIds : undefined,
      });
      setBanner({ type: 'success', text: res.message });
      setSessionDialog(null);
      setSessionReason('');
      setSessionCancelMode('none');
      setSessionCancelBookingIds([]);
      setSessionDialogError(null);
      await loadQueue(queueData.selectedSlot.id);
      await loadOverview(true);
    } catch (err) {
      const msg =
        err instanceof DoctorApiError ? err.message : 'Could not update queue status.';
      if (sessionDialog) {
        setSessionDialogError(msg);
      } else {
        setBanner({ type: 'error', text: msg });
      }
    } finally {
      setUpdatingSession(false);
    }
  }

  async function handleSessionRoomChange(nextValue: string) {
    if (!selectedClinic || !queueData?.selectedSlot) return;
    const nextRoomId = nextValue === '__none__' ? null : nextValue;
    const currentRoomId = queueData.session.roomId ?? null;
    if (nextRoomId === currentRoomId) return;

    setUpdatingRoom(true);
    setRoomError(null);
    setBanner(null);
    const shouldNotify = nextRoomId !== null && notifyOnRoomSwitch;
    try {
      const res = await doctorPortalApi.updateSessionRoom({
        clinicDoctorId: selectedClinic.clinicDoctorId,
        branchId: selectedBranchId || null,
        bookingDate: queueData.date,
        slotId: queueData.selectedSlot.id,
        roomId: nextRoomId,
        notifyWaitingPatients: shouldNotify,
      });
      setBanner({ type: 'success', text: res.message });
      if (shouldNotify) {
        setNotifyOnRoomSwitch(false);
      }
      await loadQueue(queueData.selectedSlot.id);
      await loadOverview(true);
    } catch (err) {
      setRoomError(
        err instanceof DoctorApiError ? err.message : 'Could not switch OPD room for this session.',
      );
    } finally {
      setUpdatingRoom(false);
    }
  }

  async function handleUpdateOnlineBooking(enabled: boolean, reason?: string) {
    if (!selectedClinic || !queueData?.selectedSlot) return;
    setUpdatingOnlineBooking(true);
    setOnlineBookingError(null);
    try {
      const res = await doctorPortalApi.updateSessionOnlineBooking({
        clinicDoctorId: selectedClinic.clinicDoctorId,
        branchId: selectedBranchId || null,
        bookingDate: queueData.date,
        slotId: queueData.selectedSlot.id,
        enabled,
        reason: enabled ? null : reason?.trim() || null,
      });
      setBanner({ type: 'success', text: res.message });
      setStopOnlineModalOpen(false);
      setStopOnlineReason('');
      await loadQueue(queueData.selectedSlot.id);
    } catch (err) {
      const msg =
        err instanceof DoctorApiError
          ? err.message
          : 'Could not update online booking status.';
      if (!enabled) {
        setOnlineBookingError(msg);
      } else {
        setBanner({ type: 'error', text: msg });
      }
    } finally {
      setUpdatingOnlineBooking(false);
    }
  }

  async function handleSaveSchedule(e: FormEvent) {
    e.preventDefault();
    if (!selectedClinic) return;
    setSavingSchedule(true);
    setBanner(null);
    try {
      const res = await doctorPortalApi.updateSchedule(selectedClinic.clinicDoctorId, {
        branchId: selectedBranchId || null,
        avgConsultationMinutes: avgMinutes,
        slots: editableSlots.map((s) => ({
          id: s.id ?? null,
          dayOfWeek: s.dayOfWeek,
          startTime: s.startTime,
          endTime: s.endTime,
          label: s.label ?? null,
          roomId: s.roomId ?? null,
          onlineBookingEnabled: s.onlineBookingEnabled !== false,
        })),
      });
      setBanner({ type: 'success', text: res.message });
      await loadOverview(true);
    } catch (err) {
      setBanner({
        type: 'error',
        text: err instanceof DoctorApiError ? err.message : 'Could not save weekly schedule.',
      });
    } finally {
      setSavingSchedule(false);
    }
  }

  const unavailDaySlots = useMemo(() => {
    if (!unavailDate || !selectedScopeBranch) return [];
    const parsed = new Date(`${unavailDate}T00:00:00`);
    if (Number.isNaN(parsed.getTime())) return [];
    const dow = VALID_DAYS_JS[parsed.getDay()];
    return selectedScopeBranch.slots.filter((s) => s.dayOfWeek === dow);
  }, [unavailDate, selectedScopeBranch]);

  async function handleAddUnavailability(e: FormEvent) {
    e.preventDefault();
    if (!selectedClinic) return;
    setSavingUnavail(true);
    setBanner(null);
    try {
      const res = await doctorPortalApi.createUnavailability(selectedClinic.clinicDoctorId, {
        date: unavailDate,
        endDate: unavailFullDay && unavailEndDate ? unavailEndDate : null,
        isFullDay: unavailFullDay,
        slotIds: unavailFullDay ? [] : unavailSlotIds,
        reason: unavailReason.trim() || null,
        branchId: selectedBranchId || null,
      });
      setBanner({ type: 'success', text: res.message });
      setUnavailReason('');
      setUnavailEndDate('');
      setUnavailSlotIds([]);
      await loadOverview(true);
    } catch (err) {
      setBanner({
        type: 'error',
        text: err instanceof DoctorApiError ? err.message : 'Could not save unavailability.',
      });
    } finally {
      setSavingUnavail(false);
    }
  }

  async function handleDeleteUnavailability(unavailId: string) {
    if (!selectedClinic) return;
    setDeletingUnavailId(unavailId);
    setBanner(null);
    try {
      const res = await doctorPortalApi.deleteUnavailability(
        selectedClinic.clinicDoctorId,
        unavailId,
      );
      setBanner({ type: 'success', text: res.message });
      await loadOverview(true);
    } catch (err) {
      setBanner({
        type: 'error',
        text: err instanceof DoctorApiError ? err.message : 'Could not remove unavailability.',
      });
    } finally {
      setDeletingUnavailId(null);
    }
  }

  async function handleSignOut() {
    setSigningOut(true);
    try {
      await doctorAuthApi.logout();
    } catch {
      // ignore
    } finally {
      setSigningOut(false);
      setLocation('/doctor-login');
    }
  }

  if (loading) {
    return (
      <div className="grid min-h-[100dvh] place-items-center bg-[#F4F7FC]">
        <div className="flex flex-col items-center gap-3 text-sm text-[#718096]">
          <Loader2 className="h-7 w-7 animate-spin text-[#315CEB]" />
          Loading your Doctor Portal...
        </div>
      </div>
    );
  }

  if (!overview) return null;

  const navItems: Array<{
    key: SectionKey;
    label: string;
    href: string;
    icon: typeof LayoutDashboard;
    badge?: number;
  }> = [
    {
      key: 'overview',
      label: 'Clinics Overview',
      href: '/doctor-portal',
      icon: LayoutDashboard,
      badge: overview.summary.pendingInvitationCount || undefined,
    },
    {
      key: 'opd',
      label: 'Live OPD & Queue',
      href: '/doctor-portal/opd',
      icon: ListOrdered,
      badge: overview.summary.todayWaitingCount || undefined,
    },
    {
      key: 'tokens',
      label: 'Tokens & Bookings',
      href: '/doctor-portal/tokens',
      icon: Ticket,
    },
    {
      key: 'schedule',
      label: 'Schedule & Leave',
      href: '/doctor-portal/schedule',
      icon: Calendar,
    },
    {
      key: 'patients',
      label: 'Patients',
      href: '/doctor-portal/patients',
      icon: Users,
      badge: overview.summary.totalUniquePatients || undefined,
    },
    {
      key: 'analytics',
      label: 'Analytics',
      href: '/doctor-portal/analytics',
      icon: BarChart3,
    },
    {
      key: 'feedback',
      label: 'Feedback',
      href: '/doctor-portal/feedback',
      icon: MessageSquareHeart,
    },
    {
      key: 'profile',
      label: 'Profile',
      href: '/doctor-portal/profile',
      icon: User,
    },
    {
      key: 'settings',
      label: 'Email Preferences',
      href: '/doctor-portal/settings',
      icon: Settings,
    },
    {
      key: 'change-password',
      label: 'Change Password',
      href: '/doctor-portal/change-password',
      icon: KeyRound,
    },
  ];

  const realBranches = selectedClinic ? selectedClinic.branches.filter((b) => b.branchId) : [];

  return (
    <div className="min-h-[100dvh] overflow-x-clip bg-[#F4F7FC] text-[#172B4D]">
      {/* Top Header */}
      <header className="sticky top-0 z-30 border-b border-[#DCE6F7] bg-white/95 backdrop-blur-md">
        <div className="mx-auto flex max-w-7xl flex-wrap items-center justify-between gap-x-3 gap-y-2 px-4 py-2.5 sm:h-16 sm:flex-nowrap sm:gap-4 sm:px-6 sm:py-0">
          <div className="order-1 flex shrink-0 items-center gap-2.5 sm:gap-3">
            <Link href="/doctor-portal" className="flex shrink-0 items-center gap-2">
              <DigiQLogo imgClassName="h-7 sm:h-9" />
            </Link>
            <span className="hidden h-5 w-px bg-[#DCE6F7] sm:inline-block" />
          </div>

          <div className="order-2 flex shrink-0 items-center gap-1.5 sm:order-3 sm:gap-2">
            <Button
              type="button"
              variant="outline"
              size="sm"
              disabled={refreshing}
              onClick={() => {
                loadOverview(true);
                if (activeSection === 'opd') loadQueue(selectedSlotId || null);
                if (activeSection === 'tokens') setTokensRefreshSignal((n) => n + 1);
                if (activeSection === 'patients') loadPatients();
                if (activeSection === 'analytics') setAnalyticsRefreshSignal((n) => n + 1);
                if (activeSection === 'feedback') setFeedbackRefreshSignal((n) => n + 1);
              }}
              aria-label="Refresh"
              className="h-8 w-8 rounded-xl border-[#DCE6F7] p-0 text-xs font-semibold text-[#172B4D] sm:h-9 sm:w-auto sm:px-3"
              data-testid="button-doctor-refresh"
            >
              <RefreshCw className={`h-3.5 w-3.5 sm:mr-1.5 ${refreshing ? 'animate-spin' : ''}`} />
              <span className="hidden sm:inline">Refresh</span>
            </Button>
            <Button
              type="button"
              variant="outline"
              size="sm"
              disabled={signingOut}
              onClick={handleSignOut}
              className="h-8 rounded-xl border-rose-200 px-2.5 text-xs font-semibold text-rose-700 hover:bg-rose-50 sm:h-9 sm:px-3"
              data-testid="button-doctor-logout"
            >
              {signingOut ? (
                <Loader2 className="mr-1.5 h-3.5 w-3.5 animate-spin" />
              ) : (
                <LogOut className="mr-1.5 h-3.5 w-3.5" />
              )}
              Sign Out
            </Button>
          </div>

          {/* Signed-in doctor identity (compact row on mobile, inline on sm+) */}
          <div className="order-3 flex w-full min-w-0 items-center justify-between gap-2 border-t border-[#EEF2FA] pt-2 sm:order-2 sm:mr-auto sm:w-auto sm:flex-1 sm:flex-col sm:items-start sm:justify-center sm:gap-0 sm:border-t-0 sm:pt-0">
            <div className="flex min-w-0 items-center gap-1.5 text-xs font-bold text-[#172B4D] sm:text-sm">
              <Stethoscope className="h-3.5 w-3.5 shrink-0 text-[#315CEB] sm:h-4 sm:w-4" />
              <span className="truncate" data-testid="text-doctor-portal-name">{formatDoctorName(overview.doctor)}</span>
            </div>
            <div className="shrink-0 font-mono text-[11px] text-[#718096]">{overview.doctor.phone}</div>
          </div>
        </div>

        {/* Navigation Bar */}
        <nav
          aria-label="Doctor portal navigation"
          className="relative border-t border-[#EEF2FA] bg-[#F8FAFE]"
        >
          <div
            ref={navContainerRef}
            className="mx-auto flex max-w-7xl snap-x items-center gap-1 overflow-x-auto px-4 py-2 pr-8 [scrollbar-width:none] sm:px-6 sm:pr-6 [&::-webkit-scrollbar]:hidden"
          >
            {navItems.map((item) => {
              const Icon = item.icon;
              const active = activeSection === item.key;
              return (
                <Link
                  key={item.key}
                  href={item.href}
                  data-active={active ? 'true' : 'false'}
                  data-testid={`nav-doctor-${item.key}`}
                  className={`inline-flex min-h-[36px] shrink-0 snap-start items-center gap-1.5 whitespace-nowrap rounded-xl px-3 py-2 text-xs font-semibold transition-all sm:gap-2 sm:px-3.5 ${
                    active
                      ? 'bg-[#172C83] text-white shadow-sm'
                      : 'text-[#4A5975] hover:bg-white hover:text-[#172C83]'
                  }`}
                >
                  <Icon className="h-3.5 w-3.5 shrink-0" />
                  <span>{item.label}</span>
                  {item.badge !== undefined && item.badge > 0 && (
                    <span
                      className={`rounded-full px-1.5 py-0.5 text-[10px] font-bold ${
                        active ? 'bg-white/20 text-white' : 'bg-[#EAF3FF] text-[#172C83]'
                      }`}
                    >
                      {item.badge}
                    </span>
                  )}
                </Link>
              );
            })}
          </div>
          <div
            aria-hidden="true"
            className="pointer-events-none absolute inset-y-0 right-0 w-8 bg-gradient-to-l from-[#F8FAFE] to-transparent lg:hidden"
          />
        </nav>
      </header>

      <main className="mx-auto max-w-7xl space-y-5 px-4 py-5 sm:space-y-6 sm:px-6 sm:py-6">
        {banner && (
          <div
            className={`flex items-start justify-between gap-3 rounded-xl border px-4 py-3 text-xs font-semibold ${
              banner.type === 'success'
                ? 'border-emerald-200 bg-emerald-50 text-emerald-800'
                : 'border-rose-200 bg-rose-50 text-rose-800'
            }`}
            data-testid="banner-doctor-portal"
          >
            <div className="flex min-w-0 items-start gap-2">
              {banner.type === 'success' ? (
                <CheckCircle2 className="mt-0.5 h-4 w-4 shrink-0 text-emerald-600" />
              ) : (
                <AlertCircle className="mt-0.5 h-4 w-4 shrink-0 text-rose-600" />
              )}
              <span className="break-words">{banner.text}</span>
            </div>
            <button
              type="button"
              onClick={() => setBanner(null)}
              aria-label="Dismiss message"
              className="shrink-0 opacity-70 hover:opacity-100"
            >
              <X className="h-4 w-4" />
            </button>
          </div>
        )}

        {/* -------------------- OVERVIEW SECTION -------------------- */}
        {activeSection === 'overview' && (
          <div className="space-y-6">
            <div className="grid gap-4 sm:grid-cols-2 lg:grid-cols-4">
              <StatCard
                label="Accepted Clinics"
                value={overview.summary.acceptedClinicCount}
                icon={<Building2 className="h-5 w-5" />}
                accent="linear-gradient(135deg, #172C83 0%, #315CEB 100%)"
                testId="stat-doctor-accepted-clinics"
              />
              <StatCard
                label="Pending Invitations"
                value={overview.summary.pendingInvitationCount}
                icon={<MailCheck className="h-5 w-5" />}
                accent="linear-gradient(135deg, #D97706 0%, #F59E0B 100%)"
                testId="stat-doctor-pending-invites"
              />
              <StatCard
                label="Waiting Today"
                value={overview.summary.todayWaitingCount}
                icon={<Clock className="h-5 w-5" />}
                accent="linear-gradient(135deg, #087DE5 0%, #12BFD0 100%)"
                testId="stat-doctor-waiting-today"
              />
              <StatCard
                label="Completed Today"
                value={overview.summary.todayCompletedCount}
                icon={<CheckCircle2 className="h-5 w-5" />}
                accent="linear-gradient(135deg, #059669 0%, #10B981 100%)"
                testId="stat-doctor-completed-today"
              />
            </div>

            {/* Pending Invitations */}
            {overview.pendingInvitations.length > 0 && (
              <Panel
                title="Pending Clinic Invitations"
                subtitle="Accept an invitation to manage slots, unavailabilities, and live OPD for that clinic"
                bodyClass="p-4 sm:p-5"
              >
                <div className="grid gap-3 md:grid-cols-2" data-testid="list-pending-invitations">
                  {overview.pendingInvitations.map((inv) => (
                    <div
                      key={inv.clinicDoctorId}
                      data-testid={`card-pending-invite-${inv.clinicDoctorId}`}
                      className="flex min-w-0 flex-col justify-between gap-4 rounded-2xl border border-amber-200 bg-amber-50/40 p-4"
                    >
                      <div className="min-w-0 space-y-1.5">
                        <div className="flex flex-wrap items-start justify-between gap-2">
                          <div className="min-w-0 flex-1">
                            <div className="break-words text-sm font-bold text-[#172B4D]">
                              {inv.clinicName}
                            </div>
                            <div className="break-words text-xs text-[#526B94]">
                              {inv.specialization}
                              {inv.clinicCity ? ` · ${inv.clinicCity}` : ''}
                            </div>
                          </div>
                          <StatusPill tone="warning">Pending Acceptance</StatusPill>
                        </div>
                        <div className="flex flex-wrap items-center gap-x-3 gap-y-1 text-[11.5px] text-[#4A5975]">
                          <span className="shrink-0">
                            {inv.slotCount} configured slot{inv.slotCount === 1 ? '' : 's'}
                          </span>
                          {inv.branchNames.length > 0 && (
                            <span className="min-w-0 break-words">
                              Branches: {inv.branchNames.join(', ')}
                            </span>
                          )}
                        </div>
                      </div>
                      <div className="flex flex-wrap items-center gap-2">
                        <Button
                          type="button"
                          size="sm"
                          disabled={respondingInviteId === inv.clinicDoctorId}
                          onClick={() => handleRespondInvitation(inv.clinicDoctorId, 'accept')}
                          className="h-9 min-w-[140px] flex-1 rounded-xl bg-emerald-600 text-xs font-semibold text-white hover:bg-emerald-700"
                          data-testid={`button-accept-invite-${inv.clinicDoctorId}`}
                        >
                          {respondingInviteId === inv.clinicDoctorId ? (
                            <Loader2 className="mr-1.5 h-3.5 w-3.5 animate-spin" />
                          ) : (
                            <Check className="mr-1.5 h-3.5 w-3.5" />
                          )}
                          Accept Invitation
                        </Button>
                        <Button
                          type="button"
                          size="sm"
                          variant="outline"
                          disabled={respondingInviteId === inv.clinicDoctorId}
                          onClick={() => handleRespondInvitation(inv.clinicDoctorId, 'decline')}
                          className="h-9 flex-1 rounded-xl border-rose-200 text-xs font-semibold text-rose-700 hover:bg-rose-50 sm:flex-none"
                          data-testid={`button-decline-invite-${inv.clinicDoctorId}`}
                        >
                          <XCircle className="mr-1.5 h-3.5 w-3.5" />
                          Decline
                        </Button>
                      </div>
                    </div>
                  ))}
                </div>
              </Panel>
            )}

            {/* Registered Clinics */}
            <Panel
              title="My Registered Clinics"
              subtitle="Live OPD numbers, weekly slots, and quick access across every clinic you belong to"
              bodyClass={overview.clinics.length > 0 ? 'p-4 sm:p-5' : undefined}
            >
              {overview.clinics.length === 0 ? (
                <EmptyState
                  icon={<Building2 className="h-5 w-5" />}
                  title="No accepted clinics yet"
                  description="Accept a pending clinic invitation above or ask your clinic administrator to add your mobile number."
                />
              ) : (
                <div className="grid gap-4 lg:grid-cols-2" data-testid="list-doctor-clinics">
                  {overview.clinics.map((c) => (
                    <div
                      key={c.clinicDoctorId}
                      data-testid={`card-doctor-clinic-${c.clinicDoctorId}`}
                      className="flex min-w-0 flex-col justify-between gap-4 rounded-2xl border border-[#DCE6F7] bg-white p-4 shadow-xs transition-all hover:border-[#315CEB]/40 sm:p-5"
                    >
                      <div className="min-w-0 space-y-3">
                        <div className="flex flex-wrap items-start justify-between gap-2.5 sm:gap-3">
                          <div className="min-w-0 flex-1">
                            <div className="flex flex-wrap items-center gap-2">
                              <h3 className="break-words text-base font-bold text-[#172B4D]">
                                {c.clinicName}
                              </h3>
                              <StatusPill tone={opdStatusTone(c.liveOpd.opdStatus)}>
                                OPD {c.liveOpd.opdStatus}
                              </StatusPill>
                            </div>
                            <div className="mt-0.5 flex flex-wrap items-center gap-x-2 gap-y-0.5 text-xs text-[#718096]">
                              <span className="break-words">{c.specialization}</span>
                              {c.clinicCity && (
                                <span className="inline-flex items-center gap-1">
                                  <MapPin className="h-3 w-3 shrink-0" />
                                  {c.clinicCity}
                                </span>
                              )}
                              <span>· {c.slots.length} weekly slots</span>
                            </div>
                          </div>
                          <span className="max-w-full break-words rounded-lg bg-[#F0F6FF] px-2.5 py-1 text-[11px] font-semibold text-[#172C83]">
                            {c.todayAvailability.label}
                          </span>
                        </div>

                        {/* Live OPD Metrics */}
                        <div className="grid grid-cols-3 gap-2 rounded-xl border border-[#E6ECF7] bg-[#F8FAFE] p-2.5 text-center sm:gap-2.5 sm:p-3">
                          <div className="min-w-0">
                            <div className="text-[10px] font-bold uppercase tracking-wider text-[#718096] sm:text-[10.5px]">
                              Current Token
                            </div>
                            <div className="mt-0.5 break-all font-mono text-sm font-extrabold text-[#172C83] sm:text-base">
                              {c.liveOpd.currentTokenCode || '—'}
                            </div>
                          </div>
                          <div className="min-w-0">
                            <div className="text-[10px] font-bold uppercase tracking-wider text-[#718096] sm:text-[10.5px]">
                              Waiting
                            </div>
                            <div className="mt-0.5 text-sm font-extrabold text-[#087DE5] sm:text-base">
                              {c.liveOpd.waitingCount}
                            </div>
                          </div>
                          <div className="min-w-0">
                            <div className="text-[10px] font-bold uppercase tracking-wider text-[#718096] sm:text-[10.5px]">
                              Completed
                            </div>
                            <div className="mt-0.5 text-sm font-extrabold text-emerald-700 sm:text-base">
                              {c.liveOpd.completedCount}
                            </div>
                          </div>
                        </div>

                        {/* Group Branches Summary */}
                        {c.clinicType === 'group' && c.branches.some((b) => b.branchId) && (
                          <div className="flex flex-wrap gap-1.5">
                            {c.branches.map((b) => (
                              <span
                                key={b.branchId || b.branchName}
                                className="inline-flex max-w-full items-center gap-1 rounded-lg border border-[#DCE6F7] bg-white px-2.5 py-1 text-[11px] font-medium text-[#4A5975]"
                              >
                                <MapPin className="h-3 w-3 shrink-0 text-[#315CEB]" />
                                <strong className="truncate text-[#172B4D]">{b.branchName}</strong>
                                <span className="shrink-0">({b.slots.length} slots)</span>
                              </span>
                            ))}
                          </div>
                        )}
                      </div>

                      <div className="flex flex-wrap items-center gap-2 border-t border-[#EEF2FA] pt-3">
                        <Button
                          type="button"
                          size="sm"
                          onClick={() => {
                            setSelectedClinicDocId(c.clinicDoctorId);
                            setLocation('/doctor-portal/opd');
                          }}
                          className="h-9 min-w-[130px] flex-1 rounded-xl bg-[#172C83] text-xs font-semibold text-white hover:bg-[#10235D]"
                          data-testid={`button-open-opd-${c.clinicDoctorId}`}
                        >
                          <Activity className="mr-1.5 h-3.5 w-3.5" />
                          Open Live OPD
                        </Button>
                        <Button
                          type="button"
                          size="sm"
                          variant="outline"
                          onClick={() => {
                            setSelectedClinicDocId(c.clinicDoctorId);
                            setLocation('/doctor-portal/schedule');
                          }}
                          className="h-9 min-w-[130px] flex-1 rounded-xl border-[#DCE6F7] text-xs font-semibold text-[#172C83]"
                          data-testid={`button-open-schedule-${c.clinicDoctorId}`}
                        >
                          <Calendar className="mr-1.5 h-3.5 w-3.5" />
                          Slots & Leave
                        </Button>
                      </div>
                    </div>
                  ))}
                </div>
              )}
            </Panel>
          </div>
        )}

        {/* -------------------- LIVE OPD & QUEUE SECTION -------------------- */}
        {activeSection === 'opd' && (
          <div className="space-y-5">
            {overview.clinics.length === 0 ? (
              <Panel title="Live OPD & Queue">
                <EmptyState
                  icon={<ListOrdered className="h-5 w-5" />}
                  title="No accepted clinics"
                  description="Accept a clinic invitation from the Clinics Overview tab to run live OPD queues."
                />
              </Panel>
            ) : (
              <>
                {/* Switcher bar */}
                <Panel
                  title="OPD Session Switcher"
                  subtitle="Select clinic, date, and slot to manage your live token queue"
                  bodyClass="p-4 sm:p-5"
                  actions={
                    <div className="flex flex-wrap items-center gap-2">
                      <Button
                        type="button"
                        size="sm"
                        onClick={() =>
                          openDoctorBookingModal({
                            mode: 'manual',
                            clinicDoctorId: selectedClinic?.clinicDoctorId ?? null,
                            branchId: selectedBranchId || null,
                            date: opdDate,
                            slotId: selectedSlotId || null,
                          })
                        }
                        className="h-9 rounded-xl bg-[#172C83] px-3 text-xs font-semibold text-white hover:bg-[#10235D]"
                        data-testid="button-doctor-open-book-token"
                      >
                        <CalendarPlus className="mr-1.5 h-3.5 w-3.5" />
                        Book Follow-Up / Token
                      </Button>
                      {tvDisplayUrls && (
                        <>
                          <Button
                            type="button"
                            variant="outline"
                            size="sm"
                            onClick={handleCopyTvLink}
                            className="h-9 rounded-xl border-[#DCE6F7] bg-white/85 text-xs font-semibold text-[#172C83] hover:bg-white"
                            data-testid="button-doctor-copy-tv-link"
                          >
                            <Copy className="mr-1.5 h-3.5 w-3.5" />
                            Copy TV Link
                          </Button>
                          <a
                            href={tvDisplayUrls.relativeHref}
                            target="_blank"
                            rel="noreferrer"
                            className="inline-flex h-9 items-center gap-1.5 rounded-xl border border-[#BFEAEF] bg-[#E8FAFC] px-3 text-xs font-bold text-[#0A7D8C] transition-colors hover:bg-[#D8F5F8]"
                            data-testid="link-doctor-waiting-room-display"
                          >
                            <Tv className="h-3.5 w-3.5" />
                            Waiting Room Display
                            <ExternalLink className="h-3 w-3 opacity-80" />
                          </a>
                        </>
                      )}
                    </div>
                  }
                >
                  <div className="grid gap-3 sm:grid-cols-2 lg:grid-cols-4">
                    <div className="min-w-0 space-y-1">
                      <Label className="text-xs font-semibold text-[#455E87]">Clinic</Label>
                      <Select
                        value={selectedClinic?.clinicDoctorId || ''}
                        onValueChange={(v) => {
                          setSelectedClinicDocId(v);
                          setSelectedSlotId('');
                        }}
                      >
                        <SelectTrigger className="h-10 w-full min-w-0 rounded-xl" data-testid="select-opd-clinic">
                          <SelectValue placeholder="Select clinic" />
                        </SelectTrigger>
                        <SelectContent>
                          {overview.clinics.map((c) => (
                            <SelectItem key={c.clinicDoctorId} value={c.clinicDoctorId}>
                              {c.clinicName}
                            </SelectItem>
                          ))}
                        </SelectContent>
                      </Select>
                    </div>

                    {realBranches.length > 0 && (
                      <div className="min-w-0 space-y-1">
                        <Label className="text-xs font-semibold text-[#455E87]">Branch</Label>
                        <Select
                          value={selectedBranchId}
                          onValueChange={(v) => {
                            setSelectedBranchId(v);
                            setSelectedSlotId('');
                          }}
                        >
                          <SelectTrigger className="h-10 w-full min-w-0 rounded-xl">
                            <SelectValue placeholder="Select branch" />
                          </SelectTrigger>
                          <SelectContent>
                            {realBranches.map((b) => (
                              <SelectItem key={b.branchId!} value={b.branchId!}>
                                {b.branchName}
                              </SelectItem>
                            ))}
                          </SelectContent>
                        </Select>
                      </div>
                    )}

                    <div className="min-w-0 space-y-1">
                      <Label className="text-xs font-semibold text-[#455E87]">OPD Date</Label>
                      <Input
                        type="date"
                        value={opdDate}
                        onChange={(e) => {
                          setOpdDate(e.target.value);
                          setSelectedSlotId('');
                        }}
                        className="h-10 w-full min-w-0 rounded-xl"
                        data-testid="input-opd-date"
                      />
                    </div>

                    <div className="min-w-0 space-y-1">
                      <Label className="text-xs font-semibold text-[#455E87]">Consultation Slot</Label>
                      <Select
                        value={selectedSlotId}
                        onValueChange={(v) => {
                          setSelectedSlotId(v);
                          loadQueue(v);
                        }}
                        disabled={!queueData || queueData.availableSlots.length === 0}
                      >
                        <SelectTrigger className="h-10 w-full min-w-0 rounded-xl" data-testid="select-opd-slot">
                          <SelectValue placeholder="No slots on this day" />
                        </SelectTrigger>
                        <SelectContent>
                          {(queueData?.availableSlots || []).map((s) => (
                            <SelectItem key={s.id} value={s.id}>
                              {s.startTime}–{s.endTime} {s.label ? `(${s.label})` : ''} · {s.bookedCount} booked
                            </SelectItem>
                          ))}
                        </SelectContent>
                      </Select>
                    </div>
                  </div>
                </Panel>

                {loadingQueue ? (
                  <div className="flex items-center justify-center py-12 text-xs text-[#718096]">
                    <Loader2 className="mr-2 h-5 w-5 animate-spin text-[#315CEB]" />
                    Loading slot queue...
                  </div>
                ) : !queueData || !queueData.selectedSlot ? (
                  <Panel title="No OPD Slot Scheduled">
                    <EmptyState
                      icon={<Calendar className="h-5 w-5" />}
                      title="No slots configured for this day"
                      description="Pick another date or add consultation slots for this weekday in the Schedule & Leave tab."
                    />
                  </Panel>
                ) : (
                  <>
                    {/* OPD Session Controls */}
                    {(() => {
                      const todayIsoIst = getTodayIsoIst();
                      const isFutureOpdDate = Boolean(
                        (queueData.date || opdDate) && (queueData.date || opdDate) > todayIsoIst,
                      );
                      const futureDateTooltip =
                        'Live queue actions are only available on the OPD date';
                      const isOpdStarted = Boolean(
                        queueData.session.isStarted ||
                          queueData.session.startedAt ||
                          (queueData.capacity.inConsultationCount ?? 0) > 0 ||
                          (queueData.capacity.completedCount ?? 0) > 0,
                      );
                      const canStartOpdNow = queueData.session.canStartNow ?? true;
                      const earliestStartTimeDisplay =
                        queueData.session.earliestStartTimeDisplay ?? null;
                      const earlyStartBufferMinutes =
                        queueData.session.earlyStartBufferMinutes ?? 30;
                      const isEarlyStartBlocked =
                        !isFutureOpdDate && !isOpdStarted && !canStartOpdNow;
                      const { tooltip: earlyStartTooltip, helperText: earlyStartHelperText } =
                        formatEarlyQueueStartCopy(
                          earliestStartTimeDisplay,
                          earlyStartBufferMinutes,
                        );
                      const isSessionActive =
                        queueData.session.status === 'active' && isOpdStarted;
                      const earliestArrivedToken =
                        queueData.tokens
                          .filter((tok) => tok.status === 'checked_in')
                          .sort(
                            (a, b) =>
                              a.queuePosition - b.queuePosition || a.tokenNumber - b.tokenNumber,
                          )[0] ?? null;
                      const finishedTokensCount = queueData.tokens.filter((tok) =>
                        isFinishedQueueTokenStatus(tok.status),
                      ).length;
                      const visibleQueueTokens = hideFinishedTokens
                        ? queueData.tokens.filter((tok) => !isFinishedQueueTokenStatus(tok.status))
                        : queueData.tokens;
                      const inactiveSessionTooltip =
                        queueData.session.status === 'paused'
                          ? 'Queue is paused — resume the queue before progressing tokens'
                          : queueData.session.status === 'stopped'
                            ? 'Queue is stopped — resume the queue before progressing tokens'
                            : queueData.session.status === 'ended'
                              ? 'Queue has ended — live progression actions are disabled'
                              : 'Start the queue first before progressing tokens';
                      return (
                        <>
                          {isFutureOpdDate && (
                            <div
                              className="flex items-start gap-2.5 rounded-2xl border border-amber-200 bg-amber-50 px-4 py-3 text-xs font-medium text-amber-900"
                              data-testid="doctor-future-date-notice"
                            >
                              <AlertCircle className="mt-0.5 h-4 w-4 shrink-0 text-amber-600" />
                              <div>
                                <span className="font-bold">Scheduled future OPD date ({queueData.date}).</span>{' '}
                                Live queue actions and OPD session controls are only available on the OPD date. You can still view scheduled tokens or cancel bookings.
                              </div>
                            </div>
                          )}

                          <div className="space-y-3 rounded-2xl border border-[#DCE6F7] bg-white p-4">
                            <div className="flex flex-col gap-3 lg:flex-row lg:items-center lg:justify-between">
                              <div className="flex min-w-0 flex-wrap items-center gap-2.5 sm:gap-3">
                                {(() => {
                                  const isStarted = Boolean(
                                    queueData.session.isStarted ||
                                      queueData.session.startedAt ||
                                      (queueData.capacity.inConsultationCount ?? 0) > 0 ||
                                      (queueData.capacity.completedCount ?? 0) > 0,
                                  );
                                  const isNotStarted =
                                    queueData.session.status === 'active' && !isStarted;
                                  const lateMins = queueData.session.lateStartMinutes ?? 0;
                                  return (
                                    <>
                                      <StatusPill
                                        tone={
                                          isNotStarted
                                            ? 'info'
                                            : opdStatusTone(queueData.session.status)
                                        }
                                        testId="pill-doctor-opd-status"
                                      >
                                        {queueSessionStatusLabel(queueData.session.status, isNotStarted)}
                                      </StatusPill>
                                      <span className="text-xs font-semibold text-[#172B4D]">
                                        {queueData.selectedSlot.startTime} – {queueData.selectedSlot.endTime}
                                        {queueData.selectedSlot.label ? ` (${queueData.selectedSlot.label})` : ''}
                                      </span>
                                      {isStarted && queueData.session.startedAtDisplay && (
                                        <span
                                          className="rounded-full bg-emerald-50 px-2 py-0.5 text-[11px] font-semibold text-emerald-800 border border-emerald-200"
                                          data-testid="badge-doctor-opd-started-at"
                                        >
                                          Started at {queueData.session.startedAtDisplay}
                                        </span>
                                      )}
                                      {isStarted && lateMins > 0 && (
                                        <span
                                          className="rounded-full bg-amber-50 px-2 py-0.5 text-[11px] font-semibold text-amber-900 border border-amber-200"
                                          data-testid="badge-doctor-opd-late-start"
                                        >
                                          Started {lateMins} min late
                                        </span>
                                      )}
                                    </>
                                  );
                                })()}
                                {queueData.session.statusReason && (
                                  <span className="min-w-0 break-words text-xs text-[#718096]">
                                    Reason: {queueData.session.statusReason}
                                  </span>
                                )}
                                {queueData.session.onlineBookingEnabled === false && (
                                  <span
                                    className="inline-flex items-center gap-1 rounded-full border border-amber-300 bg-amber-50 px-2 py-0.5 text-[11px] font-bold text-amber-900"
                                    data-testid="badge-doctor-online-booking-closed"
                                  >
                                    <Ban className="h-3 w-3 shrink-0" />
                                    Online Booking Closed
                                    {queueData.session.onlineBookingClosedReason
                                      ? ` · ${queueData.session.onlineBookingClosedReason}`
                                      : queueData.session.onlineBookingOverride === null &&
                                          queueData.session.onlineBookingWeeklyDefault === false
                                        ? ' (Weekly Default)'
                                        : ''}
                                  </span>
                                )}
                              </div>

                              <div className="flex flex-col gap-2 sm:flex-row sm:flex-wrap sm:items-center">
                                {/* Live OPD Room Switcher */}
                                <div className="flex w-full min-w-0 flex-wrap items-center gap-2 sm:w-auto sm:gap-1.5">
                                  <span className="inline-flex shrink-0 items-center gap-1 text-[11px] font-semibold text-[#4A5975]">
                                    {updatingRoom ? (
                                      <Loader2 className="h-3.5 w-3.5 animate-spin text-[#315CEB]" />
                                    ) : (
                                      <DoorOpen className="h-3.5 w-3.5 text-[#315CEB]" />
                                    )}
                                    Room
                                  </span>
                                  {queueData.session.status === 'ended' ? (
                                    <span
                                      className="inline-flex h-8 min-w-0 items-center truncate rounded-lg border border-[#DCE6F7] bg-[#F7FAFF] px-2.5 text-xs font-semibold text-[#172B4D]"
                                      data-testid="text-doctor-session-room-readonly"
                                    >
                                      {queueData.session.roomName
                                        ? `${queueData.session.roomName}${queueData.session.roomCode ? ` (${queueData.session.roomCode})` : ''}`
                                        : 'Unassigned'}
                                    </span>
                                  ) : (
                                    <>
                                      <Select
                                        value={queueData.session.roomId ?? '__none__'}
                                        onValueChange={handleSessionRoomChange}
                                        disabled={updatingRoom}
                                      >
                                        <SelectTrigger
                                          className="h-9 min-w-0 flex-1 rounded-lg border-[#DCE6F7] bg-[#F8FAFE] text-xs font-semibold text-[#172B4D] sm:h-8 sm:w-[210px] sm:flex-none"
                                          data-testid="select-doctor-session-room"
                                        >
                                          <SelectValue placeholder="Assign OPD room" />
                                        </SelectTrigger>
                                        <SelectContent>
                                          <SelectItem value="__none__">Unassigned (Clear room)</SelectItem>
                                          {queueData.session.roomId &&
                                            !(queueData.availableRooms ?? []).some(
                                              (r) => r.id === queueData.session.roomId,
                                            ) && (
                                              <SelectItem value={queueData.session.roomId}>
                                                {queueData.session.roomName || 'Current room'}
                                                {queueData.session.roomCode
                                                  ? ` (${queueData.session.roomCode})`
                                                  : ''}
                                              </SelectItem>
                                            )}
                                          {(queueData.availableRooms ?? []).map((room) => (
                                            <SelectItem key={room.id} value={room.id}>
                                              {room.roomName}
                                              {room.roomCode ? ` (${room.roomCode})` : ''}
                                              {room.floorOrWing ? ` · ${room.floorOrWing}` : ''}
                                            </SelectItem>
                                          ))}
                                        </SelectContent>
                                      </Select>
                                      <label
                                        className="inline-flex h-9 shrink-0 cursor-pointer select-none items-center gap-1.5 rounded-lg border border-[#DCE6F7] bg-[#F8FAFE] px-2.5 text-[11px] font-semibold text-[#172B4D] transition-colors hover:bg-white sm:h-8"
                                        title="Send an immediate SMS/email alert to waiting patients when switching OPD rooms"
                                      >
                                        <Checkbox
                                          checked={notifyOnRoomSwitch}
                                          onCheckedChange={(checked) =>
                                            setNotifyOnRoomSwitch(Boolean(checked))
                                          }
                                          disabled={updatingRoom}
                                          data-testid="checkbox-doctor-notify-room-switch"
                                        />
                                        <span className="whitespace-nowrap">
                                          Notify waiting
                                          {queueData.capacity.waitingCount > 0
                                            ? ` (${queueData.capacity.waitingCount})`
                                            : ''}
                                        </span>
                                      </label>
                                    </>
                                  )}
                                </div>

                                <div className="flex flex-wrap items-start gap-2">
                                  {queueData.date >= getTodayIsoIst() && (
                                    queueData.session.onlineBookingEnabled === false ? (
                                      <Button
                                        type="button"
                                        size="sm"
                                        disabled={updatingOnlineBooking}
                                        onClick={() => handleUpdateOnlineBooking(true)}
                                        className="h-8 rounded-lg bg-emerald-600 px-2.5 text-xs font-semibold text-white hover:bg-emerald-700"
                                        data-testid="button-doctor-reopen-online-booking"
                                      >
                                        {updatingOnlineBooking ? (
                                          <Loader2 className="mr-1 h-3.5 w-3.5 animate-spin" />
                                        ) : (
                                          <Globe className="mr-1 h-3.5 w-3.5" />
                                        )}
                                        Reopen Online Booking
                                      </Button>
                                    ) : (
                                      <Button
                                        type="button"
                                        size="sm"
                                        variant="outline"
                                        disabled={updatingOnlineBooking}
                                        onClick={() => {
                                          setStopOnlineReason('');
                                          setOnlineBookingError(null);
                                          setStopOnlineModalOpen(true);
                                        }}
                                        className="h-8 rounded-lg border-amber-300 px-2.5 text-xs font-semibold text-amber-800 hover:bg-amber-50"
                                        data-testid="button-doctor-stop-online-booking"
                                      >
                                        <Ban className="mr-1 h-3.5 w-3.5" />
                                        Stop Online Booking
                                      </Button>
                                    )
                                  )}
                                  {queueData.session.status === 'active' &&
                                    !isOpdStarted && (
                                      <div
                                        className="flex flex-col items-start"
                                        title={
                                          isFutureOpdDate
                                            ? futureDateTooltip
                                            : isEarlyStartBlocked
                                              ? earlyStartTooltip
                                              : undefined
                                        }
                                      >
                                        <Button
                                          type="button"
                                          size="sm"
                                          disabled={
                                            updatingSession ||
                                            isFutureOpdDate ||
                                            isEarlyStartBlocked
                                          }
                                          title={
                                            isFutureOpdDate
                                              ? futureDateTooltip
                                              : isEarlyStartBlocked
                                                ? earlyStartTooltip
                                                : undefined
                                          }
                                          onClick={() => handleSessionStatusAction('start')}
                                          className="h-9 rounded-lg bg-emerald-600 text-xs font-semibold text-white hover:bg-emerald-700 sm:h-8"
                                          data-testid="button-opd-start"
                                        >
                                          <PlayCircle className="mr-1.5 h-3.5 w-3.5" />
                                          Start Queue
                                        </Button>
                                        {isEarlyStartBlocked && (
                                          <span
                                            className="mt-1 text-[11px] font-medium text-[#64748B]"
                                            data-testid="text-doctor-opd-start-available-from"
                                          >
                                            {earlyStartHelperText}
                                          </span>
                                        )}
                                      </div>
                                    )}
                                  {queueData.session.status === 'active' && (
                                    <Button
                                      type="button"
                                      size="sm"
                                      variant="outline"
                                      disabled={updatingSession || isFutureOpdDate}
                                      title={isFutureOpdDate ? futureDateTooltip : undefined}
                                      onClick={() =>
                                        openDoctorSessionDialog({
                                          action: 'pause',
                                          title: 'Pause Slot Queue',
                                          description:
                                            'Temporarily pause this queue. The reason will be visible to clinic staff and patients viewing their token.',
                                        })
                                      }
                                      className="h-9 rounded-lg border-amber-200 bg-amber-50 text-xs font-semibold text-amber-800 hover:bg-amber-100 sm:h-8"
                                      data-testid="button-opd-pause"
                                    >
                                      <PauseCircle className="mr-1.5 h-3.5 w-3.5" />
                                      Pause Queue
                                    </Button>
                                  )}
                                  {(queueData.session.status === 'paused' ||
                                    queueData.session.status === 'stopped') && (
                                    <div
                                      className="flex flex-col items-start"
                                      title={
                                        isFutureOpdDate
                                          ? futureDateTooltip
                                          : isEarlyStartBlocked
                                            ? earlyStartTooltip
                                            : undefined
                                      }
                                    >
                                      <Button
                                        type="button"
                                        size="sm"
                                        disabled={
                                          updatingSession ||
                                          isFutureOpdDate ||
                                          isEarlyStartBlocked
                                        }
                                        title={
                                          isFutureOpdDate
                                            ? futureDateTooltip
                                            : isEarlyStartBlocked
                                              ? earlyStartTooltip
                                              : undefined
                                        }
                                        onClick={() => handleSessionStatusAction('resume')}
                                        className="h-9 rounded-lg bg-emerald-600 text-xs font-semibold text-white hover:bg-emerald-700 sm:h-8"
                                        data-testid="button-opd-resume"
                                      >
                                        <PlayCircle className="mr-1.5 h-3.5 w-3.5" />
                                        Resume Queue
                                      </Button>
                                      {isEarlyStartBlocked && (
                                        <span
                                          className="mt-1 text-[11px] font-medium text-[#64748B]"
                                          data-testid="text-doctor-opd-resume-available-from"
                                        >
                                          {earlyStartHelperText}
                                        </span>
                                      )}
                                    </div>
                                  )}
                                  {queueData.session.status !== 'stopped' &&
                                    queueData.session.status !== 'ended' && (
                                      <Button
                                        type="button"
                                        size="sm"
                                        variant="outline"
                                        disabled={updatingSession || isFutureOpdDate}
                                        title={isFutureOpdDate ? futureDateTooltip : undefined}
                                        onClick={() =>
                                          openDoctorSessionDialog({
                                            action: 'stop',
                                            title: 'Stop Slot Queue',
                                            description:
                                              'Stopping the queue immediately blocks new public QR bookings for this slot and shows the reason to patients.',
                                          })
                                        }
                                        className="h-9 rounded-lg border-rose-200 text-xs font-semibold text-rose-700 hover:bg-rose-50 sm:h-8"
                                        data-testid="button-opd-stop"
                                      >
                                        <StopCircle className="mr-1.5 h-3.5 w-3.5" />
                                        Stop Queue
                                      </Button>
                                    )}
                                  {queueData.session.status !== 'ended' && (
                                    <Button
                                      type="button"
                                      size="sm"
                                      variant="outline"
                                      disabled={updatingSession || isFutureOpdDate}
                                      title={isFutureOpdDate ? futureDateTooltip : undefined}
                                      onClick={() =>
                                        openDoctorSessionDialog({
                                          action: 'end',
                                          title: 'End Slot Queue',
                                          description:
                                            'Ending the queue closes this slot permanently and blocks all new public QR bookings.',
                                        })
                                      }
                                      className="h-9 rounded-lg border-slate-300 text-xs font-semibold text-slate-700 hover:bg-slate-100 sm:h-8"
                                      data-testid="button-opd-end"
                                    >
                                      <Square className="mr-1.5 h-3.5 w-3.5" />
                                      End Queue
                                    </Button>
                                  )}
                                </div>
                              </div>
                            </div>

                            {roomError && (
                              <div
                                className="flex items-start gap-2 rounded-xl border border-rose-200 bg-rose-50 px-3 py-2 text-xs font-medium text-rose-800"
                                data-testid="doctor-session-room-error"
                              >
                                <AlertCircle className="mt-0.5 h-4 w-4 shrink-0 text-rose-600" />
                                <span className="min-w-0 break-words">{roomError}</span>
                              </div>
                            )}
                          </div>

                          {/* Currently Serving & Next Up */}
                          <div className="grid gap-4 md:grid-cols-2">
                            <div className="min-w-0 rounded-2xl border border-[#B5CEFA] bg-gradient-to-br from-[#F0F6FF] to-white p-4 sm:p-5">
                              <div className="text-[11px] font-bold uppercase tracking-wider text-[#315CEB]">
                                Currently Serving
                              </div>
                              {queueData.currentlyServing ? (
                                <div className="mt-2.5 flex flex-col gap-3 sm:flex-row sm:items-center sm:justify-between">
                                  <div className="min-w-0 flex-1">
                                    <div className="flex flex-wrap items-center gap-2">
                                      <span className="break-all font-mono text-xl font-extrabold text-[#10235D] sm:text-2xl">
                                        {queueData.currentlyServing.tokenCode}
                                      </span>
                                      {queueData.currentlyServing.isPriorityOverride && (
                                        <span className="inline-flex items-center gap-1 rounded-full border border-amber-300 bg-amber-50 px-2 py-0.5 text-[10px] font-bold text-amber-900">
                                          <ShieldAlert className="h-3 w-3 text-amber-700" />
                                          Priority Override
                                        </span>
                                      )}
                                    </div>
                                    <div className="break-words text-sm font-bold text-[#172B4D]">
                                      {queueData.currentlyServing.patientName}
                                    </div>
                                    <div className="font-mono text-xs text-[#526B94]">
                                      {queueData.currentlyServing.patientPhone}
                                    </div>
                                    {queueData.currentlyServing.isPriorityOverride &&
                                      queueData.currentlyServing.priorityOverrideReason && (
                                        <div className="mt-0.5 text-xs font-medium text-amber-900">
                                          Reason: {queueData.currentlyServing.priorityOverrideReason}
                                        </div>
                                      )}
                                  </div>
                                  <div className="flex w-full shrink-0 flex-wrap items-center gap-2 sm:w-auto">
                                    <Button
                                      type="button"
                                      size="sm"
                                      variant="outline"
                                      onClick={() =>
                                        openDoctorBookingModal({
                                          mode: 'followup',
                                          clinicDoctorId: selectedClinic?.clinicDoctorId ?? null,
                                          branchId: selectedBranchId || null,
                                          patientName: queueData.currentlyServing!.patientName,
                                          patientPhone: queueData.currentlyServing!.patientPhone,
                                          patientEmail: queueData.currentlyServing!.patientEmail ?? null,
                                          patientAge: queueData.currentlyServing!.patientAge ?? null,
                                          patientGender: queueData.currentlyServing!.patientGender ?? null,
                                        })
                                      }
                                      className="h-9 flex-1 rounded-xl border-[#B5CEFA] bg-white px-3 text-xs font-semibold text-[#172C83] hover:bg-[#EAF3FF] sm:flex-none"
                                      data-testid="button-current-token-followup"
                                    >
                                      <CalendarPlus className="mr-1.5 h-3.5 w-3.5" />
                                      Book Follow-Up
                                    </Button>
                                    <Button
                                      type="button"
                                      size="sm"
                                      disabled={
                                        mutatingTokenId === queueData.currentlyServing.id ||
                                        isFutureOpdDate
                                      }
                                      title={isFutureOpdDate ? futureDateTooltip : undefined}
                                      onClick={() =>
                                        handleTokenAction(queueData.currentlyServing!, 'complete')
                                      }
                                      className="h-9 flex-1 rounded-xl bg-emerald-600 px-3.5 text-xs font-semibold text-white hover:bg-emerald-700 sm:flex-none"
                                      data-testid="button-complete-current"
                                    >
                                      <CheckCircle2 className="mr-1.5 h-3.5 w-3.5" />
                                      Out
                                    </Button>
                                  </div>
                                </div>
                              ) : (
                                <div className="mt-2 text-sm text-[#718096]">
                                  No patient in consultation right now.
                                </div>
                              )}
                            </div>

                            <div className="min-w-0 rounded-2xl border border-[#DCE6F7] bg-white p-4 sm:p-5">
                              <div className="text-[11px] font-bold uppercase tracking-wider text-[#718096]">
                                Next Up ({queueData.capacity.waitingCount} Waiting · {queueData.capacity.completedCount} Completed)
                              </div>
                              {queueData.nextUp ? (
                                <div className="mt-2.5 flex flex-col gap-3 sm:flex-row sm:items-center sm:justify-between">
                                  <div className="min-w-0 flex-1">
                                    <div className="break-all font-mono text-xl font-extrabold text-[#172B4D] sm:text-2xl">
                                      {queueData.nextUp.tokenCode}
                                    </div>
                                    <div className="break-words text-sm font-bold text-[#172B4D]">
                                      {queueData.nextUp.patientName}
                                    </div>
                                    <div className="text-xs text-[#526B94]">
                                      {tokenStatusLabel(queueData.nextUp.status)} · {queueData.nextUp.tentativeTimeDisplay}
                                    </div>
                                  </div>
                                  <Button
                                    type="button"
                                    size="sm"
                                    disabled={
                                      mutatingTokenId === queueData.nextUp.id ||
                                      Boolean(queueData.currentlyServing) ||
                                      isFutureOpdDate ||
                                      !isSessionActive ||
                                      queueData.nextUp.status !== 'checked_in' ||
                                      Boolean(
                                        earliestArrivedToken &&
                                          queueData.nextUp.id !== earliestArrivedToken.id,
                                      )
                                    }
                                    title={
                                      isFutureOpdDate
                                        ? futureDateTooltip
                                        : !isSessionActive
                                          ? inactiveSessionTooltip
                                          : queueData.nextUp.status !== 'checked_in'
                                            ? 'Mark patient as Arrived before starting consultation'
                                            : queueData.currentlyServing
                                              ? `Complete ${queueData.currentlyServing.tokenCode} before starting another consultation`
                                              : earliestArrivedToken &&
                                                  queueData.nextUp.id !== earliestArrivedToken.id
                                                ? `Call ${earliestArrivedToken.tokenCode} (${earliestArrivedToken.patientName}) in first`
                                                : 'Start consultation (In)'
                                    }
                                    onClick={() =>
                                      handleTokenAction(queueData.nextUp!, 'start_consultation')
                                    }
                                    className="h-9 w-full shrink-0 rounded-xl bg-[#172C83] px-3.5 text-xs font-semibold text-white hover:bg-[#10235D] sm:w-auto"
                                    data-testid="button-start-next"
                                  >
                                    <PlayCircle className="mr-1.5 h-3.5 w-3.5" />
                                    Call In
                                  </Button>
                                </div>
                              ) : (
                                <div className="mt-2 text-sm text-[#718096]">
                                  No waiting patients in this slot.
                                </div>
                              )}
                            </div>
                          </div>

                          {/* Queue Tokens Table */}
                          <Panel
                            title="Slot Queue Tokens"
                            subtitle={`${queueData.tokens.length} token${queueData.tokens.length === 1 ? '' : 's'} · Capacity ${queueData.capacity.activeCount}/${queueData.capacity.totalSpots}`}
                            actions={
                              queueData.tokens.length > 0 ? (
                                <Button
                                  type="button"
                                  variant="outline"
                                  size="sm"
                                  aria-pressed={hideFinishedTokens}
                                  onClick={() => setHideFinishedTokens((prev) => !prev)}
                                  className={cn(
                                    'h-8 rounded-xl text-xs font-semibold transition-colors',
                                    hideFinishedTokens
                                      ? 'border-[#315CEB]/40 bg-[#EAF0FE] text-[#172C83] hover:bg-[#DCE7FD]'
                                      : 'border-[#DCE6F7] text-[#4A5975] hover:border-[#B6CBF0] hover:text-[#172C83]',
                                  )}
                                  data-testid="button-doctor-toggle-finished-tokens"
                                >
                                  {hideFinishedTokens ? (
                                    <Eye className="mr-1.5 h-3.5 w-3.5" />
                                  ) : (
                                    <EyeOff className="mr-1.5 h-3.5 w-3.5" />
                                  )}
                                  {hideFinishedTokens
                                    ? `Show finished (${finishedTokensCount})`
                                    : `Hide finished (${finishedTokensCount})`}
                                </Button>
                              ) : undefined
                            }
                            bodyClass={queueData.tokens.length > 0 ? 'px-4 sm:px-5' : undefined}
                          >
                            {queueData.tokens.length === 0 ? (
                              <EmptyState
                                icon={<ListOrdered className="h-5 w-5" />}
                                title="No tokens booked for this slot"
                                description="Patient bookings from QR codes, online portal, or clinic reception will appear here."
                              />
                            ) : visibleQueueTokens.length === 0 ? (
                              <div
                                className="my-4 flex flex-col items-center justify-center gap-2.5 rounded-2xl border border-dashed border-[#DCE6F7] bg-[#FAFBFD] px-6 py-8 text-center"
                                data-testid="doctor-finished-tokens-hidden-empty"
                              >
                                <p className="text-sm font-semibold text-[#172B4D]">
                                  All {finishedTokensCount} token
                                  {finishedTokensCount === 1 ? '' : 's'} in this slot are completed
                                  or cancelled
                                </p>
                                <p className="max-w-md text-xs text-[#718096]">
                                  Finished tokens are currently hidden to keep active queue actions
                                  in view.
                                </p>
                                <Button
                                  type="button"
                                  variant="outline"
                                  size="sm"
                                  onClick={() => setHideFinishedTokens(false)}
                                  className="mt-1 h-8 rounded-xl border-[#DCE6F7] bg-white text-xs font-semibold text-[#172C83] hover:bg-[#EAF3FF]"
                                  data-testid="button-doctor-expand-finished-tokens"
                                >
                                  <Eye className="mr-1.5 h-3.5 w-3.5" />
                                  Show {finishedTokensCount} hidden finished token
                                  {finishedTokensCount === 1 ? '' : 's'}
                                </Button>
                              </div>
                            ) : (
                              <>
                                <div className="divide-y divide-[#EEF2FA]">
                                  {visibleQueueTokens.map((t) => {
                                  const busy = mutatingTokenId === t.id;
                                  const isWaiting = ['booked', 'checked_in', 'missed'].includes(t.status);
                                  const isCheckedIn = t.status === 'checked_in';
                                  const isInConsult = t.status === 'in_consultation';
                                  const isEarliestArrived =
                                    isCheckedIn && earliestArrivedToken?.id === t.id;
                                  const earlierArrivedTooltip = earliestArrivedToken
                                    ? `Call ${earliestArrivedToken.tokenCode} (${earliestArrivedToken.patientName}) in first`
                                    : undefined;
                                  return (
                                    <div
                                      key={t.id}
                                      data-testid={`row-doctor-token-${t.id}`}
                                      className="flex flex-wrap items-center justify-between gap-3 py-3.5"
                                    >
                                      <div className="flex min-w-0 max-w-full flex-1 basis-full items-start gap-3 sm:basis-[380px]">
                                        <div className="inline-flex min-h-10 min-w-12 max-w-[120px] shrink-0 items-center justify-center rounded-xl bg-[#EAF3FF] px-2.5 py-1 text-center font-mono text-xs font-extrabold break-all text-[#172C83] sm:text-sm">
                                          {t.tokenCode}
                                        </div>
                                        <div className="min-w-0 flex-1">
                                          <div className="flex flex-wrap items-center gap-1.5 sm:gap-2">
                                            <span className="break-words text-sm font-bold text-[#172B4D]">
                                              {t.patientName}
                                            </span>
                                            <StatusPill tone={tokenStatusTone(t.status)}>
                                              {tokenStatusLabel(t.status)}
                                            </StatusPill>
                                            <span className="rounded-md bg-[#F4F7FC] px-2 py-0.5 text-[10.5px] font-medium text-[#526B94]">
                                              {t.bookingSourceLabel}
                                            </span>
                                            {t.isPriorityOverride && (
                                              <span
                                                className="inline-flex items-center gap-1 rounded-full border border-amber-300 bg-amber-50 px-2 py-0.5 text-[10px] font-bold text-amber-900"
                                                data-testid={`doctor-token-priority-badge-${t.id}`}
                                              >
                                                <ShieldAlert className="h-2.5 w-2.5 text-amber-700" />
                                                Priority Override
                                              </span>
                                            )}
                                          </div>
                                          <div className="mt-0.5 flex min-w-0 flex-wrap items-center gap-x-3 gap-y-0.5 text-xs text-[#718096]">
                                            <span className="whitespace-nowrap font-mono">{t.patientPhone}</span>
                                            <span className="whitespace-nowrap">Est. {t.tentativeTimeDisplay}</span>
                                            {t.patientAge != null && (
                                              <span className="whitespace-nowrap">{t.patientAge}y</span>
                                            )}
                                          </div>
                                          {t.isPriorityOverride && (
                                            <p
                                              className="mt-1 flex flex-wrap items-center gap-1 text-[11.5px] font-medium text-amber-900"
                                              data-testid={`doctor-token-priority-meta-${t.id}`}
                                            >
                                              <ShieldAlert className="h-3 w-3 shrink-0 text-amber-700" />
                                              <span>
                                                Priority call-in:{' '}
                                                {t.priorityOverrideReason || 'Clinical priority'}
                                                {t.priorityOverrideBy
                                                  ? ` · by ${t.priorityOverrideBy}`
                                                  : ''}
                                              </span>
                                            </p>
                                          )}
                                        </div>
                                      </div>

                                      <div className="flex max-w-full flex-wrap items-center gap-1.5">
                                        {(t.status === 'booked' || t.status === 'missed') && (
                                          <Button
                                            type="button"
                                            size="sm"
                                            variant="outline"
                                            disabled={busy || isFutureOpdDate}
                                            title={isFutureOpdDate ? futureDateTooltip : undefined}
                                            onClick={() => handleTokenAction(t, 'arrived')}
                                            className="h-8 rounded-lg border-emerald-200 bg-emerald-50/50 px-2.5 text-xs font-semibold text-emerald-800 hover:bg-emerald-50"
                                            data-testid={`button-token-arrived-${t.id}`}
                                          >
                                            <UserCheck className="mr-1 h-3.5 w-3.5" />
                                            Arrived
                                          </Button>
                                        )}
                                        {isWaiting && (
                                          <Button
                                            type="button"
                                            size="sm"
                                            disabled={
                                              busy ||
                                              Boolean(queueData.currentlyServing) ||
                                              isFutureOpdDate ||
                                              !isSessionActive ||
                                              !isCheckedIn ||
                                              !isEarliestArrived
                                            }
                                            title={
                                              isFutureOpdDate
                                                ? futureDateTooltip
                                                : !isSessionActive
                                                  ? inactiveSessionTooltip
                                                  : !isCheckedIn
                                                    ? 'Mark patient as Arrived before starting consultation'
                                                    : queueData.currentlyServing
                                                      ? `Complete ${queueData.currentlyServing.tokenCode} before starting another consultation`
                                                      : !isEarliestArrived && earlierArrivedTooltip
                                                        ? earlierArrivedTooltip
                                                        : 'Start consultation (In)'
                                            }
                                            onClick={() => handleTokenAction(t, 'start_consultation')}
                                            className="h-8 rounded-lg bg-[#172C83] px-2.5 text-xs font-semibold text-white hover:bg-[#10235D]"
                                            data-testid={`button-token-start-${t.id}`}
                                          >
                                            <ArrowRight className="mr-1 h-3.5 w-3.5" />
                                            In
                                          </Button>
                                        )}
                                        {isCheckedIn && !isEarliestArrived && (
                                          <Button
                                            type="button"
                                            size="sm"
                                            variant="outline"
                                            disabled={
                                              busy ||
                                              Boolean(queueData.currentlyServing) ||
                                              isFutureOpdDate ||
                                              !isSessionActive
                                            }
                                            title={
                                              isFutureOpdDate
                                                ? futureDateTooltip
                                                : !isSessionActive
                                                  ? inactiveSessionTooltip
                                                  : queueData.currentlyServing
                                                    ? `Complete ${queueData.currentlyServing.tokenCode} before starting another consultation`
                                                    : 'Call this urgent arrived patient ahead of earlier arrived tokens (reason required)'
                                            }
                                            onClick={() => {
                                              setPriorityToken(t);
                                              setPriorityError(null);
                                            }}
                                            className="h-8 rounded-lg border-amber-300 bg-amber-50 px-2.5 text-xs font-semibold text-amber-900 hover:bg-amber-100"
                                            data-testid={`button-token-priority-${t.id}`}
                                          >
                                            <ShieldAlert className="mr-1 h-3.5 w-3.5 text-amber-700" />
                                            Priority Call In
                                          </Button>
                                        )}
                                        {(isInConsult || isCheckedIn) && (
                                          <Button
                                            type="button"
                                            size="sm"
                                            disabled={
                                              busy ||
                                              isFutureOpdDate ||
                                              (!isInConsult &&
                                                (!isSessionActive ||
                                                  Boolean(queueData.currentlyServing) ||
                                                  !isEarliestArrived))
                                            }
                                            title={
                                              isFutureOpdDate
                                                ? futureDateTooltip
                                                : !isInConsult && !isSessionActive
                                                  ? inactiveSessionTooltip
                                                  : !isInConsult && queueData.currentlyServing
                                                    ? `Complete ${queueData.currentlyServing.tokenCode} before completing another consultation`
                                                    : !isInConsult &&
                                                        !isEarliestArrived &&
                                                        earlierArrivedTooltip
                                                      ? earlierArrivedTooltip
                                                      : 'Complete consultation (Out)'
                                            }
                                            onClick={() => handleTokenAction(t, 'complete')}
                                            className="h-8 rounded-lg bg-emerald-600 px-2.5 text-xs font-semibold text-white hover:bg-emerald-700"
                                            data-testid={`button-token-complete-${t.id}`}
                                          >
                                            <CheckCircle2 className="mr-1 h-3.5 w-3.5" />
                                            Complete (Out)
                                          </Button>
                                        )}
                                        {isWaiting && (
                                          <Button
                                            type="button"
                                            size="sm"
                                            variant="outline"
                                            disabled={busy || isFutureOpdDate || !isSessionActive}
                                            title={
                                              isFutureOpdDate
                                                ? futureDateTooltip
                                                : !isSessionActive
                                                  ? inactiveSessionTooltip
                                                  : t.missCount >= 1
                                                    ? '2nd miss will automatically cancel this appointment'
                                                    : '1st miss moves token back after 3 waiting tokens'
                                            }
                                            onClick={() => handleTokenAction(t, 'missed')}
                                            className="h-8 rounded-lg border-amber-200 px-2.5 text-xs font-semibold text-amber-800 hover:bg-amber-50"
                                            data-testid={`button-token-missed-${t.id}`}
                                          >
                                            <UserX className="mr-1 h-3.5 w-3.5" />
                                            {t.missCount >= 1 ? 'Missed (Cancel)' : 'Missed'}
                                          </Button>
                                        )}
                                        <Button
                                          type="button"
                                          size="sm"
                                          variant="outline"
                                          onClick={() =>
                                            openDoctorBookingModal({
                                              mode: 'followup',
                                              clinicDoctorId: selectedClinic?.clinicDoctorId ?? null,
                                              branchId: selectedBranchId || null,
                                              patientName: t.patientName,
                                              patientPhone: t.patientPhone,
                                              patientEmail: t.patientEmail ?? null,
                                              patientAge: t.patientAge ?? null,
                                              patientGender: t.patientGender ?? null,
                                            })
                                          }
                                          className="h-8 rounded-lg border-[#DCE6F7] bg-[#F8FAFE] px-2.5 text-xs font-semibold text-[#172C83] hover:bg-[#EAF3FF]"
                                          data-testid={`button-token-followup-${t.id}`}
                                        >
                                          <CalendarPlus className="mr-1 h-3.5 w-3.5" />
                                          Book Follow-Up
                                        </Button>
                                        {!['completed', 'cancelled', 'no_show'].includes(t.status) && (
                                          <Button
                                            type="button"
                                            size="sm"
                                            variant="ghost"
                                            disabled={busy}
                                            onClick={() => handleTokenAction(t, 'cancel')}
                                            aria-label="Cancel token"
                                            title="Cancel token"
                                            className="h-8 rounded-lg px-2 text-xs font-semibold text-rose-600 hover:bg-rose-50 hover:text-rose-700"
                                            data-testid={`button-token-cancel-${t.id}`}
                                          >
                                            <XCircle className="h-3.5 w-3.5" />
                                          </Button>
                                        )}
                                      </div>
                                    </div>
                                  );
                                })}
                                </div>
                                {hideFinishedTokens && finishedTokensCount > 0 && (
                                  <div
                                    className="my-3.5 flex flex-wrap items-center justify-between gap-2 rounded-xl border border-[#E6ECF7] bg-[#FAFBFD] px-3.5 py-2.5 text-xs text-[#5F6F86]"
                                    data-testid="doctor-hidden-finished-tokens-banner"
                                  >
                                    <span>
                                      <strong className="font-semibold text-[#172B4D]">
                                        {finishedTokensCount}
                                      </strong>{' '}
                                      completed or cancelled token
                                      {finishedTokensCount === 1 ? '' : 's'} hidden
                                    </span>
                                    <button
                                      type="button"
                                      onClick={() => setHideFinishedTokens(false)}
                                      className="inline-flex cursor-pointer items-center gap-1 font-semibold text-[#315CEB] hover:text-[#172C83] hover:underline"
                                      data-testid="button-doctor-show-hidden-finished-tokens"
                                    >
                                      <Eye className="h-3.5 w-3.5" />
                                      Show finished
                                    </button>
                                  </div>
                                )}
                              </>
                            )}
                          </Panel>
                        </>
                      );
                    })()}
                  </>
                )}
              </>
            )}
          </div>
        )}

        {/* -------------------- SCHEDULE & UNAVAILABILITY SECTION -------------------- */}
        {activeSection === 'schedule' && (
          <div className="space-y-6">
            {overview.clinics.length === 0 || !selectedClinic ? (
              <Panel title="Schedule & Leave">
                <EmptyState
                  icon={<Calendar className="h-5 w-5" />}
                  title="No accepted clinics"
                  description="Accept a clinic invitation first to edit your weekly slots and unavailabilities."
                />
              </Panel>
            ) : (
              <>
                <Panel
                  title="Select Clinic"
                  subtitle="Slots and leave dates are configured separately per accepted clinic"
                  bodyClass="p-4 sm:p-5"
                >
                  <div className="grid gap-3 sm:grid-cols-2 lg:grid-cols-3">
                    <div className="min-w-0 space-y-1">
                      <Label className="text-xs font-semibold text-[#455E87]">Clinic</Label>
                      <Select
                        value={selectedClinic.clinicDoctorId}
                        onValueChange={(v) => setSelectedClinicDocId(v)}
                      >
                        <SelectTrigger className="h-10 w-full min-w-0 rounded-xl" data-testid="select-schedule-clinic">
                          <SelectValue />
                        </SelectTrigger>
                        <SelectContent>
                          {overview.clinics.map((c) => (
                            <SelectItem key={c.clinicDoctorId} value={c.clinicDoctorId}>
                              {c.clinicName}
                            </SelectItem>
                          ))}
                        </SelectContent>
                      </Select>
                    </div>

                    {realBranches.length > 0 && (
                      <div className="min-w-0 space-y-1">
                        <Label className="text-xs font-semibold text-[#455E87]">Branch</Label>
                        <Select value={selectedBranchId} onValueChange={setSelectedBranchId}>
                          <SelectTrigger className="h-10 w-full min-w-0 rounded-xl">
                            <SelectValue />
                          </SelectTrigger>
                          <SelectContent>
                            {realBranches.map((b) => (
                              <SelectItem key={b.branchId!} value={b.branchId!}>
                                {b.branchName}
                              </SelectItem>
                            ))}
                          </SelectContent>
                        </Select>
                      </div>
                    )}

                    <div className="min-w-0 space-y-1">
                      <Label className="text-xs font-semibold text-[#455E87]">
                        Avg Consultation Time (mins)
                      </Label>
                      <Input
                        type="number"
                        min={5}
                        max={120}
                        value={avgMinutes}
                        onChange={(e) => setAvgMinutes(Number(e.target.value) || 15)}
                        className="h-10 w-full min-w-0 rounded-xl"
                        data-testid="input-doctor-avg-mins"
                      />
                    </div>
                  </div>
                </Panel>

                {/* Weekly Slots Editor */}
                <Panel
                  title={`Weekly Consultation Slots — ${selectedClinic.clinicName}`}
                  subtitle="Changes immediately update patient booking availability for this clinic"
                  bodyClass="p-4 sm:p-5"
                >
                  <form onSubmit={handleSaveSchedule} className="space-y-4">
                    <DoctorScheduleEditor slots={editableSlots} onChange={setEditableSlots} />
                    <div className="flex justify-end">
                      <Button
                        type="submit"
                        disabled={savingSchedule}
                        className="h-10 w-full rounded-xl bg-[#172C83] px-5 text-xs font-bold text-white hover:bg-[#10235D] sm:w-auto"
                        data-testid="button-save-doctor-schedule"
                      >
                        {savingSchedule ? (
                          <>
                            <Loader2 className="mr-1.5 h-3.5 w-3.5 animate-spin" />
                            Saving Schedule...
                          </>
                        ) : (
                          'Save Weekly Schedule'
                        )}
                      </Button>
                    </div>
                  </form>
                </Panel>

                {/* Unavailability Manager */}
                <Panel
                  title="Mark Unavailability / Leave"
                  subtitle="Block full days, multi-day ranges, or specific slots at this clinic"
                  bodyClass="p-4 sm:p-5"
                >
                  <div className="grid gap-6 lg:grid-cols-2">
                    <form onSubmit={handleAddUnavailability} className="min-w-0 space-y-4">
                      <div className="flex flex-wrap items-center gap-2">
                        <Button
                          type="button"
                          size="sm"
                          variant={unavailFullDay ? 'default' : 'outline'}
                          onClick={() => setUnavailFullDay(true)}
                          className={`h-9 flex-1 rounded-lg text-xs sm:h-8 sm:flex-none ${unavailFullDay ? 'bg-[#172C83] text-white' : ''}`}
                        >
                          Full Day / Date Range
                        </Button>
                        <Button
                          type="button"
                          size="sm"
                          variant={!unavailFullDay ? 'default' : 'outline'}
                          onClick={() => setUnavailFullDay(false)}
                          className={`h-9 flex-1 rounded-lg text-xs sm:h-8 sm:flex-none ${!unavailFullDay ? 'bg-[#172C83] text-white' : ''}`}
                        >
                          Specific Slot(s)
                        </Button>
                      </div>

                      <div className="grid gap-3 sm:grid-cols-2">
                        <div className="min-w-0 space-y-1">
                          <Label className="text-xs font-semibold text-[#455E87]">
                            {unavailFullDay ? 'Start Date' : 'Date'}
                          </Label>
                          <Input
                            type="date"
                            required
                            value={unavailDate}
                            onChange={(e) => {
                              setUnavailDate(e.target.value);
                              setUnavailSlotIds([]);
                            }}
                            className="h-10 w-full min-w-0 rounded-xl"
                            data-testid="input-doctor-unavail-date"
                          />
                        </div>
                        {unavailFullDay && (
                          <div className="min-w-0 space-y-1">
                            <Label className="text-xs font-semibold text-[#455E87]">
                              End Date (Optional)
                            </Label>
                            <Input
                              type="date"
                              min={unavailDate}
                              value={unavailEndDate}
                              onChange={(e) => setUnavailEndDate(e.target.value)}
                              className="h-10 w-full min-w-0 rounded-xl"
                            />
                          </div>
                        )}
                      </div>

                      {!unavailFullDay && (
                        <div className="space-y-1.5">
                          <Label className="text-xs font-semibold text-[#455E87]">
                            Select Slot(s) on {unavailDate}
                          </Label>
                          {unavailDaySlots.length === 0 ? (
                            <p className="text-xs text-[#718096]">
                              No weekly slots scheduled for this weekday.
                            </p>
                          ) : (
                            <div className="flex flex-wrap gap-2">
                              {unavailDaySlots.map((s) => {
                                const checked = unavailSlotIds.includes(s.id);
                                return (
                                  <button
                                    key={s.id}
                                    type="button"
                                    onClick={() =>
                                      setUnavailSlotIds((prev) =>
                                        checked
                                          ? prev.filter((id) => id !== s.id)
                                          : [...prev, s.id],
                                      )
                                    }
                                    className={`max-w-full break-words rounded-xl border px-3 py-1.5 text-left text-xs font-semibold transition-all ${
                                      checked
                                        ? 'border-[#172C83] bg-[#EAF3FF] text-[#172C83]'
                                        : 'border-[#DCE6F7] bg-white text-[#4A5975]'
                                    }`}
                                  >
                                    {s.startTime}–{s.endTime}
                                    {s.roomName ? ` · ${s.roomName}` : ''}
                                    {s.label ? ` (${s.label})` : ''}
                                  </button>
                                );
                              })}
                            </div>
                          )}
                        </div>
                      )}

                      <div className="space-y-1">
                        <Label className="text-xs font-semibold text-[#455E87]">
                          Reason (Optional)
                        </Label>
                        <Input
                          value={unavailReason}
                          onChange={(e) => setUnavailReason(e.target.value)}
                          placeholder="e.g. Conference, Surgery, Personal Leave"
                          className="h-10 w-full min-w-0 rounded-xl"
                          data-testid="input-doctor-unavail-reason"
                        />
                      </div>

                      <Button
                        type="submit"
                        disabled={savingUnavail}
                        className="h-10 w-full rounded-xl bg-rose-600 px-4 text-xs font-semibold text-white hover:bg-rose-700 sm:w-auto"
                        data-testid="button-save-doctor-unavail"
                      >
                        {savingUnavail ? (
                          <Loader2 className="mr-1.5 h-3.5 w-3.5 animate-spin" />
                        ) : (
                          <CalendarOff className="mr-1.5 h-3.5 w-3.5" />
                        )}
                        Mark Unavailable
                      </Button>
                    </form>

                    {/* Existing Upcoming Unavailabilities */}
                    <div className="min-w-0 space-y-2.5">
                      <div className="text-xs font-bold uppercase tracking-wider text-[#526B94]">
                        Upcoming Unavailabilities ({selectedScopeBranch?.upcomingUnavailabilities.length || 0})
                      </div>
                      {!selectedScopeBranch ||
                      selectedScopeBranch.upcomingUnavailabilities.length === 0 ? (
                        <div className="rounded-xl border border-dashed border-[#DCE6F7] p-6 text-center text-xs text-[#718096]">
                          No upcoming leave or blocked slots for this clinic.
                        </div>
                      ) : (
                        <div className="space-y-2">
                          {selectedScopeBranch.upcomingUnavailabilities.map((u) => (
                            <div
                              key={u.id}
                              data-testid={`row-doctor-unavail-${u.id}`}
                              className="flex items-start justify-between gap-2.5 rounded-xl border border-rose-200 bg-rose-50/40 px-3.5 py-2.5"
                            >
                              <div className="min-w-0 flex-1">
                                <div className="flex flex-wrap items-baseline gap-x-1.5 gap-y-0.5 text-xs font-bold text-[#172B4D]">
                                  <span className="shrink-0">{u.date}</span>
                                  <span className="font-semibold text-rose-700">
                                    {u.isFullDay
                                      ? '(Full Day)'
                                      : `(${u.slotStartTime}–${u.slotEndTime})`}
                                  </span>
                                </div>
                                {u.reason && (
                                  <div className="mt-0.5 break-words text-[11px] text-[#526B94]">
                                    {u.reason}
                                  </div>
                                )}
                              </div>
                              <Button
                                type="button"
                                size="sm"
                                variant="ghost"
                                disabled={deletingUnavailId === u.id}
                                onClick={() => handleDeleteUnavailability(u.id)}
                                aria-label={`Remove unavailability on ${u.date}`}
                                className="h-8 w-8 shrink-0 rounded-lg p-0 text-rose-700 hover:bg-rose-100"
                                data-testid={`button-delete-unavail-${u.id}`}
                              >
                                {deletingUnavailId === u.id ? (
                                  <Loader2 className="h-3.5 w-3.5 animate-spin" />
                                ) : (
                                  <Trash2 className="h-3.5 w-3.5" />
                                )}
                              </Button>
                            </div>
                          ))}
                        </div>
                      )}
                    </div>
                  </div>
                </Panel>
              </>
            )}
          </div>
        )}

        {/* -------------------- TOKENS & BOOKINGS SECTION -------------------- */}
        {activeSection === 'tokens' && (
          <TokensBookingsView
            mode="doctor"
            clinics={overview.clinics}
            refreshSignal={tokensRefreshSignal}
          />
        )}

        {/* -------------------- PATIENTS SECTION -------------------- */}
        {activeSection === 'patients' && (
          <div className="space-y-5">
            <Panel
              title="Patients & Visit History"
              subtitle="Repeat visits are grouped per patient so you can see their active token and complete visit history"
              bodyClass="p-4 sm:p-5"
              actions={
                overview.clinics.length > 0 && (
                  <Button
                    type="button"
                    size="sm"
                    onClick={() =>
                      openDoctorBookingModal({
                        mode: 'manual',
                        clinicDoctorId:
                          patientClinicFilter !== 'all'
                            ? patientClinicFilter
                            : (selectedClinic?.clinicDoctorId ?? null),
                        branchId: selectedBranchId || null,
                      })
                    }
                    className="h-9 rounded-xl bg-[#172C83] px-3 text-xs font-semibold text-white hover:bg-[#10235D]"
                    data-testid="button-doctor-patients-book-token"
                  >
                    <CalendarPlus className="mr-1.5 h-3.5 w-3.5" />
                    Book Follow-Up / Token
                  </Button>
                )
              }
            >
              <div className="mb-4 grid gap-3 sm:grid-cols-2 lg:grid-cols-3">
                <div className="relative min-w-0 sm:col-span-2 lg:col-span-1">
                  <Search className="pointer-events-none absolute left-3 top-1/2 h-4 w-4 -translate-y-1/2 text-[#718096]" />
                  <Input
                    value={patientSearch}
                    onChange={(e) => setPatientSearch(e.target.value)}
                    placeholder="Search name, mobile, token..."
                    className="h-10 w-full min-w-0 rounded-xl pl-9 text-xs"
                    data-testid="input-doctor-patients-search"
                  />
                </div>

                <Select value={patientClinicFilter} onValueChange={setPatientClinicFilter}>
                  <SelectTrigger className="h-10 w-full min-w-0 rounded-xl text-xs">
                    <SelectValue placeholder="All clinics" />
                  </SelectTrigger>
                  <SelectContent>
                    <SelectItem value="all">All Accepted Clinics</SelectItem>
                    {overview.clinics.map((c) => (
                      <SelectItem key={c.clinicDoctorId} value={c.clinicDoctorId}>
                        {c.clinicName}
                      </SelectItem>
                    ))}
                  </SelectContent>
                </Select>

                <div className="flex min-w-0 items-center">
                  <Button
                    type="button"
                    size="sm"
                    variant={patientActiveOnly ? 'default' : 'outline'}
                    onClick={() => setPatientActiveOnly((v) => !v)}
                    className={`h-10 w-full rounded-xl text-xs font-semibold ${
                      patientActiveOnly ? 'bg-[#172C83] text-white' : ''
                    }`}
                  >
                    {patientActiveOnly ? 'Showing Active Token Only' : 'Filter: Active Token Only'}
                  </Button>
                </div>
              </div>

              {loadingPatients ? (
                <div className="flex items-center justify-center py-12 text-xs text-[#718096]">
                  <Loader2 className="mr-2 h-5 w-5 animate-spin text-[#315CEB]" />
                  Loading patients...
                </div>
              ) : patients.length === 0 ? (
                <EmptyState
                  icon={<Users className="h-5 w-5" />}
                  title="No patients found"
                  description="Patients who book tokens with you across your accepted clinics will appear here."
                />
              ) : (
                <div className="divide-y divide-[#EEF2FA]" data-testid="list-doctor-patients">
                  {patients.map((p) => {
                    const expanded = expandedPatientKey === p.patientKey;
                    return (
                      <div key={p.patientKey} className="py-3.5" data-testid={`row-patient-${p.patientKey}`}>
                        <div className="flex flex-col justify-between gap-3 sm:flex-row sm:items-center">
                          <div className="min-w-0 flex-1 space-y-1">
                            <div className="flex flex-wrap items-center gap-2">
                              <span className="break-words text-sm font-bold text-[#172B4D]">
                                {p.patientName}
                              </span>
                              {p.currentActiveToken ? (
                                <span
                                  className="inline-flex max-w-full flex-wrap items-center gap-1 rounded-full border border-[#B5CEFA] bg-[#EAF3FF] px-2.5 py-0.5 font-mono text-[11px] font-bold break-all text-[#172C83]"
                                  data-testid={`badge-patient-active-token-${p.patientKey}`}
                                >
                                  Active Token: {p.currentActiveToken.tokenCode} ·{' '}
                                  {tokenStatusLabel(p.currentActiveToken.status)}
                                </span>
                              ) : (
                                <span className="rounded-full bg-[#F1F5F9] px-2.5 py-0.5 text-[10.5px] font-semibold text-[#64748B]">
                                  No Active Token
                                </span>
                              )}
                            </div>
                            <div className="flex flex-wrap items-center gap-x-3 gap-y-1 text-xs text-[#526B94]">
                              <span className="inline-flex shrink-0 items-center gap-1 font-mono">
                                <Phone className="h-3 w-3 text-[#315CEB]" />
                                {p.patientPhone}
                              </span>
                              <span className="shrink-0">
                                <strong>{p.visitCount}</strong> visit{p.visitCount === 1 ? '' : 's'} (
                                {p.completedVisits} completed)
                              </span>
                              <span className="shrink-0">Last visit: {p.lastVisitDate}</span>
                              {p.clinicsVisited.length > 0 && (
                                <span className="min-w-0 break-words">
                                  Clinics: {p.clinicsVisited.join(', ')}
                                </span>
                              )}
                            </div>
                          </div>

                          <div className="flex w-full shrink-0 flex-wrap items-center gap-2 sm:w-auto">
                            <Button
                              type="button"
                              size="sm"
                              variant="outline"
                              onClick={() =>
                                openDoctorBookingModal({
                                  mode: 'followup',
                                  clinicDoctorId:
                                    p.currentActiveToken?.clinicDoctorId ||
                                    p.visits[0]?.clinicDoctorId ||
                                    selectedClinic?.clinicDoctorId ||
                                    null,
                                  branchId:
                                    p.currentActiveToken?.branchId ??
                                    p.visits[0]?.branchId ??
                                    null,
                                  patientName: p.patientName,
                                  patientPhone: p.patientPhone,
                                  patientEmail: p.patientEmail ?? null,
                                  patientAge: p.patientAge ?? null,
                                  patientGender: p.patientGender ?? null,
                                })
                              }
                              className="h-9 flex-1 rounded-lg border-[#B5CEFA] bg-[#F8FAFE] px-3 text-xs font-semibold text-[#172C83] hover:bg-[#EAF3FF] sm:h-8 sm:flex-none"
                              data-testid={`button-patient-followup-${p.patientKey}`}
                            >
                              <CalendarPlus className="mr-1 h-3.5 w-3.5" />
                              Book Follow-Up
                            </Button>
                            <Button
                              type="button"
                              size="sm"
                              variant="outline"
                              onClick={() =>
                                setExpandedPatientKey(expanded ? null : p.patientKey)
                              }
                              className="h-9 flex-1 rounded-lg border-[#DCE6F7] px-3 text-xs font-semibold text-[#172C83] sm:h-8 sm:flex-none"
                              data-testid={`button-expand-patient-${p.patientKey}`}
                            >
                              {expanded ? (
                                <>
                                  Hide Visits
                                  <ChevronUp className="ml-1 h-3.5 w-3.5" />
                                </>
                              ) : (
                                <>
                                  View {p.visitCount} Visit{p.visitCount === 1 ? '' : 's'}
                                  <ChevronDown className="ml-1 h-3.5 w-3.5" />
                                </>
                              )}
                            </Button>
                          </div>
                        </div>

                        {expanded && (
                          <div className="mt-3 space-y-2 rounded-xl border border-[#E6ECF7] bg-[#F8FAFE] p-3">
                            {p.visits.map((v) => (
                              <div
                                key={v.bookingId}
                                className="flex flex-wrap items-center justify-between gap-2 rounded-lg bg-white px-3 py-2 text-xs shadow-2xs"
                              >
                                <div className="flex min-w-0 flex-1 flex-wrap items-center gap-x-2 gap-y-0.5">
                                  <span className="break-all font-mono font-bold text-[#172C83]">
                                    {v.tokenCode}
                                  </span>
                                  <span className="shrink-0 font-semibold text-[#172B4D]">
                                    {v.bookingDate}
                                  </span>
                                  <span className="shrink-0 text-[#526B94]">
                                    {v.slotStartTime}–{v.slotEndTime}
                                    {v.slotLabel ? ` (${v.slotLabel})` : ''}
                                  </span>
                                  <span className="min-w-0 break-words text-[#4A5975]">
                                    · {v.clinicName}
                                    {v.branchName ? ` / ${v.branchName}` : ''}
                                  </span>
                                </div>
                                <StatusPill tone={tokenStatusTone(v.status)}>
                                  {tokenStatusLabel(v.status)}
                                </StatusPill>
                              </div>
                            ))}
                          </div>
                        )}
                      </div>
                    );
                  })}
                </div>
              )}
            </Panel>
          </div>
        )}

        {/* -------------------- ANALYTICS SECTION -------------------- */}
        {activeSection === 'analytics' && (
          <DoctorOpdAnalytics
            clinics={overview.clinics}
            refreshSignal={analyticsRefreshSignal}
            onUnauthorized={() => setLocation('/doctor-login')}
          />
        )}

        {/* -------------------- FEEDBACK SECTION -------------------- */}
        {activeSection === 'feedback' && (
          <PortalFeedbackSection
            role="doctor"
            theme="doctor"
            contextLabel={
              selectedClinic
                ? `${formatDoctorName(overview.doctor)} · ${selectedClinic.clinicName}`
                : formatDoctorName(overview.doctor)
            }
            refreshSignal={feedbackRefreshSignal}
            onUnauthorized={() => setLocation('/doctor-login')}
          />
        )}

        {/* -------------------- PROFILE SECTION -------------------- */}
        {activeSection === 'profile' && (
          <div className="mx-auto max-w-2xl space-y-5" data-testid="doctor-profile-section">
            <Panel
              title="Account Summary"
              subtitle="Your Doctor Portal identity across all linked clinics."
            >
              <div className="grid gap-4 p-5 sm:grid-cols-2 sm:p-6">
                <div>
                  <div className="text-[11px] font-semibold uppercase tracking-wide text-[#718096]">
                    Display Name
                  </div>
                  <div
                    className="mt-1 text-sm font-bold text-[#172B4D]"
                    data-testid="text-doctor-profile-display-name"
                  >
                    {formatDoctorName(overview.doctor)}
                  </div>
                </div>
                <div>
                  <div className="text-[11px] font-semibold uppercase tracking-wide text-[#718096]">
                    Registered Mobile
                  </div>
                  <div className="mt-1 font-mono text-sm font-semibold text-[#172B4D]">
                    {overview.doctor.phone}
                  </div>
                </div>
                <div>
                  <div className="text-[11px] font-semibold uppercase tracking-wide text-[#718096]">
                    Email Address
                  </div>
                  <div className="mt-1 text-sm text-[#172B4D]">
                    {overview.doctor.email || 'Not set'}
                  </div>
                </div>
                <div>
                  <div className="text-[11px] font-semibold uppercase tracking-wide text-[#718096]">
                    Linked Clinics
                  </div>
                  <div className="mt-1 flex items-center gap-2 text-sm text-[#172B4D]">
                    <span className="font-semibold">
                      {overview.summary.acceptedClinicCount}{' '}
                      {overview.summary.acceptedClinicCount === 1 ? 'clinic' : 'clinics'}
                    </span>
                    <StatusPill tone={overview.doctor.status === 'active' ? 'active' : 'warning'}>
                      {overview.doctor.status}
                    </StatusPill>
                  </div>
                </div>
              </div>
            </Panel>

            <Panel
              title="Salutation & Full Name"
              subtitle="Changes update your Doctor Portal header and sync automatically to your linked clinic records."
            >
              <form
                onSubmit={async (e: FormEvent) => {
                  e.preventDefault();
                  const trimmed = profileFullName.trim();
                  if (trimmed.length < 2) {
                    setProfileError('Doctor name must be at least 2 characters.');
                    setProfileSuccess(null);
                    return;
                  }
                  setSavingProfile(true);
                  setProfileError(null);
                  setProfileSuccess(null);
                  try {
                    const res = await doctorPortalApi.updateProfile({
                      salutation: profileSalutation,
                      fullName: trimmed,
                    });
                    const updatedDisplay = formatDoctorName(res.doctor);
                    setProfileSalutation(res.doctor.salutation ?? null);
                    setProfileFullName(res.doctor.fullName);
                    setOverview((prev) =>
                      prev
                        ? {
                            ...prev,
                            doctor: res.doctor,
                            clinics: prev.clinics.map((c) => ({
                              ...c,
                              doctorName: updatedDisplay,
                            })),
                          }
                        : prev,
                    );
                    setProfileSuccess(
                      res.syncedClinicCount > 0
                        ? `Profile saved as "${updatedDisplay}" and synced across ${res.syncedClinicCount} linked ${res.syncedClinicCount === 1 ? 'clinic' : 'clinics'}.`
                        : `Profile saved as "${updatedDisplay}".`,
                    );
                  } catch (err) {
                    if (err instanceof DoctorApiError && err.status === 401) {
                      setLocation('/doctor-login');
                      return;
                    }
                    setProfileError(
                      err instanceof Error ? err.message : 'Could not update profile.',
                    );
                  } finally {
                    setSavingProfile(false);
                  }
                }}
                className="space-y-5 p-5 sm:p-6"
              >
                {profileError && (
                  <div
                    className="rounded-xl border border-rose-200 bg-rose-50 px-3.5 py-2.5 text-xs font-medium text-rose-700"
                    data-testid="text-doctor-profile-error"
                  >
                    {profileError}
                  </div>
                )}
                {profileSuccess && (
                  <div
                    className="rounded-xl border border-emerald-200 bg-emerald-50 px-3.5 py-2.5 text-xs font-medium text-emerald-700"
                    data-testid="text-doctor-profile-success"
                  >
                    {profileSuccess}
                  </div>
                )}

                <div className="grid gap-4 sm:grid-cols-12">
                  <div className="space-y-1.5 sm:col-span-4">
                    <Label
                      htmlFor="doctor-profile-salutation"
                      className="text-xs font-semibold text-[#172B4D]"
                    >
                      Salutation
                    </Label>
                    <DoctorSalutationSelect
                      id="doctor-profile-salutation"
                      value={profileSalutation}
                      onChange={setProfileSalutation}
                      disabled={savingProfile}
                      testId="select-doctor-profile-salutation"
                    />
                  </div>
                  <div className="space-y-1.5 sm:col-span-8">
                    <Label
                      htmlFor="doctor-profile-name"
                      className="text-xs font-semibold text-[#172B4D]"
                    >
                      Full Name <span className="text-rose-500">*</span>
                    </Label>
                    <Input
                      id="doctor-profile-name"
                      value={profileFullName}
                      onChange={(e) => setProfileFullName(e.target.value)}
                      placeholder="Ananya Sharma"
                      maxLength={160}
                      required
                      disabled={savingProfile}
                      className="h-10 rounded-xl"
                      data-testid="input-doctor-profile-name"
                    />
                  </div>
                </div>

                <div className="flex flex-wrap items-center justify-between gap-3 rounded-xl border border-[#E6ECF7] bg-[#F8FAFE] px-3.5 py-2.5">
                  <span className="text-xs text-[#5A6B89]">
                    Display preview:{' '}
                    <strong className="text-[#172B4D]" data-testid="text-doctor-profile-preview">
                      {formatDoctorName({
                        salutation: profileSalutation,
                        fullName: profileFullName,
                      })}
                    </strong>
                  </span>
                  <Button
                    type="submit"
                    disabled={savingProfile}
                    className="h-9 rounded-xl bg-[#315CEB] px-4 text-xs font-semibold text-white hover:bg-[#2448C7]"
                    data-testid="button-save-doctor-profile"
                  >
                    {savingProfile && <Loader2 className="mr-1.5 h-3.5 w-3.5 animate-spin" />}
                    Save Profile
                  </Button>
                </div>
              </form>
            </Panel>
          </div>
        )}

        {/* -------------------- EMAIL PREFERENCES / SETTINGS SECTION -------------------- */}
        {activeSection === 'settings' && (
          <div className="mx-auto max-w-2xl space-y-5" data-testid="doctor-settings-section">
            <DailySummaryPreferencesCard
              title="Daily OPD Summary Emails"
              subtitle="Receive one consolidated end-of-day digest covering your OPDs and tokens across all linked clinics."
              recipientEmail={overview.doctor.email}
              missingEmailNote="No email address is saved on your doctor account. Ask your clinic admin to add your email so you can receive daily summary digests."
              enabled={overview.doctor.dailySummaryEnabled ?? true}
              preferredHourIst={overview.doctor.dailySummaryHourIst ?? null}
              defaultHourIst={overview.doctor.defaultDailySummaryHourIst ?? 20}
              testIdPrefix="doctor-daily-summary"
              onSave={async (payload) => {
                const res = await doctorPortalApi.updatePreferences(payload);
                setOverview((prev) =>
                  prev
                    ? {
                        ...prev,
                        doctor: res.doctor,
                      }
                    : prev,
                );
                return { message: res.message };
              }}
            />
          </div>
        )}

        {/* -------------------- CHANGE PASSWORD SECTION -------------------- */}
        {activeSection === 'change-password' && (
          <PortalChangePasswordSection
            portalLabel="Doctor Portal"
            accountLabel={formatDoctorName(overview.doctor)}
            accountDetail={[overview.doctor.phone, overview.doctor.email].filter(Boolean).join(' · ')}
            onSubmitPassword={(payload) => doctorAuthApi.changePassword(payload)}
            onUnauthorized={() => setLocation('/doctor-login')}
          />
        )}
      </main>

      {/* OPD Session Pause / Stop / End Reason Dialog */}
      <Dialog
        open={Boolean(sessionDialog)}
        onOpenChange={(open) => {
          if (!open && !updatingSession) {
            setSessionDialog(null);
            setSessionReason('');
            setSessionCancelMode('none');
            setSessionCancelBookingIds([]);
            setSessionDialogError(null);
          }
        }}
      >
        <DialogContent className="max-h-[90vh] overflow-y-auto rounded-2xl border-[#DCE6F7] sm:max-w-lg">
          <DialogHeader>
            <DialogTitle className="text-[#172B4D]">{sessionDialog?.title}</DialogTitle>
            <DialogDescription className="text-xs text-[#4A5975]">
              {sessionDialog?.description}
            </DialogDescription>
          </DialogHeader>
          <div className="space-y-3 py-2">
            {sessionDialog && (
              <div className="flex flex-wrap gap-1.5" data-testid="opd-session-reason-presets">
                {SESSION_REASON_PRESETS[sessionDialog.action].map((preset, index) => {
                  const isSelected = sessionReason === preset;
                  return (
                    <button
                      key={preset}
                      type="button"
                      disabled={updatingSession}
                      onClick={() => setSessionReason(preset)}
                      className={
                        isSelected
                          ? 'rounded-full border border-[#172C83] bg-[#EAF3FF] px-2.5 py-1 text-left text-[11px] font-semibold text-[#172C83] transition-colors'
                          : 'rounded-full border border-[#DCE6F7] bg-[#F8FAFE] px-2.5 py-1 text-left text-[11px] font-semibold text-[#172C83] transition-colors hover:bg-[#EAF3FF]'
                      }
                      data-testid={`button-opd-reason-preset-${index}`}
                    >
                      {preset}
                    </button>
                  );
                })}
              </div>
            )}
            <div className="space-y-1.5">
              <Label htmlFor="opd-session-reason" className="text-xs font-semibold text-[#172B4D]">
                Reason *
              </Label>
              <Input
                id="opd-session-reason"
                value={sessionReason}
                onChange={(e) => setSessionReason(e.target.value)}
                placeholder="Enter the reason shown to staff and patients..."
                className="h-10 rounded-xl"
                data-testid="input-opd-session-reason"
              />
            </div>

            {(sessionDialog?.action === 'stop' || sessionDialog?.action === 'end') && (
              <QueueCloseCancelOptions
                action={sessionDialog.action}
                remainingTokens={waitingQueueTokens}
                cancelMode={sessionCancelMode}
                onCancelModeChange={(mode) => {
                  setSessionCancelMode(mode);
                  setSessionDialogError(null);
                }}
                selectedBookingIds={sessionCancelBookingIds}
                onSelectedBookingIdsChange={(ids) => {
                  setSessionCancelBookingIds(ids);
                  setSessionDialogError(null);
                }}
                disabled={updatingSession}
              />
            )}

            {sessionDialogError && (
              <div
                className="rounded-xl border border-rose-200 bg-rose-50 px-3 py-2 text-xs font-semibold text-rose-700"
                data-testid="doctor-session-dialog-error"
              >
                {sessionDialogError}
              </div>
            )}
          </div>
          <DialogFooter>
            <Button
              type="button"
              variant="outline"
              disabled={updatingSession}
              onClick={() => {
                setSessionDialog(null);
                setSessionReason('');
                setSessionCancelMode('none');
                setSessionCancelBookingIds([]);
                setSessionDialogError(null);
              }}
              className="rounded-xl text-xs"
            >
              Cancel
            </Button>
            <Button
              type="button"
              disabled={
                updatingSession ||
                !sessionReason.trim() ||
                ((sessionDialog?.action === 'stop' || sessionDialog?.action === 'end') &&
                  waitingQueueTokens.length > 0 &&
                  sessionCancelMode === 'selected' &&
                  sessionCancelBookingIds.length === 0)
              }
              onClick={() =>
                sessionDialog &&
                handleSessionStatusAction(sessionDialog.action, sessionReason, {
                  cancelMode: sessionCancelMode,
                  cancelBookingIds: sessionCancelBookingIds,
                })
              }
              className="rounded-xl bg-[#172C83] text-xs font-semibold text-white hover:bg-[#10235D]"
              data-testid="button-confirm-opd-session-action"
            >
              {updatingSession ? <Loader2 className="mr-1.5 h-3.5 w-3.5 animate-spin" /> : null}
              Confirm{' '}
              {sessionDialog?.action === 'pause'
                ? 'Pause'
                : sessionDialog?.action === 'stop'
                  ? 'Stop'
                  : 'End'}
              {(sessionDialog?.action === 'stop' || sessionDialog?.action === 'end') &&
                waitingQueueTokens.length > 0 &&
                sessionCancelMode === 'all' &&
                ` & Cancel (${waitingQueueTokens.length})`}
              {(sessionDialog?.action === 'stop' || sessionDialog?.action === 'end') &&
                waitingQueueTokens.length > 0 &&
                sessionCancelMode === 'selected' &&
                sessionCancelBookingIds.length > 0 &&
                ` & Cancel (${sessionCancelBookingIds.length})`}
            </Button>
          </DialogFooter>
        </DialogContent>
      </Dialog>

      <PriorityCallInDialog
        open={Boolean(priorityToken)}
        token={priorityToken}
        earlierArrivedToken={earliestArrivedQueueToken}
        submitting={savingPriority}
        error={priorityError}
        onOpenChange={(open) => {
          if (!open) {
            setPriorityToken(null);
            setPriorityError(null);
          }
        }}
        onConfirm={handleConfirmPriorityCallIn}
      />

      {/* Stop Online Booking Dialog */}
      <Dialog
        open={stopOnlineModalOpen}
        onOpenChange={(open) => {
          if (!open && !updatingOnlineBooking) {
            setStopOnlineModalOpen(false);
            setOnlineBookingError(null);
          }
        }}
      >
        <DialogContent className="max-w-md rounded-2xl">
          <DialogHeader>
            <DialogTitle className="text-base font-extrabold text-[#172B4D]">
              Stop Online Booking for This Slot
            </DialogTitle>
            <DialogDescription className="text-xs text-[#718096]">
              Patients will not be able to book this slot online or via QR code on{' '}
              <strong>{queueData?.date}</strong>. Existing tokens stay intact, the OPD queue stays open,
              and clinic reception can still add walk-in or phone bookings.
            </DialogDescription>
          </DialogHeader>
          <div className="space-y-3 py-1">
            <div className="space-y-1.5">
              <Label
                htmlFor="doctor-stop-online-reason"
                className="text-xs font-semibold text-[#172B4D]"
              >
                Reason (optional — shown to patients)
              </Label>
              <Input
                id="doctor-stop-online-reason"
                value={stopOnlineReason}
                onChange={(e) => setStopOnlineReason(e.target.value)}
                placeholder="e.g. Walk-in rush, reception booking only"
                maxLength={500}
                className="h-10 rounded-xl text-xs"
                data-testid="input-doctor-stop-online-reason"
              />
            </div>
            {onlineBookingError && (
              <div className="rounded-xl border border-rose-200 bg-rose-50 px-3 py-2 text-xs font-semibold text-rose-700">
                {onlineBookingError}
              </div>
            )}
          </div>
          <DialogFooter>
            <Button
              type="button"
              variant="outline"
              disabled={updatingOnlineBooking}
              onClick={() => setStopOnlineModalOpen(false)}
              className="rounded-xl text-xs"
            >
              Cancel
            </Button>
            <Button
              type="button"
              disabled={updatingOnlineBooking}
              onClick={() => handleUpdateOnlineBooking(false, stopOnlineReason)}
              className="rounded-xl bg-amber-600 text-xs font-semibold text-white hover:bg-amber-700"
              data-testid="button-confirm-doctor-stop-online-booking"
            >
              {updatingOnlineBooking && <Loader2 className="mr-1.5 h-3.5 w-3.5 animate-spin" />}
              Stop Online Booking
            </Button>
          </DialogFooter>
        </DialogContent>
      </Dialog>
      <DoctorManualBookingDialog
        open={bookingDialogOpen}
        onOpenChange={setBookingDialogOpen}
        clinics={overview.clinics}
        doctorName={formatDoctorName(overview.doctor)}
        initialContext={bookingPrefill}
        onBooked={async ({ clinicDoctorId: bookedClinicDocId, branchId: bookedBranchId, bookingDate: bookedDate, slotId: bookedSlotId }) => {
          setTokensRefreshSignal((n) => n + 1);
          setAnalyticsRefreshSignal((n) => n + 1);
          await loadOverview(true);
          if (activeSection === 'patients') {
            await loadPatients();
          } else if (activeSection === 'opd') {
            const sameView =
              bookedClinicDocId === selectedClinic?.clinicDoctorId &&
              (bookedBranchId || '') === (selectedBranchId || '') &&
              bookedDate === opdDate &&
              bookedSlotId === selectedSlotId;
            if (sameView) {
              await loadQueue(bookedSlotId);
            }
          }
        }}
      />
      <DigiQFeedbackModal
        open={dailyFeedbackOpen}
        onOpenChange={setDailyFeedbackOpen}
        role="doctor"
        title="How is DigiQ helping your OPD today?"
        subtitle="Quick daily check-in — your feedback helps us improve your Doctor Portal."
        contextLabel={
          selectedClinic
            ? `${formatDoctorName(overview.doctor)} · ${selectedClinic.clinicName}`
            : formatDoctorName(overview.doctor)
        }
        dismissLabel="Not Today"
        onDismiss={() => {
          doctorFeedbackApi.dismissPrompt().catch(() => {});
        }}
        onSubmit={async ({ rating, comment }) => {
          await doctorFeedbackApi.create({
            rating,
            comment,
            clinicId: selectedClinic?.clinicId ?? null,
            source: 'daily_prompt',
          });
          setFeedbackRefreshSignal((n) => n + 1);
        }}
      />
    </div>
  );
}
