import { useEffect, useId, useRef, useState, type FormEvent } from 'react';
import { AnimatePresence, motion, useReducedMotion } from 'framer-motion';
import {
  AlertCircle,
  CheckCircle2,
  Loader2,
  MessageSquareText,
  Sparkles,
  Star,
} from 'lucide-react';
import { DigiQMark } from '@/components/brand-logo';
import { Button } from '@/components/ui/button';
import {
  Dialog,
  DialogContent,
  DialogDescription,
  DialogTitle,
} from '@/components/ui/dialog';
import { Textarea } from '@/components/ui/textarea';
import type { FeedbackRole } from '@/lib/feedback-api';
import { cn } from '@/lib/utils';

export interface DigiQFeedbackModalProps {
  open: boolean;
  onOpenChange: (open: boolean) => void;
  onSubmit: (payload: { rating: number; comment: string | null }) => Promise<void>;
  onDismiss?: () => void;
  role?: FeedbackRole;
  title?: string;
  subtitle?: string;
  contextLabel?: string | null;
  dismissLabel?: string;
  submitLabel?: string;
}

interface MoodConfig {
  label: string;
  subline: string;
  placeholder: string;
  faceStart: string;
  faceEnd: string;
  stroke: string;
  halo: string;
  badgeBg: string;
  badgeText: string;
  badgeBorder: string;
  cheekColor: string;
  cheekOpacity: number;
  mouthPath: string;
  openSmileFill?: string;
  leftBrow: string;
  rightBrow: string;
  eyeMode: 'normal' | 'sad' | 'happy' | 'starry';
}

const MOOD_MAP: Record<number, MoodConfig> = {
  0: {
    label: 'Tap a star to rate DigiQ',
    subline: 'Your honest rating helps us make clinic visits smoother for everyone.',
    placeholder: 'Share what worked well or what we can improve (optional)...',
    faceStart: '#E0F2FE',
    faceEnd: '#7DD3FC',
    stroke: '#0C4A6E',
    halo: 'rgba(18, 191, 208, 0.28)',
    badgeBg: 'bg-[#EFF8FF]',
    badgeText: 'text-[#172C83]',
    badgeBorder: 'border-[#CBE0FA]',
    cheekColor: '#38BDF8',
    cheekOpacity: 0.22,
    mouthPath: 'M 48 86 Q 70 98 92 86',
    leftBrow: 'M 40 46 Q 49 43 58 46',
    rightBrow: 'M 82 46 Q 91 43 100 46',
    eyeMode: 'normal',
  },
  1: {
    label: 'Needs Work',
    subline: 'We are sorry it fell short — tell us what went wrong so we can fix it.',
    placeholder: 'What felt frustrating or slow? Your note goes straight to our team...',
    faceStart: '#FFE4E6',
    faceEnd: '#FDA4AF',
    stroke: '#881337',
    halo: 'rgba(244, 63, 94, 0.28)',
    badgeBg: 'bg-rose-50',
    badgeText: 'text-rose-700',
    badgeBorder: 'border-rose-200',
    cheekColor: '#FB7185',
    cheekOpacity: 0.35,
    mouthPath: 'M 46 96 Q 70 74 94 96',
    leftBrow: 'M 40 42 Q 49 48 58 51',
    rightBrow: 'M 100 42 Q 91 48 82 51',
    eyeMode: 'sad',
  },
  2: {
    label: 'Could Be Better',
    subline: 'Thanks for letting us know — we want to earn those extra stars.',
    placeholder: 'What could make DigiQ smoother for you next time?',
    faceStart: '#FFEDD5',
    faceEnd: '#FDBA74',
    stroke: '#7C2D12',
    halo: 'rgba(249, 115, 22, 0.26)',
    badgeBg: 'bg-orange-50',
    badgeText: 'text-orange-700',
    badgeBorder: 'border-orange-200',
    cheekColor: '#FB923C',
    cheekOpacity: 0.28,
    mouthPath: 'M 48 92 Q 70 83 92 92',
    leftBrow: 'M 40 46 Q 49 49 58 48',
    rightBrow: 'M 82 48 Q 91 49 100 46',
    eyeMode: 'sad',
  },
  3: {
    label: "It's Okay",
    subline: 'Good to know! Tell us one thing that would make it great.',
    placeholder: 'What worked fine and what would make DigiQ stand out?',
    faceStart: '#FEF3C7',
    faceEnd: '#FDE047',
    stroke: '#713F12',
    halo: 'rgba(234, 179, 8, 0.28)',
    badgeBg: 'bg-amber-50',
    badgeText: 'text-amber-800',
    badgeBorder: 'border-amber-200',
    cheekColor: '#F59E0B',
    cheekOpacity: 0.24,
    mouthPath: 'M 48 88 Q 70 93 92 88',
    leftBrow: 'M 40 46 Q 49 45 58 46',
    rightBrow: 'M 82 46 Q 91 45 100 46',
    eyeMode: 'normal',
  },
  4: {
    label: 'Really Good',
    subline: 'Glad DigiQ made things easier! We would love to hear what stood out.',
    placeholder: 'What did you enjoy most about using DigiQ? (optional)',
    faceStart: '#D1FAE5',
    faceEnd: '#5EEAD4',
    stroke: '#115E59',
    halo: 'rgba(16, 185, 129, 0.28)',
    badgeBg: 'bg-emerald-50',
    badgeText: 'text-emerald-800',
    badgeBorder: 'border-emerald-200',
    cheekColor: '#14B8A6',
    cheekOpacity: 0.32,
    mouthPath: 'M 44 82 Q 70 108 96 82',
    openSmileFill: '#FFFFFF',
    leftBrow: 'M 39 46 Q 49 39 58 45',
    rightBrow: 'M 82 45 Q 91 39 101 46',
    eyeMode: 'happy',
  },
  5: {
    label: 'Loved It!',
    subline: 'You made our day! Share a quick note if you would like to inspire others.',
    placeholder: 'Tell us what you loved about DigiQ! (optional)',
    faceStart: '#FEF08A',
    faceEnd: '#FACC15',
    stroke: '#713F12',
    halo: 'rgba(250, 204, 21, 0.40)',
    badgeBg: 'bg-gradient-to-r from-[#FFFBEB] to-[#ECFEFF]',
    badgeText: 'text-[#172C83]',
    badgeBorder: 'border-[#FDE68A]',
    cheekColor: '#F472B6',
    cheekOpacity: 0.42,
    mouthPath: 'M 42 80 Q 70 116 98 80',
    openSmileFill: '#FFFFFF',
    leftBrow: 'M 38 45 Q 49 36 59 43',
    rightBrow: 'M 81 43 Q 91 36 102 45',
    eyeMode: 'starry',
  },
};

const MAX_COMMENT_LENGTH = 2000;

function AnimatedFeedbackSmiley({
  rating,
  isTyping,
  commentLength,
  reducedMotion,
}: {
  rating: number;
  isTyping: boolean;
  commentLength: number;
  reducedMotion: boolean;
}) {
  const gradId = useId();
  const mood = MOOD_MAP[rating] ?? MOOD_MAP[0];

  // Subtle pupil glance toward the textarea when typing
  const typingShiftX = isTyping ? ((commentLength % 5) - 2) * 1.15 : 0;
  const typingShiftY = isTyping ? 3.2 : 0;

  const faceMotion = reducedMotion
    ? {}
    : rating === 1
      ? {
          rotate: [0, -4, 4, -3, 2, 0],
          y: [0, 1.5, 0],
          transition: { duration: 0.55, ease: 'easeInOut' as const },
        }
      : rating === 2
        ? {
            y: [0, 3, 0],
            rotate: [0, -1.5, 0],
            transition: { duration: 2.2, repeat: Infinity, ease: 'easeInOut' as const },
          }
        : rating === 5
          ? {
              y: [0, -5, 0],
              scale: [1, 1.045, 1],
              rotate: [0, -2, 2, 0],
              transition: { duration: 2.4, repeat: Infinity, ease: 'easeInOut' as const },
            }
          : rating === 4
            ? {
                y: [0, -3.5, 0],
                scale: [1, 1.025, 1],
                transition: { duration: 2.6, repeat: Infinity, ease: 'easeInOut' as const },
              }
            : {
                y: [0, -2, 0],
                transition: { duration: 3.0, repeat: Infinity, ease: 'easeInOut' as const },
              };

  const transition = reducedMotion
    ? { duration: 0.01 }
    : { type: 'spring' as const, stiffness: 260, damping: 22 };

  return (
    <div className="relative flex flex-col items-center justify-center py-1">
      {/* Ambient glow halo */}
      <motion.div
        aria-hidden="true"
        className="pointer-events-none absolute h-28 w-28 rounded-full blur-2xl"
        animate={{
          backgroundColor: mood.halo,
          scale: isTyping ? 1.12 : rating === 5 ? 1.18 : 1,
        }}
        transition={reducedMotion ? { duration: 0.01 } : { duration: 0.4 }}
      />

      {/* Orbiting sparkles on 4 & 5 stars */}
      <AnimatePresence>
        {rating >= 4 && (
          <>
            <motion.span
              key="sparkle-left"
              initial={reducedMotion ? { opacity: 1 } : { opacity: 0, scale: 0.4, x: 10, y: 10 }}
              animate={
                reducedMotion
                  ? { opacity: 0.9 }
                  : {
                      opacity: [0.65, 1, 0.65],
                      scale: [0.85, 1.15, 0.85],
                      y: [0, -5, 0],
                      x: 0,
                    }
              }
              exit={{ opacity: 0, scale: 0.3 }}
              transition={
                reducedMotion
                  ? { duration: 0.01 }
                  : { duration: 2.1, repeat: Infinity, ease: 'easeInOut' }
              }
              className="pointer-events-none absolute -left-2 top-2 text-[#12BFD0]"
              aria-hidden="true"
            >
              <Sparkles className="h-4 w-4" />
            </motion.span>
            <motion.span
              key="sparkle-right"
              initial={reducedMotion ? { opacity: 1 } : { opacity: 0, scale: 0.4, x: -10, y: 10 }}
              animate={
                reducedMotion
                  ? { opacity: 0.95 }
                  : {
                      opacity: [0.7, 1, 0.7],
                      scale: [0.9, 1.2, 0.9],
                      y: [0, -6, 0],
                      x: 0,
                    }
              }
              exit={{ opacity: 0, scale: 0.3 }}
              transition={
                reducedMotion
                  ? { duration: 0.01 }
                  : { duration: 1.9, repeat: Infinity, ease: 'easeInOut', delay: 0.3 }
              }
              className={cn(
                'pointer-events-none absolute -right-2 top-3',
                rating === 5 ? 'text-amber-400' : 'text-emerald-400',
              )}
              aria-hidden="true"
            >
              <Sparkles className="h-4.5 w-4.5" />
            </motion.span>
          </>
        )}
      </AnimatePresence>

      {/* Main animated SVG smiley */}
      <motion.svg
        key={rating === 1 ? 'mood-1-shake' : 'mood-steady'}
        viewBox="0 0 140 140"
        className="relative h-28 w-28 drop-shadow-[0_10px_20px_rgba(23,44,131,0.16)] sm:h-32 sm:w-32"
        role="img"
        aria-label={rating > 0 ? `${rating} out of 5 stars — ${mood.label}` : 'DigiQ feedback smiley'}
        animate={faceMotion}
        data-testid="feedback-animated-smiley"
        data-rating={rating}
        data-typing={isTyping ? 'true' : 'false'}
      >
        <defs>
          <radialGradient id={gradId} cx="35%" cy="30%" r="72%">
            <motion.stop
              offset="0%"
              animate={{ stopColor: mood.faceStart }}
              transition={reducedMotion ? { duration: 0.01 } : { duration: 0.35 }}
            />
            <motion.stop
              offset="100%"
              animate={{ stopColor: mood.faceEnd }}
              transition={reducedMotion ? { duration: 0.01 } : { duration: 0.35 }}
            />
          </radialGradient>
        </defs>

        {/* Outer soft ring */}
        <circle
          cx="70"
          cy="70"
          r="59"
          fill="none"
          stroke="rgba(255,255,255,0.75)"
          strokeWidth="3"
        />

        {/* Face base */}
        <circle cx="70" cy="70" r="56" fill={`url(#${gradId})`} />

        {/* Glossy specular highlight */}
        <ellipse
          cx="50"
          cy="38"
          rx="20"
          ry="10"
          transform="rotate(-18 50 38)"
          fill="rgba(255,255,255,0.42)"
        />

        {/* Cheeks */}
        <motion.ellipse
          cx="36"
          cy="78"
          rx="10"
          ry="6"
          animate={{ fill: mood.cheekColor, opacity: isTyping ? Math.min(0.6, mood.cheekOpacity + 0.12) : mood.cheekOpacity }}
          transition={transition}
        />
        <motion.ellipse
          cx="104"
          cy="78"
          rx="10"
          ry="6"
          animate={{ fill: mood.cheekColor, opacity: isTyping ? Math.min(0.6, mood.cheekOpacity + 0.12) : mood.cheekOpacity }}
          transition={transition}
        />

        {/* Eyebrows */}
        <motion.path
          d={mood.leftBrow}
          animate={{ d: mood.leftBrow, stroke: mood.stroke }}
          transition={transition}
          fill="none"
          strokeWidth="3.8"
          strokeLinecap="round"
        />
        <motion.path
          d={mood.rightBrow}
          animate={{ d: mood.rightBrow, stroke: mood.stroke }}
          transition={transition}
          fill="none"
          strokeWidth="3.8"
          strokeLinecap="round"
        />

        {/* Eyes */}
        {mood.eyeMode === 'starry' && !isTyping ? (
          <g>
            {/* Joyful starry-sparkle eyes for 5 stars */}
            <motion.path
              d="M 49 53 L 51.4 58.6 L 57.5 59.3 L 52.8 63.2 L 54.2 69 L 49 65.8 L 43.8 69 L 45.2 63.2 L 40.5 59.3 L 46.6 58.6 Z"
              fill={mood.stroke}
              animate={reducedMotion ? {} : { scale: [1, 1.12, 1], rotate: [0, 6, -6, 0] }}
              transition={reducedMotion ? { duration: 0.01 } : { duration: 2.2, repeat: Infinity }}
              style={{ transformOrigin: '49px 61px' }}
            />
            <motion.path
              d="M 91 53 L 93.4 58.6 L 99.5 59.3 L 94.8 63.2 L 96.2 69 L 91 65.8 L 85.8 69 L 87.2 63.2 L 82.5 59.3 L 88.6 58.6 Z"
              fill={mood.stroke}
              animate={reducedMotion ? {} : { scale: [1, 1.12, 1], rotate: [0, -6, 6, 0] }}
              transition={reducedMotion ? { duration: 0.01 } : { duration: 2.2, repeat: Infinity, delay: 0.15 }}
              style={{ transformOrigin: '91px 61px' }}
            />
          </g>
        ) : mood.eyeMode === 'happy' && !isTyping ? (
          <g>
            {/* Happy curved crescent eyes for 4 stars */}
            <motion.path
              d="M 41 64 Q 49 53 57 64"
              fill="none"
              stroke={mood.stroke}
              strokeWidth="4.4"
              strokeLinecap="round"
              initial={false}
            />
            <motion.path
              d="M 83 64 Q 91 53 99 64"
              fill="none"
              stroke={mood.stroke}
              strokeWidth="4.4"
              strokeLinecap="round"
              initial={false}
            />
          </g>
        ) : (
          <g>
            {/* Expressive round eyes with attentive pupils that follow comment typing */}
            <circle cx="49" cy="61" r="7.5" fill="#FFFFFF" opacity="0.92" />
            <circle cx="91" cy="61" r="7.5" fill="#FFFFFF" opacity="0.92" />
            <motion.circle
              cx="49"
              cy="61"
              r="4.3"
              animate={{
                cx: 49 + typingShiftX,
                cy: 61 + typingShiftY,
                fill: mood.stroke,
              }}
              transition={transition}
            />
            <motion.circle
              cx="91"
              cy="61"
              r="4.3"
              animate={{
                cx: 91 + typingShiftX,
                cy: 61 + typingShiftY,
                fill: mood.stroke,
              }}
              transition={transition}
            />
            {/* Specular eye catchlights */}
            <motion.circle
              cx="47.2"
              cy="59.2"
              r="1.5"
              fill="#FFFFFF"
              animate={{ cx: 47.2 + typingShiftX * 0.6, cy: 59.2 + typingShiftY * 0.6 }}
              transition={transition}
            />
            <motion.circle
              cx="89.2"
              cy="59.2"
              r="1.5"
              fill="#FFFFFF"
              animate={{ cx: 89.2 + typingShiftX * 0.6, cy: 59.2 + typingShiftY * 0.6 }}
              transition={transition}
            />
          </g>
        )}

        {/* Small tear droplet on 1 star */}
        <AnimatePresence>
          {rating === 1 && (
            <motion.path
              key="tear-drop"
              d="M 103 66 Q 107 72 103 76 Q 99 72 103 66 Z"
              fill="#38BDF8"
              initial={{ opacity: 0, y: -4 }}
              animate={
                reducedMotion
                  ? { opacity: 0.9, y: 0 }
                  : { opacity: [0.4, 0.95, 0.4], y: [0, 4, 0] }
              }
              exit={{ opacity: 0 }}
              transition={
                reducedMotion
                  ? { duration: 0.01 }
                  : { duration: 1.6, repeat: Infinity, ease: 'easeInOut' }
              }
            />
          )}
        </AnimatePresence>

        {/* Mouth */}
        {mood.openSmileFill && (
          <motion.path
            d={`${mood.mouthPath} Z`}
            animate={{ d: `${mood.mouthPath} Z` }}
            transition={transition}
            fill={mood.openSmileFill}
            opacity="0.92"
          />
        )}
        <motion.path
          d={mood.mouthPath}
          animate={{ d: mood.mouthPath, stroke: mood.stroke }}
          transition={transition}
          fill="none"
          strokeWidth="4.4"
          strokeLinecap="round"
          strokeLinejoin="round"
        />
      </motion.svg>

      {/* Typing / Listening live reaction pill */}
      <div className="mt-1.5 flex h-5 items-center justify-center">
        <AnimatePresence mode="wait">
          {isTyping ? (
            <motion.span
              key="typing-pill"
              initial={reducedMotion ? { opacity: 1 } : { opacity: 0, y: 4 }}
              animate={{ opacity: 1, y: 0 }}
              exit={reducedMotion ? { opacity: 0 } : { opacity: 0, y: -4 }}
              className="inline-flex items-center gap-1.5 rounded-full border border-[#CBEFF3] bg-[#EFFBFC] px-2.5 py-0.5 text-[10.5px] font-bold text-[#0A6C7A]"
              data-testid="feedback-typing-indicator"
            >
              <MessageSquareText className="h-3 w-3" />
              Reading your note...
            </motion.span>
          ) : commentLength >= 25 ? (
            <motion.span
              key="detail-pill"
              initial={reducedMotion ? { opacity: 1 } : { opacity: 0, y: 4 }}
              animate={{ opacity: 1, y: 0 }}
              exit={reducedMotion ? { opacity: 0 } : { opacity: 0, y: -4 }}
              className="inline-flex items-center gap-1 rounded-full border border-emerald-200 bg-emerald-50 px-2.5 py-0.5 text-[10.5px] font-bold text-emerald-700"
            >
              <CheckCircle2 className="h-3 w-3" />
              Thanks for the helpful detail!
            </motion.span>
          ) : null}
        </AnimatePresence>
      </div>
    </div>
  );
}

export function DigiQFeedbackModal({
  open,
  onOpenChange,
  onSubmit,
  onDismiss,
  role = 'patient',
  title,
  subtitle,
  contextLabel,
  dismissLabel = 'Maybe Later',
  submitLabel = 'Submit Feedback',
}: DigiQFeedbackModalProps) {
  const reducedMotion = Boolean(useReducedMotion());
  const [rating, setRating] = useState<number>(0);
  const [hoveredRating, setHoveredRating] = useState<number>(0);
  const [comment, setComment] = useState('');
  const [isTyping, setIsTyping] = useState(false);
  const [submitting, setSubmitting] = useState(false);
  const [submitted, setSubmitted] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const typingTimerRef = useRef<number | null>(null);
  const submittedRef = useRef(false);

  // Reset modal internal state whenever opened fresh
  useEffect(() => {
    if (open) {
      setRating(0);
      setHoveredRating(0);
      setComment('');
      setIsTyping(false);
      setSubmitting(false);
      setSubmitted(false);
      setError(null);
      submittedRef.current = false;
    }
    return () => {
      if (typingTimerRef.current) {
        window.clearTimeout(typingTimerRef.current);
      }
    };
  }, [open]);

  const activeRating = hoveredRating || rating;
  const mood = MOOD_MAP[activeRating] ?? MOOD_MAP[0];

  const defaultTitle =
    role === 'clinic'
      ? 'How is DigiQ working for your clinic?'
      : role === 'doctor'
        ? 'How is DigiQ helping your OPD?'
        : 'How was your DigiQ experience?';

  const defaultSubtitle =
    role === 'clinic'
      ? 'Rate your daily clinic workflow experience and share quick suggestions.'
      : role === 'doctor'
        ? 'Rate your Doctor Portal experience so we can keep improving your OPD flow.'
        : 'Takes just 10 seconds — your feedback shapes a smoother visit.';

  const handleCommentChange = (value: string) => {
    if (value.length > MAX_COMMENT_LENGTH) return;
    setComment(value);
    setError(null);
    setIsTyping(value.trim().length > 0);
    if (typingTimerRef.current) {
      window.clearTimeout(typingTimerRef.current);
    }
    if (value.trim().length > 0) {
      typingTimerRef.current = window.setTimeout(() => {
        setIsTyping(false);
      }, 900);
    }
  };

  const handleOpenChange = (nextOpen: boolean) => {
    if (!nextOpen && submitting) return;
    if (!nextOpen && !submittedRef.current) {
      onDismiss?.();
    }
    onOpenChange(nextOpen);
  };

  const handleDismissClick = () => {
    if (submitting) return;
    if (!submittedRef.current) {
      onDismiss?.();
    }
    onOpenChange(false);
  };

  const handleSubmit = async (e: FormEvent) => {
    e.preventDefault();
    if (rating < 1 || rating > 5) {
      setError('Please select a star rating between 1 and 5.');
      return;
    }
    setSubmitting(true);
    setError(null);
    setIsTyping(false);
    try {
      await onSubmit({
        rating,
        comment: comment.trim() ? comment.trim() : null,
      });
      submittedRef.current = true;
      setSubmitted(true);
    } catch (err) {
      setError(
        err instanceof Error ? err.message : 'Unable to submit feedback. Please try again.',
      );
    } finally {
      setSubmitting(false);
    }
  };

  return (
    <Dialog open={open} onOpenChange={handleOpenChange}>
      <DialogContent
        className="max-h-[92dvh] overflow-y-auto rounded-[26px] border border-[#D4E6F8] bg-white p-0 shadow-[0_32px_70px_-24px_rgba(16,35,93,0.45)] sm:max-w-[460px]"
        data-testid="digiq-feedback-modal"
      >
        {/* Top DigiQ Brand Entrance Header */}
        <div className="relative overflow-hidden bg-gradient-to-br from-[#172C83] via-[#2652C9] to-[#12BFD0] px-6 pb-5 pt-6 text-white">
          {!reducedMotion && (
            <>
              <motion.div
                aria-hidden="true"
                className="pointer-events-none absolute -right-8 -top-10 h-32 w-32 rounded-full bg-white/12 blur-2xl"
                animate={{ scale: [1, 1.18, 1], opacity: [0.45, 0.75, 0.45] }}
                transition={{ duration: 4.5, repeat: Infinity, ease: 'easeInOut' }}
              />
              <motion.div
                aria-hidden="true"
                className="pointer-events-none absolute -bottom-10 -left-8 h-28 w-28 rounded-full bg-[#5EEAD4]/25 blur-2xl"
                animate={{ scale: [1, 1.15, 1], opacity: [0.4, 0.7, 0.4] }}
                transition={{ duration: 5.2, repeat: Infinity, ease: 'easeInOut', delay: 0.4 }}
              />
            </>
          )}

          <div className="relative flex items-center gap-3">
            <motion.div
              initial={reducedMotion ? false : { scale: 0.65, rotate: -14, opacity: 0 }}
              animate={{ scale: 1, rotate: 0, opacity: 1 }}
              transition={
                reducedMotion
                  ? { duration: 0.01 }
                  : { type: 'spring', stiffness: 320, damping: 18 }
              }
              className="grid h-11 w-11 shrink-0 place-items-center rounded-2xl bg-white/95 p-1.5 shadow-[0_10px_22px_-8px_rgba(16,35,93,0.5)] ring-2 ring-white/30"
            >
              <DigiQMark className="h-8 w-8" />
            </motion.div>
            <div className="min-w-0 pr-6">
              <div className="inline-flex items-center gap-1.5 rounded-full bg-white/15 px-2.5 py-0.5 text-[10px] font-bold uppercase tracking-[0.14em] text-white/95 backdrop-blur-sm">
                <Sparkles className="h-3 w-3 text-[#A5F3FC]" />
                DigiQ Feedback
              </div>
              <DialogTitle className="mt-1 text-base font-extrabold leading-snug tracking-tight text-white sm:text-lg">
                {submitted ? 'Thank You for Sharing!' : title || defaultTitle}
              </DialogTitle>
              <DialogDescription className="mt-0.5 text-xs text-white/85">
                {submitted
                  ? 'Your review has been received by the DigiQ team.'
                  : subtitle || defaultSubtitle}
              </DialogDescription>
            </div>
          </div>

          {contextLabel && !submitted && (
            <div className="relative mt-3 inline-flex max-w-full items-center gap-1.5 rounded-xl border border-white/20 bg-white/12 px-3 py-1 text-[11px] font-semibold text-white/95 backdrop-blur-xs">
              <span className="truncate">{contextLabel}</span>
            </div>
          )}
        </div>

        {/* Body */}
        <div className="px-6 pb-6 pt-5">
          <AnimatePresence mode="wait">
            {submitted ? (
              <motion.div
                key="feedback-thank-you"
                initial={reducedMotion ? { opacity: 1 } : { opacity: 0, scale: 0.94, y: 8 }}
                animate={{ opacity: 1, scale: 1, y: 0 }}
                exit={{ opacity: 0 }}
                transition={reducedMotion ? { duration: 0.01 } : { duration: 0.28 }}
                className="flex flex-col items-center py-3 text-center"
                data-testid="feedback-thank-you-state"
              >
                <div className="relative mb-3">
                  {!reducedMotion &&
                    [0, 1, 2, 3, 4, 5].map((idx) => {
                      const angle = (idx / 6) * Math.PI * 2;
                      const tx = Math.cos(angle) * 52;
                      const ty = Math.sin(angle) * 44;
                      const colors = [
                        'bg-[#315CEB]',
                        'bg-[#12BFD0]',
                        'bg-amber-400',
                        'bg-emerald-400',
                        'bg-pink-400',
                        'bg-[#087DE5]',
                      ];
                      return (
                        <motion.span
                          key={idx}
                          aria-hidden="true"
                          className={cn(
                            'pointer-events-none absolute left-1/2 top-1/2 h-2 w-2 rounded-full',
                            colors[idx % colors.length],
                          )}
                          initial={{ x: 0, y: 0, opacity: 1, scale: 0.4 }}
                          animate={{ x: tx, y: ty, opacity: 0, scale: 1.25 }}
                          transition={{ duration: 0.9, ease: 'easeOut', delay: 0.08 }}
                        />
                      );
                    })}
                  <motion.div
                    initial={reducedMotion ? false : { scale: 0.5, rotate: -10 }}
                    animate={{ scale: 1, rotate: 0 }}
                    transition={
                      reducedMotion
                        ? { duration: 0.01 }
                        : { type: 'spring', stiffness: 300, damping: 16 }
                    }
                    className="grid h-20 w-20 place-items-center rounded-full bg-gradient-to-br from-emerald-400 to-[#12BFD0] text-white shadow-[0_14px_30px_-10px_rgba(18,191,208,0.65)]"
                  >
                    <CheckCircle2 className="h-10 w-10" />
                  </motion.div>
                </div>

                <div className="flex items-center gap-1" aria-label={`Rated ${rating} out of 5 stars`}>
                  {[1, 2, 3, 4, 5].map((star) => (
                    <Star
                      key={star}
                      className={cn(
                        'h-5 w-5',
                        star <= rating
                          ? 'fill-amber-400 text-amber-400'
                          : 'fill-slate-100 text-slate-200',
                      )}
                    />
                  ))}
                </div>

                <h3 className="mt-3 text-lg font-extrabold text-[#172B4D]">
                  We appreciate your feedback!
                </h3>
                <p className="mt-1.5 max-w-xs text-xs leading-relaxed text-[#5F6F86]">
                  Your {rating}-star review has been saved and is pending moderation. You can view
                  or manage your feedback anytime in your portal.
                </p>

                <Button
                  type="button"
                  onClick={() => onOpenChange(false)}
                  className="mt-5 h-10 w-full rounded-xl bg-gradient-to-r from-[#172C83] via-[#315CEB] to-[#087DE5] text-xs font-bold text-white shadow-sm hover:opacity-95"
                  data-testid="button-feedback-done"
                >
                  Done
                </Button>
              </motion.div>
            ) : (
              <motion.form
                key="feedback-form"
                initial={reducedMotion ? { opacity: 1 } : { opacity: 0, y: 6 }}
                animate={{ opacity: 1, y: 0 }}
                exit={{ opacity: 0, y: -6 }}
                transition={reducedMotion ? { duration: 0.01 } : { duration: 0.2 }}
                onSubmit={handleSubmit}
                className="space-y-4"
              >
                {/* Expressive Animated Smiley */}
                <AnimatedFeedbackSmiley
                  rating={activeRating}
                  isTyping={isTyping}
                  commentLength={comment.trim().length}
                  reducedMotion={reducedMotion}
                />

                {/* Interactive 1-5 Star Selector */}
                <div className="flex flex-col items-center gap-2.5">
                  <div
                    role="radiogroup"
                    aria-label="Rate DigiQ from 1 to 5 stars"
                    className="flex items-center justify-center gap-1.5 sm:gap-2"
                    onMouseLeave={() => setHoveredRating(0)}
                  >
                    {[1, 2, 3, 4, 5].map((star) => {
                      const filled = star <= activeRating;
                      const isSelected = rating === star;
                      return (
                        <motion.button
                          key={star}
                          type="button"
                          role="radio"
                          aria-checked={isSelected}
                          aria-label={`${star} ${star === 1 ? 'star' : 'stars'} — ${MOOD_MAP[star].label}`}
                          onClick={() => {
                            setRating(star);
                            setError(null);
                          }}
                          onMouseEnter={() => setHoveredRating(star)}
                          onFocus={() => setHoveredRating(star)}
                          onBlur={() => setHoveredRating(0)}
                          whileHover={reducedMotion ? undefined : { scale: 1.15, y: -2 }}
                          whileTap={reducedMotion ? undefined : { scale: 0.92 }}
                          className={cn(
                            'grid h-12 w-12 place-items-center rounded-2xl border transition-colors focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-[#087DE5] sm:h-13 sm:w-13',
                            filled
                              ? 'border-amber-200 bg-amber-50/85 shadow-[0_6px_16px_-10px_rgba(245,158,11,0.65)]'
                              : 'border-[#E2ECF8] bg-[#F8FBFF] hover:border-[#BFD7F5]',
                          )}
                          data-testid={`feedback-star-${star}`}
                        >
                          <Star
                            className={cn(
                              'h-7 w-7 transition-colors',
                              filled
                                ? 'fill-amber-400 text-amber-400'
                                : 'fill-transparent text-[#B4C4DC]',
                            )}
                          />
                        </motion.button>
                      );
                    })}
                  </div>

                  {/* Mood Badge */}
                  <div className="flex flex-col items-center text-center">
                    <span
                      className={cn(
                        'inline-flex items-center rounded-full border px-3 py-1 text-xs font-extrabold tracking-tight transition-colors',
                        mood.badgeBg,
                        mood.badgeText,
                        mood.badgeBorder,
                      )}
                      data-testid="feedback-mood-label"
                    >
                      {activeRating > 0 ? `${activeRating}/5 · ${mood.label}` : mood.label}
                    </span>
                    <p className="mt-1 text-[11.5px] text-[#5F6F86]">{mood.subline}</p>
                  </div>
                </div>

                {/* Comment Textarea */}
                <div className="space-y-1.5">
                  <div className="flex items-center justify-between text-xs">
                    <label
                      htmlFor="digiq-feedback-comment"
                      className="font-semibold text-[#172B4D]"
                    >
                      Comments{' '}
                      <span className="font-normal text-[#718096]">(optional)</span>
                    </label>
                    <span className="text-[11px] font-medium text-[#718096]">
                      {comment.length} / {MAX_COMMENT_LENGTH}
                    </span>
                  </div>
                  <Textarea
                    id="digiq-feedback-comment"
                    rows={3}
                    value={comment}
                    onChange={(e) => handleCommentChange(e.target.value)}
                    placeholder={mood.placeholder}
                    maxLength={MAX_COMMENT_LENGTH}
                    className="resize-none rounded-xl border-[#D4E3F5] bg-[#FAFCFF] text-sm text-[#172B4D] placeholder:text-[#94A3B8] focus-visible:border-[#087DE5] focus-visible:ring-[#087DE5]/20"
                    data-testid="textarea-feedback-comment"
                  />
                </div>

                {error && (
                  <div
                    className="flex items-start gap-2 rounded-xl border border-rose-200 bg-rose-50 px-3.5 py-2.5 text-xs font-semibold text-rose-700"
                    data-testid="feedback-modal-error"
                  >
                    <AlertCircle className="mt-0.5 h-4 w-4 shrink-0" />
                    <span>{error}</span>
                  </div>
                )}

                {/* Actions */}
                <div className="flex flex-col-reverse gap-2 pt-1 sm:flex-row sm:items-center sm:justify-end">
                  <Button
                    type="button"
                    variant="outline"
                    disabled={submitting}
                    onClick={handleDismissClick}
                    className="h-10 rounded-xl border-[#DCE6F7] text-xs font-semibold text-[#4A5975] hover:bg-[#F5F8FE]"
                    data-testid="button-feedback-dismiss"
                  >
                    {dismissLabel}
                  </Button>
                  <Button
                    type="submit"
                    disabled={submitting || rating < 1}
                    className="h-10 rounded-xl bg-gradient-to-r from-[#172C83] via-[#315CEB] to-[#087DE5] px-5 text-xs font-bold text-white shadow-[0_10px_22px_-12px_rgba(49,92,235,0.75)] hover:opacity-95 disabled:opacity-50"
                    data-testid="button-feedback-submit"
                  >
                    {submitting ? (
                      <>
                        <Loader2 className="mr-1.5 h-3.5 w-3.5 animate-spin" />
                        Submitting...
                      </>
                    ) : (
                      submitLabel
                    )}
                  </Button>
                </div>
              </motion.form>
            )}
          </AnimatePresence>
        </div>
      </DialogContent>
    </Dialog>
  );
}
