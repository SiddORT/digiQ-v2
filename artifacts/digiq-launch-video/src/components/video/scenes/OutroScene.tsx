import { motion } from 'framer-motion';

const IMG = `${import.meta.env.BASE_URL}images/`;

export function OutroScene() {
  return (
    <motion.div className="absolute inset-0 flex flex-col items-center justify-center"
      style={{ background: 'radial-gradient(ellipse 60% 70% at 85% 10%, rgba(188,238,246,0.55), transparent 70%), radial-gradient(ellipse 60% 70% at 10% 90%, rgba(219,234,254,0.8), transparent 70%), #f6faff' }}
      initial={{ opacity: 0 }} animate={{ opacity: [0, 1, 1, 0] }} transition={{ duration: 4.7, times: [0, 0.1, 0.9, 1] }}>
      <motion.img src={`${IMG}digiq-logo.png`} className="w-[30vw]" initial={{ scale: 0.7, opacity: 0 }} animate={{ scale: 1, opacity: 1 }}
        transition={{ delay: 0.2, type: 'spring', stiffness: 140, damping: 16 }} />
      <motion.div className="mt-[2vw] dq-display font-extrabold text-[#10235d] text-[3vw]" initial={{ opacity: 0, y: 20 }} animate={{ opacity: 1, y: 0 }} transition={{ delay: 0.9, duration: 0.5 }}>
        Calm, on-time clinics. <span className="text-[#315ceb]">Live in minutes.</span>
      </motion.div>
      <motion.div className="mt-[1.2vw] h-[0.3vw] w-[18vw] rounded-full origin-center" style={{ background: 'linear-gradient(90deg,#10235d,#315ceb,#12bfd0)' }}
        initial={{ scaleX: 0 }} animate={{ scaleX: 1 }} transition={{ delay: 1.3, duration: 0.6 }} />
      <motion.div className="mt-[1.2vw] text-[1.4vw] text-[#4a5975] font-semibold" initial={{ opacity: 0 }} animate={{ opacity: 1 }} transition={{ delay: 1.6, duration: 0.5 }}>
        Zero app downloads · Zero hardware lock-in
      </motion.div>
      <motion.div className="absolute bottom-[3vw] flex items-center gap-[0.8vw] text-[1.1vw] text-[#64748b] font-semibold" initial={{ opacity: 0 }} animate={{ opacity: 1 }} transition={{ delay: 2, duration: 0.5 }}>
        A product by <img src={`${IMG}onerooftech-logo.jpg`} className="h-[1.6vw] mix-blend-multiply" /> One Roof Technologies
      </motion.div>
    </motion.div>
  );
}
