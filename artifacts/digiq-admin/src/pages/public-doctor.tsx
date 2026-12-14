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
  Users,
} from 'lucide-react';
import { BookingTokenCard } from '@/components/booking-token-card';
import { formatDoctorName } from '@/lib/doctor-name';
import { DigiQFeedbackModal } from '@/components/digiq-feedback-modal';
import { GdprDpdpConsentCheckbox } from '@/components/gdpr-dpdp-consent-checkbox';
import { PublicBookingHero, PublicBookingShell } from '@/components/public-booking-shell';
import { Button } from '@/components/ui/button';
import { Input } from '@/components/ui/input';
import { Label } from '@/components/ui/label';
import { patientFeedbackApi } from '@/lib/feedback-api';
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
import patientLoginBg from '@/assets/patient-login-bg.jpg';

const DOCTOR_BOOKING_HERO_BG = patientLoginBg;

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
  const [guestAccountExists, setGuestAccountExists] = useState(false);
  const [consentAccepted, setConsentAccepted] = useState(false);
  const [feedbackModalOpen, setFeedbackModalOpen] = useState(false);
  const [feedbackSubmittedBookingId, setFeedbackSubmittedBookingId] = useState<string | null>(null);

  // Show the animated feedback prompt shortly after booking confirmation
  useEffect(() => {
    if (!confirmedBooking) {
      setFeedbackModalOpen(false);
      return;
    }
    if (feedbackSubmittedBookingId === confirmedBooking.id) return;
    const timer = window.setTimeout(() => {
      setFeedbackModalOpen(true);
    }, 650);
    return () => window.clearTimeout(timer);
  }, [confirmedBooking, feedbackSubmittedBookingId]);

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
      setGuestAccountExists(Boolean(res.accountExists));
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
        if (!guestAccountExists && !consentAccepted) {
          setBookingError(
            'Please accept the Privacy Policy and Terms & Conditions (GDPR & DPDP Act, 2023) to create your patient account and confirm your booking.',
          );
          setSubmittingBooking(false);
          return;
        }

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

        if (!activePatient && !consentAccepted) {
          setBookingError(
            'Please accept the Privacy Policy and Terms & Conditions (GDPR & DPDP Act, 2023) to create your patient account and confirm your booking.',
          );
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
        consentAccepted: activePatient ? undefined : consentAccepted,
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
      setGuestAccountExists(false);
      setConsentAccepted(false);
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
    <PublicBookingShell
      backLink={
        params.slug
          ? {
              href: `/c/${params.slug}${selectedBranchId ? `?branch=${selectedBranchId}` : ''}`,
              label: 'All Clinic Doctors',
              mobileLabel: 'Doctors',
              testId: 'link-back-to-clinic',
            }
          : null
      }
      patient={patient}
      signInReturnPath={currentPath}
      signedInLabelPrefix="My Appointments"
      myTokensTestId="link-public-doctor-my-tokens"
      signInTestId="link-public-doctor-signin"
    >
      {loading ? (
          <div className="portal-glass-panel rise flex flex-col items-center justify-center rounded-[24px] py-20 text-sm text-[#4E6E78]">
            <Loader2 className="mb-3 h-7 w-7 animate-spin text-[#0A7D8C]" />
            Loading doctor schedule & live slots...
          </div>
        ) : error || !availability ? (
          <div className="portal-glass-panel rise rounded-[24px] p-10 text-center">
            <div className="mx-auto grid h-12 w-12 place-items-center rounded-2xl bg-[#E8FAFC] text-[#0A7D8C] ring-1 ring-[#CBEFF3]">
              <Stethoscope className="h-6 w-6" />
            </div>
            <h1 className="mt-4 text-lg font-extrabold text-[#172B4D]">Doctor Not Found</h1>
            <p className="mt-1 text-sm text-[#5F6F86]">
              {error || 'This doctor QR link is invalid or the doctor is currently inactive.'}
            </p>
            <div className="mt-5 flex flex-wrap items-center justify-center gap-2.5">
              {params.slug && (
                <Link href={`/c/${params.slug}`}>
                  <Button className="rounded-xl bg-gradient-to-r from-[#087DE5] to-[#12BFD0] text-xs font-semibold text-white hover:opacity-95">
                    <Users className="mr-1.5 h-4 w-4" />
                    View All Clinic Doctors
                  </Button>
                </Link>
              )}
              <Link href="/">
                <Button
                  variant="outline"
                  className="rounded-xl border-[#CBE4EA] bg-white/85 text-xs font-semibold text-[#0A6C7A] hover:bg-white"
                >
                  <ArrowLeft className="mr-1.5 h-4 w-4" />
                  Back to DigiQ
                </Button>
              </Link>
            </div>
          </div>
        ) : (
          <div className="space-y-6">
            {/* Photography-Backed Doctor & Clinic Banner */}
            <PublicBookingHero
              imageSrc={DOCTOR_BOOKING_HERO_BG}
              imageClassName="object-[34%_center]"
              overlayClassName="from-[#063A4B]/92 via-[#09596B]/84 to-[#087DE5]/66"
              contentClassName="space-y-1.5"
              aside={
                <>
                  <div className="flex h-10 w-10 shrink-0 items-center justify-center rounded-xl bg-gradient-to-br from-[#087DE5] to-[#12BFD0] text-white shadow-xs">
                    <Stethoscope className="h-5 w-5" />
                  </div>
                  <div className="min-w-0 space-y-0.5">
                    {availability.doctor.consultationFee != null ? (
                      <>
                        <div className="text-[10px] font-bold uppercase tracking-[0.12em] text-[#0A7D8C]">
                          Consultation Fee
                        </div>
                        <div className="flex items-center text-lg font-extrabold leading-tight text-[#172B4D]">
                          <IndianRupee className="h-4 w-4" />
                          <span>{availability.doctor.consultationFee}</span>
                        </div>
                      </>
                    ) : (
                      <div className="text-[10px] font-bold uppercase tracking-[0.12em] text-[#0A7D8C]">
                        Live OPD Queue
                      </div>
                    )}
                    <div className="flex items-center gap-1 text-[11px] font-semibold text-[#5F6F86]">
                      <Clock className="h-3 w-3 shrink-0 text-[#0A7D8C]" />
                      <span>~{availability.doctor.avgConsultationMinutes} min / consultation</span>
                    </div>
                  </div>
                </>
              }
            >
              <div className="inline-flex items-center gap-1.5 rounded-full border border-white/25 bg-[#063647]/55 px-3 py-1 text-[11px] font-bold uppercase tracking-[0.12em] text-white/95 backdrop-blur-md">
                <Building2 className="h-3.5 w-3.5 text-[#5EEAD4]" />
                {availability.clinic.clinicName}
                {availability.branch ? ` · ${availability.branch.branchName}` : ''}
              </div>
              <h1
                className="pt-1 text-2xl font-extrabold tracking-tight text-white drop-shadow-xs sm:text-3xl"
                data-testid="public-doctor-name"
              >
                {formatDoctorName(availability.doctor)}
              </h1>
              <div className="flex flex-wrap items-center gap-2 text-sm text-white/90">
                <span className="font-semibold text-[#A5F3FC]">
                  {availability.doctor.specialization}
                </span>
                {availability.doctor.qualification && (
                  <>
                    <span className="text-white/50">·</span>
                    <span>{availability.doctor.qualification}</span>
                  </>
                )}
              </div>
              {addressParts.length > 0 && (
                <p className="flex items-start gap-2 pt-1 text-xs text-white/90 sm:text-sm">
                  <MapPin className="mt-0.5 h-4 w-4 shrink-0 text-[#5EEAD4]" />
                  <span>{addressParts.join(', ')}</span>
                </p>
              )}
              <p className="flex items-center gap-2 text-xs text-white/90 sm:text-sm">
                <Phone className="h-3.5 w-3.5 shrink-0 text-[#5EEAD4]" />
                <span>{availability.branch?.phone || availability.clinic.phone}</span>
              </p>
            </PublicBookingHero>

            {/* Branch Switcher when doctor practices at multiple branches */}
            {availability.mappedBranches.length > 1 && (
              <section
                className="portal-glass-panel rounded-[22px] p-4 sm:p-5"
                data-testid="section-public-doctor-branches"
              >
                <div className="mb-2.5 text-[11px] font-bold uppercase tracking-[0.12em] text-[#0A6C7A]">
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
                            ? 'border-[#12BFD0] bg-[#E8FAFC] text-[#0A6C7A] ring-1 ring-[#12BFD0]/30'
                            : 'border-[#D4EBF0] bg-white/95 text-[#4A5975] hover:border-[#12BFD0] hover:bg-[#F3FCFD]',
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
              <>
                <BookingTokenCard
                  booking={confirmedBooking}
                  isSignedIn={Boolean(patient)}
                  accountCreated={justCreatedAccount}
                  feedbackSubmitted={feedbackSubmittedBookingId === confirmedBooking.id}
                  onOpenFeedback={() => setFeedbackModalOpen(true)}
                  onBookAnother={() => {
                    setConfirmedBooking(null);
                    setJustCreatedAccount(false);
                    setFeedbackModalOpen(false);
                  }}
                />
                <DigiQFeedbackModal
                  open={feedbackModalOpen}
                  onOpenChange={setFeedbackModalOpen}
                  role="patient"
                  title="How was your DigiQ booking?"
                  subtitle="Your token is confirmed! Take a quick moment to rate your booking experience."
                  contextLabel={
                    confirmedBooking.clinic?.clinicName
                      ? `Token ${confirmedBooking.tokenCode} · ${confirmedBooking.clinic.clinicName}`
                      : `Token ${confirmedBooking.tokenCode}`
                  }
                  dismissLabel="Skip for Now"
                  onSubmit={async ({ rating, comment }) => {
                    await patientFeedbackApi.submitPostBooking({
                      bookingId: confirmedBooking.id,
                      rating,
                      comment,
                      tokenCode: confirmedBooking.tokenCode,
                      patientPhone: confirmedBooking.patientPhone,
                      authorName: confirmedBooking.patientName,
                    });
                    setFeedbackSubmittedBookingId(confirmedBooking.id);
                  }}
                />
              </>
            ) : (
              <>
                {/* Signed-in Banner */}
                {patient && (
                  <div
                    className="flex flex-wrap items-center justify-between gap-3 rounded-2xl border border-[#BFEAEF] bg-gradient-to-r from-[#EFFBFC] to-[#F3FAFF] px-4 py-3 text-xs text-[#103948] shadow-2xs"
                    data-testid="signed-in-patient-banner"
                  >
                    <div className="flex items-center gap-2.5">
                      <div className="grid h-8 w-8 shrink-0 place-items-center rounded-xl bg-white text-[#0A7D8C] shadow-xs ring-1 ring-[#CBEFF3]">
                        <ShieldCheck className="h-4 w-4" />
                      </div>
                      <span>
                        Signed in as <strong>{patient.fullName}</strong> ({patient.phone}) — book
                        directly without repeating mobile OTP.
                      </span>
                    </div>
                    <Link
                      href="/my-tokens"
                      className="inline-flex items-center gap-1.5 rounded-xl bg-gradient-to-r from-[#087DE5] to-[#12BFD0] px-3 py-1.5 text-xs font-bold text-white shadow-[0_8px_18px_-10px_rgba(8,125,229,0.7)] transition-opacity hover:opacity-95"
                    >
                      Open My Appointments →
                    </Link>
                  </div>
                )}

                {availability.bookingLocked && (
                  <div
                    role="alert"
                    data-testid="public-booking-trial-expired-banner"
                    className="rounded-2xl border border-rose-300 bg-rose-50 p-5 text-rose-900 shadow-xs"
                  >
                    <div className="flex items-start gap-3">
                      <AlertCircle className="mt-0.5 h-5 w-5 shrink-0 text-rose-600" />
                      <div>
                        <h2 className="text-sm font-extrabold text-rose-950">
                          {availability.bookingLockReason === 'plan_expired'
                            ? 'Patient Booking Locked — Subscription Plan Expired'
                            : availability.bookingLockReason === 'quota_exhausted'
                              ? 'Patient Booking Paused — Monthly Quota Reached'
                              : availability.bookingLockTitle
                                ? `Patient Booking Locked — ${availability.bookingLockTitle}`
                                : 'Patient Booking Locked — Free Trial Expired'}
                        </h2>
                        <p className="mt-1 text-xs leading-relaxed text-rose-800">
                          {availability.bookingLockedMessage ||
                            "Online booking is currently locked for this clinic. Please contact the clinic directly."}
                        </p>
                      </div>
                    </div>
                  </div>
                )}

                {/* Step 1: 30-Day Date Picker */}
                {!availability.bookingLocked && (
                <>
                <section
                  className="portal-glass-panel rounded-[24px] p-5 sm:p-6"
                  data-testid="section-booking-date-picker"
                >
                  <div className="flex flex-wrap items-center justify-between gap-2">
                    <div>
                      <span className="inline-flex items-center rounded-full border border-[#BCEBF0] bg-[#E6F8FA] px-2.5 py-0.5 text-[10.5px] font-bold uppercase tracking-[0.12em] text-[#0A6C7A]">
                        Step 1 of 3
                      </span>
                      <h2 className="mt-1.5 flex items-center gap-2 text-base font-extrabold text-[#172B4D]">
                        <Calendar className="h-4.5 w-4.5 text-[#0A7D8C]" />
                        1. Pick a Visit Date
                      </h2>
                      <p className="text-xs text-[#5F6F86]">
                        Available dates for the next {availability.dateRange.maxHorizonDays} days (
                        {availability.dateRange.startDate} to {availability.dateRange.endDate})
                      </p>
                      {availability.dateRange.isExtended && (
                        <p className="mt-1 inline-flex items-center gap-1.5 rounded-full border border-amber-200 bg-amber-50 px-2.5 py-0.5 text-[11px] font-semibold text-amber-800">
                          +{availability.dateRange.extendedDays} extra days opened ahead due to high
                          booking volume
                        </p>
                      )}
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
                              ? 'border-[#087DE5] bg-gradient-to-b from-[#087DE5] to-[#0A7D8C] text-white shadow-[0_10px_22px_-12px_rgba(8,125,229,0.75)]'
                              : day.isFullDayUnavailable
                                ? 'border-rose-200 bg-rose-50/75 text-rose-700'
                                : !day.isWorkingDay
                                  ? 'border-[#E6F0F4] bg-[#F7FBFC] text-[#9AA8C2]'
                                  : day.hasBookableSlots
                                    ? 'border-[#D4EBF0] bg-white/95 text-[#172B4D] hover:border-[#12BFD0] hover:bg-[#F3FCFD]'
                                    : 'border-amber-200 bg-amber-50/65 text-amber-800',
                          )}
                          data-testid={`date-pill-${day.date}`}
                        >
                          <span
                            className={cn(
                              'text-[10px] font-bold uppercase tracking-wider',
                              isSelected ? 'text-white/85' : 'opacity-75',
                            )}
                          >
                            {day.isToday ? 'Today' : day.dayOfWeek}
                          </span>
                          <span className="mt-0.5 text-lg font-black leading-none">{dayNum}</span>
                          <span
                            className={cn(
                              'mt-0.5 text-[10px] font-semibold',
                              isSelected ? 'text-white/85' : 'opacity-75',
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
                  className="portal-glass-panel rounded-[24px] p-5 sm:p-6"
                  data-testid="section-booking-slot-picker"
                >
                  <div className="flex flex-wrap items-center justify-between gap-2">
                    <div>
                      <span className="inline-flex items-center rounded-full border border-[#BCEBF0] bg-[#E6F8FA] px-2.5 py-0.5 text-[10.5px] font-bold uppercase tracking-[0.12em] text-[#0A6C7A]">
                        Step 2 of 3
                      </span>
                      <h2 className="mt-1.5 flex items-center gap-2 text-base font-extrabold text-[#172B4D]">
                        <Clock className="h-4.5 w-4.5 text-[#0A7D8C]" />
                        2. Select a Time Slot
                      </h2>
                      <p className="text-xs text-[#5F6F86]">
                        {currentDay
                          ? `Showing slots for ${formatIsoDateLong(currentDay.date)}`
                          : 'Choose a date above to see available time slots.'}
                      </p>
                    </div>
                  </div>

                  {!currentDay ? null : currentDay.isFullDayUnavailable ? (
                    <div className="mt-4 flex items-center gap-3 rounded-2xl border border-rose-200 bg-rose-50/90 p-4 text-xs text-rose-800">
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
                    <div className="mt-4 rounded-2xl border border-dashed border-[#BFE4EC] bg-[#F5FCFD] p-5 text-center text-xs text-[#5F6F86]">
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
                              'flex flex-col justify-between rounded-2xl border p-4 text-left transition-all',
                              !slot.isBookable
                                ? 'cursor-not-allowed border-[#E4EFF2] bg-[#F7FBFC] opacity-75'
                                : isSelected
                                  ? 'border-[#12BFD0] bg-[#EFFBFC] ring-2 ring-[#12BFD0]/30 shadow-[0_10px_24px_-16px_rgba(8,125,229,0.45)]'
                                  : 'border-[#D4EBF0] bg-white/95 hover:border-[#12BFD0] hover:bg-[#F5FCFD]',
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
                                        className="inline-flex items-center rounded-md border border-[#CBEFF3] bg-[#E8FAFC] px-1.5 py-0.5 text-[10.5px] font-bold text-[#0A6C7A]"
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
                                        : slot.isOnlineBookingClosed || slot.onlineBookingEnabled === false
                                          ? 'bg-amber-100 text-amber-800'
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
                                        : slot.isOnlineBookingClosed || slot.onlineBookingEnabled === false
                                          ? 'Online Booking Closed'
                                          : slot.isFull
                                            ? 'Slot Full'
                                            : slot.queueStatus === 'paused'
                                              ? `Paused · ${slot.remainingSpots} left`
                                              : `${slot.remainingSpots} of ${slot.totalSpots} spots left`}
                              </span>
                            </div>

                            <div className="mt-3 flex flex-wrap items-center justify-between gap-2 border-t border-[#E6F3F6] pt-2.5 text-[11px]">
                              {slot.isBookable && slot.nextTentativeTime ? (
                                <>
                                  <span className="font-semibold text-[#0A6C7A]">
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
                                <span className="text-[#6B8594]">
                                  {slot.queueStatus === 'stopped' || slot.queueStatus === 'ended'
                                    ? slot.queueStatusReason ||
                                      `Queue ${slot.queueStatus} by clinic`
                                    : slot.isUnavailable
                                      ? slot.unavailabilityReason || 'Blocked by clinic'
                                      : slot.isPast
                                        ? 'Slot window has passed'
                                        : slot.isOnlineBookingClosed || slot.onlineBookingEnabled === false
                                          ? slot.onlineBookingClosedReason ||
                                            'Online booking closed — contact reception for walk-in or phone booking'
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
                    className="portal-glass-panel rounded-[24px] p-5 sm:p-6"
                    data-testid="section-booking-confirm-form"
                  >
                    <div className="flex flex-wrap items-start justify-between gap-3 border-b border-[#E3F1F4] pb-4">
                      <div>
                        <span className="inline-flex items-center rounded-full border border-[#BCEBF0] bg-[#E6F8FA] px-2.5 py-0.5 text-[10.5px] font-bold uppercase tracking-[0.12em] text-[#0A6C7A]">
                          Step 3 of 3
                        </span>
                        <h2 className="mt-1.5 flex items-center gap-2 text-base font-extrabold text-[#172B4D]">
                          <Ticket className="h-4.5 w-4.5 text-[#087DE5]" />
                          3. Confirm Your Queue Token
                        </h2>
                        <p className="mt-0.5 text-xs text-[#5F6F86]">
                          {formatIsoDateLong(currentDay.date)} ·{' '}
                          {formatSlotRange(selectedSlot.startTime, selectedSlot.endTime)}
                        </p>
                      </div>
                      {selectedSlot.nextTentativeTime && selectedSlot.nextRecommendedArrivalTime && (
                        <div className="rounded-xl border border-[#CBEFF3] bg-[#EFFBFC] px-3.5 py-2 text-right text-xs">
                          <div className="font-bold text-[#0A6C7A]">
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
                            className="h-10 rounded-xl border-[#CBE4EA] bg-white/95 focus-visible:border-[#12BFD0] focus-visible:ring-[#12BFD0]/25"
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
                                setGuestAccountExists(false);
                              }}
                              placeholder="+91 98765 43210"
                              className="h-10 rounded-xl border-[#CBE4EA] bg-white/95 focus-visible:border-[#12BFD0] focus-visible:ring-[#12BFD0]/25 disabled:bg-[#F2F8FA]"
                              data-testid="input-booking-patient-phone"
                            />
                            {!patient && (
                              <Button
                                type="button"
                                variant="outline"
                                disabled={sendingOtp || resendCooldown > 0}
                                onClick={handleSendGuestOtp}
                                className="h-10 shrink-0 rounded-xl border-[#12BFD0] bg-[#EFFBFC] text-xs font-bold text-[#0A6C7A] hover:bg-[#E4F8FA]"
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
                        <div className="space-y-2.5 rounded-2xl border border-[#BFEAEF] bg-[#EFFBFC]/90 p-4">
                          <div className="flex flex-wrap items-center justify-between gap-2">
                            <Label
                              htmlFor="booking-guest-otp"
                              className="text-xs font-bold text-[#103948]"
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
                              className="h-10 max-w-[210px] rounded-xl border-[#BFEAEF] bg-white font-mono text-base tracking-[0.2em] focus-visible:border-[#12BFD0] focus-visible:ring-[#12BFD0]/25"
                              data-testid="input-guest-otp"
                            />
                            {!guestVerificationToken && (
                              <Button
                                type="button"
                                variant="outline"
                                disabled={verifyingOtp || otpInput.trim().length < 4}
                                onClick={handleVerifyGuestOtp}
                                className="h-10 rounded-xl border-[#087DE5] bg-white text-xs font-bold text-[#087DE5] hover:bg-[#EAF8FC]"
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
                            <p className="text-[11px] text-[#3C5C69]">{otpNotice}</p>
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
                            className="h-10 rounded-xl border-[#CBE4EA] bg-white/95 focus-visible:border-[#12BFD0] focus-visible:ring-[#12BFD0]/25"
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
                            className="h-10 rounded-xl border-[#CBE4EA] bg-white/95 focus-visible:border-[#12BFD0] focus-visible:ring-[#12BFD0]/25"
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
                            className="h-10 w-full rounded-xl border border-[#CBE4EA] bg-white/95 px-3 text-sm text-[#172B4D] focus:border-[#12BFD0] focus:outline-none focus:ring-2 focus:ring-[#12BFD0]/25"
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
                            className="h-10 rounded-xl border-[#CBE4EA] bg-white/95 focus-visible:border-[#12BFD0] focus-visible:ring-[#12BFD0]/25"
                          />
                        </div>
                      </div>

                      {!patient && !guestAccountExists && (
                        <GdprDpdpConsentCheckbox
                          id="guest-booking-consent"
                          checked={consentAccepted}
                          onCheckedChange={(checked) => {
                            setConsentAccepted(checked);
                            if (checked && bookingError?.includes('Privacy Policy')) {
                              setBookingError(null);
                            }
                          }}
                          accountLabel="patient"
                          tone="teal"
                          hasError={Boolean(bookingError?.includes('Privacy Policy') && !consentAccepted)}
                          testId="checkbox-guest-booking-consent"
                        />
                      )}

                      <div className="flex flex-wrap items-center justify-between gap-3 pt-1">
                        {!patient && (
                          <p className="text-[11px] text-[#5F6F86]">
                            Have a patient account?{' '}
                            <Link
                              href={`/patient-login?next=${encodeURIComponent(currentPath)}`}
                              className="font-bold text-[#0A7D8C] hover:text-[#172C83] hover:underline"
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
                          className="ml-auto h-11 rounded-xl bg-gradient-to-r from-[#087DE5] to-[#12BFD0] px-6 text-sm font-bold text-white shadow-[0_10px_24px_-10px_rgba(8,125,229,0.65)] hover:opacity-95"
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
              </>
            )}

            <p className="pt-2 text-center text-[11px] font-medium text-[#6B8594]">
              DigiQ Healthcare Operations Platform · Know. Plan. Arrive. Consult.
            </p>
          </div>
        )}
    </PublicBookingShell>
  );
}
