import { FormEvent, useCallback, useEffect, useMemo, useState } from 'react';
import { Link, useParams, useSearch } from 'wouter';
import {
  AlertCircle,
  ArrowLeft,
  Building2,
  Calendar,
  CalendarOff,
  CheckCircle2,
  Clock,
  IndianRupee,
  Loader2,
  MapPin,
  Phone,
  ShieldCheck,
  Stethoscope,
  Ticket,
  UserRound,
  Users,
} from 'lucide-react';
import { DigiQLogo } from '@/components/brand-logo';
import { BookingTokenCard } from '@/components/booking-token-card';
import { Button } from '@/components/ui/button';
import { Input } from '@/components/ui/input';
import { Label } from '@/components/ui/label';
import {
  patientApi,
  type BookingAvailabilityDay,
  type BookingAvailabilitySlot,
  type DoctorAvailabilityResponse,
  type PatientAccount,
  type QueueBookingItem,
} from '@/lib/patient-api';
import {
  formatIsoDateLong,
  formatSlotRange,
  formatTime12h,
} from '@/lib/schedule-utils';
import { cn } from '@/lib/utils';

export default function PublicDoctorPage() {
  const params = useParams<{ slug: string; doctorId: string }>();
  const search = useSearch();
  const initialBranch = new URLSearchParams(search).get('branch');

  const [selectedBranchId, setSelectedBranchId] = useState<string | null>(initialBranch);
  const [availability, setAvailability] = useState<DoctorAvailabilityResponse | null>(null);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState<string | null>(null);

  // Patient session (optional)
  const [patient, setPatient] = useState<PatientAccount | null>(null);

  // Selection state
  const [selectedDate, setSelectedDate] = useState<string | null>(null);
  const [selectedSlotId, setSelectedSlotId] = useState<string | null>(null);

  // Booking form state
  const [patientName, setPatientName] = useState('');
  const [patientPhone, setPatientPhone] = useState('');
  const [patientEmail, setPatientEmail] = useState('');
  const [patientAge, setPatientAge] = useState('');
  const [patientGender, setPatientGender] = useState('');
  const [notes, setNotes] = useState('');

  // Guest OTP state
  const [otpChallengeId, setOtpChallengeId] = useState<string | null>(null);
  const [otpPhoneSentTo, setOtpPhoneSentTo] = useState<string | null>(null);
  const [otpInput, setOtpInput] = useState('');
  const [devOtpHint, setDevOtpHint] = useState<string | null>(null);
  const [guestVerificationToken, setGuestVerificationToken] = useState<string | null>(null);
  const [verifiedPhone, setVerifiedPhone] = useState<string | null>(null);
  const [resendCooldown, setResendCooldown] = useState(0);

  // Action states
  const [sendingOtp, setSendingOtp] = useState(false);
  const [verifyingOtp, setVerifyingOtp] = useState(false);
  const [submittingBooking, setSubmittingBooking] = useState(false);
  const [bookingError, setBookingError] = useState<string | null>(null);
  const [otpNotice, setOtpNotice] = useState<string | null>(null);
  const [returningPatientNotice, setReturningPatientNotice] = useState<string | null>(null);
  const [confirmedBooking, setConfirmedBooking] = useState<QueueBookingItem | null>(null);
  const [justCreatedAccount, setJustCreatedAccount] = useState(false);

  // Load signed-in patient session silently
  useEffect(() => {
    patientApi
      .me()
      .then((res) => {
        setPatient(res.patient);
        setPatientName(res.patient.fullName);
        setPatientPhone(res.patient.phone);
        if (res.patient.email) setPatientEmail(res.patient.email);
        if (res.patient.age != null) setPatientAge(String(res.patient.age));
        if (res.patient.gender) setPatientGender(res.patient.gender);
      })
      .catch(() => {
        setPatient(null);
      });
  }, []);

  // Resend cooldown ticker
  useEffect(() => {
    if (resendCooldown <= 0) return;
    const timer = window.setInterval(() => {
      setResendCooldown((prev) => (prev <= 1 ? 0 : prev - 1));
    }, 1000);
    return () => window.clearInterval(timer);
  }, [resendCooldown]);

  const loadAvailability = useCallback(
    async (branchId: string | null, preserveSelection = false) => {
      if (!params.slug || !params.doctorId) return;
      if (!preserveSelection) setLoading(true);
      setError(null);
      try {
        const res = await patientApi.getDoctorAvailability(
          params.slug,
          params.doctorId,
          branchId,
          31,
        );
        setAvailability(res);
        if (!preserveSelection) {
          const firstBookable =
            res.days.find((d) => d.hasBookableSlots) ||
            res.days.find((d) => d.isWorkingDay) ||
            res.days[0] ||
            null;
          setSelectedDate(firstBookable?.date ?? null);
          setSelectedSlotId(null);
        }
      } catch (err: any) {
        setError(err?.message || 'Doctor schedule not found.');
      } finally {
        setLoading(false);
      }
    },
    [params.slug, params.doctorId],
  );

  useEffect(() => {
    loadAvailability(selectedBranchId, false);
  }, [selectedBranchId, loadAvailability]);

  const currentDay: BookingAvailabilityDay | null = useMemo(() => {
    if (!availability || !selectedDate) return null;
    return availability.days.find((d) => d.date === selectedDate) ?? null;
  }, [availability, selectedDate]);

  const selectedSlot: BookingAvailabilitySlot | null = useMemo(() => {
    if (!currentDay || !selectedSlotId) return null;
    return currentDay.slots.find((s) => s.id === selectedSlotId) ?? null;
  }, [currentDay, selectedSlotId]);

  const addressParts = availability?.branch
    ? [
        availability.branch.addressLine1,
        availability.branch.addressLine2,
        availability.branch.city,
        availability.branch.state,
        availability.branch.pincode,
      ].filter(Boolean)
    : availability
      ? [
          availability.clinic.addressLine1,
          availability.clinic.addressLine2,
          availability.clinic.city,
          availability.clinic.state,
          availability.clinic.pincode,
        ].filter(Boolean)
      : [];

  const handleSelectDate = (isoDate: string) => {
    setSelectedDate(isoDate);
    setSelectedSlotId(null);
    setBookingError(null);
  };

  const handleSelectSlot = (slot: BookingAvailabilitySlot) => {
    if (!slot.isBookable) return;
    setSelectedSlotId(slot.id);
    setBookingError(null);
  };

  const handleSendGuestOtp = async () => {
    setBookingError(null);
    setOtpNotice(null);
    setReturningPatientNotice(null);
    if (patientPhone.trim().length < 10) {
      setBookingError('Please enter a valid 10-digit mobile number.');
      return;
    }
    setSendingOtp(true);
    try {
      const res = await patientApi.sendGuestOtp(
        patientPhone.trim(),
        patientName.trim() || undefined,
      );
      setOtpChallengeId(res.challengeId);
      setOtpPhoneSentTo(res.phone);
      setDevOtpHint(res.devOtp ?? null);
      setResendCooldown(res.resendAfterSeconds || 30);
      setOtpNotice(
        res.accountExists
          ? 'Existing DigiQ patient account detected — verify OTP to sign in immediately.'
          : res.message,
      );
      setGuestVerificationToken(null);
      setVerifiedPhone(null);
    } catch (err: any) {
      setBookingError(err?.message || 'Failed to send verification OTP.');
      if (err?.retryAfterSeconds) setResendCooldown(err.retryAfterSeconds);
    } finally {
      setSendingOtp(false);
    }
  };

  const applyRecognizedPatient = (recognized: PatientAccount, message?: string) => {
    setPatient(recognized);
    setPatientName((prev) => (prev.trim().length >= 2 ? prev : recognized.fullName));
    setPatientPhone(recognized.phone);
    if (recognized.email) setPatientEmail((prev) => prev || recognized.email || '');
    if (recognized.age != null) setPatientAge((prev) => prev || String(recognized.age));
    if (recognized.gender) setPatientGender((prev) => prev || recognized.gender || '');
    setOtpChallengeId(null);
    setOtpInput('');
    setDevOtpHint(null);
    setGuestVerificationToken(null);
    setVerifiedPhone(null);
    setOtpNotice(null);
    setReturningPatientNotice(
      message || `Welcome back, ${recognized.fullName}! You are signed in and ready to confirm.`,
    );
  };

  const handleVerifyGuestOtp = async () => {
    if (!otpChallengeId || otpInput.trim().length < 4) {
      setBookingError('Please enter the 6-digit mobile OTP.');
      return;
    }
    setBookingError(null);
    setVerifyingOtp(true);
    try {
      const verifyRes = await patientApi.verifyGuestOtp(otpChallengeId, otpInput.trim());
      if (verifyRes.signedIn && verifyRes.patient) {
        applyRecognizedPatient(verifyRes.patient, verifyRes.message);
      } else {
        setGuestVerificationToken(verifyRes.verificationToken);
        setVerifiedPhone(verifyRes.phone);
        setOtpNotice(verifyRes.message);
      }
    } catch (err: any) {
      setBookingError(err?.message || 'Incorrect OTP. Please try again.');
    } finally {
      setVerifyingOtp(false);
    }
  };

  const handleConfirmBooking = async (e: FormEvent) => {
    e.preventDefault();
    if (!params.slug || !params.doctorId || !selectedDate || !selectedSlot) return;
    setBookingError(null);

    const parsedAge = patientAge.trim() ? Number(patientAge.trim()) : null;
    if (parsedAge !== null && (Number.isNaN(parsedAge) || parsedAge < 0 || parsedAge > 120)) {
      setBookingError('Please enter a valid age between 0 and 120.');
      return;
    }

    setSubmittingBooking(true);
    try {
      let activePatient = patient;
      let verificationTokenToUse = guestVerificationToken;
      let verifiedPhoneToUse = verifiedPhone;

      if (!activePatient) {
        // If not yet verified, verify the OTP right now
        if (!verificationTokenToUse || verifiedPhoneToUse !== otpPhoneSentTo) {
          if (!otpChallengeId || otpInput.trim().length < 4) {
            setBookingError('Please request and enter the 6-digit mobile OTP to confirm your token.');
            setSubmittingBooking(false);
            return;
          }
          const verifyRes = await patientApi.verifyGuestOtp(otpChallengeId, otpInput.trim());
          if (verifyRes.signedIn && verifyRes.patient) {
            activePatient = verifyRes.patient;
            applyRecognizedPatient(verifyRes.patient, verifyRes.message);
          } else {
            verificationTokenToUse = verifyRes.verificationToken;
            verifiedPhoneToUse = verifyRes.phone;
            setGuestVerificationToken(verifyRes.verificationToken);
            setVerifiedPhone(verifyRes.phone);
          }
        }

        if (!activePatient && patientName.trim().length < 2) {
          setBookingError('Please enter the patient full name.');
          setSubmittingBooking(false);
          return;
        }
      }

      const res = await patientApi.createBooking(params.slug, params.doctorId, {
        branchId: availability?.branch?.id ?? selectedBranchId ?? null,
        bookingDate: selectedDate,
        slotId: selectedSlot.id,
        patientName: patientName.trim() || activePatient?.fullName || undefined,
        patientPhone: activePatient ? undefined : (verifiedPhoneToUse || patientPhone.trim()),
        patientEmail: patientEmail.trim() || null,
        patientAge: parsedAge,
        patientGender: patientGender || null,
        notes: notes.trim() || null,
        guestVerificationToken: activePatient ? null : verificationTokenToUse,
        bookingSource: activePatient ? 'qr_patient' : 'qr_guest',
      });

      if (res.patient) {
        setPatient(res.patient);
        setPatientName(res.patient.fullName);
        setPatientPhone(res.patient.phone);
        if (res.patient.email) setPatientEmail(res.patient.email);
      }
      setJustCreatedAccount(Boolean(res.accountCreated));
      setConfirmedBooking(res.booking);
      // Reset single-use guest OTP state and refresh availability counts
      setOtpChallengeId(null);
      setOtpInput('');
      setDevOtpHint(null);
      setGuestVerificationToken(null);
      setVerifiedPhone(null);
      setOtpNotice(null);
      setReturningPatientNotice(null);
      setSelectedSlotId(null);
      await loadAvailability(availability?.branch?.id ?? selectedBranchId, true);
    } catch (err: any) {
      setBookingError(err?.message || 'Unable to confirm booking. Please try again.');
    } finally {
      setSubmittingBooking(false);
    }
  };

  const currentPath = `/c/${params.slug}/doctors/${params.doctorId}${
    selectedBranchId ? `?branch=${selectedBranchId}` : ''
  }`;

  return (
    <div className="portal-glass-scope portal-glass-canvas-teal min-h-[100dvh]">
      <header className="portal-glass-topbar sticky top-0 z-20 rounded-none border-x-0 border-t-0">
        <div className="mx-auto flex max-w-4xl items-center justify-between gap-3 px-4 py-3.5 sm:px-6">
          <div className="flex items-center gap-3">
            <Link href="/">
              <DigiQLogo imgClassName="h-10" />
            </Link>
            {params.slug && (
              <Link
                href={`/c/${params.slug}${selectedBranchId ? `?branch=${selectedBranchId}` : ''}`}
                className="portal-glass-pill hidden items-center gap-1.5 rounded-xl px-3 py-1.5 text-xs font-semibold text-[#172C83] transition-colors hover:bg-white sm:inline-flex"
                data-testid="link-back-to-clinic"
              >
                <ArrowLeft className="h-3.5 w-3.5" />
                All Clinic Doctors
              </Link>
            )}
          </div>

          {patient ? (
            <Link
              href="/my-tokens"
              className="inline-flex items-center gap-1.5 rounded-xl border border-[#BFEAEF] bg-[#E8FAFC]/85 px-3.5 py-2 text-xs font-semibold text-[#0A7D8C] backdrop-blur-sm hover:bg-white"
              data-testid="link-public-doctor-my-tokens"
            >
              <Ticket className="h-3.5 w-3.5" />
              My Appointments ({patient.fullName.split(' ')[0]})
            </Link>
          ) : (
            <Link
              href={`/patient-login?next=${encodeURIComponent(currentPath)}`}
              className="portal-glass-pill inline-flex items-center gap-1.5 rounded-xl px-3.5 py-2 text-xs font-semibold text-[#172C83] hover:bg-white"
              data-testid="link-public-doctor-signin"
            >
              <UserRound className="h-3.5 w-3.5" />
              Patient Sign In
            </Link>
          )}
        </div>
      </header>

      <main className="mx-auto max-w-4xl px-4 py-8 sm:px-6">
        {loading ? (
          <div className="portal-glass-panel flex flex-col items-center justify-center rounded-2xl py-20 text-sm text-[#5F6F86]">
            <Loader2 className="mb-3 h-7 w-7 animate-spin text-[#087DE5]" />
            Loading doctor schedule & live slots...
          </div>
        ) : error || !availability ? (
          <div className="portal-glass-panel rounded-2xl p-10 text-center">
            <Stethoscope className="mx-auto h-10 w-10 text-[#9AA8C2]" />
            <h1 className="mt-3 text-lg font-bold text-[#172B4D]">Doctor Not Found</h1>
            <p className="mt-1 text-sm text-[#718096]">
              {error || 'This doctor QR link is invalid or the doctor is currently inactive.'}
            </p>
            <div className="mt-5 flex flex-wrap items-center justify-center gap-2">
              {params.slug && (
                <Link href={`/c/${params.slug}`}>
                  <Button variant="outline" className="rounded-xl">
                    <Users className="mr-1.5 h-4 w-4" />
                    View All Clinic Doctors
                  </Button>
                </Link>
              )}
              <Link href="/">
                <Button variant="outline" className="rounded-xl">
                  <ArrowLeft className="mr-1.5 h-4 w-4" />
                  Back to DigiQ
                </Button>
              </Link>
            </div>
          </div>
        ) : (
          <div className="space-y-6">
            {/* Doctor & Clinic Banner */}
            <section className="overflow-hidden rounded-2xl bg-gradient-to-br from-[#172C83] via-[#315CEB] to-[#087DE5] p-6 text-white shadow-lg sm:p-7">
              <div className="flex flex-wrap items-start justify-between gap-4">
                <div className="space-y-1.5">
                  <div className="inline-flex items-center gap-1.5 rounded-full bg-white/15 px-3 py-1 text-[11px] font-bold uppercase tracking-wider text-white/95">
                    <Building2 className="h-3.5 w-3.5" />
                    {availability.clinic.clinicName}
                    {availability.branch ? ` · ${availability.branch.branchName}` : ''}
                  </div>
                  <h1
                    className="pt-1 text-2xl font-extrabold tracking-tight sm:text-3xl"
                    data-testid="public-doctor-name"
                  >
                    {availability.doctor.fullName}
                  </h1>
                  <div className="flex flex-wrap items-center gap-2 text-sm text-white/90">
                    <span className="font-semibold">{availability.doctor.specialization}</span>
                    {availability.doctor.qualification && (
                      <>
                        <span className="text-white/50">·</span>
                        <span>{availability.doctor.qualification}</span>
                      </>
                    )}
                  </div>
                  {addressParts.length > 0 && (
                    <p className="flex items-start gap-1.5 pt-1 text-xs text-white/85 sm:text-sm">
                      <MapPin className="mt-0.5 h-4 w-4 shrink-0" />
                      <span>{addressParts.join(', ')}</span>
                    </p>
                  )}
                  <p className="flex items-center gap-1.5 text-xs text-white/85 sm:text-sm">
                    <Phone className="h-3.5 w-3.5 shrink-0" />
                    <span>{availability.branch?.phone || availability.clinic.phone}</span>
                  </p>
                </div>

                <div className="flex flex-col items-end gap-2">
                  {availability.doctor.consultationFee != null && (
                    <div className="rounded-xl bg-white/15 px-3.5 py-2 text-right backdrop-blur-sm">
                      <div className="text-[10px] font-semibold uppercase tracking-wider text-white/75">
                        Consultation Fee
                      </div>
                      <div className="inline-flex items-center text-base font-extrabold">
                        <IndianRupee className="h-4 w-4" />
                        {availability.doctor.consultationFee}
                      </div>
                    </div>
                  )}
                  <span className="inline-flex items-center gap-1 rounded-full bg-white/15 px-3 py-1 text-xs font-semibold text-white/95">
                    <Clock className="h-3.5 w-3.5" />
                    ~{availability.doctor.avgConsultationMinutes} min / consultation
                  </span>
                </div>
              </div>
            </section>

            {/* Branch Switcher when doctor practices at multiple branches */}
            {availability.mappedBranches.length > 1 && (
              <section
                className="rounded-2xl border border-[#E6ECF7] bg-white p-4 sm:p-5"
                data-testid="section-public-doctor-branches"
              >
                <div className="mb-2.5 text-xs font-bold uppercase tracking-wider text-[#718096]">
                  Clinic Location ({availability.mappedBranches.length} Locations)
                </div>
                <div className="flex flex-wrap gap-2">
                  {availability.mappedBranches.map((b) => {
                    const isCurrent = (availability.branch?.id ?? selectedBranchId) === b.id;
                    return (
                      <button
                        key={b.id}
                        type="button"
                        onClick={() => {
                          setSelectedBranchId(b.id);
                          setConfirmedBooking(null);
                        }}
                        className={cn(
                          'rounded-xl border px-3.5 py-2 text-left text-xs font-semibold transition-all',
                          isCurrent
                            ? 'border-[#315CEB] bg-[#EAF3FF] text-[#172C83]'
                            : 'border-[#DCE6F7] bg-white text-[#4A5975] hover:bg-[#F8FAFE]',
                        )}
                        data-testid={`button-public-doctor-branch-${b.id}`}
                      >
                        {b.branchName} · {b.city}
                      </button>
                    );
                  })}
                </div>
              </section>
            )}

            {/* Confirmed Token Card */}
            {confirmedBooking ? (
              <BookingTokenCard
                booking={confirmedBooking}
                isSignedIn={Boolean(patient)}
                accountCreated={justCreatedAccount}
                onBookAnother={() => {
                  setConfirmedBooking(null);
                  setJustCreatedAccount(false);
                }}
              />
            ) : (
              <>
                {/* Signed-in Banner */}
                {patient && (
                  <div
                    className="flex flex-wrap items-center justify-between gap-2 rounded-2xl border border-[#BFEAEF] bg-[#EFFBFC] px-4 py-3 text-xs text-[#103948]"
                    data-testid="signed-in-patient-banner"
                  >
                    <div className="flex items-center gap-2">
                      <ShieldCheck className="h-4 w-4 text-[#0A7D8C]" />
                      <span>
                        Signed in as <strong>{patient.fullName}</strong> ({patient.phone}) — book
                        directly without repeating mobile OTP.
                      </span>
                    </div>
                    <Link
                      href="/my-tokens"
                      className="font-bold text-[#0A7D8C] underline-offset-2 hover:underline"
                    >
                      Open My Appointments →
                    </Link>
                  </div>
                )}

                {/* Step 1: 30-Day Date Picker */}
                <section
                  className="portal-glass-panel rounded-2xl p-5 sm:p-6"
                  data-testid="section-booking-date-picker"
                >
                  <div className="flex flex-wrap items-center justify-between gap-2">
                    <div>
                      <h2 className="flex items-center gap-2 text-base font-extrabold text-[#172B4D]">
                        <Calendar className="h-4.5 w-4.5 text-[#315CEB]" />
                        1. Pick a Visit Date
                      </h2>
                      <p className="text-xs text-[#718096]">
                        Available dates for the next 30 days ({availability.dateRange.startDate} to{' '}
                        {availability.dateRange.endDate})
                      </p>
                    </div>
                    <div className="flex items-center gap-3 text-[11px] font-semibold text-[#5F6F86]">
                      <span className="inline-flex items-center gap-1">
                        <span className="h-2 w-2 rounded-full bg-emerald-500" /> Open
                      </span>
                      <span className="inline-flex items-center gap-1">
                        <span className="h-2 w-2 rounded-full bg-rose-400" /> Leave / Full
                      </span>
                    </div>
                  </div>

                  <div className="mt-4 flex gap-2 overflow-x-auto pb-2">
                    {availability.days.map((day) => {
                      const isSelected = selectedDate === day.date;
                      const dateObj = new Date(`${day.date}T00:00:00Z`);
                      const dayNum = dateObj.getUTCDate();
                      const monthShort = dateObj.toLocaleDateString('en-IN', {
                        month: 'short',
                        timeZone: 'UTC',
                      });
                      const disabled = !day.isWorkingDay || day.isFullDayUnavailable;
                      return (
                        <button
                          key={day.date}
                          type="button"
                          onClick={() => handleSelectDate(day.date)}
                          className={cn(
                            'flex w-20 shrink-0 flex-col items-center rounded-xl border px-2 py-2.5 text-center transition-all',
                            isSelected
                              ? 'border-[#315CEB] bg-[#172C83] text-white shadow-sm'
                              : day.isFullDayUnavailable
                                ? 'border-rose-200 bg-rose-50/70 text-rose-700'
                                : !day.isWorkingDay
                                  ? 'border-[#EEF2F9] bg-[#FAFBFD] text-[#9AA8C2]'
                                  : day.hasBookableSlots
                                    ? 'border-[#DCE6F7] bg-white text-[#172B4D] hover:border-[#315CEB] hover:bg-[#F4F8FF]'
                                    : 'border-amber-200 bg-amber-50/60 text-amber-800',
                          )}
                          data-testid={`date-pill-${day.date}`}
                        >
                          <span
                            className={cn(
                              'text-[10px] font-bold uppercase tracking-wider',
                              isSelected ? 'text-white/80' : 'opacity-75',
                            )}
                          >
                            {day.isToday ? 'Today' : day.dayOfWeek}
                          </span>
                          <span className="mt-0.5 text-lg font-black leading-none">{dayNum}</span>
                          <span
                            className={cn(
                              'mt-0.5 text-[10px] font-semibold',
                              isSelected ? 'text-white/80' : 'opacity-75',
                            )}
                          >
                            {monthShort}
                          </span>
                          <span
                            className={cn(
                              'mt-1.5 rounded-full px-1.5 py-0.5 text-[9.5px] font-bold',
                              isSelected
                                ? 'bg-white/20 text-white'
                                : day.isFullDayUnavailable
                                  ? 'bg-rose-100 text-rose-700'
                                  : disabled
                                    ? 'bg-slate-100 text-slate-400'
                                    : day.hasBookableSlots
                                      ? 'bg-emerald-50 text-emerald-700'
                                      : 'bg-amber-100 text-amber-800',
                            )}
                          >
                            {day.isFullDayUnavailable
                              ? 'Leave'
                              : !day.isWorkingDay
                                ? 'Off'
                                : day.hasBookableSlots
                                  ? `${day.totalRemainingSpots} left`
                                  : 'Full'}
                          </span>
                        </button>
                      );
                    })}
                  </div>
                </section>

                {/* Step 2: Time Slots with Live Remaining Spots */}
                <section
                  className="portal-glass-panel rounded-2xl p-5 sm:p-6"
                  data-testid="section-booking-slot-picker"
                >
                  <div className="flex flex-wrap items-center justify-between gap-2">
                    <div>
                      <h2 className="flex items-center gap-2 text-base font-extrabold text-[#172B4D]">
                        <Clock className="h-4.5 w-4.5 text-[#315CEB]" />
                        2. Select a Time Slot
                      </h2>
                      <p className="text-xs text-[#718096]">
                        {currentDay
                          ? `Showing slots for ${formatIsoDateLong(currentDay.date)}`
                          : 'Choose a date above to see available time slots.'}
                      </p>
                    </div>
                  </div>

                  {!currentDay ? null : currentDay.isFullDayUnavailable ? (
                    <div className="mt-4 flex items-center gap-3 rounded-xl border border-rose-200 bg-rose-50 p-4 text-xs text-rose-800">
                      <CalendarOff className="h-5 w-5 shrink-0 text-rose-600" />
                      <div>
                        <div className="font-bold">Doctor Unavailable (Full Day)</div>
                        <p className="mt-0.5 text-rose-700">
                          {currentDay.unavailabilityReason ||
                            'No consultations are scheduled on this date. Please pick another day.'}
                        </p>
                      </div>
                    </div>
                  ) : !currentDay.isWorkingDay || currentDay.slots.length === 0 ? (
                    <div className="mt-4 rounded-xl border border-dashed border-[#D8E2F2] bg-[#F8FAFE] p-5 text-center text-xs text-[#718096]">
                      No OPD slots are scheduled on {formatIsoDateLong(currentDay.date)}. Please
                      choose another working day above.
                    </div>
                  ) : (
                    <div className="mt-4 grid gap-3 sm:grid-cols-2">
                      {currentDay.slots.map((slot) => {
                        const isSelected = selectedSlotId === slot.id;
                        return (
                          <button
                            key={slot.id}
                            type="button"
                            disabled={!slot.isBookable}
                            onClick={() => handleSelectSlot(slot)}
                            className={cn(
                              'flex flex-col justify-between rounded-xl border p-4 text-left transition-all',
                              !slot.isBookable
                                ? 'cursor-not-allowed border-[#E6ECF7] bg-[#FAFBFD] opacity-75'
                                : isSelected
                                  ? 'border-[#315CEB] bg-[#EAF3FF] ring-2 ring-[#315CEB]/25'
                                  : 'border-[#DCE6F7] bg-white hover:border-[#315CEB] hover:bg-[#F8FAFE]',
                            )}
                            data-testid={`slot-card-${slot.id}`}
                          >
                            <div className="flex items-start justify-between gap-2">
                              <div>
                                <div className="text-sm font-extrabold text-[#172B4D]">
                                  {formatSlotRange(slot.startTime, slot.endTime)}
                                </div>
                                {(slot.roomName || slot.label) && (
                                  <div className="mt-0.5 flex flex-wrap items-center gap-1.5 text-[11px] font-semibold text-[#5F6F86]">
                                    {slot.roomName && (
                                      <span
                                        className="inline-flex items-center rounded-md bg-[#EAF3FF] px-1.5 py-0.5 text-[10.5px] font-bold text-[#172C83]"
                                        data-testid={`slot-room-${slot.id}`}
                                      >
                                        {slot.roomName}
                                      </span>
                                    )}
                                    {slot.label && <span>{slot.label}</span>}
                                  </div>
                                )}
                              </div>

                              <span
                                className={cn(
                                  'inline-flex shrink-0 items-center rounded-full px-2.5 py-0.5 text-[11px] font-bold',
                                  slot.queueStatus === 'stopped' || slot.queueStatus === 'ended'
                                    ? 'bg-rose-100 text-rose-700'
                                    : slot.isUnavailable
                                      ? 'bg-rose-100 text-rose-700'
                                      : slot.isPast
                                        ? 'bg-slate-100 text-slate-500'
                                        : slot.isFull
                                          ? 'bg-amber-100 text-amber-800'
                                          : slot.queueStatus === 'paused'
                                            ? 'bg-amber-100 text-amber-800'
                                            : 'bg-emerald-50 text-emerald-700',
                                )}
                                data-testid={`slot-spots-${slot.id}`}
                              >
                                {slot.queueStatus === 'stopped'
                                  ? 'Queue Stopped'
                                  : slot.queueStatus === 'ended'
                                    ? 'Queue Ended'
                                    : slot.isUnavailable
                                      ? 'Unavailable'
                                      : slot.isPast
                                        ? 'Ended'
                                        : slot.isFull
                                          ? 'Slot Full'
                                          : slot.queueStatus === 'paused'
                                            ? `Paused · ${slot.remainingSpots} left`
                                            : `${slot.remainingSpots} of ${slot.totalSpots} spots left`}
                              </span>
                            </div>

                            <div className="mt-3 flex flex-wrap items-center justify-between gap-2 border-t border-[#EEF2F9] pt-2.5 text-[11px]">
                              {slot.isBookable && slot.nextTentativeTime ? (
                                <>
                                  <span className="font-semibold text-[#172C83]">
                                    Est. time: {formatTime12h(slot.nextTentativeTime)}
                                  </span>
                                  {slot.queueStatus === 'paused' && slot.queueStatusReason ? (
                                    <span className="font-semibold text-amber-700">
                                      Paused: {slot.queueStatusReason}
                                    </span>
                                  ) : slot.nextRecommendedArrivalTime ? (
                                    <span className="text-[#5F6F86]">
                                      Arrive by {formatTime12h(slot.nextRecommendedArrivalTime)}
                                    </span>
                                  ) : null}
                                </>
                              ) : (
                                <span className="text-[#718096]">
                                  {slot.queueStatus === 'stopped' || slot.queueStatus === 'ended'
                                    ? slot.queueStatusReason ||
                                      `Queue ${slot.queueStatus} by clinic`
                                    : slot.isUnavailable
                                      ? slot.unavailabilityReason || 'Blocked by clinic'
                                      : slot.isPast
                                        ? 'Slot window has passed'
                                        : 'All spots booked for this slot'}
                                </span>
                              )}
                            </div>
                          </button>
                        );
                      })}
                    </div>
                  )}
                </section>

                {/* Step 3: Patient Details / Guest OTP & Confirm Token */}
                {selectedSlot && currentDay && (
                  <section
                    className="portal-glass-panel rounded-2xl p-5 sm:p-6"
                    data-testid="section-booking-confirm-form"
                  >
                    <div className="flex flex-wrap items-start justify-between gap-3 border-b border-[#EEF2F9] pb-4">
                      <div>
                        <h2 className="flex items-center gap-2 text-base font-extrabold text-[#172B4D]">
                          <Ticket className="h-4.5 w-4.5 text-[#087DE5]" />
                          3. Confirm Your Queue Token
                        </h2>
                        <p className="mt-0.5 text-xs text-[#5F6F86]">
                          {formatIsoDateLong(currentDay.date)} ·{' '}
                          {formatSlotRange(selectedSlot.startTime, selectedSlot.endTime)}
                        </p>
                      </div>
                      {selectedSlot.nextTentativeTime && selectedSlot.nextRecommendedArrivalTime && (
                        <div className="rounded-xl bg-[#EFF6FF] px-3.5 py-2 text-right text-xs">
                          <div className="font-bold text-[#172C83]">
                            Tentative: {formatTime12h(selectedSlot.nextTentativeTime)}
                          </div>
                          <div className="text-[11px] font-semibold text-amber-800">
                            Arrive by {formatTime12h(selectedSlot.nextRecommendedArrivalTime)} (10m
                            early)
                          </div>
                        </div>
                      )}
                    </div>

                    {bookingError && (
                      <div
                        className="mt-4 flex items-start gap-2 rounded-xl border border-rose-200 bg-rose-50 px-3.5 py-2.5 text-xs font-semibold text-rose-700"
                        data-testid="booking-error-banner"
                      >
                        <AlertCircle className="mt-0.5 h-4 w-4 shrink-0" />
                        <span>{bookingError}</span>
                      </div>
                    )}

                    {returningPatientNotice && (
                      <div
                        className="mt-4 flex items-start gap-2 rounded-xl border border-emerald-200 bg-emerald-50 px-3.5 py-2.5 text-xs font-semibold text-emerald-800"
                        data-testid="returning-patient-notice"
                      >
                        <CheckCircle2 className="mt-0.5 h-4 w-4 shrink-0 text-emerald-600" />
                        <span>{returningPatientNotice}</span>
                      </div>
                    )}

                    {!patient && (
                      <div
                        className="mt-4 flex items-start gap-2.5 rounded-xl border border-[#CBEFF3] bg-[#EFFBFC] px-3.5 py-3 text-xs text-[#103948]"
                        data-testid="guest-mobile-signup-callout"
                      >
                        <ShieldCheck className="mt-0.5 h-4 w-4 shrink-0 text-[#0A7D8C]" />
                        <div>
                          <span className="font-bold">Quick Mobile Sign-Up:</span>{' '}
                          <span className="text-[#3C5C69]">
                            Verify your mobile number via 6-digit OTP to confirm your token and
                            automatically create or sign in to your DigiQ patient account.
                          </span>
                        </div>
                      </div>
                    )}

                    <form onSubmit={handleConfirmBooking} className="mt-4 space-y-4">
                      <div className="grid gap-3.5 sm:grid-cols-2">
                        <div className="space-y-1.5">
                          <Label
                            htmlFor="booking-patient-name"
                            className="text-xs font-semibold text-[#172B4D]"
                          >
                            Patient Full Name *
                          </Label>
                          <Input
                            id="booking-patient-name"
                            required
                            value={patientName}
                            onChange={(e) => setPatientName(e.target.value)}
                            placeholder="Enter patient name"
                            className="h-10 rounded-xl border-[#D8E2F2] bg-white"
                            data-testid="input-booking-patient-name"
                          />
                        </div>

                        <div className="space-y-1.5">
                          <Label
                            htmlFor="booking-patient-phone"
                            className="text-xs font-semibold text-[#172B4D]"
                          >
                            Mobile Number *
                          </Label>
                          <div className="flex gap-2">
                            <Input
                              id="booking-patient-phone"
                              required
                              disabled={Boolean(patient)}
                              value={patientPhone}
                              onChange={(e) => {
                                setPatientPhone(e.target.value);
                                setGuestVerificationToken(null);
                                setVerifiedPhone(null);
                              }}
                              placeholder="+91 98765 43210"
                              className="h-10 rounded-xl border-[#D8E2F2] bg-white disabled:bg-[#F4F7FC]"
                              data-testid="input-booking-patient-phone"
                            />
                            {!patient && (
                              <Button
                                type="button"
                                variant="outline"
                                disabled={sendingOtp || resendCooldown > 0}
                                onClick={handleSendGuestOtp}
                                className="h-10 shrink-0 rounded-xl border-[#315CEB] text-xs font-bold text-[#172C83] hover:bg-[#EAF3FF]"
                                data-testid="button-send-guest-otp"
                              >
                                {sendingOtp ? (
                                  <Loader2 className="h-4 w-4 animate-spin" />
                                ) : resendCooldown > 0 ? (
                                  `Resend (${resendCooldown}s)`
                                ) : otpChallengeId ? (
                                  'Resend OTP'
                                ) : (
                                  'Send OTP'
                                )}
                              </Button>
                            )}
                          </div>
                        </div>
                      </div>

                      {/* Guest OTP Verification Input */}
                      {!patient && otpChallengeId && (
                        <div className="space-y-2.5 rounded-xl border border-[#C8DDF8] bg-[#F4F8FF] p-4">
                          <div className="flex flex-wrap items-center justify-between gap-2">
                            <Label
                              htmlFor="booking-guest-otp"
                              className="text-xs font-bold text-[#172C83]"
                            >
                              Enter 6-Digit Mobile OTP sent to {otpPhoneSentTo}
                            </Label>
                            {guestVerificationToken && (
                              <span
                                className="inline-flex items-center gap-1 text-xs font-bold text-emerald-700"
                                data-testid="guest-otp-verified-badge"
                              >
                                <CheckCircle2 className="h-3.5 w-3.5" /> Verified
                              </span>
                            )}
                          </div>
                          <div className="flex flex-wrap items-center gap-2">
                            <Input
                              id="booking-guest-otp"
                              inputMode="numeric"
                              maxLength={6}
                              value={otpInput}
                              onChange={(e) => setOtpInput(e.target.value.replace(/\D/g, ''))}
                              placeholder="Enter 6-digit OTP"
                              className="h-10 max-w-[210px] rounded-xl border-[#B8D0F5] bg-white font-mono text-base tracking-[0.2em]"
                              data-testid="input-guest-otp"
                            />
                            {!guestVerificationToken && (
                              <Button
                                type="button"
                                variant="outline"
                                disabled={verifyingOtp || otpInput.trim().length < 4}
                                onClick={handleVerifyGuestOtp}
                                className="h-10 rounded-xl border-[#087DE5] bg-white text-xs font-bold text-[#087DE5] hover:bg-[#EAF3FF]"
                                data-testid="button-verify-guest-otp"
                              >
                                {verifyingOtp ? (
                                  <>
                                    <Loader2 className="mr-1.5 h-3.5 w-3.5 animate-spin" />
                                    Verifying...
                                  </>
                                ) : (
                                  'Verify OTP'
                                )}
                              </Button>
                            )}
                          </div>
                          {otpNotice && (
                            <p className="text-[11px] text-[#4A5975]">{otpNotice}</p>
                          )}
                          {devOtpHint && (
                            <p
                              className="rounded-lg bg-amber-50 px-2.5 py-1.5 text-[11px] font-semibold text-amber-900"
                              data-testid="dev-otp-hint"
                            >
                              Dev Preview OTP: <span className="font-mono font-bold">{devOtpHint}</span>
                            </p>
                          )}
                        </div>
                      )}

                      {/* Optional Email / Age / Gender / Notes */}
                      <div className="grid gap-3.5 sm:grid-cols-2 lg:grid-cols-4">
                        <div className="space-y-1.5 sm:col-span-2 lg:col-span-1">
                          <Label
                            htmlFor="booking-patient-email"
                            className="text-xs font-semibold text-[#5F6F86]"
                          >
                            Email (optional)
                          </Label>
                          <Input
                            id="booking-patient-email"
                            type="email"
                            value={patientEmail}
                            onChange={(e) => setPatientEmail(e.target.value)}
                            placeholder="you@example.com"
                            className="h-10 rounded-xl border-[#D8E2F2] bg-white"
                            data-testid="input-booking-patient-email"
                          />
                        </div>
                        <div className="space-y-1.5">
                          <Label
                            htmlFor="booking-patient-age"
                            className="text-xs font-semibold text-[#5F6F86]"
                          >
                            Age (optional)
                          </Label>
                          <Input
                            id="booking-patient-age"
                            type="number"
                            min={0}
                            max={120}
                            value={patientAge}
                            onChange={(e) => setPatientAge(e.target.value)}
                            placeholder="e.g. 34"
                            className="h-10 rounded-xl border-[#D8E2F2] bg-white"
                          />
                        </div>
                        <div className="space-y-1.5">
                          <Label
                            htmlFor="booking-patient-gender"
                            className="text-xs font-semibold text-[#5F6F86]"
                          >
                            Gender (optional)
                          </Label>
                          <select
                            id="booking-patient-gender"
                            value={patientGender}
                            onChange={(e) => setPatientGender(e.target.value)}
                            className="h-10 w-full rounded-xl border border-[#D8E2F2] bg-white px-3 text-sm text-[#172B4D]"
                          >
                            <option value="">Prefer not to say</option>
                            <option value="Female">Female</option>
                            <option value="Male">Male</option>
                            <option value="Other">Other</option>
                          </select>
                        </div>
                        <div className="space-y-1.5">
                          <Label
                            htmlFor="booking-notes"
                            className="text-xs font-semibold text-[#5F6F86]"
                          >
                            Visit Note (optional)
                          </Label>
                          <Input
                            id="booking-notes"
                            value={notes}
                            onChange={(e) => setNotes(e.target.value)}
                            placeholder="e.g. Follow-up"
                            className="h-10 rounded-xl border-[#D8E2F2] bg-white"
                          />
                        </div>
                      </div>

                      <div className="flex flex-wrap items-center justify-between gap-3 pt-1">
                        {!patient && (
                          <p className="text-[11px] text-[#5F6F86]">
                            Have a patient account?{' '}
                            <Link
                              href={`/patient-login?next=${encodeURIComponent(currentPath)}`}
                              className="font-bold text-[#315CEB] hover:underline"
                            >
                              Sign in for 1-click booking
                            </Link>
                          </p>
                        )}
                        <Button
                          type="submit"
                          disabled={
                            submittingBooking ||
                            (!patient && !otpChallengeId && !guestVerificationToken)
                          }
                          className="ml-auto h-11 rounded-xl bg-gradient-to-r from-[#172C83] via-[#315CEB] to-[#087DE5] px-6 text-sm font-bold text-white shadow-md hover:opacity-95"
                          data-testid="button-confirm-slot-booking"
                        >
                          {submittingBooking ? (
                            <>
                              <Loader2 className="mr-2 h-4 w-4 animate-spin" />
                              Generating Token...
                            </>
                          ) : patient ? (
                            'Confirm & Generate Token'
                          ) : (
                            'Verify OTP & Generate Token'
                          )}
                        </Button>
                      </div>
                    </form>
                  </section>
                )}
              </>
            )}
          </div>
        )}
      </main>
    </div>
  );
}
