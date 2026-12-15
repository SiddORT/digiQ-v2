import { motion } from 'framer-motion';

const IMG = `${import.meta.env.BASE_URL}images/`;
const LINES = ['Long uncertain waits.', 'Paper token registers.', 'Repeated desk inquiries.'];

export function BeforeScene() {
  return (
    <motion.div className="absolute inset-0 overflow-hidden bg-[#10235d]" exit={{ opacity: 1 }} transition={{ duration: 0.6 }}>
      <motion.img
        src={`${IMG}hero-clinic-before.jpg`}
        className="absolute inset-0 w-full h-full object-cover"
        style={{ filter: 'saturate(0.55) contrast(1.02)', objectPosition: 'center 40%' }}
        initial={{ scale: 1 }}
        animate={{ scale: 1.12 }}
        transition={{ duration: 5.4, ease: 'linear' }}
      />
      <div className="absolute inset-0" style={{ background: 'linear-gradient(90deg, rgba(16,35,93,0.94) 0%, rgba(16,35,93,0.75) 42%, rgba(16,35,93,0.1) 75%)' }} />
      <div className="absolute left-[6vw] top-[50%] -translate-y-1/2">
        <motion.div
          className="inline-flex items-center gap-[0.6vw] rounded-full px-[1.2vw] py-[0.5vw] bg-[rgba(30,41,59,0.85)] border border-white/20 text-[#f8fafc] font-extrabold uppercase tracking-[0.12em] text-[1.1vw]"
          initial={{ opacity: 0, y: -20 }} animate={{ opacity: 1, y: 0 }} transition={{ delay: 0.15, duration: 0.5 }}
        >
          <span className="w-[0.6vw] h-[0.6vw] rounded-full bg-[#e2554f]" /> Before DigiQ
        </motion.div>
        <div className="mt-[2.4vw] flex flex-col gap-[0.8vw]">
          {LINES.map((l, i) => (
            <div key={l} className="relative w-fit">
              <motion.div
                className="dq-display font-extrabold text-[#f6faff] text-[4.6vw] leading-[1.05]"
                initial={{ x: '-40%', opacity: 0 }}
                animate={{ x: 0, opacity: [0, 1, 1, 0.55] }}
                transition={{ delay: 0.5 + i * 0.9, duration: 0.55, ease: [0.2, 0.9, 0.2, 1], opacity: { times: [0, 0.3, 0.6, 1], duration: 3.4 - i * 0.9 + 0.5 } }}
              >
                {l}
              </motion.div>
              <motion.div
                className="absolute left-0 right-0 top-[54%] h-[0.45vw] bg-[#12bfd0] origin-left rounded-full"
                initial={{ scaleX: 0 }} animate={{ scaleX: 1 }} transition={{ delay: 3.2 + i * 0.15, duration: 0.4, ease: 'easeOut' }}
              />
            </div>
          ))}
        </div>
      </div>
      <motion.div
        className="absolute top-0 bottom-0 w-[2vw] bg-[#12bfd0]"
        style={{ boxShadow: '0 0 4vw 1vw rgba(18,191,208,0.35)' }}
        initial={{ left: '102%' }}
        animate={{ left: '60%' }}
        transition={{ delay: 4.4, duration: 0.6, ease: 'easeIn' }}
      />
    </motion.div>
  );
}
