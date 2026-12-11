import { Link } from 'wouter';
import {
  AlertCircle,
  Building2,
  Calendar,
  CheckCircle2,
  Clock,
  MapPin,
  MessageSquareHeart,
  Phone,
  ShieldCheck,
  Stethoscope,
  Ticket,
  UserRound,
} from 'lucide-react';
import { Button } from '@/components/ui/button';
import { CheckInQrPass } from '@/components/checkin-qr-pass';
import { formatDoctorName } from '@/lib/doctor-name';
import type { QueueBookingItem } from '@/lib/patient-api';
import { formatIsoDateLong, formatSlotRange } from '@/lib/schedule-utils';

interface BookingTokenCardProps {
  booking: QueueBookingItem;
  isSignedIn?: boolean;
  accountCreated?: boolean;
  onBookAnother?: () => void;
  onOpenFeedback?: () => void;
  feedbackSubmitted?: boolean;
}

export function BookingTokenCard({
  booking,
  isSignedIn = false,
  accountCreated = false,
  onBookAnother,
  onOpenFeedback,
  feedbackSubmitted = false,
}: BookingTokenCardProps) {
  return (
    <div
      className="portal-glass-panel overflow-hidden rounded-2xl"
      data-testid="booking-token-confirmation"
    >
      {/* Top celebration header */}
      <div className="bg-gradient-to-br from-[#172C83] via-[#087DE5] to-[#12BFD0] p-6 text-white">
        <div className="flex flex-wrap items-center justify-between gap-4">
          <div className="space-y-1">
            <div className="inline-flex items-center gap-1.5 rounded-full bg-white/18 px-3 py-1 text-[11px] font-bold uppercase tracking-wider text-white">
              <CheckCircle2 className="h-3.5 w-3.5" />
              Token Confirmed
            </div>
            <h2 className="pt-1 text-xl font-extrabold tracking-tight sm:text-2xl">
              Your Queue Token Is Ready
            </h2>
            <p className="text-xs text-white/85 sm:text-sm">
              {booking.clinic?.clinicName}
              {booking.branch ? ` · ${booking.branch.branchName}` : ''}
            </p>
          </div>

          <div
            className="rounded-2xl border border-white/30 bg-white/15 px-5 py-3 text-center backdrop-blur-sm"
            data-testid="confirmed-token-code"
          >
            <div className="text-[10px] font-bold uppercase tracking-[0.16em] text-white/80">
              Token Number
            </div>
            <div className="mt-0.5 font-mono text-3xl font-black tracking-tight text-white">
              {booking.tokenCode}
            </div>
            <div className="text-[11px] font-semibold text-white/90">
              Queue Position #{booking.queuePosition}
            </div>
          </div>
        </div>
      </div>

      <div className="space-y-5 p-6">
        {/* Highlighted 10-minute early arrival instruction */}
        <div
          className="rounded-xl border border-amber-200 bg-amber-50/90 p-4 text-amber-950"
          data-testid="early-arrival-notice"
        >
          <div className="flex items-start gap-3">
            <span className="grid h-9 w-9 shrink-0 place-items-center rounded-xl bg-amber-100 text-amber-700">
              <AlertCircle className="h-5 w-5" />
            </span>
            <div>
              <div className="text-xs font-extrabold uppercase tracking-wider text-amber-800">
                Arrive 10 Minutes Early — Recommended Arrival:{' '}
                <span className="text-sm text-amber-950">
                  {booking.recommendedArrivalTimeDisplay}
                </span>
              </div>
              <p className="mt-1 text-xs leading-relaxed text-amber-900/90 sm:text-[13px]">
                {booking.arrivalNotice}
              </p>
            </div>
          </div>
        </div>

        {booking.checkInQrPayload && (
          <CheckInQrPass
            payload={booking.checkInQrPayload}
            tokenCode={booking.tokenCode}
            patientName={booking.patientName}
            subtitle={`${formatIsoDateLong(booking.bookingDate)} · ${formatDoctorName(booking.doctor)}`}
            testIdSuffix="confirmation"
          />
        )}

        {/* Key timing tiles */}
        <div className="grid gap-3 sm:grid-cols-3">
          <div className="portal-glass-tile rounded-xl p-3.5">
            <div className="flex items-center gap-1.5 text-[11px] font-bold uppercase tracking-wider text-[#718096]">
              <Calendar className="h-3.5 w-3.5 text-[#315CEB]" />
              Visit Date
            </div>
            <div className="mt-1 text-sm font-extrabold text-[#172B4D]">
              {formatIsoDateLong(booking.bookingDate)}
            </div>
            <div className="mt-0.5 text-[11px] text-[#5F6F86]">
              {formatSlotRange(booking.slotStartTime, booking.slotEndTime)}
              {booking.slotLabel ? ` (${booking.slotLabel})` : ''}
            </div>
            {booking.roomName && (
              <div
                className="mt-1.5 inline-flex items-center rounded-md bg-[#EAF3FF] px-2 py-0.5 text-[10.5px] font-bold text-[#172C83]"
                data-testid="confirmed-token-room"
              >
                OPD Room: {booking.roomName}
              </div>
            )}
          </div>

          <div className="rounded-xl border border-[#CBE0FA]/90 bg-[#EFF6FF]/75 p-3.5 backdrop-blur-sm">
            <div className="flex items-center gap-1.5 text-[11px] font-bold uppercase tracking-wider text-[#172C83]">
              <Clock className="h-3.5 w-3.5 text-[#087DE5]" />
              Tentative Time
            </div>
            <div
              className="mt-1 text-lg font-black text-[#172C83]"
              data-testid="confirmed-tentative-time"
            >
              {booking.tentativeTimeDisplay}
            </div>
            <div className="mt-0.5 text-[11px] text-[#4A5975]">
              ~{booking.avgConsultationMinutes} min/patient avg
            </div>
          </div>

          <div className="rounded-xl border border-emerald-200/90 bg-emerald-50/75 p-3.5 backdrop-blur-sm">
            <div className="flex items-center gap-1.5 text-[11px] font-bold uppercase tracking-wider text-emerald-800">
              <Ticket className="h-3.5 w-3.5 text-emerald-700" />
              Arrive By
            </div>
            <div
              className="mt-1 text-lg font-black text-emerald-800"
              data-testid="confirmed-arrival-time"
            >
              {booking.recommendedArrivalTimeDisplay}
            </div>
            <div className="mt-0.5 text-[11px] text-emerald-700">
              {booking.earlyArrivalMinutes} mins before tentative time
            </div>
          </div>
        </div>

        {/* Doctor & Patient details */}
        <div className="portal-glass-tile grid gap-3 rounded-xl p-4 text-xs sm:grid-cols-2">
          <div className="space-y-1.5">
            <div className="text-[10.5px] font-bold uppercase tracking-wider text-[#718096]">
              Doctor & Clinic
            </div>
            <div className="flex items-center gap-2 font-bold text-[#172B4D]">
              <Stethoscope className="h-3.5 w-3.5 text-[#315CEB]" />
              <span>{formatDoctorName(booking.doctor)}</span>
            </div>
            {booking.doctor?.specialization && (
              <div className="pl-5.5 text-[#4A5975]">{booking.doctor.specialization}</div>
            )}
            <div className="flex items-start gap-2 text-[#4A5975]">
              <Building2 className="mt-0.5 h-3.5 w-3.5 shrink-0 text-[#718096]" />
              <span>
                {booking.clinic?.clinicName}
                {booking.branch ? ` — ${booking.branch.branchName}` : ''}
              </span>
            </div>
            {(booking.branch?.addressLine1 || booking.clinic?.addressLine1) && (
              <div className="flex items-start gap-2 text-[#718096]">
                <MapPin className="mt-0.5 h-3.5 w-3.5 shrink-0" />
                <span>
                  {[
                    booking.branch?.addressLine1 || booking.clinic?.addressLine1,
                    booking.branch?.city || booking.clinic?.city,
                  ]
                    .filter(Boolean)
                    .join(', ')}
                </span>
              </div>
            )}
          </div>

          <div className="space-y-1.5 border-t border-[#EEF2F9] pt-3 sm:border-l sm:border-t-0 sm:pl-4 sm:pt-0">
            <div className="text-[10.5px] font-bold uppercase tracking-wider text-[#718096]">
              Patient Details
            </div>
            <div className="flex items-center gap-2 font-bold text-[#172B4D]">
              <UserRound className="h-3.5 w-3.5 text-[#087DE5]" />
              <span>{booking.patientName}</span>
            </div>
            <div className="flex items-center gap-2 text-[#4A5975]">
              <Phone className="h-3.5 w-3.5 text-[#718096]" />
              <span>{booking.patientPhone}</span>
            </div>
            {(booking.patientAge != null || booking.patientGender) && (
              <div className="pl-5.5 text-[#718096]">
                {[
                  booking.patientAge != null ? `${booking.patientAge} yrs` : null,
                  booking.patientGender,
                ]
                  .filter(Boolean)
                  .join(' · ')}
              </div>
            )}
          </div>
        </div>

        {/* Signed-in account status strip */}
        {isSignedIn && (
          <div
            className="flex items-start gap-2.5 rounded-xl border border-[#BFEAEF] bg-[#EFFBFC] px-4 py-3 text-xs text-[#103948]"
            data-testid="booking-signed-in-confirmation"
          >
            <ShieldCheck className="mt-0.5 h-4 w-4 shrink-0 text-[#0A7D8C]" />
            <div>
              <span className="font-bold">
                {accountCreated
                  ? 'Your DigiQ patient account is ready & signed in.'
                  : 'Saved to your DigiQ patient account.'}
              </span>{' '}
              <span className="text-[#3C5C69]">
                You can track live queue progress, review past visits, and book your next
                appointment in one tap from My Appointments.
              </span>
            </div>
          </div>
        )}

        {/* Actions */}
        <div className="flex flex-wrap items-center justify-between gap-3 pt-1">
          {isSignedIn ? (
            <Link href="/my-tokens">
              <Button
                className="rounded-xl bg-gradient-to-r from-[#087DE5] to-[#12BFD0] text-xs font-semibold text-white hover:opacity-95"
                data-testid="button-view-my-tokens"
              >
                <Ticket className="mr-1.5 h-4 w-4" />
                Open My Appointments
              </Button>
            </Link>
          ) : (
            <Link href="/patient-login">
              <Button
                variant="outline"
                className="rounded-xl border-[#BFEAEF] bg-[#EFFBFC] text-xs font-semibold text-[#0A7D8C] hover:bg-[#E4F8FA]"
              >
                <Ticket className="mr-1.5 h-4 w-4" />
                Sign In to Track All Appointments
              </Button>
            </Link>
          )}

          <div className="flex flex-wrap items-center gap-2">
            {feedbackSubmitted ? (
              <span
                className="inline-flex h-9 items-center gap-1.5 rounded-xl border border-emerald-200 bg-emerald-50 px-3 text-xs font-semibold text-emerald-700"
                data-testid="badge-booking-feedback-submitted"
              >
                <CheckCircle2 className="h-3.5 w-3.5" />
                Feedback Submitted
              </span>
            ) : onOpenFeedback ? (
              <Button
                type="button"
                variant="outline"
                onClick={onOpenFeedback}
                className="rounded-xl border-[#CBE0FA] bg-[#EFF6FF] text-xs font-semibold text-[#172C83] hover:bg-[#E2EFFF]"
                data-testid="button-rate-booking-experience"
              >
                <MessageSquareHeart className="mr-1.5 h-3.5 w-3.5 text-[#087DE5]" />
                Rate DigiQ
              </Button>
            ) : null}

            {onBookAnother && (
              <Button
                type="button"
                variant="outline"
                onClick={onBookAnother}
                className="rounded-xl border-[#DCE6F7] text-xs font-semibold text-[#172C83]"
                data-testid="button-book-another-slot"
              >
                Book Another Slot
              </Button>
            )}
          </div>
        </div>
      </div>
    </div>
  );
}
