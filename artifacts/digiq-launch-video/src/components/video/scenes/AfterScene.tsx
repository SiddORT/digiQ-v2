import { motion } from 'framer-motion';

const IMG = `${import.meta.env.BASE_URL}images/`;
const CHIPS = ['30-sec QR check-in', 'Live token tracking', 'WhatsApp & SMS alerts'];

export function AfterScene() {
  return (
    <motion.div
      className="absolute inset-0 overflow-hidden bg-[#f6faff]"
      initial={{ clipPath: 'polygon(60% 0, 100% 0, 100% 100%, 60% 100%)' }}
      animate={{ clipPath: 'polygon(0% 0, 100% 0, 100% 100%, 0% 100%)' }}
      exit={{ opacity: 0, scale: 1.08 }}
      transition={{ duration: 0.7, ease: [0.7, 0, 0.2, 1] }}
    >
      <motion.img
        src={`${IMG}hero-clinic-after.jpg`}
        className="absolute left-0 top-0 h-full w-[62%] object-cover"
        style={{ objectPosition: 'center 55%' }}
        initial={{ scale: 1.14 }} animate={{ scale: 1 }} transition={{ duration: 5, ease: 'easeOut' }}
      />
      <motion.div
        className="absolute top-0 bottom-0 w-[0.5vw] bg-[#12bfd0]"
        initial={{ left: '60%' }} animate={{ left: '61.5%' }} transition={{ duration: 0.7 }}
      />
      <motion.div
        className="absolute left-[2.5vw] top-[2.5vw] rounded-full px-[1.2vw] py-[0.5vw] text-white font-extrabold uppercase tracking-[0.12em] text-[1.1vw] border border-white/30"
        style={{ background: 'linear-gradient(90deg,#172c83,#315ceb 65%,#087de5)' }}
        initial={{ opacity: 0, scale: 0.8 }} animate={{ opacity: 1, scale: 1 }} transition={{ delay: 0.6, type: 'spring', stiffness: 260, damping: 18 }}
      >
        With DigiQ
      </motion.div>
      <div className="absolute right-0 top-0 bottom-0 w-[38%] flex flex-col justify-center px-[3.5vw]"
        style={{ background: 'radial-gradient(ellipse at 90% 10%, rgba(188,238,246,0.6), transparent 60%), #f6faff' }}>
        <h1 className="dq-display font-extrabold text-[#10235d] text-[3.6vw] leading-[1.06]">
          {['From', 'Crowded', 'Lobbies', 'to'].map((w, i) => (
            <motion.span key={w} className="inline-block mr-[0.8vw]" initial={{ y: '60%', opacity: 0 }} animate={{ y: 0, opacity: 1 }} transition={{ delay: 0.6 + i * 0.08, duration: 0.5 }}>{w}</motion.span>
          ))}
          <br />
          <motion.span className="inline-block text-[#315ceb] mr-[0.8vw]" initial={{ y: '60%', opacity: 0 }} animate={{ y: 0, opacity: 1 }} transition={{ delay: 1.0, duration: 0.5 }}>Calm, On-Time</motion.span>
          <motion.span className="inline-block text-[#0fa9bc]" initial={{ y: '60%', opacity: 0 }} animate={{ y: 0, opacity: 1 }} transition={{ delay: 1.15, duration: 0.5 }}>Clinics</motion.span>
        </h1>
        <motion.p className="mt-[1.4vw] text-[#4a5975] text-[1.35vw] font-medium leading-[1.45]" initial={{ opacity: 0, y: 12 }} animate={{ opacity: 1, y: 0 }} transition={{ delay: 1.6, duration: 0.5 }}>
          QR booking, live digital tokens and automatic alerts. Zero app downloads.
        </motion.p>
        <div className="mt-[1.8vw] flex flex-col gap-[0.7vw]">
          {CHIPS.map((c, i) => (
            <motion.div key={c} className="flex items-center gap-[0.8vw] text-[#172c83] font-bold text-[1.35vw]"
              initial={{ opacity: 0, x: 30 }} animate={{ opacity: 1, x: 0 }} transition={{ delay: 2.3 + i * 0.25, duration: 0.45 }}>
              <span className="w-[1.6vw] h-[1.6vw] rounded-full bg-[#0fa9bc] text-white grid place-items-center text-[1vw]">✓</span>{c}
            </motion.div>
          ))}
        </div>
      </div>
    </motion.div>
  );
}
