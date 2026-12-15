import { motion } from 'framer-motion';

const IMG = `${import.meta.env.BASE_URL}images/`;

function Screen({ src, label, className, delay, from }: { src: string; label: string; className: string; delay: number; from: { x?: string; y?: string; rotate?: number } }) {
  return (
    <motion.div className={`absolute ${className}`} initial={{ opacity: 0, ...from }} animate={{ opacity: 1, x: 0, y: 0, rotate: 0 }}
      transition={{ delay, type: 'spring', stiffness: 120, damping: 20 }}>
      <div className="rounded-[0.9vw] overflow-hidden border border-white/20 bg-[#0b1636] shadow-[0_2vw_4vw_-1vw_rgba(0,0,0,0.5)] aspect-[16/10]">
        <img src={`${IMG}${src}`} className="w-full h-full object-cover object-top" />
      </div>
      <div className="mt-[0.7vw] text-[1.2vw] font-bold text-[#a5f3fc] tracking-[0.02em]">{label}</div>
    </motion.div>
  );
}

export function ProductScene() {
  return (
    <motion.div className="absolute inset-0 overflow-hidden" style={{ background: 'linear-gradient(125deg,#0d1f54 0%,#172c83 55%,#087de5 100%)' }}
      initial={{ opacity: 0 }} animate={{ opacity: 1 }} exit={{ opacity: 0, scale: 1.05 }} transition={{ duration: 0.5 }}>
      <motion.div className="absolute left-[5vw] top-[3.5vw] dq-display font-extrabold text-white text-[3.2vw] leading-[1.1]"
        initial={{ opacity: 0, y: 20 }} animate={{ opacity: 1, y: 0 }} transition={{ delay: 0.2, duration: 0.5 }}>
        One OS for patients, <span className="text-[#12bfd0]">front desk & doctors.</span>
      </motion.div>
      <Screen src="patient-qr-booking.jpg" label="Express QR Booking" className="left-[5vw] top-[17vw] w-[24vw]" delay={0.9} from={{ x: '-60vw', rotate: -6 }} />
      <Screen src="waiting-room-tv-display.jpg" label="Waiting Room TV Display" className="left-[31vw] top-[13vw] w-[38vw]" delay={0.4} from={{ y: '50vw' }} />
      <Screen src="clinic-portal-login.jpg" label="Clinic Portal" className="right-[5vw] top-[11vw] w-[22vw]" delay={1.2} from={{ x: '40vw', rotate: 6 }} />
      <Screen src="doctor-portal-login.jpg" label="Doctor Portal" className="right-[5vw] top-[27vw] w-[22vw]" delay={1.45} from={{ x: '40vw', rotate: 6 }} />
      <motion.div className="absolute left-[31vw] bottom-[3.5vw] text-[1.3vw] text-[#d8e6fb] font-semibold"
        initial={{ opacity: 0 }} animate={{ opacity: 1 }} transition={{ delay: 2.2, duration: 0.5 }}>
        "Now Serving" & "Next Up" on screen. Turn alerts on WhatsApp, SMS & email.
      </motion.div>
    </motion.div>
  );
}
