import { useState, type FormEvent, type ReactNode } from 'react';
import { Link } from 'wouter';
import {
  ArrowLeft,
  ArrowRight,
  Building2,
  CalendarPlus,
  CheckCircle2,
  Eye,
  EyeOff,
  Lock,
  Mail,
  Phone,
  Stethoscope,
  UserRound,
} from 'lucide-react';
import { DigiQLogo } from '@/components/brand-logo';
import { Input } from '@/components/ui/input';
import { Label } from '@/components/ui/label';
import { Button } from '@/components/ui/button';

const BG_SRC = `${import.meta.env.BASE_URL}login-bg.jpg`;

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
    <PortalCardLayout
      badge="Patient Portal"
      title="Patient Sign In"
      subtitle="Sign in with your mobile number or email to view appointments and live queue tokens."
      footer={
        <span>
          Prefer not to sign in?{' '}
          <Link href="/guest-booking" className="font-semibold text-[#315CEB] hover:text-[#172C83]">
            Continue with Patient Guest Booking
          </Link>
        </span>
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
              <UserRound className="pointer-events-none absolute left-3.5 top-1/2 h-4 w-4 -translate-y-1/2 text-[#718096]" />
              <Input
                id="patient-id"
                required
                value={identifier}
                onChange={(e) => setIdentifier(e.target.value)}
                placeholder="+91 98765 43210 or you@example.com"
                className="h-11 rounded-xl border-[#D8E2F2] bg-white pl-10"
                data-testid="input-patient-identifier"
              />
            </div>
          </div>

          <div className="space-y-1.5">
            <Label htmlFor="patient-pw" className="text-[13px] font-semibold text-[#172B4D]">
              Password or OTP
            </Label>
            <div className="relative">
              <Lock className="pointer-events-none absolute left-3.5 top-1/2 h-4 w-4 -translate-y-1/2 text-[#718096]" />
              <Input
                id="patient-pw"
                type={show ? 'text' : 'password'}
                required
                value={password}
                onChange={(e) => setPassword(e.target.value)}
                placeholder="Enter password or 6-digit OTP"
                className="h-11 rounded-xl border-[#D8E2F2] bg-white pl-10 pr-11"
                data-testid="input-patient-password"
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
    </PortalCardLayout>
  );
}

export function ClinicLoginPage() {
  const [email, setEmail] = useState('');
  const [password, setPassword] = useState('');
  const [show, setShow] = useState(false);
  const [submitted, setSubmitted] = useState(false);

  const onSubmit = (e: FormEvent) => {
    e.preventDefault();
    setSubmitted(true);
  };

  return (
    <PortalCardLayout
      badge="Clinic & Doctor Portal"
      title="Clinic Sign In"
      subtitle="Sign in with your clinic staff or doctor credentials to manage queues and consultations."
      footer={
        <span>
          New to DigiQ?{' '}
          <Link href="/register-clinic" className="font-semibold text-[#315CEB] hover:text-[#172C83]">
            Register your clinic
          </Link>
        </span>
      }
    >
      {submitted ? (
        <div className="rounded-xl border border-emerald-200 bg-emerald-50 p-4 text-sm text-emerald-800" data-testid="status-clinic-login">
          <div className="flex items-start gap-2.5">
            <CheckCircle2 className="mt-0.5 h-4 w-4 shrink-0" />
            <div>
              <div className="font-semibold">Clinic sign-in request received</div>
              <p className="mt-1 text-xs opacity-90">
                Clinic portal authentication is ready to be connected in the Clinic Management phase.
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
            <Label htmlFor="clinic-email" className="text-[13px] font-semibold text-[#172B4D]">
              Clinic email address
            </Label>
            <div className="relative">
              <Mail className="pointer-events-none absolute left-3.5 top-1/2 h-4 w-4 -translate-y-1/2 text-[#718096]" />
              <Input
                id="clinic-email"
                type="email"
                required
                value={email}
                onChange={(e) => setEmail(e.target.value)}
                placeholder="desk@yourclinic.in"
                className="h-11 rounded-xl border-[#D8E2F2] bg-white pl-10"
                data-testid="input-clinic-email"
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
                required
                value={password}
                onChange={(e) => setPassword(e.target.value)}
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

          <Button
            type="submit"
            className="group h-11 w-full rounded-xl bg-gradient-to-r from-[#172C83] via-[#315CEB] to-[#087DE5] text-[14px] font-semibold text-white shadow-[0_10px_24px_-10px_rgba(49,92,235,0.7)] hover:opacity-95"
            data-testid="button-clinic-login-submit"
          >
            <Stethoscope className="mr-1.5 h-4 w-4" />
            Sign in to Clinic Portal
            <ArrowRight className="ml-1.5 h-4 w-4 transition-transform group-hover:translate-x-0.5" />
          </Button>
        </form>
      )}
    </PortalCardLayout>
  );
}

export function RegisterClinicPage() {
  const [clinicName, setClinicName] = useState('');
  const [contactName, setContactName] = useState('');
  const [email, setEmail] = useState('');
  const [phone, setPhone] = useState('');
  const [submitted, setSubmitted] = useState(false);

  const onSubmit = (e: FormEvent) => {
    e.preventDefault();
    setSubmitted(true);
  };

  return (
    <PortalCardLayout
      badge="Clinic Onboarding"
      title="Register Clinic"
      subtitle="Submit your clinic details to get started with DigiQ smart queue and appointment management."
      footer={
        <span>
          Already registered?{' '}
          <Link href="/clinic-login" className="font-semibold text-[#315CEB] hover:text-[#172C83]">
            Sign in to Clinic Portal
          </Link>
        </span>
      }
    >
      {submitted ? (
        <div className="rounded-xl border border-emerald-200 bg-emerald-50 p-4 text-sm text-emerald-800" data-testid="status-register-clinic">
          <div className="flex items-start gap-2.5">
            <CheckCircle2 className="mt-0.5 h-4 w-4 shrink-0" />
            <div>
              <div className="font-semibold">Clinic registration submitted</div>
              <p className="mt-1 text-xs opacity-90">
                Thank you, {contactName || 'Doctor'}. Your onboarding request for {clinicName || 'your clinic'} has been recorded.
              </p>
            </div>
          </div>
          <Button variant="outline" size="sm" onClick={() => setSubmitted(false)} className="mt-3 rounded-lg">
            Register another clinic
          </Button>
        </div>
      ) : (
        <form onSubmit={onSubmit} className="space-y-3.5">
          <div className="space-y-1.5">
            <Label htmlFor="reg-clinic" className="text-[13px] font-semibold text-[#172B4D]">
              Clinic / Hospital name
            </Label>
            <div className="relative">
              <Building2 className="pointer-events-none absolute left-3.5 top-1/2 h-4 w-4 -translate-y-1/2 text-[#718096]" />
              <Input
                id="reg-clinic"
                required
                value={clinicName}
                onChange={(e) => setClinicName(e.target.value)}
                placeholder="e.g. City Care Polyclinic"
                className="h-10 rounded-xl border-[#D8E2F2] bg-white pl-10"
                data-testid="input-reg-clinic-name"
              />
            </div>
          </div>

          <div className="space-y-1.5">
            <Label htmlFor="reg-contact" className="text-[13px] font-semibold text-[#172B4D]">
              Primary contact / Doctor name
            </Label>
            <div className="relative">
              <UserRound className="pointer-events-none absolute left-3.5 top-1/2 h-4 w-4 -translate-y-1/2 text-[#718096]" />
              <Input
                id="reg-contact"
                required
                value={contactName}
                onChange={(e) => setContactName(e.target.value)}
                placeholder="Dr. Ananya Sharma"
                className="h-10 rounded-xl border-[#D8E2F2] bg-white pl-10"
                data-testid="input-reg-contact-name"
              />
            </div>
          </div>

          <div className="grid gap-3.5 sm:grid-cols-2">
            <div className="space-y-1.5">
              <Label htmlFor="reg-phone" className="text-[13px] font-semibold text-[#172B4D]">
                Mobile number
              </Label>
              <div className="relative">
                <Phone className="pointer-events-none absolute left-3.5 top-1/2 h-4 w-4 -translate-y-1/2 text-[#718096]" />
                <Input
                  id="reg-phone"
                  required
                  value={phone}
                  onChange={(e) => setPhone(e.target.value)}
                  placeholder="+91 98765 43210"
                  className="h-10 rounded-xl border-[#D8E2F2] bg-white pl-10"
                  data-testid="input-reg-phone"
                />
              </div>
            </div>

            <div className="space-y-1.5">
              <Label htmlFor="reg-email" className="text-[13px] font-semibold text-[#172B4D]">
                Work email
              </Label>
              <div className="relative">
                <Mail className="pointer-events-none absolute left-3.5 top-1/2 h-4 w-4 -translate-y-1/2 text-[#718096]" />
                <Input
                  id="reg-email"
                  type="email"
                  required
                  value={email}
                  onChange={(e) => setEmail(e.target.value)}
                  placeholder="admin@clinic.in"
                  className="h-10 rounded-xl border-[#D8E2F2] bg-white pl-10"
                  data-testid="input-reg-email"
                />
              </div>
            </div>
          </div>

          <Button
            type="submit"
            className="group mt-1 h-11 w-full rounded-xl bg-gradient-to-r from-[#172C83] via-[#315CEB] to-[#087DE5] text-[14px] font-semibold text-white hover:opacity-95"
            data-testid="button-register-clinic-submit"
          >
            Submit Clinic Registration
            <ArrowRight className="ml-1.5 h-4 w-4 transition-transform group-hover:translate-x-0.5" />
          </Button>
        </form>
      )}
    </PortalCardLayout>
  );
}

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
