import { useEffect, useMemo, useRef, useState, type FormEvent } from 'react';
import {
  AlertTriangle,
  Building2,
  CalendarClock,
  CalendarPlus,
  DoorOpen,
  Footprints,
  Loader2,
  MapPin,
  Phone,
  UserCheck,
} from 'lucide-react';
import { DoctorAvailabilityCalendar } from '@/components/doctor-availability-calendar';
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
import { useToast } from '@/hooks/use-toast';
import type {
  ClinicPatientLookupMatch,
  ClinicQueueSlotSummary,
  ClinicQueueToken,
  DoctorAvailabilityCalendarResponse,
} from '@/lib/clinic-api';
import {
  DoctorApiError,
  doctorPortalApi,
  type DoctorClinicOverview,
} from '@/lib/doctor-api';
import {
  formatIsoDateShort,
  formatSlotRange,
  getOffsetIsoIst,
  getTodayIsoIst,
} from '@/lib/schedule-utils';
import { cn } from '@/lib/utils';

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

function isSlotBookable(slot: ClinicQueueSlotSummary): boolean {
  return (
    !slot.isPast &&
    !slot.isUnavailable &&
    slot.queueStatus !== 'stopped' &&
    slot.queueStatus !== 'ended'
  );
}

export interface DoctorBookingPrefill {
  mode?: 'manual' | 'followup';
  clinicDoctorId?: string | null;
  branchId?: string | null;
  date?: string | null;
  slotId?: string | null;
  patientName?: string | null;
  patientPhone?: string | null;
  patientEmail?: string | null;
  patientAge?: number | null;
  patientGender?: string | null;
  notes?: string | null;
}

interface DoctorManualBookingDialogProps {
  open: boolean;
  onOpenChange: (open: boolean) => void;
  clinics: DoctorClinicOverview[];
  doctorName: string;
  initialContext?: DoctorBookingPrefill | null;
  onBooked: (result: {
    token: ClinicQueueToken;
    clinicDoctorId: string;
    branchId: string | null;
    bookingDate: string;
    slotId: string;
  }) => void;
}

export function DoctorManualBookingDialog({
  open,
  onOpenChange,
  clinics,
  doctorName,
  initialContext,
  onBooked,
}: DoctorManualBookingDialogProps) {
  const { toast } = useToast();

  // Only clinics where both clinic & doctor profile are active (and for group clinics, at least one active branch mapping)
  const bookableClinics = useMemo(() => {
    return clinics.filter((c) => {
      if (c.clinicStatus !== 'active' || c.doctorStatus !== 'active') return false;
      if (c.clinicType === 'group') {
        const realBranches = c.branches.filter((b) => b.branchId);
        if (realBranches.length > 0) {
          return realBranches.some((b) => b.status === 'active' && b.branchStatus !== 'inactive');
        }
      }
      return true;
    });
  }, [clinics]);

  const todayIso = getTodayIsoIst();
  const [clinicDoctorId, setClinicDoctorId] = useState<string>('');
  const [branchId, setBranchId] = useState<string>('');
  const [bookingDate, setBookingDate] = useState<string>(todayIso);
  const [slotId, setSlotId] = useState<string>('');
  const [slots, setSlots] = useState<ClinicQueueSlotSummary[]>([]);
  const [slotDayOfWeek, setSlotDayOfWeek] = useState<string>('');
  const [loadingSlots, setLoadingSlots] = useState(false);
  const [slotsError, setSlotsError] = useState<string | null>(null);

  const [availability, setAvailability] = useState<DoctorAvailabilityCalendarResponse | null>(null);
  const [loadingAvailability, setLoadingAvailability] = useState(false);
  const [availabilityError, setAvailabilityError] = useState<string | null>(null);
  const [availabilityRetryKey, setAvailabilityRetryKey] = useState(0);

  const [bookingSource, setBookingSource] = useState<'phone' | 'walk_in'>('phone');
  const [patientName, setPatientName] = useState('');
  const [patientPhone, setPatientPhone] = useState('');
  const [patientEmail, setPatientEmail] = useState('');
  const [patientAge, setPatientAge] = useState('');
  const [patientGender, setPatientGender] = useState('');
  const [notes, setNotes] = useState('');
  const [markArrived, setMarkArrived] = useState(false);
  const [needsOverride, setNeedsOverride] = useState(false);
  const [confirmOverbook, setConfirmOverbook] = useState(false);
  const [overbookReason, setOverbookReason] = useState('');
  const [formError, setFormError] = useState<string | null>(null);
  const [saving, setSaving] = useState(false);

  const [lookupStatus, setLookupStatus] = useState<PatientLookupStatus>('idle');
  const [matchedPatient, setMatchedPatient] = useState<ClinicPatientLookupMatch | null>(null);
  const lookupReqIdRef = useRef(0);
  const lastAutofilledPhoneRef = useRef<string | null>(null);

  const bookingMinDate = availability?.bookingWindow?.minDate || todayIso;
  const bookingMaxDate = availability?.bookingWindow?.maxDate || getOffsetIsoIst(90);
  const bookingMaxAdvanceDays = availability?.bookingWindow?.maxAdvanceDays ?? 90;

  const selectedClinic = useMemo(
    () => bookableClinics.find((c) => c.clinicDoctorId === clinicDoctorId) || bookableClinics[0] || null,
    [bookableClinics, clinicDoctorId],
  );

  const activeBranches = useMemo(() => {
    if (!selectedClinic || selectedClinic.clinicType !== 'group') return [];
    return selectedClinic.branches.filter(
      (b) => b.branchId && b.status === 'active' && b.branchStatus !== 'inactive',
    );
  }, [selectedClinic]);

  const effectiveBranchId = useMemo(() => {
    if (activeBranches.length === 0) return '';
    if (branchId && activeBranches.some((b) => b.branchId === branchId)) return branchId;
    return activeBranches[0].branchId || '';
  }, [activeBranches, branchId]);

  const selectedSlot = useMemo(
    () => slots.find((s) => s.id === slotId) || null,
    [slots, slotId],
  );

  const isFollowUpMode = initialContext?.mode === 'followup';
  const isFutureDate = Boolean(bookingDate && bookingDate > bookingMinDate);

  // Initialize form state whenever the dialog opens
  useEffect(() => {
    if (!open) return;

    const minIso = getTodayIsoIst();
    const maxIso = getOffsetIsoIst(90);

    const preferredClinic =
      (initialContext?.clinicDoctorId &&
        bookableClinics.find((c) => c.clinicDoctorId === initialContext.clinicDoctorId)) ||
      bookableClinics[0] ||
      null;

    const preferredBranches =
      preferredClinic && preferredClinic.clinicType === 'group'
        ? preferredClinic.branches.filter(
            (b) => b.branchId && b.status === 'active' && b.branchStatus !== 'inactive',
          )
        : [];
    const preferredBranchId =
      initialContext?.branchId &&
      preferredBranches.some((b) => b.branchId === initialContext.branchId)
        ? initialContext.branchId
        : preferredBranches[0]?.branchId || '';

    const rawDate = initialContext?.date || minIso;
    const clampedDate = rawDate >= minIso && rawDate <= maxIso ? rawDate : minIso;
    const isFuture = clampedDate > minIso;

    const prefillPhone = (initialContext?.patientPhone || '').trim();
    const normalizedPrefill = normalizeLookupPhoneCandidate(prefillPhone);

    setClinicDoctorId(preferredClinic?.clinicDoctorId || '');
    setBranchId(preferredBranchId);
    setBookingDate(clampedDate);
    setSlotId(initialContext?.slotId || '');
    setSlots([]);
    setSlotDayOfWeek('');
    setSlotsError(null);
    setAvailability(null);
    setAvailabilityError(null);
    setBookingSource(isFuture || initialContext?.mode === 'followup' ? 'phone' : 'walk_in');
    setPatientName((initialContext?.patientName || '').trim());
    setPatientPhone(prefillPhone);
    setPatientEmail((initialContext?.patientEmail || '').trim());
    setPatientAge(initialContext?.patientAge != null ? String(initialContext.patientAge) : '');
    setPatientGender(normalizeGenderOption(initialContext?.patientGender));
    setNotes((initialContext?.notes || '').trim());
    setMarkArrived(!isFuture && initialContext?.mode !== 'followup');
    setNeedsOverride(false);
    setConfirmOverbook(false);
    setOverbookReason('');
    setFormError(null);
    lookupReqIdRef.current += 1;
    lastAutofilledPhoneRef.current = normalizedPrefill;
    setLookupStatus('idle');
    setMatchedPatient(null);
  }, [open, initialContext, bookableClinics]);

  // Keep branchId synced when switching clinic inside dialog
  useEffect(() => {
    if (!open || !selectedClinic) return;
    if (activeBranches.length === 0) {
      if (branchId) setBranchId('');
      return;
    }
    if (!activeBranches.some((b) => b.branchId === branchId)) {
      setBranchId(activeBranches[0].branchId || '');
    }
  }, [open, selectedClinic, activeBranches, branchId]);

  // Load 90-day doctor availability summary for selected clinic & branch
  useEffect(() => {
    if (!open) return;
    if (!selectedClinic) {
      setAvailability(null);
      setAvailabilityError(null);
      setLoadingAvailability(false);
      return;
    }

    const controller = new AbortController();
    let cancelled = false;
    setLoadingAvailability(true);
    setAvailabilityError(null);

    doctorPortalApi
      .getDoctorAvailability(
        {
          clinicDoctorId: selectedClinic.clinicDoctorId,
          branchId: effectiveBranchId || null,
          days: 90,
        },
        { signal: controller.signal },
      )
      .then((res) => {
        if (cancelled) return;
        setAvailability(res);
      })
      .catch((err) => {
        if (cancelled || controller.signal.aborted) return;
        setAvailability(null);
        setAvailabilityError(
          err instanceof Error ? err.message : 'Unable to load 90-day availability.',
        );
      })
      .finally(() => {
        if (!cancelled) setLoadingAvailability(false);
      });

    return () => {
      cancelled = true;
      controller.abort();
    };
  }, [open, selectedClinic, effectiveBranchId, availabilityRetryKey]);

  // Load OPD slots for selected clinic, branch, and date
  useEffect(() => {
    if (!open) return;
    if (!selectedClinic || !bookingDate) {
      setSlots([]);
      setSlotDayOfWeek('');
      setSlotId('');
      setSlotsError(null);
      return;
    }
    if (bookingDate < bookingMinDate || bookingDate > bookingMaxDate) {
      setSlots([]);
      setSlotDayOfWeek('');
      setSlotId('');
      setNeedsOverride(false);
      setSlotsError(
        `Please pick a date between ${formatIsoDateShort(bookingMinDate)} and ${formatIsoDateShort(bookingMaxDate)} (up to ${bookingMaxAdvanceDays} days ahead).`,
      );
      return;
    }

    const controller = new AbortController();
    let cancelled = false;
    setLoadingSlots(true);
    setSlotsError(null);

    doctorPortalApi
      .getSlotQueue(
        {
          clinicDoctorId: selectedClinic.clinicDoctorId,
          date: bookingDate,
          branchId: effectiveBranchId || null,
        },
        { signal: controller.signal },
      )
      .then((res) => {
        if (cancelled) return;
        const fetchedSlots = res.availableSlots || [];
        setSlots(fetchedSlots);
        setSlotDayOfWeek(res.dayOfWeek || '');
        setSlotId((prevSlotId) => {
          const prevValid = fetchedSlots.find((s) => s.id === prevSlotId && isSlotBookable(s));
          const chosen = prevValid || fetchedSlots.find((s) => isSlotBookable(s)) || null;
          const isFull = Boolean(
            chosen && chosen.totalSpots > 0 && chosen.bookedCount >= chosen.totalSpots,
          );
          setNeedsOverride(isFull);
          setConfirmOverbook(false);
          setOverbookReason('');
          return chosen?.id || '';
        });
      })
      .catch((err) => {
        if (cancelled || controller.signal.aborted) return;
        setSlots([]);
        setSlotDayOfWeek('');
        setSlotId('');
        setNeedsOverride(false);
        setSlotsError(err instanceof Error ? err.message : 'Unable to load slots for this date.');
      })
      .finally(() => {
        if (!cancelled) setLoadingSlots(false);
      });

    return () => {
      cancelled = true;
      controller.abort();
    };
  }, [
    open,
    selectedClinic,
    effectiveBranchId,
    bookingDate,
    bookingMinDate,
    bookingMaxDate,
    bookingMaxAdvanceDays,
  ]);

  // Debounced returning-patient lookup by mobile number (strictly scoped to this doctor's patients)
  useEffect(() => {
    if (!open) {
      lookupReqIdRef.current += 1;
      lastAutofilledPhoneRef.current = null;
      setLookupStatus('idle');
      setMatchedPatient(null);
      return;
    }

    const normalizedPhone = normalizeLookupPhoneCandidate(patientPhone);

    // If the doctor changed the phone away from an autofilled/prefilled number, clear previous details
    if (lastAutofilledPhoneRef.current && lastAutofilledPhoneRef.current !== normalizedPhone) {
      lastAutofilledPhoneRef.current = null;
      setPatientName('');
      setPatientEmail('');
      setPatientAge('');
      setPatientGender('');
    }

    if (!normalizedPhone) {
      lookupReqIdRef.current += 1;
      setLookupStatus('idle');
      setMatchedPatient(null);
      return;
    }

    // Skip lookup if we already prefilled/autofilled for this exact number
    if (normalizedPhone === lastAutofilledPhoneRef.current) {
      return;
    }

    const requestId = ++lookupReqIdRef.current;
    const controller = new AbortController();
    setLookupStatus('loading');
    setMatchedPatient(null);

    const timer = window.setTimeout(() => {
      doctorPortalApi
        .lookupQueuePatient(normalizedPhone, {
          clinicDoctorId: selectedClinic?.clinicDoctorId ?? null,
          signal: controller.signal,
        })
        .then((res) => {
          if (lookupReqIdRef.current !== requestId) return;
          if (res.found && res.patient) {
            lastAutofilledPhoneRef.current = res.phone || normalizedPhone;
            setMatchedPatient(res.patient);
            setLookupStatus('found');
            setPatientName(res.patient.fullName || '');
            setPatientEmail(res.patient.email || '');
            setPatientAge(res.patient.age != null ? String(res.patient.age) : '');
            setPatientGender(normalizeGenderOption(res.patient.gender));
          } else {
            setMatchedPatient(null);
            setLookupStatus('not_found');
          }
        })
        .catch((err) => {
          if (controller.signal.aborted || lookupReqIdRef.current !== requestId) return;
          console.warn('Doctor patient lookup failed:', err);
          setMatchedPatient(null);
          setLookupStatus('idle');
        });
    }, 250);

    return () => {
      window.clearTimeout(timer);
      controller.abort();
    };
  }, [open, patientPhone, selectedClinic?.clinicDoctorId]);

  function handleDateChange(newDate: string) {
    if (!newDate) return;
    setBookingDate(newDate);
    setSlotId('');
    setFormError(null);
    if (newDate > bookingMinDate) {
      setBookingSource('phone');
      setMarkArrived(false);
    } else if (newDate === bookingMinDate && bookingSource === 'walk_in') {
      setMarkArrived(true);
    }
  }

  function handleSelectSlot(slot: ClinicQueueSlotSummary) {
    if (!isSlotBookable(slot)) return;
    setSlotId(slot.id);
    const isFull = slot.totalSpots > 0 && slot.bookedCount >= slot.totalSpots;
    setNeedsOverride(isFull);
    setConfirmOverbook(false);
    setOverbookReason('');
    setFormError(null);
  }

  async function handleSubmit(e: FormEvent) {
    e.preventDefault();
    setFormError(null);

    if (!selectedClinic) {
      setFormError('No active clinic mapping is available for booking.');
      return;
    }
    if (!bookingDate || bookingDate < bookingMinDate || bookingDate > bookingMaxDate) {
      setFormError(
        `Please select a date between ${formatIsoDateShort(bookingMinDate)} and ${formatIsoDateShort(bookingMaxDate)}.`,
      );
      return;
    }
    if (loadingSlots || loadingAvailability || !selectedSlot || !isSlotBookable(selectedSlot)) {
      setFormError('Please select an available OPD time slot.');
      return;
    }
    if (patientName.trim().length < 2) {
      setFormError('Patient full name is required (at least 2 characters).');
      return;
    }
    if (patientPhone.trim().length < 10) {
      setFormError('Please enter a valid 10-digit mobile number.');
      return;
    }
    const trimmedEmail = patientEmail.trim();
    if (trimmedEmail && !/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(trimmedEmail)) {
      setFormError('Please enter a valid patient email address.');
      return;
    }
    if (needsOverride && !confirmOverbook) {
      setFormError('Please confirm the capacity override checkbox to issue an overbooked token.');
      return;
    }

    setSaving(true);
    try {
      const res = await doctorPortalApi.createManualToken({
        clinicDoctorId: selectedClinic.clinicDoctorId,
        branchId: effectiveBranchId || null,
        bookingDate,
        slotId: selectedSlot.id,
        bookingSource,
        patientName: patientName.trim(),
        patientPhone: patientPhone.trim(),
        patientEmail: trimmedEmail || null,
        patientAge: patientAge.trim() ? Number(patientAge) : null,
        patientGender: patientGender || null,
        notes: notes.trim() || null,
        markArrived: isFutureDate ? false : markArrived,
        confirmOverbook,
        overbookReason: confirmOverbook ? overbookReason.trim() || null : null,
      });

      toast({
        title: `Token ${res.token.tokenCode} issued`,
        description: `${res.token.patientName} · ${formatIsoDateShort(res.token.bookingDate)} · Tentative ${res.token.tentativeTimeDisplay}`,
      });
      onOpenChange(false);
      onBooked({
        token: res.token,
        clinicDoctorId: selectedClinic.clinicDoctorId,
        branchId: effectiveBranchId || null,
        bookingDate,
        slotId: selectedSlot.id,
      });
    } catch (err) {
      if (err instanceof DoctorApiError && err.code === 'SLOT_CAPACITY_REACHED') {
        setNeedsOverride(true);
        setFormError(err.message);
      } else {
        setFormError(err instanceof Error ? err.message : 'Could not issue token.');
      }
    } finally {
      setSaving(false);
    }
  }

  return (
    <Dialog open={open} onOpenChange={(nextOpen) => { if (!saving) onOpenChange(nextOpen); }}>
      <DialogContent
        className="max-h-[90vh] max-w-2xl overflow-y-auto rounded-2xl"
        data-testid="doctor-book-token-dialog"
      >
        <DialogHeader>
          <DialogTitle className="flex items-center gap-2 text-lg font-extrabold text-[#172B4D]">
            <CalendarPlus className="h-5 w-5 text-[#315CEB]" />
            {isFollowUpMode ? 'Book Follow-Up Token' : 'Book Follow-Up / Manual Token'}
          </DialogTitle>
          <DialogDescription className="text-xs text-[#5F6F86]">
            Schedule a follow-up or manual OPD token for your own queue from today up to 3 months
            ahead ({formatIsoDateShort(bookingMinDate)} – {formatIsoDateShort(bookingMaxDate)}).
          </DialogDescription>
        </DialogHeader>

        {bookableClinics.length === 0 ? (
          <div className="space-y-4 py-2">
            <div className="rounded-xl border border-amber-200 bg-amber-50 px-4 py-3 text-xs font-medium text-amber-900">
              You do not have an active clinic mapping available for booking right now. Accept an
              active clinic invitation or contact your clinic administrator.
            </div>
            <DialogFooter>
              <Button
                type="button"
                variant="outline"
                onClick={() => onOpenChange(false)}
                className="rounded-xl text-xs"
              >
                Close
              </Button>
            </DialogFooter>
          </div>
        ) : (
          <form onSubmit={handleSubmit} className="space-y-4">
            {/* Clinic & Branch Selection */}
            <div className={cn('grid gap-3', activeBranches.length > 0 ? 'sm:grid-cols-2' : 'grid-cols-1')}>
              <div>
                <Label className="text-xs font-bold text-[#172B4D]">Clinic *</Label>
                {bookableClinics.length === 1 ? (
                  <div
                    className="mt-1 flex h-10 items-center gap-2 rounded-xl border border-[#DCE6F7] bg-[#F8FAFE] px-3 text-xs font-bold text-[#172B4D]"
                    data-testid="doctor-booking-single-clinic"
                  >
                    <Building2 className="h-3.5 w-3.5 shrink-0 text-[#315CEB]" />
                    <span className="truncate">
                      {bookableClinics[0].clinicName}
                      {bookableClinics[0].clinicCity ? ` (${bookableClinics[0].clinicCity})` : ''}
                    </span>
                  </div>
                ) : (
                  <Select
                    value={selectedClinic?.clinicDoctorId || bookableClinics[0].clinicDoctorId}
                    onValueChange={(val) => {
                      setClinicDoctorId(val);
                      setBranchId('');
                      setSlotId('');
                      setFormError(null);
                    }}
                  >
                    <SelectTrigger
                      className="mt-1 h-10 rounded-xl border-[#DCE6F7] text-xs font-semibold"
                      data-testid="select-doctor-booking-clinic"
                    >
                      <SelectValue placeholder="Select clinic">
                        {selectedClinic
                          ? `${selectedClinic.clinicName}${selectedClinic.clinicCity ? ` (${selectedClinic.clinicCity})` : ''}`
                          : ''}
                      </SelectValue>
                    </SelectTrigger>
                    <SelectContent>
                      {bookableClinics.map((c) => (
                        <SelectItem key={c.clinicDoctorId} value={c.clinicDoctorId}>
                          {c.clinicName}
                          {c.clinicCity ? ` (${c.clinicCity})` : ''}
                        </SelectItem>
                      ))}
                    </SelectContent>
                  </Select>
                )}
              </div>

              {activeBranches.length > 0 && (
                <div>
                  <Label className="text-xs font-bold text-[#172B4D]">Branch *</Label>
                  {activeBranches.length === 1 ? (
                    <div
                      className="mt-1 flex h-10 items-center gap-2 rounded-xl border border-[#DCE6F7] bg-[#F8FAFE] px-3 text-xs font-bold text-[#172B4D]"
                      data-testid="doctor-booking-single-branch"
                    >
                      <MapPin className="h-3.5 w-3.5 shrink-0 text-[#315CEB]" />
                      <span className="truncate">
                        {activeBranches[0].branchName}
                        {activeBranches[0].city ? ` (${activeBranches[0].city})` : ''}
                      </span>
                    </div>
                  ) : (
                    <Select
                      value={effectiveBranchId}
                      onValueChange={(val) => {
                        setBranchId(val);
                        setSlotId('');
                        setFormError(null);
                      }}
                    >
                      <SelectTrigger
                        className="mt-1 h-10 rounded-xl border-[#DCE6F7] text-xs font-semibold"
                        data-testid="select-doctor-booking-branch"
                      >
                        <SelectValue placeholder="Select branch">
                          {(() => {
                            const active = activeBranches.find((b) => b.branchId === effectiveBranchId);
                            return active
                              ? `${active.branchName}${active.city ? ` (${active.city})` : ''}`
                              : '';
                          })()}
                        </SelectValue>
                      </SelectTrigger>
                      <SelectContent>
                        {activeBranches.map((b) => (
                          <SelectItem key={b.branchId!} value={b.branchId!}>
                            {b.branchName}
                            {b.city ? ` (${b.city})` : ''}
                          </SelectItem>
                        ))}
                      </SelectContent>
                    </Select>
                  )}
                </div>
              )}
            </div>

            {/* 90-Day Availability Calendar & Filters */}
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
                  value={bookingDate}
                  onChange={(e) => handleDateChange(e.target.value)}
                  className="h-8 w-[156px] shrink-0 rounded-lg border-[#DCE6F7] px-2.5 text-xs font-semibold text-[#172B4D]"
                  required
                  data-testid="input-doctor-booking-date"
                />
              </div>

              <DoctorAvailabilityCalendar
                availability={availability}
                loading={loadingAvailability}
                error={availabilityError}
                selectedDate={bookingDate}
                minDate={bookingMinDate}
                maxDate={bookingMaxDate}
                maxAdvanceDays={bookingMaxAdvanceDays}
                doctorLabel={doctorName}
                onSelectDate={handleDateChange}
                onRetry={() => setAvailabilityRetryKey((k) => k + 1)}
              />
            </div>

            {/* OPD Time Slot Selection */}
            <div>
              <Label className="mb-1.5 block text-xs font-bold text-[#172B4D]">
                OPD Time Slot on {formatIsoDateShort(bookingDate)}
                {slotDayOfWeek ? ` (${slotDayOfWeek})` : ''} *
              </Label>
              {loadingSlots ? (
                <div className="flex items-center gap-2 rounded-xl border border-[#E6ECF7] bg-[#F8FAFE] px-3.5 py-4 text-xs text-[#5F6F86]">
                  <Loader2 className="h-4 w-4 animate-spin text-[#315CEB]" />
                  Loading your OPD slots...
                </div>
              ) : slotsError ? (
                <div className="rounded-xl border border-rose-200 bg-rose-50 px-3.5 py-3 text-xs font-semibold text-rose-700">
                  {slotsError}
                </div>
              ) : slots.length === 0 ? (
                <div
                  className="rounded-xl border border-amber-200 bg-amber-50/70 px-3.5 py-3 text-xs text-amber-900"
                  data-testid="doctor-booking-no-slots"
                >
                  No OPD slots are configured on {formatIsoDateShort(bookingDate)}
                  {slotDayOfWeek ? ` (${slotDayOfWeek})` : ''}. Pick another open date on the
                  calendar.
                </div>
              ) : (
                <div className="space-y-2">
                  <div
                    className="grid max-h-52 gap-2 overflow-y-auto sm:grid-cols-2"
                    data-testid="doctor-booking-slot-list"
                  >
                    {slots.map((slot) => {
                      const isPast = Boolean(slot.isPast);
                      const isClosed =
                        slot.queueStatus === 'stopped' || slot.queueStatus === 'ended';
                      const bookable = isSlotBookable(slot);
                      const isSelected = slotId === slot.id;
                      const remainingSpots = Math.max(0, slot.totalSpots - slot.bookedCount);
                      const isFull = slot.totalSpots > 0 && slot.bookedCount >= slot.totalSpots;

                      return (
                        <button
                          key={slot.id}
                          type="button"
                          disabled={!bookable}
                          onClick={() => handleSelectSlot(slot)}
                          className={cn(
                            'rounded-xl border px-3 py-2.5 text-left text-xs transition-all',
                            !bookable
                              ? 'cursor-not-allowed border-[#E6ECF7] bg-slate-50 text-slate-400'
                              : isSelected
                                ? 'border-[#315CEB] bg-[#EAF3FF] text-[#172C83] shadow-xs'
                                : 'border-[#DCE6F7] bg-white text-[#172B4D] hover:border-[#B6CBF0] hover:bg-[#F8FAFE]',
                          )}
                          data-testid={`button-doctor-booking-slot-${slot.id}`}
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
                  {!slots.some((s) => isSlotBookable(s)) && (
                    <div
                      className="rounded-xl border border-amber-200 bg-amber-50/70 px-3.5 py-2.5 text-xs text-amber-900"
                      data-testid="doctor-booking-no-bookable-slots"
                    >
                      {slots.every((s) => s.isPast)
                        ? `All OPD slots for ${formatIsoDateShort(bookingDate)} have ended. Pick an upcoming date to book a token.`
                        : `No bookable OPD slots remain on ${formatIsoDateShort(bookingDate)}. Pick another date on the calendar.`}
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
                  setBookingSource('phone');
                  setMarkArrived(false);
                }}
                className={cn(
                  'flex items-center justify-center gap-2 rounded-xl border py-2.5 text-xs font-bold transition-all',
                  bookingSource === 'phone'
                    ? 'border-[#315CEB] bg-[#EAF3FF] text-[#172C83]'
                    : 'border-[#DCE6F7] bg-white text-[#5F6F86]',
                )}
                data-testid="button-doctor-source-phone"
              >
                <Phone className="h-4 w-4" />
                {isFutureDate ? 'Follow-Up / Advance' : 'Phone / Follow-Up'}
              </button>
              <button
                type="button"
                onClick={() => {
                  setBookingSource('walk_in');
                  setMarkArrived(!isFutureDate);
                }}
                className={cn(
                  'flex items-center justify-center gap-2 rounded-xl border py-2.5 text-xs font-bold transition-all',
                  bookingSource === 'walk_in'
                    ? 'border-[#315CEB] bg-[#EAF3FF] text-[#172C83]'
                    : 'border-[#DCE6F7] bg-white text-[#5F6F86]',
                )}
                data-testid="button-doctor-source-walkin"
              >
                <Footprints className="h-4 w-4" />
                {isFutureDate ? 'In-Clinic Follow-Up' : 'Walk-in Patient'}
              </button>
            </div>

            {/* Patient Details */}
            <div className="space-y-2">
              <div className="grid gap-3 sm:grid-cols-2">
                <div>
                  <Label className="text-xs font-bold text-[#172B4D]">Mobile Number *</Label>
                  <div className="relative mt-1">
                    <Input
                      value={patientPhone}
                      onChange={(e) => setPatientPhone(e.target.value)}
                      placeholder="10-digit mobile number"
                      className="h-10 rounded-xl pr-8"
                      required
                      data-testid="input-doctor-booking-phone"
                    />
                    {lookupStatus === 'loading' && (
                      <Loader2
                        className="pointer-events-none absolute right-2.5 top-1/2 h-4 w-4 -translate-y-1/2 animate-spin text-[#315CEB]"
                        aria-label="Looking up patient"
                      />
                    )}
                    {lookupStatus === 'found' && (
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
                    value={patientName}
                    onChange={(e) => setPatientName(e.target.value)}
                    placeholder="e.g. Ramesh Kulkarni"
                    className="mt-1 h-10 rounded-xl"
                    required
                    data-testid="input-doctor-booking-name"
                  />
                </div>
              </div>

              {lookupStatus === 'loading' && (
                <div
                  className="flex items-center gap-1.5 text-[11.5px] font-medium text-[#5F6F86]"
                  data-testid="doctor-booking-lookup-loading"
                >
                  <Loader2 className="h-3.5 w-3.5 animate-spin text-[#315CEB]" />
                  <span>Checking your patient records...</span>
                </div>
              )}

              {lookupStatus === 'found' && matchedPatient && (
                <div
                  className="flex items-center gap-2 rounded-xl border border-emerald-200 bg-emerald-50/80 px-3 py-2 text-[11.5px] text-emerald-900"
                  data-testid="doctor-booking-lookup-matched"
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

              {lookupStatus === 'not_found' && (
                <div
                  className="text-[11.5px] font-medium text-[#5F6F86]"
                  data-testid="doctor-booking-lookup-new"
                >
                  No prior visit with you found for this number — enter patient details manually.
                </div>
              )}
            </div>

            <div>
              <Label className="text-xs font-bold text-[#172B4D]">
                Patient Email ID (optional)
              </Label>
              <Input
                type="email"
                value={patientEmail}
                onChange={(e) => setPatientEmail(e.target.value)}
                placeholder="e.g. patient@example.com"
                className="mt-1 h-10 rounded-xl"
                data-testid="input-doctor-booking-email"
              />
            </div>

            <div className="grid gap-3 sm:grid-cols-2">
              <div>
                <Label className="text-xs font-bold text-[#172B4D]">Age (optional)</Label>
                <Input
                  type="number"
                  min={0}
                  max={120}
                  value={patientAge}
                  onChange={(e) => setPatientAge(e.target.value)}
                  placeholder="e.g. 42"
                  className="mt-1 h-10 rounded-xl"
                  data-testid="input-doctor-booking-age"
                />
              </div>
              <div>
                <Label className="text-xs font-bold text-[#172B4D]">Gender (optional)</Label>
                <Select
                  value={patientGender || 'none'}
                  onValueChange={(v) => setPatientGender(v === 'none' ? '' : v)}
                >
                  <SelectTrigger
                    className="mt-1 h-10 rounded-xl"
                    data-testid="select-doctor-booking-gender"
                  >
                    <SelectValue placeholder="Select gender">
                      {patientGender || 'Not specified'}
                    </SelectValue>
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
                value={notes}
                onChange={(e) => setNotes(e.target.value)}
                placeholder="e.g. Review lab reports, post-op suture check"
                className="mt-1 h-10 rounded-xl"
                data-testid="input-doctor-booking-notes"
              />
            </div>

            {isFutureDate ? (
              <div
                className="flex items-center gap-2 rounded-xl border border-[#DCE6F7] bg-[#F8FAFE] px-3 py-2.5 text-xs font-medium text-[#4A5975]"
                data-testid="doctor-booking-future-notice"
              >
                <CalendarClock className="h-4 w-4 shrink-0 text-[#315CEB]" />
                <span>
                  Follow-up bookings for future dates start in <strong>Booked</strong> status until
                  the patient checks in on {formatIsoDateShort(bookingDate)}.
                </span>
              </div>
            ) : (
              <label className="flex items-center gap-2.5 rounded-xl border border-[#E6ECF7] bg-[#F8FAFE] px-3 py-2.5 text-xs font-semibold text-[#172B4D]">
                <Checkbox
                  checked={markArrived}
                  onCheckedChange={(v) => setMarkArrived(Boolean(v))}
                  data-testid="checkbox-doctor-booking-arrived"
                />
                Mark patient as Arrived immediately
              </label>
            )}

            {/* Explicit Capacity Override Confirmation */}
            {needsOverride && selectedSlot && (
              <div
                className="space-y-2.5 rounded-xl border border-amber-300 bg-amber-50 p-3.5"
                data-testid="doctor-booking-overbook-warning"
              >
                <div className="flex items-start gap-2 text-xs text-amber-950">
                  <AlertTriangle className="mt-0.5 h-4 w-4 shrink-0 text-amber-600" />
                  <div>
                    <div className="font-extrabold">Slot capacity reached</div>
                    <p className="mt-0.5 text-[11.5px]">
                      This slot already has{' '}
                      <strong>
                        {selectedSlot.bookedCount}/{selectedSlot.totalSpots}
                      </strong>{' '}
                      tokens registered. Confirm below to override capacity and issue an overbooked
                      token.
                    </p>
                  </div>
                </div>
                <label className="flex items-center gap-2 text-xs font-bold text-amber-950">
                  <Checkbox
                    checked={confirmOverbook}
                    onCheckedChange={(v) => setConfirmOverbook(Boolean(v))}
                    data-testid="checkbox-doctor-confirm-overbook"
                  />
                  Confirm capacity override and issue token
                </label>
                {confirmOverbook && (
                  <Input
                    value={overbookReason}
                    onChange={(e) => setOverbookReason(e.target.value)}
                    placeholder="Optional override reason (e.g. Urgent follow-up)"
                    className="h-9 rounded-lg border-amber-200 bg-white text-xs"
                    data-testid="input-doctor-overbook-reason"
                  />
                )}
              </div>
            )}

            {(selectedClinic?.clinicBookingLock?.bookingLocked ||
              selectedClinic?.clinicTrial?.bookingLocked) && (
              <div
                role="alert"
                className="rounded-xl border border-rose-300 bg-rose-50 px-3 py-2.5 text-xs font-semibold text-rose-800"
                data-testid="doctor-booking-trial-expired"
              >
                {selectedClinic.clinicBookingLock?.message ||
                  selectedClinic.clinicTrial?.bookingLockedMessage ||
                  "This clinic's booking is currently locked."}
              </div>
            )}

            {formError && (
              <div
                className="rounded-xl border border-rose-200 bg-rose-50 px-3 py-2 text-xs font-semibold text-rose-700"
                data-testid="doctor-booking-error"
              >
                {formError}
              </div>
            )}

            <DialogFooter className="gap-2 pt-1">
              <Button
                type="button"
                variant="outline"
                disabled={saving}
                onClick={() => onOpenChange(false)}
                className="rounded-xl text-xs"
              >
                Cancel
              </Button>
              <Button
                type="submit"
                disabled={
                  saving ||
                  loadingSlots ||
                  loadingAvailability ||
                  !selectedSlot ||
                  !isSlotBookable(selectedSlot) ||
                  Boolean(
                    selectedClinic?.clinicBookingLock?.bookingLocked ||
                      selectedClinic?.clinicTrial?.bookingLocked,
                  )
                }
                className="rounded-xl bg-[#172C83] text-xs font-bold text-white hover:bg-[#10235D]"
                data-testid="button-submit-doctor-booking"
              >
                {saving ? (
                  <>
                    <Loader2 className="mr-1.5 h-3.5 w-3.5 animate-spin" />
                    Issuing Token...
                  </>
                ) : (
                  <>
                    <CalendarPlus className="mr-1.5 h-3.5 w-3.5" />
                    Issue Token
                  </>
                )}
              </Button>
            </DialogFooter>
          </form>
        )}
      </DialogContent>
    </Dialog>
  );
}
