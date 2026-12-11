import { Link } from 'wouter';
import {
  Building2,
  Stethoscope,
  Headset,
  CalendarPlus,
  UserRound,
  ShieldCheck,
  ArrowRight,
  ArrowLeft,
  Globe,
} from 'lucide-react';
import { DigiQLogo } from '@/components/brand-logo';

const BG_SRC = `${import.meta.env.BASE_URL}login-bg.jpg`;

const PORTAL_ACTIONS = [
  {
    href: '/register-clinic',
    title: 'Register Clinic',
    description: 'Onboard your clinic or multi-doctor practice onto the DigiQ queue platform.',
    icon: Building2,
    badge: 'New Clinic',
    accent: 'from-[#172C83] to-[#315CEB]',
    testId: 'button-portal-register-clinic',
  },
  {
    href: '/clinic-login',
    title: 'Clinic Login',
    description: 'Sign in as a clinic administrator to manage doctors, schedules, rooms, and queues.',
    icon: Building2,
    badge: 'Clinic Admin',
    accent: 'from-[#315CEB] to-[#087DE5]',
    testId: 'button-portal-clinic-login',
  },
  {
    href: '/frontdesk-login',
    title: 'Front Desk Login',
    description: 'Sign in with your reception username and password to run assigned doctors’ live OPD queues.',
    icon: Headset,
    badge: 'Front Desk',
    accent: 'from-[#0284C7] to-[#0EA5E9]',
    testId: 'button-portal-frontdesk-login',
  },
  {
    href: '/doctor-login',
    title: 'Doctor Login',
    description: 'Sign in with your mobile number and password to manage OPD queues, slots, and patients across clinics.',
    icon: Stethoscope,
    badge: 'Doctors',
    accent: 'from-[#1D4ED8] to-[#0284C7]',
    testId: 'button-portal-doctor-login',
  },
  {
    href: '/guest-booking',
    title: 'Patient Guest Booking',
    description: 'Book an appointment or join a live clinic queue instantly without an account.',
    icon: CalendarPlus,
    badge: 'No Account Needed',
    accent: 'from-[#087DE5] to-[#12BFD0]',
    testId: 'button-portal-guest-booking',
  },
  {
    href: '/patient-login',
    title: 'Patient Login',
    description: 'Access your bookings, live token status, and consultation history.',
    icon: UserRound,
    badge: 'Patients',
    accent: 'from-[#0E93B8] to-[#12BFD0]',
    testId: 'button-portal-patient-login',
  },
  {
    href: '/admin',
    title: 'Admin Login',
    description: 'Super Admin control plane for security, sessions, communications, and audits.',
    icon: ShieldCheck,
    badge: 'Super Admin',
    accent: 'from-[#10235D] to-[#172C83]',
    testId: 'button-portal-admin-login',
  },
] as const;

export default function PortalHomePage() {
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

      <div className="relative z-10 mx-auto flex min-h-[100dvh] w-full max-w-5xl flex-col items-center justify-center px-4 py-10 sm:px-6 md:px-10">
        <div className="mb-4 flex w-full items-center justify-between">
          <Link
            href="/"
            data-testid="link-back-website"
            className="inline-flex items-center gap-2 rounded-full border border-white/25 bg-white/12 px-4 py-1.5 text-[12.5px] font-semibold text-white backdrop-blur-md transition-all hover:bg-white/22"
          >
            <ArrowLeft className="h-3.5 w-3.5" />
            <Globe className="h-3.5 w-3.5 text-[#5CE1EE]" />
            Back to DigiQ Website
          </Link>
        </div>
        <div className="rise w-full rounded-3xl border border-white/35 bg-white/[0.95] p-6 shadow-[0_28px_70px_-18px_rgba(7,18,56,0.55)] backdrop-blur-md sm:p-10">
          {/* Header with official DigiQ Logo */}
          <div className="flex flex-col items-center text-center">
            <DigiQLogo imgClassName="h-20 sm:h-24" />
            <div className="mt-5 h-px w-full max-w-md bg-gradient-to-r from-transparent via-[#DCE6F7] to-transparent" />
            <h1 className="mt-5 text-2xl font-extrabold tracking-tight text-[#172B4D] sm:text-3xl">
              Welcome to DigiQ Portal
            </h1>
            <p className="mt-1.5 max-w-lg text-[14px] text-[#718096]">
              Choose how you would like to continue — register a clinic, book as a guest, or sign in to your portal.
            </p>
          </div>

          {/* 5 Portal Action Buttons */}
          <div className="mt-8 grid gap-3.5 sm:grid-cols-2 lg:grid-cols-3">
            {PORTAL_ACTIONS.map((item) => {
              const Icon = item.icon;
              return (
                <Link
                  key={item.href}
                  href={item.href}
                  data-testid={item.testId}
                  className="group relative flex flex-col justify-between rounded-2xl border border-[#DCE6F7] bg-[#F8FAFE]/90 p-5 transition-all duration-200 hover:-translate-y-0.5 hover:border-[#315CEB]/45 hover:bg-white hover:shadow-[0_14px_30px_-14px_rgba(23,44,131,0.28)]"
                >
                  <div>
                    <div className="mb-3.5 flex items-center justify-between gap-2">
                      <span
                        className={`grid h-11 w-11 place-items-center rounded-xl bg-gradient-to-br ${item.accent} text-white shadow-sm`}
                      >
                        <Icon className="h-5 w-5" />
                      </span>
                      <span className="rounded-full border border-[#DCE6F7] bg-white px-2.5 py-0.5 text-[10px] font-bold uppercase tracking-wider text-[#4A5975]">
                        {item.badge}
                      </span>
                    </div>
                    <h2 className="text-[16px] font-bold text-[#172B4D] group-hover:text-[#172C83]">
                      {item.title}
                    </h2>
                    <p className="mt-1 text-[12.5px] leading-relaxed text-[#718096]">
                      {item.description}
                    </p>
                  </div>
                  <div className="mt-4 flex items-center text-[12.5px] font-semibold text-[#315CEB] group-hover:text-[#172C83]">
                    Continue
                    <ArrowRight className="ml-1.5 h-3.5 w-3.5 transition-transform group-hover:translate-x-1" />
                  </div>
                </Link>
              );
            })}
          </div>
        </div>

        <p className="mt-6 text-center text-[11px] font-medium text-white/75">
          DigiQ Healthcare Operations Platform · Know. Plan. Arrive. Consult.
        </p>
      </div>
    </div>
  );
}
