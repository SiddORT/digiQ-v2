import { useCallback, useEffect, useRef, useState } from 'react';
import gsap from 'gsap';
import { ScrollTrigger } from 'gsap/ScrollTrigger';
import {
  BellRing,
  CalendarCheck2,
  Check,
  Clock,
  QrCode,
  Stethoscope,
  Ticket,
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
  imageFile: string;
  imageAlt: string;
  imageCaption: string;
  imagePosition: string;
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
    imageFile: 'journey-know.jpg',
    imageAlt:
      'Patient scanning a clinic QR standee on a smartphone to view live doctor availability',
    imageCaption: 'Instant QR scan reveals real-time doctor availability with no app download.',
    imagePosition: 'object-center',
    icon: QrCode,
  },
  {
    step: '02',
    keyword: 'Plan',
    title: 'Book Token & Arrival Time',
    description:
      'DigiQ assigns a live token number and calculates a recommended arrival time based on queue speed.',
    cueLabel: 'Token #A-14',
    imageFile: 'journey-plan.jpg',
    imageAlt:
      'Patient relaxing at home while checking a confirmed digital queue token and recommended arrival time on their phone',
    imageCaption: 'Live digital token and recommended arrival time calculated from queue pace.',
    imagePosition: 'object-[center_22%]',
    icon: CalendarCheck2,
  },
  {
    step: '03',
    keyword: 'Arrive',
    title: 'Walk In Right on Time',
    description:
      'Patients skip crowded lobbies and check in just before their turn, notified via SMS, WhatsApp, or email.',
    cueLabel: 'Turn Near',
    imageFile: 'journey-arrive.jpg',
    imageAlt:
      'Patient walking into an uncrowded modern clinic right on time after receiving a turn-near notification',
    imageCaption: 'Timely SMS, WhatsApp, or email alerts let patients walk into a calm lobby.',
    imagePosition: 'object-[center_20%]',
    icon: Clock,
  },
  {
    step: '04',
    keyword: 'Consult',
    title: 'Seamless Doctor Consultation',
    description:
      'Doctors and front-desk staff call tokens in one click while DigiQ tracks completion and OPD analytics.',
    cueLabel: 'In Cabin 2',
    imageFile: 'journey-consult.jpg',
    imageAlt:
      'Doctor in a white coat with a stethoscope consulting warmly with a patient inside a modern clinic cabin',
    imageCaption: 'One-click token calling in cabin with automated completion and OPD analytics.',
    imagePosition: 'object-[center_22%]',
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

function StageImageShowcase({ activeStep, reducedMotion }: { activeStep: number; reducedMotion: boolean }) {
  const baseUrl = import.meta.env.BASE_URL || '/';
  const current = JOURNEY_STEPS[activeStep];

  // Eagerly warm browser image cache for all four stage images
  useEffect(() => {
    if (typeof window === 'undefined') return;
    JOURNEY_STEPS.forEach((step) => {
      const img = new window.Image();
      img.src = `${baseUrl}${step.imageFile}`;
    });
  }, [baseUrl]);

  return (
    <div
      data-testid="patient-journey-preview"
      className="relative flex h-full min-h-[280px] flex-col overflow-hidden rounded-3xl border border-white/22 bg-[#0B1C4E]/80 shadow-[inset_0_1px_0_rgba(255,255,255,0.22),0_22px_48px_-18px_rgba(5,14,46,0.75)] sm:min-h-[340px] lg:min-h-0"
    >
      {/* Stacked preloaded stage images for flicker-free transitions */}
      <div className="relative flex-1 overflow-hidden">
        {JOURNEY_STEPS.map((item, idx) => {
          const isActive = idx === activeStep;
          return (
            <img
              key={item.step}
              src={`${baseUrl}${item.imageFile}`}
              alt={item.imageAlt}
              loading="eager"
              decoding="async"
              aria-hidden={!isActive}
              data-testid={isActive ? `preview-stage-${item.keyword.toLowerCase()}` : undefined}
              className={`absolute inset-0 h-full w-full object-cover ${item.imagePosition} ${
                reducedMotion
                  ? ''
                  : 'transition-[opacity,transform] duration-500 ease-out'
              } ${
                isActive
                  ? 'z-10 scale-100 opacity-100'
                  : reducedMotion
                    ? 'pointer-events-none z-0 opacity-0'
                    : 'pointer-events-none z-0 scale-[1.03] opacity-0'
              }`}
            />
          );
        })}

        {/* Top floating stage badge & cue pill */}
        <div className="pointer-events-none absolute inset-x-0 top-0 z-20 flex items-center justify-between gap-2 bg-gradient-to-b from-[#08153B]/75 via-[#08153B]/30 to-transparent p-3.5 sm:p-4">
          <div className="inline-flex items-center gap-2 rounded-full border border-white/20 bg-[#0B1C4E]/80 px-3 py-1 backdrop-blur-md">
            <span className="inline-flex h-2 w-2 rounded-full bg-[#6EE7F5] shadow-[0_0_8px_#6EE7F5]" />
            <span className="text-[11px] font-bold uppercase tracking-[0.14em] text-[#7BE8F4]">
              Step {current.step} · {current.keyword}
            </span>
          </div>

          <div className="inline-flex items-center gap-1.5 rounded-full border border-[#7BE8F4]/35 bg-[#0B1C4E]/80 px-2.5 py-1 text-[11px] font-bold text-white backdrop-blur-md">
            {activeStep === 0 && <QrCode className="h-3 w-3 text-[#6EE7F5]" />}
            {activeStep === 1 && <Ticket className="h-3 w-3 text-[#6EE7F5]" />}
            {activeStep === 2 && <BellRing className="h-3 w-3 text-emerald-300" />}
            {activeStep === 3 && <Stethoscope className="h-3 w-3 text-emerald-300" />}
            <span>{current.cueLabel}</span>
          </div>
        </div>

        {/* Bottom caption scrim */}
        <div className="pointer-events-none absolute inset-x-0 bottom-0 z-20 bg-gradient-to-t from-[#08153B]/95 via-[#08153B]/75 to-transparent px-4 pb-3.5 pt-12 sm:px-5 sm:pb-4">
          <div className="flex items-end justify-between gap-4">
            <div className="min-w-0">
              <div className="text-[15px] font-extrabold leading-snug text-white sm:text-base">
                {current.title}
              </div>
              <p className="mt-0.5 text-xs leading-snug text-white/85 sm:text-[13px]">
                {current.imageCaption}
              </p>
            </div>

            <div className="mb-0.5 flex shrink-0 items-center gap-1.5" aria-hidden="true">
              {JOURNEY_STEPS.map((s, idx) => (
                <span
                  key={s.step}
                  className={`h-1.5 rounded-full ${
                    reducedMotion ? '' : 'transition-all duration-300'
                  } ${
                    idx === activeStep
                      ? 'w-5 bg-[#6EE7F5]'
                      : idx < activeStep
                        ? 'w-2 bg-[#6EE7F5]/60'
                        : 'w-1.5 bg-white/30'
                  }`}
                />
              ))}
            </div>
          </div>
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

          {/* Vertical 4 Steps (Left) + Synchronized Stage Image Showcase (Right) */}
          <div className="relative z-10 mt-5 grid gap-4 lg:mt-4 lg:grid-cols-12 lg:items-stretch lg:gap-5">
            {/* Left: Single-Column Vertical Stack of 4 Clickable Step Rows */}
            <div className="flex flex-col gap-2.5 lg:col-span-6">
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
                    className={`journey-step-card group relative flex items-start gap-3.5 rounded-2xl border px-3.5 py-2.5 text-left backdrop-blur-md transition-all duration-300 xl:px-4 xl:py-3 ${
                      isActive
                        ? 'border-[#6EE7F5]/75 bg-white/16 shadow-[0_14px_32px_-16px_rgba(18,191,208,0.5)] ring-1 ring-[#6EE7F5]/35'
                        : isCompleted
                          ? 'border-[#6EE7F5]/25 bg-white/[0.09] hover:border-white/35 hover:bg-white/[0.13]'
                          : 'border-white/14 bg-white/[0.06] hover:border-white/28 hover:bg-white/[0.11]'
                    }`}
                  >
                    {/* Step Icon Tile */}
                    <span
                      className={`mt-0.5 grid h-9 w-9 shrink-0 place-items-center rounded-xl transition-colors ${
                        isActive
                          ? 'bg-gradient-to-br from-[#12BFD0] to-[#38BDF8] text-[#0B1C4E] shadow-[0_6px_16px_-4px_rgba(18,191,208,0.65)]'
                          : isCompleted
                            ? 'bg-[#12BFD0]/25 text-[#7BE8F4]'
                            : 'bg-white/12 text-[#7BE8F4]/80 group-hover:text-[#7BE8F4]'
                      }`}
                    >
                      <Icon className="h-[18px] w-[18px]" />
                    </span>

                    {/* Step Content */}
                    <div className="min-w-0 flex-1">
                      <div className="flex items-center justify-between gap-2">
                        <div className="flex items-center gap-2">
                          <span
                            className={`font-mono text-[11px] font-bold ${
                              isActive
                                ? 'text-[#7BE8F4]'
                                : isCompleted
                                  ? 'text-[#6EE7F5]/80'
                                  : 'text-white/50'
                            }`}
                          >
                            {item.step}
                          </span>
                          <span
                            className={`text-[11px] font-extrabold uppercase tracking-[0.16em] ${
                              isActive
                                ? 'text-[#7BE8F4]'
                                : isCompleted
                                  ? 'text-[#7BE8F4]/85'
                                  : 'text-[#7BE8F4]/65'
                            }`}
                          >
                            {item.keyword}
                          </span>
                        </div>

                        {isCompleted && (
                          <span
                            aria-label="Completed stage"
                            className="inline-flex h-5 w-5 shrink-0 items-center justify-center rounded-full bg-emerald-400/20 text-emerald-300"
                          >
                            <Check className="h-3 w-3 stroke-[3]" />
                          </span>
                        )}
                        {isActive && (
                          <span className="inline-flex items-center gap-1 rounded-full bg-[#6EE7F5]/20 px-2 py-0.5 text-[10px] font-bold text-[#7BE8F4]">
                            Active
                          </span>
                        )}
                      </div>

                      <h3 className="mt-0.5 text-[14.5px] font-bold leading-snug text-white">
                        {item.title}
                      </h3>
                      <p className="mt-0.5 text-[12px] leading-snug text-white/75">
                        {item.description}
                      </p>
                    </div>
                  </button>
                );
              })}
            </div>

            {/* Right: Synchronized Stage Image Showcase */}
            <div className="lg:col-span-6">
              <StageImageShowcase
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
