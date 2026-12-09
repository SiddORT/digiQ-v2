import { motion, useReducedMotion } from 'framer-motion';
import {
  ArrowRight,
  BellRing,
  CheckCircle2,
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
    iconBg: 'bg-[#EEF4FF] border-[#D3E3FD]',
    iconColor: 'text-[#172C83]',
  },
  {
    id: 'followup-reminders',
    title: 'Automated Follow-Up Reminders',
    status: 'Up Next',
    description:
      'Schedule next-visit reminders right from the consultation screen and let DigiQ automatically nudge patients via SMS or WhatsApp so care plans stay on track.',
    highlights: ['SMS & WhatsApp nudges', 'Custom review intervals', 'One-tap rebooking link'],
    icon: BellRing,
    iconBg: 'bg-[#E9F9FB] border-[#BCECF2]',
    iconColor: 'text-[#0B8E9B]',
  },
  {
    id: 'opd-billing',
    title: 'OPD Billing & Instant Receipts',
    status: 'Planned',
    description:
      'Generate consultation invoices at checkout, track cash, UPI, and card payment modes, and share clean digital receipts with patients immediately.',
    highlights: ['Consultation invoicing', 'UPI, card & cash tracking', 'Shareable PDF receipts'],
    icon: Receipt,
    iconBg: 'bg-[#EEF5FF] border-[#CFE1FC]',
    iconColor: 'text-[#087DE5]',
  },
  {
    id: 'lab-reports',
    title: 'Lab Reports & Visit Attachments',
    status: 'Planned',
    description:
      'Attach diagnostic reports, imaging scans, and test orders directly to each patient record so doctors can compare results across visits without paper folders.',
    highlights: ['Diagnostic report uploads', 'Test order tracking', 'Linked to patient visits'],
    icon: FlaskConical,
    iconBg: 'bg-[#F0F4FF] border-[#D5DFFC]',
    iconColor: 'text-[#315CEB]',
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
          ? 'border-[#BCECF2] bg-[#E8FAFC] text-[#0B7C88]'
          : 'border-[#D4E2FA] bg-[#F1F6FF] text-[#315CEB]'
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
      className="scroll-mt-20 py-16 lg:py-24"
    >
      <div className="mx-auto max-w-7xl px-4 sm:px-6 lg:px-8">
        {/* Section Header */}
        <motion.div {...fadeUp} className="mx-auto max-w-2xl text-center">
          <div className="portal-glass-pill inline-flex items-center gap-2 rounded-full px-3.5 py-1.5 text-[11px] font-bold uppercase tracking-[0.16em] text-[#087DE5]">
            <Sparkles className="h-3.5 w-3.5 text-[#12BFD0]" />
            Coming Soon · What&apos;s Next
          </div>
          <h2 className="mt-3.5 text-3xl font-extrabold tracking-tight text-[#10235D] sm:text-4xl">
            Expanding Beyond Queue Management
          </h2>
          <p className="mt-3 text-[15px] leading-relaxed text-[#5F6F86]">
            See where DigiQ is headed next. We are building connected clinical and front-desk tools so doctors and clinics can manage consultations, records, and follow-ups in one place.
          </p>
        </motion.div>

        {/* Flagship Upcoming Feature: Digital Prescriptions & Patient Records */}
        <motion.div
          {...fadeUp}
          data-testid="roadmap-flagship-card"
          className="portal-glass-panel relative mt-10 overflow-hidden rounded-[28px] p-6 sm:p-8 lg:mt-12 lg:p-10"
        >
          {/* Subtle atmospheric highlight */}
          <div
            aria-hidden="true"
            className="pointer-events-none absolute -right-24 -top-24 h-72 w-72 rounded-full bg-[#12BFD0]/15 blur-3xl"
          />
          <div
            aria-hidden="true"
            className="pointer-events-none absolute -bottom-24 left-12 h-64 w-64 rounded-full bg-[#315CEB]/10 blur-3xl"
          />

          <div className="relative grid grid-cols-1 items-center gap-8 lg:grid-cols-12 lg:gap-10">
            {/* Left: Narrative & Capabilities */}
            <div className="lg:col-span-7">
              <div className="flex flex-wrap items-center gap-2.5">
                <StatusBadge status="Up Next" />
                <span className="inline-flex items-center gap-1.5 rounded-full border border-[#D4E3FA] bg-white/80 px-3 py-1 text-[11px] font-bold uppercase tracking-[0.12em] text-[#172C83]">
                  <Stethoscope className="h-3.5 w-3.5 text-[#315CEB]" />
                  Flagship for Doctors
                </span>
              </div>

              <h3 className="mt-4 text-2xl font-extrabold tracking-tight text-[#10235D] sm:text-[28px]">
                Digital Prescriptions &amp; Patient Records
              </h3>

              <p className="mt-3 text-[15px] leading-relaxed text-[#3F5170]">
                Move seamlessly from calling the next token to writing a clean digital prescription. Doctors will create, store, print, and share prescriptions directly from DigiQ—while keeping every patient&apos;s prescription history organized across visits.
              </p>

              <ul className="mt-5 grid gap-2.5 sm:grid-cols-2">
                {FLAGSHIP_CAPABILITIES.map((point) => (
                  <li
                    key={point}
                    className="flex items-start gap-2.5 text-[13.5px] leading-snug text-[#273B63]"
                  >
                    <CheckCircle2 className="mt-0.5 h-4 w-4 shrink-0 text-[#0FA9BC]" />
                    <span>{point}</span>
                  </li>
                ))}
              </ul>
            </div>

            {/* Right: Daylight Glass Prescription Preview Card */}
            <div className="lg:col-span-5">
              <div className="portal-glass-tile rounded-2xl p-4 sm:p-5 shadow-[0_18px_40px_-22px_rgba(16,35,93,0.22)]">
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
                  <span className="rounded-lg border border-[#D4E3FA] bg-white/85 px-2 py-0.5 font-mono text-[10.5px] font-bold text-[#172C83]">
                    Preview
                  </span>
                </div>

                {/* Patient & Visit Context */}
                <div className="mt-3 flex flex-wrap items-center justify-between gap-2 rounded-xl border border-[#E2EEFC] bg-white/75 px-3 py-2 text-[11.5px]">
                  <span className="font-bold text-[#172B4D]">Rohan Deshmukh · 34M</span>
                  <span className="inline-flex items-center gap-1 font-semibold text-[#0B8E9B]">
                    <History className="h-3.5 w-3.5" />
                    3 past Rx on file
                  </span>
                </div>

                {/* Sample Prescription Lines */}
                <div className="mt-3 space-y-2">
                  <div className="flex items-center justify-between gap-3 rounded-xl border border-[#E5EFFB] bg-white/85 px-3 py-2">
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

                  <div className="flex items-center justify-between gap-3 rounded-xl border border-[#E5EFFB] bg-white/85 px-3 py-2">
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
                    <span className="inline-flex items-center gap-1 rounded-lg border border-[#D4E3FA] bg-white/90 px-2.5 py-1 text-[11px] font-bold text-[#172C83]">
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

        {/* Four Complementary Upcoming Features */}
        <div className="mt-6 grid grid-cols-1 gap-5 md:grid-cols-2 lg:gap-6">
          {UPCOMING_FEATURES.map((feature, idx) => {
            const Icon = feature.icon;
            return (
              <motion.article
                key={feature.id}
                data-testid={`roadmap-card-${feature.id}`}
                initial={prefersReducedMotion ? false : { opacity: 0.98, y: 14 }}
                whileInView={{ opacity: 1, y: 0 }}
                viewport={{ once: true, amount: 0.08 }}
                transition={{ duration: 0.4, delay: idx * 0.06 }}
                className="portal-glass-panel portal-glass-hover flex flex-col justify-between rounded-3xl p-6"
              >
                <div>
                  <div className="flex items-start justify-between gap-3">
                    <span
                      className={`grid h-11 w-11 shrink-0 place-items-center rounded-2xl border ${feature.iconBg} ${feature.iconColor}`}
                    >
                      <Icon className="h-5 w-5" />
                    </span>
                    <StatusBadge status={feature.status} />
                  </div>

                  <h3 className="mt-4 text-lg font-extrabold tracking-tight text-[#10235D]">
                    {feature.title}
                  </h3>
                  <p className="mt-2 text-[14px] leading-relaxed text-[#4A5D7A]">
                    {feature.description}
                  </p>
                </div>

                <div className="mt-5 flex flex-wrap gap-2 border-t border-[#E2EEFC] pt-4">
                  {feature.highlights.map((chip) => (
                    <span
                      key={chip}
                      className="rounded-lg border border-[#DCE8FA] bg-white/75 px-2.5 py-1 text-[11.5px] font-semibold text-[#3B4B6B]"
                    >
                      {chip}
                    </span>
                  ))}
                </div>
              </motion.article>
            );
          })}
        </div>

        {/* Early Access & Feature Suggestion CTA Bar */}
        <motion.div
          {...fadeUp}
          data-testid="roadmap-cta-banner"
          className="portal-glass-panel mt-8 flex flex-col items-start justify-between gap-5 rounded-3xl p-6 sm:flex-row sm:items-center sm:px-8"
        >
          <div className="max-w-2xl">
            <div className="text-[11px] font-bold uppercase tracking-[0.16em] text-[#087DE5]">
              Shape What Ships Next
            </div>
            <h3 className="mt-1 text-lg font-extrabold text-[#10235D] sm:text-xl">
              Want early access to Digital Prescriptions or have a feature request?
            </h3>
            <p className="mt-1 text-[13.5px] leading-relaxed text-[#5F6F86]">
              Tell us about your clinic workflow to join our early-access list or suggest capabilities your doctors need most.
            </p>
          </div>

          <a
            href="#enquire"
            data-testid="roadmap-early-access-cta"
            className="inline-flex shrink-0 items-center justify-center gap-2 rounded-xl bg-gradient-to-r from-[#172C83] via-[#315CEB] to-[#087DE5] px-5 py-3 text-xs font-bold text-white shadow-[0_12px_24px_-10px_rgba(49,92,235,0.65)] transition-all hover:brightness-105 sm:text-[13px]"
          >
            Request Early Access
            <ArrowRight className="h-4 w-4" />
          </a>
        </motion.div>
      </div>
    </section>
  );
}
