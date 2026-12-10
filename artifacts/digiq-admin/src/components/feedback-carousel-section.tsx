import { useEffect, useState } from 'react';
import { useQuery } from '@tanstack/react-query';
import { motion, useReducedMotion } from 'framer-motion';
import {
  Building2,
  ChevronLeft,
  ChevronRight,
  MapPin,
  Quote,
  Star,
  Stethoscope,
  User,
} from 'lucide-react';
import {
  fetchPublicApprovedFeedback,
  type FeedbackAuthorRole,
  type PublicFeedbackItem,
} from '@/lib/feedback-api';
import { initials } from '@/lib/auth';

function getCircularOffset(index: number, active: number, total: number): number {
  if (total <= 1) return 0;
  let diff = (index - active) % total;
  if (diff < 0) diff += total;
  if (diff > total / 2) diff -= total;
  return diff;
}

const ROLE_STYLES: Record<
  FeedbackAuthorRole,
  { badge: string; avatar: string; icon: typeof User }
> = {
  patient: {
    badge: 'bg-[#E3F8FA] text-[#0A7D8C] ring-[#12BFD0]/25',
    avatar: 'from-[#0B8E9B] to-[#12BFD0]',
    icon: User,
  },
  clinic: {
    badge: 'bg-[#EAF0FE] text-[#172C83] ring-[#315CEB]/20',
    avatar: 'from-[#172C83] to-[#315CEB]',
    icon: Building2,
  },
  doctor: {
    badge: 'bg-[#EEF2FF] text-[#4338CA] ring-[#6366F1]/20',
    avatar: 'from-[#4338CA] to-[#6366F1]',
    icon: Stethoscope,
  },
};

function StarRow({ rating }: { rating: number }) {
  const filled = Math.round(rating);
  return (
    <span className="inline-flex items-center gap-0.5" aria-label={`${rating} out of 5 stars`}>
      {[1, 2, 3, 4, 5].map((n) => (
        <Star
          key={n}
          className={`h-4 w-4 ${
            n <= filled ? 'fill-amber-400 text-amber-400' : 'fill-slate-100 text-slate-300'
          }`}
        />
      ))}
    </span>
  );
}

function TestimonialCard({
  item,
  isActive,
}: {
  item: PublicFeedbackItem;
  isActive: boolean;
}) {
  const style = ROLE_STYLES[item.role] ?? ROLE_STYLES.patient;
  const RoleIcon = style.icon;
  const fallbackQuote =
    item.role === 'clinic'
      ? 'DigiQ helped our clinic streamline patient tokens and reduce waiting room congestion.'
      : item.role === 'doctor'
        ? 'Smooth OPD queue flow and timely patient alerts make every consultation session calmer.'
        : 'Quick QR booking and live token updates made my clinic visit effortless.';

  return (
    <div
      className={`relative flex h-full flex-col justify-between overflow-hidden rounded-[26px] border p-6 transition-shadow duration-300 sm:p-7 ${
        isActive
          ? 'border-[#315CEB]/35 bg-gradient-to-b from-white/98 via-white/95 to-[#F1F7FF]/95 shadow-[0_26px_60px_-22px_rgba(23,44,131,0.32)]'
          : 'border-white/80 bg-white/82 shadow-[0_14px_34px_-18px_rgba(23,44,131,0.2)] backdrop-blur-md'
      }`}
    >
      {/* Subtle decorative quote mark */}
      <Quote
        aria-hidden="true"
        className="pointer-events-none absolute right-5 top-5 h-10 w-10 text-[#315CEB]/10"
      />

      <div>
        {/* Top Row: Stars & Role Badge */}
        <div className="flex flex-wrap items-center justify-between gap-2">
          <div className="inline-flex items-center gap-1.5 rounded-full bg-amber-50/90 px-2.5 py-1 ring-1 ring-amber-400/25">
            <StarRow rating={item.rating} />
            <span className="font-mono text-xs font-bold text-amber-800">
              {item.rating.toFixed(1)}
            </span>
          </div>

          <span
            className={`inline-flex items-center gap-1.5 rounded-full px-2.5 py-1 text-[11px] font-bold ring-1 ring-inset ${style.badge}`}
          >
            <RoleIcon className="h-3 w-3" />
            {item.roleLabel}
          </span>
        </div>

        {/* Review Text */}
        <blockquote className="mt-5 line-clamp-5 text-[15px] font-medium leading-relaxed text-[#172B4D] sm:text-[15.5px]">
          &ldquo;{item.comment?.trim() || fallbackQuote}&rdquo;
        </blockquote>
      </div>

      {/* Author Footer */}
      <div className="mt-6 flex items-center gap-3 border-t border-[#E6EFFB] pt-4">
        <span
          className={`grid h-10 w-10 shrink-0 place-items-center rounded-xl bg-gradient-to-br ${style.avatar} text-xs font-extrabold text-white shadow-xs`}
        >
          {initials(item.displayName)}
        </span>
        <div className="min-w-0">
          <div className="truncate text-sm font-extrabold text-[#10235D]">
            {item.displayName}
          </div>
          <div className="mt-0.5 flex flex-wrap items-center gap-x-2 gap-y-0.5 text-xs text-[#5F6F86]">
            {item.clinicName && <span className="truncate font-semibold text-[#315CEB]">{item.clinicName}</span>}
            {item.city && (
              <span className="inline-flex items-center gap-0.5 truncate">
                <MapPin className="h-3 w-3 shrink-0 text-[#087DE5]" />
                {item.city}
              </span>
            )}
            {!item.clinicName && !item.city && <span>Verified DigiQ {item.roleLabel}</span>}
          </div>
        </div>
      </div>
    </div>
  );
}

export function FeedbackCarouselSection() {
  const prefersReducedMotion = useReducedMotion();
  const [activeIndex, setActiveIndex] = useState(0);
  const [isPaused, setIsPaused] = useState(false);

  const { data, isLoading, isError } = useQuery({
    queryKey: ['public-website-feedback'],
    queryFn: () => fetchPublicApprovedFeedback({ limit: 16 }),
    staleTime: 60_000,
    retry: 1,
  });

  const items = data?.items ?? [];
  const total = items.length;
  const summary = data?.summary;

  useEffect(() => {
    if (total > 0 && activeIndex >= total) {
      setActiveIndex(0);
    }
  }, [total, activeIndex]);

  useEffect(() => {
    if (total <= 1 || isPaused || prefersReducedMotion) return;
    const timer = window.setInterval(() => {
      setActiveIndex((prev) => (prev + 1) % total);
    }, 4800);
    return () => window.clearInterval(timer);
  }, [total, isPaused, prefersReducedMotion]);

  if (isLoading || isError || total === 0) {
    return null;
  }

  const goPrev = () => setActiveIndex((prev) => (prev - 1 + total) % total);
  const goNext = () => setActiveIndex((prev) => (prev + 1) % total);

  return (
    <section
      id="testimonials"
      className="relative scroll-mt-20 overflow-hidden py-16 lg:py-24"
      data-testid="section-testimonials"
      aria-label="Verified User Reviews"
    >
      {/* Subtle daylight radial backdrop */}
      <div
        aria-hidden="true"
        className="pointer-events-none absolute left-1/2 top-1/2 h-[420px] w-[760px] -translate-x-1/2 -translate-y-1/2 rounded-full bg-gradient-to-r from-[#CFE4FF]/50 via-[#D5F4FA]/50 to-[#DCE7FF]/50 blur-3xl"
      />

      <div className="relative mx-auto max-w-[1380px] px-4 sm:px-6 lg:px-10 xl:px-14">
        {/* Header */}
        <div className="mx-auto max-w-2xl text-center">
          <div className="text-[11.5px] font-bold uppercase tracking-[0.18em] text-[#087DE5]">
            Verified Reviews
          </div>
          <h2 className="mt-2.5 text-3xl font-extrabold tracking-tight text-[#10235D] sm:text-4xl">
            Trusted by Patients, Clinics &amp; Doctors
          </h2>
          <p className="mt-3 text-[15px] leading-relaxed text-[#5F6F86]">
            Real feedback curated from clinics running DigiQ every day across waiting rooms, front desks, and doctor cabins.
          </p>

          {summary?.overallAverageRating !== null &&
            summary?.overallAverageRating !== undefined && (
              <div
                className="portal-glass-pill mt-5 inline-flex items-center gap-2.5 rounded-full px-4 py-2 text-xs font-bold text-[#10235D]"
                data-testid="testimonials-rating-summary"
              >
                <StarRow rating={summary.overallAverageRating} />
                <span className="font-mono text-sm font-extrabold">
                  {summary.overallAverageRating.toFixed(1)} / 5.0
                </span>
                <span className="text-[#5F6F86]">
                  · {summary.totalApproved} approved review{summary.totalApproved === 1 ? '' : 's'}
                </span>
              </div>
            )}
        </div>

        {/* Circular Orbital Carousel Stage */}
        <div
          className="relative mt-10 outline-none sm:mt-12"
          onMouseEnter={() => setIsPaused(true)}
          onMouseLeave={() => setIsPaused(false)}
          onFocusCapture={() => setIsPaused(true)}
          onBlurCapture={() => setIsPaused(false)}
          onKeyDown={(e) => {
            if (total <= 1) return;
            if (e.key === 'ArrowLeft') {
              e.preventDefault();
              goPrev();
            } else if (e.key === 'ArrowRight') {
              e.preventDefault();
              goNext();
            }
          }}
          tabIndex={0}
          role="region"
          aria-roledescription="carousel"
          aria-label="Approved feedback testimonials"
          data-testid="feedback-carousel-stage"
        >
          {total === 1 ? (
            <div className="mx-auto max-w-lg" data-testid={`carousel-card-${items[0].id}`}>
              <TestimonialCard item={items[0]} isActive />
            </div>
          ) : (
            <>
              <div
                className="relative mx-auto flex h-[340px] w-full max-w-[1120px] items-center justify-center sm:h-[330px]"
                style={{ perspective: '1200px' }}
              >
                {items.map((item, idx) => {
                  const offset = getCircularOffset(idx, activeIndex, total);
                  const absOffset = Math.abs(offset);
                  const isActive = offset === 0;
                  const isImmediate = absOffset === 1;
                  const isOuter = absOffset === 2 && total >= 5;
                  const isVisible = isActive || isImmediate || isOuter;

                  const xPos = isActive
                    ? 0
                    : isImmediate
                      ? offset * 290
                      : isOuter
                        ? offset * 235
                        : Math.sign(offset || 1) * 320;
                  const yPos = isActive ? 0 : isImmediate ? 14 : 30;
                  const scale = isActive ? 1 : isImmediate ? 0.88 : isOuter ? 0.76 : 0.66;
                  const rotateY = prefersReducedMotion
                    ? 0
                    : isActive
                      ? 0
                      : isImmediate
                        ? offset * -14
                        : offset * -20;
                  const opacity = isActive ? 1 : isImmediate ? 0.85 : isOuter ? 0.38 : 0;
                  const zIndex = isActive ? 30 : isImmediate ? 20 : isOuter ? 10 : 1;

                  return (
                    <motion.div
                      key={item.id}
                      data-testid={`carousel-card-${item.id}`}
                      data-active={isActive ? 'true' : 'false'}
                      initial={false}
                      animate={{
                        x: xPos,
                        y: yPos,
                        scale,
                        rotateY,
                        opacity,
                        zIndex,
                      }}
                      transition={
                        prefersReducedMotion
                          ? { duration: 0.15 }
                          : { type: 'spring', stiffness: 220, damping: 26, mass: 0.9 }
                      }
                      onClick={() => {
                        if (!isActive && isVisible) {
                          setActiveIndex(idx);
                        }
                      }}
                      style={{
                        pointerEvents: isVisible ? 'auto' : 'none',
                      }}
                      className={`absolute h-[300px] w-[min(90vw,420px)] sm:h-[296px] sm:w-[430px] ${
                        !isActive && isVisible ? 'cursor-pointer' : ''
                      }`}
                    >
                      <TestimonialCard item={item} isActive={isActive} />
                    </motion.div>
                  );
                })}
              </div>

              {/* Navigation Controls & Dots */}
              <div className="mt-6 flex items-center justify-center gap-4">
                <button
                  type="button"
                  onClick={goPrev}
                  aria-label="Previous review"
                  data-testid="button-carousel-prev"
                  className="grid h-10 w-10 place-items-center rounded-full border border-[#D4E3FA] bg-white/90 text-[#172C83] shadow-xs transition-all hover:-translate-y-0.5 hover:border-[#315CEB]/50 hover:bg-white hover:text-[#315CEB]"
                >
                  <ChevronLeft className="h-5 w-5" />
                </button>

                <div className="flex items-center gap-1.5" role="tablist" aria-label="Select review">
                  {items.map((item, idx) => {
                    const active = idx === activeIndex;
                    return (
                      <button
                        key={item.id}
                        type="button"
                        role="tab"
                        aria-selected={active}
                        aria-label={`Show review by ${item.displayName}`}
                        onClick={() => setActiveIndex(idx)}
                        data-testid={`button-carousel-dot-${idx}`}
                        className={`h-2 rounded-full transition-all duration-300 ${
                          active
                            ? 'w-7 bg-gradient-to-r from-[#172C83] via-[#315CEB] to-[#12BFD0]'
                            : 'w-2 bg-[#C5D8F5] hover:bg-[#93B4EB]'
                        }`}
                      />
                    );
                  })}
                </div>

                <button
                  type="button"
                  onClick={goNext}
                  aria-label="Next review"
                  data-testid="button-carousel-next"
                  className="grid h-10 w-10 place-items-center rounded-full border border-[#D4E3FA] bg-white/90 text-[#172C83] shadow-xs transition-all hover:-translate-y-0.5 hover:border-[#315CEB]/50 hover:bg-white hover:text-[#315CEB]"
                >
                  <ChevronRight className="h-5 w-5" />
                </button>
              </div>
            </>
          )}
        </div>
      </div>
    </section>
  );
}
