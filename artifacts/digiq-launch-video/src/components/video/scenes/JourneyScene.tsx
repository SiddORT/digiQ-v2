import { useState } from 'react';
import { AnimatePresence, motion } from 'framer-motion';
import { useSceneTimer } from '@/lib/video';

const IMG = `${import.meta.env.BASE_URL}images/`;
const STEPS = [
  { word: 'Know.', img: 'journey-know.jpg', head: 'Scan Clinic QR', copy: 'See real-time doctor slots with zero app download.' },
  { word: 'Plan.', img: 'journey-plan.jpg', head: 'Get Live Token', copy: 'Smart arrival time calculated from live queue pace.' },
  { word: 'Arrive.', img: 'journey-arrive.jpg', head: 'Walk In On Time', copy: 'A WhatsApp or SMS alert says when to leave.' },
  { word: 'Consult.', img: 'journey-consult.jpg', head: 'One-Click OPD', copy: 'The doctor calls you in. No crowd, no guessing.' },
];
const STEP_MS = 2560;

export function JourneyScene() {
  const [step, setStep] = useState(0);
  useSceneTimer([1, 2, 3].map((n) => ({ time: n * STEP_MS, callback: () => setStep(n) })));
  const s = STEPS[step];
  return (
    <motion.div
      className="absolute inset-0 overflow-hidden bg-[#f6faff]"
      initial={{ y: '100%' }} animate={{ y: 0 }} exit={{ y: '-100%' }}
      transition={{ duration: 0.6, ease: [0.7, 0, 0.2, 1] }}
    >
      <div className="absolute inset-x-0 top-0 h-[0.35vw]" style={{ background: 'linear-gradient(90deg,#10235d,#315ceb 52%,#12bfd0)' }} />
      <div className="absolute left-[5vw] top-[3.2vw] text-[1.1vw] font-extrabold tracking-[0.16em] uppercase text-[#087de5]">The 4-step patient journey</div>
      <div className="absolute left-[5vw] top-[5vw] dq-display font-extrabold text-[3.4vw] flex gap-[1.1vw]">
        {STEPS.map((t, i) => (
          <motion.span key={t.word} animate={{ color: i === step ? '#315ceb' : i < step ? '#10235d' : '#c3d3ee' }} transition={{ duration: 0.3 }}>{t.word}</motion.span>
        ))}
      </div>
      <div className="absolute left-[5vw] top-[12.5vw] w-[50vw] h-[34vw] rounded-[1.6vw] overflow-hidden bg-[#eef5ff] shadow-[0_2vw_4vw_-2vw_rgba(16,35,93,0.35)]">
        <AnimatePresence mode="sync">
          <motion.img
            key={s.img}
            src={`${IMG}${s.img}`}
            className="absolute inset-0 w-full h-full object-cover"
            style={{ objectPosition: 'center 30%' }}
            initial={{ clipPath: 'inset(0 0 0 100%)', scale: 1.15 }}
            animate={{ clipPath: 'inset(0 0 0 0%)', scale: 1.03 }}
            exit={{ opacity: 1 }}
            transition={{ clipPath: { duration: 0.6, ease: [0.7, 0, 0.2, 1] }, scale: { duration: 2.8, ease: 'easeOut' } }}
          />
        </AnimatePresence>
      </div>
      <div className="absolute left-[59vw] right-[5vw] top-[13vw]">
        <AnimatePresence mode="popLayout">
          <motion.div key={step} initial={{ opacity: 0, y: 40 }} animate={{ opacity: 1, y: 0 }} exit={{ opacity: 0, y: -40 }} transition={{ duration: 0.45 }}>
            <div className="dq-display font-extrabold text-[12vw] leading-[0.9] text-transparent" style={{ WebkitTextStroke: '0.2vw #315ceb' }}>0{step + 1}</div>
            <div className="mt-[1.5vw] inline-block rounded-full bg-[#10235d] text-white px-[1vw] py-[0.35vw] text-[1.1vw] font-extrabold uppercase tracking-[0.08em]">
              <span className="text-[#6ee7f5]">Step 0{step + 1}</span> {s.word.replace('.', '')}
            </div>
            <div className="mt-[1vw] dq-display font-extrabold text-[3vw] text-[#10235d] leading-[1.1]">{s.head}</div>
            <div className="mt-[0.8vw] text-[1.5vw] text-[#4a5975] font-medium leading-[1.4]">{s.copy}</div>
          </motion.div>
        </AnimatePresence>
      </div>
      <div className="absolute left-[59vw] right-[5vw] bottom-[5vw] flex gap-[0.6vw]">
        {STEPS.map((t, i) => (
          <div key={t.word} className="flex-1 h-[0.4vw] rounded-full bg-[#d8e6fb] overflow-hidden">
            <motion.div className="h-full bg-[#12bfd0] origin-left" initial={{ scaleX: 0 }} animate={{ scaleX: i <= step ? 1 : 0 }} transition={{ duration: i === step ? STEP_MS / 1000 : 0.2, ease: 'linear' }} />
          </div>
        ))}
      </div>
    </motion.div>
  );
}
