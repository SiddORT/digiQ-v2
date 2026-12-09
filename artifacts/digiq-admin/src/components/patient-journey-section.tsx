import { useCallback, useEffect, useRef, useState } from 'react';
import gsap from 'gsap';
import { ScrollTrigger } from 'gsap/ScrollTrigger';
import {
  BellRing,
  CalendarCheck2,
  Check,
  CheckCircle2,
  Clock,
  MapPin,
  MessageSquare,
  QrCode,
  Sparkles,
  Stethoscope,
  Ticket,
  UserCheck,
} from 'lucide-react';

if (typeof window !== 'undefined') {
  gsap.registerPlugin(ScrollTrigger);
}

interface JourneyStep {
  step: string;
  keyword: string;
  title: string;
  description: string;
  cueLabel: string;
  icon: typeof QrCode;
}

const JOURNEY_STEPS: JourneyStep[] = [
  {
    step: '01',
    keyword: 'Know',
    title: 'Scan QR or View Live Slots',
    description:
      'Patients scan your clinic QR poster or open your booking link to see real-time doctor availability.',
    cueLabel: 'Scanning QR',
    icon: QrCode,
  },
  {
    step: '02',
    keyword: 'Plan',
    title: 'Book Token & Arrival Time',
    description:
      'DigiQ assigns a live token number and calculates a recommended arrival time based on queue speed.',
    cueLabel: 'Token #A-14',
    icon: CalendarCheck2,
  },
  {
    step: '03',
    keyword: 'Arrive',
    title: 'Walk In Right on Time',
    description:
      'Patients skip crowded lobbies and check in just before their turn, notified via SMS, WhatsApp, or email.',
    cueLabel: 'Turn Near',
    icon: Clock,
  },
  {
    step: '04',
    keyword: 'Consult',
    title: 'Seamless Doctor Consultation',
    description:
      'Doctors and front-desk staff call tokens in one click while DigiQ tracks completion and OPD analytics.',
    cueLabel: 'In Cabin 2',
    icon: Stethoscope,
  },
];

function PatientAvatarSvg({ activeStep, reducedMotion }: { activeStep: number; reducedMotion: boolean }) {
  // Subtle step-specific expression & accessory cue on the illustrated patient avatar
  return (
    <div className="relative flex flex-col items-center">
      {/* Step-relevant floating cue pill above avatar */}
      <div
        data-testid="patient-avatar-cue"
        className="mb-1.5 flex items-center gap-1 whitespace-nowrap rounded-full border border-[#7BE8F4]/55 bg-[#0C215C]/95 px-2.5 py-0.5 text-[10px] font-bold tracking-wide text-[#7BE8F4] shadow-[0_6px_16px_-4px_rgba(6,17,56,0.7)] backdrop-blur-md transition-all duration-300"
      >
        {activeStep === 0 && <QrCode className="h-2.5 w-2.5 shrink-0 text-[#6EE7F5]" />}
        {activeStep === 1 && <Ticket className="h-2.5 w-2.5 shrink-0 text-[#6EE7F5]" />}
        {activeStep === 2 && <BellRing className="h-2.5 w-2.5 shrink-0 text-emerald-300" />}
        {activeStep === 3 && <Stethoscope className="h-2.5 w-2.5 shrink-0 text-emerald-300" />}
        <span>{JOURNEY_STEPS[activeStep].cueLabel}</span>
      </div>

      {/* Stylized Patient Avatar Medallion */}
      <div
        className={`relative grid h-12 w-12 place-items-center rounded-full border-2 border-[#7BE8F4] bg-gradient-to-br from-[#1B3A9E] via-[#172C83] to-[#0B6BA8] shadow-[0_0_0_4px_rgba(123,232,244,0.18),0_10px_24px_-6px_rgba(6,17,56,0.75)] ${
          !reducedMotion && activeStep === 3 ? 'journey-cabin-pulse' : ''
        }`}
      >
        <svg
          viewBox="0 0 48 48"
          className="h-10 w-10"
          fill="none"
          xmlns="http://www.w3.org/2000/svg"
          aria-hidden="true"
        >
          {/* Soft ambient halo */}
          <circle cx="24" cy="24" r="21" fill="url(#avatarBg)" />
          {/* Shoulders / casual shirt */}
          <path
            d="M11 41C11 33.8 16.4 30 24 30C31.6 30 37 33.8 37 41"
            fill="#38BDF8"
          />
          <path
            d="M14.5 41C15.2 35.4 19.1 32.4 24 32.4C28.9 32.4 32.8 35.4 33.5 41"
            fill="#E0F7FA"
            fillOpacity="0.22"
          />
          {/* Neck */}
          <rect x="21" y="25.5" width="6" height="5.5" rx="2.5" fill="#F6C8A8" />
          {/* Hair back */}
          <path
            d="M14.5 20.5C14.5 14.3 18.6 10.5 24 10.5C29.4 10.5 33.5 14.3 33.5 20.5V23.5H14.5V20.5Z"
            fill="#10235D"
          />
          {/* Face */}
          <circle cx="24" cy="20.5" r="7.5" fill="#FAD2B6" />
          {/* Hair fringe */}
          <path
            d="M16.6 19.2C17.2 14.8 20.6 12.6 24.4 12.8C28.1 13 30.8 15 31.4 18.8C29.4 16.8 26.8 16 23.6 16.2C20.6 16.4 18.4 17.5 16.6 19.2Z"
            fill="#10235D"
          />
          {/* Eyes */}
          <circle cx="21.2" cy="20.6" r="1.05" fill="#10235D" />
          <circle cx="26.8" cy="20.6" r="1.05" fill="#10235D" />
          {/* Friendly smile — slightly wider on Consult */}
          <path
            d={activeStep === 3 ? 'M21 23.6C22 25.1 26 25.1 27 23.6' : 'M21.6 23.7C22.4 24.7 25.6 24.7 26.4 23.7'}
            stroke="#9A5337"
            strokeWidth="1.35"
            strokeLinecap="round"
          />
          {/* Step-specific mini handheld cue */}
          {activeStep === 0 && (
            <g>
              <rect x="30" y="27" width="7.5" height="10.5" rx="2" fill="#0F172A" stroke="#7BE8F4" strokeWidth="1.1" />
              <rect x="31.7" y="29" width="4.1" height="5.2" rx="0.7" fill="#38BDF8" fillOpacity="0.85" />
            </g>
          )}
          {activeStep === 1 && (
            <g>
              <rect x="29.5" y="28.5" width="9.5" height="7" rx="1.8" fill="#FFFFFF" stroke="#12BFD0" strokeWidth="1.1" />
              <path d="M31.8 31.2H36.7M31.8 33.4H35.2" stroke="#172C83" strokeWidth="1.2" strokeLinecap="round" />
            </g>
          )}
          {activeStep === 2 && (
            <g>
              <circle cx="34.5" cy="30.5" r="4.5" fill="#10B981" stroke="#FFFFFF" strokeWidth="1.1" />
              <path d="M32.7 30.6L34 31.9L36.5 29.2" stroke="#FFFFFF" strokeWidth="1.3" strokeLinecap="round" strokeLinejoin="round" />
            </g>
          )}
          {activeStep === 3 && (
            <g>
              <circle cx="34.5" cy="30.5" r="4.5" fill="#12BFD0" stroke="#FFFFFF" strokeWidth="1.1" />
              <path d="M34.5 28.4V32.6M32.4 30.5H36.6" stroke="#FFFFFF" strokeWidth="1.4" strokeLinecap="round" />
            </g>
          )}
          <defs>
            <linearGradient id="avatarBg" x1="6" y1="6" x2="42" y2="42" gradientUnits="userSpaceOnUse">
              <stop stopColor="#264CC8" stopOpacity="0.45" />
              <stop offset="1" stopColor="#087DE5" stopOpacity="0.2" />
            </linearGradient>
          </defs>
        </svg>
      </div>
    </div>
  );
}

function StagePreviewCard({ activeStep, reducedMotion }: { activeStep: number; reducedMotion: boolean }) {
  const previewRef = useRef<HTMLDivElement | null>(null);

  useEffect(() => {
    if (reducedMotion || !previewRef.current) return;
    const ctx = gsap.context(() => {
      gsap.fromTo(
        '.journey-stage-enter',
        { opacity: 0, y: 12, scale: 0.985 },
        {
          opacity: 1,
          y: 0,
          scale: 1,
          duration: 0.36,
          stagger: 0.05,
          ease: 'power2.out',
          clearProps: 'transform',
        },
      );
    }, previewRef);
    return () => ctx.revert();
  }, [activeStep, reducedMotion]);

  const current = JOURNEY_STEPS[activeStep];

  return (
    <div
      ref={previewRef}
      data-testid="patient-journey-preview"
      className="relative flex h-full flex-col justify-between overflow-hidden rounded-3xl border border-white/22 bg-[#0B1C4E]/75 p-4 shadow-[inset_0_1px_0_rgba(255,255,255,0.22),0_22px_48px_-18px_rgba(5,14,46,0.75)] backdrop-blur-xl sm:p-5"
    >
      {/* Subtle decorative radial glow */}
      <div
        aria-hidden="true"
        className="pointer-events-none absolute -right-14 -top-14 h-44 w-44 rounded-full bg-[#12BFD0]/20 blur-3xl"
      />

      {/* Preview Header */}
      <div className="relative z-10 flex items-center justify-between gap-2 border-b border-white/12 pb-3">
        <div className="flex items-center gap-2">
          <span className="inline-flex h-2 w-2 rounded-full bg-[#6EE7F5] shadow-[0_0_8px_#6EE7F5]" />
          <span className="text-[11px] font-bold uppercase tracking-[0.16em] text-[#7BE8F4]">
            Live Preview · Step {current.step}
          </span>
        </div>
        <span className="rounded-full border border-white/16 bg-white/10 px-2.5 py-0.5 text-[11px] font-bold text-white/90">
          {current.keyword}
        </span>
      </div>

      {/* Stage Body */}
      <div className="relative z-10 my-3 flex min-h-[196px] flex-col justify-center lg:my-3.5 lg:min-h-[200px]">
        {activeStep === 0 && (
          <div key="stage-know" data-testid="preview-stage-know" className="space-y-4">
            <div className="journey-stage-enter flex items-center gap-4 rounded-2xl border border-white/18 bg-white/10 p-3.5">
              {/* Clinic QR Tile with animated scan beam */}
              <div className="relative grid h-20 w-20 shrink-0 place-items-center overflow-hidden rounded-xl border border-[#7BE8F4]/50 bg-white p-2 shadow-[0_8px_20px_-6px_rgba(18,191,208,0.45)]">
                {/* Crisp stylized QR SVG */}
                <svg viewBox="0 0 64 64" className="h-full w-full text-[#10235D]" fill="currentColor" aria-hidden="true">
                  <path d="M6 6h18v18H6V6zm4 4v10h10V10H10zm3 3h4v4h-4v-4zM40 6h18v18H40V6zm4 4v10h10V10H44zm3 3h4v4h-4v-4zM6 40h18v18H6V40zm4 4v10h10V44H10zm3 3h4v4h-4v-4z" />
                  <rect x="28" y="8" width="4" height="4" />
                  <rect x="28" y="16" width="4" height="8" />
                  <rect x="34" y="12" width="4" height="4" />
                  <rect x="8" y="28" width="8" height="4" />
                  <rect x="20" y="28" width="12" height="4" />
                  <rect x="36" y="28" width="6" height="4" />
                  <rect x="46" y="28" width="12" height="4" />
                  <rect x="28" y="36" width="6" height="6" />
                  <rect x="38" y="36" width="8" height="4" />
                  <rect x="50" y="36" width="8" height="8" />
                  <rect x="28" y="46" width="4" height="12" />
                  <rect x="36" y="46" width="10" height="4" />
                  <rect x="42" y="54" width="16" height="4" />
                  <rect x="52" y="46" width="6" height="6" />
                </svg>
                {/* Animated scan beam */}
                {!reducedMotion && (
                  <div
                    aria-hidden="true"
                    className="journey-qr-beam pointer-events-none absolute inset-x-1 h-1 rounded-full bg-gradient-to-r from-transparent via-[#12BFD0] to-transparent shadow-[0_0_12px_2px_rgba(18,191,208,0.85)]"
                  />
                )}
              </div>

              <div className="min-w-0 flex-1">
                <div className="inline-flex items-center gap-1 rounded-full bg-[#12BFD0]/20 px-2 py-0.5 text-[10px] font-bold text-[#7BE8F4]">
                  <Sparkles className="h-3 w-3" />
                  QR Scanned · No App Needed
                </div>
                <div className="mt-1.5 truncate text-sm font-extrabold text-white">
                  Sunrise Care Clinic
                </div>
                <div className="text-xs text-white/75">Dr. Ananya Sharma · General OPD</div>
              </div>
            </div>

            {/* Revealed Live Doctor Slot Pills */}
            <div className="journey-stage-enter">
              <div className="mb-2 flex items-center justify-between text-[11px] font-semibold text-white/75">
                <span>Live Doctor Slots Today</span>
                <span className="text-emerald-300">● 3 slots open</span>
              </div>
              <div className="grid grid-cols-3 gap-2">
                {[
                  { time: '10:30 AM', meta: '2 left', selected: false },
                  { time: '10:45 AM', meta: 'Fastest', selected: true },
                  { time: '11:00 AM', meta: 'Open', selected: false },
                ].map((slot) => (
                  <div
                    key={slot.time}
                    className={`rounded-xl border px-2.5 py-2 text-center transition-colors ${
                      slot.selected
                        ? 'border-[#6EE7F5] bg-[#12BFD0]/25 text-white shadow-[0_6px_16px_-6px_rgba(18,191,208,0.5)]'
                        : 'border-white/15 bg-white/8 text-white/85'
                    }`}
                  >
                    <div className="font-mono text-xs font-extrabold">{slot.time}</div>
                    <div
                      className={`mt-0.5 text-[10px] font-semibold ${
                        slot.selected ? 'text-[#7BE8F4]' : 'text-white/60'
                      }`}
                    >
                      {slot.meta}
                    </div>
                  </div>
                ))}
              </div>
            </div>
          </div>
        )}

        {activeStep === 1 && (
          <div key="stage-plan" data-testid="preview-stage-plan" className="space-y-3.5">
            {/* Booked Digital Token Card */}
            <div className="journey-stage-enter relative rounded-2xl border border-[#7BE8F4]/40 bg-gradient-to-br from-white/16 via-white/10 to-[#12BFD0]/15 p-4 shadow-[0_14px_30px_-14px_rgba(6,17,56,0.75)]">
              <div className="flex items-start justify-between gap-3 border-b border-dashed border-white/20 pb-3">
                <div>
                  <div className="text-[10px] font-bold uppercase tracking-[0.16em] text-[#7BE8F4]">
                    Confirmed Digital Token
                  </div>
                  <div className="mt-1 flex items-baseline gap-2">
                    <span className="font-mono text-3xl font-extrabold tracking-tight text-white">
                      #A-14
                    </span>
                    <span className="rounded-md bg-emerald-400/20 px-2 py-0.5 text-[10.5px] font-bold text-emerald-300">
                      Booked
                    </span>
                  </div>
                </div>
                <div className="grid h-10 w-10 shrink-0 place-items-center rounded-xl border border-white/20 bg-white/12 text-[#7BE8F4]">
                  <Ticket className="h-5 w-5" />
                </div>
              </div>

              <div className="mt-3 grid grid-cols-2 gap-2.5">
                <div className="rounded-xl border border-white/12 bg-[#0B1C4E]/60 px-3 py-2">
                  <div className="text-[10px] font-semibold text-white/65">Queue Position</div>
                  <div className="mt-0.5 text-sm font-extrabold text-white">3 ahead of you</div>
                </div>
                <div className="rounded-xl border border-[#6EE7F5]/30 bg-[#12BFD0]/18 px-3 py-2">
                  <div className="text-[10px] font-semibold text-[#7BE8F4]">Recommended Arrival</div>
                  <div className="mt-0.5 font-mono text-sm font-extrabold text-white">10:35 AM</div>
                </div>
              </div>
            </div>

            <div className="journey-stage-enter flex items-center justify-between rounded-xl border border-white/12 bg-white/8 px-3.5 py-2.5 text-xs text-white/85">
              <span className="flex items-center gap-1.5">
                <Clock className="h-3.5 w-3.5 text-[#7BE8F4]" />
                Now serving <strong className="font-mono text-white">#A-11</strong>
              </span>
              <span className="font-semibold text-[#7BE8F4]">~14 min ETA</span>
            </div>
          </div>
        )}

        {activeStep === 2 && (
          <div key="stage-arrive" data-testid="preview-stage-arrive" className="space-y-3.5">
            {/* Incoming SMS / WhatsApp Alert Pill */}
            <div className="journey-stage-enter rounded-2xl border border-emerald-300/40 bg-gradient-to-br from-white/16 to-emerald-500/12 p-4 shadow-[0_14px_32px_-14px_rgba(6,17,56,0.75)]">
              <div className="flex items-center justify-between gap-2">
                <span className="inline-flex items-center gap-1.5 text-[11px] font-extrabold text-emerald-300">
                  <span className="grid h-5 w-5 place-items-center rounded-lg bg-emerald-400/20 text-emerald-300">
                    <MessageSquare className="h-3 w-3" />
                  </span>
                  WhatsApp · SMS Alert
                </span>
                <span className="text-[10px] font-semibold text-white/60">Just now</span>
              </div>
              <p className="mt-2 text-[13px] leading-snug text-white/95">
                Hi <span className="font-bold text-white">Aarav</span>, your token{' '}
                <span className="rounded bg-[#12BFD0]/25 px-1.5 py-0.5 font-mono text-xs font-extrabold text-[#7BE8F4]">
                  #A-14
                </span>{' '}
                is up next in <span className="font-bold text-emerald-300">~4 min</span>. Please head
                to <span className="font-bold text-white">Cabin 2</span>.
              </p>
            </div>

            {/* Walk-in Check-in Badge */}
            <div className="journey-stage-enter flex items-center justify-between gap-3 rounded-2xl border border-white/16 bg-white/10 px-4 py-3">
              <div className="flex items-center gap-2.5">
                <span className="grid h-9 w-9 shrink-0 place-items-center rounded-xl bg-emerald-400/20 text-emerald-300">
                  <UserCheck className="h-4 w-4" />
                </span>
                <div>
                  <div className="text-xs font-extrabold text-white">Walk-In Checked In</div>
                  <div className="flex items-center gap-1 text-[11px] text-white/70">
                    <MapPin className="h-3 w-3 text-[#7BE8F4]" />
                    Arrived right on time · Zero lobby wait
                  </div>
                </div>
              </div>
              <span className="inline-flex items-center gap-1 rounded-full bg-emerald-400/20 px-2.5 py-1 text-[10.5px] font-bold text-emerald-300">
                <CheckCircle2 className="h-3 w-3" />
                Next
              </span>
            </div>
          </div>
        )}

        {activeStep === 3 && (
          <div key="stage-consult" data-testid="preview-stage-consult" className="space-y-3.5">
            {/* Now Calling Doctor Cabin Status Card */}
            <div
              className={`journey-stage-enter relative overflow-hidden rounded-2xl border border-[#6EE7F5]/60 bg-gradient-to-br from-[#163999]/90 via-[#124D9E]/85 to-[#0B7C9E]/85 p-4 shadow-[0_16px_36px_-14px_rgba(18,191,208,0.5)] ${
                !reducedMotion ? 'journey-cabin-pulse' : ''
              }`}
            >
              <div className="flex items-center justify-between gap-2">
                <span className="inline-flex items-center gap-1.5 text-[10.5px] font-extrabold uppercase tracking-[0.16em] text-[#7BE8F4]">
                  <span
                    className={`h-2 w-2 rounded-full bg-emerald-400 shadow-[0_0_8px_#34D399] ${
                      !reducedMotion ? 'live-dot' : ''
                    }`}
                  />
                  Now Calling
                </span>
                <span className="rounded-lg border border-white/20 bg-white/12 px-2 py-0.5 text-[11px] font-bold text-white">
                  Cabin 2
                </span>
              </div>

              <div className="mt-3 flex items-end justify-between gap-3">
                <div>
                  <div className="font-mono text-4xl font-extrabold leading-none tracking-tight text-white">
                    #A-14
                  </div>
                  <div className="mt-1.5 text-xs font-semibold text-white/85">
                    Aarav Mehta · Dr. Ananya Sharma
                  </div>
                </div>
                <span className="inline-flex items-center gap-1.5 rounded-xl bg-emerald-400/20 px-3 py-1.5 text-xs font-extrabold text-emerald-200 ring-1 ring-emerald-300/40">
                  <Stethoscope className="h-3.5 w-3.5" />
                  In Consultation
                </span>
              </div>
            </div>

            {/* OPD Completion & Analytics Strip */}
            <div className="journey-stage-enter grid grid-cols-3 gap-2 text-center">
              {[
                { label: 'Actual Wait', value: '4 min' },
                { label: 'Status', value: 'On Time' },
                { label: 'OPD Log', value: 'Synced' },
              ].map((stat) => (
                <div
                  key={stat.label}
                  className="rounded-xl border border-white/14 bg-white/8 px-2 py-2"
                >
                  <div className="text-[10px] font-semibold text-white/60">{stat.label}</div>
                  <div className="mt-0.5 text-xs font-extrabold text-[#7BE8F4]">{stat.value}</div>
                </div>
              ))}
            </div>
          </div>
        )}
      </div>

      {/* Preview Footer: Mini Step Dots */}
      <div className="relative z-10 flex items-center justify-between border-t border-white/12 pt-3 text-[11px] text-white/65">
        <span>Sample patient flow</span>
        <div className="flex items-center gap-1.5">
          {JOURNEY_STEPS.map((s, idx) => (
            <span
              key={s.step}
              className={`h-1.5 rounded-full transition-all duration-300 ${
                idx === activeStep
                  ? 'w-5 bg-[#6EE7F5]'
                  : idx < activeStep
                    ? 'w-2 bg-[#6EE7F5]/55'
                    : 'w-1.5 bg-white/25'
              }`}
            />
          ))}
        </div>
      </div>
    </div>
  );
}

export function PatientJourneySection() {
  const sectionRef = useRef<HTMLElement | null>(null);
  const avatarTrackRef = useRef<HTMLDivElement | null>(null);
  const avatarMoverRef = useRef<HTMLDivElement | null>(null);
  const trackFillRef = useRef<HTMLDivElement | null>(null);
  const desktopTriggerRef = useRef<ScrollTrigger | null>(null);
  const scrollTweenRef = useRef<gsap.core.Tween | null>(null);
  const activeStepRef = useRef(0);

  const [activeStep, setActiveStep] = useState(0);
  const [prefersReducedMotion, setPrefersReducedMotion] = useState(false);

  // Sync OS prefers-reduced-motion media query
  useEffect(() => {
    if (typeof window === 'undefined' || !window.matchMedia) return;
    const mediaQuery = window.matchMedia('(prefers-reduced-motion: reduce)');
    const update = () => setPrefersReducedMotion(mediaQuery.matches);
    update();
    mediaQuery.addEventListener('change', update);
    return () => mediaQuery.removeEventListener('change', update);
  }, []);

  const moveAvatarToProgress = useCallback(
    (progress: number, instant = false) => {
      const clamped = Math.max(0, Math.min(1, progress));
      const pct = `${clamped * 100}%`;

      if (avatarMoverRef.current) {
        if (instant || prefersReducedMotion) {
          gsap.set(avatarMoverRef.current, { left: pct });
        } else {
          gsap.to(avatarMoverRef.current, {
            left: pct,
            duration: 0.45,
            ease: 'power2.out',
            overwrite: 'auto',
          });
        }
      }

      if (trackFillRef.current) {
        if (instant || prefersReducedMotion) {
          gsap.set(trackFillRef.current, { scaleX: clamped });
        } else {
          gsap.to(trackFillRef.current, {
            scaleX: clamped,
            duration: 0.45,
            ease: 'power2.out',
            overwrite: 'auto',
          });
        }
      }
    },
    [prefersReducedMotion],
  );

  // Clicking any step card, milestone node, or keyword pill navigates directly to that stage
  const handleSelectStep = useCallback(
    (idx: number) => {
      const clampedIdx = Math.max(0, Math.min(JOURNEY_STEPS.length - 1, idx));
      const targetProgress = clampedIdx / (JOURNEY_STEPS.length - 1);
      const desktopTrigger = desktopTriggerRef.current;

      if (desktopTrigger && typeof window !== 'undefined') {
        const targetScroll =
          desktopTrigger.start + targetProgress * (desktopTrigger.end - desktopTrigger.start);

        scrollTweenRef.current?.kill();
        const scrollState = { y: window.scrollY };
        scrollTweenRef.current = gsap.to(scrollState, {
          y: targetScroll,
          duration: 0.6,
          ease: 'power2.inOut',
          onUpdate: () => {
            window.scrollTo(0, scrollState.y);
          },
          onComplete: () => {
            scrollTweenRef.current = null;
          },
        });
        return;
      }

      activeStepRef.current = clampedIdx;
      setActiveStep(clampedIdx);
      moveAvatarToProgress(targetProgress, prefersReducedMotion);
    },
    [moveAvatarToProgress, prefersReducedMotion],
  );

  // Keep avatar aligned when reduced-motion toggles or on initial mount
  useEffect(() => {
    if (desktopTriggerRef.current) return;
    moveAvatarToProgress(activeStepRef.current / (JOURNEY_STEPS.length - 1), true);
  }, [moveAvatarToProgress]);

  // GSAP ScrollTrigger choreography (desktop pinned scrub + snap, mobile subtle reveals, disabled for reduced motion)
  useEffect(() => {
    if (prefersReducedMotion || !sectionRef.current) {
      desktopTriggerRef.current = null;
      return;
    }

    const cancelClickScroll = () => {
      if (scrollTweenRef.current) {
        scrollTweenRef.current.kill();
        scrollTweenRef.current = null;
      }
    };

    const getHeaderOffset = () => {
      if (typeof document === 'undefined') return 72;
      const header = document.querySelector('header');
      return header ? Math.ceil(header.getBoundingClientRect().height) : 72;
    };

    const mm = gsap.matchMedia();

    // Desktop: pinned ScrollTrigger timeline with generous per-stage scroll distance and smooth snapping
    mm.add('(min-width: 1024px)', () => {
      const sectionEl = sectionRef.current;
      const avatarEl = avatarMoverRef.current;
      const fillEl = trackFillRef.current;
      if (!sectionEl || !avatarEl || !fillEl) return;

      const stepCount = JOURNEY_STEPS.length;
      const snapPoints = JOURNEY_STEPS.map((_, idx) => idx / (stepCount - 1));

      const tl = gsap.timeline({
        onUpdate: () => {
          const p = tl.progress();
          const stepIdx = Math.min(
            stepCount - 1,
            Math.max(0, Math.round(p * (stepCount - 1))),
          );
          if (stepIdx !== activeStepRef.current) {
            activeStepRef.current = stepIdx;
            setActiveStep(stepIdx);
          }
        },
        scrollTrigger: {
          trigger: sectionEl,
          start: () => `top ${getHeaderOffset()}px`,
          end: () => `+=${Math.max(2100, Math.round(window.innerHeight * 2.5))}`,
          pin: true,
          pinSpacing: true,
          anticipatePin: 1,
          scrub: 0.6,
          invalidateOnRefresh: true,
          snap: {
            snapTo: snapPoints,
            duration: { min: 0.2, max: 0.45 },
            delay: 0.12,
            ease: 'power2.out',
            inertia: false,
          },
        },
      });

      tl.fromTo(avatarEl, { left: '0%' }, { left: '100%', ease: 'none', duration: 1 }, 0);
      tl.fromTo(fillEl, { scaleX: 0 }, { scaleX: 1, ease: 'none', duration: 1 }, 0);

      desktopTriggerRef.current = tl.scrollTrigger ?? null;

      window.addEventListener('wheel', cancelClickScroll, { passive: true });
      window.addEventListener('touchstart', cancelClickScroll, { passive: true });

      if (typeof document !== 'undefined' && document.fonts?.ready) {
        document.fonts.ready.then(() => ScrollTrigger.refresh());
      }

      return () => {
        cancelClickScroll();
        window.removeEventListener('wheel', cancelClickScroll);
        window.removeEventListener('touchstart', cancelClickScroll);
        desktopTriggerRef.current = null;
        tl.scrollTrigger?.kill();
        tl.kill();
      };
    });

    // Mobile & Tablet: no pinning; subtle one-time card entrance reveals while preserving click-to-switch stages
    mm.add('(max-width: 1023px)', () => {
      desktopTriggerRef.current = null;
      moveAvatarToProgress(activeStepRef.current / (JOURNEY_STEPS.length - 1), true);

      const cards = gsap.utils.toArray<HTMLElement>('.journey-step-card', sectionRef.current);
      const tweens: gsap.core.Tween[] = [];

      cards.forEach((card) => {
        const tween = gsap.fromTo(
          card,
          { opacity: 0.85, y: 14 },
          {
            opacity: 1,
            y: 0,
            duration: 0.38,
            ease: 'power2.out',
            clearProps: 'transform',
            scrollTrigger: {
              trigger: card,
              start: 'top 86%',
              once: true,
            },
          },
        );
        tweens.push(tween);
      });

      return () => {
        tweens.forEach((t) => {
          t.scrollTrigger?.kill();
          t.kill();
        });
      };
    });

    return () => {
      cancelClickScroll();
      desktopTriggerRef.current = null;
      mm.revert();
    };
  }, [prefersReducedMotion, moveAvatarToProgress]);

  return (
    <section
      id="workflow"
      ref={sectionRef}
      data-testid="patient-journey-section"
      className="scroll-mt-[72px] py-12 lg:flex lg:min-h-[min(calc(100svh-72px),680px)] lg:items-center lg:py-3"
    >
      <div className="mx-auto w-full max-w-7xl px-4 sm:px-6 lg:px-8">
        <div className="relative overflow-hidden rounded-[32px] border border-white/85 bg-gradient-to-br from-[#10235D] via-[#172C83] to-[#0A4D8C] p-6 text-white shadow-[0_30px_70px_-24px_rgba(16,35,93,0.45)] sm:p-8 lg:px-8 lg:py-6 xl:px-10 xl:py-7">
          {/* Subtle ambient radial highlights */}
          <div
            aria-hidden="true"
            className="pointer-events-none absolute -left-24 top-0 h-72 w-72 rounded-full bg-[#315CEB]/25 blur-3xl"
          />
          <div
            aria-hidden="true"
            className="pointer-events-none absolute -bottom-24 right-0 h-80 w-80 rounded-full bg-[#12BFD0]/20 blur-3xl"
          />

          {/* Top Header Row */}
          <div className="relative z-10 flex flex-col justify-between gap-3 lg:flex-row lg:items-end">
            <div className="max-w-3xl">
              {/* Interactive Know · Plan · Arrive · Consult Keyword Trail */}
              <div
                className="flex flex-wrap items-center gap-1.5 text-[11.5px] font-bold uppercase tracking-[0.18em]"
                role="tablist"
                aria-label="Patient journey stages"
              >
                {JOURNEY_STEPS.map((item, idx) => {
                  const isActive = idx === activeStep;
                  const isCompleted = idx < activeStep;
                  return (
                    <span key={item.step} className="inline-flex items-center gap-1.5">
                      <button
                        type="button"
                        role="tab"
                        aria-selected={isActive}
                        data-testid={`journey-keyword-${item.keyword.toLowerCase()}`}
                        onClick={() => handleSelectStep(idx)}
                        className={`rounded-full px-2 py-0.5 transition-all ${
                          isActive
                            ? 'bg-[#6EE7F5]/20 text-[#7BE8F4] ring-1 ring-[#6EE7F5]/60'
                            : isCompleted
                              ? 'text-[#6EE7F5]/85 hover:text-white'
                              : 'text-white/55 hover:text-white/90'
                        }`}
                      >
                        {item.keyword}
                      </button>
                      {idx < JOURNEY_STEPS.length - 1 && (
                        <span aria-hidden="true" className="text-white/35">
                          ·
                        </span>
                      )}
                    </span>
                  );
                })}
              </div>

              <h2 className="mt-1.5 text-2xl font-extrabold tracking-tight sm:text-3xl lg:text-[28px] lg:leading-tight xl:text-[32px]">
                Designed Around Every Step of the Patient Journey
              </h2>
            </div>

            <div className="inline-flex w-fit shrink-0 items-center gap-2 rounded-full border border-white/18 bg-white/10 px-3.5 py-1.5 text-xs font-semibold text-white/85 backdrop-blur-md">
              <span className="h-2 w-2 rounded-full bg-[#6EE7F5]" />
              <span>
                {prefersReducedMotion ? 'Select a stage' : 'Scroll or click a step'} ·{' '}
                <strong className="font-mono text-[#7BE8F4]">
                  {JOURNEY_STEPS[activeStep].step}
                </strong>
                /04
              </span>
            </div>
          </div>

          {/* 4-Stop Animated Patient Journey Track */}
          <div className="relative z-10 mt-5 rounded-2xl border border-white/14 bg-white/[0.06] px-3 pb-3 pt-[94px] backdrop-blur-md sm:px-6 sm:pb-3.5 sm:pt-[98px] lg:mt-4 lg:pt-[96px]">
            <div ref={avatarTrackRef} className="relative mx-7 sm:mx-12 lg:mx-14">
              {/* Base Track Rail */}
              <div className="h-2 w-full overflow-hidden rounded-full bg-white/15">
                <div
                  ref={trackFillRef}
                  data-testid="journey-track-fill"
                  className="h-full w-full origin-left rounded-full bg-gradient-to-r from-[#38BDF8] via-[#12BFD0] to-[#7BE8F4] shadow-[0_0_16px_rgba(123,232,244,0.65)]"
                  style={{ transform: 'scaleX(0)' }}
                />
              </div>

              {/* Gliding Patient Avatar */}
              <div
                ref={avatarMoverRef}
                data-testid="patient-avatar"
                className="pointer-events-none absolute -top-[82px] z-20 -translate-x-1/2 sm:-top-[84px]"
                style={{ left: '0%' }}
              >
                <PatientAvatarSvg
                  activeStep={activeStep}
                  reducedMotion={prefersReducedMotion}
                />
              </div>

              {/* 4 Milestone Stop Nodes — centered at exact 0%, 33.33%, 66.67%, 100% track coordinates */}
              <div className="relative -mt-[14px] h-[54px] sm:h-[58px]">
                {JOURNEY_STEPS.map((item, idx) => {
                  const isActive = idx === activeStep;
                  const isReached = idx <= activeStep;
                  const leftPct = `${(idx / (JOURNEY_STEPS.length - 1)) * 100}%`;
                  return (
                    <button
                      key={item.step}
                      type="button"
                      onClick={() => handleSelectStep(idx)}
                      aria-label={`Jump to step ${item.step}: ${item.keyword}`}
                      data-testid={`journey-stop-${item.step}`}
                      style={{ left: leftPct }}
                      className="group absolute top-0 flex -translate-x-1/2 flex-col items-center focus:outline-none"
                    >
                      <span
                        className={`grid h-5 w-5 place-items-center rounded-full border-2 transition-all duration-300 ${
                          isActive
                            ? 'scale-125 border-white bg-[#6EE7F5] text-[#10235D] shadow-[0_0_14px_rgba(110,231,245,0.9)]'
                            : isReached
                              ? 'border-[#7BE8F4] bg-[#12BFD0] text-[#10235D]'
                              : 'border-white/40 bg-[#142A75] text-transparent group-hover:border-white/80'
                        }`}
                      >
                        {idx < activeStep && <Check className="h-3 w-3 stroke-[3]" />}
                      </span>
                      <span
                        className={`mt-1.5 font-mono text-[10px] font-bold transition-colors ${
                          isActive ? 'text-[#7BE8F4]' : 'text-white/55 group-hover:text-white/85'
                        }`}
                      >
                        {item.step}
                      </span>
                      <span
                        className={`whitespace-nowrap text-[11px] font-bold transition-colors sm:text-xs ${
                          isActive ? 'text-white' : 'text-white/65 group-hover:text-white'
                        }`}
                      >
                        {item.keyword}
                      </span>
                    </button>
                  );
                })}
              </div>
            </div>
          </div>

          {/* Interactive 4 Steps + Live Preview Card */}
          <div className="relative z-10 mt-5 grid gap-4 lg:mt-4 lg:grid-cols-12 lg:items-stretch">
            {/* Left: 4 Clickable Step Cards */}
            <div className="grid gap-3 sm:grid-cols-2 lg:col-span-7">
              {JOURNEY_STEPS.map((item, idx) => {
                const Icon = item.icon;
                const isActive = idx === activeStep;
                const isCompleted = idx < activeStep;

                return (
                  <button
                    key={item.step}
                    type="button"
                    aria-pressed={isActive}
                    data-testid={`journey-step-${item.step}`}
                    onClick={() => handleSelectStep(idx)}
                    className={`journey-step-card group flex flex-col rounded-2xl border p-3.5 text-left backdrop-blur-md transition-all duration-300 xl:p-4 ${
                      isActive
                        ? 'border-[#6EE7F5]/75 bg-white/16 shadow-[0_18px_38px_-16px_rgba(18,191,208,0.45)] ring-1 ring-[#6EE7F5]/35'
                        : 'border-white/16 bg-white/[0.08] hover:border-white/30 hover:bg-white/[0.12]'
                    }`}
                  >
                    <div className="flex w-full items-center justify-between">
                      <span
                        className={`grid h-9 w-9 place-items-center rounded-xl transition-colors ${
                          isActive
                            ? 'bg-gradient-to-br from-[#12BFD0] to-[#38BDF8] text-[#0B1C4E] shadow-[0_6px_16px_-4px_rgba(18,191,208,0.65)]'
                            : 'bg-white/14 text-[#7BE8F4]'
                        }`}
                      >
                        <Icon className="h-[18px] w-[18px]" />
                      </span>
                      <div className="flex items-center gap-1.5">
                        {isCompleted && (
                          <span className="grid h-5 w-5 place-items-center rounded-full bg-emerald-400/20 text-emerald-300">
                            <Check className="h-3 w-3 stroke-[3]" />
                          </span>
                        )}
                        <span
                          className={`font-mono text-xs font-bold ${
                            isActive ? 'text-[#7BE8F4]' : 'text-white/55'
                          }`}
                        >
                          {item.step}
                        </span>
                      </div>
                    </div>

                    <div
                      className={`mt-2.5 text-xs font-extrabold uppercase tracking-[0.16em] ${
                        isActive ? 'text-[#7BE8F4]' : 'text-[#7BE8F4]/75'
                      }`}
                    >
                      {item.keyword}
                    </div>
                    <h3 className="mt-0.5 text-[15px] font-bold text-white">{item.title}</h3>
                    <p className="mt-1 text-[12.5px] leading-snug text-white/78">
                      {item.description}
                    </p>
                  </button>
                );
              })}
            </div>

            {/* Right: Live Animated Stage Preview */}
            <div className="lg:col-span-5">
              <StagePreviewCard
                activeStep={activeStep}
                reducedMotion={prefersReducedMotion}
              />
            </div>
          </div>
        </div>
      </div>
    </section>
  );
}
