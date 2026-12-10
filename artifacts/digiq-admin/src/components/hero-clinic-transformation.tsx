import { useEffect, useState } from 'react';
import { motion, AnimatePresence, useReducedMotion } from 'framer-motion';
import {
  AlertTriangle,
  ArrowRight,
  BellRing,
  CheckCircle2,
  ClipboardList,
  Clock,
  MessageSquare,
  Pause,
  Play,
  QrCode,
  Sparkles,
} from 'lucide-react';

type SceneMode = 'before' | 'after';

const STORY_TOKENS = [
  {
    servingCode: 'T-014',
    servingPatient: 'Rohan Kulkarni',
    nextCode: 'T-015',
    nextFirstName: 'Meera',
    nextSlot: '10:40 AM',
    etaMins: 4,
    cabin: 'Cabin 2',
    doctor: 'Dr. Ananya Sharma',
  },
  {
    servingCode: 'T-015',
    servingPatient: 'Meera Deshmukh',
    nextCode: 'T-016',
    nextFirstName: 'Vikram',
    nextSlot: '10:50 AM',
    etaMins: 5,
    cabin: 'Cabin 2',
    doctor: 'Dr. Ananya Sharma',
  },
  {
    servingCode: 'T-016',
    servingPatient: 'Vikram Nair',
    nextCode: 'T-017',
    nextFirstName: 'Priya',
    nextSlot: '11:00 AM',
    etaMins: 3,
    cabin: 'Cabin 2',
    doctor: 'Dr. Ananya Sharma',
  },
  {
    servingCode: 'T-017',
    servingPatient: 'Priya Joshi',
    nextCode: 'T-018',
    nextFirstName: 'Aarav',
    nextSlot: '11:10 AM',
    etaMins: 4,
    cabin: 'Cabin 2',
    doctor: 'Dr. Ananya Sharma',
  },
];

const AFTER_DURATION_MS = 6800;
const BEFORE_DURATION_MS = 4600;

export function HeroClinicTransformation() {
  const prefersReducedMotion = useReducedMotion();
  const [scene, setScene] = useState<SceneMode>('after');
  const [isAutoPlaying, setIsAutoPlaying] = useState<boolean>(() => !prefersReducedMotion);
  const [tokenIdx, setTokenIdx] = useState(0);

  // Respect OS reduced-motion preference dynamically
  useEffect(() => {
    if (prefersReducedMotion) {
      setIsAutoPlaying(false);
    }
  }, [prefersReducedMotion]);

  // Gentle automatic storytelling cycle between After and Before scenes
  useEffect(() => {
    if (!isAutoPlaying || prefersReducedMotion) return;
    const duration = scene === 'after' ? AFTER_DURATION_MS : BEFORE_DURATION_MS;
    const timer = window.setTimeout(() => {
      setScene((prev) => {
        const next: SceneMode = prev === 'after' ? 'before' : 'after';
        if (next === 'after') {
          setTokenIdx((t) => (t + 1) % STORY_TOKENS.length);
        }
        return next;
      });
    }, duration);
    return () => window.clearTimeout(timer);
  }, [scene, isAutoPlaying, prefersReducedMotion]);

  const activeToken = STORY_TOKENS[tokenIdx];
  const baseUrl = import.meta.env.BASE_URL || '/';
  const beforeImgSrc = `${baseUrl}hero-clinic-before.jpg`;
  const afterImgSrc = `${baseUrl}hero-clinic-after.jpg`;

  function handleSelectScene(next: SceneMode) {
    setScene(next);
    setIsAutoPlaying(false);
  }

  function handleStepToken() {
    setScene('after');
    setIsAutoPlaying(false);
    setTokenIdx((prev) => (prev + 1) % STORY_TOKENS.length);
  }

  function handleTogglePlayback() {
    if (prefersReducedMotion) return;
    setIsAutoPlaying((prev) => !prev);
  }

  const isAfter = scene === 'after';

  return (
    <div className="relative" data-testid="hero-transformation-stage">
      {/* Top Control Bar: Tactile Segmented Toggle + Playback & Live Step */}
      <div className="mb-3.5 flex flex-wrap items-center justify-between gap-2.5">
        <div
          className="skeuo-segmented-track inline-flex items-center rounded-2xl p-1"
          role="tablist"
          aria-label="Clinic transformation comparison"
        >
          <button
            type="button"
            role="tab"
            aria-selected={!isAfter}
            onClick={() => handleSelectScene('before')}
            data-testid="toggle-scene-before"
            className={`relative flex items-center gap-1.5 rounded-xl px-2.5 py-2 text-xs font-extrabold transition-all sm:px-4 sm:text-[12.5px] ${
              !isAfter ? 'text-[#9A3412]' : 'text-[#4A5975] hover:text-[#172C83]'
            }`}
          >
            {!isAfter && (
              <motion.span
                layoutId={prefersReducedMotion ? undefined : 'hero-scene-pill'}
                transition={{ type: 'spring', stiffness: 420, damping: 32 }}
                className="skeuo-segmented-thumb absolute inset-0 rounded-xl"
              />
            )}
            <span className="relative z-10 flex items-center gap-1.5">
              <span
                className={`h-2 w-2 rounded-full ${
                  !isAfter ? 'bg-amber-500' : 'bg-[#94A3B8]'
                }`}
              />
              Before DigiQ
            </span>
          </button>

          <button
            type="button"
            role="tab"
            aria-selected={isAfter}
            onClick={() => handleSelectScene('after')}
            data-testid="toggle-scene-after"
            className={`relative flex items-center gap-1.5 rounded-xl px-2.5 py-2 text-xs font-extrabold transition-all sm:px-4 sm:text-[12.5px] ${
              isAfter ? 'text-[#172C83]' : 'text-[#4A5975] hover:text-[#172C83]'
            }`}
          >
            {isAfter && (
              <motion.span
                layoutId={prefersReducedMotion ? undefined : 'hero-scene-pill'}
                transition={{ type: 'spring', stiffness: 420, damping: 32 }}
                className="skeuo-segmented-thumb absolute inset-0 rounded-xl"
              />
            )}
            <span className="relative z-10 flex items-center gap-1.5">
              <Sparkles className={`h-3.5 w-3.5 ${isAfter ? 'text-[#087DE5]' : 'text-[#94A3B8]'}`} />
              After DigiQ
            </span>
          </button>
        </div>

        <div className="flex items-center gap-2">
          {!prefersReducedMotion && (
            <button
              type="button"
              onClick={handleTogglePlayback}
              data-testid="button-toggle-playback"
              aria-label={isAutoPlaying ? 'Pause scene animation' : 'Resume scene animation'}
              className="portal-glass-pill inline-flex items-center gap-1.5 rounded-xl px-3 py-2 text-[11.5px] font-bold text-[#172C83] transition-all hover:bg-white"
            >
              {isAutoPlaying ? (
                <>
                  <Pause className="h-3.5 w-3.5 text-[#315CEB]" />
                  <span>Auto</span>
                </>
              ) : (
                <>
                  <Play className="h-3.5 w-3.5 text-[#315CEB]" />
                  <span>Play</span>
                </>
              )}
            </button>
          )}

          <button
            type="button"
            onClick={handleStepToken}
            data-testid="button-step-token"
            className="portal-glass-pill inline-flex items-center gap-1.5 rounded-xl px-3 py-2 text-[11.5px] font-bold text-[#172C83] transition-all hover:bg-white"
          >
            <span>Next Token</span>
            <ArrowRight className="h-3.5 w-3.5 text-[#087DE5]" />
          </button>
        </div>
      </div>

      {/* Main Tactile Visual Stage */}
      <div className="skeuo-stage-frame relative rounded-[30px] p-2 sm:p-2.5">
        <div className="relative aspect-[5/4] w-full overflow-hidden rounded-[22px] bg-[#DDEBF9] sm:aspect-[16/12]">
          {/* Base Layer: Before DigiQ Illustrated Clinic */}
          <img
            src={beforeImgSrc}
            alt="Crowded clinic waiting room before DigiQ with long lines at reception and anxious waiting patients"
            width={1024}
            height={1024}
            className="absolute inset-0 h-full w-full object-cover object-[50%_52%] select-none"
            loading="eager"
          />
          <div
            aria-hidden="true"
            className="pointer-events-none absolute inset-0 bg-gradient-to-t from-[#1E293B]/30 via-transparent to-[#0F172A]/12"
          />

          {/* Animated Wipe + Crossfade Layer: After DigiQ Illustrated Clinic */}
          <motion.div
            className="absolute inset-0"
            initial={false}
            animate={
              prefersReducedMotion
                ? { opacity: isAfter ? 1 : 0 }
                : {
                    clipPath: isAfter ? 'inset(0% 0% 0% 0%)' : 'inset(0% 100% 0% 0%)',
                    opacity: isAfter ? 1 : 0.85,
                  }
            }
            transition={
              prefersReducedMotion
                ? { duration: 0.2 }
                : { duration: 0.85, ease: [0.22, 1, 0.36, 1] }
            }
          >
            <img
              src={afterImgSrc}
              alt="Calm, airy modern clinic after DigiQ with a tabletop QR standee, relaxed patient checking a phone token, and a doctor welcoming the next patient"
              width={1024}
              height={1024}
              className="h-full w-full object-cover object-[50%_62%] select-none"
              loading="eager"
            />
            <div
              aria-hidden="true"
              className="pointer-events-none absolute inset-0 bg-gradient-to-t from-[#10235D]/20 via-transparent to-white/10"
            />
          </motion.div>

          {/* Subtle luminous wipe divider glow on desktop during scene switch */}
          {!prefersReducedMotion && (
            <motion.div
              aria-hidden="true"
              className="pointer-events-none absolute inset-y-0 z-10 w-1 bg-gradient-to-b from-white/0 via-[#7BE8F4] to-white/0 shadow-[0_0_24px_4px_rgba(18,191,208,0.65)]"
              initial={false}
              animate={{
                left: isAfter ? '100%' : '0%',
                opacity: [0, 0.9, 0],
              }}
              transition={{ duration: 0.85, ease: [0.22, 1, 0.36, 1] }}
            />
          )}

          {/* Scene Caption Pill (Top-Left on Mobile & Small Tablet, subtle state badge) */}
          <div className="pointer-events-none absolute left-3 top-3 z-20 md:hidden">
            <span
              className={`inline-flex items-center gap-1.5 rounded-full px-3 py-1 text-[11px] font-extrabold shadow-sm backdrop-blur-md ${
                isAfter
                  ? 'bg-white/92 text-[#172C83]'
                  : 'bg-[#FFF5F0]/92 text-[#9A3412]'
              }`}
            >
              <span
                className={`h-2 w-2 rounded-full ${
                  isAfter ? 'live-dot bg-[#12BFD0]' : 'bg-amber-500'
                }`}
              />
              {isAfter ? 'After DigiQ · Calm Flow' : 'Before DigiQ · Crowded Lobby'}
            </span>
          </div>

          {/* DESKTOP / TABLET FLOATING OVERLAYS */}
          <AnimatePresence mode="wait">
            {isAfter ? (
              <motion.div
                key="after-overlays"
                initial={prefersReducedMotion ? false : { opacity: 0 }}
                animate={{ opacity: 1 }}
                exit={prefersReducedMotion ? undefined : { opacity: 0 }}
                transition={{ duration: 0.3 }}
                className="pointer-events-none absolute inset-0 z-20 hidden md:block"
              >
                {/* 1. Glowing Doctor Cabin "Now Serving" Plaque (Top-Right over cabin door) */}
                <motion.div
                  data-testid="hero-overlay-now-serving"
                  initial={prefersReducedMotion ? false : { opacity: 0, y: -12, scale: 0.96 }}
                  animate={{ opacity: 1, y: 0, scale: 1 }}
                  transition={{ duration: 0.45, delay: 0.15, ease: [0.22, 1, 0.36, 1] }}
                  className="skeuo-cabin-plaque pointer-events-auto absolute right-3 top-3 w-[196px] rounded-2xl px-3 py-2 text-white xl:right-3.5 xl:top-3.5 xl:w-[216px] xl:px-3.5 xl:py-2.5"
                >
                  <div className="flex items-center justify-between gap-2">
                    <span className="inline-flex items-center gap-1.5 text-[10px] font-bold uppercase tracking-[0.14em] text-[#7BE8F4]">
                      <span className="live-dot h-2 w-2 rounded-full bg-emerald-400 shadow-[0_0_8px_#34D399]" />
                      Now Serving
                    </span>
                    <span className="rounded-md bg-white/14 px-1.5 py-0.5 text-[10px] font-bold text-white/90">
                      {activeToken.cabin}
                    </span>
                  </div>
                  <div className="mt-1 flex items-baseline justify-between gap-2">
                    <AnimatePresence mode="wait">
                      <motion.span
                        key={activeToken.servingCode}
                        initial={prefersReducedMotion ? false : { opacity: 0, y: 6 }}
                        animate={{ opacity: 1, y: 0 }}
                        exit={prefersReducedMotion ? undefined : { opacity: 0, y: -6 }}
                        transition={{ duration: 0.25 }}
                        className="font-mono text-2xl font-extrabold tracking-tight text-white"
                      >
                        {activeToken.servingCode}
                      </motion.span>
                    </AnimatePresence>
                    <span className="truncate text-[11.5px] font-semibold text-white/90">
                      {activeToken.servingPatient}
                    </span>
                  </div>
                  <div className="mt-1 flex items-center justify-between border-t border-white/15 pt-1.5 text-[10.5px] text-white/75">
                    <span>{activeToken.doctor}</span>
                    <span className="font-semibold text-emerald-300">On time</span>
                  </div>
                </motion.div>

                {/* 2. Animated SMS / WhatsApp Arrival Alert Bubble (Top-Left) */}
                <motion.div
                  data-testid="hero-overlay-arrival-alert"
                  initial={prefersReducedMotion ? false : { opacity: 0, x: -14, y: -6 }}
                  animate={
                    prefersReducedMotion
                      ? { opacity: 1, x: 0, y: 0 }
                      : { opacity: 1, x: 0, y: [0, -3, 0] }
                  }
                  transition={
                    prefersReducedMotion
                      ? { duration: 0.2 }
                      : {
                          opacity: { duration: 0.45, delay: 0.25 },
                          x: { duration: 0.45, delay: 0.25 },
                          y: { duration: 4.8, repeat: Infinity, ease: 'easeInOut', delay: 0.7 },
                        }
                  }
                  className="skeuo-bubble pointer-events-auto absolute left-3 top-3 max-w-[208px] rounded-2xl p-2.5 xl:left-3.5 xl:top-3.5 xl:max-w-[238px] xl:p-3"
                >
                  <div className="flex items-center justify-between gap-2">
                    <span className="inline-flex items-center gap-1.5 text-[10.5px] font-extrabold text-[#0B8E9B]">
                      <span className="grid h-5 w-5 place-items-center rounded-lg bg-gradient-to-br from-[#0B8E9B] to-[#12BFD0] text-white shadow-xs">
                        <MessageSquare className="h-3 w-3" />
                      </span>
                      WhatsApp · SMS
                    </span>
                    <span className="text-[10px] font-semibold text-[#64748B]">Just now</span>
                  </div>
                  <p className="mt-1.5 text-[11.5px] leading-snug text-[#172B4D]">
                    Hi <span className="font-bold">{activeToken.nextFirstName}</span>, token{' '}
                    <span className="rounded bg-[#E3F8FA] px-1 py-0.5 font-mono text-[11px] font-extrabold text-[#0A7D8C]">
                      {activeToken.nextCode}
                    </span>{' '}
                    is up in ~{activeToken.etaMins} min. Head to{' '}
                    <span className="font-bold text-[#172C83]">{activeToken.cabin}</span>.
                  </p>
                </motion.div>

                {/* 3. Dimensional Digital Token Pass Ticket (Bottom-Left beside QR standee) */}
                <motion.div
                  data-testid="hero-overlay-token-pass"
                  initial={prefersReducedMotion ? false : { opacity: 0, y: 16, rotate: -1 }}
                  animate={{ opacity: 1, y: 0, rotate: -0.6 }}
                  transition={{ duration: 0.5, delay: 0.32, ease: [0.22, 1, 0.36, 1] }}
                  className="skeuo-ticket pointer-events-auto absolute bottom-3 left-3 w-[192px] rounded-2xl p-2.5 xl:w-[206px]"
                >
                  {/* Ticket side cutouts */}
                  <span
                    aria-hidden="true"
                    className="absolute -left-1.5 top-[58%] h-3 w-3 -translate-y-1/2 rounded-full bg-[#DCE9F8] shadow-inner"
                  />
                  <span
                    aria-hidden="true"
                    className="absolute -right-1.5 top-[58%] h-3 w-3 -translate-y-1/2 rounded-full bg-[#DCE9F8] shadow-inner"
                  />

                  <div className="flex items-center justify-between gap-2 border-b border-dashed border-[#C7DCF5] pb-2">
                    <div>
                      <div className="text-[9px] font-extrabold uppercase tracking-[0.14em] text-[#5F6F86]">
                        Digital Token Pass
                      </div>
                      <div className="mt-0.5 flex items-baseline gap-1.5">
                        <span className="font-mono text-lg font-extrabold leading-none text-[#10235D]">
                          {activeToken.nextCode}
                        </span>
                        <span className="text-[10.5px] font-bold text-[#315CEB]">
                          {activeToken.nextSlot}
                        </span>
                      </div>
                    </div>
                    <div className="grid h-8 w-8 shrink-0 place-items-center rounded-xl border border-[#D4E6FA] bg-[#F1F8FF] text-[#172C83] shadow-inner">
                      <QrCode className="h-4 w-4" />
                    </div>
                  </div>
                  <div className="mt-1.5 flex items-center justify-between text-[10px]">
                    <span className="inline-flex items-center gap-1 font-bold text-emerald-700">
                      <CheckCircle2 className="h-3 w-3 text-emerald-600" />
                      QR Checked In
                    </span>
                    <span className="font-semibold text-[#5F6F86]">~{activeToken.etaMins} min wait</span>
                  </div>
                </motion.div>
              </motion.div>
            ) : (
              <motion.div
                key="before-overlays"
                initial={prefersReducedMotion ? false : { opacity: 0 }}
                animate={{ opacity: 1 }}
                exit={prefersReducedMotion ? undefined : { opacity: 0 }}
                transition={{ duration: 0.3 }}
                className="pointer-events-none absolute inset-0 z-20 hidden md:block"
              >
                {/* Before Stress Indicator 1: Long unpredictable wait */}
                <motion.div
                  data-testid="hero-overlay-before-wait"
                  initial={prefersReducedMotion ? false : { opacity: 0, y: -10 }}
                  animate={{ opacity: 1, y: 0 }}
                  transition={{ duration: 0.4, delay: 0.12 }}
                  className="skeuo-stress-chip absolute left-3 top-3 max-w-[46%] rounded-2xl px-3 py-2 xl:left-3.5 xl:top-3.5 xl:px-3.5 xl:py-2.5"
                >
                  <div className="flex items-center gap-2">
                    <span className="grid h-7 w-7 place-items-center rounded-xl bg-amber-100 text-amber-700">
                      <Clock className="h-4 w-4" />
                    </span>
                    <div>
                      <div className="text-[11.5px] font-extrabold text-[#9A3412]">
                        45–65 min wait
                      </div>
                      <div className="text-[10.5px] font-semibold text-[#9A3412]/75">
                        No live ETA or arrival alert
                      </div>
                    </div>
                  </div>
                </motion.div>

                {/* Before Stress Indicator 2: Closed cabin / crowded lobby */}
                <motion.div
                  initial={prefersReducedMotion ? false : { opacity: 0, y: -10 }}
                  animate={{ opacity: 1, y: 0 }}
                  transition={{ duration: 0.4, delay: 0.2 }}
                  className="absolute right-3 top-3 max-w-[46%] rounded-2xl border border-amber-200/70 bg-[#2A2624]/85 px-3 py-2 text-white shadow-lg backdrop-blur-md xl:right-3.5 xl:top-3.5 xl:px-3.5 xl:py-2.5"
                >
                  <div className="flex items-center gap-1.5 text-[10px] font-bold uppercase tracking-[0.14em] text-amber-300">
                    <AlertTriangle className="h-3.5 w-3.5" />
                    Cabin 2 · Unclear Queue
                  </div>
                  <div className="mt-1 text-[11.5px] font-semibold text-white/90">
                    Patients hovering at door
                  </div>
                </motion.div>

                {/* Before Stress Indicator 3: Paper register bottleneck */}
                <motion.div
                  data-testid="hero-overlay-before-desk"
                  initial={prefersReducedMotion ? false : { opacity: 0, y: 12 }}
                  animate={{ opacity: 1, y: 0 }}
                  transition={{ duration: 0.4, delay: 0.26 }}
                  className="skeuo-stress-chip absolute bottom-3.5 right-3.5 rounded-2xl px-3.5 py-2.5"
                >
                  <div className="flex items-center gap-2.5">
                    <span className="grid h-8 w-8 place-items-center rounded-xl bg-rose-100 text-rose-700">
                      <ClipboardList className="h-4 w-4" />
                    </span>
                    <div>
                      <div className="text-[11.5px] font-extrabold text-[#7C2D12]">
                        Paper registers · 14 waiting
                      </div>
                      <div className="text-[10.5px] font-semibold text-[#9A3412]/75">
                        Front desk overwhelmed with walk-ins
                      </div>
                    </div>
                  </div>
                </motion.div>
              </motion.div>
            )}
          </AnimatePresence>

          {/* Subtle Auto-Cycle Progress Hairline along bottom edge of stage */}
          {isAutoPlaying && !prefersReducedMotion && (
            <div
              aria-hidden="true"
              className="pointer-events-none absolute inset-x-0 bottom-0 z-30 h-1 bg-white/30"
            >
              <motion.div
                key={`${scene}-${tokenIdx}`}
                className={`h-full ${
                  isAfter
                    ? 'bg-gradient-to-r from-[#315CEB] to-[#12BFD0]'
                    : 'bg-gradient-to-r from-amber-400 to-rose-400'
                }`}
                initial={{ width: '0%' }}
                animate={{ width: '100%' }}
                transition={{
                  duration: (isAfter ? AFTER_DURATION_MS : BEFORE_DURATION_MS) / 1000,
                  ease: 'linear',
                }}
              />
            </div>
          )}
        </div>

        {/* MOBILE COMPACT SKEUOMORPHIC STORY DOCK (< sm only) */}
        <div className="mt-2.5 grid grid-cols-1 gap-2 sm:hidden">
          {isAfter ? (
            <>
              <div className="skeuo-cabin-plaque flex items-center justify-between gap-2 rounded-2xl px-3.5 py-2.5 text-white">
                <div>
                  <div className="flex items-center gap-1.5 text-[10px] font-bold uppercase tracking-[0.14em] text-[#7BE8F4]">
                    <span className="live-dot h-2 w-2 rounded-full bg-emerald-400" />
                    Now Serving · {activeToken.cabin}
                  </div>
                  <div className="mt-0.5 flex items-baseline gap-2">
                    <span className="font-mono text-xl font-extrabold">{activeToken.servingCode}</span>
                    <span className="text-xs font-semibold text-white/90">{activeToken.servingPatient}</span>
                  </div>
                </div>
                <span className="rounded-lg bg-white/15 px-2 py-1 text-[10.5px] font-bold text-emerald-300">
                  On time
                </span>
              </div>

              <div className="grid grid-cols-2 gap-2">
                <div className="skeuo-ticket rounded-2xl p-2.5">
                  <div className="flex items-center justify-between">
                    <span className="text-[9.5px] font-extrabold uppercase tracking-wider text-[#5F6F86]">
                      Token Pass
                    </span>
                    <QrCode className="h-3.5 w-3.5 text-[#172C83]" />
                  </div>
                  <div className="mt-1 font-mono text-base font-extrabold text-[#10235D]">
                    {activeToken.nextCode}
                  </div>
                  <div className="mt-0.5 text-[10.5px] font-semibold text-emerald-700">
                    {activeToken.nextSlot} · Verified
                  </div>
                </div>

                <div className="skeuo-bubble rounded-2xl p-2.5">
                  <div className="flex items-center gap-1 text-[10px] font-extrabold text-[#0B8E9B]">
                    <BellRing className="h-3 w-3" />
                    SMS · WhatsApp
                  </div>
                  <p className="mt-1 text-[10.5px] leading-snug text-[#172B4D]">
                    {activeToken.nextFirstName}, up in ~{activeToken.etaMins} min at {activeToken.cabin}.
                  </p>
                </div>
              </div>
            </>
          ) : (
            <div className="skeuo-stress-chip flex items-center justify-between gap-2 rounded-2xl px-3.5 py-2.5">
              <div className="flex items-center gap-2.5">
                <span className="grid h-8 w-8 shrink-0 place-items-center rounded-xl bg-amber-100 text-amber-700">
                  <Clock className="h-4 w-4" />
                </span>
                <div>
                  <div className="text-xs font-extrabold text-[#9A3412]">
                    45–65 min unpredictable wait
                  </div>
                  <div className="text-[11px] font-semibold text-[#9A3412]/75">
                    Paper registers · 14 waiting · No arrival alerts
                  </div>
                </div>
              </div>
            </div>
          )}
        </div>
      </div>
    </div>
  );
}
