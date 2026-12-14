import { useCallback, useEffect, useMemo, useRef, useState, type FormEvent } from 'react';
import { formatDoctorName } from '@/lib/doctor-name';
import {
  AlertCircle,
  AlertTriangle,
  ArrowRight,
  Ban,
  Building2,
  Calendar,
  CalendarClock,
  CheckCircle2,
  Clock,
  Copy,
  DoorOpen,
  ExternalLink,
  Eye,
  EyeOff,
  Footprints,
  Globe,
  ListOrdered,
  Loader2,
  Mail,
  PauseCircle,
  Phone,
  Play,
  PlayCircle,
  Plus,
  QrCode,
  RefreshCw,
  ShieldAlert,
  Square,
  Stethoscope,
  StopCircle,
  Ticket,
  Tv,
  UserCheck,
  UserPlus,
  UserX,
  XCircle,
} from 'lucide-react';
import { EmptyState, Panel, StatusPill } from '@/components/kit';
import { Button } from '@/components/ui/button';
import { Checkbox } from '@/components/ui/checkbox';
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
import { Textarea } from '@/components/ui/textarea';
import { useToast } from '@/hooks/use-toast';
import {
  buildCheckInKioskUrls,
  buildWaitingRoomDisplayUrls,
  clinicApi,
  ClinicApiError,
  type ActiveOpdItem,
  type ClinicBranch,
  type ClinicDoctor,
  type ClinicMeResponse,
  type ClinicPatientLookupMatch,
  type ClinicQueueSlotSummary,
  type ClinicQueueToken,
  type ClinicSlotQueueResponse,
  type QueueSessionStatus,
  type QueueTokenStatus,
  type QueueSessionCancelMode,
  type DoctorAvailabilityCalendarResponse,
} from '@/lib/clinic-api';
import {
  formatEarlyQueueStartCopy,
  formatIsoDateShort,
  formatSlotRange,
  getOffsetIsoIst,
  getTodayIsoIst,
  addDaysIso,
} from '@/lib/schedule-utils';
import { cn } from '@/lib/utils';

import { QueueCloseCancelOptions } from '@/components/queue-close-cancel-options';
import { PriorityCallInDialog } from '@/components/priority-call-in-dialog';
import { ScanTokenQrDialog } from '@/components/scan-token-qr-dialog';

import { DoctorAvailabilityCalendar } from '@/components/doctor-availability-calendar';

export interface QueueWorkspaceInitialSelection {
  branchId?: string | null;
  doctorId?: string | null;
  date?: string | null;
  slotId?: string | null;
  selectionKey: number;
}

export interface ClinicQueueApiAdapter {
  listActiveOpds?: typeof clinicApi.listActiveOpds;
  getSlotQueue: typeof clinicApi.getSlotQueue;
  getDoctorAvailability: typeof clinicApi.getDoctorAvailability;
  lookupQueuePatient: typeof clinicApi.lookupQueuePatient;
  createManualToken: typeof clinicApi.createManualToken;
  performTokenAction: typeof clinicApi.performTokenAction;
  rescheduleToken?: typeof clinicApi.rescheduleToken;
  updateQueueSessionStatus: typeof clinicApi.updateQueueSessionStatus;
  updateQueueSessionRoom?: typeof clinicApi.updateQueueSessionRoom;
  updateQueueSessionOnlineBooking?: typeof clinicApi.updateQueueSessionOnlineBooking;
  scanTokenQr?: typeof clinicApi.scanTokenQr;
}

type PatientLookupStatus = 'idle' | 'loading' | 'found' | 'not_found';

function normalizeLookupPhoneCandidate(raw: string): string | null {
  const cleaned = raw.trim().replace(/[\s\-()]+/g, '');
  if (!cleaned) return null;
  if (cleaned.startsWith('+')) {
    const digits = cleaned.slice(1);
    return /^\d{10,15}$/.test(digits) ? `+${digits}` : null;
  }
  let candidate = cleaned;
  if (candidate.startsWith('0') && candidate.length === 11 && /^\d{11}$/.test(candidate)) {
    candidate = candidate.slice(1);
  }
  if (candidate.length === 10 && /^[6-9]\d{9}$/.test(candidate)) {
    return `+91${candidate}`;
  }
  if (candidate.length === 12 && candidate.startsWith('91') && /^\d{12}$/.test(candidate)) {
    return `+${candidate}`;
  }
  return null;
}

function normalizeGenderOption(raw: string | null | undefined): string {
  if (!raw) return '';
  const lower = raw.trim().toLowerCase();
  if (lower === 'male' || lower === 'm') return 'Male';
  if (lower === 'female' || lower === 'f') return 'Female';
  if (lower === 'other' || lower === 'o') return 'Other';
  return '';
}

interface ClinicQueueWorkspaceProps {
  me: ClinicMeResponse;
  doctors: ClinicDoctor[];
  branches: ClinicBranch[];
  initialSelection?: QueueWorkspaceInitialSelection | null;
  api?: ClinicQueueApiAdapter;
  canEdit?: boolean;
}

const TOKEN_STATUS_META: Record<
  QueueTokenStatus,
  { label: string; className: string }
> = {
  booked: {
    label: 'Booked',
    className: 'border-slate-200 bg-slate-50 text-slate-700',
  },
  checked_in: {
    label: 'Arrived',
    className: 'border-sky-200 bg-sky-50 text-sky-700',
  },
  in_consultation: {
    label: 'In Consultation',
    className: 'border-indigo-200 bg-indigo-50 text-indigo-700',
  },
  completed: {
    label: 'Completed',
    className: 'border-emerald-200 bg-emerald-50 text-emerald-700',
  },
  missed: {
    label: 'Missed (Requeued)',
    className: 'border-amber-200 bg-amber-50 text-amber-800',
  },
  cancelled: {
    label: 'Cancelled',
    className: 'border-rose-200 bg-rose-50 text-rose-700',
  },
  no_show: {
    label: 'No Show',
    className: 'border-rose-200 bg-rose-50 text-rose-700',
  },
};

const SESSION_META: Record<
  QueueSessionStatus,
  { label: string; bannerClass: string; badgeTone: 'teal' | 'warning' | 'failure' | 'navy' }
> = {
  active: {
    label: 'Queue Active',
    bannerClass: 'border-emerald-200 bg-emerald-50/70 text-emerald-900',
    badgeTone: 'teal',
  },
  paused: {
    label: 'Queue Paused',
    bannerClass: 'border-amber-200 bg-amber-50/80 text-amber-950',
    badgeTone: 'warning',
  },
  stopped: {
    label: 'Queue Stopped',
    bannerClass: 'border-rose-200 bg-rose-50/80 text-rose-950',
    badgeTone: 'failure',
  },
  ended: {
    label: 'Queue Ended',
    bannerClass: 'border-slate-300 bg-slate-100/90 text-slate-800',
    badgeTone: 'navy',
  },
};

export function isFinishedQueueTokenStatus(status: QueueTokenStatus | string): boolean {
  return status === 'completed' || status === 'cancelled' || status === 'no_show';
}

export const SESSION_REASON_PRESETS: Record<'pause' | 'stop' | 'end', string[]> = {
  pause: [
    'Doctor attending an urgent emergency case',
    'Short 15-minute break — resuming shortly',
    'Brief clinical delay — please wait in lobby',
  ],
  stop: [
    'Doctor unavailable for remaining slot',
    'OPD registrations closed early due to emergency',
    'Slot capacity reached — no further online bookings',
  ],
  end: [
    'All scheduled consultations completed for this slot',
    'OPD session concluded for this time window',
    'Doctor finished clinic hours for this slot',
  ],
};

export function ClinicQueueWorkspace({
  me,
  doctors,
  branches,
  initialSelection,
  api,
  canEdit = true,
}: ClinicQueueWorkspaceProps) {
  const queueApi = api ?? clinicApi;
  const { toast } = useToast();
  const isGroup = me.clinic.clinicType === 'group';
  const isBranchSession = me.sessionScope === 'branch' && Boolean(me.branch);
  const lockedBranchId = isBranchSession && me.branch ? me.branch.id : null;

  // Filter selections
  const [selectedBranchId, setSelectedBranchId] = useState<string>(() => {
    if (lockedBranchId) return lockedBranchId;
    if (initialSelection?.branchId) return initialSelection.branchId;
    if (isGroup && branches.length > 0) {
      return branches.find((b) => b.isPrimary)?.id ?? branches[0].id;
    }
    return '';
  });

  // Keep selectedBranchId synced when branches load
  useEffect(() => {
    if (lockedBranchId) {
      setSelectedBranchId(lockedBranchId);
      return;
    }
    if (isGroup && branches.length > 0 && !selectedBranchId) {
      setSelectedBranchId(branches.find((b) => b.isPrimary)?.id ?? branches[0].id);
    }
  }, [lockedBranchId, isGroup, branches, selectedBranchId]);

  // Filter doctors for selected branch
  const scopedDoctors = useMemo(() => {
    const activeDocs = doctors.filter((d) => d.status === 'active');
    const source = activeDocs.length > 0 ? activeDocs : doctors;
    if (!isGroup || !selectedBranchId) return source;
    return source.filter((doc) => {
      const mappedIds = (doc.branchMappings || []).map((m) => m.branchId);
      return mappedIds.includes(selectedBranchId) || doc.branchId === selectedBranchId;
    });
  }, [doctors, isGroup, selectedBranchId]);

  const [selectedDoctorId, setSelectedDoctorId] = useState<string>(
    () => initialSelection?.doctorId || '',
  );
  const [selectedDate, setSelectedDate] = useState<string>(
    () => initialSelection?.date || getTodayIsoIst(),
  );
  const [selectedSlotId, setSelectedSlotId] = useState<string>(
    () => initialSelection?.slotId || '',
  );
  const [showEndedSlots, setShowEndedSlots] = useState(false);
  const [hideFinishedTokens, setHideFinishedTokens] = useState(false);
  const hasManualSelectionRef = useRef<boolean>(
    Boolean(initialSelection?.doctorId || initialSelection?.slotId),
  );

  // Sync external deep-link selection (e.g. from Dashboard Direct Queue Access)
  useEffect(() => {
    if (!initialSelection) return;
    if (initialSelection.doctorId || initialSelection.slotId) {
      hasManualSelectionRef.current = true;
    }
    if (!lockedBranchId && initialSelection.branchId) {
      setSelectedBranchId(initialSelection.branchId);
    }
    if (initialSelection.doctorId) {
      setSelectedDoctorId(initialSelection.doctorId);
    }
    if (initialSelection.date) {
      setSelectedDate(initialSelection.date);
    }
    if (initialSelection.slotId !== undefined) {
      setSelectedSlotId(initialSelection.slotId || '');
    }
  }, [initialSelection, lockedBranchId]);

  // Reset ended-slots toggle when changing date or doctor
  useEffect(() => {
    setShowEndedSlots(false);
  }, [selectedDate, selectedDoctorId]);

  // Auto-select first doctor in scope
  useEffect(() => {
    if (scopedDoctors.length === 0) {
      setSelectedDoctorId('');
      return;
    }
    if (!scopedDoctors.some((d) => d.id === selectedDoctorId)) {
      setSelectedDoctorId(scopedDoctors[0].id);
      setSelectedSlotId('');
    }
  }, [scopedDoctors, selectedDoctorId]);

  // Queue data state
  const [queueData, setQueueData] = useState<ClinicSlotQueueResponse | null>(null);
  const [loadingQueue, setLoadingQueue] = useState(false);
  const [queueError, setQueueError] = useState<string | null>(null);
  const [actioningTokenId, setActioningTokenId] = useState<string | null>(null);
  const [savingRoom, setSavingRoom] = useState(false);
  const [roomError, setRoomError] = useState<string | null>(null);
  const [notifyOnRoomSwitch, setNotifyOnRoomSwitch] = useState(false);

  // Concurrent Active OPDs switcher state (Clinic Portal & Front Desk mode)
  const listActiveOpdsFn = queueApi.listActiveOpds;
  const showActiveOpdsBar = Boolean(listActiveOpdsFn);
  const [activeOpds, setActiveOpds] = useState<ActiveOpdItem[]>([]);
  const [loadingActiveOpds, setLoadingActiveOpds] = useState(false);

  const loadActiveOpds = useCallback(async () => {
    if (!listActiveOpdsFn) return;
    setLoadingActiveOpds(true);
    try {
      const res = await listActiveOpdsFn({
        date: selectedDate,
        branchId: isGroup ? (lockedBranchId || null) : null,
      });
      const fetchedOpds = res.opds || [];
      setActiveOpds(fetchedOpds);
      if (!hasManualSelectionRef.current && fetchedOpds.length > 0) {
        const preferred =
          fetchedOpds.find(
            (o) =>
              o.windowState === 'live' &&
              !o.isUnavailable &&
              o.sessionStatus !== 'stopped' &&
              o.sessionStatus !== 'ended',
          ) ??
          fetchedOpds.find((o) => o.windowState === 'live') ??
          fetchedOpds[0];
        if (preferred) {
          hasManualSelectionRef.current = true;
          if (!lockedBranchId && isGroup && preferred.branchId) {
            setSelectedBranchId(preferred.branchId);
          }
          setSelectedDoctorId(preferred.doctorId);
          setSelectedSlotId(preferred.slotId);
        }
      }
    } catch {
      // Non-fatal: keep previous switcher state
    } finally {
      setLoadingActiveOpds(false);
    }
  }, [listActiveOpdsFn, selectedDate, isGroup, lockedBranchId]);

  useEffect(() => {
    loadActiveOpds();
  }, [loadActiveOpds]);

  function handleSelectActiveOpd(opd: ActiveOpdItem) {
    hasManualSelectionRef.current = true;
    if (!lockedBranchId && isGroup && opd.branchId && opd.branchId !== selectedBranchId) {
      setSelectedBranchId(opd.branchId);
    }
    setSelectedDoctorId(opd.doctorId);
    setSelectedSlotId(opd.slotId);
  }

  // Manual token / 3-month advance booking modal state
  const [manualModalOpen, setManualModalOpen] = useState(false);
  const [manualBranchId, setManualBranchId] = useState<string>('');
  const [manualDoctorId, setManualDoctorId] = useState<string>('');
  const [manualDate, setManualDate] = useState<string>(() => getTodayIsoIst());
  const [manualSlots, setManualSlots] = useState<ClinicQueueSlotSummary[]>([]);
  const [manualSlotDayOfWeek, setManualSlotDayOfWeek] = useState<string>('');
  const [loadingManualSlots, setLoadingManualSlots] = useState(false);
  const [manualSlotsError, setManualSlotsError] = useState<string | null>(null);
  const [manualAvailability, setManualAvailability] =
    useState<DoctorAvailabilityCalendarResponse | null>(null);
  const [loadingManualAvailability, setLoadingManualAvailability] = useState(false);
  const [manualAvailabilityError, setManualAvailabilityError] = useState<string | null>(null);
  const [manualAvailabilityRetryKey, setManualAvailabilityRetryKey] = useState(0);
  const [manualSlotId, setManualSlotId] = useState<string>('');
  const [manualSource, setManualSource] = useState<'walk_in' | 'phone'>('walk_in');
  const [manualName, setManualName] = useState('');
  const [manualPhone, setManualPhone] = useState('');
  const [manualEmail, setManualEmail] = useState('');
  const [manualAge, setManualAge] = useState('');
  const [manualGender, setManualGender] = useState('');
  const [manualNotes, setManualNotes] = useState('');
  const [manualMarkArrived, setManualMarkArrived] = useState(true);
  const [manualNeedsOverride, setManualNeedsOverride] = useState(false);
  const [manualConfirmOverbook, setManualConfirmOverbook] = useState(false);
  const [manualOverbookReason, setManualOverbookReason] = useState('');
  const [manualError, setManualError] = useState<string | null>(null);
  const [savingManual, setSavingManual] = useState(false);
  const [patientLookupStatus, setPatientLookupStatus] = useState<PatientLookupStatus>('idle');
  const [matchedPatient, setMatchedPatient] = useState<ClinicPatientLookupMatch | null>(null);
  const patientLookupReqIdRef = useRef(0);
  const lastAutofilledPhoneRef = useRef<string | null>(null);

  // Session control modal state
  const [sessionAction, setSessionAction] = useState<'pause' | 'stop' | 'end' | null>(null);
  const [sessionReason, setSessionReason] = useState('');
  const [sessionCancelMode, setSessionCancelMode] = useState<QueueSessionCancelMode>('none');
  const [sessionCancelBookingIds, setSessionCancelBookingIds] = useState<string[]>([]);
  const [savingSession, setSavingSession] = useState(false);
  const [sessionError, setSessionError] = useState<string | null>(null);

  // Per-date online booking control modal state
  const [stopOnlineModalOpen, setStopOnlineModalOpen] = useState(false);
  const [stopOnlineReason, setStopOnlineReason] = useState('');
  const [savingOnlineBooking, setSavingOnlineBooking] = useState(false);
  const [onlineBookingError, setOnlineBookingError] = useState<string | null>(null);

  // Mark Late & Insert Position modal state
  const [lateToken, setLateToken] = useState<ClinicQueueToken | null>(null);
  const [lateTargetPos, setLateTargetPos] = useState<string>('1');
  const [savingLate, setSavingLate] = useState(false);
  const [lateError, setLateError] = useState<string | null>(null);

  // Priority Call In (out-of-sequence override) modal state
  const [priorityToken, setPriorityToken] = useState<ClinicQueueToken | null>(null);
  const [savingPriority, setSavingPriority] = useState(false);
  const [priorityError, setPriorityError] = useState<string | null>(null);

  // Reschedule Appointment modal state
  const [rescheduleToken, setRescheduleToken] = useState<ClinicQueueToken | null>(null);
  const [rescheduleDate, setRescheduleDate] = useState<string>(() => getTodayIsoIst());
  const [rescheduleSlots, setRescheduleSlots] = useState<ClinicQueueSlotSummary[]>([]);
  const [rescheduleDayOfWeek, setRescheduleDayOfWeek] = useState<string>('');
  const [loadingRescheduleSlots, setLoadingRescheduleSlots] = useState(false);
  const [rescheduleSlotId, setRescheduleSlotId] = useState<string>('');
  const [rescheduleReason, setRescheduleReason] = useState<string>('');
  const [rescheduleNeedsOverride, setRescheduleNeedsOverride] = useState(false);
  const [rescheduleConfirmOverbook, setRescheduleConfirmOverbook] = useState(false);
  const [rescheduleOverbookReason, setRescheduleOverbookReason] = useState('');
  const [rescheduleError, setRescheduleError] = useState<string | null>(null);
  const [savingReschedule, setSavingReschedule] = useState(false);

  const loadQueue = useCallback(
    async (opts?: { slotIdOverride?: string | null; silent?: boolean }) => {
      if (!selectedDoctorId) {
        setQueueData(null);
        return;
      }
      if (!opts?.silent) setLoadingQueue(true);
      setQueueError(null);
      try {
        const res = await queueApi.getSlotQueue({
          doctorId: selectedDoctorId,
          date: selectedDate,
          slotId: opts?.slotIdOverride !== undefined ? opts.slotIdOverride : selectedSlotId || null,
          branchId: isGroup ? selectedBranchId || null : null,
        });
        setQueueData(res);
        if (res.selectedSlot && res.selectedSlot.id !== selectedSlotId) {
          setSelectedSlotId(res.selectedSlot.id);
        } else if (!res.selectedSlot && selectedSlotId) {
          setSelectedSlotId('');
        }
      } catch (err) {
        setQueueError(err instanceof Error ? err.message : 'Unable to load slot queue.');
      } finally {
        if (!opts?.silent) setLoadingQueue(false);
      }
    },
    [queueApi, selectedDoctorId, selectedDate, selectedSlotId, isGroup, selectedBranchId],
  );

  useEffect(() => {
    loadQueue();
  }, [loadQueue]);

  const waitingTokens = useMemo(
    () =>
      (queueData?.tokens || []).filter(
        (t) => t.status === 'booked' || t.status === 'checked_in' || t.status === 'missed',
      ),
    [queueData],
  );

  const finishedTokensCount = useMemo(
    () => (queueData?.tokens || []).filter((t) => isFinishedQueueTokenStatus(t.status)).length,
    [queueData],
  );

  const visibleQueueTokens = useMemo(
    () =>
      hideFinishedTokens
        ? (queueData?.tokens || []).filter((t) => !isFinishedQueueTokenStatus(t.status))
        : queueData?.tokens || [],
    [queueData, hideFinishedTokens],
  );

  const todayIso = getTodayIsoIst();
  const bookingMinDate = queueData?.bookingWindow?.minDate || todayIso;
  const bookingMaxDate = queueData?.bookingWindow?.maxDate || getOffsetIsoIst(90);
  const bookingMaxAdvanceDays = queueData?.bookingWindow?.maxAdvanceDays ?? 90;

  const manualScopedDoctors = useMemo(() => {
    const activeDocs = doctors.filter((d) => d.status === 'active');
    const source = activeDocs.length > 0 ? activeDocs : doctors;
    if (!isGroup || !manualBranchId) return source;
    return source.filter((doc) => {
      const mappedIds = (doc.branchMappings || []).map((m) => m.branchId);
      return mappedIds.includes(manualBranchId) || doc.branchId === manualBranchId;
    });
  }, [doctors, isGroup, manualBranchId]);

  const selectedManualDoctor = useMemo(
    () =>
      manualScopedDoctors.find((d) => d.id === manualDoctorId) ||
      doctors.find((d) => d.id === manualDoctorId) ||
      null,
    [manualScopedDoctors, doctors, manualDoctorId],
  );

  const selectedManualSlot = useMemo(
    () => manualSlots.find((s) => s.id === manualSlotId) || null,
    [manualSlots, manualSlotId],
  );

  const isManualFutureDate = Boolean(manualDate && manualDate > bookingMinDate);

  function isSlotBookable(slot: ClinicQueueSlotSummary): boolean {
    return (
      !slot.isPast &&
      !slot.isUnavailable &&
      slot.queueStatus !== 'stopped' &&
      slot.queueStatus !== 'ended'
    );
  }

  // Keep manualDoctorId valid when manualBranchId changes inside modal
  useEffect(() => {
    if (!manualModalOpen) return;
    if (manualScopedDoctors.length === 0) {
      setManualDoctorId('');
      return;
    }
    if (!manualScopedDoctors.some((d) => d.id === manualDoctorId)) {
      setManualDoctorId(manualScopedDoctors[0].id);
      setManualSlotId('');
    }
  }, [manualModalOpen, manualScopedDoctors, manualDoctorId]);

  // Load 90-day doctor availability summary for the selected branch & doctor inside the booking dialog
  useEffect(() => {
    if (!manualModalOpen) return;
    if (!manualDoctorId) {
      setManualAvailability(null);
      setManualAvailabilityError(null);
      setLoadingManualAvailability(false);
      return;
    }

    const controller = new AbortController();
    let cancelled = false;
    setLoadingManualAvailability(true);
    setManualAvailabilityError(null);

    queueApi
      .getDoctorAvailability(
        {
          doctorId: manualDoctorId,
          branchId: isGroup ? manualBranchId || null : null,
          days: bookingMaxAdvanceDays,
        },
        { signal: controller.signal },
      )
      .then((res) => {
        if (cancelled) return;
        setManualAvailability(res);
      })
      .catch((err) => {
        if (cancelled || controller.signal.aborted) return;
        setManualAvailability(null);
        setManualAvailabilityError(
          err instanceof Error ? err.message : 'Unable to load 90-day doctor availability.',
        );
      })
      .finally(() => {
        if (!cancelled) setLoadingManualAvailability(false);
      });

    return () => {
      cancelled = true;
      controller.abort();
    };
  }, [
    manualModalOpen,
    manualBranchId,
    manualDoctorId,
    bookingMaxAdvanceDays,
    isGroup,
    queueApi,
    manualAvailabilityRetryKey,
  ]);

  // Load slots for the selected branch, doctor, and date inside the booking dialog
  useEffect(() => {
    if (!manualModalOpen) return;
    if (!manualDoctorId || !manualDate) {
      setManualSlots([]);
      setManualSlotDayOfWeek('');
      setManualSlotId('');
      setManualSlotsError(null);
      return;
    }
    if (manualDate < bookingMinDate || manualDate > bookingMaxDate) {
      setManualSlots([]);
      setManualSlotDayOfWeek('');
      setManualSlotId('');
      setManualNeedsOverride(false);
      setManualSlotsError(
        `Please pick a date between ${formatIsoDateShort(bookingMinDate)} and ${formatIsoDateShort(bookingMaxDate)} (up to ${bookingMaxAdvanceDays} days ahead).`,
      );
      return;
    }

    let cancelled = false;
    setLoadingManualSlots(true);
    setManualSlotsError(null);

    queueApi
      .getSlotQueue({
        doctorId: manualDoctorId,
        date: manualDate,
        branchId: isGroup ? manualBranchId || null : null,
      })
      .then((res) => {
        if (cancelled) return;
        const slots = res.availableSlots || [];
        setManualSlots(slots);
        setManualSlotDayOfWeek(res.dayOfWeek || '');
        setManualSlotId((prevSlotId) => {
          const prevValid = slots.find((s) => s.id === prevSlotId && isSlotBookable(s));
          const chosen = prevValid || slots.find((s) => isSlotBookable(s)) || null;
          const isFull = Boolean(
            chosen && chosen.totalSpots > 0 && chosen.bookedCount >= chosen.totalSpots,
          );
          setManualNeedsOverride(isFull);
          setManualConfirmOverbook(false);
          setManualOverbookReason('');
          return chosen?.id || '';
        });
      })
      .catch((err) => {
        if (cancelled) return;
        setManualSlots([]);
        setManualSlotDayOfWeek('');
        setManualSlotId('');
        setManualNeedsOverride(false);
        setManualSlotsError(
          err instanceof Error ? err.message : 'Unable to load slots for this date.',
        );
      })
      .finally(() => {
        if (!cancelled) setLoadingManualSlots(false);
      });

    return () => {
      cancelled = true;
    };
  }, [
    manualModalOpen,
    manualBranchId,
    manualDoctorId,
    manualDate,
    bookingMinDate,
    bookingMaxDate,
    bookingMaxAdvanceDays,
    isGroup,
    queueApi,
  ]);

  // Debounced returning-patient lookup by exact normalized mobile number
  useEffect(() => {
    if (!manualModalOpen) {
      patientLookupReqIdRef.current += 1;
      lastAutofilledPhoneRef.current = null;
      setPatientLookupStatus('idle');
      setMatchedPatient(null);
      return;
    }

    const normalizedPhone = normalizeLookupPhoneCandidate(manualPhone);

    if (lastAutofilledPhoneRef.current && lastAutofilledPhoneRef.current !== normalizedPhone) {
      lastAutofilledPhoneRef.current = null;
      setManualName('');
      setManualEmail('');
      setManualAge('');
      setManualGender('');
    }

    if (!normalizedPhone) {
      patientLookupReqIdRef.current += 1;
      setPatientLookupStatus('idle');
      setMatchedPatient(null);
      return;
    }

    if (normalizedPhone === lastAutofilledPhoneRef.current) {
      return;
    }

    const requestId = ++patientLookupReqIdRef.current;
    const controller = new AbortController();
    setPatientLookupStatus('loading');
    setMatchedPatient(null);

    const timer = window.setTimeout(() => {
      queueApi
        .lookupQueuePatient(normalizedPhone, { signal: controller.signal })
        .then((res) => {
          if (patientLookupReqIdRef.current !== requestId) return;
          if (res.found && res.patient) {
            lastAutofilledPhoneRef.current = res.phone || normalizedPhone;
            setMatchedPatient(res.patient);
            setPatientLookupStatus('found');
            setManualName(res.patient.fullName || '');
            setManualEmail(res.patient.email || '');
            setManualAge(res.patient.age != null ? String(res.patient.age) : '');
            setManualGender(normalizeGenderOption(res.patient.gender));
          } else {
            setMatchedPatient(null);
            setPatientLookupStatus('not_found');
          }
        })
        .catch((err) => {
          if (controller.signal.aborted || patientLookupReqIdRef.current !== requestId) return;
          console.warn('Patient lookup failed:', err);
          setMatchedPatient(null);
          setPatientLookupStatus('idle');
        });
    }, 250);

    return () => {
      window.clearTimeout(timer);
      controller.abort();
    };
  }, [manualModalOpen, manualPhone, queueApi]);

  function openManualTokenModal(defaultSource: 'walk_in' | 'phone' = 'walk_in') {
    if (!canEdit) return;
    const initialBranch =
      lockedBranchId ||
      selectedBranchId ||
      (isGroup && branches.length > 0
        ? (branches.find((b) => b.isPrimary)?.id ?? branches[0].id)
        : '');

    const activeDocs = doctors.filter((d) => d.status === 'active');
    const sourceDocs = activeDocs.length > 0 ? activeDocs : doctors;
    const branchDocs =
      isGroup && initialBranch
        ? sourceDocs.filter((doc) => {
            const mappedIds = (doc.branchMappings || []).map((m) => m.branchId);
            return mappedIds.includes(initialBranch) || doc.branchId === initialBranch;
          })
        : sourceDocs;

    const initialDoctor =
      (selectedDoctorId && branchDocs.some((d) => d.id === selectedDoctorId)
        ? selectedDoctorId
        : branchDocs[0]?.id || doctors[0]?.id) || '';

    const initialDate =
      selectedDate >= bookingMinDate && selectedDate <= bookingMaxDate
        ? selectedDate
        : bookingMinDate;
    const isFuture = initialDate > bookingMinDate;
    const initialSource: 'walk_in' | 'phone' = isFuture ? 'phone' : defaultSource;

    const sameWorkspaceTarget =
      initialBranch === selectedBranchId &&
      initialDoctor === selectedDoctorId &&
      initialDate === selectedDate;
    const initialSlotId =
      sameWorkspaceTarget && queueData?.selectedSlot && isSlotBookable(queueData.selectedSlot)
        ? queueData.selectedSlot.id
        : '';

    setManualBranchId(initialBranch);
    setManualDoctorId(initialDoctor);
    setManualDate(initialDate);
    setManualSlotId(initialSlotId);
    setManualSlots([]);
    setManualSlotDayOfWeek('');
    setManualSlotsError(null);
    setManualAvailability(null);
    setManualAvailabilityError(null);
    setManualSource(initialSource);
    setManualName('');
    setManualPhone('');
    setManualEmail('');
    setManualAge('');
    setManualGender('');
    setManualNotes('');
    setManualMarkArrived(!isFuture && initialSource === 'walk_in');
    setManualNeedsOverride(false);
    setManualConfirmOverbook(false);
    setManualOverbookReason('');
    setManualError(null);
    patientLookupReqIdRef.current += 1;
    lastAutofilledPhoneRef.current = null;
    setPatientLookupStatus('idle');
    setMatchedPatient(null);
    setManualModalOpen(true);
  }

  function handleManualDateChange(newDate: string) {
    if (!newDate) return;
    setManualDate(newDate);
    setManualSlotId('');
    setManualError(null);
    if (newDate > bookingMinDate) {
      setManualSource('phone');
      setManualMarkArrived(false);
    } else if (newDate === bookingMinDate && manualSource === 'walk_in') {
      setManualMarkArrived(true);
    }
  }

  function handleSelectManualSlot(slot: ClinicQueueSlotSummary) {
    if (!isSlotBookable(slot)) return;
    setManualSlotId(slot.id);
    const isFull = slot.totalSpots > 0 && slot.bookedCount >= slot.totalSpots;
    setManualNeedsOverride(isFull);
    setManualConfirmOverbook(false);
    setManualOverbookReason('');
    setManualError(null);
  }

  async function handleManualTokenSubmit(e: FormEvent) {
    e.preventDefault();
    setManualError(null);

    if (!manualDoctorId) {
      setManualError('Please select a doctor.');
      return;
    }
    if (!manualDate || manualDate < bookingMinDate || manualDate > bookingMaxDate) {
      setManualError(
        `Please select a date between ${formatIsoDateShort(bookingMinDate)} and ${formatIsoDateShort(bookingMaxDate)}.`,
      );
      return;
    }
    if (!selectedManualSlot || !isSlotBookable(selectedManualSlot)) {
      setManualError('Please select an available OPD time slot.');
      return;
    }
    if (manualName.trim().length < 2) {
      setManualError('Patient full name is required (at least 2 characters).');
      return;
    }
    if (manualPhone.trim().length < 10) {
      setManualError('Please enter a valid 10-digit mobile number.');
      return;
    }
    const trimmedEmail = manualEmail.trim();
    if (trimmedEmail && !/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(trimmedEmail)) {
      setManualError('Please enter a valid patient email address.');
      return;
    }
    if (manualNeedsOverride && !manualConfirmOverbook) {
      setManualError('Please confirm the capacity override checkbox to issue an overbooked token.');
      return;
    }

    setSavingManual(true);
    try {
      const res = await queueApi.createManualToken({
        doctorId: manualDoctorId,
        branchId: isGroup ? manualBranchId || null : null,
        bookingDate: manualDate,
        slotId: selectedManualSlot.id,
        bookingSource: manualSource,
        patientName: manualName.trim(),
        patientPhone: manualPhone.trim(),
        patientEmail: trimmedEmail || null,
        patientAge: manualAge.trim() ? Number(manualAge) : null,
        patientGender: manualGender || null,
        notes: manualNotes.trim() || null,
        markArrived: isManualFutureDate ? false : manualMarkArrived,
        confirmOverbook: manualConfirmOverbook,
        overbookReason: manualConfirmOverbook ? manualOverbookReason.trim() || null : null,
      });
      toast({
        title: `Token ${res.token.tokenCode} issued`,
        description: `${res.token.patientName} · ${formatIsoDateShort(res.token.bookingDate)} · Tentative ${res.token.tentativeTimeDisplay} (${res.token.arrivalNotice})`,
      });
      setManualModalOpen(false);

      const sameView =
        (!isGroup || lockedBranchId || manualBranchId === selectedBranchId) &&
        manualDoctorId === selectedDoctorId &&
        manualDate === selectedDate &&
        selectedManualSlot.id === selectedSlotId;

      if (sameView) {
        await Promise.all([loadQueue({ silent: true }), loadActiveOpds()]);
      } else {
        if (isGroup && !lockedBranchId && manualBranchId && manualBranchId !== selectedBranchId) {
          setSelectedBranchId(manualBranchId);
        }
        setSelectedDoctorId(manualDoctorId);
        setSelectedDate(manualDate);
        setSelectedSlotId(selectedManualSlot.id);
      }
    } catch (err) {
      if (err instanceof ClinicApiError && err.code === 'SLOT_CAPACITY_REACHED') {
        setManualNeedsOverride(true);
        setManualError(err.message);
      } else {
        setManualError(err instanceof Error ? err.message : 'Could not issue manual token.');
      }
    } finally {
      setSavingManual(false);
    }
  }

  async function handleTokenAction(
    token: ClinicQueueToken,
    action: 'arrived' | 'start_consultation' | 'complete' | 'missed' | 'cancel',
  ) {
    setActioningTokenId(token.id);
    try {
      const res = await queueApi.performTokenAction(token.id, { action });
      toast({
        title: res.message,
      });
      await Promise.all([loadQueue({ silent: true }), loadActiveOpds()]);
    } catch (err) {
      toast({
        variant: 'destructive',
        title: 'Queue action failed',
        description: err instanceof Error ? err.message : 'Please try again.',
      });
    } finally {
      setActioningTokenId(null);
    }
  }

  function openLateInsertDialog(token: ClinicQueueToken) {
    setLateToken(token);
    setLateTargetPos(String(token.waitingPosition ?? 1));
    setLateError(null);
  }

  function openPriorityCallInDialog(token: ClinicQueueToken) {
    setPriorityToken(token);
    setPriorityError(null);
  }

  async function handleConfirmPriorityCallIn(reason: string) {
    if (!priorityToken) return;
    setSavingPriority(true);
    setPriorityError(null);
    setActioningTokenId(priorityToken.id);
    try {
      const res = await queueApi.performTokenAction(priorityToken.id, {
        action: 'start_consultation',
        priorityOverride: true,
        reason,
      });
      toast({
        title: res.message,
        description: `Reason logged: ${reason}`,
      });
      setPriorityToken(null);
      await Promise.all([loadQueue({ silent: true }), loadActiveOpds()]);
    } catch (err) {
      setPriorityError(
        err instanceof Error ? err.message : 'Unable to call patient in via priority override.',
      );
    } finally {
      setSavingPriority(false);
      setActioningTokenId(null);
    }
  }

  function isSameScheduleSlot(
    token: ClinicQueueToken | null,
    targetDate: string,
    slot: ClinicQueueSlotSummary,
  ): boolean {
    if (!token) return false;
    return (
      token.bookingDate === targetDate &&
      token.slotStartTime === slot.startTime &&
      token.slotEndTime === slot.endTime
    );
  }

  function isSlotEligibleForReschedule(
    token: ClinicQueueToken | null,
    targetDate: string,
    slot: ClinicQueueSlotSummary,
  ): boolean {
    if (isSameScheduleSlot(token, targetDate, slot)) return false;
    if (slot.isPast) return false;
    if (slot.isUnavailable) return false;
    if (slot.queueStatus === 'stopped' || slot.queueStatus === 'ended') return false;
    return true;
  }

  const loadRescheduleSlotsForDate = useCallback(
    async (dateIso: string, token: ClinicQueueToken) => {
      if (!selectedDoctorId) return;
      setLoadingRescheduleSlots(true);
      setRescheduleError(null);
      setRescheduleNeedsOverride(false);
      setRescheduleConfirmOverbook(false);
      setRescheduleOverbookReason('');
      try {
        const res = await queueApi.getSlotQueue({
          doctorId: selectedDoctorId,
          date: dateIso,
          branchId: isGroup ? selectedBranchId || null : null,
        });
        setRescheduleSlots(res.availableSlots);
        setRescheduleDayOfWeek(res.dayOfWeek);
        const firstEligible = res.availableSlots.find((s) =>
          isSlotEligibleForReschedule(token, dateIso, s),
        );
        if (firstEligible) {
          setRescheduleSlotId(firstEligible.id);
          const isFull =
            firstEligible.totalSpots > 0 && firstEligible.bookedCount >= firstEligible.totalSpots;
          setRescheduleNeedsOverride(isFull);
        } else {
          setRescheduleSlotId('');
        }
      } catch (err) {
        setRescheduleSlots([]);
        setRescheduleSlotId('');
        setRescheduleError(
          err instanceof Error ? err.message : 'Unable to load available slots for this date.',
        );
      } finally {
        setLoadingRescheduleSlots(false);
      }
    },
    [queueApi, selectedDoctorId, isGroup, selectedBranchId],
  );

  function openRescheduleDialog(token: ClinicQueueToken) {
    const todayIso = getTodayIsoIst();
    const initialDate = token.bookingDate >= todayIso ? token.bookingDate : todayIso;
    setRescheduleToken(token);
    setRescheduleDate(initialDate);
    setRescheduleSlots([]);
    setRescheduleSlotId('');
    setRescheduleReason('');
    setRescheduleNeedsOverride(false);
    setRescheduleConfirmOverbook(false);
    setRescheduleOverbookReason('');
    setRescheduleError(null);
    void loadRescheduleSlotsForDate(initialDate, token);
  }

  function handleRescheduleDateChange(newDate: string) {
    if (!newDate || !rescheduleToken) return;
    setRescheduleDate(newDate);
    setRescheduleSlotId('');
    void loadRescheduleSlotsForDate(newDate, rescheduleToken);
  }

  function handleSelectRescheduleSlot(slot: ClinicQueueSlotSummary) {
    if (!isSlotEligibleForReschedule(rescheduleToken, rescheduleDate, slot)) return;
    setRescheduleSlotId(slot.id);
    const isFull = slot.totalSpots > 0 && slot.bookedCount >= slot.totalSpots;
    setRescheduleNeedsOverride(isFull);
    setRescheduleConfirmOverbook(false);
    setRescheduleOverbookReason('');
    setRescheduleError(null);
  }

  async function handleRescheduleSubmit(e: FormEvent) {
    e.preventDefault();
    if (!rescheduleToken || !queueApi.rescheduleToken) return;
    setRescheduleError(null);

    if (!rescheduleDate) {
      setRescheduleError('Please select a new appointment date.');
      return;
    }
    if (!rescheduleSlotId) {
      setRescheduleError('Please select an available time slot.');
      return;
    }
    if (rescheduleNeedsOverride && !rescheduleConfirmOverbook) {
      setRescheduleError(
        'Please confirm the capacity override checkbox to reschedule into this full slot.',
      );
      return;
    }

    setSavingReschedule(true);
    try {
      const res = await queueApi.rescheduleToken(rescheduleToken.id, {
        bookingDate: rescheduleDate,
        slotId: rescheduleSlotId,
        reason: rescheduleReason.trim() || null,
        confirmOverbook: rescheduleConfirmOverbook,
        overbookReason: rescheduleConfirmOverbook ? rescheduleOverbookReason.trim() || null : null,
      });
      toast({
        title: `Appointment rescheduled to ${res.token.tokenCode}`,
        description: res.message,
      });
      setRescheduleToken(null);
      await Promise.all([loadQueue({ silent: true }), loadActiveOpds()]);
    } catch (err) {
      if (err instanceof ClinicApiError && err.code === 'SLOT_CAPACITY_REACHED') {
        setRescheduleNeedsOverride(true);
        setRescheduleError(err.message);
      } else {
        setRescheduleError(
          err instanceof Error ? err.message : 'Could not reschedule appointment.',
        );
      }
    } finally {
      setSavingReschedule(false);
    }
  }

  async function handleLateInsertSubmit(e: FormEvent) {
    e.preventDefault();
    if (!lateToken) return;
    const pos = Number(lateTargetPos);
    if (!Number.isInteger(pos) || pos < 1) {
      setLateError('Enter a valid waiting queue position (1 or greater).');
      return;
    }
    setSavingLate(true);
    setLateError(null);
    try {
      const res = await queueApi.performTokenAction(lateToken.id, {
        action: 'late_insert',
        targetPosition: pos,
      });
      toast({
        title: res.message,
      });
      setLateToken(null);
      await Promise.all([loadQueue({ silent: true }), loadActiveOpds()]);
    } catch (err) {
      setLateError(err instanceof Error ? err.message : 'Could not insert late patient.');
    } finally {
      setSavingLate(false);
    }
  }

  function openSessionActionModal(action: 'pause' | 'stop' | 'end') {
    setSessionAction(action);
    setSessionReason('');
    setSessionCancelMode('none');
    setSessionCancelBookingIds([]);
    setSessionError(null);
  }

  async function handleStartQueue() {
    if (!queueData?.selectedSlot || !selectedDoctorId) return;
    setSavingSession(true);
    try {
      const res = await queueApi.updateQueueSessionStatus({
        doctorId: selectedDoctorId,
        branchId: isGroup ? selectedBranchId || null : null,
        bookingDate: selectedDate,
        slotId: queueData.selectedSlot.id,
        action: 'start',
      });
      toast({ title: res.message });
      await Promise.all([loadQueue({ silent: true }), loadActiveOpds()]);
    } catch (err) {
      toast({
        variant: 'destructive',
        title: 'Could not start queue',
        description: err instanceof Error ? err.message : 'Please try again.',
      });
    } finally {
      setSavingSession(false);
    }
  }

  async function handleResumeQueue() {
    if (!queueData?.selectedSlot || !selectedDoctorId) return;
    setSavingSession(true);
    try {
      const res = await queueApi.updateQueueSessionStatus({
        doctorId: selectedDoctorId,
        branchId: isGroup ? selectedBranchId || null : null,
        bookingDate: selectedDate,
        slotId: queueData.selectedSlot.id,
        action: 'resume',
      });
      toast({ title: res.message });
      await Promise.all([loadQueue({ silent: true }), loadActiveOpds()]);
    } catch (err) {
      toast({
        variant: 'destructive',
        title: 'Could not resume queue',
        description: err instanceof Error ? err.message : 'Please try again.',
      });
    } finally {
      setSavingSession(false);
    }
  }

  async function handleSessionActionSubmit(e: FormEvent) {
    e.preventDefault();
    if (!sessionAction || !queueData?.selectedSlot || !selectedDoctorId) return;
    if (!sessionReason.trim()) {
      setSessionError('Please enter a reason visible to clinic staff and patients.');
      return;
    }
    const isCloseAction = sessionAction === 'stop' || sessionAction === 'end';
    const effectiveCancelMode: QueueSessionCancelMode =
      isCloseAction && waitingTokens.length > 0 ? sessionCancelMode : 'none';
    if (effectiveCancelMode === 'selected' && sessionCancelBookingIds.length === 0) {
      setSessionError('Please select at least one remaining patient to cancel, or choose another option.');
      return;
    }
    setSavingSession(true);
    setSessionError(null);
    try {
      const res = await queueApi.updateQueueSessionStatus({
        doctorId: selectedDoctorId,
        branchId: isGroup ? selectedBranchId || null : null,
        bookingDate: selectedDate,
        slotId: queueData.selectedSlot.id,
        action: sessionAction,
        reason: sessionReason.trim(),
        cancelMode: effectiveCancelMode,
        cancelBookingIds:
          effectiveCancelMode === 'selected' ? sessionCancelBookingIds : undefined,
      });
      toast({ title: res.message });
      setSessionAction(null);
      await Promise.all([loadQueue({ silent: true }), loadActiveOpds()]);
    } catch (err) {
      setSessionError(err instanceof Error ? err.message : 'Could not update queue status.');
    } finally {
      setSavingSession(false);
    }
  }

  async function handleUpdateOnlineBooking(enabled: boolean, reason?: string) {
    if (
      !queueApi.updateQueueSessionOnlineBooking ||
      !queueData?.selectedSlot ||
      !selectedDoctorId
    ) {
      return;
    }
    setSavingOnlineBooking(true);
    setOnlineBookingError(null);
    try {
      const res = await queueApi.updateQueueSessionOnlineBooking({
        doctorId: selectedDoctorId,
        branchId: isGroup ? selectedBranchId || null : null,
        bookingDate: selectedDate,
        slotId: queueData.selectedSlot.id,
        enabled,
        reason: enabled ? null : reason?.trim() || null,
      });
      toast({ title: res.message });
      setStopOnlineModalOpen(false);
      setStopOnlineReason('');
      await Promise.all([loadQueue({ silent: true }), loadActiveOpds()]);
    } catch (err) {
      const msg =
        err instanceof Error ? err.message : 'Could not update online booking status.';
      if (!enabled) {
        setOnlineBookingError(msg);
      } else {
        toast({
          variant: 'destructive',
          title: 'Could not reopen online booking',
          description: msg,
        });
      }
    } finally {
      setSavingOnlineBooking(false);
    }
  }

  async function handleSessionRoomChange(nextValue: string) {
    if (!queueApi.updateQueueSessionRoom || !queueData?.selectedSlot || !selectedDoctorId) return;
    const nextRoomId = nextValue === '__none__' ? null : nextValue;
    const currentRoomId = queueData.session.roomId ?? null;
    if (nextRoomId === currentRoomId) return;

    setSavingRoom(true);
    setRoomError(null);
    const shouldNotify = nextRoomId !== null && notifyOnRoomSwitch;
    try {
      const res = await queueApi.updateQueueSessionRoom({
        doctorId: selectedDoctorId,
        branchId: isGroup ? selectedBranchId || null : null,
        bookingDate: selectedDate,
        slotId: queueData.selectedSlot.id,
        roomId: nextRoomId,
        notifyWaitingPatients: shouldNotify,
      });
      const notifiedCount = res.notifiedPatientsCount ?? 0;
      const descParts: string[] = [];
      if (res.updatedBookingsCount > 0) {
        descParts.push(
          `Updated room on ${res.updatedBookingsCount} active token${res.updatedBookingsCount === 1 ? '' : 's'}.`,
        );
      } else {
        descParts.push('Live display and new bookings will reflect this room.');
      }
      if (shouldNotify && notifiedCount > 0) {
        descParts.push(
          `SMS/email alerts queued for ${notifiedCount} waiting patient${notifiedCount === 1 ? '' : 's'}.`,
        );
      } else if (shouldNotify && notifiedCount === 0) {
        descParts.push('No waiting patients needed an alert.');
      }
      toast({
        title: res.message,
        description: descParts.join(' '),
      });
      if (shouldNotify) {
        setNotifyOnRoomSwitch(false);
      }
      await Promise.all([loadQueue({ silent: true }), loadActiveOpds()]);
    } catch (err) {
      setRoomError(
        err instanceof Error ? err.message : 'Could not switch OPD room for this session.',
      );
    } finally {
      setSavingRoom(false);
    }
  }

  useEffect(() => {
    setRoomError(null);
    setNotifyOnRoomSwitch(false);
  }, [selectedDoctorId, selectedBranchId, selectedDate, selectedSlotId]);

  const sessionStatus: QueueSessionStatus = queueData?.session.status || 'active';
  const isQueueStarted = Boolean(
    queueData?.session.isStarted ||
      queueData?.session.startedAt ||
      (queueData?.capacity.inConsultationCount ?? 0) > 0 ||
      (queueData?.capacity.completedCount ?? 0) > 0,
  );
  const isNotStartedActive = sessionStatus === 'active' && !isQueueStarted;
  const lateStartMinutes = queueData?.session.lateStartMinutes ?? 0;
  const sessionMeta = isNotStartedActive
    ? {
        label: 'Queue Not Started',
        bannerClass: 'border-sky-200 bg-sky-50/80 text-sky-950',
        badgeTone: 'info' as const,
      }
    : sessionStatus === 'active'
      ? {
          ...SESSION_META.active,
          label: 'Queue Started · Live',
        }
      : SESSION_META[sessionStatus];
  const isQueueClosed = sessionStatus === 'stopped' || sessionStatus === 'ended';
  const isSessionActive = sessionStatus === 'active' && isQueueStarted;
  const inactiveSessionTooltip =
    sessionStatus === 'paused'
      ? 'Queue is paused — resume the queue before progressing tokens'
      : sessionStatus === 'stopped'
        ? 'Queue is stopped — resume the queue before progressing tokens'
        : sessionStatus === 'ended'
          ? 'Queue has ended — live progression actions are disabled'
          : 'Start the queue first before progressing tokens';
  const todayIsoIst = getTodayIsoIst();
  const effectiveQueueDate = queueData?.date || selectedDate;
  const isFutureQueueDate = Boolean(effectiveQueueDate && effectiveQueueDate > todayIsoIst);
  const futureDateTooltip = 'Live queue actions are only available on the OPD date';
  const canStartQueueNow = queueData?.session.canStartNow ?? true;
  const earliestStartTimeDisplay = queueData?.session.earliestStartTimeDisplay ?? null;
  const earlyStartBufferMinutes = queueData?.session.earlyStartBufferMinutes ?? 30;
  const isEarlyStartBlocked = !isFutureQueueDate && !isQueueStarted && !canStartQueueNow;
  const { tooltip: earlyStartTooltip, helperText: earlyStartHelperText } =
    formatEarlyQueueStartCopy(earliestStartTimeDisplay, earlyStartBufferMinutes);
  const earliestArrivedToken =
    queueData?.tokens
      ?.filter((tok) => tok.status === 'checked_in')
      .sort((a, b) => a.queuePosition - b.queuePosition || a.tokenNumber - b.tokenNumber)[0] ??
    null;

  const tvBranchScope = isGroup ? (lockedBranchId || selectedBranchId || null) : null;
  const activeTvSlot = queueData?.selectedSlot ?? null;
  const tvSlotScope = activeTvSlot?.id || selectedSlotId || null;
  const tvSlotScopeSummary = useMemo(() => {
    if (!activeTvSlot) return null;
    const doctorLabel = queueData?.doctor.displayName || queueData?.doctor.fullName || null;
    return [
      doctorLabel,
      formatSlotRange(activeTvSlot.startTime, activeTvSlot.endTime),
      activeTvSlot.label,
    ]
      .filter(Boolean)
      .join(' · ');
  }, [activeTvSlot, queueData?.doctor.displayName, queueData?.doctor.fullName]);
  const tvDisplayUrls = useMemo(
    () => buildWaitingRoomDisplayUrls(me.clinic.slug, tvBranchScope, tvSlotScope),
    [me.clinic.slug, tvBranchScope, tvSlotScope],
  );

  const scanTokenQrFn = queueApi.scanTokenQr;
  const [scanModalOpen, setScanModalOpen] = useState(false);
  const kioskUrls = useMemo(
    () => buildCheckInKioskUrls(me.clinic.slug, tvBranchScope),
    [me.clinic.slug, tvBranchScope],
  );

  async function handleCopyKioskLink() {
    try {
      await navigator.clipboard.writeText(kioskUrls.fullUrl);
      toast({
        title: 'Check-In Kiosk link copied',
        description: 'Open this link on a tablet or kiosk screen at reception.',
      });
    } catch {
      toast({ title: 'Kiosk link ready', description: kioskUrls.fullUrl });
    }
  }

  async function handleCopyTvLink() {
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

  return (
    <div className="space-y-5" data-testid="clinic-queue-workspace">
      {scanTokenQrFn && (
        <ScanTokenQrDialog
          open={scanModalOpen}
          onOpenChange={setScanModalOpen}
          scan={scanTokenQrFn}
          branchId={lockedBranchId || (isGroup ? selectedBranchId || null : null)}
          onArrived={() => {
            void loadQueue({ silent: true });
            void loadActiveOpds();
          }}
        />
      )}
      {me.clinic.trial?.bookingLocked && (
        <div
          role="alert"
          data-testid="queue-trial-expired-banner"
          className="flex items-start gap-3 rounded-2xl border border-rose-300 bg-rose-50 px-4 py-3 text-rose-900 shadow-xs"
        >
          <AlertTriangle className="mt-0.5 h-4.5 w-4.5 shrink-0 text-rose-600" />
          <div className="min-w-0 text-xs leading-relaxed">
            <span className="font-extrabold text-rose-950">Patient booking is locked: </span>
            {me.clinic.trial.bookingLockedMessage ||
              "This clinic's 30-day free trial has expired. Enroll in a plan to resume issuing patient tokens."}
          </div>
        </div>
      )}
      {canEdit && (
        <div
          className="flex flex-wrap items-center justify-end gap-2"
          data-testid="queue-top-action-row"
        >
          <Button
            type="button"
            size="sm"
            disabled={doctors.length === 0 || Boolean(me.clinic.trial?.bookingLocked)}
            onClick={() => openManualTokenModal('walk_in')}
            className="h-9 rounded-xl bg-gradient-to-r from-[#172C83] via-[#315CEB] to-[#087DE5] text-xs font-bold text-white hover:opacity-95"
            data-testid="button-issue-manual-token"
          >
            <UserPlus className="mr-1.5 h-3.5 w-3.5" />
            {me.clinic.trial?.bookingLocked ? 'Booking Locked (Trial Expired)' : 'Book Slot & Issue Token'}
          </Button>
        </div>
      )}
      {/* Persistent One-Click Active OPDs Switcher Bar */}
      {showActiveOpdsBar && activeOpds.length > 0 && (() => {
        const liveOpdCount = activeOpds.filter(
          (o) =>
            o.windowState === 'live' &&
            !o.isUnavailable &&
            o.sessionStatus !== 'stopped' &&
            o.sessionStatus !== 'ended',
        ).length;
        const hasOvertimeOpd = activeOpds.some(
          (o) => Boolean(o.isOvertime || (o.windowState === 'ended' && (o.currentToken || o.waitingCount > 0))),
        );
        const headerDotClass =
          liveOpdCount > 0
            ? 'bg-emerald-500'
            : hasOvertimeOpd
              ? 'bg-orange-500'
              : 'bg-sky-500';
        return (
          <div
            className={cn(
              'portal-glass-panel rounded-2xl border px-4 py-3 shadow-xs backdrop-blur-md',
              liveOpdCount > 0
                ? 'border-emerald-200/90 bg-gradient-to-r from-emerald-50/60 via-white/90 to-white/85'
                : 'border-[#DCE6F7] bg-white/85',
            )}
            data-testid="active-opds-switcher-bar"
          >
            <div className="mb-2 flex flex-wrap items-center justify-between gap-2">
              <div className="flex flex-wrap items-center gap-2">
                <span className={cn('inline-flex h-2 w-2 rounded-full', headerDotClass)} />
                <span className="text-[11px] font-extrabold uppercase tracking-wider text-[#172C83]">
                  Active OPDs on {formatIsoDateShort(selectedDate)} ({activeOpds.length})
                </span>
                {liveOpdCount > 0 && (
                  <span
                    className="inline-flex items-center gap-1 rounded-full bg-emerald-100 px-2 py-0.5 text-[10px] font-extrabold uppercase tracking-wide text-emerald-800 ring-1 ring-emerald-300/80"
                    data-testid="badge-live-opds-count"
                  >
                    {liveOpdCount} Live Now
                  </span>
                )}
                <span className="hidden text-[11px] text-[#718096] sm:inline">
                  — click any room or doctor to switch instantly
                </span>
              </div>
              <button
                type="button"
                onClick={() => {
                  loadActiveOpds();
                  loadQueue({ silent: true });
                }}
                className="inline-flex items-center gap-1 rounded-lg px-2 py-1 text-[11px] font-semibold text-[#315CEB] hover:bg-[#EAF3FF]"
                data-testid="button-refresh-active-opds"
              >
                <RefreshCw className={cn('h-3 w-3', loadingActiveOpds && 'animate-spin')} />
                Sync OPDs
              </button>
            </div>
            <div className="flex flex-wrap gap-2">
              {activeOpds.map((opd) => {
                const isSelected =
                  opd.doctorId === selectedDoctorId &&
                  opd.slotId === (queueData?.selectedSlot?.id || selectedSlotId) &&
                  (!isGroup || !opd.branchId || opd.branchId === selectedBranchId);
                const isClosed =
                  opd.isUnavailable || opd.sessionStatus === 'stopped' || opd.sessionStatus === 'ended';
                const isOvertime = Boolean(
                  opd.isOvertime || (opd.windowState === 'ended' && (opd.currentToken || opd.waitingCount > 0)),
                );
                const isLive = opd.windowState === 'live' && !isClosed;
                const isUpcoming = opd.windowState === 'upcoming' && !isClosed;
                const statusDot = isClosed
                  ? 'bg-rose-500'
                  : opd.sessionStatus === 'paused'
                    ? 'bg-amber-500'
                    : isOvertime
                      ? 'bg-orange-500'
                      : isLive
                        ? 'bg-emerald-500'
                        : isUpcoming
                          ? 'bg-sky-500'
                          : 'bg-amber-500';
                return (
                  <button
                    key={opd.key}
                    type="button"
                    onClick={() => handleSelectActiveOpd(opd)}
                    className={cn(
                      'flex items-center gap-2 rounded-xl border px-3 py-2 text-left text-xs transition-all',
                      isSelected
                        ? isLive
                          ? 'border-emerald-600 bg-emerald-50 text-[#172C83] shadow-sm ring-2 ring-emerald-500/30'
                          : isOvertime
                            ? 'border-orange-500 bg-orange-50 text-[#7C2D12] shadow-sm ring-1 ring-orange-400/35'
                            : 'border-[#315CEB] bg-[#EAF3FF] text-[#172C83] shadow-sm ring-1 ring-[#315CEB]/25'
                        : isLive
                          ? 'border-emerald-300 bg-emerald-50/75 text-[#172B4D] shadow-xs hover:border-emerald-400 hover:bg-emerald-50'
                          : isOvertime
                            ? 'border-orange-200 bg-orange-50/60 text-[#7C2D12] hover:border-orange-300 hover:bg-orange-50'
                            : 'border-[#E2EAF7] bg-[#F8FAFE] text-[#4A5975] hover:border-sky-300 hover:bg-sky-50/50',
                    )}
                    data-testid={`active-opd-pill-${opd.slotId}`}
                    data-window-state={isOvertime ? 'overtime' : opd.windowState}
                  >
                    <span className={cn('h-2 w-2 shrink-0 rounded-full', statusDot)} />
                    <div className="min-w-0">
                      <div className="flex flex-wrap items-center gap-1.5">
                        {opd.roomName && (
                          <span className="inline-flex items-center gap-1 rounded-md bg-white px-1.5 py-0.5 text-[10px] font-extrabold text-[#172C83] ring-1 ring-[#D4E2F8]">
                            <DoorOpen className="h-2.5 w-2.5 text-[#315CEB]" />
                            {opd.roomName}
                          </span>
                        )}
                        <span className="max-w-[140px] truncate font-bold text-[#172B4D]">
                          {opd.doctorName}
                        </span>
                        {isLive && (
                          <span className="rounded-full bg-emerald-600 px-1.5 py-0.5 text-[9.5px] font-extrabold uppercase tracking-wide text-white">
                            Live
                          </span>
                        )}
                        {isOvertime && (
                          <span className="rounded-full bg-orange-100 px-1.5 py-0.5 text-[9.5px] font-extrabold uppercase tracking-wide text-orange-800 ring-1 ring-orange-300/80">
                            Overtime
                          </span>
                        )}
                        {isUpcoming && (
                          <span className="rounded-full bg-sky-100 px-1.5 py-0.5 text-[9.5px] font-bold uppercase tracking-wide text-sky-800 ring-1 ring-sky-200">
                            Upcoming
                          </span>
                        )}
                        {opd.currentToken && (
                          <span className="rounded bg-indigo-100 px-1.5 py-0.5 font-mono text-[10px] font-extrabold text-indigo-800">
                            In: {opd.currentToken.tokenCode}
                          </span>
                        )}
                      </div>
                      <div className="mt-0.5 flex flex-wrap items-center gap-1.5 text-[10.5px] text-[#5F6F86]">
                        <span>{opd.timeRangeDisplay}</span>
                        <span>·</span>
                        <span>
                          {opd.waitingCount} waiting
                          {opd.arrivedCount > 0 ? ` (${opd.arrivedCount} arrived)` : ''}
                        </span>
                        {isGroup && opd.branchName && (
                          <>
                            <span>·</span>
                            <span className="font-semibold text-[#315CEB]">{opd.branchName}</span>
                          </>
                        )}
                      </div>
                    </div>
                  </button>
                );
              })}
            </div>
          </div>
        );
      })()}

      {/* Filter & Selector Panel */}
      <Panel
        title="Live Queue Management"
        subtitle="Select a doctor, date, and OPD slot to manage patient arrivals, consultations, manual walk-in/phone tokens, and missed turns."
        bodyClass="p-5"
        actions={
          <div className="flex flex-wrap items-center gap-2">
            {showActiveOpdsBar && (
              <>
                <Button
                  type="button"
                  variant="outline"
                  size="sm"
                  onClick={handleCopyTvLink}
                  className="h-9 rounded-xl border-[#DCE6F7] bg-white/85 text-xs font-semibold text-[#172C83] hover:bg-white"
                  data-testid="button-queue-copy-tv-link"
                >
                  <Copy className="mr-1.5 h-3.5 w-3.5" />
                  Copy TV Link
                </Button>
                <a
                  href={tvDisplayUrls.relativeHref}
                  target="_blank"
                  rel="noreferrer"
                  className="inline-flex h-9 items-center gap-1.5 rounded-xl border border-[#BFEAEF] bg-[#E8FAFC] px-3 text-xs font-bold text-[#0A7D8C] transition-colors hover:bg-[#D8F5F8]"
                  data-testid="link-queue-waiting-room-display"
                >
                  <Tv className="h-3.5 w-3.5" />
                  Waiting Room Display
                  <ExternalLink className="h-3 w-3 opacity-80" />
                </a>
                <Button
                  type="button"
                  variant="outline"
                  size="sm"
                  onClick={handleCopyKioskLink}
                  className="h-9 rounded-xl border-[#DCE6F7] bg-white/85 text-xs font-semibold text-[#172C83] hover:bg-white"
                  data-testid="button-queue-copy-kiosk-link"
                >
                  <Copy className="mr-1.5 h-3.5 w-3.5" />
                  Copy Kiosk Link
                </Button>
                <a
                  href={kioskUrls.relativeHref}
                  target="_blank"
                  rel="noreferrer"
                  className="inline-flex h-9 items-center gap-1.5 rounded-xl border border-[#CBE0FA] bg-[#EFF6FF] px-3 text-xs font-bold text-[#172C83] transition-colors hover:bg-[#E2EFFF]"
                  data-testid="link-queue-checkin-kiosk"
                >
                  <QrCode className="h-3.5 w-3.5" />
                  Check-In Kiosk
                  <ExternalLink className="h-3 w-3 opacity-80" />
                </a>
              </>
            )}
            {canEdit && scanTokenQrFn && (
              <Button
                type="button"
                variant="outline"
                size="sm"
                onClick={() => setScanModalOpen(true)}
                className="h-9 rounded-xl border-[#BFEAEF] bg-[#E8FAFC] text-xs font-bold text-[#0A7D8C] hover:bg-[#D8F5F8]"
                data-testid="button-scan-token-qr"
              >
                <QrCode className="mr-1.5 h-3.5 w-3.5" />
                Scan Token QR
              </Button>
            )}
            <Button
              type="button"
              variant="outline"
              size="sm"
              disabled={loadingQueue || !selectedDoctorId}
              onClick={() => loadQueue()}
              className="h-9 rounded-xl border-white/85 bg-white/75 text-xs font-semibold text-[#172C83] hover:bg-white"
              data-testid="button-queue-refresh"
            >
              <RefreshCw className={cn('mr-1.5 h-3.5 w-3.5', loadingQueue && 'animate-spin')} />
              Refresh
            </Button>
          </div>
        }
      >
        <div className="grid gap-3 md:grid-cols-12">
          {/* Branch Selector (Group clinics only) */}
          {isGroup && (
            <div className="md:col-span-3">
              <Label className="mb-1.5 block text-[11px] font-bold uppercase tracking-wider text-[#5F6F86]">
                Clinic / Branch
              </Label>
              {isBranchSession && me.branch ? (
                <div
                  className="flex h-10 items-center gap-2 rounded-xl border border-[#DCE6F7] bg-[#F8FAFE] px-3 text-xs font-bold text-[#172B4D]"
                  data-testid="queue-locked-branch"
                >
                  <Building2 className="h-3.5 w-3.5 text-[#315CEB]" />
                  <span className="truncate">{me.branch.branchName}</span>
                </div>
              ) : (
                <Select
                  value={selectedBranchId}
                  onValueChange={(val) => {
                    hasManualSelectionRef.current = true;
                    setSelectedBranchId(val);
                    setSelectedSlotId('');
                  }}
                >
                  <SelectTrigger
                    className="h-10 rounded-xl border-[#DCE6F7] bg-white text-xs font-semibold"
                    data-testid="select-queue-branch"
                  >
                    <SelectValue placeholder="Select branch" />
                  </SelectTrigger>
                  <SelectContent>
                    {branches.map((b) => (
                      <SelectItem key={b.id} value={b.id}>
                        {b.branchName} ({b.city})
                      </SelectItem>
                    ))}
                  </SelectContent>
                </Select>
              )}
            </div>
          )}

          {/* Doctor Selector */}
          <div className={isGroup ? 'md:col-span-4' : 'md:col-span-5'}>
            <Label className="mb-1.5 block text-[11px] font-bold uppercase tracking-wider text-[#5F6F86]">
              Doctor
            </Label>
            <Select
              value={selectedDoctorId}
              onValueChange={(val) => {
                hasManualSelectionRef.current = true;
                setSelectedDoctorId(val);
                setSelectedSlotId('');
              }}
              disabled={scopedDoctors.length === 0}
            >
              <SelectTrigger
                className="h-10 rounded-xl border-[#DCE6F7] bg-white text-xs font-semibold"
                data-testid="select-queue-doctor"
              >
                <SelectValue placeholder="Select a doctor" />
              </SelectTrigger>
              <SelectContent>
                {scopedDoctors.map((doc) => (
                  <SelectItem key={doc.id} value={doc.id}>
                    {formatDoctorName(doc)} · {doc.specialization}
                  </SelectItem>
                ))}
              </SelectContent>
            </Select>
          </div>

          {/* Date Selector */}
          <div className={isGroup ? 'md:col-span-5' : 'md:col-span-7'}>
            <Label className="mb-1.5 block text-[11px] font-bold uppercase tracking-wider text-[#5F6F86]">
              Queue Date <span className="font-normal normal-case text-[#7B8BA6]">(up to {bookingMaxAdvanceDays} days ahead)</span>
            </Label>
            <div className="flex flex-wrap items-center gap-2">
              <Input
                type="date"
                max={bookingMaxDate}
                value={selectedDate}
                onChange={(e) => {
                  if (e.target.value) {
                    hasManualSelectionRef.current = true;
                    setSelectedDate(e.target.value);
                    setSelectedSlotId('');
                  }
                }}
                className="h-10 w-[168px] shrink-0 rounded-xl border-[#DCE6F7] px-3 text-xs font-semibold text-[#172B4D]"
                data-testid="input-queue-date"
              />
              <Button
                type="button"
                variant="outline"
                size="sm"
                onClick={() => {
                  hasManualSelectionRef.current = true;
                  setSelectedDate(bookingMinDate);
                  setSelectedSlotId('');
                }}
                className={cn(
                  'h-10 rounded-xl border-[#DCE6F7] px-3 text-xs font-semibold',
                  selectedDate === bookingMinDate
                    ? 'border-[#315CEB]/40 bg-[#EAF3FF] text-[#172C83]'
                    : 'text-[#4A5975]',
                )}
                data-testid="button-queue-date-today"
              >
                Today
              </Button>
              <Button
                type="button"
                variant="outline"
                size="sm"
                onClick={() => {
                  hasManualSelectionRef.current = true;
                  setSelectedDate(addDaysIso(bookingMinDate, 1));
                  setSelectedSlotId('');
                }}
                className={cn(
                  'h-10 rounded-xl border-[#DCE6F7] px-3 text-xs font-semibold',
                  selectedDate === addDaysIso(bookingMinDate, 1)
                    ? 'border-[#315CEB]/40 bg-[#EAF3FF] text-[#172C83]'
                    : 'text-[#4A5975]',
                )}
                data-testid="button-queue-date-tomorrow"
              >
                Tomorrow
              </Button>
              <Button
                type="button"
                variant="outline"
                size="sm"
                onClick={() => {
                  hasManualSelectionRef.current = true;
                  setSelectedDate(addDaysIso(bookingMinDate, 7));
                  setSelectedSlotId('');
                }}
                className={cn(
                  'h-10 rounded-xl border-[#DCE6F7] px-3 text-xs font-semibold',
                  selectedDate === addDaysIso(bookingMinDate, 7)
                    ? 'border-[#315CEB]/40 bg-[#EAF3FF] text-[#172C83]'
                    : 'text-[#4A5975]',
                )}
                data-testid="button-queue-date-plus7"
              >
                +7 Days
              </Button>
              <Button
                type="button"
                variant="outline"
                size="sm"
                onClick={() => {
                  hasManualSelectionRef.current = true;
                  setSelectedDate(addDaysIso(bookingMinDate, 30));
                  setSelectedSlotId('');
                }}
                className={cn(
                  'h-10 rounded-xl border-[#DCE6F7] px-3 text-xs font-semibold',
                  selectedDate === addDaysIso(bookingMinDate, 30)
                    ? 'border-[#315CEB]/40 bg-[#EAF3FF] text-[#172C83]'
                    : 'text-[#4A5975]',
                )}
                data-testid="button-queue-date-plus30"
              >
                +1 Month
              </Button>
            </div>
          </div>
        </div>

        {/* Slot Selector Pills */}
        {queueData && queueData.availableSlots.length > 0 && (() => {
          const isViewingToday = queueData.date === getTodayIsoIst();
          const isEndedIdleSlot = (slot: ClinicQueueSlotSummary) => {
            const winState = slot.windowState ?? (slot.isPast ? 'ended' : 'upcoming');
            const hasActive = (slot.inConsultationCount ?? 0) > 0 || slot.waitingCount > 0;
            return winState === 'ended' && !hasActive;
          };
          const endedIdleSlots = queueData.availableSlots.filter(isEndedIdleSlot);
          const visibleSlots =
            isViewingToday && !showEndedSlots
              ? queueData.availableSlots.filter((slot) => !isEndedIdleSlot(slot))
              : queueData.availableSlots;
          return (
            <div className="mt-4 border-t border-[#EFF3FA] pt-4">
              <div className="mb-2 flex flex-wrap items-center justify-between gap-2">
                <div className="flex flex-wrap items-center gap-2">
                  <span className="text-[11px] font-bold uppercase tracking-wider text-[#5F6F86]">
                    Time Slots on {formatIsoDateShort(queueData.date)} ({queueData.dayOfWeek})
                  </span>
                  {isViewingToday && endedIdleSlots.length > 0 && (
                    <button
                      type="button"
                      onClick={() => setShowEndedSlots((prev) => !prev)}
                      className="inline-flex items-center gap-1 rounded-lg border border-amber-200 bg-amber-50/80 px-2 py-0.5 text-[11px] font-semibold text-amber-800 transition-colors hover:bg-amber-100/80"
                      data-testid="button-toggle-ended-slots"
                    >
                      {showEndedSlots
                        ? `Hide ended slots (${endedIdleSlots.length})`
                        : `Show ended slots (${endedIdleSlots.length})`}
                    </button>
                  )}
                </div>
                <span className="text-[11px] text-[#718096]">
                  Avg. {queueData.doctor.avgConsultationMinutes} mins / patient
                </span>
              </div>
              {visibleSlots.length === 0 ? (
                <div
                  className="flex flex-wrap items-center justify-between gap-2 rounded-xl border border-amber-200/80 bg-amber-50/50 px-3.5 py-2.5 text-xs text-amber-900"
                  data-testid="all-today-slots-ended-notice"
                >
                  <span>All scheduled time slots for today have ended.</span>
                  <button
                    type="button"
                    onClick={() => setShowEndedSlots(true)}
                    className="font-bold text-amber-800 underline underline-offset-2 hover:text-amber-950"
                  >
                    Show ended slots ({endedIdleSlots.length})
                  </button>
                </div>
              ) : (
                <div className="flex flex-wrap gap-2">
                  {visibleSlots.map((slot) => {
                    const isSelected = queueData.selectedSlot?.id === slot.id;
                    const slotWinState = slot.windowState ?? (slot.isPast ? 'ended' : 'upcoming');
                    const hasActive = (slot.inConsultationCount ?? 0) > 0 || slot.waitingCount > 0;
                    const isSlotClosed =
                      slot.isUnavailable ||
                      slot.queueStatus === 'stopped' ||
                      slot.queueStatus === 'ended';
                    const isSlotOvertime = Boolean(
                      slot.isOvertime || (slotWinState === 'ended' && hasActive),
                    );
                    const isSlotEnded = slotWinState === 'ended' && !isSlotOvertime;
                    const isSlotLive = slotWinState === 'live' && !isSlotClosed;
                    const isSlotUpcoming = slotWinState === 'upcoming' && !isSlotClosed;
                    const dotColor = isSlotClosed
                      ? 'bg-rose-500'
                      : slot.queueStatus === 'paused'
                        ? 'bg-amber-500'
                        : isSlotLive
                          ? 'bg-emerald-500'
                          : isSlotOvertime
                            ? 'bg-orange-500'
                            : isSlotEnded
                              ? 'bg-amber-500'
                              : 'bg-sky-500';
                    const pillClasses = isSlotLive
                      ? isSelected
                        ? 'border-emerald-600 bg-emerald-50 text-[#172C83] shadow-sm ring-2 ring-emerald-500/30'
                        : 'border-emerald-300 bg-emerald-50/75 text-[#172B4D] shadow-xs hover:border-emerald-400 hover:bg-emerald-50'
                      : isSlotOvertime
                        ? isSelected
                          ? 'border-orange-500 bg-orange-50 text-[#7C2D12] shadow-xs ring-1 ring-orange-400/30'
                          : 'border-orange-200 bg-orange-50/50 text-[#7C2D12] hover:border-orange-300 hover:bg-orange-50'
                        : isSlotEnded
                          ? isSelected
                            ? 'border-amber-400 bg-amber-50/90 text-[#78350F] shadow-xs'
                            : 'border-amber-200/80 bg-amber-50/40 text-[#64748B] opacity-85 hover:border-amber-300 hover:bg-amber-50/70'
                          : isSelected
                            ? 'border-[#315CEB] bg-[#EAF3FF] text-[#172C83] shadow-xs'
                            : 'border-[#DCE6F7] bg-white text-[#4A5975] hover:border-sky-300 hover:bg-sky-50/50';
                    return (
                      <button
                        key={slot.id}
                        type="button"
                        onClick={() => {
                          hasManualSelectionRef.current = true;
                          setSelectedSlotId(slot.id);
                        }}
                        className={cn(
                          'flex items-center gap-2 rounded-xl border px-3.5 py-2 text-left text-xs transition-all',
                          pillClasses,
                        )}
                        data-testid={`button-queue-slot-${slot.id}`}
                        data-window-state={isSlotOvertime ? 'overtime' : slotWinState}
                      >
                        <span className={cn('h-2 w-2 shrink-0 rounded-full', dotColor)} />
                        <div>
                          <div className="flex flex-wrap items-center gap-1.5 font-bold">
                            <span>
                              {formatSlotRange(slot.startTime, slot.endTime)}
                              {slot.label ? ` · ${slot.label}` : ''}
                            </span>
                            {isSlotLive && (
                              <span className="rounded-full bg-emerald-600 px-1.5 py-0.5 text-[9.5px] font-extrabold uppercase tracking-wide text-white">
                                Live
                              </span>
                            )}
                            {isSlotOvertime && (
                              <span className="rounded-full bg-orange-100 px-1.5 py-0.5 text-[9.5px] font-extrabold uppercase tracking-wide text-orange-800 ring-1 ring-orange-300/80">
                                Overtime
                              </span>
                            )}
                            {isSlotEnded && (
                              <span className="rounded-full bg-amber-100/90 px-1.5 py-0.5 text-[9.5px] font-bold uppercase tracking-wide text-amber-800 ring-1 ring-amber-200">
                                Ended
                              </span>
                            )}
                            {isSlotUpcoming && isViewingToday && (
                              <span className="rounded-full bg-sky-100 px-1.5 py-0.5 text-[9.5px] font-bold uppercase tracking-wide text-sky-800 ring-1 ring-sky-200">
                                Upcoming
                              </span>
                            )}
                            {slot.roomName && (
                              <span className="inline-flex items-center gap-1 rounded-md bg-white/90 px-1.5 py-0.5 text-[10px] font-extrabold text-[#172C83] ring-1 ring-[#D4E2F8]">
                                <DoorOpen className="h-2.5 w-2.5 text-[#315CEB]" />
                                {slot.roomName}
                              </span>
                            )}
                          </div>
                          <div className="text-[10.5px] opacity-80">
                            {slot.bookedCount}/{slot.totalSpots} spots · {slot.waitingCount} waiting
                            {slot.queueStatus !== 'active' ? ` · ${slot.queueStatus.toUpperCase()}` : ''}
                          </div>
                        </div>
                      </button>
                    );
                  })}
                </div>
              )}
            </div>
          );
        })()}
      </Panel>

      {/* Error State */}
      {queueError && (
        <div className="flex items-center gap-2 rounded-2xl border border-rose-200 bg-rose-50 px-4 py-3 text-xs font-semibold text-rose-700">
          <AlertCircle className="h-4 w-4 shrink-0" />
          {queueError}
        </div>
      )}

      {/* No Doctors or Loading */}
      {scopedDoctors.length === 0 ? (
        <Panel title="No Doctors Available">
          <EmptyState
            icon={<Stethoscope className="h-8 w-8 text-[#9AA8C2]" />}
            title="No doctors found for this clinic"
            description="Add a doctor and configure their weekly OPD time slots before managing live queues."
          />
        </Panel>
      ) : loadingQueue && !queueData ? (
        <div className="flex flex-col items-center justify-center rounded-2xl border border-[#E6ECF7] bg-white py-16 text-sm text-[#718096]">
          <Loader2 className="mb-3 h-7 w-7 animate-spin text-[#315CEB]" />
          Loading slot queue...
        </div>
      ) : queueData && !queueData.selectedSlot ? (
        <Panel title="No OPD Slots Scheduled">
          <div className="flex flex-col items-center">
            <EmptyState
              icon={<Calendar className="h-8 w-8 text-[#9AA8C2]" />}
              title={`No slots configured for ${formatDoctorName(queueData.doctor)} on ${queueData.dayOfWeek}`}
              description="Choose another date when this doctor has OPD hours, or open the advance booking dialog to book a slot up to 3 months ahead."
            />
            {canEdit && doctors.length > 0 && (
              <Button
                type="button"
                size="sm"
                onClick={() => openManualTokenModal('phone')}
                className="-mt-4 mb-4 rounded-xl bg-[#315CEB] text-xs font-bold text-white hover:bg-[#172C83]"
                data-testid="button-empty-book-advance-slot"
              >
                <CalendarClock className="mr-1.5 h-3.5 w-3.5" />
                Book Slot &amp; Issue Token
              </Button>
            )}
          </div>
        </Panel>
      ) : queueData && queueData.selectedSlot ? (
        <>
          {isFutureQueueDate && (
            <div
              className="flex items-start gap-2.5 rounded-2xl border border-amber-200 bg-amber-50 px-4 py-3 text-xs font-medium text-amber-900"
              data-testid="clinic-future-date-notice"
            >
              <AlertCircle className="mt-0.5 h-4 w-4 shrink-0 text-amber-600" />
              <div>
                <span className="font-bold">
                  Scheduled future OPD date ({formatIsoDateShort(queueData.date)}).
                </span>{' '}
                Live queue actions and OPD session controls are only available on the OPD date. You can still book scheduled tokens, reschedule, or cancel bookings.
              </div>
            </div>
          )}

          {/* Queue Session Status Banner + Controls */}
          <section
            className={cn(
              'flex flex-col gap-3 rounded-2xl border p-4',
              sessionMeta.bannerClass,
              queueData.selectedSlot.windowState === 'live' &&
                !queueData.selectedSlot.isUnavailable &&
                sessionStatus !== 'stopped' &&
                sessionStatus !== 'ended' &&
                'ring-2 ring-emerald-400/50 shadow-sm',
            )}
            data-testid="queue-session-banner"
          >
            <div className="flex flex-col gap-3 xl:flex-row xl:items-center xl:justify-between">
              <div className="flex min-w-0 items-start gap-3">
                <div className="mt-0.5 shrink-0">
                  {isNotStartedActive && <Clock className="h-5 w-5 text-sky-600" />}
                  {sessionStatus === 'active' && !isNotStartedActive && (
                    <PlayCircle className="h-5 w-5 text-emerald-600" />
                  )}
                  {sessionStatus === 'paused' && <PauseCircle className="h-5 w-5 text-amber-600" />}
                  {sessionStatus === 'stopped' && <StopCircle className="h-5 w-5 text-rose-600" />}
                  {sessionStatus === 'ended' && <Square className="h-5 w-5 text-slate-600" />}
                </div>
                <div className="min-w-0">
                  <div className="flex flex-wrap items-center gap-2">
                    <span className="text-sm font-extrabold" data-testid="queue-session-status-label">
                      {sessionMeta.label}
                    </span>
                    {queueData.selectedSlot.windowState === 'live' &&
                      !queueData.selectedSlot.isUnavailable &&
                      sessionStatus !== 'stopped' &&
                      sessionStatus !== 'ended' && (
                        <span
                          className="inline-flex items-center gap-1 rounded-full bg-emerald-600 px-2 py-0.5 text-[10px] font-extrabold uppercase tracking-wide text-white shadow-xs"
                          data-testid="badge-selected-slot-live"
                        >
                          <span className="h-1.5 w-1.5 rounded-full bg-white" />
                          Live Now
                        </span>
                      )}
                    {queueData.selectedSlot.isOvertime && (
                      <span
                        className="inline-flex items-center rounded-full bg-orange-100 px-2 py-0.5 text-[10px] font-extrabold uppercase tracking-wide text-orange-800 ring-1 ring-orange-300/80"
                        data-testid="badge-selected-slot-overtime"
                      >
                        Overtime
                      </span>
                    )}
                    {queueData.selectedSlot.windowState === 'ended' &&
                      !queueData.selectedSlot.isOvertime && (
                        <span
                          className="inline-flex items-center rounded-full bg-amber-100 px-2 py-0.5 text-[10px] font-bold uppercase tracking-wide text-amber-800 ring-1 ring-amber-200"
                          data-testid="badge-selected-slot-ended"
                        >
                          Ended
                        </span>
                      )}
                    {queueData.selectedSlot.windowState === 'upcoming' &&
                      queueData.date === getTodayIsoIst() && (
                        <span
                          className="inline-flex items-center rounded-full bg-sky-100 px-2 py-0.5 text-[10px] font-bold uppercase tracking-wide text-sky-800 ring-1 ring-sky-200"
                          data-testid="badge-selected-slot-upcoming"
                        >
                          Upcoming
                        </span>
                      )}
                    <StatusPill tone={sessionMeta.badgeTone} dot={false}>
                      {formatSlotRange(
                        queueData.selectedSlot.startTime,
                        queueData.selectedSlot.endTime,
                      )}
                    </StatusPill>
                    {isQueueStarted && queueData.session.startedAtDisplay && (
                      <span
                        className="rounded-full bg-emerald-600/10 px-2 py-0.5 text-[10.5px] font-bold text-emerald-900"
                        data-testid="badge-queue-started-at"
                      >
                        Started at {queueData.session.startedAtDisplay}
                      </span>
                    )}
                    {isQueueStarted && lateStartMinutes > 0 && (
                      <span
                        className="rounded-full bg-amber-500/20 px-2 py-0.5 text-[10.5px] font-bold text-amber-900"
                        data-testid="badge-queue-late-start"
                      >
                        Started {lateStartMinutes} min late
                      </span>
                    )}
                    {isQueueClosed && (
                      <span className="rounded-full bg-rose-600/10 px-2 py-0.5 text-[10.5px] font-bold text-rose-800">
                        Public QR bookings blocked
                      </span>
                    )}
                    {queueData.session.onlineBookingEnabled === false && (
                      <span
                        className="inline-flex items-center gap-1 rounded-full border border-amber-300 bg-amber-100 px-2 py-0.5 text-[10.5px] font-bold text-amber-900"
                        data-testid="badge-queue-online-booking-closed"
                      >
                        <Ban className="h-3 w-3 shrink-0" />
                        Online Booking Closed
                        {queueData.session.onlineBookingOverride === null &&
                          queueData.session.onlineBookingWeeklyDefault === false &&
                          ' (Weekly Default)'}
                      </span>
                    )}
                  </div>
                  <p className="mt-0.5 text-xs opacity-90" data-testid="queue-session-reason">
                    {queueData.session.statusReason
                      ? `Reason: ${queueData.session.statusReason}`
                      : queueData.session.onlineBookingEnabled === false
                        ? queueData.session.onlineBookingClosedReason
                          ? `Online booking closed: ${queueData.session.onlineBookingClosedReason} · Walk-in & phone bookings remain open.`
                          : 'Online/QR booking is closed for this slot. Reception walk-in & phone bookings remain open.'
                        : isNotStartedActive
                          ? 'Click Start Queue when the doctor is ready to begin. Waiting patients will be notified.'
                          : sessionStatus === 'active'
                            ? 'Queue is live. Patients can book open spots via QR code.'
                            : 'Status updated by clinic staff.'}
                  </p>
                </div>
              </div>

              {sessionStatus !== 'ended' && (
                <div
                  className="flex flex-wrap items-start gap-2 xl:shrink-0 xl:justify-end"
                  data-testid="queue-session-actions"
                >
                  {isNotStartedActive && (
                    <div
                      className="flex flex-col items-start"
                      title={
                        isFutureQueueDate
                          ? futureDateTooltip
                          : isEarlyStartBlocked
                            ? earlyStartTooltip
                            : undefined
                      }
                    >
                      <Button
                        type="button"
                        size="sm"
                        disabled={savingSession || isFutureQueueDate || isEarlyStartBlocked}
                        title={
                          isFutureQueueDate
                            ? futureDateTooltip
                            : isEarlyStartBlocked
                              ? earlyStartTooltip
                              : undefined
                        }
                        onClick={handleStartQueue}
                        className="h-9 rounded-xl bg-emerald-600 text-xs font-bold text-white hover:bg-emerald-700"
                        data-testid="button-queue-start"
                      >
                        <Play className="mr-1.5 h-3.5 w-3.5" />
                        Start Queue
                      </Button>
                      {isEarlyStartBlocked && (
                        <span
                          className="mt-1 text-[11px] font-medium text-slate-500"
                          data-testid="text-queue-start-available-from"
                        >
                          {earlyStartHelperText}
                        </span>
                      )}
                    </div>
                  )}
                  {sessionStatus === 'active' && (
                    <Button
                      type="button"
                      variant="outline"
                      size="sm"
                      disabled={savingSession || isFutureQueueDate}
                      title={isFutureQueueDate ? futureDateTooltip : undefined}
                      onClick={() => openSessionActionModal('pause')}
                      className="h-9 rounded-xl border-amber-300 bg-white text-xs font-bold text-amber-800 hover:bg-amber-50"
                      data-testid="button-queue-pause"
                    >
                      <PauseCircle className="mr-1.5 h-3.5 w-3.5" />
                      Pause Queue
                    </Button>
                  )}
                  {(sessionStatus === 'paused' || sessionStatus === 'stopped') && (
                    <div
                      className="flex flex-col items-start"
                      title={
                        isFutureQueueDate
                          ? futureDateTooltip
                          : isEarlyStartBlocked
                            ? earlyStartTooltip
                            : undefined
                      }
                    >
                      <Button
                        type="button"
                        size="sm"
                        disabled={savingSession || isFutureQueueDate || isEarlyStartBlocked}
                        title={
                          isFutureQueueDate
                            ? futureDateTooltip
                            : isEarlyStartBlocked
                              ? earlyStartTooltip
                              : undefined
                        }
                        onClick={handleResumeQueue}
                        className="h-9 rounded-xl bg-emerald-600 text-xs font-bold text-white hover:bg-emerald-700"
                        data-testid="button-queue-resume"
                      >
                        <Play className="mr-1.5 h-3.5 w-3.5" />
                        Resume Queue
                      </Button>
                      {isEarlyStartBlocked && (
                        <span
                          className="mt-1 text-[11px] font-medium text-slate-500"
                          data-testid="text-queue-resume-available-from"
                        >
                          {earlyStartHelperText}
                        </span>
                      )}
                    </div>
                  )}
                  {sessionStatus !== 'stopped' && (
                    <Button
                      type="button"
                      variant="outline"
                      size="sm"
                      disabled={savingSession || isFutureQueueDate}
                      title={isFutureQueueDate ? futureDateTooltip : undefined}
                      onClick={() => openSessionActionModal('stop')}
                      className="h-9 rounded-xl border-rose-300 bg-white text-xs font-bold text-rose-700 hover:bg-rose-50"
                      data-testid="button-queue-stop"
                    >
                      <StopCircle className="mr-1.5 h-3.5 w-3.5" />
                      Stop Queue
                    </Button>
                  )}
                  <Button
                    type="button"
                    variant="outline"
                    size="sm"
                    disabled={savingSession || isFutureQueueDate}
                    title={isFutureQueueDate ? futureDateTooltip : undefined}
                    onClick={() => openSessionActionModal('end')}
                    className="h-9 rounded-xl border-slate-300 bg-white text-xs font-bold text-slate-700 hover:bg-slate-100"
                    data-testid="button-queue-end"
                  >
                    <Square className="mr-1.5 h-3.5 w-3.5" />
                    End Queue
                  </Button>
                </div>
              )}
            </div>

            {queueApi.updateQueueSessionRoom && (
              <div
                className="flex flex-col gap-2 border-t border-current/15 pt-3 sm:flex-row sm:flex-wrap sm:items-center sm:gap-x-2.5 sm:gap-y-2"
                data-testid="queue-session-room-controls"
              >
                <div className="flex items-center gap-2">
                  <span className="inline-flex shrink-0 items-center gap-1.5 text-[11px] font-bold opacity-85">
                    {savingRoom ? (
                      <Loader2 className="h-3.5 w-3.5 animate-spin" />
                    ) : (
                      <DoorOpen className="h-3.5 w-3.5" />
                    )}
                    Room
                  </span>
                  {sessionStatus === 'ended' ? (
                    <span
                      className="inline-flex h-9 items-center rounded-xl border border-slate-300 bg-white/80 px-2.5 text-xs font-bold text-slate-700"
                      data-testid="text-clinic-session-room-readonly"
                    >
                      {queueData.session.roomName
                        ? `${queueData.session.roomName}${queueData.session.roomCode ? ` (${queueData.session.roomCode})` : ''}`
                        : 'Unassigned'}
                    </span>
                  ) : (
                    <Select
                      value={queueData.session.roomId ?? '__none__'}
                      onValueChange={handleSessionRoomChange}
                      disabled={savingRoom}
                    >
                      <SelectTrigger
                        className="h-9 min-w-[180px] flex-1 rounded-xl border-slate-300/80 bg-white text-xs font-bold text-[#172B4D] sm:w-[220px] sm:flex-initial"
                        data-testid="select-clinic-session-room"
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
                  )}
                </div>

                {sessionStatus !== 'ended' && (
                  <label
                    className="inline-flex h-9 w-fit cursor-pointer select-none items-center gap-1.5 rounded-xl border border-slate-300/80 bg-white/90 px-2.5 text-[11px] font-semibold text-[#172B4D] transition-colors hover:bg-white"
                    title="Send an immediate SMS/email alert to waiting patients when switching OPD rooms"
                  >
                    <Checkbox
                      checked={notifyOnRoomSwitch}
                      onCheckedChange={(checked) => setNotifyOnRoomSwitch(Boolean(checked))}
                      disabled={savingRoom}
                      data-testid="checkbox-clinic-notify-room-switch"
                    />
                    <span className="whitespace-nowrap">
                      Notify waiting
                      {queueData.capacity.waitingCount > 0
                        ? ` (${queueData.capacity.waitingCount})`
                        : ''}
                    </span>
                  </label>
                )}

                {queueApi.updateQueueSessionOnlineBooking && selectedDate >= getTodayIsoIst() && (
                  <div className="flex items-center gap-2 sm:ml-auto">
                    {queueData.session.onlineBookingEnabled === false ? (
                      <Button
                        type="button"
                        size="sm"
                        disabled={savingOnlineBooking}
                        onClick={() => handleUpdateOnlineBooking(true)}
                        className="h-9 rounded-xl bg-emerald-600 text-xs font-bold text-white hover:bg-emerald-700"
                        data-testid="button-reopen-online-booking"
                      >
                        {savingOnlineBooking ? (
                          <Loader2 className="mr-1.5 h-3.5 w-3.5 animate-spin" />
                        ) : (
                          <Globe className="mr-1.5 h-3.5 w-3.5" />
                        )}
                        Reopen Online Booking
                      </Button>
                    ) : (
                      <Button
                        type="button"
                        variant="outline"
                        size="sm"
                        disabled={savingOnlineBooking}
                        onClick={() => {
                          setStopOnlineReason('');
                          setOnlineBookingError(null);
                          setStopOnlineModalOpen(true);
                        }}
                        className="h-9 rounded-xl border-amber-300 bg-white text-xs font-bold text-amber-800 hover:bg-amber-50"
                        data-testid="button-stop-online-booking"
                      >
                        <Ban className="mr-1.5 h-3.5 w-3.5" />
                        Stop Online Booking
                      </Button>
                    )}
                  </div>
                )}
              </div>
            )}

            {!queueApi.updateQueueSessionRoom &&
              queueApi.updateQueueSessionOnlineBooking &&
              selectedDate >= getTodayIsoIst() && (
                <div
                  className="flex flex-wrap items-center justify-between gap-2 border-t border-current/15 pt-3"
                  data-testid="queue-session-online-booking-controls"
                >
                  <span className="inline-flex items-center gap-1.5 text-[11px] font-bold opacity-85">
                    {queueData.session.onlineBookingEnabled === false ? (
                      <>
                        <Ban className="h-3.5 w-3.5 text-amber-700" />
                        Patient online/QR booking is closed for this date
                      </>
                    ) : (
                      <>
                        <Globe className="h-3.5 w-3.5 text-emerald-700" />
                        Patient online/QR booking is open
                      </>
                    )}
                  </span>
                  {queueData.session.onlineBookingEnabled === false ? (
                    <Button
                      type="button"
                      size="sm"
                      disabled={savingOnlineBooking}
                      onClick={() => handleUpdateOnlineBooking(true)}
                      className="h-9 rounded-xl bg-emerald-600 text-xs font-bold text-white hover:bg-emerald-700"
                      data-testid="button-reopen-online-booking"
                    >
                      {savingOnlineBooking ? (
                        <Loader2 className="mr-1.5 h-3.5 w-3.5 animate-spin" />
                      ) : (
                        <Globe className="mr-1.5 h-3.5 w-3.5" />
                      )}
                      Reopen Online Booking
                    </Button>
                  ) : (
                    <Button
                      type="button"
                      variant="outline"
                      size="sm"
                      disabled={savingOnlineBooking}
                      onClick={() => {
                        setStopOnlineReason('');
                        setOnlineBookingError(null);
                        setStopOnlineModalOpen(true);
                      }}
                      className="h-9 rounded-xl border-amber-300 bg-white text-xs font-bold text-amber-800 hover:bg-amber-50"
                      data-testid="button-stop-online-booking"
                    >
                      <Ban className="mr-1.5 h-3.5 w-3.5" />
                      Stop Online Booking
                    </Button>
                  )}
                </div>
              )}

            {roomError && (
              <div
                className="flex items-start gap-2 rounded-xl border border-rose-300 bg-rose-50 px-3 py-2 text-xs font-semibold text-rose-800"
                data-testid="clinic-session-room-error"
              >
                <AlertCircle className="mt-0.5 h-4 w-4 shrink-0 text-rose-600" />
                <span>{roomError}</span>
              </div>
            )}
          </section>

          {/* Live Progress & Capacity Strip */}
          <section className="grid gap-3.5 sm:grid-cols-2 lg:grid-cols-4">
            {/* Currently Serving */}
            <div className="flex min-h-[124px] min-w-0 flex-col justify-between rounded-2xl border border-indigo-200/80 bg-white p-4 shadow-xs">
              <div className="flex items-center justify-between gap-2">
                <div className="truncate text-[10.5px] font-bold uppercase tracking-wider text-indigo-600">
                  In Consultation (Now)
                </div>
                {queueData.currentlyServing?.isPriorityOverride && (
                  <span
                    className="inline-flex shrink-0 items-center gap-0.5 rounded-full border border-amber-300 bg-amber-50 px-1.5 py-0.5 text-[9.5px] font-bold text-amber-800"
                    title={queueData.currentlyServing.priorityOverrideReason || 'Priority override'}
                  >
                    <ShieldAlert className="h-2.5 w-2.5" />
                    Priority
                  </span>
                )}
              </div>
              {queueData.currentlyServing ? (
                <div className="mt-2 flex min-w-0 items-center justify-between gap-2">
                  <div className="min-w-0 flex-1">
                    <div className="flex min-w-0 items-center gap-1.5">
                      <span className="shrink-0 font-mono text-lg font-black text-[#172C83]">
                        {queueData.currentlyServing.tokenCode}
                      </span>
                      <span
                        className="min-w-0 flex-1 truncate text-xs font-bold text-[#172B4D]"
                        title={queueData.currentlyServing.patientName}
                      >
                        {queueData.currentlyServing.patientName}
                      </span>
                    </div>
                    <div
                      className="truncate text-[11px] text-[#718096]"
                      title={
                        queueData.currentlyServing.patientEmail
                          ? `${queueData.currentlyServing.patientPhone} · ${queueData.currentlyServing.patientEmail}`
                          : queueData.currentlyServing.patientPhone
                      }
                    >
                      {queueData.currentlyServing.patientPhone}
                      {queueData.currentlyServing.patientEmail
                        ? ` · ${queueData.currentlyServing.patientEmail}`
                        : ''}
                    </div>
                    {queueData.currentlyServing.isPriorityOverride &&
                      queueData.currentlyServing.priorityOverrideReason && (
                        <div
                          className="truncate text-[10.5px] font-medium text-amber-800"
                          title={queueData.currentlyServing.priorityOverrideReason}
                        >
                          Override: {queueData.currentlyServing.priorityOverrideReason}
                        </div>
                      )}
                  </div>
                  <Button
                    type="button"
                    size="sm"
                    disabled={actioningTokenId === queueData.currentlyServing.id || isFutureQueueDate}
                    title={isFutureQueueDate ? futureDateTooltip : undefined}
                    onClick={() => handleTokenAction(queueData.currentlyServing!, 'complete')}
                    className="h-8 shrink-0 rounded-lg bg-emerald-600 px-2.5 text-[11px] font-bold text-white hover:bg-emerald-700"
                    data-testid="button-quick-complete-serving"
                  >
                    Out
                  </Button>
                </div>
              ) : (
                <div className="mt-2">
                  <div className="text-sm font-bold text-[#172B4D]">No patient inside</div>
                  <div className="mt-0.5 text-[11px] text-[#718096]">Call next token when ready</div>
                </div>
              )}
            </div>

            {/* Next Up */}
            <div className="flex min-h-[124px] min-w-0 flex-col justify-between rounded-2xl border border-[#DCE6F7] bg-white p-4 shadow-xs">
              <div className="text-[10.5px] font-bold uppercase tracking-wider text-[#315CEB]">
                Next Up in Queue
              </div>
              {queueData.nextUp ? (
                <div className="mt-2 flex min-w-0 items-center justify-between gap-2">
                  <div className="min-w-0 flex-1">
                    <div className="flex min-w-0 items-center gap-1.5">
                      <span className="shrink-0 font-mono text-lg font-black text-[#172B4D]">
                        {queueData.nextUp.tokenCode}
                      </span>
                      <span
                        className="min-w-0 flex-1 truncate text-xs font-bold text-[#172B4D]"
                        title={queueData.nextUp.patientName}
                      >
                        {queueData.nextUp.patientName}
                      </span>
                    </div>
                    <div
                      className="truncate text-[11px] text-[#718096]"
                      title={`${queueData.nextUp.status === 'checked_in' ? 'Arrived' : 'Not arrived yet'} · ${queueData.nextUp.tentativeTimeDisplay}`}
                    >
                      {queueData.nextUp.status === 'checked_in' ? 'Arrived' : 'Not arrived yet'} ·{' '}
                      <span className="whitespace-nowrap">
                        {queueData.nextUp.tentativeTimeDisplay}
                      </span>
                    </div>
                  </div>
                  {!queueData.currentlyServing && (
                    <Button
                      type="button"
                      size="sm"
                      disabled={
                        actioningTokenId === queueData.nextUp.id ||
                        isFutureQueueDate ||
                        !isSessionActive ||
                        queueData.nextUp.status !== 'checked_in' ||
                        Boolean(earliestArrivedToken && queueData.nextUp.id !== earliestArrivedToken.id)
                      }
                      title={
                        isFutureQueueDate
                          ? futureDateTooltip
                          : !isSessionActive
                            ? inactiveSessionTooltip
                            : queueData.nextUp.status !== 'checked_in'
                              ? 'Mark patient as Arrived before starting consultation'
                              : earliestArrivedToken &&
                                  queueData.nextUp.id !== earliestArrivedToken.id
                                ? `Call ${earliestArrivedToken.tokenCode} (${earliestArrivedToken.patientName}) in first`
                                : 'Start consultation (In)'
                      }
                      onClick={() => handleTokenAction(queueData.nextUp!, 'start_consultation')}
                      className="h-8 shrink-0 rounded-lg bg-[#315CEB] px-2.5 text-[11px] font-bold text-white hover:bg-[#172C83]"
                      data-testid="button-quick-call-next"
                    >
                      Call In
                    </Button>
                  )}
                </div>
              ) : (
                <div className="mt-2">
                  <div className="text-sm font-bold text-[#172B4D]">Waiting list empty</div>
                  <div className="mt-0.5 text-[11px] text-[#718096]">No pending patients in slot</div>
                </div>
              )}
            </div>

            {/* Slot Capacity */}
            <div className="flex min-h-[124px] flex-col justify-between rounded-2xl border border-[#DCE6F7] bg-white p-4 shadow-xs">
              <div className="flex items-center justify-between gap-2 text-[10.5px] font-bold uppercase tracking-wider text-[#5F6F86]">
                <span>Slot Capacity</span>
                {queueData.capacity.overbookedCount > 0 && (
                  <span className="whitespace-nowrap rounded-full bg-amber-100 px-2 py-0.5 text-[10px] font-bold text-amber-800">
                    +{queueData.capacity.overbookedCount} over
                  </span>
                )}
              </div>
              <div>
                <div className="flex items-baseline gap-1.5">
                  <span className="text-2xl font-black tabular-nums text-[#172B4D]" data-testid="queue-capacity-count">
                    {queueData.capacity.activeCount}
                  </span>
                  <span className="text-xs font-bold text-[#718096]">
                    / {queueData.capacity.totalSpots} spots
                  </span>
                </div>
                <div className="mt-2 h-1.5 w-full overflow-hidden rounded-full bg-[#EEF2FA]">
                  <div
                    className={cn(
                      'h-full rounded-full transition-all',
                      queueData.capacity.isFull ? 'bg-amber-500' : 'bg-[#315CEB]',
                    )}
                    style={{
                      width: `${Math.min(
                        100,
                        queueData.capacity.totalSpots > 0
                          ? Math.round((queueData.capacity.activeCount / queueData.capacity.totalSpots) * 100)
                          : 0,
                      )}%`,
                    }}
                  />
                </div>
                <div className="mt-1.5 text-[11px] text-[#5F6F86]">
                  {queueData.capacity.isFull
                    ? 'Capacity reached · Staff override available'
                    : `${queueData.capacity.remainingSpots} spot${queueData.capacity.remainingSpots === 1 ? '' : 's'} remaining`}
                </div>
              </div>
            </div>

            {/* Progress Breakdown */}
            <div className="flex min-h-[124px] flex-col justify-between rounded-2xl border border-[#DCE6F7] bg-white p-4 shadow-xs">
              <div className="text-[10.5px] font-bold uppercase tracking-wider text-[#5F6F86]">
                Session Progress
              </div>
              <div className="mt-2 grid grid-cols-2 gap-1.5">
                <div className="flex items-center justify-between gap-1 rounded-lg bg-[#F8FAFE] px-2.5 py-1.5 text-[11.5px]">
                  <span className="text-[#5F6F86]">Waiting</span>
                  <span className="font-extrabold tabular-nums text-[#172B4D]">
                    {queueData.capacity.waitingCount}
                  </span>
                </div>
                <div className="flex items-center justify-between gap-1 rounded-lg bg-sky-50/70 px-2.5 py-1.5 text-[11.5px]">
                  <span className="text-sky-800">Arrived</span>
                  <span className="font-extrabold tabular-nums text-sky-700">
                    {queueData.capacity.arrivedCount}
                  </span>
                </div>
                <div className="flex items-center justify-between gap-1 rounded-lg bg-emerald-50/70 px-2.5 py-1.5 text-[11.5px]">
                  <span className="text-emerald-800">Done</span>
                  <span className="font-extrabold tabular-nums text-emerald-700">
                    {queueData.capacity.completedCount}
                  </span>
                </div>
                <div className="flex items-center justify-between gap-1 rounded-lg bg-amber-50/80 px-2.5 py-1.5 text-[11.5px]">
                  <span className="truncate text-amber-800" title="Missed / Cancelled">
                    Missed
                  </span>
                  <span className="whitespace-nowrap font-extrabold tabular-nums text-amber-700">
                    {queueData.capacity.missedCount}/{queueData.capacity.cancelledCount}
                  </span>
                </div>
              </div>
            </div>
          </section>

          {/* Registered Tokens List */}
          <Panel
            title={`Registered Queue Tokens (${queueData.tokens.length})`}
            subtitle="Tokens are ordered by live consultation sequence. First miss moves a patient back by 3 tokens; second miss cancels automatically."
            actions={
              queueData.tokens.length > 0 || canEdit ? (
                <div className="flex flex-wrap items-center gap-2">
                  {queueData.tokens.length > 0 && (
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
                      data-testid="button-toggle-finished-tokens"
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
                  )}
                  {canEdit && (
                    <>
                      <Button
                        type="button"
                        variant="outline"
                        size="sm"
                        disabled={isQueueClosed}
                        onClick={() => openManualTokenModal('phone')}
                        className="h-8 rounded-xl border-[#DCE6F7] text-xs font-semibold text-[#172C83]"
                        data-testid="button-add-phone-token"
                      >
                        <Phone className="mr-1.5 h-3.5 w-3.5" />
                        Phone Booking
                      </Button>
                      <Button
                        type="button"
                        variant="outline"
                        size="sm"
                        disabled={isQueueClosed}
                        onClick={() => openManualTokenModal('walk_in')}
                        className="h-8 rounded-xl border-[#DCE6F7] text-xs font-semibold text-[#172C83]"
                        data-testid="button-add-walkin-token"
                      >
                        <Footprints className="mr-1.5 h-3.5 w-3.5" />
                        Walk-in Token
                      </Button>
                    </>
                  )}
                </div>
              ) : undefined
            }
          >
            {queueData.tokens.length === 0 ? (
              <div className="flex flex-col items-center">
                <EmptyState
                  icon={<Ticket className="h-8 w-8 text-[#9AA8C2]" />}
                  title="No patients registered in this slot yet"
                  description="Patients who scan the clinic or doctor QR code will appear here automatically, or you can issue a manual Phone or Walk-in token."
                />
                {canEdit && !isQueueClosed && (
                  <Button
                    type="button"
                    size="sm"
                    onClick={() => openManualTokenModal('walk_in')}
                    className="-mt-4 mb-4 rounded-xl bg-[#315CEB] text-xs font-bold text-white"
                  >
                    <Plus className="mr-1.5 h-3.5 w-3.5" />
                    Issue First Manual Token
                  </Button>
                )}
              </div>
            ) : visibleQueueTokens.length === 0 ? (
              <div
                className="m-4 flex flex-col items-center justify-center gap-2.5 rounded-2xl border border-dashed border-[#DCE6F7] bg-[#FAFBFD] px-6 py-8 text-center sm:m-5"
                data-testid="finished-tokens-hidden-empty"
              >
                <p className="text-sm font-semibold text-[#172B4D]">
                  All {finishedTokensCount} token{finishedTokensCount === 1 ? '' : 's'} in this slot
                  are completed or cancelled
                </p>
                <p className="max-w-md text-xs text-[#718096]">
                  Finished tokens are currently hidden to keep active queue actions in view.
                </p>
                <Button
                  type="button"
                  variant="outline"
                  size="sm"
                  onClick={() => setHideFinishedTokens(false)}
                  className="mt-1 h-8 rounded-xl border-[#DCE6F7] bg-white text-xs font-semibold text-[#172C83] hover:bg-[#EAF3FF]"
                  data-testid="button-expand-finished-tokens"
                >
                  <Eye className="mr-1.5 h-3.5 w-3.5" />
                  Show {finishedTokensCount} hidden finished token
                  {finishedTokensCount === 1 ? '' : 's'}
                </Button>
              </div>
            ) : (
              <div className="space-y-2.5" data-testid="queue-tokens-list">
                {visibleQueueTokens.map((token) => {
                  const statusMeta = TOKEN_STATUS_META[token.status] || TOKEN_STATUS_META.booked;
                  const isWaiting =
                    token.status === 'booked' ||
                    token.status === 'checked_in' ||
                    token.status === 'missed';
                  const isInConsult = token.status === 'in_consultation';
                  const isTerminal = isFinishedQueueTokenStatus(token.status);
                  const isBusy = actioningTokenId === token.id;
                  const isEarliestArrived =
                    token.status === 'checked_in' && earliestArrivedToken?.id === token.id;
                  const earlierArrivedTooltip = earliestArrivedToken
                    ? `Call ${earliestArrivedToken.tokenCode} (${earliestArrivedToken.patientName}) in first`
                    : undefined;

                  return (
                    <div
                      key={token.id}
                      className={cn(
                        'flex flex-wrap items-center justify-between gap-3 rounded-2xl border p-4 transition-colors',
                        isInConsult
                          ? 'border-indigo-300 bg-indigo-50/40'
                          : isTerminal
                            ? 'border-[#EDF2FA] bg-[#FAFBFD] opacity-80'
                            : 'border-[#DCE6F7] bg-white hover:border-[#B6CBF0]',
                      )}
                      data-testid={`queue-token-row-${token.tokenCode}`}
                    >
                      {/* Left: Token Code + Patient Details */}
                      <div className="flex min-w-0 max-w-full flex-1 basis-full items-start gap-3.5 sm:basis-[460px]">
                        <div
                          className={cn(
                            'flex h-13 w-15 shrink-0 flex-col items-center justify-center rounded-xl font-mono shadow-xs',
                            isInConsult
                              ? 'bg-gradient-to-br from-[#172C83] to-[#315CEB] text-white'
                              : token.status === 'completed'
                                ? 'bg-emerald-100 text-emerald-800'
                                : token.status === 'cancelled'
                                  ? 'bg-rose-100 text-rose-700'
                                  : 'bg-[#EAF3FF] text-[#172C83]',
                          )}
                        >
                          <span className="text-[9px] font-bold uppercase tracking-wider opacity-75">
                            {token.waitingPosition
                              ? `Seq #${token.waitingPosition}`
                              : isInConsult
                                ? 'IN'
                                : token.status === 'completed'
                                  ? 'DONE'
                                  : 'END'}
                          </span>
                          <span className="text-base font-black leading-tight">
                            {token.tokenCode}
                          </span>
                        </div>

                        <div className="min-w-0 flex-1 space-y-1">
                          <div className="flex flex-wrap items-center gap-1.5">
                            <span className="break-words text-sm font-extrabold text-[#172B4D]">
                              {token.patientName}
                            </span>
                            <span
                              className={cn(
                                'inline-flex items-center rounded-full border px-2 py-0.5 text-[10.5px] font-bold',
                                statusMeta.className,
                              )}
                            >
                              {statusMeta.label}
                            </span>
                            <span className="inline-flex items-center gap-1 rounded-full border border-[#DCE6F7] bg-[#F8FAFE] px-2 py-0.5 text-[10.5px] font-semibold text-[#4A5975]">
                              {token.bookingSource === 'phone' ? (
                                <Phone className="h-2.5 w-2.5 text-[#315CEB]" />
                              ) : token.bookingSource === 'walk_in' ? (
                                <Footprints className="h-2.5 w-2.5 text-teal-600" />
                              ) : (
                                <QrCode className="h-2.5 w-2.5 text-[#087DE5]" />
                              )}
                              {token.bookingSourceLabel}
                            </span>
                            {token.isOverbooked && (
                              <span className="rounded-full bg-amber-100 px-2 py-0.5 text-[10px] font-bold text-amber-800">
                                Overbooked
                              </span>
                            )}
                            {token.isLate && (
                              <span className="rounded-full bg-purple-100 px-2 py-0.5 text-[10px] font-bold text-purple-800">
                                Late Inserted
                              </span>
                            )}
                            {token.isRescheduled && (
                              <span
                                className="inline-flex items-center gap-1 rounded-full border border-cyan-200 bg-cyan-50 px-2 py-0.5 text-[10px] font-bold text-cyan-800"
                                data-testid={`token-rescheduled-badge-${token.tokenCode}`}
                              >
                                <CalendarClock className="h-2.5 w-2.5" />
                                Rescheduled
                              </span>
                            )}
                            {token.isPriorityOverride && (
                              <span
                                className="inline-flex items-center gap-1 rounded-full border border-amber-300 bg-amber-50 px-2 py-0.5 text-[10px] font-bold text-amber-900"
                                data-testid={`token-priority-badge-${token.tokenCode}`}
                              >
                                <ShieldAlert className="h-2.5 w-2.5 text-amber-700" />
                                Priority Override
                              </span>
                            )}
                            {token.missCount > 0 && (
                              <span
                                className="rounded-full bg-amber-100 px-2 py-0.5 text-[10px] font-bold text-amber-900"
                                data-testid={`token-miss-badge-${token.tokenCode}`}
                              >
                                Missed: {token.missCount}
                              </span>
                            )}
                          </div>

                          <div className="flex min-w-0 flex-wrap items-center gap-x-3 gap-y-1 text-xs text-[#5F6F86]">
                            <span className="whitespace-nowrap font-mono font-semibold text-[#172B4D]">
                              {token.patientPhone}
                            </span>
                            {token.patientEmail && (
                              <span
                                className="inline-flex min-w-0 max-w-full items-center gap-1 text-[#4A5975]"
                                title={token.patientEmail}
                                data-testid={`token-patient-email-${token.tokenCode}`}
                              >
                                <Mail className="h-3 w-3 shrink-0 text-[#315CEB]" />
                                <span className="truncate">{token.patientEmail}</span>
                              </span>
                            )}
                            {(token.patientAge !== null || token.patientGender) && (
                              <span className="whitespace-nowrap">
                                {[
                                  token.patientAge !== null ? `${token.patientAge} yrs` : null,
                                  token.patientGender,
                                ]
                                  .filter(Boolean)
                                  .join(' · ')}
                              </span>
                            )}
                            <span className="inline-flex items-center gap-1 whitespace-nowrap">
                              <Clock className="h-3 w-3 shrink-0 text-[#315CEB]" />
                              <span>
                                Est. <strong className="whitespace-nowrap">{token.tentativeTimeDisplay}</strong>{' '}
                                <span className="whitespace-nowrap">
                                  (arrive {token.recommendedArrivalTimeDisplay})
                                </span>
                              </span>
                            </span>
                          </div>

                          {token.notes && (
                            <p className="text-[11.5px] text-[#718096]">Note: {token.notes}</p>
                          )}
                          {token.isRescheduled &&
                            (token.previousScheduleSummary || token.rescheduleReason) && (
                              <p
                                className="text-[11.5px] font-medium text-cyan-800"
                                data-testid={`token-rescheduled-meta-${token.tokenCode}`}
                              >
                                {token.previousScheduleSummary
                                  ? `Moved from ${token.previousScheduleSummary}`
                                  : 'Rescheduled'}
                                {token.rescheduleReason ? ` · Reason: ${token.rescheduleReason}` : ''}
                              </p>
                            )}
                          {token.isPriorityOverride && (
                            <p
                              className="flex flex-wrap items-center gap-1 text-[11.5px] font-medium text-amber-900"
                              data-testid={`token-priority-meta-${token.tokenCode}`}
                            >
                              <ShieldAlert className="h-3 w-3 shrink-0 text-amber-700" />
                              <span>
                                Priority call-in:{' '}
                                {token.priorityOverrideReason || 'Clinical priority'}
                                {token.priorityOverrideBy
                                  ? ` · by ${token.priorityOverrideBy}`
                                  : ''}
                              </span>
                            </p>
                          )}
                          {token.cancelReason && token.status === 'cancelled' && (
                            <p className="text-[11.5px] font-semibold text-rose-700">
                              {token.cancelReason}
                            </p>
                          )}
                        </div>
                      </div>

                      {/* Right: Action Buttons */}
                      <div className="flex max-w-full flex-wrap items-center gap-1.5">
                        {(token.status === 'booked' || token.status === 'missed') && (
                          <Button
                            type="button"
                            variant="outline"
                            size="sm"
                            disabled={isBusy || isFutureQueueDate}
                            title={isFutureQueueDate ? futureDateTooltip : undefined}
                            onClick={() => handleTokenAction(token, 'arrived')}
                            className="h-8 rounded-lg border-sky-200 bg-sky-50 px-2.5 text-xs font-bold text-sky-800 hover:bg-sky-100"
                            data-testid={`button-arrived-${token.tokenCode}`}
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
                              isBusy ||
                              Boolean(queueData.currentlyServing) ||
                              isFutureQueueDate ||
                              !isSessionActive ||
                              token.status !== 'checked_in' ||
                              !isEarliestArrived
                            }
                            onClick={() => handleTokenAction(token, 'start_consultation')}
                            title={
                              isFutureQueueDate
                                ? futureDateTooltip
                                : !isSessionActive
                                  ? inactiveSessionTooltip
                                  : token.status !== 'checked_in'
                                    ? 'Mark patient as Arrived before starting consultation'
                                    : queueData.currentlyServing
                                      ? `Complete ${queueData.currentlyServing.tokenCode} before starting another consultation`
                                      : !isEarliestArrived && earlierArrivedTooltip
                                        ? earlierArrivedTooltip
                                        : 'Start consultation (In)'
                            }
                            className="h-8 rounded-lg bg-[#315CEB] px-2.5 text-xs font-bold text-white hover:bg-[#172C83]"
                            data-testid={`button-in-${token.tokenCode}`}
                          >
                            <ArrowRight className="mr-1 h-3.5 w-3.5" />
                            In
                          </Button>
                        )}

                        {canEdit && token.status === 'checked_in' && !isEarliestArrived && (
                          <Button
                            type="button"
                            variant="outline"
                            size="sm"
                            disabled={
                              isBusy ||
                              Boolean(queueData.currentlyServing) ||
                              isFutureQueueDate ||
                              !isSessionActive
                            }
                            onClick={() => openPriorityCallInDialog(token)}
                            title={
                              isFutureQueueDate
                                ? futureDateTooltip
                                : !isSessionActive
                                  ? inactiveSessionTooltip
                                  : queueData.currentlyServing
                                    ? `Complete ${queueData.currentlyServing.tokenCode} before starting another consultation`
                                    : 'Call this urgent arrived patient ahead of earlier arrived tokens (reason required)'
                            }
                            className="h-8 rounded-lg border-amber-300 bg-amber-50 px-2.5 text-xs font-bold text-amber-900 hover:bg-amber-100"
                            data-testid={`button-priority-in-${token.tokenCode}`}
                          >
                            <ShieldAlert className="mr-1 h-3.5 w-3.5 text-amber-700" />
                            Priority Call In
                          </Button>
                        )}

                        {(isInConsult || token.status === 'checked_in') && (
                          <Button
                            type="button"
                            size="sm"
                            disabled={
                              isBusy ||
                              isFutureQueueDate ||
                              (!isInConsult &&
                                (!isSessionActive ||
                                  Boolean(queueData.currentlyServing) ||
                                  !isEarliestArrived))
                            }
                            title={
                              isFutureQueueDate
                                ? futureDateTooltip
                                : !isInConsult && !isSessionActive
                                  ? inactiveSessionTooltip
                                  : !isInConsult && queueData.currentlyServing
                                    ? `Complete ${queueData.currentlyServing.tokenCode} before completing another consultation`
                                    : !isInConsult && !isEarliestArrived && earlierArrivedTooltip
                                      ? earlierArrivedTooltip
                                      : 'Complete consultation (Out)'
                            }
                            onClick={() => handleTokenAction(token, 'complete')}
                            className="h-8 rounded-lg bg-emerald-600 px-3 text-xs font-bold text-white hover:bg-emerald-700"
                            data-testid={`button-out-${token.tokenCode}`}
                          >
                            <CheckCircle2 className="mr-1 h-3.5 w-3.5" />
                            Complete (Out)
                          </Button>
                        )}

                        {isWaiting && (
                          <>
                            <Button
                              type="button"
                              variant="outline"
                              size="sm"
                              disabled={isBusy || isFutureQueueDate || !isSessionActive}
                              onClick={() => handleTokenAction(token, 'missed')}
                              title={
                                isFutureQueueDate
                                  ? futureDateTooltip
                                  : !isSessionActive
                                    ? inactiveSessionTooltip
                                    : token.missCount >= 1
                                      ? '2nd miss will automatically cancel this appointment'
                                      : '1st miss moves token back after 3 waiting tokens'
                              }
                              className="h-8 rounded-lg border-amber-200 bg-amber-50 px-2.5 text-xs font-bold text-amber-800 hover:bg-amber-100"
                              data-testid={`button-missed-${token.tokenCode}`}
                            >
                              <UserX className="mr-1 h-3.5 w-3.5" />
                              {token.missCount >= 1 ? 'Missed (Cancel)' : 'Missed'}
                            </Button>

                            <Button
                              type="button"
                              variant="outline"
                              size="sm"
                              disabled={isBusy || isFutureQueueDate || !isSessionActive}
                              title={
                                isFutureQueueDate
                                  ? futureDateTooltip
                                  : !isSessionActive
                                    ? inactiveSessionTooltip
                                    : 'Mark late and insert at a specific queue position'
                              }
                              onClick={() => openLateInsertDialog(token)}
                              className="h-8 rounded-lg border-purple-200 bg-purple-50 px-2.5 text-xs font-bold text-purple-800 hover:bg-purple-100"
                              data-testid={`button-late-${token.tokenCode}`}
                            >
                              <ListOrdered className="mr-1 h-3.5 w-3.5" />
                              Late / Insert
                            </Button>

                            {queueApi.rescheduleToken && (
                              <Button
                                type="button"
                                variant="outline"
                                size="sm"
                                disabled={isBusy}
                                onClick={() => openRescheduleDialog(token)}
                                className="h-8 rounded-lg border-cyan-200 bg-cyan-50 px-2.5 text-xs font-bold text-cyan-800 hover:bg-cyan-100"
                                data-testid={`button-reschedule-${token.tokenCode}`}
                              >
                                <CalendarClock className="mr-1 h-3.5 w-3.5" />
                                Reschedule
                              </Button>
                            )}

                            <Button
                              type="button"
                              variant="ghost"
                              size="sm"
                              disabled={isBusy}
                              onClick={() => handleTokenAction(token, 'cancel')}
                              className="h-8 rounded-lg px-2 text-xs font-semibold text-rose-600 hover:bg-rose-50 hover:text-rose-700"
                              data-testid={`button-cancel-${token.tokenCode}`}
                            >
                              <XCircle className="h-3.5 w-3.5" />
                            </Button>
                          </>
                        )}
                      </div>
                    </div>
                  );
                })}
                {hideFinishedTokens && finishedTokensCount > 0 && (
                  <div
                    className="flex flex-wrap items-center justify-between gap-2 rounded-xl border border-[#E6ECF7] bg-[#FAFBFD] px-3.5 py-2.5 text-xs text-[#5F6F86]"
                    data-testid="hidden-finished-tokens-banner"
                  >
                    <span>
                      <strong className="font-semibold text-[#172B4D]">
                        {finishedTokensCount}
                      </strong>{' '}
                      completed or cancelled token{finishedTokensCount === 1 ? '' : 's'} hidden
                    </span>
                    <button
                      type="button"
                      onClick={() => setHideFinishedTokens(false)}
                      className="inline-flex cursor-pointer items-center gap-1 font-semibold text-[#315CEB] hover:text-[#172C83] hover:underline"
                      data-testid="button-show-hidden-finished-tokens"
                    >
                      <Eye className="h-3.5 w-3.5" />
                      Show finished
                    </button>
                  </div>
                )}
              </div>
            )}
          </Panel>
        </>
      ) : null}

      {/* Book Slot & Issue Token Dialog (supports up to 3 months / 90 days ahead) */}
      <Dialog open={manualModalOpen} onOpenChange={setManualModalOpen}>
        <DialogContent
          className="max-h-[90vh] max-w-2xl overflow-y-auto rounded-2xl"
          data-testid="book-slot-token-dialog"
        >
          <DialogHeader>
            <DialogTitle className="text-lg font-extrabold text-[#172B4D]">
              Book Slot &amp; Issue Token
            </DialogTitle>
            <DialogDescription className="text-xs text-[#5F6F86]">
              Book an OPD slot and generate a queue token for today or up to 3 months ahead (
              {formatIsoDateShort(bookingMinDate)} – {formatIsoDateShort(bookingMaxDate)}).
            </DialogDescription>
          </DialogHeader>

          <form onSubmit={handleManualTokenSubmit} className="space-y-4">
            {/* Branch & Doctor Selection */}
            <div className={cn('grid gap-3', isGroup ? 'sm:grid-cols-2' : 'grid-cols-1')}>
              {isGroup && (
                <div>
                  <Label className="text-xs font-bold text-[#172B4D]">Clinic / Branch *</Label>
                  {isBranchSession && me.branch ? (
                    <div
                      className="mt-1 flex h-10 items-center gap-2 rounded-xl border border-[#DCE6F7] bg-[#F8FAFE] px-3 text-xs font-bold text-[#172B4D]"
                      data-testid="manual-locked-branch"
                    >
                      <Building2 className="h-3.5 w-3.5 text-[#315CEB]" />
                      <span className="truncate">{me.branch.branchName}</span>
                    </div>
                  ) : branches.length > 0 ? (
                    <Select
                      value={manualBranchId || branches[0].id}
                      onValueChange={(val) => {
                        setManualBranchId(val);
                        setManualSlotId('');
                        setManualError(null);
                      }}
                    >
                      <SelectTrigger
                        className="mt-1 h-10 rounded-xl border-[#DCE6F7] text-xs font-semibold"
                        data-testid="select-manual-branch"
                      >
                        <SelectValue placeholder="Select branch">
                          {(() => {
                            const activeBranch = branches.find(
                              (b) => b.id === (manualBranchId || branches[0].id),
                            );
                            return activeBranch
                              ? `${activeBranch.branchName} (${activeBranch.city})`
                              : '';
                          })()}
                        </SelectValue>
                      </SelectTrigger>
                      <SelectContent>
                        {branches.map((b) => (
                          <SelectItem key={b.id} value={b.id}>
                            {b.branchName} ({b.city})
                          </SelectItem>
                        ))}
                      </SelectContent>
                    </Select>
                  ) : (
                    <div className="mt-1 flex h-10 items-center rounded-xl border border-[#DCE6F7] bg-[#F8FAFE] px-3 text-xs text-[#5F6F86]">
                      No branches available
                    </div>
                  )}
                </div>
              )}

              <div>
                <Label className="text-xs font-bold text-[#172B4D]">Doctor *</Label>
                {manualScopedDoctors.length > 0 ? (
                  <Select
                    value={
                      manualScopedDoctors.some((d) => d.id === manualDoctorId)
                        ? manualDoctorId
                        : manualScopedDoctors[0].id
                    }
                    onValueChange={(val) => {
                      setManualDoctorId(val);
                      setManualSlotId('');
                      setManualError(null);
                    }}
                  >
                    <SelectTrigger
                      className="mt-1 h-10 rounded-xl border-[#DCE6F7] text-xs font-semibold"
                      data-testid="select-manual-doctor"
                    >
                      <SelectValue placeholder="Select a doctor">
                        {(() => {
                          const activeDoc =
                            manualScopedDoctors.find((d) => d.id === manualDoctorId) ??
                            manualScopedDoctors[0];
                          return activeDoc
                            ? `${formatDoctorName(activeDoc)} · ${activeDoc.specialization}`
                            : '';
                        })()}
                      </SelectValue>
                    </SelectTrigger>
                    <SelectContent>
                      {manualScopedDoctors.map((doc) => (
                        <SelectItem key={doc.id} value={doc.id}>
                          {formatDoctorName(doc)} · {doc.specialization}
                        </SelectItem>
                      ))}
                    </SelectContent>
                  </Select>
                ) : (
                  <div
                    className="mt-1 flex h-10 items-center rounded-xl border border-[#DCE6F7] bg-[#F8FAFE] px-3 text-xs text-[#5F6F86]"
                    data-testid="select-manual-doctor"
                  >
                    No doctors mapped to this branch
                  </div>
                )}
              </div>
            </div>

            {/* 90-Day Doctor Availability Calendar & Filters (Today through +90 Days) */}
            <div>
              <div className="mb-1.5 flex flex-wrap items-center justify-between gap-2">
                <Label className="text-xs font-bold text-[#172B4D]">
                  Appointment Date *{' '}
                  <span className="font-normal text-[#5F6F86]">
                    (Today – {formatIsoDateShort(bookingMaxDate)}, max {bookingMaxAdvanceDays} days)
                  </span>
                </Label>
                <Input
                  type="date"
                  min={bookingMinDate}
                  max={bookingMaxDate}
                  value={manualDate}
                  onChange={(e) => handleManualDateChange(e.target.value)}
                  className="h-8 w-[156px] shrink-0 rounded-lg border-[#DCE6F7] px-2.5 text-xs font-semibold text-[#172B4D]"
                  required
                  data-testid="input-manual-booking-date"
                />
              </div>

              <DoctorAvailabilityCalendar
                availability={manualAvailability}
                loading={loadingManualAvailability}
                error={manualAvailabilityError}
                selectedDate={manualDate}
                minDate={bookingMinDate}
                maxDate={bookingMaxDate}
                maxAdvanceDays={bookingMaxAdvanceDays}
                doctorLabel={
                  selectedManualDoctor ? formatDoctorName(selectedManualDoctor) : undefined
                }
                onSelectDate={handleManualDateChange}
                onRetry={() => setManualAvailabilityRetryKey((k) => k + 1)}
              />
            </div>

            {/* OPD Time Slot Selection */}
            <div>
              <Label className="mb-1.5 block text-xs font-bold text-[#172B4D]">
                OPD Time Slot on {formatIsoDateShort(manualDate)}
                {manualSlotDayOfWeek ? ` (${manualSlotDayOfWeek})` : ''} *
              </Label>
              {loadingManualSlots ? (
                <div className="flex items-center gap-2 rounded-xl border border-[#E6ECF7] bg-[#F8FAFE] px-3.5 py-4 text-xs text-[#5F6F86]">
                  <Loader2 className="h-4 w-4 animate-spin text-[#315CEB]" />
                  Loading slots for {selectedManualDoctor ? formatDoctorName(selectedManualDoctor) : 'doctor'}...
                </div>
              ) : manualSlotsError ? (
                <div className="rounded-xl border border-rose-200 bg-rose-50 px-3.5 py-3 text-xs font-semibold text-rose-700">
                  {manualSlotsError}
                </div>
              ) : manualSlots.length === 0 ? (
                <div
                  className="rounded-xl border border-amber-200 bg-amber-50/70 px-3.5 py-3 text-xs text-amber-900"
                  data-testid="manual-no-slots-notice"
                >
                  No OPD slots are configured for{' '}
                  <strong>{selectedManualDoctor ? formatDoctorName(selectedManualDoctor) : 'this doctor'}</strong> on{' '}
                  {formatIsoDateShort(manualDate)}
                  {manualSlotDayOfWeek ? ` (${manualSlotDayOfWeek})` : ''}. Pick another date within
                  the next 3 months.
                </div>
              ) : (
                <div className="space-y-2">
                  <div
                    className="grid max-h-52 gap-2 overflow-y-auto sm:grid-cols-2"
                    data-testid="manual-slot-list"
                  >
                    {manualSlots.map((slot) => {
                      const isPast = Boolean(slot.isPast);
                      const isClosed =
                        slot.queueStatus === 'stopped' || slot.queueStatus === 'ended';
                      const bookable = isSlotBookable(slot);
                      const isSelected = manualSlotId === slot.id;
                      const remainingSpots = Math.max(0, slot.totalSpots - slot.bookedCount);
                      const isFull = slot.totalSpots > 0 && slot.bookedCount >= slot.totalSpots;

                      return (
                        <button
                          key={slot.id}
                          type="button"
                          disabled={!bookable}
                          onClick={() => handleSelectManualSlot(slot)}
                          className={cn(
                            'rounded-xl border px-3 py-2.5 text-left text-xs transition-all',
                            !bookable
                              ? 'cursor-not-allowed border-[#E6ECF7] bg-slate-50 text-slate-400'
                              : isSelected
                                ? 'border-[#315CEB] bg-[#EAF3FF] text-[#172C83] shadow-xs'
                                : 'border-[#DCE6F7] bg-white text-[#172B4D] hover:border-[#B6CBF0] hover:bg-[#F8FAFE]',
                          )}
                          data-testid={`button-manual-slot-${slot.id}`}
                        >
                          <div className="flex flex-wrap items-center justify-between gap-1.5">
                            <span className="font-bold">
                              {formatSlotRange(slot.startTime, slot.endTime)}
                              {slot.label ? ` · ${slot.label}` : ''}
                            </span>
                            {slot.roomName && (
                              <span className="inline-flex items-center gap-1 rounded-md bg-white/90 px-1.5 py-0.5 text-[10px] font-extrabold text-[#172C83] ring-1 ring-[#D4E2F8]">
                                <DoorOpen className="h-2.5 w-2.5 text-[#315CEB]" />
                                {slot.roomName}
                              </span>
                            )}
                          </div>
                          <div className="mt-1 flex flex-wrap items-center gap-1.5 text-[10.5px]">
                            {slot.isUnavailable ? (
                              <span className="rounded bg-rose-100 px-1.5 py-0.5 font-semibold text-rose-700">
                                Unavailable
                                {slot.unavailabilityReason ? ` · ${slot.unavailabilityReason}` : ''}
                              </span>
                            ) : isClosed ? (
                              <span className="rounded bg-rose-100 px-1.5 py-0.5 font-semibold text-rose-700">
                                Queue {slot.queueStatus}
                              </span>
                            ) : isPast ? (
                              <span className="rounded bg-slate-200/80 px-1.5 py-0.5 font-semibold text-slate-600">
                                Ended · Past slot
                              </span>
                            ) : isFull ? (
                              <span className="rounded bg-amber-100 px-1.5 py-0.5 font-semibold text-amber-800">
                                Full ({slot.bookedCount}/{slot.totalSpots}) · Override available
                              </span>
                            ) : (
                              <span className="text-[#5F6F86]">
                                {remainingSpots} {remainingSpots === 1 ? 'spot' : 'spots'} left (
                                {slot.bookedCount}/{slot.totalSpots})
                              </span>
                            )}
                            {bookable && slot.queueStatus === 'paused' && (
                              <span className="rounded bg-amber-100 px-1.5 py-0.5 font-semibold text-amber-800">
                                Paused
                              </span>
                            )}
                          </div>
                        </button>
                      );
                    })}
                  </div>
                  {!manualSlots.some((s) => isSlotBookable(s)) && (
                    <div
                      className="rounded-xl border border-amber-200 bg-amber-50/70 px-3.5 py-2.5 text-xs text-amber-900"
                      data-testid="manual-no-bookable-slots-notice"
                    >
                      {manualSlots.every((s) => s.isPast)
                        ? `All OPD slots for ${formatIsoDateShort(manualDate)} have already ended. Pick an upcoming date to book a token.`
                        : `No upcoming bookable OPD slots remain on ${formatIsoDateShort(manualDate)}. Pick an upcoming date or another doctor.`}
                    </div>
                  )}
                </div>
              )}
            </div>

            {/* Booking Source Toggle */}
            <div className="grid grid-cols-2 gap-2">
              <button
                type="button"
                onClick={() => {
                  setManualSource('phone');
                  setManualMarkArrived(false);
                }}
                className={cn(
                  'flex items-center justify-center gap-2 rounded-xl border py-2.5 text-xs font-bold transition-all',
                  manualSource === 'phone'
                    ? 'border-[#315CEB] bg-[#EAF3FF] text-[#172C83]'
                    : 'border-[#DCE6F7] bg-white text-[#5F6F86]',
                )}
                data-testid="button-source-phone"
              >
                <Phone className="h-4 w-4" />
                {isManualFutureDate ? 'Advance / Phone Booking' : 'Phone Call Booking'}
              </button>
              <button
                type="button"
                onClick={() => {
                  setManualSource('walk_in');
                  setManualMarkArrived(!isManualFutureDate);
                }}
                className={cn(
                  'flex items-center justify-center gap-2 rounded-xl border py-2.5 text-xs font-bold transition-all',
                  manualSource === 'walk_in'
                    ? 'border-[#315CEB] bg-[#EAF3FF] text-[#172C83]'
                    : 'border-[#DCE6F7] bg-white text-[#5F6F86]',
                )}
                data-testid="button-source-walkin"
              >
                <Footprints className="h-4 w-4" />
                {isManualFutureDate ? 'Front-Desk Advance' : 'Walk-in Patient'}
              </button>
            </div>

            <div className="space-y-2">
              <div className="grid gap-3 sm:grid-cols-2">
                <div>
                  <Label className="text-xs font-bold text-[#172B4D]">Mobile Number *</Label>
                  <div className="relative mt-1">
                    <Input
                      value={manualPhone}
                      onChange={(e) => setManualPhone(e.target.value)}
                      placeholder="10-digit mobile number"
                      className="h-10 rounded-xl pr-8"
                      required
                      data-testid="input-manual-patient-phone"
                    />
                    {patientLookupStatus === 'loading' && (
                      <Loader2
                        className="pointer-events-none absolute right-2.5 top-1/2 h-4 w-4 -translate-y-1/2 animate-spin text-[#315CEB]"
                        aria-label="Looking up patient"
                      />
                    )}
                    {patientLookupStatus === 'found' && (
                      <UserCheck
                        className="pointer-events-none absolute right-2.5 top-1/2 h-4 w-4 -translate-y-1/2 text-emerald-600"
                        aria-label="Returning patient matched"
                      />
                    )}
                  </div>
                </div>
                <div>
                  <Label className="text-xs font-bold text-[#172B4D]">Patient Full Name *</Label>
                  <Input
                    value={manualName}
                    onChange={(e) => setManualName(e.target.value)}
                    placeholder="e.g. Ramesh Kulkarni"
                    className="mt-1 h-10 rounded-xl"
                    required
                    data-testid="input-manual-patient-name"
                  />
                </div>
              </div>

              {patientLookupStatus === 'loading' && (
                <div
                  className="flex items-center gap-1.5 text-[11.5px] font-medium text-[#5F6F86]"
                  data-testid="manual-patient-lookup-loading"
                >
                  <Loader2 className="h-3.5 w-3.5 animate-spin text-[#315CEB]" />
                  <span>Checking returning patient record...</span>
                </div>
              )}

              {patientLookupStatus === 'found' && matchedPatient && (
                <div
                  className="flex items-center gap-2 rounded-xl border border-emerald-200 bg-emerald-50/80 px-3 py-2 text-[11.5px] text-emerald-900"
                  data-testid="manual-patient-lookup-matched"
                >
                  <UserCheck className="h-4 w-4 shrink-0 text-emerald-600" />
                  <span>
                    <strong>Returning patient matched</strong>
                    {' · '}
                    {matchedPatient.visitCount}{' '}
                    {matchedPatient.visitCount === 1 ? 'prior visit' : 'prior visits'}
                    {matchedPatient.lastVisitDate
                      ? ` · Last visit ${formatIsoDateShort(matchedPatient.lastVisitDate)}`
                      : ''}
                    . Details prefilled — you can edit any field before issuing.
                  </span>
                </div>
              )}

              {patientLookupStatus === 'not_found' && (
                <div
                  className="text-[11.5px] font-medium text-[#5F6F86]"
                  data-testid="manual-patient-lookup-new"
                >
                  No prior visit found for this number — enter patient details manually.
                </div>
              )}
            </div>

            <div>
              <Label className="text-xs font-bold text-[#172B4D]">
                Patient Email ID (optional)
              </Label>
              <Input
                type="email"
                value={manualEmail}
                onChange={(e) => setManualEmail(e.target.value)}
                placeholder="e.g. patient@example.com"
                className="mt-1 h-10 rounded-xl"
                data-testid="input-manual-patient-email"
              />
            </div>

            <div className="grid gap-3 sm:grid-cols-2">
              <div>
                <Label className="text-xs font-bold text-[#172B4D]">Age (optional)</Label>
                <Input
                  type="number"
                  min={0}
                  max={120}
                  value={manualAge}
                  onChange={(e) => setManualAge(e.target.value)}
                  placeholder="e.g. 42"
                  className="mt-1 h-10 rounded-xl"
                />
              </div>
              <div>
                <Label className="text-xs font-bold text-[#172B4D]">Gender (optional)</Label>
                <Select
                  value={manualGender || 'none'}
                  onValueChange={(v) => setManualGender(v === 'none' ? '' : v)}
                >
                  <SelectTrigger className="mt-1 h-10 rounded-xl">
                    <SelectValue placeholder="Select gender" />
                  </SelectTrigger>
                  <SelectContent>
                    <SelectItem value="none">Not specified</SelectItem>
                    <SelectItem value="Male">Male</SelectItem>
                    <SelectItem value="Female">Female</SelectItem>
                    <SelectItem value="Other">Other</SelectItem>
                  </SelectContent>
                </Select>
              </div>
            </div>

            <div>
              <Label className="text-xs font-bold text-[#172B4D]">Notes (optional)</Label>
              <Input
                value={manualNotes}
                onChange={(e) => setManualNotes(e.target.value)}
                placeholder="Reason for visit or receptionist note"
                className="mt-1 h-10 rounded-xl"
              />
            </div>

            {isManualFutureDate ? (
              <div
                className="flex items-center gap-2 rounded-xl border border-[#DCE6F7] bg-[#F8FAFE] px-3 py-2.5 text-xs font-medium text-[#4A5975]"
                data-testid="manual-future-booked-notice"
              >
                <CalendarClock className="h-4 w-4 shrink-0 text-[#315CEB]" />
                <span>
                  Advance bookings for future dates start in <strong>Booked</strong> status until
                  the patient checks in on {formatIsoDateShort(manualDate)}.
                </span>
              </div>
            ) : (
              <label className="flex items-center gap-2.5 rounded-xl border border-[#E6ECF7] bg-[#F8FAFE] px-3 py-2.5 text-xs font-semibold text-[#172B4D]">
                <Checkbox
                  checked={manualMarkArrived}
                  onCheckedChange={(v) => setManualMarkArrived(Boolean(v))}
                  data-testid="checkbox-manual-arrived"
                />
                Mark patient as Arrived immediately
              </label>
            )}

            {/* Explicit Capacity Override Confirmation */}
            {manualNeedsOverride && selectedManualSlot && (
              <div
                className="space-y-2.5 rounded-xl border border-amber-300 bg-amber-50 p-3.5"
                data-testid="manual-overbook-warning"
              >
                <div className="flex items-start gap-2 text-xs text-amber-950">
                  <AlertTriangle className="mt-0.5 h-4 w-4 shrink-0 text-amber-600" />
                  <div>
                    <div className="font-extrabold">Slot capacity reached</div>
                    <p className="mt-0.5 text-[11.5px]">
                      This slot already has{' '}
                      <strong>
                        {selectedManualSlot.bookedCount}/{selectedManualSlot.totalSpots}
                      </strong>{' '}
                      tokens registered. Confirm below to override capacity and issue an overbooked
                      token.
                    </p>
                  </div>
                </div>
                <label className="flex items-center gap-2 text-xs font-bold text-amber-950">
                  <Checkbox
                    checked={manualConfirmOverbook}
                    onCheckedChange={(v) => setManualConfirmOverbook(Boolean(v))}
                    data-testid="checkbox-confirm-overbook"
                  />
                  Confirm capacity override and issue token
                </label>
                {manualConfirmOverbook && (
                  <Input
                    value={manualOverbookReason}
                    onChange={(e) => setManualOverbookReason(e.target.value)}
                    placeholder="Optional override reason (e.g. Urgent follow-up)"
                    className="h-9 rounded-lg border-amber-200 bg-white text-xs"
                    data-testid="input-overbook-reason"
                  />
                )}
              </div>
            )}

            {manualError && (
              <div className="rounded-xl border border-rose-200 bg-rose-50 px-3 py-2 text-xs font-semibold text-rose-700">
                {manualError}
              </div>
            )}

            <DialogFooter>
              <Button
                type="button"
                variant="outline"
                onClick={() => setManualModalOpen(false)}
                className="rounded-xl"
              >
                Cancel
              </Button>
              <Button
                type="submit"
                disabled={
                  savingManual ||
                  loadingManualSlots ||
                  !manualDoctorId ||
                  !selectedManualSlot ||
                  !isSlotBookable(selectedManualSlot)
                }
                className="rounded-xl bg-[#315CEB] font-bold text-white hover:bg-[#172C83]"
                data-testid="button-submit-manual-token"
              >
                {savingManual && <Loader2 className="mr-1.5 h-3.5 w-3.5 animate-spin" />}
                {manualNeedsOverride && manualConfirmOverbook
                  ? 'Confirm Override & Issue Token'
                  : 'Book Slot & Issue Token'}
              </Button>
            </DialogFooter>
          </form>
        </DialogContent>
      </Dialog>

      {/* Queue Pause / Stop / End Reason Modal */}
      <Dialog
        open={Boolean(sessionAction)}
        onOpenChange={(open) => {
          if (!open) setSessionAction(null);
        }}
      >
        <DialogContent className="max-h-[90vh] max-w-lg overflow-y-auto rounded-2xl">
          <DialogHeader>
            <DialogTitle className="text-lg font-extrabold text-[#172B4D]">
              {sessionAction === 'pause'
                ? 'Pause Slot Queue'
                : sessionAction === 'stop'
                  ? 'Stop Slot Queue'
                  : 'End Slot Queue'}
            </DialogTitle>
            <DialogDescription className="text-xs text-[#5F6F86]">
              {sessionAction === 'pause'
                ? 'Temporarily pause this queue. The reason will be visible to clinic staff and patients viewing their token.'
                : sessionAction === 'stop'
                  ? 'Stopping the queue immediately blocks new public QR bookings for this slot and shows the reason to patients.'
                  : 'Ending the queue closes this slot permanently and blocks all new public QR bookings.'}
            </DialogDescription>
          </DialogHeader>

          <form onSubmit={handleSessionActionSubmit} className="space-y-3.5">
            {sessionAction && (
              <div className="flex flex-wrap gap-1.5">
                {SESSION_REASON_PRESETS[sessionAction].map((preset) => (
                  <button
                    key={preset}
                    type="button"
                    onClick={() => setSessionReason(preset)}
                    className="rounded-full border border-[#DCE6F7] bg-[#F8FAFE] px-2.5 py-1 text-[11px] font-semibold text-[#172C83] hover:bg-[#EAF3FF]"
                  >
                    {preset}
                  </button>
                ))}
              </div>
            )}

            <div>
              <Label className="text-xs font-bold text-[#172B4D]">Reason *</Label>
              <Textarea
                value={sessionReason}
                onChange={(e) => setSessionReason(e.target.value)}
                placeholder="Enter the reason shown to staff and patients..."
                rows={3}
                className="mt-1 rounded-xl text-xs"
                required
                data-testid="textarea-session-reason"
              />
            </div>

            {(sessionAction === 'stop' || sessionAction === 'end') && (
              <QueueCloseCancelOptions
                action={sessionAction}
                remainingTokens={waitingTokens}
                cancelMode={sessionCancelMode}
                onCancelModeChange={(mode) => {
                  setSessionCancelMode(mode);
                  setSessionError(null);
                }}
                selectedBookingIds={sessionCancelBookingIds}
                onSelectedBookingIdsChange={(ids) => {
                  setSessionCancelBookingIds(ids);
                  setSessionError(null);
                }}
                disabled={savingSession}
              />
            )}

            {sessionError && (
              <div
                className="rounded-xl border border-rose-200 bg-rose-50 px-3 py-2 text-xs font-semibold text-rose-700"
                data-testid="session-action-error"
              >
                {sessionError}
              </div>
            )}

            <DialogFooter>
              <Button
                type="button"
                variant="outline"
                onClick={() => setSessionAction(null)}
                className="rounded-xl"
              >
                Cancel
              </Button>
              <Button
                type="submit"
                disabled={
                  savingSession ||
                  ((sessionAction === 'stop' || sessionAction === 'end') &&
                    waitingTokens.length > 0 &&
                    sessionCancelMode === 'selected' &&
                    sessionCancelBookingIds.length === 0)
                }
                className={cn(
                  'rounded-xl font-bold text-white',
                  sessionAction === 'pause'
                    ? 'bg-amber-600 hover:bg-amber-700'
                    : 'bg-rose-600 hover:bg-rose-700',
                )}
                data-testid="button-confirm-session-action"
              >
                {savingSession && <Loader2 className="mr-1.5 h-3.5 w-3.5 animate-spin" />}
                Confirm {sessionAction === 'pause' ? 'Pause' : sessionAction === 'stop' ? 'Stop' : 'End'}
                {(sessionAction === 'stop' || sessionAction === 'end') &&
                  waitingTokens.length > 0 &&
                  sessionCancelMode === 'all' &&
                  ` & Cancel (${waitingTokens.length})`}
                {(sessionAction === 'stop' || sessionAction === 'end') &&
                  waitingTokens.length > 0 &&
                  sessionCancelMode === 'selected' &&
                  sessionCancelBookingIds.length > 0 &&
                  ` & Cancel (${sessionCancelBookingIds.length})`}
              </Button>
            </DialogFooter>
          </form>
        </DialogContent>
      </Dialog>

      {/* Stop Online Booking Dialog */}
      <Dialog
        open={stopOnlineModalOpen}
        onOpenChange={(open) => {
          if (!open && !savingOnlineBooking) {
            setStopOnlineModalOpen(false);
            setOnlineBookingError(null);
          }
        }}
      >
        <DialogContent className="max-w-md rounded-2xl">
          <DialogHeader>
            <DialogTitle className="text-lg font-extrabold text-[#172B4D]">
              Stop Online Booking for This Slot
            </DialogTitle>
            <DialogDescription className="text-xs text-[#5F6F86]">
              Patients will not be able to book this slot via the public or QR page on{' '}
              <strong>{formatIsoDateShort(selectedDate)}</strong>. Existing bookings stay intact,
              the OPD queue keeps running normally, and reception can still issue walk-in or phone
              tokens.
            </DialogDescription>
          </DialogHeader>
          <form
            onSubmit={(e) => {
              e.preventDefault();
              handleUpdateOnlineBooking(false, stopOnlineReason);
            }}
            className="space-y-3.5"
          >
            <div className="space-y-1.5">
              <Label
                htmlFor="stop-online-booking-reason"
                className="text-xs font-bold text-[#172B4D]"
              >
                Reason (optional — shown to patients)
              </Label>
              <Input
                id="stop-online-booking-reason"
                value={stopOnlineReason}
                onChange={(e) => setStopOnlineReason(e.target.value)}
                placeholder="e.g. Walk-in rush, reception booking only"
                maxLength={500}
                className="h-10 rounded-xl text-xs"
                data-testid="input-stop-online-booking-reason"
              />
            </div>

            {onlineBookingError && (
              <div className="rounded-xl border border-rose-200 bg-rose-50 px-3 py-2 text-xs font-semibold text-rose-700">
                {onlineBookingError}
              </div>
            )}

            <DialogFooter>
              <Button
                type="button"
                variant="outline"
                disabled={savingOnlineBooking}
                onClick={() => setStopOnlineModalOpen(false)}
                className="rounded-xl text-xs font-bold"
              >
                Cancel
              </Button>
              <Button
                type="submit"
                disabled={savingOnlineBooking}
                className="rounded-xl bg-amber-600 text-xs font-bold text-white hover:bg-amber-700"
                data-testid="button-confirm-stop-online-booking"
              >
                {savingOnlineBooking && <Loader2 className="mr-1.5 h-3.5 w-3.5 animate-spin" />}
                Stop Online Booking
              </Button>
            </DialogFooter>
          </form>
        </DialogContent>
      </Dialog>

      {/* Mark Late & Insert Position Dialog */}
      <Dialog
        open={Boolean(lateToken)}
        onOpenChange={(open) => {
          if (!open) setLateToken(null);
        }}
      >
        <DialogContent className="max-w-md rounded-2xl">
          <DialogHeader>
            <DialogTitle className="text-lg font-extrabold text-[#172B4D]">
              Mark Late & Insert in Queue
            </DialogTitle>
            <DialogDescription className="text-xs text-[#5F6F86]">
              Insert <strong>{lateToken?.tokenCode}</strong> ({lateToken?.patientName}) at a specific
              waiting position. The patient will be marked Arrived &amp; Late, and waiting sequence
              numbers will update automatically.
            </DialogDescription>
          </DialogHeader>

          <form onSubmit={handleLateInsertSubmit} className="space-y-4">
            <div>
              <Label className="text-xs font-bold text-[#172B4D]">
                Target Waiting Position (1 to {Math.max(1, waitingTokens.length)})
              </Label>
              <Input
                type="number"
                min={1}
                max={Math.max(1, waitingTokens.length)}
                value={lateTargetPos}
                onChange={(e) => setLateTargetPos(e.target.value)}
                className="mt-1 h-10 rounded-xl font-mono font-bold"
                required
                data-testid="input-late-target-position"
              />
            </div>

            {waitingTokens.length > 0 && (
              <div className="max-h-44 space-y-1 overflow-y-auto rounded-xl border border-[#E6ECF7] bg-[#F8FAFE] p-2.5">
                <div className="mb-1 text-[10.5px] font-bold uppercase tracking-wider text-[#5F6F86]">
                  Current Waiting Order (click to pick position)
                </div>
                {waitingTokens.map((wt, idx) => (
                  <button
                    key={wt.id}
                    type="button"
                    onClick={() => setLateTargetPos(String(idx + 1))}
                    className={cn(
                      'flex w-full items-center justify-between rounded-lg px-2.5 py-1.5 text-left text-xs transition-colors',
                      String(idx + 1) === lateTargetPos
                        ? 'bg-[#EAF3FF] font-bold text-[#172C83]'
                        : 'hover:bg-white text-[#4A5975]',
                    )}
                  >
                    <span>
                      <strong className="font-mono">#{idx + 1}</strong> · {wt.tokenCode}{' '}
                      {wt.patientName}
                    </span>
                    {wt.id === lateToken?.id && (
                      <span className="rounded bg-purple-100 px-1.5 py-0.5 text-[10px] font-bold text-purple-800">
                        Selected
                      </span>
                    )}
                  </button>
                ))}
              </div>
            )}

            {lateError && (
              <div className="rounded-xl border border-rose-200 bg-rose-50 px-3 py-2 text-xs font-semibold text-rose-700">
                {lateError}
              </div>
            )}

            <DialogFooter>
              <Button
                type="button"
                variant="outline"
                onClick={() => setLateToken(null)}
                className="rounded-xl"
              >
                Cancel
              </Button>
              <Button
                type="submit"
                disabled={savingLate}
                className="rounded-xl bg-purple-700 font-bold text-white hover:bg-purple-800"
                data-testid="button-confirm-late-insert"
              >
                {savingLate && <Loader2 className="mr-1.5 h-3.5 w-3.5 animate-spin" />}
                Insert at Position #{lateTargetPos || 1}
              </Button>
            </DialogFooter>
          </form>
        </DialogContent>
      </Dialog>

      {/* Reschedule Appointment Dialog */}
      <Dialog
        open={Boolean(rescheduleToken)}
        onOpenChange={(open) => {
          if (!open) setRescheduleToken(null);
        }}
      >
        <DialogContent className="max-w-lg rounded-2xl" data-testid="reschedule-appointment-dialog">
          <DialogHeader>
            <DialogTitle className="text-lg font-extrabold text-[#172B4D]">
              Reschedule Appointment
            </DialogTitle>
            <DialogDescription className="text-xs text-[#5F6F86]">
              Move <strong>{rescheduleToken?.tokenCode}</strong> ({rescheduleToken?.patientName}) to
              a new date and available OPD slot for{' '}
              <strong>{formatDoctorName(queueData?.doctor)}</strong>. A new token number and updated
              tentative time will be assigned and sent to the patient.
            </DialogDescription>
          </DialogHeader>

          {rescheduleToken && (
            <form onSubmit={handleRescheduleSubmit} className="space-y-4">
              <div className="rounded-xl border border-[#E6ECF7] bg-[#F8FAFE] px-3.5 py-2.5 text-xs text-[#4A5975]">
                <div className="font-bold text-[#172B4D]">
                  Current Booking: {rescheduleToken.tokenCode} · {rescheduleToken.patientName} (
                  {rescheduleToken.patientPhone})
                </div>
                <div className="mt-0.5">
                  {formatIsoDateShort(rescheduleToken.bookingDate)} ·{' '}
                  {formatSlotRange(rescheduleToken.slotStartTime, rescheduleToken.slotEndTime)}
                  {rescheduleToken.slotLabel ? ` (${rescheduleToken.slotLabel})` : ''}
                </div>
              </div>

              {/* Target Date */}
              <div>
                <Label className="mb-1.5 block text-xs font-bold text-[#172B4D]">
                  New Appointment Date *
                </Label>
                <div className="flex flex-wrap items-center gap-2">
                  <Input
                    type="date"
                    min={getTodayIsoIst()}
                    value={rescheduleDate}
                    onChange={(e) => handleRescheduleDateChange(e.target.value)}
                    className="h-10 w-[176px] rounded-xl border-[#DCE6F7] px-3 text-xs font-semibold text-[#172B4D]"
                    required
                    data-testid="input-reschedule-date"
                  />
                  <Button
                    type="button"
                    variant="outline"
                    size="sm"
                    onClick={() => handleRescheduleDateChange(getTodayIsoIst())}
                    className={cn(
                      'h-10 rounded-xl border-[#DCE6F7] px-3 text-xs font-semibold',
                      rescheduleDate === getTodayIsoIst()
                        ? 'border-[#315CEB]/40 bg-[#EAF3FF] text-[#172C83]'
                        : 'text-[#4A5975]',
                    )}
                  >
                    Today
                  </Button>
                  <Button
                    type="button"
                    variant="outline"
                    size="sm"
                    onClick={() => handleRescheduleDateChange(getOffsetIsoIst(1))}
                    className={cn(
                      'h-10 rounded-xl border-[#DCE6F7] px-3 text-xs font-semibold',
                      rescheduleDate === getOffsetIsoIst(1)
                        ? 'border-[#315CEB]/40 bg-[#EAF3FF] text-[#172C83]'
                        : 'text-[#4A5975]',
                    )}
                  >
                    Tomorrow
                  </Button>
                </div>
              </div>

              {/* Target Slot Picker */}
              <div>
                <Label className="mb-1.5 block text-xs font-bold text-[#172B4D]">
                  Available Slots on {formatIsoDateShort(rescheduleDate)}
                  {rescheduleDayOfWeek ? ` (${rescheduleDayOfWeek})` : ''} *
                </Label>
                {loadingRescheduleSlots ? (
                  <div className="flex items-center gap-2 rounded-xl border border-[#E6ECF7] bg-[#F8FAFE] px-3.5 py-4 text-xs text-[#5F6F86]">
                    <Loader2 className="h-4 w-4 animate-spin text-[#315CEB]" />
                    Loading doctor slots...
                  </div>
                ) : rescheduleSlots.length === 0 ? (
                  <div className="rounded-xl border border-amber-200 bg-amber-50/70 px-3.5 py-3 text-xs text-amber-900">
                    No OPD slots are configured for this doctor on {formatIsoDateShort(rescheduleDate)}
                    . Please pick another date.
                  </div>
                ) : (
                  <div className="space-y-2">
                    <div className="grid max-h-48 gap-2 overflow-y-auto sm:grid-cols-2">
                      {rescheduleSlots.map((slot) => {
                        const isCurrent = isSameScheduleSlot(rescheduleToken, rescheduleDate, slot);
                        const isPast = Boolean(slot.isPast);
                        const isClosed =
                          slot.queueStatus === 'stopped' || slot.queueStatus === 'ended';
                        const disabled = isCurrent || isPast || slot.isUnavailable || isClosed;
                        const isSelected = rescheduleSlotId === slot.id;
                        const isFull = slot.totalSpots > 0 && slot.bookedCount >= slot.totalSpots;

                        return (
                          <button
                            key={slot.id}
                            type="button"
                            disabled={disabled}
                            onClick={() => handleSelectRescheduleSlot(slot)}
                            className={cn(
                              'rounded-xl border px-3 py-2.5 text-left text-xs transition-all',
                              disabled
                                ? 'cursor-not-allowed border-[#E6ECF7] bg-slate-50 text-slate-400'
                                : isSelected
                                  ? 'border-[#315CEB] bg-[#EAF3FF] text-[#172C83] shadow-xs'
                                  : 'border-[#DCE6F7] bg-white text-[#172B4D] hover:border-[#B6CBF0] hover:bg-[#F8FAFE]',
                            )}
                            data-testid={`button-reschedule-slot-${slot.id}`}
                          >
                            <div className="font-bold">
                              {formatSlotRange(slot.startTime, slot.endTime)}
                              {slot.label ? ` · ${slot.label}` : ''}
                            </div>
                            <div className="mt-0.5 text-[10.5px]">
                              {isCurrent ? (
                                <span className="font-semibold text-slate-500">
                                  {isPast ? 'Current slot · Ended' : 'Current slot'}
                                </span>
                              ) : slot.isUnavailable ? (
                                <span className="font-semibold text-rose-600">
                                  Unavailable
                                  {slot.unavailabilityReason ? ` (${slot.unavailabilityReason})` : ''}
                                </span>
                              ) : isClosed ? (
                                <span className="font-semibold text-rose-600">
                                  Queue {slot.queueStatus}
                                </span>
                              ) : isPast ? (
                                <span className="font-semibold text-slate-500">
                                  Ended · Past slot
                                </span>
                              ) : isFull ? (
                                <span className="font-semibold text-amber-700">
                                  Full ({slot.bookedCount}/{slot.totalSpots}) · Override required
                                </span>
                              ) : (
                                <span className="text-[#5F6F86]">
                                  {slot.bookedCount}/{slot.totalSpots} spots booked
                                </span>
                              )}
                            </div>
                          </button>
                        );
                      })}
                    </div>
                    {!rescheduleSlots.some((s) =>
                      isSlotEligibleForReschedule(rescheduleToken, rescheduleDate, s),
                    ) && (
                      <div
                        className="rounded-xl border border-amber-200 bg-amber-50/70 px-3.5 py-2.5 text-xs text-amber-900"
                        data-testid="reschedule-no-bookable-slots-notice"
                      >
                        {rescheduleSlots.every((s) => s.isPast)
                          ? `All OPD slots for ${formatIsoDateShort(rescheduleDate)} have already ended. Pick an upcoming date to reschedule.`
                          : `No upcoming slots are available for rescheduling on ${formatIsoDateShort(rescheduleDate)}. Pick another date.`}
                      </div>
                    )}
                  </div>
                )}
              </div>

              {/* Optional Reason */}
              <div>
                <Label className="text-xs font-bold text-[#172B4D]">
                  Reason for Rescheduling (optional)
                </Label>
                <Input
                  value={rescheduleReason}
                  onChange={(e) => setRescheduleReason(e.target.value)}
                  placeholder="e.g. Patient requested evening slot / Doctor schedule update"
                  maxLength={255}
                  className="mt-1 h-10 rounded-xl"
                  data-testid="input-reschedule-reason"
                />
              </div>

              {/* Capacity Override Confirmation */}
              {rescheduleNeedsOverride && (
                <div
                  className="space-y-2.5 rounded-xl border border-amber-300 bg-amber-50 p-3.5"
                  data-testid="reschedule-overbook-warning"
                >
                  <div className="flex items-start gap-2 text-xs text-amber-950">
                    <AlertTriangle className="mt-0.5 h-4 w-4 shrink-0 text-amber-600" />
                    <div>
                      <div className="font-extrabold">Target slot capacity reached</div>
                      <p className="mt-0.5 text-[11.5px]">
                        The selected slot is at capacity. Confirm below to override capacity and
                        move this appointment into the slot.
                      </p>
                    </div>
                  </div>
                  <label className="flex items-center gap-2 text-xs font-bold text-amber-950">
                    <Checkbox
                      checked={rescheduleConfirmOverbook}
                      onCheckedChange={(v) => setRescheduleConfirmOverbook(Boolean(v))}
                      data-testid="checkbox-reschedule-confirm-overbook"
                    />
                    Confirm capacity override and reschedule
                  </label>
                  {rescheduleConfirmOverbook && (
                    <Input
                      value={rescheduleOverbookReason}
                      onChange={(e) => setRescheduleOverbookReason(e.target.value)}
                      placeholder="Optional override reason"
                      className="h-9 rounded-lg border-amber-200 bg-white text-xs"
                      data-testid="input-reschedule-overbook-reason"
                    />
                  )}
                </div>
              )}

              {rescheduleError && (
                <div className="rounded-xl border border-rose-200 bg-rose-50 px-3 py-2 text-xs font-semibold text-rose-700">
                  {rescheduleError}
                </div>
              )}

              <DialogFooter>
                <Button
                  type="button"
                  variant="outline"
                  onClick={() => setRescheduleToken(null)}
                  className="rounded-xl"
                >
                  Cancel
                </Button>
                <Button
                  type="submit"
                  disabled={savingReschedule || !rescheduleSlotId || loadingRescheduleSlots}
                  className="rounded-xl bg-[#315CEB] font-bold text-white hover:bg-[#172C83]"
                  data-testid="button-confirm-reschedule"
                >
                  {savingReschedule && <Loader2 className="mr-1.5 h-3.5 w-3.5 animate-spin" />}
                  {rescheduleNeedsOverride && rescheduleConfirmOverbook
                    ? 'Confirm Override & Reschedule'
                    : 'Confirm Reschedule'}
                </Button>
              </DialogFooter>
            </form>
          )}
        </DialogContent>
      </Dialog>

      <PriorityCallInDialog
        open={Boolean(priorityToken)}
        token={priorityToken}
        earlierArrivedToken={earliestArrivedToken}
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
    </div>
  );
}
