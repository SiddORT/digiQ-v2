import { useEffect, useMemo, useRef, useState } from 'react';
import { Link } from 'wouter';
import { useMutation, useQuery } from '@tanstack/react-query';
import { motion, AnimatePresence, useReducedMotion } from 'framer-motion';
import {
  ArrowRight,
  BellRing,
  Building2,
  Check,
  CheckCircle2,
  ChevronDown,
  Clock,
  Headset,
  Layers,
  LogIn,
  Mail,
  Menu,
  MessageCircle,
  MessageSquare,
  Phone,
  QrCode,
  Send,
  ShieldCheck,
  Sparkles,
  Stethoscope,
  UserRound,
  Users,
  X,
  RefreshCw,
} from 'lucide-react';
import { DigiQLogo } from '@/components/brand-logo';
import { HeroClinicTransformation } from '@/components/hero-clinic-transformation';
import { RoleClinicShowcase } from '@/components/role-clinic-showcase';
import { RoadmapShowcase } from '@/components/roadmap-showcase';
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
import { IndiaLocationFields } from '@/components/india-location-fields';
import {
  DEFAULT_INDIA_CITY,
  DEFAULT_INDIA_STATE,
} from '@/lib/india-locations';
import { Skeleton } from '@/components/ui/skeleton';
import {
  billingCycleLabel,
  billingCycleShort,
  DEFAULT_FEATURE_CATALOG,
  formatInr,
  formatTierRange,
  formatTopupPackSummary,
  formatUnitRateInr,
  isFixedMonthlyPlan,
  pricingModelLabel,
  splitPlanFeatures,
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

import { PatientJourneySection } from '@/components/patient-journey-section';


import { FeedbackCarouselSection } from '@/components/feedback-carousel-section';


const COUNTRY_CODES = [
  { code: '+91', label: 'India (+91)' },
  { code: '+1', label: 'US / Canada (+1)' },
  { code: '+44', label: 'United Kingdom (+44)' },
  { code: '+971', label: 'UAE (+971)' },
  { code: '+65', label: 'Singapore (+65)' },
  { code: '+61', label: 'Australia (+61)' },
  { code: '+49', label: 'Germany (+49)' },
  { code: '+33', label: 'France (+33)' },
  { code: '+966', label: 'Saudi Arabia (+966)' },
  { code: '+81', label: 'Japan (+81)' },
];

const MAX_ENQUIRY_PHONE_LENGTH = 24;

const PORTAL_LOGIN_LINKS = [
  {
    href: '/clinic-login',
    label: 'Clinic Login',
    description: 'Manage OPD queue & doctors',
    icon: Building2,
    testIdSuffix: 'clinic-login',
  },
  {
    href: '/frontdesk-login',
    label: 'Front Desk Login',
    description: 'Run assigned doctors’ OPD queues',
    icon: Headset,
    testIdSuffix: 'frontdesk-login',
  },
  {
    href: '/doctor-login',
    label: 'Doctor Login',
    description: 'View schedule & consult patients',
    icon: Stethoscope,
    testIdSuffix: 'doctor-login',
  },
  {
    href: '/patient-login',
    label: 'Patient Login',
    description: 'Check live token & bookings',
    icon: UserRound,
    testIdSuffix: 'patient-login',
  },
] as const;

function formatEnquiryPhone(countryCode: string, rawPhone: string): string | null {
  const trimmed = rawPhone.trim();
  if (!trimmed || !/\d/.test(trimmed)) {
    return null;
  }

  const normalized = trimmed.replace(/\s+/g, ' ');
  if (normalized.startsWith('+')) {
    if (normalized.length <= MAX_ENQUIRY_PHONE_LENGTH) {
      return normalized;
    }
    const compact = `+${normalized.slice(1).replace(/\D/g, '')}`;
    return compact.slice(0, MAX_ENQUIRY_PHONE_LENGTH);
  }

  const combined = `${countryCode} ${normalized}`;
  if (combined.length <= MAX_ENQUIRY_PHONE_LENGTH) {
    return combined;
  }

  const digits = normalized.replace(/\D/g, '');
  const compactWithSpace = `${countryCode} ${digits}`;
  if (compactWithSpace.length <= MAX_ENQUIRY_PHONE_LENGTH) {
    return compactWithSpace;
  }

  return `${countryCode}${digits}`.slice(0, MAX_ENQUIRY_PHONE_LENGTH);
}

function formatLimit(limit: number | null, singular: string, plural: string): string {
  if (limit === null) return `Unlimited ${plural}`;
  return `Up to ${limit} ${limit === 1 ? singular : plural}`;
}

function buildPlanEnquiryMessage(plan: SubscriptionPlan): string {
  if (isFixedMonthlyPlan(plan)) {
    const sms = (plan.monthlySmsQuota ?? 0).toLocaleString('en-IN');
    const email = (plan.monthlyEmailQuota ?? 0).toLocaleString('en-IN');
    return `I would like to learn more about the ${plan.name} Fixed Monthly plan (${formatInr(plan.baseAmount)}/mo, including ${sms} SMS and ${email} Emails per month) for our clinic.`;
  }
  return `I would like to learn more about the ${plan.name} plan (${formatInr(plan.baseAmount)}${billingCycleShort(plan.billingCycle)}) for our clinic.`;
}

export default function WebsiteHomePage() {
  const prefersReducedMotion = useReducedMotion();
  const [mobileMenuOpen, setMobileMenuOpen] = useState(false);
  const [loginMenuOpen, setLoginMenuOpen] = useState(false);
  const loginMenuRef = useRef<HTMLDivElement | null>(null);
  const loginButtonRef = useRef<HTMLButtonElement | null>(null);

  useEffect(() => {
    if (!loginMenuOpen) return;

    function handlePointerDown(event: MouseEvent) {
      if (loginMenuRef.current && !loginMenuRef.current.contains(event.target as Node)) {
        setLoginMenuOpen(false);
      }
    }

    function handleKeyDown(event: KeyboardEvent) {
      if (event.key === 'Escape') {
        setLoginMenuOpen(false);
        loginButtonRef.current?.focus();
      }
    }

    document.addEventListener('mousedown', handlePointerDown);
    document.addEventListener('keydown', handleKeyDown);
    return () => {
      document.removeEventListener('mousedown', handlePointerDown);
      document.removeEventListener('keydown', handleKeyDown);
    };
  }, [loginMenuOpen]);

  useEffect(() => {
    const hash = window.location.hash;
    if (!hash || hash === '#top') return;
    const targetId = hash.slice(1);
    const frame = window.requestAnimationFrame(() => {
      const el = document.getElementById(targetId);
      if (el) {
        el.scrollIntoView({ behavior: prefersReducedMotion ? 'auto' : 'smooth', block: 'start' });
      }
    });
    return () => window.cancelAnimationFrame(frame);
  }, [prefersReducedMotion]);

  // Live plans filters
  const [targetFilter, setTargetFilter] = useState<'all' | PlanTargetType>('all');
  const [cycleFilter, setCycleFilter] = useState<'all' | PlanBillingCycle>('all');

  // Enquiry form state
  const enquirySectionRef = useRef<HTMLElement | null>(null);
  const [fullName, setFullName] = useState('');
  const [email, setEmail] = useState('');
  const [phoneCountryCode, setPhoneCountryCode] = useState('+91');
  const [phone, setPhone] = useState('');
  const [clinicName, setClinicName] = useState('');
  const [clinicType, setClinicType] = useState<EnquiryClinicType | ''>('');
  const [state, setState] = useState(DEFAULT_INDIA_STATE);
  const [city, setCity] = useState(DEFAULT_INDIA_CITY);
  const [inquiryType, setInquiryType] = useState<EnquiryInquiryType>('demo');
  const [selectedPlanId, setSelectedPlanId] = useState<string>('');
  const [message, setMessage] = useState('');
  const lastAutoMessageRef = useRef<string | null>(null);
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

  const featureCatalog = useMemo(
    () => plansData?.featureCatalog ?? allPlansData?.featureCatalog ?? DEFAULT_FEATURE_CATALOG,
    [plansData, allPlansData],
  );
  const featureLabelMap = useMemo(
    () => new Map(featureCatalog.map((item) => [item.key, item.label])),
    [featureCatalog],
  );

  const activePlans = plansData?.items ?? [];
  const allActivePlans = allPlansData?.items ?? [];
  const hasActivePlans = allActivePlans.length > 0;

  const submitMutation = useMutation({
    mutationFn: submitPublicEnquiry,
    onSuccess: (res) => {
      setSubmittedEnquiry(res);
      setFormError(null);
      setFullName('');
      setEmail('');
      setPhoneCountryCode('+91');
      setPhone('');
      setClinicName('');
      setClinicType('');
      setState(DEFAULT_INDIA_STATE);
      setCity(DEFAULT_INDIA_CITY);
      setMessage('');
      lastAutoMessageRef.current = null;
    },
    onError: (err: Error) => {
      setFormError(err.message || 'Could not submit your enquiry. Please try again.');
    },
  });

  function handleSelectPlanForEnquiry(plan: SubscriptionPlan) {
    setSelectedPlanId(plan.id);
    setInquiryType('pricing');
    setSubmittedEnquiry(null);
    const isUneditedAutoMessage =
      lastAutoMessageRef.current !== null && message === lastAutoMessageRef.current;
    if (!message.trim() || isUneditedAutoMessage) {
      const nextMessage = buildPlanEnquiryMessage(plan);
      setMessage(nextMessage);
      lastAutoMessageRef.current = nextMessage;
    }
    enquirySectionRef.current?.scrollIntoView({ behavior: prefersReducedMotion ? 'auto' : 'smooth', block: 'start' });
  }

  function handlePlanSelectionChange(nextPlanId: string) {
    setSelectedPlanId(nextPlanId);
    const isUneditedAutoMessage =
      lastAutoMessageRef.current !== null && message === lastAutoMessageRef.current;
    if (!isUneditedAutoMessage) return;

    if (!nextPlanId) {
      setMessage('');
      lastAutoMessageRef.current = null;
      return;
    }

    const nextPlan = allActivePlans.find((plan) => plan.id === nextPlanId);
    if (nextPlan) {
      const nextMessage = buildPlanEnquiryMessage(nextPlan);
      setMessage(nextMessage);
      lastAutoMessageRef.current = nextMessage;
    }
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
      phone: formatEnquiryPhone(phoneCountryCode, phone),
      clinicName: clinicName.trim() || null,
      clinicType: clinicType || null,
      state: state.trim() || null,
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
    <div className="relative min-h-[100dvh] w-full overflow-x-clip bg-[#EEF5FF] text-[#172B4D]">
      {/* Sticky Glass Navbar */}
      <header className="sticky top-0 z-40 border-b border-white/75 bg-white/72 backdrop-blur-xl supports-[backdrop-filter]:bg-white/65">
        <div className="mx-auto flex max-w-[1440px] items-center justify-between gap-4 px-4 py-1.5 sm:px-6 lg:px-10 xl:px-14">
          <a href="#top" className="flex shrink-0 items-center gap-2.5" data-testid="link-website-logo">
            <DigiQLogo imgClassName="h-20 sm:h-24" />
          </a>

          <nav
            aria-label="Primary navigation"
            className="hidden items-center gap-6 text-[13.5px] font-semibold text-[#3B4B6B] lg:flex xl:gap-7"
          >
            <a href="#features" className="whitespace-nowrap transition-colors hover:text-[#172C83]">
              Features
            </a>
            <a href="#workflow" className="whitespace-nowrap transition-colors hover:text-[#172C83]">
              How It Works
            </a>
            <a href="#roadmap" data-testid="nav-link-roadmap" className="whitespace-nowrap transition-colors hover:text-[#172C83]">
              Roadmap
            </a>
            {hasActivePlans && (
              <a href="#pricing" data-testid="nav-link-pricing" className="whitespace-nowrap transition-colors hover:text-[#172C83]">
                Pricing & Plans
              </a>
            )}
            <a href="#enquire" className="whitespace-nowrap transition-colors hover:text-[#172C83]">
              Enquire
            </a>
          </nav>

          <div className="hidden shrink-0 items-center gap-2.5 lg:flex">
            <div ref={loginMenuRef} className="relative">
              <button
                ref={loginButtonRef}
                type="button"
                onClick={() => setLoginMenuOpen((v) => !v)}
                aria-expanded={loginMenuOpen}
                aria-haspopup="menu"
                aria-controls="desktop-login-menu"
                data-testid="button-nav-login"
                className="inline-flex shrink-0 items-center gap-1.5 whitespace-nowrap rounded-xl border border-[#C8DCFA] bg-white/85 px-3.5 py-2 text-[13px] font-semibold text-[#172C83] shadow-[0_6px_16px_-10px_rgba(23,44,131,0.35)] backdrop-blur-md transition-all hover:border-[#315CEB]/50 hover:bg-white"
              >
                <LogIn className="h-3.5 w-3.5 shrink-0 text-[#315CEB]" />
                Login
                <ChevronDown
                  className={`h-3.5 w-3.5 shrink-0 text-[#5B6B8A] transition-transform duration-150 ${
                    loginMenuOpen ? 'rotate-180' : ''
                  }`}
                />
              </button>

              <AnimatePresence>
                {loginMenuOpen && (
                  <motion.div
                    id="desktop-login-menu"
                    role="menu"
                    aria-label="Portal login options"
                    data-testid="menu-nav-login"
                    initial={prefersReducedMotion ? false : { opacity: 0, y: -6, scale: 0.98 }}
                    animate={{ opacity: 1, y: 0, scale: 1 }}
                    exit={prefersReducedMotion ? undefined : { opacity: 0, y: -6, scale: 0.98 }}
                    transition={{ duration: 0.16, ease: [0.22, 1, 0.36, 1] }}
                    className="absolute right-0 top-full z-50 mt-2 w-64 origin-top-right rounded-2xl border border-white/85 bg-white/95 p-1.5 shadow-[0_20px_45px_-16px_rgba(23,44,131,0.28)] ring-1 ring-[#D4E3FA]/80 backdrop-blur-xl"
                  >
                    {PORTAL_LOGIN_LINKS.map((item) => {
                      const Icon = item.icon;
                      return (
                        <Link
                          key={item.href}
                          href={item.href}
                          role="menuitem"
                          onClick={() => setLoginMenuOpen(false)}
                          data-testid={`nav-link-${item.testIdSuffix}`}
                          className="group flex items-center gap-3 rounded-xl px-2.5 py-2.5 transition-colors hover:bg-[#EEF5FF]"
                        >
                          <span className="grid h-8 w-8 shrink-0 place-items-center rounded-lg bg-[#EEF5FF] text-[#315CEB] transition-colors group-hover:bg-[#315CEB] group-hover:text-white">
                            <Icon className="h-4 w-4" />
                          </span>
                          <span className="min-w-0 flex-1">
                            <span className="block text-[13px] font-semibold leading-tight text-[#172B4D] group-hover:text-[#172C83]">
                              {item.label}
                            </span>
                            <span className="mt-0.5 block text-[11px] font-medium leading-tight text-[#64748B]">
                              {item.description}
                            </span>
                          </span>
                        </Link>
                      );
                    })}
                  </motion.div>
                )}
              </AnimatePresence>
            </div>

            <Link
              href="/register-clinic"
              data-testid="nav-link-register-clinic"
              className="inline-flex shrink-0 items-center gap-1.5 whitespace-nowrap rounded-xl bg-gradient-to-r from-[#172C83] via-[#315CEB] to-[#087DE5] px-4 py-2 text-[13px] font-semibold text-white shadow-[0_10px_22px_-10px_rgba(49,92,235,0.65)] transition-all hover:brightness-105"
            >
              Register Clinic
              <ArrowRight className="h-3.5 w-3.5 shrink-0" />
            </Link>
          </div>

          <button
            type="button"
            onClick={() => setMobileMenuOpen((v) => !v)}
            className="grid h-10 w-10 shrink-0 place-items-center rounded-xl border border-[#D4E3FA] bg-white/80 text-[#172C83] lg:hidden"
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
              className="overflow-hidden border-t border-[#DCE8FA] bg-white/95 px-4 pb-5 pt-3 backdrop-blur-xl lg:hidden"
            >
              <nav aria-label="Mobile navigation" className="flex flex-col gap-2 text-sm font-semibold text-[#172B4D]">
                <a href="#features" onClick={() => setMobileMenuOpen(false)} className="rounded-lg px-3 py-2 hover:bg-[#EEF5FF]">
                  Features
                </a>
                <a href="#workflow" onClick={() => setMobileMenuOpen(false)} className="rounded-lg px-3 py-2 hover:bg-[#EEF5FF]">
                  How It Works
                </a>
                <a href="#roadmap" onClick={() => setMobileMenuOpen(false)} data-testid="mobile-nav-link-roadmap" className="rounded-lg px-3 py-2 hover:bg-[#EEF5FF]">
                  Roadmap
                </a>
                {hasActivePlans && (
                  <a href="#pricing" onClick={() => setMobileMenuOpen(false)} data-testid="mobile-nav-link-pricing" className="rounded-lg px-3 py-2 hover:bg-[#EEF5FF]">
                    Pricing & Plans
                  </a>
                )}
                <a href="#enquire" onClick={() => setMobileMenuOpen(false)} className="rounded-lg px-3 py-2 hover:bg-[#EEF5FF]">
                  Enquire
                </a>
                <div className="mt-2 border-t border-[#DCE8FA] pt-3" data-testid="mobile-nav-login-group">
                  <p className="px-3 pb-1.5 text-[11px] font-bold uppercase tracking-wider text-[#64748B]">
                    Login
                  </p>
                  <div className="flex flex-col gap-1">
                    {PORTAL_LOGIN_LINKS.map((item) => {
                      const Icon = item.icon;
                      return (
                        <Link
                          key={item.href}
                          href={item.href}
                          onClick={() => setMobileMenuOpen(false)}
                          data-testid={`mobile-nav-link-${item.testIdSuffix}`}
                          className="flex items-center gap-2.5 rounded-lg px-3 py-2 text-sm font-semibold text-[#172B4D] transition-colors hover:bg-[#EEF5FF] hover:text-[#172C83]"
                        >
                          <Icon className="h-4 w-4 shrink-0 text-[#315CEB]" />
                          <span>{item.label}</span>
                        </Link>
                      );
                    })}
                  </div>
                </div>
                <div className="mt-2">
                  <Link
                    href="/register-clinic"
                    onClick={() => setMobileMenuOpen(false)}
                    data-testid="mobile-nav-link-register-clinic"
                    className="flex w-full items-center justify-center gap-1.5 rounded-xl bg-gradient-to-r from-[#172C83] via-[#315CEB] to-[#087DE5] px-3 py-2.5 text-center text-xs font-bold text-white shadow-[0_10px_22px_-10px_rgba(49,92,235,0.65)]"
                  >
                    Register Clinic
                    <ArrowRight className="h-3.5 w-3.5" />
                  </Link>
                </div>
              </nav>
            </motion.div>
          )}
        </AnimatePresence>
      </header>

      <main id="top">
        {/* Hero Section — Daylight Clinic Sky & Animated Before/After Transformation */}
        <section
          className="hero-daylight-sky relative overflow-hidden pb-14 pt-8 sm:pt-10 lg:pb-20 lg:pt-12"
          data-testid="hero-section"
        >
          {/* Soft atmospheric daylight cloud wisps */}
          <div
            aria-hidden="true"
            className="pointer-events-none absolute -left-24 top-6 h-72 w-[420px] rounded-full bg-white/55 blur-3xl"
          />
          <div
            aria-hidden="true"
            className="pointer-events-none absolute right-[-6%] top-12 h-80 w-[460px] rounded-full bg-[#BCEEF6]/45 blur-3xl"
          />

          <div className="relative mx-auto max-w-[1440px] px-4 sm:px-6 lg:px-10 xl:px-14">
            <div className="grid grid-cols-1 items-center gap-10 lg:grid-cols-12 lg:gap-10 xl:gap-12">
              {/* Left Column: Open Airy Value Proposition & Primary Actions */}
              <motion.div
                className="lg:col-span-5"
                initial={prefersReducedMotion ? false : { opacity: 0, y: 16 }}
                animate={{ opacity: 1, y: 0 }}
                transition={{ duration: 0.5, ease: [0.22, 1, 0.36, 1] }}
              >
                <div className="portal-glass-pill inline-flex items-center gap-2 rounded-full px-3.5 py-1.5 text-[11px] font-bold uppercase tracking-[0.14em] text-[#172C83]">
                  <span className="live-dot h-2 w-2 rounded-full bg-[#12BFD0]" />
                  Smart OPD Queue &amp; Clinic OS
                </div>

                <h1
                  className="mt-5 text-[34px] font-extrabold leading-[1.08] tracking-tight text-[#10235D] sm:text-[44px] lg:text-[48px] xl:text-[52px]"
                  data-testid="hero-headline"
                >
                  From Crowded Lobbies to{' '}
                  <span className="bg-gradient-to-r from-[#172C83] via-[#315CEB] to-[#0FA9BC] bg-clip-text text-transparent">
                    Calm, <span className="whitespace-nowrap">On-Time</span> Clinics
                  </span>
                </h1>

                <p className="mt-5 max-w-xl text-[15.5px] leading-relaxed text-[#3F5170] sm:text-[16.5px]">
                  Replace stressful waiting rooms with effortless QR booking, live digital tokens, and timely WhatsApp &amp; SMS alerts — so patients arrive right on time and doctors consult without chaos.
                </p>

                <div className="mt-7 flex flex-wrap items-center gap-3">
                  <Link
                    href="/register-clinic"
                    data-testid="hero-cta-register-clinic"
                    className="inline-flex items-center gap-2 rounded-2xl bg-gradient-to-r from-[#172C83] via-[#315CEB] to-[#087DE5] px-5 py-3.5 text-[14px] font-bold text-white shadow-[0_14px_28px_-10px_rgba(49,92,235,0.65)] transition-all hover:-translate-y-0.5 hover:brightness-105 sm:px-6"
                  >
                    Register Your Clinic
                    <ArrowRight className="h-4 w-4" />
                  </Link>
                  <Link
                    href="/guest-booking"
                    data-testid="hero-cta-guest-booking"
                    className="portal-glass-panel inline-flex items-center gap-2 rounded-2xl px-4 py-3.5 text-[14px] font-bold text-[#172C83] transition-all hover:-translate-y-0.5 hover:bg-white sm:px-5"
                  >
                    <QrCode className="h-4 w-4 text-[#087DE5]" />
                    Book as Patient
                  </Link>
                </div>

                {/* Lightweight Daylight Transformation Highlights */}
                <div className="mt-8 flex flex-wrap items-center gap-x-5 gap-y-2.5 border-t border-[#C5DDF8]/70 pt-5 text-[12.5px] font-semibold text-[#3F5170]">
                  <span className="inline-flex items-center gap-1.5">
                    <QrCode className="h-4 w-4 text-[#315CEB]" />
                    QR booking in &lt;30s
                  </span>
                  <span className="inline-flex items-center gap-1.5">
                    <BellRing className="h-4 w-4 text-[#0B8E9B]" />
                    SMS &amp; WhatsApp alerts
                  </span>
                  <span className="inline-flex items-center gap-1.5">
                    <Stethoscope className="h-4 w-4 text-[#172C83]" />
                    Live cabin flow
                  </span>
                </div>
              </motion.div>

              {/* Right Column: Interactive Before-and-After Clinic Transformation Stage */}
              <motion.div
                className="lg:col-span-7"
                initial={prefersReducedMotion ? false : { opacity: 0, y: 18, scale: 0.99 }}
                animate={{ opacity: 1, y: 0, scale: 1 }}
                transition={{ duration: 0.55, delay: 0.08, ease: [0.22, 1, 0.36, 1] }}
              >
                <HeroClinicTransformation />
              </motion.div>
            </div>
          </div>
        </section>

        {/* Core Features Showcase */}
        <section id="features" className="section-features-band scroll-mt-20 py-16 lg:py-24">
          <div className="mx-auto max-w-[1380px] px-4 sm:px-6 lg:px-10 xl:px-14">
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

            <RoleClinicShowcase />
          </div>
        </section>

        {/* How DigiQ Works — GSAP Scroll-Animated Patient Journey */}
        <PatientJourneySection />

        {/* Coming Soon / Product Roadmap Section */}
        <RoadmapShowcase />

        {/* Live Pricing & Plans Section */}
        {hasActivePlans && (
          <section id="pricing" className="section-pricing-band scroll-mt-20 py-16 lg:py-24" data-testid="section-pricing">
          <div className="mx-auto max-w-[1380px] px-4 sm:px-6 lg:px-10 xl:px-14">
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
              <div className="flex max-w-full flex-wrap items-center gap-2.5">
                <div className="portal-glass-pill flex max-w-full flex-wrap items-center gap-1 rounded-2xl p-1">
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

                <div className="portal-glass-pill flex max-w-full flex-wrap items-center gap-1 rounded-2xl p-1">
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
                          <span
                            className={`rounded-full px-2.5 py-0.5 text-[11px] font-bold ${
                              isFixedMonthlyPlan(plan)
                                ? 'bg-[#E3F8FA] text-[#0A7D8C]'
                                : 'bg-[#F1F5FB] text-[#315CEB]'
                            }`}
                          >
                            {pricingModelLabel(plan.pricingModel)}
                          </span>
                          {!isFixedMonthlyPlan(plan) && (
                            <span className="rounded-full bg-[#E3F8FA] px-2.5 py-0.5 text-[11px] font-bold text-[#0A7D8C]">
                              {billingCycleLabel(plan.billingCycle)}
                            </span>
                          )}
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

                        {/* Fixed Monthly Quotas & Top-Ups OR Patient Volume Tiers */}
                        {isFixedMonthlyPlan(plan) ? (
                          <div
                            className="mt-4 space-y-2.5 rounded-2xl border border-[#BFEAEF] bg-[#F2FBFC]/90 p-3.5"
                            data-testid={`public-plan-quotas-${plan.id}`}
                          >
                            <div className="text-[10.5px] font-bold uppercase tracking-wider text-[#0A7D8C]">
                              Included Monthly Quotas
                            </div>
                            <div className="grid grid-cols-2 gap-2">
                              <div className="rounded-xl border border-[#DCE8FA] bg-white/90 px-2.5 py-2">
                                <div className="flex items-center gap-1 text-[10px] font-semibold text-[#5F6F86]">
                                  <MessageSquare className="h-3 w-3 text-[#315CEB]" />
                                  SMS / month
                                </div>
                                <div className="mt-0.5 font-mono text-sm font-extrabold text-[#10235D]">
                                  {(plan.monthlySmsQuota ?? 0).toLocaleString('en-IN')}
                                </div>
                              </div>
                              <div className="rounded-xl border border-[#DCE8FA] bg-white/90 px-2.5 py-2">
                                <div className="flex items-center gap-1 text-[10px] font-semibold text-[#5F6F86]">
                                  <Mail className="h-3 w-3 text-[#0B8E9B]" />
                                  Emails / month
                                </div>
                                <div className="mt-0.5 font-mono text-sm font-extrabold text-[#10235D]">
                                  {(plan.monthlyEmailQuota ?? 0).toLocaleString('en-IN')}
                                </div>
                              </div>
                            </div>

                            {((plan.topupPacks ?? []).length > 0 ||
                              plan.smsTopupPerUnitPrice !== null ||
                              plan.emailTopupPerUnitPrice !== null) && (
                              <div className="border-t border-[#D7EEF2] pt-2.5">
                                <div className="text-[10px] font-bold uppercase tracking-wider text-[#4A5975]">
                                  SMS &amp; Email Top-Up Options
                                </div>
                                {(plan.smsTopupPerUnitPrice !== null ||
                                  plan.emailTopupPerUnitPrice !== null) && (
                                  <div className="mt-1.5 flex flex-wrap gap-1.5 text-[11px]">
                                    {plan.smsTopupPerUnitPrice !== null && (
                                      <span className="rounded-md bg-white px-2 py-0.5 font-mono font-semibold text-[#10235D] ring-1 ring-[#DCE8FA]">
                                        Extra SMS: {formatUnitRateInr(plan.smsTopupPerUnitPrice)}/SMS
                                      </span>
                                    )}
                                    {plan.emailTopupPerUnitPrice !== null && (
                                      <span className="rounded-md bg-white px-2 py-0.5 font-mono font-semibold text-[#10235D] ring-1 ring-[#DCE8FA]">
                                        Extra Email: {formatUnitRateInr(plan.emailTopupPerUnitPrice)}/email
                                      </span>
                                    )}
                                  </div>
                                )}
                                {(plan.topupPacks ?? []).length > 0 && (
                                  <div className="mt-2 space-y-1">
                                    {plan.topupPacks.map((pack, pIdx) => (
                                      <div
                                        key={pack.id ?? pIdx}
                                        className="flex items-center justify-between text-xs"
                                      >
                                        <span className="font-medium text-[#4A5975]">
                                          {pack.label ||
                                            `+${pack.quantity.toLocaleString('en-IN')} ${pack.channel === 'sms' ? 'SMS' : 'Emails'} Pack`}
                                        </span>
                                        <span className="font-mono font-bold text-[#10235D]">
                                          {formatTopupPackSummary(pack)}
                                        </span>
                                      </div>
                                    ))}
                                  </div>
                                )}
                              </div>
                            )}
                          </div>
                        ) : (
                          plan.patientTiers.length > 0 && (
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
                          )
                        )}

                        {/* Included Communication Channels & Features */}
                        {(() => {
                          const { moduleKeys, communicationKeys } = splitPlanFeatures(
                            plan.features,
                            featureCatalog,
                          );
                          return (
                            <div className="mt-5 border-t border-[#E2ECFA] pt-4">
                              {communicationKeys.length > 0 && (
                                <div className="mb-3.5" data-testid={`public-plan-channels-${plan.id}`}>
                                  <div className="mb-2 text-[10.5px] font-bold uppercase tracking-wider text-[#4A5975]">
                                    Communication Channels Included
                                  </div>
                                  <ul className="space-y-1.5 text-[13px] font-medium text-[#172B4D]">
                                    {communicationKeys.map((key) => {
                                      const ChannelIcon =
                                        key === 'sms_notifications'
                                          ? MessageSquare
                                          : key === 'waba_notifications'
                                            ? MessageCircle
                                            : Mail;
                                      return (
                                        <li key={key} className="flex items-start gap-2">
                                          <ChannelIcon className="mt-0.5 h-4 w-4 shrink-0 text-[#0B8E9B]" />
                                          <span>{featureLabelMap.get(key) ?? key}</span>
                                        </li>
                                      );
                                    })}
                                  </ul>
                                </div>
                              )}

                              <ul className="space-y-2 text-[13px] text-[#334155]">
                                {moduleKeys.map((key) => (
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
                          );
                        })()}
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
        )}

        {/* Approved Reviews Circular Carousel */}
        <FeedbackCarouselSection />

        {/* Enquiry Section */}
        <section
          id="enquire"
          ref={enquirySectionRef}
          className="section-enquiry-band scroll-mt-20 pb-24 pt-12 lg:pt-16"
          data-testid="section-enquiry"
        >
          <div className="mx-auto max-w-[1360px] px-4 sm:px-6 lg:px-10 xl:px-14">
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
                              onClick={() => handlePlanSelectionChange('')}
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
                        <div className="min-w-0 space-y-1.5">
                          <Label htmlFor="enq-phone" className="text-xs font-bold text-[#172B4D]">
                            Phone / WhatsApp
                          </Label>
                          <div className="grid grid-cols-[92px_minmax(0,1fr)] gap-2">
                            <div className="min-w-0">
                              <Select value={phoneCountryCode} onValueChange={setPhoneCountryCode}>
                                <SelectTrigger
                                  aria-label="Country code"
                                  data-testid="select-enq-country-code"
                                  className="portal-glass-input w-full rounded-xl px-2.5 text-sm font-medium"
                                >
                                  <SelectValue>{phoneCountryCode}</SelectValue>
                                </SelectTrigger>
                                <SelectContent>
                                  {COUNTRY_CODES.map((c) => (
                                    <SelectItem key={c.code} value={c.code}>
                                      {c.label}
                                    </SelectItem>
                                  ))}
                                </SelectContent>
                              </Select>
                            </div>
                            <div className="relative min-w-0">
                              <Phone className="pointer-events-none absolute left-3 top-1/2 h-3.5 w-3.5 -translate-y-1/2 text-[#64748B]" />
                              <Input
                                id="enq-phone"
                                type="tel"
                                inputMode="tel"
                                data-testid="input-enq-phone"
                                value={phone}
                                onChange={(e) => setPhone(e.target.value)}
                                placeholder="98765 43210"
                                maxLength={20}
                                className="portal-glass-input w-full rounded-xl pl-9"
                              />
                            </div>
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

                      <IndiaLocationFields
                        state={state}
                        city={city}
                        onChange={({ state: nextState, city: nextCity }) => {
                          setState(nextState);
                          setCity(nextCity);
                        }}
                        stateId="enq-state"
                        cityId="enq-city"
                        stateTestId="select-enq-state"
                        cityTestId="select-enq-city"
                        stateLabel="State / Union Territory"
                        cityLabel="City"
                        gridClassName="grid gap-4 sm:grid-cols-2"
                        labelClassName="text-xs font-bold text-[#172B4D]"
                        triggerClassName="portal-glass-input h-9 rounded-xl"
                      />

                      <div className="grid gap-4 sm:grid-cols-2">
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
                            onValueChange={(v) => handlePlanSelectionChange(v === 'none' ? '' : v)}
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
        <div className="mx-auto max-w-[1440px] px-4 py-7 sm:px-6 lg:px-10 xl:px-14">
          {/* Row 1: Brand + Product & Onboarding Links */}
          <div className="flex flex-col items-center justify-between gap-5 lg:flex-row">
            <div className="flex flex-col items-center gap-1.5 text-center lg:items-start lg:text-left">
              <DigiQLogo imgClassName="h-20 sm:h-24" />
              <p className="text-xs font-medium text-[#64748B]">
                DigiQ Healthcare Operations Platform · Know. Plan. Arrive. Consult.
              </p>
            </div>
            <nav
              aria-label="Footer navigation"
              className="flex flex-col items-center gap-2.5 text-xs font-semibold text-[#4A5975] sm:flex-row sm:flex-wrap sm:justify-center sm:gap-x-5 lg:justify-end"
            >
              <div className="flex flex-wrap items-center justify-center gap-x-5 gap-y-2">
                <a href="#features" className="transition-colors hover:text-[#172C83]">Features</a>
                <a href="#roadmap" data-testid="footer-link-roadmap" className="transition-colors hover:text-[#172C83]">Roadmap</a>
                {hasActivePlans && (
                  <a href="#pricing" data-testid="footer-link-pricing" className="transition-colors hover:text-[#172C83]">Pricing</a>
                )}
                <a href="#enquire" className="transition-colors hover:text-[#172C83]">Enquire</a>
              </div>
              <span aria-hidden="true" className="hidden h-3.5 w-px bg-[#CBD5E1] sm:inline-block" />
              <div className="flex flex-wrap items-center justify-center gap-x-5 gap-y-2">
                <Link href="/register-clinic" className="transition-colors hover:text-[#172C83]">Register Clinic</Link>
                <Link href="/guest-booking" className="transition-colors hover:text-[#172C83]">Guest Booking</Link>
              </div>
            </nav>
          </div>

          {/* Row 2: Labeled Portals Strip */}
          <div
            data-testid="footer-portals-strip"
            className="mt-5 flex flex-col items-center justify-between gap-2.5 rounded-xl border border-[#CBD5E1]/50 bg-[#F8FAFC]/80 px-4 py-2.5 sm:flex-row sm:gap-4"
          >
            <span className="shrink-0 text-[11px] font-semibold uppercase tracking-[0.12em] text-[#64748B]">
              Portals
            </span>
            <nav
              aria-label="Portal login links"
              className="flex flex-wrap items-center justify-center gap-x-5 gap-y-2 text-xs font-semibold text-[#4A5975] sm:justify-end"
            >
              {PORTAL_LOGIN_LINKS.map((item) => {
                const Icon = item.icon;
                return (
                  <Link
                    key={item.href}
                    href={item.href}
                    data-testid={`footer-link-${item.testIdSuffix}`}
                    className="group inline-flex items-center gap-1.5 transition-colors hover:text-[#172C83]"
                  >
                    <Icon className="h-3.5 w-3.5 text-[#64748B] transition-colors group-hover:text-[#172C83]" aria-hidden="true" />
                    <span>{item.label}</span>
                  </Link>
                );
              })}
            </nav>
          </div>

          {/* Row 3: Attribution + Legal Links & Copyright */}
          <div className="mt-5 flex flex-col items-center justify-between gap-3 border-t border-[#CBD5E1]/50 pt-4 text-center lg:flex-row lg:text-left">
            <div className="flex flex-wrap items-center justify-center gap-2.5 lg:justify-start" data-testid="footer-attribution">
              <img
                src={`${import.meta.env.BASE_URL}onerooftech-logo.jpg`}
                alt="One Roof Technologies"
                width={199}
                height={82}
                className="h-5 w-auto shrink-0 object-contain mix-blend-multiply select-none"
              />
              <span className="text-xs font-medium text-[#4A5975]">
                By One Roof Technologies Services Private Limited
              </span>
            </div>
            <div className="flex flex-wrap items-center justify-center gap-x-4 gap-y-1.5 lg:justify-end">
              <nav
                aria-label="Legal links"
                className="flex flex-wrap items-center justify-center gap-x-4 gap-y-1 text-xs font-medium text-[#4A5975]"
              >
                <Link href="/privacy-policy" data-testid="footer-link-privacy-policy" className="transition-colors hover:text-[#172C83]">
                  Privacy Policy
                </Link>
                <Link href="/terms-and-conditions" data-testid="footer-link-terms" className="transition-colors hover:text-[#172C83]">
                  Terms &amp; Conditions
                </Link>
              </nav>
              <span aria-hidden="true" className="hidden h-3 w-px bg-[#CBD5E1] sm:inline-block" />
              <p className="text-xs font-medium text-[#64748B]" data-testid="footer-copyright">
                Copyrights reserved @{Math.max(2027, new Date().getFullYear())}
              </p>
            </div>
          </div>
        </div>
      </footer>
    </div>
  );
}
