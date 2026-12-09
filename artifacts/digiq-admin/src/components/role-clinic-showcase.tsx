import { useRef, useState, type KeyboardEvent } from 'react';
import { Link } from 'wouter';
import { AnimatePresence, motion, useReducedMotion } from 'framer-motion';
import {
  Activity,
  ArrowRight,
  BarChart3,
  BellRing,
  Building2,
  CalendarClock,
  CheckCircle2,
  ClipboardList,
  Clock,
  Lock,
  MessageSquare,
  Pause,
  Play,
  QrCode,
  ShieldCheck,
  Smartphone,
  Stethoscope,
  UserCheck,
  Users,
} from 'lucide-react';

type RoleId = 'front-desk' | 'doctors' | 'patients' | 'owners';

interface RoleConfig {
  id: RoleId;
  label: string;
  shortLabel: string;
  eyebrow: string;
  headline: string;
  summary: string;
  highlights: string[];
  ctaLabel: string;
  ctaHref: '/register-clinic' | '/guest-booking';
  icon: typeof ClipboardList;
  accentGradient: string;
}

const ROLES: RoleConfig[] = [
  {
    id: 'front-desk',
    label: 'Front Desk',
    shortLabel: 'Front Desk',
    eyebrow: 'Reception & Live Queue Control',
    headline: 'Run calm, predictable OPD queues from one screen',
    summary:
      'Replace paper registers and repetitive wait-time questions with a live token board, instant check-in tracking, and one-click pause or call controls.',
    highlights: [
      'Live OPD token board with real-time check-in status',
      'Instant call-next, pause, and resume queue controls',
      'Smart late-arrival handling without disrupting the line',
      'Walk-in and QR bookings merged into one orderly queue',
    ],
    ctaLabel: 'Register Your Clinic',
    ctaHref: '/register-clinic',
    icon: ClipboardList,
    accentGradient: 'from-[#172C83] to-[#315CEB]',
  },
  {
    id: 'doctors',
    label: 'Doctors',
    shortLabel: 'Doctors',
    eyebrow: 'Dedicated Doctor Portal',
    headline: 'Focus on patients while DigiQ paces your cabin',
    summary:
      'Call the next patient in a single click, see who has checked in outside, and switch seamlessly between clinics or branches from one Doctor Portal.',
    highlights: [
      'One-click Next Token control right from your cabin',
      'See current patient token and checked-in waiting list',
      'Multi-clinic schedule switcher under a single doctor login',
      'Automatic queue pace updates so lobbies stay calm',
    ],
    ctaLabel: 'Register Your Clinic',
    ctaHref: '/register-clinic',
    icon: Stethoscope,
    accentGradient: 'from-[#315CEB] to-[#087DE5]',
  },
  {
    id: 'patients',
    label: 'Patients',
    shortLabel: 'Patients',
    eyebrow: 'QR Booking & Turn Alerts',
    headline: 'Book in seconds and arrive right on time',
    summary:
      'Patients scan a clinic or doctor QR poster, pick an available slot without downloading an app, and receive automated SMS or WhatsApp alerts before their turn.',
    highlights: [
      'Scan clinic or doctor QR posters — zero app download',
      'Choose open slots with tentative arrival time estimates',
      'Quick mobile OTP booking for guests and returning patients',
      'Automated SMS & WhatsApp alerts as your turn approaches',
    ],
    ctaLabel: 'Book as Patient',
    ctaHref: '/guest-booking',
    icon: QrCode,
    accentGradient: 'from-[#0B8E9B] to-[#12BFD0]',
  },
  {
    id: 'owners',
    label: 'Clinic Owners',
    shortLabel: 'Clinic Owners',
    eyebrow: 'Multi-Branch Visibility & Governance',
    headline: 'Oversee every branch with clarity and control',
    summary:
      'Track OPD throughput, peak hours, and wait-time trends across single clinics or multi-city hospital groups, backed by role-based access and full audit trails.',
    highlights: [
      'Unified multi-branch console with branch-scoped logins',
      'Live OPD throughput, peak hours, and wait-time insights',
      'Role-based permissions for owners, staff, and doctors',
      'Complete communication delivery logs and security audits',
    ],
    ctaLabel: 'Register Your Clinic',
    ctaHref: '/register-clinic',
    icon: Building2,
    accentGradient: 'from-[#10235D] to-[#315CEB]',
  },
];

const FRONT_DESK_QUEUE = [
  { code: 'T-014', name: 'Rohan Kulkarni', slot: '10:30 AM', status: 'Checked In' as const, cabin: 'Cabin 2' },
  { code: 'T-015', name: 'Meera Deshmukh', slot: '10:40 AM', status: 'Checked In' as const, cabin: 'Cabin 2' },
  { code: 'T-016', name: 'Vikram Nair', slot: '10:50 AM', status: 'En Route' as const, cabin: 'Cabin 2' },
  { code: 'T-017', name: 'Priya Joshi', slot: '11:00 AM', status: 'Booked' as const, cabin: 'Cabin 2' },
  { code: 'T-018', name: 'Aarav Patel', slot: '11:10 AM', status: 'Booked' as const, cabin: 'Cabin 2' },
];

const DOCTOR_CLINICS = [
  {
    id: 'main',
    clinic: 'CityCare Main',
    session: 'Morning OPD · 9:30 AM – 1:30 PM',
    cabin: 'Cabin 2',
    avgConsult: '8 min',
    completed: 13,
    waiting: 5,
    tokens: [
      { code: 'T-014', patient: 'Rohan Kulkarni', visit: 'Follow-up · 10:30 AM', next: 'Meera Deshmukh (T-015)' },
      { code: 'T-015', patient: 'Meera Deshmukh', visit: 'Consultation · 10:40 AM', next: 'Vikram Nair (T-016)' },
      { code: 'T-016', patient: 'Vikram Nair', visit: 'Report Review · 10:50 AM', next: 'Priya Joshi (T-017)' },
    ],
  },
  {
    id: 'east',
    clinic: 'CityCare East',
    session: 'Evening OPD · 4:30 PM – 8:00 PM',
    cabin: 'Cabin 4',
    avgConsult: '7 min',
    completed: 9,
    waiting: 4,
    tokens: [
      { code: 'E-009', patient: 'Sneha Rao', visit: 'Consultation · 5:15 PM', next: 'Kabir Verma (E-010)' },
      { code: 'E-010', patient: 'Kabir Verma', visit: 'Follow-up · 5:25 PM', next: 'Anjali Menon (E-011)' },
      { code: 'E-011', patient: 'Anjali Menon', visit: 'Consultation · 5:35 PM', next: 'Devansh Shah (E-012)' },
    ],
  },
];

const PATIENT_SLOTS = [
  { time: '10:45 AM', token: 'T-018', arriveBy: '10:40 AM', waitMins: 4, seatsLeft: 2 },
  { time: '11:00 AM', token: 'T-020', arriveBy: '10:55 AM', waitMins: 5, seatsLeft: 3 },
  { time: '11:15 AM', token: 'T-022', arriveBy: '11:10 AM', waitMins: 3, seatsLeft: 4 },
  { time: '11:30 AM', token: 'T-024', arriveBy: '11:25 AM', waitMins: 4, seatsLeft: 2 },
];

const OWNER_BRANCHES = [
  {
    id: 'all',
    label: 'All Branches',
    tokensServed: '184',
    avgWait: '9 min',
    activeDoctors: '12 / 12',
    bars: [
      { label: '9 AM', pct: 48, count: 22 },
      { label: '11 AM', pct: 92, count: 44 },
      { label: '1 PM', pct: 68, count: 31 },
      { label: '3 PM', pct: 54, count: 26 },
      { label: '5 PM', pct: 84, count: 39 },
      { label: '7 PM', pct: 46, count: 22 },
    ],
  },
  {
    id: 'main',
    label: 'Koramangala',
    tokensServed: '82',
    avgWait: '8 min',
    activeDoctors: '5 / 5',
    bars: [
      { label: '9 AM', pct: 55, count: 11 },
      { label: '11 AM', pct: 96, count: 21 },
      { label: '1 PM', pct: 72, count: 15 },
      { label: '3 PM', pct: 45, count: 9 },
      { label: '5 PM', pct: 78, count: 16 },
      { label: '7 PM', pct: 48, count: 10 },
    ],
  },
  {
    id: 'east',
    label: 'Indiranagar',
    tokensServed: '61',
    avgWait: '10 min',
    activeDoctors: '4 / 4',
    bars: [
      { label: '9 AM', pct: 40, count: 6 },
      { label: '11 AM', pct: 86, count: 14 },
      { label: '1 PM', pct: 64, count: 10 },
      { label: '3 PM', pct: 58, count: 9 },
      { label: '5 PM', pct: 90, count: 15 },
      { label: '7 PM', pct: 44, count: 7 },
    ],
  },
  {
    id: 'north',
    label: 'Whitefield',
    tokensServed: '41',
    avgWait: '7 min',
    activeDoctors: '3 / 3',
    bars: [
      { label: '9 AM', pct: 45, count: 5 },
      { label: '11 AM', pct: 80, count: 9 },
      { label: '1 PM', pct: 56, count: 6 },
      { label: '3 PM', pct: 70, count: 8 },
      { label: '5 PM', pct: 72, count: 8 },
      { label: '7 PM', pct: 42, count: 5 },
    ],
  },
];

function FrontDeskPreview() {
  const [servingIdx, setServingIdx] = useState(0);
  const [isPaused, setIsPaused] = useState(false);

  const serving = FRONT_DESK_QUEUE[servingIdx];
  const upcoming = [1, 2, 3].map(
    (offset) => FRONT_DESK_QUEUE[(servingIdx + offset) % FRONT_DESK_QUEUE.length],
  );

  function handleCallNext() {
    setIsPaused(false);
    setServingIdx((prev) => (prev + 1) % FRONT_DESK_QUEUE.length);
  }

  return (
    <div className="space-y-3.5" data-testid="role-preview-front-desk">
      {/* Top Board Bar */}
      <div className="flex flex-wrap items-center justify-between gap-2 rounded-2xl border border-white/90 bg-white/85 px-4 py-3 shadow-xs">
        <div className="min-w-0">
          <div className="flex items-center gap-2">
            <span
              className={`h-2 w-2 shrink-0 rounded-full ${
                isPaused ? 'bg-amber-500' : 'live-dot bg-emerald-500'
              }`}
            />
            <span className="truncate text-[13px] font-extrabold text-[#10235D]">
              CityCare OPD · Morning Queue
            </span>
          </div>
          <div className="mt-0.5 text-[11px] font-medium text-[#5F6F86]">
            Dr. Ananya Sharma · {serving.cabin} · {isPaused ? 'Queue Paused' : 'Live Board'}
          </div>
        </div>

        <div className="flex items-center gap-1.5">
          <button
            type="button"
            onClick={() => setIsPaused((prev) => !prev)}
            data-testid="preview-frontdesk-pause"
            className={`inline-flex items-center gap-1 rounded-xl border px-2.5 py-1.5 text-[11px] font-bold transition-colors ${
              isPaused
                ? 'border-amber-200 bg-amber-50 text-amber-800 hover:bg-amber-100'
                : 'border-[#D4E4F8] bg-[#F5F9FF] text-[#172C83] hover:bg-[#EAF3FF]'
            }`}
          >
            {isPaused ? <Play className="h-3 w-3" /> : <Pause className="h-3 w-3" />}
            {isPaused ? 'Resume' : 'Pause'}
          </button>
          <button
            type="button"
            onClick={handleCallNext}
            data-testid="preview-frontdesk-call-next"
            className="inline-flex items-center gap-1 rounded-xl bg-gradient-to-r from-[#172C83] via-[#315CEB] to-[#087DE5] px-3 py-1.5 text-[11px] font-bold text-white shadow-sm transition-all hover:brightness-105"
          >
            Call Next
            <ArrowRight className="h-3 w-3" />
          </button>
        </div>
      </div>

      {/* Active Serving Banner */}
      <div className="skeuo-cabin-plaque rounded-2xl p-4 text-white">
        <div className="flex items-center justify-between gap-2">
          <span className="inline-flex items-center gap-1.5 text-[10.5px] font-bold uppercase tracking-[0.14em] text-[#7BE8F4]">
            <span className="live-dot h-2 w-2 rounded-full bg-emerald-400" />
            Now Serving
          </span>
          <span className="rounded-full bg-white/15 px-2.5 py-0.5 text-[10.5px] font-bold text-white/95">
            {serving.cabin} · In Cabin
          </span>
        </div>
        <div className="mt-2.5 flex flex-wrap items-baseline justify-between gap-2">
          <div className="flex items-baseline gap-3">
            <span className="font-mono text-3xl font-extrabold tracking-tight text-white">
              {serving.code}
            </span>
            <span className="text-[14px] font-bold text-white/95">{serving.name}</span>
          </div>
          <span className="text-[11.5px] font-semibold text-[#CBE9FF]">Slot {serving.slot}</span>
        </div>
      </div>

      {/* Upcoming Queue List */}
      <div className="rounded-2xl border border-white/90 bg-white/82 p-3 shadow-xs">
        <div className="mb-2 flex items-center justify-between px-1 text-[11px] font-bold uppercase tracking-[0.12em] text-[#5F6F86]">
          <span>Up Next in Queue</span>
          <span className="text-[#172C83]">3 Waiting</span>
        </div>
        <div className="space-y-2">
          {upcoming.map((row, idx) => {
            const badgeClass =
              row.status === 'Checked In'
                ? 'bg-emerald-50 text-emerald-700 border-emerald-200/80'
                : row.status === 'En Route'
                  ? 'bg-[#E6F7FA] text-[#0A7D8C] border-[#BCEAF0]'
                  : 'bg-[#EEF5FF] text-[#172C83] border-[#D3E3FA]';
            return (
              <div
                key={row.code}
                className={`flex items-center justify-between gap-2 rounded-xl border px-3 py-2.5 ${
                  idx === 0
                    ? 'border-[#B9D7FA] bg-[#F3F8FF]'
                    : 'border-[#E3EEFA] bg-white/80'
                }`}
              >
                <div className="flex min-w-0 items-center gap-2.5">
                  <span className="rounded-lg bg-[#10235D]/8 px-2 py-1 font-mono text-[12px] font-extrabold text-[#10235D]">
                    {row.code}
                  </span>
                  <div className="min-w-0">
                    <div className="truncate text-[13px] font-bold text-[#10235D]">{row.name}</div>
                    <div className="text-[11px] font-medium text-[#5F6F86]">
                      {idx === 0 ? 'Next up · ' : ''}
                      {row.slot}
                    </div>
                  </div>
                </div>
                <span
                  className={`shrink-0 rounded-full border px-2.5 py-0.5 text-[10.5px] font-bold ${badgeClass}`}
                >
                  {row.status}
                </span>
              </div>
            );
          })}
        </div>
      </div>
    </div>
  );
}

function DoctorsPreview() {
  const [clinicIdx, setClinicIdx] = useState(0);
  const [tokenIdx, setTokenIdx] = useState(0);

  const activeClinic = DOCTOR_CLINICS[clinicIdx];
  const current = activeClinic.tokens[tokenIdx % activeClinic.tokens.length];

  function handleSwitchClinic(idx: number) {
    setClinicIdx(idx);
    setTokenIdx(0);
  }

  return (
    <div className="space-y-3.5" data-testid="role-preview-doctors">
      {/* Multi-Clinic Schedule Switcher */}
      <div className="flex flex-wrap items-center justify-between gap-2 rounded-2xl border border-white/90 bg-white/85 px-3.5 py-2.5 shadow-xs">
        <div className="flex items-center gap-2">
          <div className="grid h-8 w-8 place-items-center rounded-xl bg-gradient-to-br from-[#315CEB] to-[#087DE5] text-white">
            <Stethoscope className="h-4 w-4" />
          </div>
          <div>
            <div className="text-[12.5px] font-extrabold text-[#10235D]">Dr. Ananya Sharma</div>
            <div className="text-[11px] font-medium text-[#5F6F86]">{activeClinic.session}</div>
          </div>
        </div>

        <div className="inline-flex rounded-xl bg-[#EAF2FD] p-1">
          {DOCTOR_CLINICS.map((item, idx) => {
            const active = idx === clinicIdx;
            return (
              <button
                key={item.id}
                type="button"
                onClick={() => handleSwitchClinic(idx)}
                data-testid={`preview-doctor-clinic-${item.id}`}
                className={`rounded-lg px-2.5 py-1 text-[11px] font-bold transition-all ${
                  active
                    ? 'bg-white text-[#172C83] shadow-xs'
                    : 'text-[#526480] hover:text-[#172C83]'
                }`}
              >
                {item.clinic}
              </button>
            );
          })}
        </div>
      </div>

      {/* Cabin Consultation Card */}
      <div className="skeuo-cabin-plaque rounded-2xl p-4 text-white">
        <div className="flex items-center justify-between gap-2">
          <span className="inline-flex items-center gap-1.5 text-[10.5px] font-bold uppercase tracking-[0.14em] text-[#7BE8F4]">
            <span className="live-dot h-2 w-2 rounded-full bg-emerald-400" />
            In Consultation · {activeClinic.cabin}
          </span>
          <span className="rounded-full bg-white/15 px-2.5 py-0.5 text-[10.5px] font-semibold text-white/90">
            Avg {activeClinic.avgConsult} / consult
          </span>
        </div>

        <div className="mt-3 flex flex-wrap items-center justify-between gap-3">
          <div>
            <div className="font-mono text-3xl font-extrabold tracking-tight text-white">
              {current.code}
            </div>
            <div className="mt-0.5 text-[14.5px] font-bold text-white/95">{current.patient}</div>
            <div className="text-[11.5px] text-[#CBE9FF]">{current.visit}</div>
          </div>

          <button
            type="button"
            onClick={() => setTokenIdx((prev) => (prev + 1) % activeClinic.tokens.length)}
            data-testid="preview-doctor-next-token"
            className="inline-flex items-center gap-1.5 rounded-xl bg-white px-4 py-2.5 text-[12px] font-extrabold text-[#10235D] shadow-md transition-transform hover:-translate-y-0.5 hover:bg-[#F3F8FF]"
          >
            Complete &amp; Call Next
            <ArrowRight className="h-3.5 w-3.5 text-[#087DE5]" />
          </button>
        </div>
      </div>

      {/* Up Next & Session Pace Strip */}
      <div className="grid grid-cols-1 gap-2.5 sm:grid-cols-3">
        <div className="rounded-2xl border border-white/90 bg-white/85 p-3 shadow-xs sm:col-span-2">
          <div className="text-[10.5px] font-bold uppercase tracking-[0.12em] text-[#5F6F86]">
            Checked In Outside Cabin
          </div>
          <div className="mt-1.5 flex items-center justify-between gap-2">
            <span className="truncate text-[13px] font-extrabold text-[#10235D]">
              {current.next}
            </span>
            <span className="inline-flex shrink-0 items-center gap-1 rounded-full bg-emerald-50 px-2 py-0.5 text-[10.5px] font-bold text-emerald-700">
              <UserCheck className="h-3 w-3" />
              Ready
            </span>
          </div>
        </div>

        <div className="rounded-2xl border border-white/90 bg-white/85 p-3 shadow-xs">
          <div className="text-[10.5px] font-bold uppercase tracking-[0.12em] text-[#5F6F86]">
            Session Progress
          </div>
          <div className="mt-1.5 flex items-baseline gap-1.5">
            <span className="font-mono text-xl font-extrabold text-[#172C83]">
              {activeClinic.completed + tokenIdx}
            </span>
            <span className="text-[11px] font-semibold text-[#5F6F86]">
              seen · {activeClinic.waiting} left
            </span>
          </div>
        </div>
      </div>
    </div>
  );
}

function PatientsPreview() {
  const [slotIdx, setSlotIdx] = useState(0);
  const selected = PATIENT_SLOTS[slotIdx];

  return (
    <div className="space-y-3.5" data-testid="role-preview-patients">
      {/* Clinic QR Booking Card */}
      <div className="skeuo-ticket rounded-2xl p-4">
        <div className="flex items-start justify-between gap-3 border-b border-dashed border-[#C7DCF5] pb-3">
          <div className="min-w-0">
            <div className="inline-flex items-center gap-1.5 rounded-full bg-[#E6F7FA] px-2.5 py-0.5 text-[10px] font-extrabold uppercase tracking-[0.12em] text-[#0A7D8C]">
              <Smartphone className="h-3 w-3" />
              No App Needed · QR Booking
            </div>
            <div className="mt-1.5 text-[15px] font-extrabold text-[#10235D]">
              CityCare Clinic · Dr. Ananya Sharma
            </div>
            <div className="text-[11.5px] font-medium text-[#5F6F86]">
              Select a time slot to get your digital token instantly
            </div>
          </div>
          <div className="grid h-11 w-11 shrink-0 place-items-center rounded-xl border border-[#D4E6FA] bg-[#F1F8FF] text-[#172C83] shadow-inner">
            <QrCode className="h-5 w-5" />
          </div>
        </div>

        {/* Selectable Time Slots */}
        <div className="mt-3">
          <div className="mb-2 flex items-center justify-between text-[11px] font-bold text-[#5F6F86]">
            <span>Available Morning Slots</span>
            <span className="text-[#0B8E9B]">{selected.seatsLeft} tokens open</span>
          </div>
          <div className="grid grid-cols-2 gap-2 sm:grid-cols-4">
            {PATIENT_SLOTS.map((slot, idx) => {
              const active = idx === slotIdx;
              return (
                <button
                  key={slot.time}
                  type="button"
                  onClick={() => setSlotIdx(idx)}
                  data-testid={`preview-patient-slot-${idx}`}
                  className={`rounded-xl border px-2.5 py-2 text-center text-[11.5px] font-bold transition-all ${
                    active
                      ? 'border-[#315CEB] bg-gradient-to-r from-[#172C83] to-[#315CEB] text-white shadow-sm'
                      : 'border-[#D7E6F9] bg-white text-[#172C83] hover:border-[#8AB9F6] hover:bg-[#F4F9FF]'
                  }`}
                >
                  {slot.time}
                </button>
              );
            })}
          </div>
        </div>

        {/* Tentative Arrival Time Strip */}
        <div className="mt-3 flex flex-wrap items-center justify-between gap-2 rounded-xl border border-[#D5E6FA] bg-[#F4F9FF] px-3.5 py-2.5">
          <div className="flex items-center gap-2.5">
            <span className="rounded-lg bg-white px-2.5 py-1 font-mono text-[13px] font-extrabold text-[#10235D] shadow-xs">
              {selected.token}
            </span>
            <div>
              <div className="text-[11px] font-bold text-[#10235D]">
                Tentative Arrival: <span className="text-[#315CEB]">{selected.arriveBy}</span>
              </div>
              <div className="text-[10.5px] font-medium text-[#5F6F86]">
                Est. lobby wait ~{selected.waitMins} min
              </div>
            </div>
          </div>
          <span className="inline-flex items-center gap-1 text-[11px] font-bold text-emerald-700">
            <CheckCircle2 className="h-3.5 w-3.5 text-emerald-600" />
            OTP Verified
          </span>
        </div>
      </div>

      {/* SMS / WhatsApp Turn Alert Preview */}
      <div className="skeuo-bubble rounded-2xl p-3.5">
        <div className="flex items-center justify-between gap-2">
          <span className="inline-flex items-center gap-1.5 text-[11px] font-extrabold text-[#0B8E9B]">
            <span className="grid h-5 w-5 place-items-center rounded-lg bg-gradient-to-br from-[#0B8E9B] to-[#12BFD0] text-white">
              <MessageSquare className="h-3 w-3" />
            </span>
            WhatsApp · SMS Turn Alert
          </span>
          <span className="inline-flex items-center gap-1 text-[10.5px] font-semibold text-[#5F6F86]">
            <BellRing className="h-3 w-3 text-[#087DE5]" />
            Auto-sent
          </span>
        </div>
        <p className="mt-2 text-[12.5px] leading-relaxed text-[#172B4D]">
          Hi <span className="font-bold">Meera</span>, your token{' '}
          <span className="rounded bg-[#E3F8FA] px-1.5 py-0.5 font-mono text-[11.5px] font-extrabold text-[#0A7D8C]">
            {selected.token}
          </span>{' '}
          ({selected.time}) is coming up in ~{selected.waitMins} min. Please arrive by{' '}
          <span className="font-bold text-[#172C83]">{selected.arriveBy}</span> for Cabin 2.
        </p>
      </div>
    </div>
  );
}

function ClinicOwnersPreview() {
  const [branchIdx, setBranchIdx] = useState(0);
  const branch = OWNER_BRANCHES[branchIdx];

  return (
    <div className="space-y-3.5" data-testid="role-preview-owners">
      {/* Branch Selector Pills */}
      <div className="flex flex-wrap items-center justify-between gap-2 rounded-2xl border border-white/90 bg-white/85 px-3.5 py-2.5 shadow-xs">
        <div className="flex items-center gap-2">
          <div className="grid h-7 w-7 place-items-center rounded-lg bg-gradient-to-br from-[#10235D] to-[#315CEB] text-white">
            <Building2 className="h-3.5 w-3.5" />
          </div>
          <span className="text-[12.5px] font-extrabold text-[#10235D]">
            CityCare Healthcare Group
          </span>
        </div>
        <div className="flex flex-wrap gap-1">
          {OWNER_BRANCHES.map((item, idx) => {
            const active = idx === branchIdx;
            return (
              <button
                key={item.id}
                type="button"
                onClick={() => setBranchIdx(idx)}
                data-testid={`preview-owner-branch-${item.id}`}
                className={`rounded-full px-2.5 py-1 text-[11px] font-bold transition-all ${
                  active
                    ? 'bg-[#172C83] text-white shadow-xs'
                    : 'bg-[#EEF5FF] text-[#3F5170] hover:bg-[#E1EEFF] hover:text-[#172C83]'
                }`}
              >
                {item.label}
              </button>
            );
          })}
        </div>
      </div>

      {/* KPI Row */}
      <div className="grid grid-cols-3 gap-2.5">
        <div className="rounded-2xl border border-white/90 bg-white/85 p-3 shadow-xs">
          <div className="flex items-center gap-1 text-[10.5px] font-bold text-[#5F6F86]">
            <Users className="h-3 w-3 text-[#315CEB]" />
            Tokens Today
          </div>
          <div className="mt-1 font-mono text-xl font-extrabold text-[#10235D]">
            {branch.tokensServed}
          </div>
        </div>
        <div className="rounded-2xl border border-white/90 bg-white/85 p-3 shadow-xs">
          <div className="flex items-center gap-1 text-[10.5px] font-bold text-[#5F6F86]">
            <Clock className="h-3 w-3 text-[#0B8E9B]" />
            Avg Wait
          </div>
          <div className="mt-1 font-mono text-xl font-extrabold text-[#0B8E9B]">
            {branch.avgWait}
          </div>
        </div>
        <div className="rounded-2xl border border-white/90 bg-white/85 p-3 shadow-xs">
          <div className="flex items-center gap-1 text-[10.5px] font-bold text-[#5F6F86]">
            <Activity className="h-3 w-3 text-[#087DE5]" />
            OPDs Live
          </div>
          <div className="mt-1 font-mono text-xl font-extrabold text-[#172C83]">
            {branch.activeDoctors}
          </div>
        </div>
      </div>

      {/* OPD Throughput Bars */}
      <div className="rounded-2xl border border-white/90 bg-white/85 p-3.5 shadow-xs">
        <div className="mb-3 flex items-center justify-between">
          <div className="flex items-center gap-1.5 text-[11.5px] font-extrabold text-[#10235D]">
            <BarChart3 className="h-3.5 w-3.5 text-[#315CEB]" />
            Hourly OPD Throughput · {branch.label}
          </div>
          <span className="text-[10.5px] font-semibold text-[#5F6F86]">Patients / slot window</span>
        </div>
        <div className="grid h-24 grid-cols-6 items-end gap-2 pt-2">
          {branch.bars.map((bar) => (
            <div key={bar.label} className="flex h-full flex-col items-center justify-end gap-1.5">
              <span className="font-mono text-[10px] font-bold text-[#3F5170]">{bar.count}</span>
              <div className="flex h-14 w-full items-end rounded-lg bg-[#EAF3FF] p-0.5">
                <div
                  className="w-full rounded-md bg-gradient-to-t from-[#172C83] via-[#315CEB] to-[#12BFD0] transition-all duration-300"
                  style={{ height: `${bar.pct}%` }}
                />
              </div>
              <span className="text-[10px] font-semibold text-[#5F6F86]">{bar.label}</span>
            </div>
          ))}
        </div>
      </div>

      {/* Security & Audit Indicators */}
      <div className="flex flex-wrap items-center justify-between gap-2 rounded-2xl border border-[#CFE3FA] bg-[#F2F8FF] px-3.5 py-2.5 text-[11px] font-bold text-[#172C83]">
        <span className="inline-flex items-center gap-1.5">
          <ShieldCheck className="h-3.5 w-3.5 text-[#0B8E9B]" />
          Role-Based Access Control
        </span>
        <span className="inline-flex items-center gap-1.5">
          <Lock className="h-3.5 w-3.5 text-[#315CEB]" />
          Branch-Scoped Logins
        </span>
        <span className="inline-flex items-center gap-1.5">
          <CalendarClock className="h-3.5 w-3.5 text-[#172C83]" />
          Full Audit Trails
        </span>
      </div>
    </div>
  );
}

export function RoleClinicShowcase() {
  const prefersReducedMotion = useReducedMotion();
  const [activeRoleId, setActiveRoleId] = useState<RoleId>('front-desk');
  const tabRefs = useRef<Array<HTMLButtonElement | null>>([]);

  const activeIndex = ROLES.findIndex((r) => r.id === activeRoleId);
  const activeRole = ROLES[activeIndex] ?? ROLES[0];
  const ActiveIcon = activeRole.icon;

  function handleTabKeyDown(event: KeyboardEvent<HTMLButtonElement>, index: number) {
    let nextIndex: number | null = null;
    if (event.key === 'ArrowRight' || event.key === 'ArrowDown') {
      nextIndex = (index + 1) % ROLES.length;
    } else if (event.key === 'ArrowLeft' || event.key === 'ArrowUp') {
      nextIndex = (index - 1 + ROLES.length) % ROLES.length;
    } else if (event.key === 'Home') {
      nextIndex = 0;
    } else if (event.key === 'End') {
      nextIndex = ROLES.length - 1;
    }

    if (nextIndex !== null) {
      event.preventDefault();
      setActiveRoleId(ROLES[nextIndex].id);
      tabRefs.current[nextIndex]?.focus();
    }
  }

  return (
    <div className="mt-10" data-testid="role-clinic-showcase">
      {/* Accessible Segmented Role Switcher */}
      <div className="flex justify-center">
        <div
          role="tablist"
          aria-label="Explore DigiQ by clinic role"
          className="skeuo-segmented-track grid w-full max-w-2xl grid-cols-2 gap-1 rounded-2xl p-1.5 sm:inline-flex sm:w-auto sm:max-w-none"
        >
          {ROLES.map((role, index) => {
            const Icon = role.icon;
            const isSelected = role.id === activeRole.id;
            return (
              <button
                key={role.id}
                ref={(el) => {
                  tabRefs.current[index] = el;
                }}
                id={`role-tab-${role.id}`}
                type="button"
                role="tab"
                aria-selected={isSelected}
                aria-controls={`role-panel-${role.id}`}
                tabIndex={isSelected ? 0 : -1}
                onClick={() => setActiveRoleId(role.id)}
                onKeyDown={(e) => handleTabKeyDown(e, index)}
                data-testid={`role-tab-${role.id}`}
                className={`relative flex items-center justify-center gap-2 rounded-xl px-3.5 py-2.5 text-[12.5px] font-extrabold transition-colors focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-[#315CEB] focus-visible:ring-offset-1 sm:px-5 sm:text-[13px] ${
                  isSelected
                    ? 'text-[#10235D]'
                    : 'text-[#4A5975] hover:text-[#172C83]'
                }`}
              >
                {isSelected && (
                  <motion.span
                    layoutId={prefersReducedMotion ? undefined : 'role-switcher-active-pill'}
                    transition={{ type: 'spring', stiffness: 420, damping: 32 }}
                    className="skeuo-segmented-thumb absolute inset-0 rounded-xl"
                  />
                )}
                <span className="relative z-10 flex items-center gap-2">
                  <Icon
                    className={`h-4 w-4 shrink-0 ${
                      isSelected ? 'text-[#087DE5]' : 'text-[#64748B]'
                    }`}
                  />
                  <span>{role.label}</span>
                </span>
              </button>
            );
          })}
        </div>
      </div>

      {/* Two-Column Interactive Showcase Stage */}
      <div className="mt-8">
        <AnimatePresence mode="wait">
          <motion.div
            key={activeRole.id}
            id={`role-panel-${activeRole.id}`}
            role="tabpanel"
            aria-labelledby={`role-tab-${activeRole.id}`}
            tabIndex={0}
            initial={prefersReducedMotion ? false : { opacity: 0, y: 10 }}
            animate={{ opacity: 1, y: 0 }}
            exit={prefersReducedMotion ? undefined : { opacity: 0, y: -8 }}
            transition={{ duration: prefersReducedMotion ? 0.01 : 0.24, ease: [0.22, 1, 0.36, 1] }}
            className="portal-glass-panel rounded-[28px] p-5 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-[#315CEB] sm:p-7 lg:p-8"
            data-testid={`role-panel-${activeRole.id}`}
          >
            <div className="grid grid-cols-1 items-center gap-7 lg:grid-cols-12 lg:gap-9">
              {/* Left Panel: Role Narrative, Highlights & Public CTA */}
              <div className="flex flex-col justify-between lg:col-span-5">
                <div>
                  <div className="inline-flex items-center gap-2 rounded-full border border-[#D4E6FA] bg-[#EFF6FF] px-3 py-1 text-[11px] font-bold uppercase tracking-[0.13em] text-[#172C83]">
                    <span
                      className={`grid h-5 w-5 place-items-center rounded-full bg-gradient-to-br ${activeRole.accentGradient} text-white`}
                    >
                      <ActiveIcon className="h-3 w-3" />
                    </span>
                    {activeRole.eyebrow}
                  </div>

                  <h3 className="mt-4 text-2xl font-extrabold leading-tight tracking-tight text-[#10235D] sm:text-[27px]">
                    {activeRole.headline}
                  </h3>

                  <p className="mt-3 text-[14.5px] leading-relaxed text-[#4F607A]">
                    {activeRole.summary}
                  </p>

                  <ul className="mt-5 space-y-2.5">
                    {activeRole.highlights.map((item) => (
                      <li
                        key={item}
                        className="flex items-start gap-2.5 text-[13.5px] font-semibold text-[#1E325C]"
                      >
                        <CheckCircle2 className="mt-0.5 h-4 w-4 shrink-0 text-[#0B8E9B]" />
                        <span>{item}</span>
                      </li>
                    ))}
                  </ul>
                </div>

                <div className="mt-7 flex flex-wrap items-center gap-3">
                  <Link
                    href={activeRole.ctaHref}
                    data-testid={`role-cta-${activeRole.id}`}
                    className={
                      activeRole.ctaHref === '/guest-booking'
                        ? 'inline-flex items-center gap-2 rounded-2xl bg-gradient-to-r from-[#0B8E9B] to-[#087DE5] px-5 py-3 text-[13.5px] font-bold text-white shadow-[0_12px_24px_-10px_rgba(8,125,229,0.55)] transition-all hover:-translate-y-0.5 hover:brightness-105'
                        : 'inline-flex items-center gap-2 rounded-2xl bg-gradient-to-r from-[#172C83] via-[#315CEB] to-[#087DE5] px-5 py-3 text-[13.5px] font-bold text-white shadow-[0_12px_24px_-10px_rgba(49,92,235,0.6)] transition-all hover:-translate-y-0.5 hover:brightness-105'
                    }
                  >
                    {activeRole.ctaHref === '/guest-booking' && <QrCode className="h-4 w-4" />}
                    {activeRole.ctaLabel}
                    <ArrowRight className="h-4 w-4" />
                  </Link>
                </div>
              </div>

              {/* Right Panel: Tailored Daylight Glassmorphism Workflow Preview */}
              <div className="lg:col-span-7">
                <div className="skeuo-stage-frame rounded-[24px] p-2 sm:p-2.5">
                  <div className="rounded-[18px] bg-gradient-to-br from-[#E8F3FF] via-[#F4FAFF] to-[#E6F8FA] p-3.5 sm:p-5">
                    {activeRole.id === 'front-desk' && <FrontDeskPreview />}
                    {activeRole.id === 'doctors' && <DoctorsPreview />}
                    {activeRole.id === 'patients' && <PatientsPreview />}
                    {activeRole.id === 'owners' && <ClinicOwnersPreview />}
                  </div>
                </div>
              </div>
            </div>
          </motion.div>
        </AnimatePresence>
      </div>
    </div>
  );
}
