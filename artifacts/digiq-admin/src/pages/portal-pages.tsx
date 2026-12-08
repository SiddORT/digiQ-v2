import { useEffect, useState, type FormEvent, type ReactNode } from 'react';
import { Link, useLocation } from 'wouter';
import {
  Activity,
  ArrowLeft,
  ArrowRight,
  Ban,
  Building2,
  CalendarPlus,
  CheckCircle2,
  Clock,
  Eye,
  EyeOff,
  Loader2,
  Lock,
  QrCode,
  ShieldAlert,
  Stethoscope,
  Ticket,
  UserRound,
} from 'lucide-react';
import { DigiQLogo } from '@/components/brand-logo';
import { PortalSplitLayout } from '@/components/portal-split-layout';
import { Input } from '@/components/ui/input';
import { Label } from '@/components/ui/label';
import { Button } from '@/components/ui/button';
import { Checkbox } from '@/components/ui/checkbox';
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { fmtDateTime } from '@/lib/auth';
import {
  CLINIC_ME_QUERY_KEY,
  ClinicAuthApiError,
  fetchCurrentClinic,
  loginClinic,
} from '@/lib/clinic-auth';

const BG_SRC = `${import.meta.env.BASE_URL}login-bg.jpg`;
const CLINIC_BG_SRC = `${import.meta.env.BASE_URL}clinic-login-bg.jpg`;
const PATIENT_BG_SRC = `${import.meta.env.BASE_URL}patient-login-bg.jpg`;

function PortalCardLayout({
  badge,
  title,
  subtitle,
  children,
  footer,
}: {
  badge: string;
  title: string;
  subtitle: string;
  children: ReactNode;
  footer?: ReactNode;
}) {
  return (
    <div className="relative min-h-[100dvh] w-full overflow-x-hidden bg-[#10235D]">
      <img
        src={BG_SRC}
        alt=""
        aria-hidden="true"
        className="pointer-events-none fixed inset-0 h-full w-full object-cover object-center select-none"
      />
      <div
        aria-hidden="true"
        className="pointer-events-none fixed inset-0 bg-gradient-to-br from-[#0B1B4D]/90 via-[#172C83]/78 to-[#0B2347]/88"
      />
      <div aria-hidden="true" className="grid-lines pointer-events-none fixed inset-0 opacity-55" />

      <div className="relative z-10 mx-auto flex min-h-[100dvh] w-full max-w-lg flex-col items-center justify-center px-4 py-8 sm:px-6">
        <div className="mb-4 w-full">
          <Link
            href="/"
            className="inline-flex items-center gap-1.5 rounded-full border border-white/20 bg-white/10 px-3.5 py-1.5 text-[12px] font-semibold text-white/90 backdrop-blur-md transition-colors hover:bg-white/20"
            data-testid="link-back-portals"
          >
            <ArrowLeft className="h-3.5 w-3.5" />
            All portals
          </Link>
        </div>

        <div className="rise w-full rounded-2xl border border-white/40 bg-white/[0.95] p-6 shadow-[0_24px_60px_-15px_rgba(7,18,56,0.55)] backdrop-blur-md sm:p-8">
          <div className="mb-6 flex flex-col items-center text-center">
            <DigiQLogo imgClassName="h-20 sm:h-22" />
            <div className="mt-4 h-px w-full bg-gradient-to-r from-transparent via-[#DCE6F7] to-transparent" />
            <span className="mt-4 rounded-full bg-[#EAF3FF] px-3 py-0.5 text-[10px] font-bold uppercase tracking-[0.14em] text-[#172C83]">
              {badge}
            </span>
            <h1 className="mt-2.5 text-xl font-extrabold tracking-tight text-[#172B4D]">{title}</h1>
            <p className="mt-1 text-[13px] text-[#718096]">{subtitle}</p>
          </div>

          {children}

          {footer && <div className="mt-6 border-t border-[#E6ECF7] pt-4 text-center text-[12px] text-[#718096]">{footer}</div>}
        </div>

        <p className="mt-5 text-center text-[11px] font-medium text-white/75">
          DigiQ Healthcare Operations Platform · Know. Plan. Arrive. Consult.
        </p>
      </div>
    </div>
  );
}

export function PatientLoginPage() {
  const [identifier, setIdentifier] = useState('');
  const [password, setPassword] = useState('');
  const [show, setShow] = useState(false);
  const [submitted, setSubmitted] = useState(false);

  const onSubmit = (e: FormEvent) => {
    e.preventDefault();
    setSubmitted(true);
  };

  return (
    <PortalSplitLayout
      orientation="photo-left"
      theme="teal"
      imageSrc={PATIENT_BG_SRC}
      imageAlt="Sunlit patient lounge at a modern clinic"
      imageClassName="object-[34%_center]"
      badge="Patient Portal"
      badgeIcon={<Ticket className="h-3 w-3" />}
      title="Patient Sign In"
      subtitle="Sign in with your mobile number or email to view appointments and live queue tokens."
      mobileHeroBadge={
        <div className="inline-flex items-center gap-2 rounded-full border border-white/30 bg-[#063647]/55 px-3 py-1.5 text-[11px] font-semibold text-white backdrop-blur-md">
          <span className="live-dot h-2 w-2 rounded-full bg-[#2DD4BF]" />
          <span>Token A-14</span>
          <span className="text-white/75">· ~8m wait</span>
        </div>
      }
      photoHighlight={
        <div className="max-w-md space-y-4">
          <div className="inline-flex items-center gap-3.5 rounded-2xl border border-white/35 bg-white/95 px-4 py-3 text-[#172B4D] shadow-[0_18px_40px_-14px_rgba(6,54,71,0.55)] backdrop-blur-md">
            <div className="flex h-11 w-11 shrink-0 items-center justify-center rounded-xl bg-gradient-to-br from-[#087DE5] to-[#12BFD0] font-mono text-[15px] font-bold text-white shadow-xs">
              A-14
            </div>
            <div className="min-w-0">
              <div className="flex items-center gap-1.5 text-[10.5px] font-bold uppercase tracking-[0.12em] text-[#0A7D8C]">
                <span className="live-dot h-2 w-2 rounded-full bg-[#10B981]" />
                Live Queue Token
              </div>
              <div className="mt-0.5 text-[13.5px] font-bold text-[#172B4D]">
                Est. wait ~8 min · 2 patients ahead
              </div>
              <div className="text-[11.5px] text-[#5F6F86]">
                Arrive right on time — skip crowded waiting rooms
              </div>
            </div>
          </div>

          <p className="text-[22px] font-bold leading-snug tracking-tight text-white drop-shadow-xs">
            Care that respects your time.
          </p>
        </div>
      }
      footer={
        <div className="space-y-3">
          <p className="text-center text-[11px] font-bold uppercase tracking-[0.12em] text-[#6B7E96] lg:text-left">
            Prefer not to sign in?
          </p>
          <Link
            href="/guest-booking"
            data-testid="link-patient-guest-booking"
            className="group flex items-center justify-between gap-3 rounded-xl border border-[#BFEAEF] bg-[#EFFBFC] px-4 py-3 text-left transition-all hover:border-[#12BFD0] hover:bg-[#E4F8FA] hover:shadow-xs"
          >
            <div className="flex items-center gap-3">
              <div className="grid h-9 w-9 shrink-0 place-items-center rounded-lg bg-white text-[#0A7D8C] shadow-xs ring-1 ring-[#CBEFF3]">
                <CalendarPlus className="h-4 w-4" />
              </div>
              <div>
                <div className="text-[13.5px] font-bold text-[#103948]">
                  Continue with Patient Guest Booking
                </div>
                <div className="text-[11.5px] text-[#4E6E78]">
                  Request a consultation token in seconds — no account needed
                </div>
              </div>
            </div>
            <ArrowRight className="h-4 w-4 shrink-0 text-[#0A7D8C] transition-transform group-hover:translate-x-0.5" />
          </Link>
        </div>
      }
    >
      {submitted ? (
        <div className="rounded-xl border border-emerald-200 bg-emerald-50 p-4 text-sm text-emerald-800" data-testid="status-patient-login">
          <div className="flex items-start gap-2.5">
            <CheckCircle2 className="mt-0.5 h-4 w-4 shrink-0" />
            <div>
              <div className="font-semibold">Patient authentication request received</div>
              <p className="mt-1 text-xs opacity-90">
                Patient sign-in backend integration is scheduled for the next module phase.
              </p>
            </div>
          </div>
          <Button variant="outline" size="sm" onClick={() => setSubmitted(false)} className="mt-3 rounded-lg">
            Back to form
          </Button>
        </div>
      ) : (
        <form onSubmit={onSubmit} className="space-y-4">
          <div className="space-y-1.5">
            <Label htmlFor="patient-id" className="text-[13px] font-semibold text-[#172B4D]">
              Mobile number or email
            </Label>
            <div className="relative">
              <UserRound className="pointer-events-none absolute left-3.5 top-1/2 h-4 w-4 -translate-y-1/2 text-[#6B8594]" />
              <Input
                id="patient-id"
                autoComplete="username"
                required
                value={identifier}
                onChange={(e) => setIdentifier(e.target.value)}
                placeholder="+91 98765 43210 or you@example.com"
                className="h-11 rounded-xl border-[#CFE4EA] bg-white pl-10 focus-visible:ring-[#12BFD0]"
                data-testid="input-patient-identifier"
              />
            </div>
          </div>

          <div className="space-y-1.5">
            <Label htmlFor="patient-pw" className="text-[13px] font-semibold text-[#172B4D]">
              Password or OTP
            </Label>
            <div className="relative">
              <Lock className="pointer-events-none absolute left-3.5 top-1/2 h-4 w-4 -translate-y-1/2 text-[#6B8594]" />
              <Input
                id="patient-pw"
                type={show ? 'text' : 'password'}
                autoComplete="current-password"
                required
                value={password}
                onChange={(e) => setPassword(e.target.value)}
                placeholder="Enter password or 6-digit OTP"
                className="h-11 rounded-xl border-[#CFE4EA] bg-white pl-10 pr-11 focus-visible:ring-[#12BFD0]"
                data-testid="input-patient-password"
              />
              <button
                type="button"
                onClick={() => setShow((s) => !s)}
                aria-label={show ? 'Hide password' : 'Show password'}
                className="absolute right-2 top-1/2 grid h-8 w-8 -translate-y-1/2 place-items-center rounded-lg text-[#6B8594] hover:bg-[#EDF9FA]"
              >
                {show ? <EyeOff className="h-4 w-4" /> : <Eye className="h-4 w-4" />}
              </button>
            </div>
          </div>

          <Button
            type="submit"
            className="group h-11 w-full rounded-xl bg-gradient-to-r from-[#087DE5] to-[#12BFD0] text-[14px] font-semibold text-white shadow-[0_10px_24px_-10px_rgba(8,125,229,0.65)] hover:opacity-95"
            data-testid="button-patient-login-submit"
          >
            Sign in as Patient
            <ArrowRight className="ml-1.5 h-4 w-4 transition-transform group-hover:translate-x-0.5" />
          </Button>
        </form>
      )}
    </PortalSplitLayout>
  );
}

type ClinicLoginBanner = {
  icon: typeof Ban;
  title: string;
  body: string;
  tone: 'rose' | 'amber';
};

function describeClinicLoginError(err: unknown): ClinicLoginBanner {
  if (err instanceof ClinicAuthApiError) {
    const code = (err.data.code || '').toUpperCase();
    const msg = err.data.error;
    if (err.status === 429 || code.includes('RATE')) {
      return {
        icon: Activity,
        tone: 'amber',
        title: 'Too many sign-in attempts',
        body: `${msg ?? 'Sign-in is temporarily rate limited.'}${
          err.data.retryAfterSeconds && !msg?.includes('retry in')
            ? ` Try again in ${err.data.retryAfterSeconds}s.`
            : ''
        }`,
      };
    }
    if (err.status === 423 || code.includes('LOCK')) {
      return {
        icon: Clock,
        tone: 'amber',
        title: 'Account temporarily locked',
        body: `${msg ?? 'Too many failed sign-in attempts.'}${
          err.data.lockedUntil ? ` Access resumes at ${fmtDateTime(err.data.lockedUntil)}.` : ''
        }`,
      };
    }
    if (err.status === 403 || code.includes('SUSPENDED') || code.includes('INACTIVE')) {
      return {
        icon: Ban,
        tone: 'rose',
        title: 'Clinic account unavailable',
        body: msg ?? 'This clinic account is not active. Please contact DigiQ support.',
      };
    }
    if (err.status === 401 || code.includes('INVALID')) {
      return {
        icon: ShieldAlert,
        tone: 'rose',
        title: 'Invalid credentials',
        body: msg ?? 'The mobile number, email, or password you entered is incorrect.',
      };
    }
    return {
      icon: ShieldAlert,
      tone: 'rose',
      title: 'Sign-in failed',
      body: msg || err.message || 'Unable to sign in right now. Please try again.',
    };
  }
  return {
    icon: ShieldAlert,
    tone: 'rose',
    title: 'Sign-in failed',
    body: err instanceof Error ? err.message : 'Something went wrong. Please try again.',
  };
}

export function ClinicLoginPage() {
  const [, setLocation] = useLocation();
  const qc = useQueryClient();
  const [identifier, setIdentifier] = useState('');
  const [password, setPassword] = useState('');
  const [show, setShow] = useState(false);
  const [rememberMe, setRememberMe] = useState(true);

  const currentClinic = useQuery({
    queryKey: CLINIC_ME_QUERY_KEY,
    queryFn: fetchCurrentClinic,
    retry: false,
  });

  useEffect(() => {
    if (currentClinic.data) {
      setLocation('/clinic-portal');
    }
  }, [currentClinic.data, setLocation]);

  const loginMutation = useMutation({
    mutationFn: loginClinic,
    onSuccess: async () => {
      setPassword('');
      await qc.invalidateQueries({ queryKey: CLINIC_ME_QUERY_KEY });
      setLocation('/clinic-portal');
    },
  });

  const onSubmit = (e: FormEvent) => {
    e.preventDefault();
    if (!identifier.trim() || !password) return;
    loginMutation.mutate({
      identifier: identifier.trim(),
      password,
      rememberMe,
    });
  };

  const banner = loginMutation.isError ? describeClinicLoginError(loginMutation.error) : null;
  const BannerIcon = banner?.icon;

  return (
    <PortalSplitLayout
      orientation="form-left"
      theme="royal"
      imageSrc={CLINIC_BG_SRC}
      imageAlt="Modern clinic reception and doctor workspace"
      imageClassName="object-[62%_25%] lg:object-[62%_center]"
      badge="Clinic & Doctor Portal"
      badgeIcon={<Stethoscope className="h-3 w-3" />}
      title="Clinic Sign In"
      subtitle="Sign in with your registered mobile number or email to manage doctors, branches, and your clinic QR code."
      mobileHeroBadge={
        <div className="inline-flex items-center gap-1.5 rounded-full border border-white/25 bg-[#0B1B4D]/55 px-3 py-1.5 text-[11px] font-semibold text-white backdrop-blur-md">
          <span className="h-1.5 w-1.5 rounded-full bg-[#38BDF8]" />
          <span>QR Desk · Roster · Branches</span>
        </div>
      }
      photoHighlight={
        <div className="space-y-4">
          <div className="space-y-1.5">
            <div className="inline-flex items-center gap-2 text-[11px] font-bold uppercase tracking-[0.14em] text-[#93C5FD]">
              <span className="h-2 w-2 rounded-full bg-[#38BDF8]" />
              Clinic Operations Suite
            </div>
            <p className="max-w-md text-[22px] font-bold leading-snug tracking-tight text-white">
              Built for modern front desks, doctors, and multi-branch teams.
            </p>
          </div>

          <div className="grid grid-cols-3 gap-2.5 rounded-2xl border border-white/15 bg-[#0A1847]/72 p-2.5 shadow-[0_16px_40px_-12px_rgba(7,18,56,0.65)] backdrop-blur-md">
            <div className="rounded-xl bg-white/[0.08] px-3 py-2.5">
              <div className="flex items-center gap-1.5 text-[11.5px] font-bold text-white">
                <QrCode className="h-3.5 w-3.5 shrink-0 text-[#60A5FA]" />
                <span>QR Desk</span>
              </div>
              <p className="mt-0.5 text-[11px] leading-snug text-white/75">
                Instant walk-in check-in
              </p>
            </div>
            <div className="rounded-xl bg-white/[0.08] px-3 py-2.5">
              <div className="flex items-center gap-1.5 text-[11.5px] font-bold text-white">
                <Stethoscope className="h-3.5 w-3.5 shrink-0 text-[#60A5FA]" />
                <span>Doctor Roster</span>
              </div>
              <p className="mt-0.5 text-[11px] leading-snug text-white/75">
                Live OPD &amp; slot sync
              </p>
            </div>
            <div className="rounded-xl bg-white/[0.08] px-3 py-2.5">
              <div className="flex items-center gap-1.5 text-[11.5px] font-bold text-white">
                <Building2 className="h-3.5 w-3.5 shrink-0 text-[#60A5FA]" />
                <span>Multi-Branch</span>
              </div>
              <p className="mt-0.5 text-[11px] leading-snug text-white/75">
                Unified group control
              </p>
            </div>
          </div>
        </div>
      }
      footer={
        <div className="text-center lg:text-left">
          New to DigiQ?{' '}
          <Link href="/register-clinic" className="font-semibold text-[#315CEB] hover:text-[#172C83]">
            Register your clinic
          </Link>
        </div>
      }
    >
      {banner && BannerIcon && (
        <div
          role="alert"
          data-testid="banner-clinic-login-error"
          className={`mb-5 flex gap-3 rounded-xl border p-3.5 text-sm ${
            banner.tone === 'rose'
              ? 'border-rose-200 bg-rose-50 text-rose-800'
              : 'border-amber-200 bg-amber-50 text-amber-800'
          }`}
        >
          <BannerIcon className="mt-0.5 h-4 w-4 shrink-0" />
          <div className="min-w-0">
            <div className="font-semibold">{banner.title}</div>
            <p className="mt-0.5 text-xs leading-relaxed opacity-90">{banner.body}</p>
          </div>
        </div>
      )}

      <form onSubmit={onSubmit} className="space-y-4">
        <div className="space-y-1.5">
          <Label htmlFor="clinic-identifier" className="text-[13px] font-semibold text-[#172B4D]">
            Mobile number or email
          </Label>
          <div className="relative">
            <UserRound className="pointer-events-none absolute left-3.5 top-1/2 h-4 w-4 -translate-y-1/2 text-[#718096]" />
            <Input
              id="clinic-identifier"
              type="text"
              autoComplete="username"
              required
              value={identifier}
              onChange={(e) => {
                setIdentifier(e.target.value);
                if (loginMutation.isError) loginMutation.reset();
              }}
              placeholder="+91 98765 43210 or desk@yourclinic.in"
              className="h-11 rounded-xl border-[#D8E2F2] bg-white pl-10"
              data-testid="input-clinic-identifier"
            />
          </div>
        </div>

        <div className="space-y-1.5">
          <Label htmlFor="clinic-pw" className="text-[13px] font-semibold text-[#172B4D]">
            Password
          </Label>
          <div className="relative">
            <Lock className="pointer-events-none absolute left-3.5 top-1/2 h-4 w-4 -translate-y-1/2 text-[#718096]" />
            <Input
              id="clinic-pw"
              type={show ? 'text' : 'password'}
              autoComplete="current-password"
              required
              value={password}
              onChange={(e) => {
                setPassword(e.target.value);
                if (loginMutation.isError) loginMutation.reset();
              }}
              placeholder="Enter your clinic password"
              className="h-11 rounded-xl border-[#D8E2F2] bg-white pl-10 pr-11"
              data-testid="input-clinic-password"
            />
            <button
              type="button"
              onClick={() => setShow((s) => !s)}
              aria-label={show ? 'Hide password' : 'Show password'}
              className="absolute right-2 top-1/2 grid h-8 w-8 -translate-y-1/2 place-items-center rounded-lg text-[#718096] hover:bg-[#F4F7FC]"
            >
              {show ? <EyeOff className="h-4 w-4" /> : <Eye className="h-4 w-4" />}
            </button>
          </div>
        </div>

        <div className="flex items-center gap-2 pt-0.5">
          <Checkbox
            id="clinic-remember"
            checked={rememberMe}
            onCheckedChange={(v) => setRememberMe(Boolean(v))}
            data-testid="checkbox-clinic-remember"
          />
          <Label
            htmlFor="clinic-remember"
            className="cursor-pointer text-[12px] font-medium text-[#4A5568]"
          >
            Keep this clinic signed in on this device
          </Label>
        </div>

        <Button
          type="submit"
          disabled={loginMutation.isPending}
          className="group h-11 w-full rounded-xl bg-gradient-to-r from-[#172C83] via-[#315CEB] to-[#087DE5] text-[14px] font-semibold text-white shadow-[0_10px_24px_-10px_rgba(49,92,235,0.7)] hover:opacity-95"
          data-testid="button-clinic-login-submit"
        >
          {loginMutation.isPending ? (
            <>
              <Loader2 className="mr-2 h-4 w-4 animate-spin" />
              Signing in…
            </>
          ) : (
            <>
              <Stethoscope className="mr-1.5 h-4 w-4" />
              Sign in to Clinic Portal
              <ArrowRight className="ml-1.5 h-4 w-4 transition-transform group-hover:translate-x-0.5" />
            </>
          )}
        </Button>
      </form>
    </PortalSplitLayout>
  );
}

export { RegisterClinicPage } from './register-clinic';

export function GuestBookingPage() {
  const [patientName, setPatientName] = useState('');
  const [phone, setPhone] = useState('');
  const [clinicQuery, setClinicQuery] = useState('');
  const [date, setDate] = useState('');
  const [submitted, setSubmitted] = useState(false);

  const onSubmit = (e: FormEvent) => {
    e.preventDefault();
    setSubmitted(true);
  };

  return (
    <PortalCardLayout
      badge="Express Booking"
      title="Patient Guest Booking"
      subtitle="Book a consultation token quickly without creating an account."
      footer={
        <span>
          Have a patient account?{' '}
          <Link href="/patient-login" className="font-semibold text-[#315CEB] hover:text-[#172C83]">
            Sign in as Patient
          </Link>
        </span>
      }
    >
      {submitted ? (
        <div className="rounded-xl border border-emerald-200 bg-emerald-50 p-4 text-sm text-emerald-800" data-testid="status-guest-booking">
          <div className="flex items-start gap-2.5">
            <CheckCircle2 className="mt-0.5 h-4 w-4 shrink-0" />
            <div>
              <div className="font-semibold">Guest booking request received</div>
              <p className="mt-1 text-xs opacity-90">
                We received your request for {patientName || 'Guest'} ({phone}). SMS / WhatsApp confirmation will be enabled once live clinics are connected.
              </p>
            </div>
          </div>
          <Button variant="outline" size="sm" onClick={() => setSubmitted(false)} className="mt-3 rounded-lg">
            Book another visit
          </Button>
        </div>
      ) : (
        <form onSubmit={onSubmit} className="space-y-3.5">
          <div className="space-y-1.5">
            <Label htmlFor="guest-name" className="text-[13px] font-semibold text-[#172B4D]">
              Patient full name
            </Label>
            <Input
              id="guest-name"
              required
              value={patientName}
              onChange={(e) => setPatientName(e.target.value)}
              placeholder="Enter patient name"
              className="h-10 rounded-xl border-[#D8E2F2] bg-white"
              data-testid="input-guest-name"
            />
          </div>

          <div className="grid gap-3.5 sm:grid-cols-2">
            <div className="space-y-1.5">
              <Label htmlFor="guest-phone" className="text-[13px] font-semibold text-[#172B4D]">
                Mobile number
              </Label>
              <Input
                id="guest-phone"
                required
                value={phone}
                onChange={(e) => setPhone(e.target.value)}
                placeholder="+91 98765 43210"
                className="h-10 rounded-xl border-[#D8E2F2] bg-white"
                data-testid="input-guest-phone"
              />
            </div>

            <div className="space-y-1.5">
              <Label htmlFor="guest-date" className="text-[13px] font-semibold text-[#172B4D]">
                Preferred date
              </Label>
              <Input
                id="guest-date"
                type="date"
                required
                value={date}
                onChange={(e) => setDate(e.target.value)}
                className="h-10 rounded-xl border-[#D8E2F2] bg-white"
                data-testid="input-guest-date"
              />
            </div>
          </div>

          <div className="space-y-1.5">
            <Label htmlFor="guest-clinic" className="text-[13px] font-semibold text-[#172B4D]">
              Clinic or Doctor name
            </Label>
            <Input
              id="guest-clinic"
              required
              value={clinicQuery}
              onChange={(e) => setClinicQuery(e.target.value)}
              placeholder="Search clinic or doctor"
              className="h-10 rounded-xl border-[#D8E2F2] bg-white"
              data-testid="input-guest-clinic"
            />
          </div>

          <Button
            type="submit"
            className="group mt-1 h-11 w-full rounded-xl bg-gradient-to-r from-[#087DE5] to-[#12BFD0] text-[14px] font-semibold text-white hover:opacity-95"
            data-testid="button-guest-booking-submit"
          >
            <CalendarPlus className="mr-1.5 h-4 w-4" />
            Request Guest Booking
            <ArrowRight className="ml-1.5 h-4 w-4 transition-transform group-hover:translate-x-0.5" />
          </Button>
        </form>
      )}
    </PortalCardLayout>
  );
}
