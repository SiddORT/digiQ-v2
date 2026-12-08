import { useCallback, useEffect, useState } from 'react';
import { Link, useLocation } from 'wouter';
import {
  AlertCircle,
  Building2,
  Calendar,
  CalendarPlus,
  Clock,
  Loader2,
  LogOut,
  MapPin,
  RefreshCw,
  Stethoscope,
  Ticket,
  UserRound,
  XCircle,
} from 'lucide-react';
import { DigiQLogo } from '@/components/brand-logo';
import { Button } from '@/components/ui/button';
import {
  patientApi,
  type BookingStatus,
  type PatientAccount,
  type QueueBookingItem,
} from '@/lib/patient-api';
import { formatIsoDateLong, formatSlotRange } from '@/lib/schedule-utils';
import { cn } from '@/lib/utils';

const STATUS_BADGE: Record<
  BookingStatus,
  { label: string; className: string }
> = {
  booked: {
    label: 'Confirmed',
    className: 'bg-emerald-50 text-emerald-700 border-emerald-200',
  },
  checked_in: {
    label: 'Checked In',
    className: 'bg-sky-50 text-sky-700 border-sky-200',
  },
  in_consultation: {
    label: 'In Consultation',
    className: 'bg-indigo-50 text-indigo-700 border-indigo-200',
  },
  completed: {
    label: 'Completed',
    className: 'bg-slate-100 text-slate-700 border-slate-200',
  },
  missed: {
    label: 'Missed Turn',
    className: 'bg-amber-50 text-amber-800 border-amber-200',
  },
  cancelled: {
    label: 'Cancelled',
    className: 'bg-rose-50 text-rose-700 border-rose-200',
  },
  no_show: {
    label: 'No Show',
    className: 'bg-rose-50 text-rose-700 border-rose-200',
  },
};

export default function PatientTokensPage() {
  const [, setLocation] = useLocation();
  const [patient, setPatient] = useState<PatientAccount | null>(null);
  const [bookings, setBookings] = useState<QueueBookingItem[]>([]);
  const [scope, setScope] = useState<'upcoming' | 'past'>('upcoming');
  const [loading, setLoading] = useState(true);
  const [refreshing, setRefreshing] = useState(false);
  const [cancellingId, setCancellingId] = useState<string | null>(null);
  const [error, setError] = useState<string | null>(null);

  const loadBookings = useCallback(
    async (targetScope: 'upcoming' | 'past', silent = false) => {
      if (silent) setRefreshing(true);
      else setLoading(true);
      setError(null);
      try {
        const res = await patientApi.listMyBookings(targetScope);
        setPatient(res.patient);
        setBookings(res.bookings);
      } catch (err: any) {
        if (err?.status === 401) {
          setLocation('/patient-login');
          return;
        }
        setError(err?.message || 'Unable to load your tokens.');
      } finally {
        setLoading(false);
        setRefreshing(false);
      }
    },
    [setLocation],
  );

  useEffect(() => {
    loadBookings(scope);
  }, [scope, loadBookings]);

  const handleCancel = async (bookingId: string) => {
    setCancellingId(bookingId);
    setError(null);
    try {
      await patientApi.cancelMyBooking(bookingId);
      await loadBookings(scope, true);
    } catch (err: any) {
      setError(err?.message || 'Could not cancel this token.');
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

  return (
    <div className="min-h-[100dvh] bg-[#F4F7FC]">
      <header className="border-b border-[#E6ECF7] bg-white/95 backdrop-blur-md">
        <div className="mx-auto flex max-w-4xl items-center justify-between gap-3 px-4 py-3.5 sm:px-6">
          <Link href="/">
            <DigiQLogo imgClassName="h-10" />
          </Link>
          <div className="flex items-center gap-2">
            <Link href="/guest-booking">
              <Button
                size="sm"
                className="rounded-xl bg-gradient-to-r from-[#087DE5] to-[#12BFD0] text-xs font-semibold text-white hover:opacity-95"
              >
                <CalendarPlus className="mr-1.5 h-3.5 w-3.5" />
                Book New Token
              </Button>
            </Link>
            <Button
              type="button"
              variant="outline"
              size="sm"
              onClick={handleLogout}
              className="rounded-xl border-[#DCE6F7] text-xs font-semibold text-[#4A5975]"
              data-testid="button-patient-logout"
            >
              <LogOut className="mr-1.5 h-3.5 w-3.5" />
              Sign Out
            </Button>
          </div>
        </div>
      </header>

      <main className="mx-auto max-w-4xl space-y-6 px-4 py-8 sm:px-6">
        {/* Patient Profile Header */}
        <section className="overflow-hidden rounded-2xl bg-gradient-to-br from-[#063647] via-[#0A627A] to-[#12BFD0] p-6 text-white shadow-lg">
          <div className="flex flex-wrap items-center justify-between gap-4">
            <div className="flex items-center gap-3.5">
              <div className="grid h-12 w-12 place-items-center rounded-2xl bg-white/15 backdrop-blur-sm">
                <UserRound className="h-6 w-6 text-white" />
              </div>
              <div>
                <div className="text-[11px] font-bold uppercase tracking-[0.14em] text-[#B6F3F8]">
                  Patient Portal · My Queue Tokens
                </div>
                <h1
                  className="text-xl font-extrabold tracking-tight sm:text-2xl"
                  data-testid="patient-portal-name"
                >
                  {patient ? `Welcome, ${patient.fullName}` : 'My Tokens'}
                </h1>
                {patient && (
                  <p className="text-xs text-white/85">
                    {patient.phone}
                    {patient.email ? ` · ${patient.email}` : ''}
                  </p>
                )}
              </div>
            </div>

            <Button
              type="button"
              variant="outline"
              size="sm"
              disabled={refreshing}
              onClick={() => loadBookings(scope, true)}
              className="rounded-xl border-white/30 bg-white/15 text-xs font-semibold text-white hover:bg-white/25"
              data-testid="button-refresh-tokens"
            >
              <RefreshCw className={cn('mr-1.5 h-3.5 w-3.5', refreshing && 'animate-spin')} />
              Refresh Status
            </Button>
          </div>
        </section>

        {/* Scope Tabs */}
        <div className="flex items-center justify-between gap-3">
          <div className="inline-flex rounded-xl border border-[#DCE6F7] bg-white p-1">
            <button
              type="button"
              onClick={() => setScope('upcoming')}
              className={cn(
                'rounded-lg px-4 py-1.5 text-xs font-bold transition-all',
                scope === 'upcoming'
                  ? 'bg-[#EAF3FF] text-[#172C83]'
                  : 'text-[#5F6F86] hover:text-[#172B4D]',
              )}
              data-testid="tab-tokens-upcoming"
            >
              Upcoming & Active
            </button>
            <button
              type="button"
              onClick={() => setScope('past')}
              className={cn(
                'rounded-lg px-4 py-1.5 text-xs font-bold transition-all',
                scope === 'past'
                  ? 'bg-[#EAF3FF] text-[#172C83]'
                  : 'text-[#5F6F86] hover:text-[#172B4D]',
              )}
              data-testid="tab-tokens-past"
            >
              Past & Cancelled
            </button>
          </div>
          <span className="text-xs font-semibold text-[#718096]">
            {bookings.length} {bookings.length === 1 ? 'token' : 'tokens'}
          </span>
        </div>

        {error && (
          <div className="rounded-xl border border-rose-200 bg-rose-50 px-4 py-3 text-xs font-semibold text-rose-700">
            {error}
          </div>
        )}

        {loading ? (
          <div className="flex flex-col items-center justify-center rounded-2xl border border-[#E6ECF7] bg-white py-16 text-sm text-[#718096]">
            <Loader2 className="mb-3 h-7 w-7 animate-spin text-[#087DE5]" />
            Loading your queue tokens...
          </div>
        ) : bookings.length === 0 ? (
          <div
            className="rounded-2xl border border-[#E6ECF7] bg-white p-10 text-center"
            data-testid="empty-tokens-state"
          >
            <Ticket className="mx-auto h-10 w-10 text-[#9AA8C2]" />
            <h2 className="mt-3 text-base font-bold text-[#172B4D]">
              {scope === 'upcoming' ? 'No upcoming tokens yet' : 'No past tokens found'}
            </h2>
            <p className="mt-1 text-xs text-[#718096]">
              {scope === 'upcoming'
                ? 'Scan a clinic or doctor QR code, or browse clinics to book your next consultation slot.'
                : 'Completed and cancelled tokens will appear here for your reference.'}
            </p>
            {scope === 'upcoming' && (
              <Link href="/guest-booking" className="mt-5 inline-block">
                <Button className="rounded-xl bg-gradient-to-r from-[#087DE5] to-[#12BFD0] text-xs font-semibold text-white">
                  <CalendarPlus className="mr-1.5 h-4 w-4" />
                  Browse Clinics & Book Token
                </Button>
              </Link>
            )}
          </div>
        ) : (
          <div className="space-y-4">
            {bookings.map((b) => {
              const badge = STATUS_BADGE[b.status] || STATUS_BADGE.booked;
              return (
                <article
                  key={b.id}
                  className="overflow-hidden rounded-2xl border border-[#E6ECF7] bg-white p-5 shadow-sm"
                  data-testid={`patient-token-card-${b.id}`}
                >
                  <div className="flex flex-wrap items-start justify-between gap-4">
                    <div className="flex items-start gap-3.5">
                      <div className="flex h-14 w-16 shrink-0 flex-col items-center justify-center rounded-xl bg-gradient-to-br from-[#172C83] to-[#087DE5] text-white shadow-sm">
                        <span className="text-[9px] font-bold uppercase tracking-wider text-white/80">
                          Token
                        </span>
                        <span className="font-mono text-lg font-black">{b.tokenCode}</span>
                      </div>
                      <div>
                        <div className="flex flex-wrap items-center gap-2">
                          <h3 className="text-base font-extrabold text-[#172B4D]">
                            {b.doctor?.fullName || 'Doctor'}
                          </h3>
                          <span
                            className={cn(
                              'inline-flex items-center rounded-full border px-2.5 py-0.5 text-[11px] font-bold',
                              badge.className,
                            )}
                          >
                            {badge.label}
                          </span>
                          {b.isToday && b.isUpcoming && (
                            <span className="inline-flex items-center gap-1 rounded-full bg-teal-50 px-2 py-0.5 text-[10.5px] font-bold text-teal-700">
                              <span className="h-1.5 w-1.5 rounded-full bg-teal-500" />
                              Today
                            </span>
                          )}
                        </div>
                        <p className="text-xs font-semibold text-[#315CEB]">
                          {b.doctor?.specialization}
                        </p>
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

                    <div className="flex flex-wrap items-center gap-2">
                      {b.isUpcoming && b.patientsAhead !== null && (
                        <div className="rounded-xl border border-[#CDE7EE] bg-[#EFFBFC] px-3 py-1.5 text-right">
                          <div className="text-[10px] font-bold uppercase tracking-wider text-[#0A7D8C]">
                            Live Queue
                          </div>
                          <div className="text-xs font-extrabold text-[#103948]">
                            {b.patientsAhead === 0
                              ? 'Next in queue'
                              : `${b.patientsAhead} ahead`}
                            {b.currentlyServingToken ? ` · Now ${b.currentlyServingToken}` : ''}
                          </div>
                        </div>
                      )}
                    </div>
                  </div>

                  {/* Queue session status notice when paused, stopped, or ended */}
                  {b.queueStatus && b.queueStatus !== 'active' && (
                    <div
                      className={cn(
                        'mt-3.5 flex items-start gap-2.5 rounded-xl border px-3.5 py-2.5 text-xs',
                        b.queueStatus === 'paused'
                          ? 'border-amber-200 bg-amber-50 text-amber-900'
                          : 'border-rose-200 bg-rose-50 text-rose-900',
                      )}
                      data-testid={`patient-token-queue-status-${b.id}`}
                    >
                      <AlertCircle className="mt-0.5 h-4 w-4 shrink-0" />
                      <div>
                        <div className="font-bold">
                          Queue{' '}
                          {b.queueStatus === 'paused'
                            ? 'Temporarily Paused'
                            : b.queueStatus === 'stopped'
                              ? 'Stopped by Clinic'
                              : 'Ended for this Slot'}
                        </div>
                        {b.queueStatusReason && (
                          <div className="mt-0.5 text-[11.5px] opacity-90">
                            {b.queueStatusReason}
                          </div>
                        )}
                      </div>
                    </div>
                  )}

                  {b.cancelReason && b.status === 'cancelled' && (
                    <div className="mt-3 rounded-xl border border-rose-200 bg-rose-50/70 px-3.5 py-2 text-xs text-rose-800">
                      <span className="font-bold">Cancellation note:</span> {b.cancelReason}
                    </div>
                  )}

                  {/* Timing bar */}
                  <div className="mt-4 grid gap-2.5 rounded-xl bg-[#F8FAFE] p-3.5 text-xs sm:grid-cols-3">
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
                    </div>

                    <div>
                      <div className="flex items-center gap-1 text-[10.5px] font-bold uppercase tracking-wider text-[#718096]">
                        <Clock className="h-3 w-3 text-[#087DE5]" />
                        Tentative Consultation
                      </div>
                      <div className="mt-0.5 text-sm font-extrabold text-[#172C83]">
                        {b.tentativeTimeDisplay}
                      </div>
                      <div className="text-[11px] text-[#5F6F86]">
                        Position #{b.queuePosition} in slot
                      </div>
                    </div>

                    <div>
                      <div className="flex items-center gap-1 text-[10.5px] font-bold uppercase tracking-wider text-amber-800">
                        <AlertCircle className="h-3 w-3 text-amber-600" />
                        Recommended Arrival
                      </div>
                      <div className="mt-0.5 text-sm font-extrabold text-amber-900">
                        {b.recommendedArrivalTimeDisplay}
                      </div>
                      <div className="text-[11px] text-amber-800/80">
                        Arrive 10 mins early
                      </div>
                    </div>
                  </div>

                  {/* Footer actions */}
                  <div className="mt-3.5 flex flex-wrap items-center justify-between gap-2 border-t border-[#F1F5FB] pt-3">
                    <div className="flex items-center gap-2 text-[11px] text-[#718096]">
                      <Stethoscope className="h-3.5 w-3.5 text-[#315CEB]" />
                      <span>Booked for {b.patientName}</span>
                    </div>
                    <div className="flex items-center gap-2">
                      {b.clinic?.slug && b.doctor?.id && (
                        <Link
                          href={`/c/${b.clinic.slug}/doctors/${b.doctor.id}${
                            b.branch?.id ? `?branch=${b.branch.id}` : ''
                          }`}
                          className="text-xs font-semibold text-[#315CEB] hover:text-[#172C83]"
                        >
                          Doctor Schedule →
                        </Link>
                      )}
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
                          Cancel Token
                        </Button>
                      )}
                    </div>
                  </div>
                </article>
              );
            })}
          </div>
        )}
      </main>
    </div>
  );
}
