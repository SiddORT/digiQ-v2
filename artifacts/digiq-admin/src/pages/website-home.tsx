import { useEffect, useMemo, useRef, useState } from 'react';
import { Link } from 'wouter';
import { useMutation, useQuery } from '@tanstack/react-query';
import { motion, AnimatePresence, useReducedMotion } from 'framer-motion';
import {
  Activity,
  ArrowRight,
  BellRing,
  Building2,
  CalendarCheck2,
  Check,
  CheckCircle2,
  ChevronRight,
  Clock,
  Layers,
  ListOrdered,
  Mail,
  Menu,
  MessageSquare,
  Phone,
  QrCode,
  Send,
  ShieldCheck,
  Sparkles,
  Stethoscope,
  Ticket,
  Users,
  X,
  BarChart3,
  RefreshCw,
} from 'lucide-react';
import { DigiQLogo } from '@/components/brand-logo';
import { Button } from '@/components/ui/button';
import { Input } from '@/components/ui/input';
import { Label } from '@/components/ui/label';
import { Textarea } from '@/components/ui/textarea';
import {
  Select,
  SelectContent,
  SelectItem,
  SelectTrigger,
  SelectValue,
} from '@/components/ui/select';
import { Skeleton } from '@/components/ui/skeleton';
import {
  billingCycleLabel,
  billingCycleShort,
  DEFAULT_FEATURE_CATALOG,
  formatInr,
  formatTierRange,
  targetTypeLabel,
  type PlanBillingCycle,
  type PlanTargetType,
  type SubscriptionPlan,
} from '@/lib/plans-api';
import {
  fetchPublicPlans,
  submitPublicEnquiry,
  type EnquiryClinicType,
  type EnquiryInquiryType,
  type PublicEnquirySubmitResponse,
} from '@/lib/enquiries-api';

const FEATURES = [
  {
    icon: ListOrdered,
    title: 'Queue & Token Management',
    description:
      'Run calm, predictable OPD queues with live token boards, check-in tracking, pause/resume controls, and smart late-arrival handling.',
    accent: 'from-[#172C83] to-[#315CEB]',
    highlights: ['Live OPD board', 'Instant token calling', 'Zero waiting-room chaos'],
  },
  {
    icon: QrCode,
    title: 'QR & Online Slot Booking',
    description:
      'Print clinic and doctor QR posters so patients scan, pick an available slot, and receive a digital token in seconds — no app download needed.',
    accent: 'from-[#315CEB] to-[#087DE5]',
    highlights: ['Clinic & doctor QR posters', 'Guest & patient OTP flow', 'Tentative arrival times'],
  },
  {
    icon: Building2,
    title: 'Multi-Branch & Doctor Portals',
    description:
      'Manage single clinics or multi-city hospital groups with branch-scoped logins, doctor-branch mapping, and dedicated Doctor Portals.',
    accent: 'from-[#087DE5] to-[#12BFD0]',
    highlights: ['Unified group console', 'Doctor schedule control', 'Multi-clinic doctor login'],
  },
  {
    icon: BellRing,
    title: 'Automated Communications',
    description:
      'Keep patients and staff informed automatically via SMS, WhatsApp, and branded email templates with complete delivery logs.',
    accent: 'from-[#0B8E9B] to-[#12BFD0]',
    highlights: ['SMS & WhatsApp alerts', 'Custom email templates', 'Full delivery logs'],
  },
  {
    icon: BarChart3,
    title: 'Analytics & Enterprise Security',
    description:
      'Track OPD throughput, peak hours, and wait times while protecting clinic operations with role-based permissions and full audit trails.',
    accent: 'from-[#10235D] to-[#315CEB]',
    highlights: ['OPD utilization insights', 'Role-based access control', 'Session & audit tracking'],
  },
];

const WORKFLOW_STEPS = [
  {
    step: '01',
    keyword: 'Know',
    title: 'Scan QR or View Live Slots',
    description: 'Patients scan your clinic QR poster or open your booking link to see real-time doctor availability.',
    icon: QrCode,
  },
  {
    step: '02',
    keyword: 'Plan',
    title: 'Book Token & Arrival Time',
    description: 'DigiQ assigns a live token number and calculates a recommended arrival time based on queue speed.',
    icon: CalendarCheck2,
  },
  {
    step: '03',
    keyword: 'Arrive',
    title: 'Walk In Right on Time',
    description: 'Patients skip crowded lobbies and check in just before their turn, notified via SMS, WhatsApp, or email.',
    icon: Clock,
  },
  {
    step: '04',
    keyword: 'Consult',
    title: 'Seamless Doctor Consultation',
    description: 'Doctors and front-desk staff call tokens in one click while DigiQ tracks completion and OPD analytics.',
    icon: Stethoscope,
  },
];

const DEMO_QUEUES = [
  {
    doctor: 'Dr. Ananya Sharma',
    specialty: 'General Medicine · Morning OPD',
    cabin: 'Cabin 2',
    avgMins: 12,
    tokens: [
      { code: 'T-014', patient: 'Rohan Kulkarni', eta: 'In Cabin 2', status: 'serving' as const },
      { code: 'T-015', patient: 'Meera Deshmukh', eta: 'Next · ~4 min', status: 'checked_in' as const },
      { code: 'T-016', patient: 'Vikram Nair', eta: 'Arriving · ~16 min', status: 'booked' as const },
      { code: 'T-017', patient: 'Priya Joshi', eta: 'Online QR · ~28 min', status: 'booked' as const },
    ],
  },
  {
    doctor: 'Dr. Rajeshwar Iyer',
    specialty: 'Pediatrics · Branch B',
    cabin: 'Cabin 1',
    avgMins: 10,
    tokens: [
      { code: 'P-008', patient: 'Aarav Mehta', eta: 'In Cabin 1', status: 'serving' as const },
      { code: 'P-009', patient: 'Diya Kapoor', eta: 'Next · ~3 min', status: 'checked_in' as const },
      { code: 'P-010', patient: 'Kabir Verma', eta: 'Arriving · ~13 min', status: 'booked' as const },
      { code: 'P-011', patient: 'Saanvi Rao', eta: 'Online QR · ~23 min', status: 'booked' as const },
    ],
  },
];

const HERO_BRANCH_STATUS = [
  {
    branch: 'Koramangala Main',
    lead: 'Dr. Ananya Sharma',
    doctorsOnline: 4,
    badge: 'OPD 1 Live',
    opdIdx: 0 as number | null,
  },
  {
    branch: 'Indiranagar Branch',
    lead: 'Dr. Rajeshwar Iyer',
    doctorsOnline: 3,
    badge: 'OPD 2 Live',
    opdIdx: 1 as number | null,
  },
  {
    branch: 'Whitefield Branch',
    lead: 'Dr. Kavita Rao',
    doctorsOnline: 2,
    badge: 'Slots Open',
    opdIdx: null as number | null,
  },
];

function formatLimit(limit: number | null, singular: string, plural: string): string {
  if (limit === null) return `Unlimited ${plural}`;
  return `Up to ${limit} ${limit === 1 ? singular : plural}`;
}

export default function WebsiteHomePage() {
  const prefersReducedMotion = useReducedMotion();
  const [mobileMenuOpen, setMobileMenuOpen] = useState(false);

  // Interactive hero queue preview state
  const [activeDoctorIdx, setActiveDoctorIdx] = useState(0);
  const [tokenOffset, setTokenOffset] = useState(0);

  // Live plans filters
  const [targetFilter, setTargetFilter] = useState<'all' | PlanTargetType>('all');
  const [cycleFilter, setCycleFilter] = useState<'all' | PlanBillingCycle>('all');

  // Enquiry form state
  const enquirySectionRef = useRef<HTMLElement | null>(null);
  const [fullName, setFullName] = useState('');
  const [email, setEmail] = useState('');
  const [phone, setPhone] = useState('');
  const [clinicName, setClinicName] = useState('');
  const [clinicType, setClinicType] = useState<EnquiryClinicType | ''>('');
  const [city, setCity] = useState('');
  const [inquiryType, setInquiryType] = useState<EnquiryInquiryType>('demo');
  const [selectedPlanId, setSelectedPlanId] = useState<string>('');
  const [message, setMessage] = useState('');
  const [formError, setFormError] = useState<string | null>(null);
  const [submittedEnquiry, setSubmittedEnquiry] = useState<PublicEnquirySubmitResponse | null>(null);

  const {
    data: plansData,
    isLoading: plansLoading,
    isError: plansError,
    refetch: refetchPlans,
  } = useQuery({
    queryKey: ['public-website-plans', targetFilter, cycleFilter],
    queryFn: () => fetchPublicPlans({ targetType: targetFilter, billingCycle: cycleFilter }),
    staleTime: 30_000,
  });

  // Also keep all active plans for the enquiry dropdown regardless of active pricing filter
  const { data: allPlansData } = useQuery({
    queryKey: ['public-website-plans-all'],
    queryFn: () => fetchPublicPlans(),
    staleTime: 60_000,
  });

  const featureLabelMap = useMemo(() => {
    const catalog = plansData?.featureCatalog ?? allPlansData?.featureCatalog ?? DEFAULT_FEATURE_CATALOG;
    return new Map(catalog.map((item) => [item.key, item.label]));
  }, [plansData, allPlansData]);

  const activePlans = plansData?.items ?? [];
  const allActivePlans = allPlansData?.items ?? activePlans;

  // Auto-cycle hero queue preview subtly every 6s unless reduced motion is preferred
  useEffect(() => {
    if (prefersReducedMotion) return;
    const timer = window.setInterval(() => {
      setTokenOffset((prev) => (prev + 1) % 4);
    }, 6000);
    return () => window.clearInterval(timer);
  }, [prefersReducedMotion]);

  const activeDemo = DEMO_QUEUES[activeDoctorIdx];
  const rotatedTokens = useMemo(() => {
    const base = activeDemo.tokens;
    return base.map((_, idx) => {
      const item = base[(idx + tokenOffset) % base.length];
      if (idx === 0) return { ...item, status: 'serving' as const, eta: 'Now Consulting' };
      if (idx === 1) return { ...item, status: 'checked_in' as const, eta: `Next · ~${Math.max(3, Math.round(activeDemo.avgMins / 3))} min` };
      return { ...item, status: 'booked' as const, eta: `Est. ~${idx * activeDemo.avgMins} min` };
    });
  }, [activeDemo, tokenOffset]);

  const submitMutation = useMutation({
    mutationFn: submitPublicEnquiry,
    onSuccess: (res) => {
      setSubmittedEnquiry(res);
      setFormError(null);
      setFullName('');
      setEmail('');
      setPhone('');
      setClinicName('');
      setClinicType('');
      setCity('');
      setMessage('');
    },
    onError: (err: Error) => {
      setFormError(err.message || 'Could not submit your enquiry. Please try again.');
    },
  });

  function handleSelectPlanForEnquiry(plan: SubscriptionPlan) {
    setSelectedPlanId(plan.id);
    setInquiryType('pricing');
    setSubmittedEnquiry(null);
    if (!message.trim()) {
      setMessage(`I would like to learn more about the ${plan.name} plan (${formatInr(plan.baseAmount)}${billingCycleShort(plan.billingCycle)}) for our clinic.`);
    }
    enquirySectionRef.current?.scrollIntoView({ behavior: prefersReducedMotion ? 'auto' : 'smooth', block: 'start' });
  }

  function handleEnquirySubmit(e: React.FormEvent) {
    e.preventDefault();
    setFormError(null);

    if (fullName.trim().length < 2) {
      setFormError('Please enter your full name.');
      return;
    }
    if (!/^[^@\s]+@[^@\s]+\.[^@\s]+$/.test(email.trim())) {
      setFormError('Please enter a valid email address.');
      return;
    }
    if (message.trim().length < 5) {
      setFormError('Please share a brief message about your clinic or requirements.');
      return;
    }

    submitMutation.mutate({
      fullName: fullName.trim(),
      email: email.trim(),
      phone: phone.trim() || null,
      clinicName: clinicName.trim() || null,
      clinicType: clinicType || null,
      city: city.trim() || null,
      inquiryType,
      planId: selectedPlanId || null,
      message: message.trim(),
    });
  }

  const fadeUp = prefersReducedMotion
    ? {}
    : {
        initial: { opacity: 0.98, y: 16 },
        whileInView: { opacity: 1, y: 0 },
        viewport: { once: true, amount: 0.08 },
        transition: { duration: 0.45, ease: [0.22, 1, 0.36, 1] as const },
      };

  return (
    <div className="relative min-h-[100dvh] w-full overflow-x-hidden bg-[#EEF5FF] text-[#172B4D]">
      {/* Ambient Brand Gradient Canvas */}
      <div
        aria-hidden="true"
        className="pointer-events-none fixed inset-0 -z-10"
        style={{
          background:
            'radial-gradient(1100px 620px at 8% -8%, rgba(49, 92, 235, 0.20), transparent 60%), radial-gradient(960px 580px at 94% 4%, rgba(18, 191, 208, 0.22), transparent 58%), radial-gradient(820px 560px at 50% 52%, rgba(8, 125, 229, 0.10), transparent 62%), radial-gradient(900px 520px at 14% 96%, rgba(23, 44, 131, 0.12), transparent 62%), linear-gradient(160deg, #F3F8FF 0%, #EDF6FD 48%, #F4FBFC 100%)',
        }}
      />
      {/* Subtle floating ambient orbs */}
      {!prefersReducedMotion && (
        <>
          <motion.div
            aria-hidden="true"
            className="pointer-events-none fixed -left-24 top-28 -z-10 h-80 w-80 rounded-full bg-[#315CEB]/15 blur-3xl"
            animate={{ y: [0, 26, 0], x: [0, 14, 0] }}
            transition={{ duration: 12, repeat: Infinity, ease: 'easeInOut' }}
          />
          <motion.div
            aria-hidden="true"
            className="pointer-events-none fixed -right-24 top-64 -z-10 h-96 w-96 rounded-full bg-[#12BFD0]/18 blur-3xl"
            animate={{ y: [0, -28, 0], x: [0, -16, 0] }}
            transition={{ duration: 14, repeat: Infinity, ease: 'easeInOut' }}
          />
        </>
      )}

      {/* Sticky Glass Navbar */}
      <header className="sticky top-0 z-40 border-b border-white/75 bg-white/72 backdrop-blur-xl supports-[backdrop-filter]:bg-white/65">
        <div className="mx-auto flex max-w-7xl items-center justify-between gap-4 px-4 py-3 sm:px-6 lg:px-8">
          <a href="#top" className="flex items-center gap-2.5" data-testid="link-website-logo">
            <DigiQLogo imgClassName="h-10 sm:h-11" />
          </a>

          <nav className="hidden items-center gap-7 text-[13.5px] font-semibold text-[#3B4B6B] md:flex">
            <a href="#features" className="transition-colors hover:text-[#172C83]">
              Features
            </a>
            <a href="#workflow" className="transition-colors hover:text-[#172C83]">
              How It Works
            </a>
            <a href="#pricing" className="transition-colors hover:text-[#172C83]">
              Pricing & Plans
            </a>
            <a href="#enquire" className="transition-colors hover:text-[#172C83]">
              Enquire
            </a>
          </nav>

          <div className="hidden items-center gap-2.5 md:flex">
            <Link
              href="/portals"
              data-testid="nav-link-portals"
              className="inline-flex items-center gap-1.5 rounded-xl border border-[#CBDDF7] bg-white/80 px-4 py-2 text-[13px] font-semibold text-[#172C83] shadow-xs transition-all hover:border-[#315CEB]/50 hover:bg-white"
            >
              Portals
            </Link>
            <Link
              href="/register-clinic"
              data-testid="nav-link-register-clinic"
              className="inline-flex items-center gap-1.5 rounded-xl bg-gradient-to-r from-[#172C83] via-[#315CEB] to-[#087DE5] px-4 py-2 text-[13px] font-semibold text-white shadow-[0_10px_22px_-10px_rgba(49,92,235,0.65)] transition-all hover:brightness-105"
            >
              Register Clinic
              <ArrowRight className="h-3.5 w-3.5" />
            </Link>
          </div>

          <button
            type="button"
            onClick={() => setMobileMenuOpen((v) => !v)}
            className="grid h-10 w-10 place-items-center rounded-xl border border-[#D4E3FA] bg-white/80 text-[#172C83] md:hidden"
            aria-label="Toggle navigation menu"
            data-testid="button-mobile-menu"
          >
            {mobileMenuOpen ? <X className="h-5 w-5" /> : <Menu className="h-5 w-5" />}
          </button>
        </div>

        <AnimatePresence>
          {mobileMenuOpen && (
            <motion.div
              initial={prefersReducedMotion ? false : { opacity: 0, height: 0 }}
              animate={{ opacity: 1, height: 'auto' }}
              exit={prefersReducedMotion ? undefined : { opacity: 0, height: 0 }}
              className="overflow-hidden border-t border-[#DCE8FA] bg-white/95 px-4 pb-5 pt-3 backdrop-blur-xl md:hidden"
            >
              <div className="flex flex-col gap-2 text-sm font-semibold text-[#172B4D]">
                <a href="#features" onClick={() => setMobileMenuOpen(false)} className="rounded-lg px-3 py-2 hover:bg-[#EEF5FF]">
                  Features
                </a>
                <a href="#workflow" onClick={() => setMobileMenuOpen(false)} className="rounded-lg px-3 py-2 hover:bg-[#EEF5FF]">
                  How It Works
                </a>
                <a href="#pricing" onClick={() => setMobileMenuOpen(false)} className="rounded-lg px-3 py-2 hover:bg-[#EEF5FF]">
                  Pricing & Plans
                </a>
                <a href="#enquire" onClick={() => setMobileMenuOpen(false)} className="rounded-lg px-3 py-2 hover:bg-[#EEF5FF]">
                  Enquire
                </a>
                <div className="mt-2 grid grid-cols-2 gap-2">
                  <Link
                    href="/portals"
                    onClick={() => setMobileMenuOpen(false)}
                    className="rounded-xl border border-[#CBDDF7] bg-white px-3 py-2.5 text-center text-xs font-bold text-[#172C83]"
                  >
                    All Portals
                  </Link>
                  <Link
                    href="/register-clinic"
                    onClick={() => setMobileMenuOpen(false)}
                    className="rounded-xl bg-gradient-to-r from-[#172C83] to-[#315CEB] px-3 py-2.5 text-center text-xs font-bold text-white"
                  >
                    Register Clinic
                  </Link>
                </div>
              </div>
            </motion.div>
          )}
        </AnimatePresence>
      </header>

      <main id="top">
        {/* Hero Section — Clinical Bento Grid */}
        <section className="relative mx-auto max-w-7xl px-4 pb-16 pt-8 sm:px-6 lg:px-8 lg:pb-24 lg:pt-10">
          <div
            className="grid grid-cols-1 gap-4 lg:grid-cols-12 lg:gap-5"
            data-testid="hero-bento-grid"
          >
            {/* Left 7-Column Bento Stack: Primary Anchor + 2 Modular Workflow Tiles */}
            <div className="flex flex-col gap-4 lg:col-span-7 lg:gap-5">
              {/* Primary Value Proposition & CTA Bento Card */}
              <motion.div
                data-testid="hero-bento-primary"
                className="clinical-bento-card relative overflow-hidden rounded-[28px] p-6 sm:p-8"
                initial={prefersReducedMotion ? false : { opacity: 0, y: 18 }}
                animate={{ opacity: 1, y: 0 }}
                transition={{ duration: 0.45, ease: [0.22, 1, 0.36, 1] }}
              >
                <div
                  aria-hidden="true"
                  className="pointer-events-none absolute -right-20 -top-24 h-64 w-64 rounded-full bg-gradient-to-br from-[#315CEB]/12 via-[#12BFD0]/14 to-transparent blur-2xl"
                />
                <div className="relative">
                  <div className="portal-glass-pill inline-flex items-center gap-2 rounded-full px-3.5 py-1.5 text-[11px] font-bold uppercase tracking-[0.14em] text-[#172C83]">
                    <span className="live-dot h-2 w-2 rounded-full bg-[#12BFD0]" />
                    Smart OPD Queue & Clinic OS
                  </div>

                  <h1
                    className="mt-4 text-3xl font-extrabold leading-[1.09] tracking-tight text-[#10235D] sm:text-4xl lg:text-[46px] xl:text-[50px]"
                    data-testid="hero-headline"
                  >
                    Zero-Chaos OPD Queues for{' '}
                    <span className="bg-gradient-to-r from-[#172C83] via-[#315CEB] to-[#12BFD0] bg-clip-text text-transparent">
                      Modern Clinics
                    </span>
                  </h1>

                  <p className="mt-4 max-w-2xl text-[15px] leading-relaxed text-[#4A5975] sm:text-[15.5px]">
                    Turn crowded waiting rooms into calm, live-tracked OPD flows. Patients scan a QR poster, receive a digital token, and arrive right on time while doctors and multi-branch teams stay in sync.
                  </p>

                  <div className="mt-6 flex flex-wrap items-center gap-2.5 sm:gap-3">
                    <Link
                      href="/register-clinic"
                      data-testid="hero-cta-register-clinic"
                      className="inline-flex items-center gap-2 rounded-2xl bg-gradient-to-r from-[#172C83] via-[#315CEB] to-[#087DE5] px-5 py-3 text-[13.5px] font-bold text-white shadow-[0_14px_28px_-10px_rgba(49,92,235,0.65)] transition-all hover:-translate-y-0.5 hover:brightness-105 sm:px-6 sm:py-3.5 sm:text-[14px]"
                    >
                      Register Your Clinic
                      <ArrowRight className="h-4 w-4" />
                    </Link>
                    <Link
                      href="/guest-booking"
                      data-testid="hero-cta-guest-booking"
                      className="portal-glass-panel inline-flex items-center gap-2 rounded-2xl px-4 py-3 text-[13.5px] font-bold text-[#172C83] transition-all hover:-translate-y-0.5 hover:bg-white sm:px-5 sm:py-3.5 sm:text-[14px]"
                    >
                      <QrCode className="h-4 w-4 text-[#087DE5]" />
                      Book as Patient
                    </Link>
                    <Link
                      href="/portals"
                      data-testid="hero-cta-portals"
                      className="inline-flex items-center gap-1 rounded-2xl px-3.5 py-3 text-[13.5px] font-bold text-[#315CEB] transition-colors hover:bg-white/60 hover:text-[#172C83]"
                    >
                      All Portals
                      <ChevronRight className="h-4 w-4" />
                    </Link>
                  </div>
                </div>
              </motion.div>

              {/* Supporting Bento Row: QR Slot Pass + Automated Arrival Alert */}
              <div className="grid flex-1 grid-cols-1 gap-4 sm:grid-cols-2 lg:gap-5">
                {/* Bento Tile: QR Slot Booking Pass Preview */}
                <motion.div
                  data-testid="hero-bento-qr-pass"
                  className="clinical-bento-card portal-glass-hover flex flex-col justify-between rounded-[24px] p-5"
                  initial={prefersReducedMotion ? false : { opacity: 0, y: 16 }}
                  animate={{ opacity: 1, y: 0 }}
                  transition={{ duration: 0.45, delay: 0.08, ease: [0.22, 1, 0.36, 1] }}
                >
                  <div className="flex items-start justify-between gap-2">
                    <div className="flex items-center gap-2.5">
                      <div className="grid h-9 w-9 shrink-0 place-items-center rounded-xl bg-gradient-to-br from-[#315CEB] to-[#087DE5] text-white shadow-sm">
                        <QrCode className="h-4 w-4" />
                      </div>
                      <div>
                        <div className="text-[13px] font-extrabold text-[#10235D]">QR Slot Booking</div>
                        <div className="text-[11px] font-medium text-[#5F6F86]">Scan &amp; confirm via OTP</div>
                      </div>
                    </div>
                    <span className="inline-flex items-center rounded-full bg-[#E3F8FA] px-2.5 py-0.5 text-[10.5px] font-extrabold text-[#0A7D8C] ring-1 ring-[#12BFD0]/30">
                      &lt; 30 sec
                    </span>
                  </div>

                  {/* Mini Token Pass Preview */}
                  <div className="mt-4 rounded-2xl border border-[#D4E6FA] bg-white/90 p-3.5 shadow-xs">
                    <div className="flex items-center justify-between gap-2 border-b border-dashed border-[#D4E6FA] pb-2.5">
                      <div>
                        <div className="text-[10px] font-bold uppercase tracking-wider text-[#64748B]">
                          Digital Token Pass
                        </div>
                        <div className="mt-0.5 flex items-baseline gap-2">
                          <span className="font-mono text-lg font-extrabold text-[#10235D]">T-018</span>
                          <span className="text-[11px] font-semibold text-[#315CEB]">10:40 AM Slot</span>
                        </div>
                      </div>
                      <div className="grid h-10 w-10 place-items-center rounded-xl border border-[#DCE8FA] bg-[#F5FAFF] text-[#172C83]">
                        <QrCode className="h-5 w-5" />
                      </div>
                    </div>
                    <div className="mt-2.5 flex items-center justify-between gap-2 text-[11px]">
                      <span className="inline-flex items-center gap-1 font-semibold text-emerald-700">
                        <CheckCircle2 className="h-3.5 w-3.5 text-emerald-600" />
                        Mobile OTP verified
                      </span>
                      <span className="font-semibold text-[#5F6F86]">No app needed</span>
                    </div>
                  </div>
                </motion.div>

                {/* Bento Tile: Automated SMS / WhatsApp Arrival Alert */}
                <motion.div
                  data-testid="hero-bento-arrival-alert"
                  className="clinical-bento-card portal-glass-hover flex flex-col justify-between rounded-[24px] p-5"
                  initial={prefersReducedMotion ? false : { opacity: 0, y: 16 }}
                  animate={{ opacity: 1, y: 0 }}
                  transition={{ duration: 0.45, delay: 0.14, ease: [0.22, 1, 0.36, 1] }}
                >
                  <div className="flex items-start justify-between gap-2">
                    <div className="flex items-center gap-2.5">
                      <div className="grid h-9 w-9 shrink-0 place-items-center rounded-xl bg-gradient-to-br from-[#0B8E9B] to-[#12BFD0] text-white shadow-sm">
                        <BellRing className="h-4 w-4" />
                      </div>
                      <div>
                        <div className="text-[13px] font-extrabold text-[#10235D]">Auto Arrival Alerts</div>
                        <div className="text-[11px] font-medium text-[#5F6F86]">SMS &amp; WhatsApp synced</div>
                      </div>
                    </div>
                    <span className="inline-flex items-center gap-1 rounded-full bg-emerald-50 px-2 py-0.5 text-[10px] font-bold text-emerald-700 ring-1 ring-emerald-600/15">
                      <Check className="h-3 w-3" />
                      Sent
                    </span>
                  </div>

                  {/* Live Alert Preview Bubble */}
                  <div className="mt-4 rounded-2xl border border-[#D4E6FA] bg-gradient-to-br from-[#F7FBFF] to-white p-3.5 shadow-xs">
                    <div className="flex items-center justify-between gap-2 text-[10.5px] font-bold text-[#0B8E9B]">
                      <span className="inline-flex items-center gap-1.5">
                        <MessageSquare className="h-3.5 w-3.5" />
                        WhatsApp · SMS
                      </span>
                      <span className="text-[#64748B]">Just now</span>
                    </div>
                    <p className="mt-2 text-[12px] leading-snug text-[#172B4D]">
                      Hi <span className="font-bold">{rotatedTokens[1].patient.split(' ')[0]}</span>, token{' '}
                      <span className="rounded bg-[#E3F8FA] px-1 py-0.5 font-mono text-[11px] font-extrabold text-[#0A7D8C]">
                        {rotatedTokens[1].code}
                      </span>{' '}
                      is up next ({rotatedTokens[1].eta.replace('Next · ', '')}). Please head to{' '}
                      <span className="font-semibold text-[#172C83]">{activeDemo.cabin}</span>.
                    </p>
                  </div>
                </motion.div>
              </div>
            </div>

            {/* Right 5-Column Tall Bento Card: Interactive Live OPD Queue Board */}
            <motion.div
              className="lg:col-span-5"
              initial={prefersReducedMotion ? false : { opacity: 0, scale: 0.98, y: 16 }}
              animate={{ opacity: 1, scale: 1, y: 0 }}
              transition={{ duration: 0.5, delay: 0.1, ease: [0.22, 1, 0.36, 1] }}
            >
              <div
                className="clinical-bento-card relative flex h-full flex-col justify-between rounded-[28px] p-5 sm:p-6"
                data-testid="hero-live-queue-preview"
              >
                <div>
                  {/* Header bar */}
                  <div className="flex items-start justify-between gap-2.5 border-b border-[#DCE9FA] pb-4">
                    <div className="flex min-w-0 items-center gap-3">
                      <div className="grid h-10 w-10 shrink-0 place-items-center rounded-2xl bg-gradient-to-br from-[#172C83] via-[#315CEB] to-[#12BFD0] text-white shadow-md">
                        <Activity className="h-5 w-5" />
                      </div>
                      <div className="min-w-0">
                        <div className="flex items-center gap-2">
                          <span className="text-sm font-extrabold text-[#10235D]">Live OPD Queue</span>
                          <span className="inline-flex items-center gap-1 rounded-full bg-emerald-50 px-2 py-0.5 text-[10px] font-bold text-emerald-700 ring-1 ring-emerald-600/15">
                            <span className="live-dot h-1.5 w-1.5 rounded-full bg-emerald-500" />
                            LIVE
                          </span>
                        </div>
                        <p className="truncate text-xs text-[#5F6F86]">
                          {activeDemo.doctor} · {activeDemo.specialty}
                        </p>
                      </div>
                    </div>

                    <div className="flex shrink-0 items-center gap-1">
                      {DEMO_QUEUES.map((q, idx) => (
                        <button
                          key={q.doctor}
                          type="button"
                          onClick={() => {
                            setActiveDoctorIdx(idx);
                            setTokenOffset(0);
                          }}
                          className={`rounded-lg px-2.5 py-1 text-[11px] font-bold transition-all ${
                            activeDoctorIdx === idx
                              ? 'bg-[#172C83] text-white shadow-xs'
                              : 'bg-white/85 text-[#4A5975] ring-1 ring-[#DCE8FA] hover:bg-white'
                          }`}
                        >
                          OPD {idx + 1}
                        </button>
                      ))}
                    </div>
                  </div>

                  {/* Now Serving Highlight */}
                  <div className="mt-4 rounded-2xl bg-gradient-to-r from-[#10235D] via-[#172C83] to-[#087DE5] p-4 text-white shadow-lg">
                    <div className="flex items-center justify-between gap-3">
                      <div className="min-w-0">
                        <div className="text-[10.5px] font-bold uppercase tracking-[0.16em] text-[#7BE8F4]">
                          Now Serving · {activeDemo.cabin}
                        </div>
                        <div className="mt-1 flex flex-wrap items-baseline gap-x-2.5 gap-y-0.5">
                          <span className="font-mono text-3xl font-extrabold tracking-tight">
                            {rotatedTokens[0].code}
                          </span>
                          <span className="truncate text-sm font-semibold text-white/90">
                            {rotatedTokens[0].patient}
                          </span>
                        </div>
                      </div>
                      <Button
                        type="button"
                        size="sm"
                        onClick={() => setTokenOffset((prev) => (prev + 1) % 4)}
                        data-testid="button-demo-call-next"
                        className="shrink-0 rounded-xl bg-white/18 text-xs font-bold text-white backdrop-blur-md hover:bg-white/28"
                      >
                        Call Next
                        <ArrowRight className="ml-1.5 h-3.5 w-3.5" />
                      </Button>
                    </div>
                  </div>

                  {/* Queue List */}
                  <div className="mt-4 space-y-3">
                    {rotatedTokens.slice(1).map((item, idx) => (
                      <motion.div
                        key={`${activeDoctorIdx}-${item.code}`}
                        layout={!prefersReducedMotion}
                        className="flex items-center justify-between gap-3 rounded-2xl border border-[#DCE8FA] bg-white/90 px-4 py-3 shadow-xs"
                      >
                        <div className="flex min-w-0 items-center gap-3">
                          <span
                            className={`grid h-9 w-14 shrink-0 place-items-center rounded-xl font-mono text-xs font-extrabold ${
                              idx === 0
                                ? 'bg-[#E3F8FA] text-[#0A7D8C] ring-1 ring-[#12BFD0]/35'
                                : 'bg-[#EEF4FF] text-[#172C83]'
                            }`}
                          >
                            {item.code}
                          </span>
                          <div className="min-w-0">
                            <div className="truncate text-[13.5px] font-bold text-[#172B4D]">{item.patient}</div>
                            <div className="text-[11.5px] text-[#64748B]">{item.eta}</div>
                          </div>
                        </div>
                        <span
                          className={`shrink-0 rounded-full px-2.5 py-0.5 text-[10.5px] font-bold ${
                            item.status === 'checked_in'
                              ? 'bg-emerald-50 text-emerald-700 ring-1 ring-emerald-600/15'
                              : 'bg-[#EAF0FE] text-[#315CEB] ring-1 ring-[#315CEB]/15'
                          }`}
                        >
                          {item.status === 'checked_in' ? 'Checked In' : 'Booked'}
                        </span>
                      </motion.div>
                    ))}
                  </div>
                </div>

                {/* Bottom live telemetry strip */}
                <div className="mt-4 flex flex-wrap items-center justify-between gap-2 rounded-2xl border border-[#D4E6FA] bg-[#F5FAFF]/90 px-4 py-2.5 text-[11.5px] font-semibold text-[#4A5975]">
                  <span className="inline-flex items-center gap-1.5">
                    <Ticket className="h-3.5 w-3.5 text-[#315CEB]" />
                    Avg. consult: {activeDemo.avgMins} min
                  </span>
                  <span className="inline-flex items-center gap-1.5">
                    <BellRing className="h-3.5 w-3.5 text-[#0B8E9B]" />
                    Auto arrival alerts active
                  </span>
                </div>
              </div>
            </motion.div>

            {/* Bottom Full-Width 12-Column Bento Tile: Multi-Branch Doctor Availability */}
            <motion.div
              data-testid="hero-bento-multi-branch"
              className="clinical-bento-card rounded-[24px] p-4 sm:px-6 sm:py-4 lg:col-span-12"
              initial={prefersReducedMotion ? false : { opacity: 0, y: 14 }}
              animate={{ opacity: 1, y: 0 }}
              transition={{ duration: 0.45, delay: 0.18, ease: [0.22, 1, 0.36, 1] }}
            >
              <div className="flex flex-col gap-3.5 lg:flex-row lg:items-center lg:justify-between">
                <div className="flex items-center gap-3">
                  <div className="grid h-10 w-10 shrink-0 place-items-center rounded-xl bg-gradient-to-br from-[#10235D] to-[#315CEB] text-white shadow-sm">
                    <Building2 className="h-4 w-4" />
                  </div>
                  <div>
                    <div className="flex flex-wrap items-center gap-2">
                      <span className="text-[13.5px] font-extrabold text-[#10235D]">
                        Multi-Branch Doctor Coverage
                      </span>
                      <span className="rounded-full bg-[#EEF4FF] px-2 py-0.5 text-[10.5px] font-bold text-[#315CEB]">
                        9 Doctors Online · 3 Branches
                      </span>
                    </div>
                    <p className="text-[11.5px] text-[#5F6F86]">
                      Unified schedules across single clinics and multi-branch hospital groups
                    </p>
                  </div>
                </div>

                <div className="grid grid-cols-1 gap-2.5 sm:grid-cols-3 lg:w-[68%]">
                  {HERO_BRANCH_STATUS.map((item) => {
                    const isSelected = item.opdIdx !== null && activeDoctorIdx === item.opdIdx;
                    const InteractiveTag = item.opdIdx !== null ? 'button' : 'div';
                    return (
                      <InteractiveTag
                        key={item.branch}
                        {...(item.opdIdx !== null
                          ? {
                              type: 'button' as const,
                              onClick: () => {
                                setActiveDoctorIdx(item.opdIdx as number);
                                setTokenOffset(0);
                              },
                            }
                          : {})}
                        className={`flex items-center justify-between gap-2.5 rounded-2xl border px-3.5 py-2.5 text-left transition-all ${
                          isSelected
                            ? 'border-[#315CEB]/45 bg-white shadow-sm ring-1 ring-[#315CEB]/15'
                            : 'border-[#DCE8FA] bg-white/75 hover:bg-white'
                        }`}
                      >
                        <div className="min-w-0">
                          <div className="truncate text-[12px] font-extrabold text-[#10235D]">{item.branch}</div>
                          <div className="mt-0.5 flex items-center gap-1.5 text-[11px] text-[#5F6F86]">
                            <Stethoscope className="h-3 w-3 shrink-0 text-[#315CEB]" />
                            <span className="truncate">{item.lead}</span>
                          </div>
                        </div>
                        <div className="shrink-0 text-right">
                          <span
                            className={`inline-flex items-center gap-1 rounded-full px-2 py-0.5 text-[10px] font-bold ${
                              item.opdIdx !== null
                                ? 'bg-emerald-50 text-emerald-700 ring-1 ring-emerald-600/15'
                                : 'bg-[#EAF0FE] text-[#315CEB] ring-1 ring-[#315CEB]/15'
                            }`}
                          >
                            <span
                              className={`h-1.5 w-1.5 rounded-full ${
                                item.opdIdx !== null ? 'bg-emerald-500' : 'bg-[#315CEB]'
                              }`}
                            />
                            {item.badge}
                          </span>
                          <div className="mt-0.5 text-[10px] font-semibold text-[#64748B]">
                            {item.doctorsOnline} doctors
                          </div>
                        </div>
                      </InteractiveTag>
                    );
                  })}
                </div>
              </div>
            </motion.div>
          </div>
        </section>

        {/* Core Features Showcase */}
        <section id="features" className="scroll-mt-20 py-16 lg:py-24">
          <div className="mx-auto max-w-7xl px-4 sm:px-6 lg:px-8">
            <motion.div {...fadeUp} className="mx-auto max-w-2xl text-center">
              <div className="text-[11.5px] font-bold uppercase tracking-[0.18em] text-[#087DE5]">
                Built for Real Clinics
              </div>
              <h2 className="mt-2.5 text-3xl font-extrabold tracking-tight text-[#10235D] sm:text-4xl">
                Everything Your OPD Needs in One Platform
              </h2>
              <p className="mt-3 text-[15px] leading-relaxed text-[#5F6F86]">
                From single-doctor practices to multi-branch healthcare groups, DigiQ connects front desk, doctors, and patients in real time.
              </p>
            </motion.div>

            <div className="mt-12 grid gap-5 sm:grid-cols-2 lg:grid-cols-3">
              {FEATURES.map((feature, index) => {
                const Icon = feature.icon;
                return (
                  <motion.div
                    key={feature.title}
                    initial={prefersReducedMotion ? false : { opacity: 0.98, y: 16 }}
                    whileInView={{ opacity: 1, y: 0 }}
                    viewport={{ once: true, amount: 0.08 }}
                    transition={{ duration: 0.42, delay: index * 0.06 }}
                    whileHover={prefersReducedMotion ? undefined : { y: -4 }}
                    className="portal-glass-panel flex flex-col justify-between rounded-3xl p-6"
                  >
                    <div>
                      <div
                        className={`grid h-12 w-12 place-items-center rounded-2xl bg-gradient-to-br ${feature.accent} text-white shadow-md`}
                      >
                        <Icon className="h-5 w-5" />
                      </div>
                      <h3 className="mt-5 text-[18px] font-extrabold text-[#10235D]">
                        {feature.title}
                      </h3>
                      <p className="mt-2 text-[13.5px] leading-relaxed text-[#5F6F86]">
                        {feature.description}
                      </p>
                    </div>
                    <div className="mt-5 flex flex-wrap gap-1.5 border-t border-[#DCE8FA]/80 pt-4">
                      {feature.highlights.map((tag) => (
                        <span
                          key={tag}
                          className="rounded-full bg-[#EEF5FF] px-2.5 py-0.5 text-[11px] font-semibold text-[#172C83]"
                        >
                          {tag}
                        </span>
                      ))}
                    </div>
                  </motion.div>
                );
              })}

              {/* Portal Access Promo Card completing the 6-card grid */}
              <motion.div
                initial={prefersReducedMotion ? false : { opacity: 0.98, y: 16 }}
                whileInView={{ opacity: 1, y: 0 }}
                viewport={{ once: true, amount: 0.08 }}
                transition={{ duration: 0.42, delay: 0.3 }}
                whileHover={prefersReducedMotion ? undefined : { y: -4 }}
                className="flex flex-col justify-between rounded-3xl bg-gradient-to-br from-[#10235D] via-[#172C83] to-[#087DE5] p-6 text-white shadow-[0_22px_48px_-18px_rgba(16,35,93,0.5)]"
              >
                <div>
                  <div className="inline-flex items-center gap-1.5 rounded-full bg-white/15 px-3 py-1 text-[11px] font-bold uppercase tracking-wider text-[#7BE8F4]">
                    <Sparkles className="h-3.5 w-3.5" />
                    Dedicated Portals
                  </div>
                  <h3 className="mt-4 text-xl font-extrabold">
                    Already Using DigiQ?
                  </h3>
                  <p className="mt-2 text-[13.5px] leading-relaxed text-white/82">
                    Jump straight into the Clinic Portal, Doctor Portal, Patient Portal, Guest Booking, or Super Admin Console from our unified Portals Hub.
                  </p>
                </div>
                <div className="mt-6 flex flex-wrap gap-2.5">
                  <Link
                    href="/portals"
                    className="inline-flex items-center gap-2 rounded-xl bg-white px-4 py-2.5 text-xs font-extrabold text-[#172C83] shadow-sm transition-transform hover:scale-[1.02]"
                  >
                    Open Portals Hub
                    <ArrowRight className="h-3.5 w-3.5" />
                  </Link>
                  <Link
                    href="/guest-booking"
                    className="inline-flex items-center gap-1.5 rounded-xl border border-white/25 bg-white/12 px-4 py-2.5 text-xs font-bold text-white backdrop-blur-sm hover:bg-white/20"
                  >
                    Guest Booking
                  </Link>
                </div>
              </motion.div>
            </div>
          </div>
        </section>

        {/* How DigiQ Works */}
        <section id="workflow" className="scroll-mt-20 py-14 lg:py-20">
          <div className="mx-auto max-w-7xl px-4 sm:px-6 lg:px-8">
            <motion.div
              {...fadeUp}
              className="rounded-[32px] border border-white/85 bg-gradient-to-br from-[#10235D] via-[#172C83] to-[#0A4D8C] p-7 text-white shadow-[0_30px_70px_-24px_rgba(16,35,93,0.45)] sm:p-10 lg:p-12"
            >
              <div className="max-w-2xl">
                <div className="text-[11.5px] font-bold uppercase tracking-[0.18em] text-[#6EE7F5]">
                  Know · Plan · Arrive · Consult
                </div>
                <h2 className="mt-2 text-3xl font-extrabold tracking-tight sm:text-4xl">
                  Designed Around Every Step of the Patient Journey
                </h2>
              </div>

              <div className="mt-10 grid gap-5 sm:grid-cols-2 lg:grid-cols-4">
                {WORKFLOW_STEPS.map((item, idx) => {
                  const Icon = item.icon;
                  return (
                    <motion.div
                      key={item.step}
                      initial={prefersReducedMotion ? false : { opacity: 0.98, y: 14 }}
                      whileInView={{ opacity: 1, y: 0 }}
                      viewport={{ once: true, amount: 0.08 }}
                      transition={{ duration: 0.4, delay: idx * 0.08 }}
                      className="rounded-2xl border border-white/18 bg-white/10 p-5 backdrop-blur-md"
                    >
                      <div className="flex items-center justify-between">
                        <span className="grid h-10 w-10 place-items-center rounded-xl bg-white/15 text-[#7BE8F4]">
                          <Icon className="h-5 w-5" />
                        </span>
                        <span className="font-mono text-xs font-bold text-white/55">{item.step}</span>
                      </div>
                      <div className="mt-4 text-xs font-extrabold uppercase tracking-[0.16em] text-[#7BE8F4]">
                        {item.keyword}
                      </div>
                      <h3 className="mt-1 text-[16px] font-bold text-white">{item.title}</h3>
                      <p className="mt-2 text-[13px] leading-relaxed text-white/78">
                        {item.description}
                      </p>
                    </motion.div>
                  );
                })}
              </div>
            </motion.div>
          </div>
        </section>

        {/* Live Pricing & Plans Section */}
        <section id="pricing" className="scroll-mt-20 py-16 lg:py-24" data-testid="section-pricing">
          <div className="mx-auto max-w-7xl px-4 sm:px-6 lg:px-8">
            <motion.div {...fadeUp} className="flex flex-col items-start justify-between gap-6 lg:flex-row lg:items-end">
              <div className="max-w-2xl">
                <div className="text-[11.5px] font-bold uppercase tracking-[0.18em] text-[#087DE5]">
                  Transparent Pricing
                </div>
                <h2 className="mt-2 text-3xl font-extrabold tracking-tight text-[#10235D] sm:text-4xl">
                  Flexible Plans for Every Clinic Size
                </h2>
                <p className="mt-2.5 text-[15px] text-[#5F6F86]">
                  Live subscription plans synced directly from DigiQ. Pick a plan for your individual clinic or multi-branch group and enquire in one click.
                </p>
              </div>

              {/* Filter Controls */}
              <div className="flex flex-wrap items-center gap-2.5">
                <div className="portal-glass-pill flex items-center gap-1 rounded-2xl p-1">
                  {(
                    [
                      { value: 'all', label: 'All Clinics' },
                      { value: 'individual', label: 'Individual' },
                      { value: 'group', label: 'Group' },
                    ] as const
                  ).map((opt) => (
                    <button
                      key={opt.value}
                      type="button"
                      onClick={() => setTargetFilter(opt.value)}
                      data-testid={`filter-target-${opt.value}`}
                      className={`rounded-xl px-3 py-1.5 text-xs font-bold transition-all ${
                        targetFilter === opt.value
                          ? 'bg-[#172C83] text-white shadow-xs'
                          : 'text-[#4A5975] hover:text-[#172C83]'
                      }`}
                    >
                      {opt.label}
                    </button>
                  ))}
                </div>

                <div className="portal-glass-pill flex items-center gap-1 rounded-2xl p-1">
                  {(
                    [
                      { value: 'all', label: 'All Cycles' },
                      { value: 'monthly', label: 'Monthly' },
                      { value: 'quarterly', label: 'Quarterly' },
                      { value: 'yearly', label: 'Yearly' },
                    ] as const
                  ).map((opt) => (
                    <button
                      key={opt.value}
                      type="button"
                      onClick={() => setCycleFilter(opt.value)}
                      data-testid={`filter-cycle-${opt.value}`}
                      className={`rounded-xl px-3 py-1.5 text-xs font-bold transition-all ${
                        cycleFilter === opt.value
                          ? 'bg-[#087DE5] text-white shadow-xs'
                          : 'text-[#4A5975] hover:text-[#172C83]'
                      }`}
                    >
                      {opt.label}
                    </button>
                  ))}
                </div>
              </div>
            </motion.div>

            {/* Plans Grid */}
            <div className="mt-10">
              {plansLoading ? (
                <div className="grid gap-6 md:grid-cols-2 lg:grid-cols-3">
                  {[1, 2, 3].map((n) => (
                    <div key={n} className="portal-glass-panel rounded-3xl p-6 space-y-4">
                      <Skeleton className="h-5 w-28" />
                      <Skeleton className="h-8 w-48" />
                      <Skeleton className="h-12 w-36" />
                      <Skeleton className="h-24 w-full" />
                      <Skeleton className="h-10 w-full rounded-xl" />
                    </div>
                  ))}
                </div>
              ) : plansError ? (
                <div className="portal-glass-panel rounded-3xl p-10 text-center">
                  <p className="text-sm font-semibold text-[#172B4D]">
                    Unable to load subscription plans right now.
                  </p>
                  <Button variant="outline" size="sm" onClick={() => refetchPlans()} className="mt-4 rounded-xl">
                    <RefreshCw className="mr-1.5 h-3.5 w-3.5" />
                    Try Again
                  </Button>
                </div>
              ) : activePlans.length === 0 ? (
                <div className="portal-glass-panel rounded-3xl p-10 text-center" data-testid="pricing-empty">
                  <Layers className="mx-auto h-9 w-9 text-[#315CEB]" />
                  <h3 className="mt-3 text-base font-bold text-[#172B4D]">
                    No active plans match this filter
                  </h3>
                  <p className="mt-1 text-sm text-[#5F6F86]">
                    Try switching the clinic type or billing cycle filter, or contact us for a custom enterprise quote.
                  </p>
                  <div className="mt-4 flex justify-center gap-2">
                    <Button
                      variant="outline"
                      size="sm"
                      onClick={() => {
                        setTargetFilter('all');
                        setCycleFilter('all');
                      }}
                      className="rounded-xl"
                    >
                      Show All Plans
                    </Button>
                    <a
                      href="#enquire"
                      className="inline-flex items-center rounded-xl bg-[#172C83] px-4 py-2 text-xs font-bold text-white"
                    >
                      Request Custom Quote
                    </a>
                  </div>
                </div>
              ) : (
                <div className="grid gap-6 md:grid-cols-2 lg:grid-cols-3" data-testid="pricing-plans-grid">
                  {activePlans.map((plan, index) => (
                    <motion.div
                      key={plan.id}
                      data-testid={`plan-card-${plan.id}`}
                      initial={prefersReducedMotion ? false : { opacity: 0.98, y: 16 }}
                      whileInView={{ opacity: 1, y: 0 }}
                      viewport={{ once: true, amount: 0.08 }}
                      transition={{ duration: 0.4, delay: index * 0.06 }}
                      whileHover={prefersReducedMotion ? undefined : { y: -5 }}
                      className={`relative flex flex-col justify-between rounded-3xl p-6 transition-shadow ${
                        plan.isRecommended
                          ? 'border-2 border-[#315CEB]/75 bg-gradient-to-b from-white/95 via-white/88 to-[#ECF6FF]/92 shadow-[0_24px_60px_-20px_rgba(49,92,235,0.34)] backdrop-blur-xl'
                          : 'portal-glass-panel'
                      }`}
                    >
                      {plan.isRecommended && (
                        <div className="absolute -top-3.5 right-6 inline-flex items-center gap-1 rounded-full bg-gradient-to-r from-[#172C83] via-[#315CEB] to-[#12BFD0] px-3.5 py-1 text-[10.5px] font-extrabold uppercase tracking-wider text-white shadow-md">
                          <Sparkles className="h-3 w-3" />
                          Recommended
                        </div>
                      )}

                      <div>
                        {/* Badges */}
                        <div className="flex flex-wrap items-center gap-2">
                          <span className="rounded-full bg-[#EAF0FE] px-2.5 py-0.5 text-[11px] font-bold text-[#172C83]">
                            {targetTypeLabel(plan.targetType)}
                          </span>
                          <span className="rounded-full bg-[#E3F8FA] px-2.5 py-0.5 text-[11px] font-bold text-[#0A7D8C]">
                            {billingCycleLabel(plan.billingCycle)}
                          </span>
                          {plan.trialDays && plan.trialDays > 0 ? (
                            <span className="rounded-full bg-emerald-50 px-2.5 py-0.5 text-[11px] font-bold text-emerald-700">
                              {plan.trialDays}-day trial
                            </span>
                          ) : null}
                        </div>

                        {/* Title & Description */}
                        <h3 className="mt-4 text-xl font-extrabold text-[#10235D]">{plan.name}</h3>
                        {plan.description && (
                          <p className="mt-1.5 text-[13px] leading-relaxed text-[#5F6F86]">
                            {plan.description}
                          </p>
                        )}

                        {/* Pricing */}
                        <div className="mt-5 flex items-baseline gap-1.5">
                          <span className="font-mono text-3xl font-extrabold tracking-tight text-[#10235D]">
                            {formatInr(plan.baseAmount)}
                          </span>
                          <span className="text-sm font-semibold text-[#64748B]">
                            {billingCycleShort(plan.billingCycle)}
                          </span>
                        </div>
                        {plan.setupFee && plan.setupFee > 0 ? (
                          <div className="mt-1 text-xs font-medium text-[#64748B]">
                            + {formatInr(plan.setupFee)} one-time onboarding setup
                          </div>
                        ) : (
                          <div className="mt-1 text-xs font-medium text-emerald-700">
                            Zero setup fee
                          </div>
                        )}

                        {/* Capacity */}
                        <div className="mt-4 grid grid-cols-2 gap-2">
                          <div className="rounded-xl border border-[#DCE8FA] bg-white/80 px-3 py-2 text-xs">
                            <div className="text-[10px] font-bold uppercase tracking-wider text-[#64748B]">
                              Clinics
                            </div>
                            <div className="mt-0.5 font-bold text-[#172B4D]">
                              {formatLimit(plan.maxClinics, 'Clinic', 'Clinics')}
                            </div>
                          </div>
                          <div className="rounded-xl border border-[#DCE8FA] bg-white/80 px-3 py-2 text-xs">
                            <div className="text-[10px] font-bold uppercase tracking-wider text-[#64748B]">
                              Doctors
                            </div>
                            <div className="mt-0.5 font-bold text-[#172B4D]">
                              {formatLimit(plan.maxDoctors, 'Doctor', 'Doctors')}
                            </div>
                          </div>
                        </div>

                        {/* Patient Volume Tiers */}
                        {plan.patientTiers.length > 0 && (
                          <div className="mt-4 rounded-2xl border border-[#DCE8FA] bg-[#F6FAFF]/90 p-3.5">
                            <div className="text-[10.5px] font-bold uppercase tracking-wider text-[#4A5975]">
                              Monthly Patient Volume Tiers
                            </div>
                            <div className="mt-2 space-y-1.5">
                              {plan.patientTiers.map((tier, tIdx) => (
                                <div
                                  key={tier.id ?? tIdx}
                                  className="flex items-center justify-between text-xs"
                                >
                                  <span className="font-medium text-[#4A5975]">
                                    {formatTierRange(tier)} patients
                                  </span>
                                  <span className="font-mono font-bold text-[#10235D]">
                                    {tier.pricePerPatient === 0
                                      ? 'Included'
                                      : `${formatInr(tier.pricePerPatient)}/pt`}
                                  </span>
                                </div>
                              ))}
                            </div>
                          </div>
                        )}

                        {/* Included Features & Highlights */}
                        <ul className="mt-5 space-y-2 border-t border-[#E2ECFA] pt-4 text-[13px] text-[#334155]">
                          {plan.features.map((key) => (
                            <li key={key} className="flex items-start gap-2">
                              <Check className="mt-0.5 h-4 w-4 shrink-0 text-[#087DE5]" />
                              <span>{featureLabelMap.get(key) ?? key}</span>
                            </li>
                          ))}
                          {plan.customHighlights.map((highlight) => (
                            <li key={highlight} className="flex items-start gap-2 font-semibold text-[#172C83]">
                              <Sparkles className="mt-0.5 h-3.5 w-3.5 shrink-0 text-[#12BFD0]" />
                              <span>{highlight}</span>
                            </li>
                          ))}
                        </ul>
                      </div>

                      {/* CTA */}
                      <div className="mt-6 pt-2">
                        <Button
                          type="button"
                          onClick={() => handleSelectPlanForEnquiry(plan)}
                          data-testid={`button-enquire-plan-${plan.id}`}
                          className={`w-full rounded-xl py-5 text-sm font-bold ${
                            plan.isRecommended
                              ? 'bg-gradient-to-r from-[#172C83] via-[#315CEB] to-[#087DE5] text-white shadow-md hover:brightness-105'
                              : 'bg-[#172C83] text-white hover:bg-[#10235D]'
                          }`}
                        >
                          Enquire About {plan.name}
                          <ArrowRight className="ml-2 h-4 w-4" />
                        </Button>
                      </div>
                    </motion.div>
                  ))}
                </div>
              )}
            </div>
          </div>
        </section>

        {/* Enquiry Section */}
        <section
          id="enquire"
          ref={enquirySectionRef}
          className="scroll-mt-20 pb-24 pt-10"
          data-testid="section-enquiry"
        >
          <div className="mx-auto max-w-7xl px-4 sm:px-6 lg:px-8">
            <div className="grid gap-8 lg:grid-cols-12">
              {/* Left Info Card */}
              <motion.div {...fadeUp} className="lg:col-span-5">
                <div className="flex h-full flex-col justify-between rounded-[28px] bg-gradient-to-br from-[#10235D] via-[#172C83] to-[#0B66B8] p-7 text-white shadow-[0_28px_60px_-24px_rgba(16,35,93,0.5)] sm:p-9">
                  <div>
                    <div className="inline-flex items-center gap-2 rounded-full bg-white/14 px-3 py-1 text-[11px] font-bold uppercase tracking-[0.14em] text-[#7BE8F4]">
                      <MessageSquare className="h-3.5 w-3.5" />
                      Talk to Our Team
                    </div>
                    <h2 className="mt-4 text-3xl font-extrabold tracking-tight">
                      Ready to Upgrade Your Clinic Queue?
                    </h2>
                    <p className="mt-3 text-[14.5px] leading-relaxed text-white/82">
                      Tell us about your clinic, branch count, or preferred plan. Our onboarding specialists will reply directly to your inbox with a tailored walkthrough.
                    </p>

                    <div className="mt-8 space-y-4">
                      {[
                        {
                          icon: CheckCircle2,
                          title: 'Instant Confirmation',
                          desc: 'Receive an enquiry reference ID immediately and an email acknowledgement when SMTP is active.',
                        },
                        {
                          icon: Users,
                          title: 'Guided Clinic Onboarding',
                          desc: 'We help configure doctors, OPD slots, branch logins, and printable QR posters.',
                        },
                        {
                          icon: ShieldCheck,
                          title: 'Direct Admin Follow-Up',
                          desc: 'Every enquiry lands in DigiQ Super Admin for fast, tracked email responses.',
                        },
                      ].map((item) => {
                        const Icon = item.icon;
                        return (
                          <div key={item.title} className="flex items-start gap-3">
                            <span className="mt-0.5 grid h-9 w-9 shrink-0 place-items-center rounded-xl bg-white/14 text-[#7BE8F4]">
                              <Icon className="h-4 w-4" />
                            </span>
                            <div>
                              <div className="text-sm font-bold text-white">{item.title}</div>
                              <div className="text-xs leading-relaxed text-white/75">{item.desc}</div>
                            </div>
                          </div>
                        );
                      })}
                    </div>
                  </div>

                  <div className="mt-8 border-t border-white/15 pt-5">
                    <div className="text-xs font-semibold text-white/70">Prefer to start right away?</div>
                    <div className="mt-2.5 flex flex-wrap gap-2">
                      <Link
                        href="/register-clinic"
                        className="inline-flex items-center gap-1.5 rounded-xl bg-white px-4 py-2 text-xs font-extrabold text-[#172C83] hover:bg-white/95"
                      >
                        Register Clinic
                        <ArrowRight className="h-3.5 w-3.5" />
                      </Link>
                      <Link
                        href="/portals"
                        className="inline-flex items-center gap-1.5 rounded-xl border border-white/25 bg-white/10 px-4 py-2 text-xs font-bold text-white hover:bg-white/20"
                      >
                        Go to Portals
                      </Link>
                    </div>
                  </div>
                </div>
              </motion.div>

              {/* Right Form Card */}
              <motion.div {...fadeUp} className="lg:col-span-7">
                <div className="portal-glass-panel rounded-[28px] p-6 sm:p-9">
                  {submittedEnquiry ? (
                    <motion.div
                      initial={prefersReducedMotion ? false : { opacity: 0, scale: 0.96 }}
                      animate={{ opacity: 1, scale: 1 }}
                      className="flex flex-col items-center py-8 text-center"
                      data-testid="enquiry-confirmation"
                    >
                      <span className="grid h-16 w-16 place-items-center rounded-3xl bg-emerald-50 text-emerald-600 ring-1 ring-emerald-600/20">
                        <CheckCircle2 className="h-8 w-8" />
                      </span>
                      <span className="mt-4 rounded-full bg-[#EAF0FE] px-3.5 py-1 font-mono text-xs font-bold text-[#172C83]">
                        Ref: {submittedEnquiry.enquiry.enquiryNumber}
                      </span>
                      <h3 className="mt-3 text-2xl font-extrabold text-[#10235D]">
                        Enquiry Received!
                      </h3>
                      <p className="mt-2 max-w-md text-sm leading-relaxed text-[#5F6F86]">
                        {submittedEnquiry.message}
                      </p>
                      {submittedEnquiry.enquiry.planName && (
                        <div className="mt-3 rounded-xl border border-[#DCE8FA] bg-white/80 px-4 py-2 text-xs font-semibold text-[#172C83]">
                          Interested Plan: {submittedEnquiry.enquiry.planName}
                        </div>
                      )}
                      {submittedEnquiry.acknowledgementEmailSent && (
                        <div className="mt-3 inline-flex items-center gap-1.5 text-xs font-semibold text-emerald-700">
                          <Mail className="h-3.5 w-3.5" />
                          Confirmation email sent to {submittedEnquiry.enquiry.email}
                        </div>
                      )}
                      <div className="mt-6 flex flex-wrap justify-center gap-3">
                        <Button
                          type="button"
                          variant="outline"
                          onClick={() => setSubmittedEnquiry(null)}
                          className="rounded-xl"
                        >
                          Submit Another Enquiry
                        </Button>
                        <Link href="/register-clinic">
                          <Button className="rounded-xl bg-[#172C83] text-white hover:bg-[#10235D]">
                            Register Clinic Now
                          </Button>
                        </Link>
                      </div>
                    </motion.div>
                  ) : (
                    <form onSubmit={handleEnquirySubmit} className="space-y-4" data-testid="form-website-enquiry">
                      <div className="flex flex-wrap items-center justify-between gap-2">
                        <div>
                          <h3 className="text-xl font-extrabold text-[#10235D]">Send an Enquiry</h3>
                          <p className="text-xs text-[#5F6F86]">
                            Fields marked with * are required.
                          </p>
                        </div>
                        {selectedPlanId && (
                          <div className="inline-flex items-center gap-1.5 rounded-full bg-[#E3F8FA] px-3 py-1 text-xs font-bold text-[#0A7D8C]">
                            <Sparkles className="h-3 w-3" />
                            Plan selected
                            <button
                              type="button"
                              onClick={() => setSelectedPlanId('')}
                              className="ml-1 rounded-full p-0.5 hover:bg-black/10"
                              aria-label="Clear selected plan"
                            >
                              <X className="h-3 w-3" />
                            </button>
                          </div>
                        )}
                      </div>

                      {formError && (
                        <div
                          role="alert"
                          data-testid="enquiry-form-error"
                          className="rounded-xl border border-rose-200 bg-rose-50 px-4 py-2.5 text-xs font-semibold text-rose-700"
                        >
                          {formError}
                        </div>
                      )}

                      <div className="grid gap-4 sm:grid-cols-2">
                        <div className="space-y-1.5">
                          <Label htmlFor="enq-name" className="text-xs font-bold text-[#172B4D]">
                            Full Name *
                          </Label>
                          <Input
                            id="enq-name"
                            data-testid="input-enq-name"
                            value={fullName}
                            onChange={(e) => setFullName(e.target.value)}
                            placeholder="Dr. Aarav Sharma"
                            required
                            className="portal-glass-input rounded-xl"
                          />
                        </div>
                        <div className="space-y-1.5">
                          <Label htmlFor="enq-email" className="text-xs font-bold text-[#172B4D]">
                            Work Email *
                          </Label>
                          <Input
                            id="enq-email"
                            type="email"
                            data-testid="input-enq-email"
                            value={email}
                            onChange={(e) => setEmail(e.target.value)}
                            placeholder="doctor@clinic.com"
                            required
                            className="portal-glass-input rounded-xl"
                          />
                        </div>
                      </div>

                      <div className="grid gap-4 sm:grid-cols-2">
                        <div className="space-y-1.5">
                          <Label htmlFor="enq-phone" className="text-xs font-bold text-[#172B4D]">
                            Phone / WhatsApp
                          </Label>
                          <div className="relative">
                            <Phone className="pointer-events-none absolute left-3 top-1/2 h-3.5 w-3.5 -translate-y-1/2 text-[#64748B]" />
                            <Input
                              id="enq-phone"
                              data-testid="input-enq-phone"
                              value={phone}
                              onChange={(e) => setPhone(e.target.value)}
                              placeholder="+91 98765 43210"
                              className="portal-glass-input rounded-xl pl-9"
                            />
                          </div>
                        </div>
                        <div className="space-y-1.5">
                          <Label htmlFor="enq-clinic" className="text-xs font-bold text-[#172B4D]">
                            Clinic / Hospital Name
                          </Label>
                          <Input
                            id="enq-clinic"
                            data-testid="input-enq-clinic"
                            value={clinicName}
                            onChange={(e) => setClinicName(e.target.value)}
                            placeholder="Sunrise Polyclinic"
                            className="portal-glass-input rounded-xl"
                          />
                        </div>
                      </div>

                      <div className="grid gap-4 sm:grid-cols-3">
                        <div className="space-y-1.5">
                          <Label className="text-xs font-bold text-[#172B4D]">Practice Type</Label>
                          <Select
                            value={clinicType || 'none'}
                            onValueChange={(v) => setClinicType(v === 'none' ? '' : (v as EnquiryClinicType))}
                          >
                            <SelectTrigger className="portal-glass-input rounded-xl" data-testid="select-enq-clinic-type">
                              <SelectValue placeholder="Select type" />
                            </SelectTrigger>
                            <SelectContent>
                              <SelectItem value="none">Not specified</SelectItem>
                              <SelectItem value="individual">Individual Clinic</SelectItem>
                              <SelectItem value="group">Clinic Group</SelectItem>
                              <SelectItem value="hospital">Hospital / OPD</SelectItem>
                              <SelectItem value="other">Other</SelectItem>
                            </SelectContent>
                          </Select>
                        </div>

                        <div className="space-y-1.5">
                          <Label htmlFor="enq-city" className="text-xs font-bold text-[#172B4D]">
                            City
                          </Label>
                          <Input
                            id="enq-city"
                            data-testid="input-enq-city"
                            value={city}
                            onChange={(e) => setCity(e.target.value)}
                            placeholder="Mumbai, Pune..."
                            className="portal-glass-input rounded-xl"
                          />
                        </div>

                        <div className="space-y-1.5">
                          <Label className="text-xs font-bold text-[#172B4D]">Enquiry Type</Label>
                          <Select
                            value={inquiryType}
                            onValueChange={(v) => setInquiryType(v as EnquiryInquiryType)}
                          >
                            <SelectTrigger className="portal-glass-input rounded-xl" data-testid="select-enq-type">
                              <SelectValue />
                            </SelectTrigger>
                            <SelectContent>
                              <SelectItem value="demo">Product Demo</SelectItem>
                              <SelectItem value="pricing">Pricing & Plans</SelectItem>
                              <SelectItem value="onboarding">Clinic Onboarding</SelectItem>
                              <SelectItem value="enterprise">Multi-Branch / Enterprise</SelectItem>
                              <SelectItem value="support">General Support</SelectItem>
                              <SelectItem value="other">Other</SelectItem>
                            </SelectContent>
                          </Select>
                        </div>
                      </div>

                      {allActivePlans.length > 0 && (
                        <div className="space-y-1.5">
                          <Label className="text-xs font-bold text-[#172B4D]">
                            Interested Plan (Optional)
                          </Label>
                          <Select
                            value={selectedPlanId || 'none'}
                            onValueChange={(v) => setSelectedPlanId(v === 'none' ? '' : v)}
                          >
                            <SelectTrigger className="portal-glass-input rounded-xl" data-testid="select-enq-plan">
                              <SelectValue placeholder="Choose a subscription plan" />
                            </SelectTrigger>
                            <SelectContent>
                              <SelectItem value="none">No specific plan yet</SelectItem>
                              {allActivePlans.map((p) => (
                                <SelectItem key={p.id} value={p.id}>
                                  {p.name} ({formatInr(p.baseAmount)}
                                  {billingCycleShort(p.billingCycle)})
                                </SelectItem>
                              ))}
                            </SelectContent>
                          </Select>
                        </div>
                      )}

                      <div className="space-y-1.5">
                        <Label htmlFor="enq-message" className="text-xs font-bold text-[#172B4D]">
                          How can we help? *
                        </Label>
                        <Textarea
                          id="enq-message"
                          data-testid="textarea-enq-message"
                          value={message}
                          onChange={(e) => setMessage(e.target.value)}
                          placeholder="Tell us about your doctors, branches, daily OPD volume, or questions..."
                          rows={4}
                          required
                          className="portal-glass-input rounded-xl"
                        />
                      </div>

                      <Button
                        type="submit"
                        disabled={submitMutation.isPending}
                        data-testid="button-submit-enquiry"
                        className="w-full rounded-xl bg-gradient-to-r from-[#172C83] via-[#315CEB] to-[#087DE5] py-5 text-sm font-bold text-white shadow-[0_14px_28px_-12px_rgba(49,92,235,0.65)] hover:brightness-105"
                      >
                        {submitMutation.isPending ? (
                          'Submitting Enquiry...'
                        ) : (
                          <>
                            Submit Enquiry
                            <Send className="ml-2 h-4 w-4" />
                          </>
                        )}
                      </Button>
                    </form>
                  )}
                </div>
              </motion.div>
            </div>
          </div>
        </section>
      </main>

      {/* Footer */}
      <footer className="border-t border-white/80 bg-white/75 backdrop-blur-xl">
        <div className="mx-auto flex max-w-7xl flex-col items-center justify-between gap-6 px-4 py-8 sm:px-6 md:flex-row lg:px-8">
          <div className="flex flex-col items-center gap-2 md:items-start">
            <DigiQLogo imgClassName="h-9" />
            <p className="text-xs font-medium text-[#64748B]">
              DigiQ Healthcare Operations Platform · Know. Plan. Arrive. Consult.
            </p>
          </div>
          <div className="flex flex-wrap items-center justify-center gap-5 text-xs font-semibold text-[#4A5975]">
            <a href="#features" className="hover:text-[#172C83]">Features</a>
            <a href="#pricing" className="hover:text-[#172C83]">Pricing</a>
            <a href="#enquire" className="hover:text-[#172C83]">Enquire</a>
            <Link href="/portals" className="hover:text-[#172C83]">All Portals</Link>
            <Link href="/register-clinic" className="hover:text-[#172C83]">Register Clinic</Link>
            <Link href="/guest-booking" className="hover:text-[#172C83]">Guest Booking</Link>
            <Link href="/admin" className="hover:text-[#172C83]">Admin Login</Link>
          </div>
        </div>
      </footer>
    </div>
  );
}
