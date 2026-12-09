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
      'Longitudinal visit timelines that bring vitals, diagnoses, and consultation notes together so doctors have full clinical context before every appointment.',
    highlights: ['Vitals & chief complaints', 'Diagnosis timeline', 'Structured OPD notes'],
    icon: ClipboardList,
    iconBg: 'bg-[#315CEB]/20 border-[#7DA6FF]/30',
    iconColor: 'text-[#9CC0FF]',
  },
  {
    id: 'followup-reminders',
    title: 'Automated Follow-Up Reminders',
    status: 'Up Next',
    description:
      'Schedule next-visit reminders right from the consultation screen and let DigiQ automatically nudge patients via SMS or WhatsApp so care plans stay on track.',
    highlights: ['SMS & WhatsApp nudges', 'Custom review intervals', 'One-tap rebooking link'],
    icon: BellRing,
    iconBg: 'bg-[#12BFD0]/18 border-[#38E1F0]/30',
    iconColor: 'text-[#67E8F9]',
  },
  {
    id: 'opd-billing',
    title: 'OPD Billing & Instant Receipts',
    status: 'Planned',
    description:
      'Generate consultation invoices at checkout, track cash, UPI, and card payment modes, and share clean digital receipts with patients immediately.',
    highlights: ['Consultation invoicing', 'UPI, card & cash tracking', 'Shareable PDF receipts'],
    icon: Receipt,
    iconBg: 'bg-[#087DE5]/20 border-[#60A5FA]/30',
    iconColor: 'text-[#93C5FD]',
  },
  {
    id: 'lab-reports',
    title: 'Lab Reports & Visit Attachments',
    status: 'Planned',
    description:
      'Attach diagnostic reports, imaging scans, and test orders directly to each patient record so doctors can compare results across visits without paper folders.',
    highlights: ['Diagnostic report uploads', 'Test order tracking', 'Linked to patient visits'],
    icon: FlaskConical,
    iconBg: 'bg-[#4F46E5]/20 border-[#818CF8]/30',
    iconColor: 'text-[#A5B4FC]',
  },
];

const FLAGSHIP_CAPABILITIES = [
  'Create structured digital prescriptions in seconds during OPD consultations',
  'Store every prescription securely inside the patient record for instant recall',
  'Print branded clinic Rx sheets or share digitally via WhatsApp, SMS, or PDF',
  'Review a patient’s complete prescription history across past clinic visits',
];

function StatusBadge({ status }: { status: 'Up Next' | 'Planned' }) {
  const isUpNext = status === 'Up Next';
  return (
    <span
      className={`inline-flex items-center gap-1.5 rounded-full border px-2.5 py-1 text-[11px] font-bold tracking-wide ${
        isUpNext
          ? 'border-[#38E1F0]/35 bg-[#12BFD0]/15 text-[#7CEAF4]'
          : 'border-[#93B8FF]/30 bg-[#315CEB]/20 text-[#C2D8FF]'
      }`}
    >
      <span
        aria-hidden="true"
        className={`h-1.5 w-1.5 rounded-full ${isUpNext ? 'bg-[#38E1F0]' : 'bg-[#7DA6FF]'}`}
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
        initial: { opacity: 0.98, y: 16 },
        whileInView: { opacity: 1, y: 0 },
        viewport: { once: true, amount: 0.08 },
        transition: { duration: 0.45, ease: [0.22, 1, 0.36, 1] as const },
      };

  return (
    <section
      id="roadmap"
      data-testid="section-roadmap"
      className="scroll-mt-20 py-10 lg:py-16"
    >
      <div className="mx-auto max-w-7xl px-4 sm:px-6 lg:px-8">
        {/* Deep DigiQ Navy Contrast Band */}
        <div className="relative overflow-hidden rounded-[32px] border border-[#2C4694]/50 bg-gradient-to-br from-[#0A1638] via-[#10235D] to-[#153184] p-6 text-white shadow-[0_32px_72px_-26px_rgba(10,22,56,0.58)] ring-1 ring-inset ring-white/10 sm:p-8 lg:p-10">
          {/* Subtle atmospheric glows & faint grid lines */}
          <div
            aria-hidden="true"
            className="grid-lines pointer-events-none absolute inset-0 opacity-30"
          />
          <div
            aria-hidden="true"
            className="pointer-events-none absolute -right-24 -top-24 h-80 w-80 rounded-full bg-[#12BFD0]/20 blur-3xl"
          />
          <div
            aria-hidden="true"
            className="pointer-events-none absolute -bottom-28 -left-16 h-80 w-80 rounded-full bg-[#315CEB]/25 blur-3xl"
          />
          <div
            aria-hidden="true"
            className="pointer-events-none absolute left-1/2 top-0 h-56 w-96 -translate-x-1/2 rounded-full bg-[#087DE5]/15 blur-3xl"
          />

          <div className="relative">
            {/* Section Header */}
            <motion.div {...fadeUp} className="mx-auto max-w-2xl text-center">
              <div className="inline-flex items-center gap-2 rounded-full border border-[#67E8F9]/25 bg-white/[0.08] px-3.5 py-1.5 text-[11px] font-bold uppercase tracking-[0.16em] text-[#7CEAF4] backdrop-blur-md">
                <Sparkles className="h-3.5 w-3.5 text-[#38E1F0]" />
                Coming Soon · What&apos;s Next
              </div>
              <h2 className="mt-3.5 text-3xl font-extrabold tracking-tight text-white sm:text-4xl">
                Expanding Beyond Queue Management
              </h2>
              <p className="mt-2.5 text-[15px] leading-relaxed text-[#C7D7F2]">
                See where DigiQ is headed next. We are building connected clinical and front-desk tools so doctors and clinics can manage consultations, records, and follow-ups in one place.
              </p>
            </motion.div>

            {/* Flagship Upcoming Feature: Digital Prescriptions & Patient Records */}
            <motion.div
              {...fadeUp}
              data-testid="roadmap-flagship-card"
              className="relative mt-8 overflow-hidden rounded-[24px] border border-white/12 bg-white/[0.05] p-5 backdrop-blur-md sm:p-7 lg:mt-9 lg:p-8"
            >
              <div className="grid grid-cols-1 items-center gap-7 lg:grid-cols-12 lg:gap-9">
                {/* Left: Narrative & Capabilities */}
                <div className="lg:col-span-7">
                  <div className="flex flex-wrap items-center gap-2.5">
                    <StatusBadge status="Up Next" />
                    <span className="inline-flex items-center gap-1.5 rounded-full border border-white/15 bg-white/[0.08] px-3 py-1 text-[11px] font-bold uppercase tracking-[0.12em] text-[#E6F0FF]">
                      <Stethoscope className="h-3.5 w-3.5 text-[#67E8F9]" />
                      Flagship for Doctors
                    </span>
                  </div>

                  <h3 className="mt-3.5 text-2xl font-extrabold tracking-tight text-white sm:text-[28px]">
                    Digital Prescriptions &amp; Patient Records
                  </h3>

                  <p className="mt-2.5 text-[14.5px] leading-relaxed text-[#C9D8F2]">
                    Move seamlessly from calling the next token to writing a clean digital prescription. Doctors will create, store, print, and share prescriptions directly from DigiQ—while keeping every patient&apos;s prescription history organized across visits.
                  </p>

                  <ul className="mt-5 grid gap-2.5 sm:grid-cols-2">
                    {FLAGSHIP_CAPABILITIES.map((point) => (
                      <li
                        key={point}
                        className="flex items-start gap-2.5 text-[13px] leading-snug text-[#E4EEFD]"
                      >
                        <CheckCircle2 className="mt-0.5 h-4 w-4 shrink-0 text-[#38E1F0]" />
                        <span>{point}</span>
                      </li>
                    ))}
                  </ul>
                </div>

                {/* Right: Crisp Light Digital Rx Preview Card */}
                <div className="lg:col-span-5">
                  <div className="rounded-2xl border border-white/95 bg-gradient-to-b from-white via-[#F9FCFF] to-[#F0F7FE] p-4 text-[#10235D] shadow-[0_24px_50px_-16px_rgba(4,12,38,0.68),0_0_0_1px_rgba(255,255,255,0.22)] sm:p-5">
                    <div className="flex items-center justify-between gap-2 border-b border-[#DCE8FA] pb-3">
                      <div className="flex items-center gap-2.5">
                        <span className="grid h-9 w-9 place-items-center rounded-xl bg-gradient-to-br from-[#172C83] via-[#315CEB] to-[#087DE5] text-white shadow-xs">
                          <FileText className="h-4 w-4" />
                        </span>
                        <div>
                          <div className="text-xs font-extrabold text-[#10235D]">
                            Digital Rx Preview
                          </div>
                          <div className="text-[11px] font-medium text-[#5F6F86]">
                            Dr. Meera Kulkarni · General Medicine
                          </div>
                        </div>
                      </div>
                      <span className="rounded-lg border border-[#D4E3FA] bg-white px-2 py-0.5 font-mono text-[10.5px] font-bold text-[#172C83]">
                        Preview
                      </span>
                    </div>

                    {/* Patient & Visit Context */}
                    <div className="mt-3 flex flex-wrap items-center justify-between gap-2 rounded-xl border border-[#E2EEFC] bg-white px-3 py-2 text-[11.5px]">
                      <span className="font-bold text-[#172B4D]">Rohan Deshmukh · 34M</span>
                      <span className="inline-flex items-center gap-1 font-semibold text-[#0B8E9B]">
                        <History className="h-3.5 w-3.5" />
                        3 past Rx on file
                      </span>
                    </div>

                    {/* Sample Prescription Lines */}
                    <div className="mt-3 space-y-2">
                      <div className="flex items-center justify-between gap-3 rounded-xl border border-[#E5EFFB] bg-white px-3 py-2">
                        <div className="min-w-0">
                          <div className="truncate text-xs font-bold text-[#10235D]">
                            Tab. Paracetamol 650mg
                          </div>
                          <div className="text-[11px] text-[#5F6F86]">
                            1-0-1 · After meals · 5 days
                          </div>
                        </div>
                        <span className="shrink-0 rounded-md bg-[#EEF5FF] px-2 py-0.5 text-[10.5px] font-bold text-[#172C83]">
                          Rx #1
                        </span>
                      </div>

                      <div className="flex items-center justify-between gap-3 rounded-xl border border-[#E5EFFB] bg-white px-3 py-2">
                        <div className="min-w-0">
                          <div className="truncate text-xs font-bold text-[#10235D]">
                            Tab. Cetirizine 10mg
                          </div>
                          <div className="text-[11px] text-[#5F6F86]">
                            0-0-1 · At bedtime · 5 days
                          </div>
                        </div>
                        <span className="shrink-0 rounded-md bg-[#EEF5FF] px-2 py-0.5 text-[10.5px] font-bold text-[#172C83]">
                          Rx #2
                        </span>
                      </div>
                    </div>

                    {/* Print / Share Footer Preview */}
                    <div className="mt-3.5 flex flex-wrap items-center justify-between gap-2 border-t border-[#DCE8FA] pt-3">
                      <span className="inline-flex items-center gap-1.5 text-[11px] font-semibold text-[#5F6F86]">
                        <FileSpreadsheet className="h-3.5 w-3.5 text-[#315CEB]" />
                        Saved to Patient Record
                      </span>
                      <div className="flex items-center gap-1.5">
                        <span className="inline-flex items-center gap-1 rounded-lg border border-[#D4E3FA] bg-white px-2.5 py-1 text-[11px] font-bold text-[#172C83]">
                          <Printer className="h-3 w-3" />
                          Print
                        </span>
                        <span className="inline-flex items-center gap-1 rounded-lg bg-[#172C83] px-2.5 py-1 text-[11px] font-bold text-white">
                          <Share2 className="h-3 w-3" />
                          Share Rx
                        </span>
                      </div>
                    </div>
                  </div>
                </div>
              </div>
            </motion.div>

            {/* Four Complementary Upcoming Features: 4-col row on xl, horizontal peek-carousel below xl */}
            <div className="mt-6 lg:mt-7" role="region" aria-label="Upcoming roadmap features">
              {/* Carousel Navigation Controls (tablet & mobile only) */}
              <div className="mb-3 flex items-center justify-between gap-3 xl:hidden">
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
                        className={`h-2 rounded-full transition-all focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-[#38E1F0] focus-visible:ring-offset-2 focus-visible:ring-offset-[#10235D] ${
                          isActive
                            ? 'w-6 bg-[#38E1F0]'
                            : 'w-2 bg-white/30 hover:bg-white/55'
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
                    className="grid h-8 w-8 place-items-center rounded-full border border-white/15 bg-white/[0.08] text-white transition-colors hover:bg-white/[0.16] focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-[#38E1F0] disabled:cursor-not-allowed disabled:opacity-35"
                  >
                    <ChevronLeft className="h-4 w-4" />
                  </button>
                  <button
                    type="button"
                    aria-label="Next upcoming feature"
                    data-testid="roadmap-carousel-next"
                    disabled={!canScrollNext}
                    onClick={() => handleStep(1)}
                    className="grid h-8 w-8 place-items-center rounded-full border border-white/15 bg-white/[0.08] text-white transition-colors hover:bg-white/[0.16] focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-[#38E1F0] disabled:cursor-not-allowed disabled:opacity-35"
                  >
                    <ChevronRight className="h-4 w-4" />
                  </button>
                </div>
              </div>

              {/* Cards Track */}
              <div
                ref={carouselRef}
                data-testid="roadmap-carousel-track"
                className="flex snap-x snap-mandatory gap-4 overflow-x-auto pb-1 [-ms-overflow-style:none] [scrollbar-width:none] [&::-webkit-scrollbar]:hidden xl:grid xl:grid-cols-4 xl:overflow-visible xl:pb-0"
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
                      initial={prefersReducedMotion ? false : { opacity: 0.98, y: 12 }}
                      whileInView={{ opacity: 1, y: 0 }}
                      viewport={{ once: true, amount: 0.08 }}
                      transition={{ duration: 0.38, delay: idx * 0.05 }}
                      className="flex w-[84%] shrink-0 snap-start flex-col justify-between rounded-2xl border border-white/12 bg-white/[0.06] p-5 backdrop-blur-md transition-colors duration-200 hover:border-[#67E8F9]/35 hover:bg-white/[0.09] sm:w-[62%] md:w-[46%] lg:w-[38%] xl:w-auto xl:shrink"
                    >
                      <div>
                        <div className="flex items-start justify-between gap-2.5">
                          <span
                            className={`grid h-10 w-10 shrink-0 place-items-center rounded-xl border ${feature.iconBg} ${feature.iconColor}`}
                          >
                            <Icon className="h-5 w-5" />
                          </span>
                          <StatusBadge status={feature.status} />
                        </div>

                        <h3 className="mt-3.5 text-[15.5px] font-extrabold leading-snug tracking-tight text-white">
                          {feature.title}
                        </h3>
                        <p className="mt-2 text-[13px] leading-relaxed text-[#C2D4F0]">
                          {feature.description}
                        </p>
                      </div>

                      <div className="mt-4 flex flex-wrap gap-1.5 border-t border-white/10 pt-3.5">
                        {feature.highlights.map((chip) => (
                          <span
                            key={chip}
                            className="rounded-lg border border-white/12 bg-white/[0.07] px-2 py-0.5 text-[11px] font-semibold text-[#DCE9FC]"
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

            {/* Compact Inline Early Access Footer Strip */}
            <motion.div
              {...fadeUp}
              data-testid="roadmap-cta-banner"
              className="mt-6 flex flex-col items-start justify-between gap-4 rounded-2xl border border-white/12 bg-white/[0.05] px-5 py-4 backdrop-blur-md sm:flex-row sm:items-center sm:px-6 lg:mt-7"
            >
              <div className="max-w-2xl">
                <div className="text-[10.5px] font-bold uppercase tracking-[0.16em] text-[#7CEAF4]">
                  Shape What Ships Next
                </div>
                <h3 className="mt-0.5 text-base font-extrabold text-white sm:text-[17px]">
                  Want early access to Digital Prescriptions or have a feature request?
                </h3>
                <p className="mt-0.5 text-[13px] leading-relaxed text-[#C2D4F0]">
                  Tell us about your clinic workflow to join our early-access list or suggest capabilities your doctors need most.
                </p>
              </div>

              <a
                href="#enquire"
                data-testid="roadmap-early-access-cta"
                className="inline-flex shrink-0 items-center justify-center gap-2 rounded-xl bg-white px-5 py-2.5 text-xs font-extrabold text-[#10235D] shadow-[0_12px_28px_-10px_rgba(4,12,38,0.55)] transition-colors hover:bg-[#EAF6FF] focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-[#38E1F0] focus-visible:ring-offset-2 focus-visible:ring-offset-[#10235D] sm:text-[13px]"
              >
                Request Early Access
                <ArrowRight className="h-4 w-4 text-[#087DE5]" />
              </a>
            </motion.div>
          </div>
        </div>
      </div>
    </section>
  );
}
