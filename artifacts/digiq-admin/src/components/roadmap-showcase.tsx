import { useCallback, useEffect, useRef, useState } from 'react';
import { motion, useReducedMotion } from 'framer-motion';
import {
  ArrowRight,
  BellRing,
  CheckCircle2,
  ChevronLeft,
  ChevronRight,
  ClipboardList,
  FileSpreadsheet,
  FileText,
  FlaskConical,
  History,
  Printer,
  Receipt,
  Share2,
  Sparkles,
  Stethoscope,
} from 'lucide-react';

interface RoadmapFeature {
  id: string;
  title: string;
  status: 'Up Next' | 'Planned';
  description: string;
  highlights: string[];
  icon: typeof ClipboardList;
  iconBg: string;
  iconColor: string;
}

const UPCOMING_FEATURES: RoadmapFeature[] = [
  {
    id: 'visit-history',
    title: 'Patient Visit History & Clinical Notes',
    status: 'Up Next',
    description:
      'Longitudinal visit timelines that bring vitals, diagnoses, and consultation notes together for full clinical context before every appointment.',
    highlights: ['Vitals & chief complaints', 'Diagnosis timeline', 'Structured OPD notes'],
    icon: ClipboardList,
    iconBg: 'bg-[#EEF4FF] border-[#CFE0FD]',
    iconColor: 'text-[#315CEB]',
  },
  {
    id: 'followup-reminders',
    title: 'Automated Follow-Up Reminders',
    status: 'Up Next',
    description:
      'Schedule next-visit reminders from the consultation screen and nudge patients via SMS or WhatsApp so care plans stay on track.',
    highlights: ['SMS & WhatsApp nudges', 'Custom review intervals', 'One-tap rebooking link'],
    icon: BellRing,
    iconBg: 'bg-[#E6FAFC] border-[#B6EAF1]',
    iconColor: 'text-[#0B8E9B]',
  },
  {
    id: 'opd-billing',
    title: 'OPD Billing & Instant Receipts',
    status: 'Planned',
    description:
      'Generate consultation invoices at checkout, track cash, UPI, and card payments, and share clean digital receipts immediately.',
    highlights: ['Consultation invoicing', 'UPI, card & cash tracking', 'Shareable PDF receipts'],
    icon: Receipt,
    iconBg: 'bg-[#EBF5FF] border-[#C4E1FD]',
    iconColor: 'text-[#087DE5]',
  },
  {
    id: 'lab-reports',
    title: 'Lab Reports & Visit Attachments',
    status: 'Planned',
    description:
      'Attach diagnostic reports, imaging scans, and test orders to each patient record to compare results across visits without paper folders.',
    highlights: ['Diagnostic report uploads', 'Test order tracking', 'Linked to patient visits'],
    icon: FlaskConical,
    iconBg: 'bg-[#EFF1FF] border-[#D3D8FD]',
    iconColor: 'text-[#4F46E5]',
  },
];

const FLAGSHIP_CAPABILITIES = [
  'Create structured digital prescriptions in seconds during OPD visits',
  'Store every prescription inside the patient record for instant recall',
  'Print branded clinic Rx sheets or share via WhatsApp, SMS, or PDF',
  'Review a patient’s full prescription history across past clinic visits',
];

function StatusBadge({ status }: { status: 'Up Next' | 'Planned' }) {
  const isUpNext = status === 'Up Next';
  return (
    <span
      className={`inline-flex items-center gap-1.5 rounded-full border px-2 py-0.5 text-[10.5px] font-bold tracking-wide ${
        isUpNext
          ? 'border-[#9BE4EE] bg-[#E6FAFC]/90 text-[#0B7C88]'
          : 'border-[#C5D9FA] bg-[#EDF4FF]/90 text-[#1D42A6]'
      }`}
    >
      <span
        aria-hidden="true"
        className={`h-1.5 w-1.5 rounded-full ${isUpNext ? 'bg-[#12BFD0]' : 'bg-[#315CEB]'}`}
      />
      {status}
    </span>
  );
}

export function RoadmapShowcase() {
  const prefersReducedMotion = useReducedMotion();
  const carouselRef = useRef<HTMLDivElement | null>(null);
  const cardRefs = useRef<(HTMLElement | null)[]>([]);
  const [activeIndex, setActiveIndex] = useState(0);
  const [canScrollPrev, setCanScrollPrev] = useState(false);
  const [canScrollNext, setCanScrollNext] = useState(true);

  const updateCarouselState = useCallback(() => {
    const el = carouselRef.current;
    if (!el) return;

    const maxScroll = el.scrollWidth - el.clientWidth;
    setCanScrollPrev(el.scrollLeft > 4);
    setCanScrollNext(maxScroll > 4 && el.scrollLeft < maxScroll - 4);

    let closestIdx = 0;
    let minDistance = Number.POSITIVE_INFINITY;
    cardRefs.current.forEach((card, idx) => {
      if (!card) return;
      const offset = card.offsetLeft - el.offsetLeft;
      const dist = Math.abs(offset - el.scrollLeft);
      if (dist < minDistance) {
        minDistance = dist;
        closestIdx = idx;
      }
    });
    setActiveIndex(closestIdx);
  }, []);

  useEffect(() => {
    const el = carouselRef.current;
    if (!el) return;

    updateCarouselState();
    el.addEventListener('scroll', updateCarouselState, { passive: true });
    window.addEventListener('resize', updateCarouselState, { passive: true });

    return () => {
      el.removeEventListener('scroll', updateCarouselState);
      window.removeEventListener('resize', updateCarouselState);
    };
  }, [updateCarouselState]);

  const scrollToIndex = useCallback(
    (index: number) => {
      const el = carouselRef.current;
      const clamped = Math.max(0, Math.min(UPCOMING_FEATURES.length - 1, index));
      const card = cardRefs.current[clamped];
      if (!el || !card) return;

      const targetLeft = card.offsetLeft - el.offsetLeft;
      el.scrollTo({
        left: targetLeft,
        behavior: prefersReducedMotion ? 'auto' : 'smooth',
      });
    },
    [prefersReducedMotion],
  );

  const handleStep = useCallback(
    (direction: -1 | 1) => {
      const el = carouselRef.current;
      if (!el) return;
      const nextIndex = Math.max(
        0,
        Math.min(UPCOMING_FEATURES.length - 1, activeIndex + direction),
      );
      if (nextIndex !== activeIndex) {
        scrollToIndex(nextIndex);
      } else if (direction === 1 && canScrollNext) {
        el.scrollTo({
          left: el.scrollWidth,
          behavior: prefersReducedMotion ? 'auto' : 'smooth',
        });
      }
    },
    [activeIndex, canScrollNext, prefersReducedMotion, scrollToIndex],
  );

  const fadeUp = prefersReducedMotion
    ? {}
    : {
        initial: { opacity: 0.98, y: 12 },
        whileInView: { opacity: 1, y: 0 },
        viewport: { once: true, amount: 0.08 },
        transition: { duration: 0.4, ease: [0.22, 1, 0.36, 1] as const },
      };

  return (
    <section
      id="roadmap"
      data-testid="section-roadmap"
      className="roadmap-daylight-band relative scroll-mt-20 overflow-hidden border-y border-[#C5DDF8]/80 py-8 sm:py-9 lg:py-11"
    >
      {/* Soft atmospheric daylight cloud wisps matching the hero */}
      <div
        aria-hidden="true"
        className="pointer-events-none absolute -left-24 top-4 h-64 w-[380px] rounded-full bg-white/60 blur-3xl"
      />
      <div
        aria-hidden="true"
        className="pointer-events-none absolute right-[-6%] top-10 h-64 w-[420px] rounded-full bg-[#BCEEF6]/45 blur-3xl"
      />

      <div className="relative mx-auto max-w-7xl px-4 sm:px-6 lg:px-8">
        {/* Compact Header Row with Inline Early Access CTA */}
        <motion.div
          {...fadeUp}
          className="flex flex-col items-start justify-between gap-4 md:flex-row md:items-end"
        >
          <div className="max-w-2xl">
            <div className="portal-glass-pill inline-flex items-center gap-1.5 rounded-full px-3 py-1 text-[10.5px] font-bold uppercase tracking-[0.15em] text-[#172C83]">
              <Sparkles className="h-3 w-3 text-[#0FA9BC]" />
              Coming Soon · What&apos;s Next
            </div>
            <h2 className="mt-2 text-2xl font-extrabold tracking-tight text-[#10235D] sm:text-[28px] lg:text-[30px]">
              Expanding Beyond{' '}
              <span className="bg-gradient-to-r from-[#172C83] via-[#315CEB] to-[#0FA9BC] bg-clip-text text-transparent">
                Queue Management
              </span>
            </h2>
            <p className="mt-1 text-[13.5px] leading-relaxed text-[#3F5170] sm:text-[14px]">
              Connected clinical and front-desk tools so doctors and clinics can manage consultations, records, and follow-ups in one place.
            </p>
          </div>

          <div
            data-testid="roadmap-cta-banner"
            className="flex shrink-0 flex-wrap items-center gap-3"
          >
            <span className="hidden text-[12px] font-semibold text-[#4A5D7A] lg:inline">
              Want early access or have a feature request?
            </span>
            <a
              href="#enquire"
              data-testid="roadmap-early-access-cta"
              className="inline-flex shrink-0 items-center justify-center gap-1.5 rounded-xl bg-gradient-to-r from-[#172C83] via-[#315CEB] to-[#087DE5] px-4 py-2.5 text-xs font-bold text-white shadow-[0_10px_22px_-8px_rgba(49,92,235,0.58)] transition-all hover:-translate-y-0.5 hover:brightness-105 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-[#087DE5] focus-visible:ring-offset-2 focus-visible:ring-offset-[#E4F3FF] sm:text-[13px]"
            >
              Request Early Access
              <ArrowRight className="h-3.5 w-3.5" />
            </a>
          </div>
        </motion.div>

        {/* Condensed Flagship Upcoming Feature: Digital Prescriptions & Patient Records */}
        <motion.div
          {...fadeUp}
          data-testid="roadmap-flagship-card"
          className="portal-glass-panel relative mt-5 overflow-hidden rounded-2xl p-4 sm:p-5 lg:mt-6"
        >
          <div className="grid grid-cols-1 items-center gap-4 lg:grid-cols-12 lg:gap-6">
            {/* Left: Narrative & Capabilities */}
            <div className="lg:col-span-7">
              <div className="flex flex-wrap items-center gap-2">
                <StatusBadge status="Up Next" />
                <span className="inline-flex items-center gap-1.5 rounded-full border border-[#CFE0FD] bg-[#F3F8FF] px-2.5 py-0.5 text-[10.5px] font-bold uppercase tracking-[0.12em] text-[#172C83]">
                  <Stethoscope className="h-3 w-3 text-[#0B8E9B]" />
                  Flagship for Doctors
                </span>
              </div>

              <h3 className="mt-2 text-lg font-extrabold tracking-tight text-[#10235D] sm:text-[21px]">
                Digital Prescriptions &amp; Patient Records
              </h3>

              <p className="mt-1 text-[13px] leading-relaxed text-[#3F5170]">
                Move seamlessly from calling the next token to writing a clean digital prescription. Create, store, print, and share prescriptions directly from DigiQ while keeping every patient&apos;s Rx history organized across visits.
              </p>

              <ul className="mt-3 grid gap-x-4 gap-y-1.5 sm:grid-cols-2">
                {FLAGSHIP_CAPABILITIES.map((point) => (
                  <li
                    key={point}
                    className="flex items-start gap-2 text-[12px] leading-snug text-[#24375B]"
                  >
                    <CheckCircle2 className="mt-0.5 h-3.5 w-3.5 shrink-0 text-[#0FA9BC]" />
                    <span>{point}</span>
                  </li>
                ))}
              </ul>
            </div>

            {/* Right: Compact Digital Rx Preview Card */}
            <div className="lg:col-span-5">
              <div className="rounded-xl border border-[#D4E5FA] bg-gradient-to-b from-white via-[#F9FCFF] to-[#F2F8FE] p-3 text-[#10235D] shadow-[0_14px_30px_-16px_rgba(16,35,93,0.22)] sm:p-3.5">
                <div className="flex items-center justify-between gap-2 border-b border-[#DCE8FA] pb-2">
                  <div className="flex items-center gap-2">
                    <span className="grid h-7 w-7 shrink-0 place-items-center rounded-lg bg-gradient-to-br from-[#172C83] via-[#315CEB] to-[#087DE5] text-white shadow-xs">
                      <FileText className="h-3.5 w-3.5" />
                    </span>
                    <div className="min-w-0">
                      <div className="text-[11.5px] font-extrabold leading-tight text-[#10235D]">
                        Digital Rx Preview
                      </div>
                      <div className="truncate text-[10.5px] font-medium text-[#5F6F86]">
                        Dr. Meera Kulkarni · General Medicine
                      </div>
                    </div>
                  </div>
                  <span className="shrink-0 rounded-md border border-[#D4E3FA] bg-white px-1.5 py-0.5 font-mono text-[10px] font-bold text-[#172C83]">
                    Preview
                  </span>
                </div>

                {/* Patient & Visit Context */}
                <div className="mt-2 flex flex-wrap items-center justify-between gap-2 rounded-lg border border-[#E2EEFC] bg-white px-2.5 py-1.5 text-[11px]">
                  <span className="font-bold text-[#172B4D]">Rohan Deshmukh · 34M</span>
                  <span className="inline-flex items-center gap-1 font-semibold text-[#0B8E9B]">
                    <History className="h-3 w-3" />
                    3 past Rx on file
                  </span>
                </div>

                {/* Compact Sample Prescription Lines */}
                <div className="mt-2 space-y-1.5">
                  <div className="flex items-center justify-between gap-2 rounded-lg border border-[#E5EFFB] bg-white px-2.5 py-1.5">
                    <div className="min-w-0">
                      <div className="truncate text-[11.5px] font-bold text-[#10235D]">
                        Tab. Paracetamol 650mg
                      </div>
                      <div className="text-[10.5px] text-[#5F6F86]">
                        1-0-1 · After meals · 5 days
                      </div>
                    </div>
                    <span className="shrink-0 rounded bg-[#EEF5FF] px-1.5 py-0.5 text-[10px] font-bold text-[#172C83]">
                      Rx #1
                    </span>
                  </div>

                  <div className="flex items-center justify-between gap-2 rounded-lg border border-[#E5EFFB] bg-white px-2.5 py-1.5">
                    <div className="min-w-0">
                      <div className="truncate text-[11.5px] font-bold text-[#10235D]">
                        Tab. Cetirizine 10mg
                      </div>
                      <div className="text-[10.5px] text-[#5F6F86]">
                        0-0-1 · At bedtime · 5 days
                      </div>
                    </div>
                    <span className="shrink-0 rounded bg-[#EEF5FF] px-1.5 py-0.5 text-[10px] font-bold text-[#172C83]">
                      Rx #2
                    </span>
                  </div>
                </div>

                {/* Print / Share Footer Preview */}
                <div className="mt-2 flex flex-wrap items-center justify-between gap-2 border-t border-[#DCE8FA] pt-2">
                  <span className="inline-flex items-center gap-1 text-[10.5px] font-semibold text-[#5F6F86]">
                    <FileSpreadsheet className="h-3 w-3 text-[#315CEB]" />
                    Saved to Patient Record
                  </span>
                  <div className="flex items-center gap-1.5">
                    <span className="inline-flex items-center gap-1 rounded-md border border-[#D4E3FA] bg-white px-2 py-0.5 text-[10.5px] font-bold text-[#172C83]">
                      <Printer className="h-2.5 w-2.5" />
                      Print
                    </span>
                    <span className="inline-flex items-center gap-1 rounded-md bg-[#172C83] px-2 py-0.5 text-[10.5px] font-bold text-white">
                      <Share2 className="h-2.5 w-2.5" />
                      Share Rx
                    </span>
                  </div>
                </div>
              </div>
            </div>
          </div>
        </motion.div>

        {/* Four Complementary Upcoming Features: 4-col row on xl, horizontal peek-carousel below xl */}
        <div className="mt-4 lg:mt-5" role="region" aria-label="Upcoming roadmap features">
          {/* Carousel Navigation Controls (tablet & mobile only) */}
          <div className="mb-2.5 flex items-center justify-between gap-3 xl:hidden">
            <div className="flex items-center gap-2" role="tablist" aria-label="Roadmap feature slides">
              {UPCOMING_FEATURES.map((feature, idx) => {
                const isActive = activeIndex === idx;
                return (
                  <button
                    key={feature.id}
                    type="button"
                    role="tab"
                    aria-selected={isActive}
                    aria-label={`Show ${feature.title}`}
                    data-testid={`roadmap-carousel-dot-${idx}`}
                    onClick={() => scrollToIndex(idx)}
                    className={`h-2 rounded-full transition-all focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-[#087DE5] focus-visible:ring-offset-2 focus-visible:ring-offset-[#E4F3FF] ${
                      isActive
                        ? 'w-6 bg-[#172C83]'
                        : 'w-2 bg-[#172C83]/25 hover:bg-[#172C83]/45'
                    }`}
                  />
                );
              })}
            </div>

            <div className="flex items-center gap-1.5">
              <button
                type="button"
                aria-label="Previous upcoming feature"
                data-testid="roadmap-carousel-prev"
                disabled={!canScrollPrev}
                onClick={() => handleStep(-1)}
                className="grid h-7 w-7 place-items-center rounded-full border border-[#C5DDF8] bg-white/85 text-[#172C83] shadow-xs transition-colors hover:border-[#94BFEF] hover:bg-white focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-[#087DE5] disabled:cursor-not-allowed disabled:opacity-40"
              >
                <ChevronLeft className="h-3.5 w-3.5" />
              </button>
              <button
                type="button"
                aria-label="Next upcoming feature"
                data-testid="roadmap-carousel-next"
                disabled={!canScrollNext}
                onClick={() => handleStep(1)}
                className="grid h-7 w-7 place-items-center rounded-full border border-[#C5DDF8] bg-white/85 text-[#172C83] shadow-xs transition-colors hover:border-[#94BFEF] hover:bg-white focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-[#087DE5] disabled:cursor-not-allowed disabled:opacity-40"
              >
                <ChevronRight className="h-3.5 w-3.5" />
              </button>
            </div>
          </div>

          {/* Cards Track */}
          <div
            ref={carouselRef}
            data-testid="roadmap-carousel-track"
            className="flex snap-x snap-mandatory gap-3.5 overflow-x-auto pb-1 [-ms-overflow-style:none] [scrollbar-width:none] [&::-webkit-scrollbar]:hidden xl:grid xl:grid-cols-4 xl:overflow-visible xl:pb-0"
          >
            {UPCOMING_FEATURES.map((feature, idx) => {
              const Icon = feature.icon;
              return (
                <motion.article
                  key={feature.id}
                  ref={(node) => {
                    cardRefs.current[idx] = node;
                  }}
                  data-testid={`roadmap-card-${feature.id}`}
                  initial={prefersReducedMotion ? false : { opacity: 0.98, y: 10 }}
                  whileInView={{ opacity: 1, y: 0 }}
                  viewport={{ once: true, amount: 0.08 }}
                  transition={{ duration: 0.35, delay: idx * 0.04 }}
                  className="portal-glass-tile portal-glass-hover flex w-[82%] shrink-0 snap-start flex-col justify-between rounded-2xl p-3.5 sm:w-[58%] sm:p-4 md:w-[45%] lg:w-[36%] xl:w-auto xl:shrink"
                >
                  <div>
                    <div className="flex items-start justify-between gap-2">
                      <span
                        className={`grid h-8 w-8 shrink-0 place-items-center rounded-lg border ${feature.iconBg} ${feature.iconColor}`}
                      >
                        <Icon className="h-4 w-4" />
                      </span>
                      <StatusBadge status={feature.status} />
                    </div>

                    <h3 className="mt-2.5 text-[14px] font-extrabold leading-snug tracking-tight text-[#10235D]">
                      {feature.title}
                    </h3>
                    <p className="mt-1 text-[12px] leading-relaxed text-[#4A5D7A]">
                      {feature.description}
                    </p>
                  </div>

                  <div className="mt-3 flex flex-wrap gap-1 border-t border-[#D8E7FA]/80 pt-2.5">
                    {feature.highlights.map((chip) => (
                      <span
                        key={chip}
                        className="rounded-md border border-[#D7E6FA] bg-[#F3F8FF]/90 px-1.5 py-0.5 text-[10.5px] font-semibold text-[#1E3A7A]"
                      >
                        {chip}
                      </span>
                    ))}
                  </div>
                </motion.article>
              );
            })}
          </div>
        </div>
      </div>
    </section>
  );
}
