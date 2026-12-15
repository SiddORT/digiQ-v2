import { useCallback, useEffect, useMemo, useRef, useState, type FormEvent } from 'react';
import { Link, useLocation, useRoute, useSearch } from 'wouter';
import {
  AlertCircle,
  AlertTriangle,
  ArrowLeft,
  BarChart3,
  Bell,
  Building2,
  Calendar,
  CalendarOff,
  CheckCircle2,
  Clock,
  Copy,
  CreditCard,
  DoorOpen,
  Edit3,
  ExternalLink,
  Eye,
  EyeOff,
  Globe,
  Headset,
  IndianRupee,
  Info,
  KeyRound,
  LayoutDashboard,
  LifeBuoy,
  Loader2,
  LogOut,
  Mail,
  MapPin,
  Network,
  Phone,
  Plus,
  QrCode,
  RefreshCw,
  Search,
  Send,
  Settings,
  ShieldCheck,
  Star,
  Stethoscope,
  Ticket,
  Trash2,
  ListOrdered,
  UserCheck,
  Users,
  UserX,
  X,
  MessageSquareHeart,
} from 'lucide-react';
import { DigiQLogo } from '@/components/brand-logo';
import { useQuery } from '@tanstack/react-query';
import { ClinicNotificationsView } from '@/components/clinic-notifications-view';
import { ClinicFrontDeskPanel } from '@/components/clinic-frontdesk-panel';
import { ClinicOpdRoomsPanel } from '@/components/clinic-opd-rooms-panel';
import { ClinicPatientsView } from '@/components/clinic-patients-view';
import { TokensBookingsView } from '@/components/tokens-bookings-view';
import { ClinicQrCard } from '@/components/clinic-qr-card';
import { ClinicReportsView } from '@/components/clinic-reports-view';
import {
  ClinicSupportView,
  type SupportTicketPrefill,
} from '@/components/clinic-support-view';
import { DailySummaryPreferencesCard } from '@/components/daily-summary-preferences-card';
import { EarlyQueueStartPreferencesCard } from '@/components/early-queue-start-preferences-card';
import { KioskResetPreferencesCard } from '@/components/kiosk-reset-preferences-card';
import { DoctorSalutationSelect } from '@/components/doctor-salutation-select';
import { DEFAULT_DOCTOR_SALUTATION, formatDoctorName } from '@/lib/doctor-name';
import { GlassPortalShell, type GlassPortalNavGroup } from '@/components/glass-portal-shell';
import { IndiaLocationFields } from '@/components/india-location-fields';
import { NotificationsBell } from '@/components/notifications-bell';
import { PortalChangePasswordSection } from '@/components/portal-change-password-section';
import { changeClinicPassword } from '@/lib/clinic-auth';
import {
  DEFAULT_INDIA_CITY,
  DEFAULT_INDIA_STATE,
  getDefaultCityForIndiaState,
  resolveIndiaCity,
  resolveIndiaState,
} from '@/lib/india-locations';
import { fetchUnreadCount } from '@/lib/notifications-api';
import { clinicSupportApi } from '@/lib/support-api';
import {
  DoctorScheduleEditor,
  type EditableSlot,
} from '@/components/doctor-schedule-editor';
import { DoctorUnavailabilityDialog } from '@/components/doctor-unavailability-dialog';
import {
  QuotaAlertBanner,
  QuotaUsageSection,
  RequestTopupDialog,
  type ClinicQuotaUsageResponse,
} from '@/components/quota-usage-card';
import { ClinicDeliveryLogsPanel } from '@/components/clinic-delivery-logs-panel';
import {
  ClinicPlanTopupsView,
  type PlanEnquiryContext,
} from '@/components/clinic-plan-topups-view';
import { billingCycleLabel, type PlanBillingCycle } from '@/lib/plans-api';
import { EmptyState, Panel, StatCard, StatusPill } from '@/components/kit';
import { Button } from '@/components/ui/button';
import {
  Dialog,
  DialogContent,
  DialogDescription,
  DialogFooter,
  DialogHeader,
  DialogTitle,
} from '@/components/ui/dialog';
import { Input } from '@/components/ui/input';
import { Label } from '@/components/ui/label';
import {
  Select,
  SelectContent,
  SelectItem,
  SelectTrigger,
  SelectValue,
} from '@/components/ui/select';
import { Switch } from '@/components/ui/switch';
import { Tabs, TabsContent, TabsList, TabsTrigger } from '@/components/ui/tabs';
import { Textarea } from '@/components/ui/textarea';
import { useToast } from '@/hooks/use-toast';
import {
  clinicApi,
  ClinicApiError,
  type BranchPayload,
  type ClinicBranch,
  type ClinicDoctor,
  type ClinicOpdRoom,
  type ClinicMeResponse,
  type CrossClinicScheduleOverlap,
  type DoctorBranchMappingPayload,
  type DoctorPayload,
  DAYS_OF_WEEK,
  type DayOfWeek,
} from '@/lib/clinic-api';
import {
  detectCrossClinicOverlaps,
  formatIsoDateShort,
  formatSlotRange,
  getDoctorCrossClinicOverlaps,
  summarizeUniqueSlotWindows,
} from '@/lib/schedule-utils';
import { cn } from '@/lib/utils';

import {
  ClinicDashboardView,
  type OpenQueueSlotRequest,
} from '@/components/clinic-dashboard-view';
import {
  ClinicQueueWorkspace,
  type QueueWorkspaceInitialSelection,
} from '@/components/clinic-queue-workspace';

import {
  AlertDialog,
  AlertDialogAction,
  AlertDialogCancel,
  AlertDialogContent,
  AlertDialogDescription,
  AlertDialogFooter,
  AlertDialogHeader,
  AlertDialogTitle,
} from '@/components/ui/alert-dialog';

import {
  DoctorInviteResultDialog,
  DoctorPortalStatusBadge,
  type DoctorInviteDialogData,
} from '@/components/doctor-invite-dialog';

import { DigiQFeedbackModal } from '@/components/digiq-feedback-modal';
import { PortalFeedbackSection } from '@/components/portal-feedback-section';
import { clinicFeedbackApi } from '@/lib/feedback-api';

const SPECIALIZATIONS = [
  'General Medicine',
  'Pediatrics',
  'Cardiology',
  'Dermatology',
  'Orthopedics',
  'Gynecology & Obstetrics',
  'ENT',
  'Ophthalmology',
  'Dentistry',
  'Neurology',
  'Psychiatry',
  'Physiotherapy',
  'Diabetology',
  'Pulmonology',
  'Gastroenterology',
];

interface DoctorFormState {
  salutation: string | null;
  fullName: string;
  specialization: string;
  qualification: string;
  registrationNumber: string;
  phone: string;
  email: string;
  experienceYears: string;
  consultationFee: string;
  avgConsultationMinutes: string;
  bio: string;
  branchId: string;
  status: 'active' | 'inactive';
  slots: EditableSlot[];
  mappedBranchIds: string[];
  branchSlots: Record<string, EditableSlot[]>;
}

const EMPTY_DOCTOR_FORM: DoctorFormState = {
  salutation: DEFAULT_DOCTOR_SALUTATION,
  fullName: '',
  specialization: '',
  qualification: '',
  registrationNumber: '',
  phone: '',
  email: '',
  experienceYears: '',
  consultationFee: '',
  avgConsultationMinutes: '15',
  bio: '',
  branchId: 'none',
  status: 'active',
  slots: [],
  mappedBranchIds: [],
  branchSlots: {},
};

interface BranchCredentialsFormState {
  loginId: string;
  password: string;
  loginEnabled: boolean;
  sendEmail: boolean;
  recipientEmail: string;
}

function generateStrongPassword(): string {
  const upper = 'ABCDEFGHJKLMNPQRSTUVWXYZ';
  const lower = 'abcdefghijkmnopqrstuvwxyz';
  const digits = '23456789';
  const symbols = '@#$!%*';
  const all = upper + lower + digits + symbols;
  const pick = (charset: string): string => {
    const buf = new Uint32Array(1);
    window.crypto.getRandomValues(buf);
    return charset[buf[0] % charset.length];
  };
  const chars = [pick(upper), pick(lower), pick(digits), pick(symbols)];
  for (let i = 0; i < 8; i++) {
    chars.push(pick(all));
  }
  const shuffleBuf = new Uint32Array(chars.length);
  window.crypto.getRandomValues(shuffleBuf);
  for (let i = chars.length - 1; i > 0; i--) {
    const j = shuffleBuf[i] % (i + 1);
    [chars[i], chars[j]] = [chars[j], chars[i]];
  }
  return chars.join('');
}

const GENERIC_BRANCH_WORDS = new Set([
  'CLINIC',
  'CLINICS',
  'HOSPITAL',
  'HOSPITALS',
  'BRANCH',
  'CENTER',
  'CENTRE',
  'HEALTH',
  'HEALTHCARE',
  'MEDICAL',
  'CARE',
  'POLYCLINIC',
  'MULTISPECIALITY',
  'MULTISPECIALTY',
  'THE',
  'AND',
  'OF',
]);

function extractAlnumWords(text: string): string[] {
  if (!text) return [];
  return (text.toUpperCase().match(/[A-Z0-9]+/g) || []).filter(Boolean);
}

function deriveCodeFromName(name: string, fallback = 'BRN'): string {
  const words = extractAlnumWords(name);
  if (words.length === 0) return fallback;
  const meaningful = words.filter((w) => !GENERIC_BRANCH_WORDS.has(w));
  const chosen = meaningful.length > 0 ? meaningful : words;
  if (chosen.length >= 2) {
    const initials = chosen
      .slice(0, 4)
      .map((w) => w[0])
      .join('');
    if (initials.length >= 3) return initials.slice(0, 4);
    return (chosen[0][0] + chosen[1].slice(0, 2)).slice(0, 4);
  }
  const single = chosen[0];
  if (single.length >= 3) return single.slice(0, 3);
  if (single.length === 2) return single;
  return (single + fallback).slice(0, 3);
}

function generateUniqueBranchCode(
  branchName: string,
  city: string,
  existingCodes: Set<string>,
): string {
  const branchWords = extractAlnumWords(branchName);
  const meaningfulBranch = branchWords.filter((w) => !GENERIC_BRANCH_WORDS.has(w));
  const chosenBranch = meaningfulBranch.length > 0 ? meaningfulBranch : branchWords;

  let branchPart = 'BRN';
  if (chosenBranch.length === 1) {
    const w = chosenBranch[0];
    if (w.length >= 3) branchPart = w.slice(0, 3);
    else if (w.length === 2) branchPart = w;
    else branchPart = (w + 'BRN').slice(0, 3);
  } else if (chosenBranch.length >= 2) {
    if (chosenBranch[0].length >= 3) branchPart = chosenBranch[0].slice(0, 3);
    else branchPart = (chosenBranch[0] + chosenBranch[1]).slice(0, 3);
  }

  const cityWords = extractAlnumWords(city);
  const cityPart = cityWords.length > 0 ? deriveCodeFromName(city, '') : '';

  let rawBase: string;
  if (cityPart && branchPart) {
    if (cityPart === branchPart && chosenBranch.length >= 2) {
      rawBase = `${cityPart}-${chosenBranch[1].slice(0, 3)}`;
    } else if (cityPart === branchPart) {
      rawBase = cityPart;
    } else {
      rawBase = `${cityPart}-${branchPart}`;
    }
  } else {
    rawBase = branchPart || cityPart || 'BRN';
  }

  const baseCode =
    rawBase
      .toUpperCase()
      .replace(/[^A-Z0-9_-]+/g, '-')
      .replace(/^-+|-+$/g, '')
      .slice(0, 64) || 'BRN';

  if (!existingCodes.has(baseCode)) return baseCode;

  let suffix = 2;
  while (true) {
    const suffixStr = `-${suffix}`;
    const candidate = `${baseCode.slice(0, 64 - suffixStr.length)}${suffixStr}`;
    if (!existingCodes.has(candidate)) return candidate;
    suffix += 1;
  }
}

function generateUniqueBranchTokenPrefix(
  branchName: string,
  existingPrefixes: Set<string>,
): string {
  const base = deriveCodeFromName(branchName, 'BRN');
  if (!existingPrefixes.has(base)) return base;

  let suffix = 2;
  while (true) {
    const suffixStr = String(suffix);
    const candidate = `${base.slice(0, 6 - suffixStr.length)}${suffixStr}`;
    if (!existingPrefixes.has(candidate)) return candidate;
    suffix += 1;
  }
}

function suggestLoginId(clinicSlug: string, branch: ClinicBranch): string {
  if (branch.loginId) return branch.loginId;
  if (branch.branchCode) return branch.branchCode.toUpperCase().replace(/[^A-Z0-9_-]/g, '-');
  const prefix = clinicSlug.split('-')[0].slice(0, 6).toUpperCase() || 'CLINIC';
  const suffix = branch.branchName
    .replace(/[^A-Za-z0-9]+/g, '-')
    .replace(/^-+|-+$/g, '')
    .slice(0, 8)
    .toUpperCase();
  return `${prefix}-${suffix || '01'}`;
}

interface BranchFormState {
  branchName: string;
  branchCode: string;
  tokenPrefix: string;
  phone: string;
  email: string;
  pincode: string;
  country: string;
  state: string;
  city: string;
  addressLine1: string;
  addressLine2: string;
  isPrimary: boolean;
  status: 'active' | 'inactive';
}

const EMPTY_BRANCH_FORM: BranchFormState = {
  branchName: '',
  branchCode: '',
  tokenPrefix: '',
  phone: '',
  email: '',
  pincode: '',
  country: 'India',
  state: DEFAULT_INDIA_STATE,
  city: DEFAULT_INDIA_CITY,
  addressLine1: '',
  addressLine2: '',
  isPrimary: false,
  status: 'active',
};

function normalizeBillingCycle(raw: string | null): PlanBillingCycle {
  if (raw === 'yearly' || raw === 'quarterly' || raw === 'monthly') {
    return raw;
  }
  return 'monthly';
}

function buildPlanSupportTicketPrefill(searchString: string): SupportTicketPrefill | null {
  if (!searchString) return null;
  const params = new URLSearchParams(searchString);
  const intent = params.get('intent');
  if (intent !== 'plan_switch' && intent !== 'plan_enquiry') return null;

  const planName = params.get('planName')?.trim();
  if (!planName) return null;

  const requestedPlanId = params.get('planId')?.trim() || null;
  const planCode = params.get('planCode')?.trim() || null;
  const billingCycle = normalizeBillingCycle(params.get('billingCycle'));
  const cycleLabel = billingCycleLabel(billingCycle);
  const currentPlanName = params.get('currentPlanName')?.trim() || null;
  const currentPlanCode = params.get('currentPlanCode')?.trim() || null;

  const planLabel = planCode ? `${planName} (${planCode})` : planName;
  const currentPlanLabel = currentPlanName
    ? currentPlanCode
      ? `${currentPlanName} (${currentPlanCode})`
      : currentPlanName
    : null;

  const isSwitch = intent === 'plan_switch';
  const subject = (
    isSwitch
      ? `Plan Switch Request: ${planLabel} (${cycleLabel})`
      : `Plan Enquiry: ${planLabel} (${cycleLabel})`
  ).slice(0, 200);

  const description = isSwitch
    ? [
        'Hello DigiQ Support,',
        '',
        `We would like to request a plan switch to the ${planLabel} plan (${cycleLabel} billing cycle).`,
        ...(currentPlanLabel ? [`Current plan: ${currentPlanLabel}.`] : []),
        '',
        'Please share the next steps, effective date, and billing details for switching our clinic to this plan.',
      ].join('\n')
    : [
        'Hello DigiQ Support,',
        '',
        `We would like to enquire about activating the ${planLabel} plan (${cycleLabel} billing cycle) for our clinic.`,
        '',
        'Please share the onboarding, pricing, and activation details for this plan.',
      ].join('\n');

  return {
    key: searchString,
    categoryKey: 'onboarding_billing',
    subject,
    description,
    requestedPlanId,
    requestedPlanName: `${planLabel} (${cycleLabel})`,
    planRequestType: isSwitch ? 'plan_switch' : 'plan_enquiry',
  };
}

export default function ClinicPortalPage() {
  const [location, setLocation] = useLocation();
  const searchString = useSearch();
  const [isAddDoctorRoute] = useRoute('/clinic-portal/doctors/new');
  const [isEditDoctorRoute, editDoctorParams] = useRoute('/clinic-portal/doctors/:doctorId/edit');
  const [isDoctorsListRoute] = useRoute('/clinic-portal/doctors');
  const [isTokensRoute] = useRoute('/clinic-portal/tokens');
  const [isPatientsRoute] = useRoute('/clinic-portal/patients');
  const [isReportsRoute] = useRoute('/clinic-portal/reports');
  const [isNotificationsRoute] = useRoute('/clinic-portal/notifications');
  const [isSupportRoute] = useRoute('/clinic-portal/support');
  const [isFeedbackRoute] = useRoute('/clinic-portal/feedback');
  const [isFrontDeskRoute] = useRoute('/clinic-portal/front-desk');
  const [isPlanTopupsLogsRoute] = useRoute('/clinic-portal/plan-topups/logs');
  const [isPlanTopupsRoute] = useRoute('/clinic-portal/plan-topups');
  const [isSettingsRoute] = useRoute('/clinic-portal/settings');
  const [isChangePasswordRoute] = useRoute('/clinic-portal/change-password');
  const editDoctorId = isEditDoctorRoute ? (editDoctorParams?.doctorId ?? null) : null;
  const isDoctorFormRoute = isAddDoctorRoute || isEditDoctorRoute;
  const isDoctorsSection = isDoctorsListRoute || isDoctorFormRoute;
  const isPlanTopupsSection = isPlanTopupsRoute || isPlanTopupsLogsRoute;
  const { toast } = useToast();

  const [me, setMe] = useState<ClinicMeResponse | null>(null);
  const [loadingMe, setLoadingMe] = useState(true);
  const [quotaMonth, setQuotaMonth] = useState<string>(() => {
    const now = new Date();
    return `${now.getFullYear()}-${String(now.getMonth() + 1).padStart(2, '0')}`;
  });
  const [quotaUsage, setQuotaUsage] = useState<ClinicQuotaUsageResponse | null>(null);
  const [loadingQuota, setLoadingQuota] = useState(false);
  const [topupDialogOpen, setTopupDialogOpen] = useState(false);
  const [topupDialogChannel, setTopupDialogChannel] = useState<'sms' | 'email'>('sms');
  const [topupDialogPackId, setTopupDialogPackId] = useState<string | null>(null);

  useEffect(() => {
    if (!me) return;
    if (me.quotaUsage && me.quotaUsage.usageMonth === quotaMonth && !quotaUsage) {
      setQuotaUsage(me.quotaUsage);
      return;
    }
    let cancelled = false;
    setLoadingQuota(true);
    clinicApi
      .getQuotaUsage(quotaMonth)
      .then((res) => {
        if (!cancelled) setQuotaUsage(res);
      })
      .catch(() => {
        // Keep existing snapshot if refresh fails
      })
      .finally(() => {
        if (!cancelled) setLoadingQuota(false);
      });
    return () => {
      cancelled = true;
    };
  }, [me, quotaMonth]);
  const [activeTab, setActiveTab] = useState(() => {
    if (location.includes('/clinic-portal/queue')) return 'queue';
    if (location.includes('/clinic-portal/rooms')) return 'rooms';
    if (location.includes('/clinic-portal/qr')) return 'qr';
    if (location.includes('/clinic-portal/branches')) return 'branches';
    return 'dashboard';
  });
  const [queueSelection, setQueueSelection] = useState<QueueWorkspaceInitialSelection | null>(null);

  const supportTicketPrefill = useMemo(
    () => (isSupportRoute ? buildPlanSupportTicketPrefill(searchString) : null),
    [isSupportRoute, searchString],
  );

  const handleConsumeSupportTicketPrefill = useCallback(() => {
    setLocation('/clinic-portal/support', { replace: true });
  }, [setLocation]);

  const handleEnquirePlan = useCallback(
    (context: PlanEnquiryContext) => {
      const params = new URLSearchParams();
      params.set('intent', context.isSwitch ? 'plan_switch' : 'plan_enquiry');
      if (context.planId) params.set('planId', context.planId);
      params.set('planName', context.planName);
      if (context.planCode) params.set('planCode', context.planCode);
      if (context.billingCycle) params.set('billingCycle', context.billingCycle);
      if (context.currentPlanName) params.set('currentPlanName', context.currentPlanName);
      if (context.currentPlanCode) params.set('currentPlanCode', context.currentPlanCode);
      setLocation(`/clinic-portal/support?${params.toString()}`);
    },
    [setLocation],
  );

  const handleOpenQueueSlot = useCallback(
    (selection: OpenQueueSlotRequest) => {
      setQueueSelection({
        branchId: selection.branchId,
        doctorId: selection.doctorId,
        date: selection.date,
        slotId: selection.slotId,
        selectionKey: Date.now(),
      });
      setActiveTab('queue');
    },
    [],
  );

  // Doctors state
  const [doctors, setDoctors] = useState<ClinicDoctor[]>([]);
  const [loadingDoctors, setLoadingDoctors] = useState(false);
  const [doctorSearch, setDoctorSearch] = useState('');
  const [doctorStatusFilter, setDoctorStatusFilter] = useState<string>('all');
  const [doctorSpecializationFilter, setDoctorSpecializationFilter] = useState<string>('all');
  const [doctorAvailabilityFilter, setDoctorAvailabilityFilter] = useState<string>('all');
  const [doctorDayFilter, setDoctorDayFilter] = useState<string>('all');
  const [doctorBranchFilter, setDoctorBranchFilter] = useState<string>('all');

  // Branches state
  const [branches, setBranches] = useState<ClinicBranch[]>([]);
  const [loadingBranches, setLoadingBranches] = useState(false);

  // OPD Rooms state
  const [rooms, setRooms] = useState<ClinicOpdRoom[]>([]);
  const [loadingRooms, setLoadingRooms] = useState(false);

  // Doctor full-page form state
  const [editingDoctor, setEditingDoctor] = useState<ClinicDoctor | null>(null);
  const [doctorForm, setDoctorForm] = useState<DoctorFormState>(EMPTY_DOCTOR_FORM);
  const [activeMappingBranchId, setActiveMappingBranchId] = useState<string>('');
  const [doctorFormError, setDoctorFormError] = useState<string | null>(null);
  const [savingDoctor, setSavingDoctor] = useState(false);
  const [overlapConfirmState, setOverlapConfirmState] = useState<{
    overlaps: CrossClinicScheduleOverlap[];
    mode: 'branch' | 'doctor';
    doctorPayload?: DoctorPayload;
    branchPayload?: DoctorBranchMappingPayload;
  } | null>(null);
  const [updatingDoctorStatusId, setUpdatingDoctorStatusId] = useState<string | null>(null);
  const [doctorPendingDeactivate, setDoctorPendingDeactivate] = useState<ClinicDoctor | null>(null);
  const [invitingDoctorId, setInvitingDoctorId] = useState<string | null>(null);
  const [inviteResultDialog, setInviteResultDialog] = useState<DoctorInviteDialogData | null>(null);
  const initializedFormKeyRef = useRef<string | null>(null);

  // Doctor Unavailability & Quick QR modal state
  const [unavailabilityDoctorId, setUnavailabilityDoctorId] = useState<string | null>(null);
  const [qrModalDoctorId, setQrModalDoctorId] = useState<string | null>(null);

  // Branch modal state
  const [branchDialogOpen, setBranchDialogOpen] = useState(false);
  const [editingBranch, setEditingBranch] = useState<ClinicBranch | null>(null);
  const [branchForm, setBranchForm] = useState<BranchFormState>(EMPTY_BRANCH_FORM);
  const [branchCodeManuallyEdited, setBranchCodeManuallyEdited] = useState(false);
  const [branchTokenPrefixManuallyEdited, setBranchTokenPrefixManuallyEdited] = useState(false);
  const [branchFormError, setBranchFormError] = useState<string | null>(null);
  const [savingBranch, setSavingBranch] = useState(false);
  const [deletingBranchId, setDeletingBranchId] = useState<string | null>(null);

  // Branch Credentials modal state
  const [credsBranch, setCredsBranch] = useState<ClinicBranch | null>(null);
  const [credsForm, setCredsForm] = useState<BranchCredentialsFormState>({
    loginId: '',
    password: '',
    loginEnabled: true,
    sendEmail: true,
    recipientEmail: '',
  });
  const [showCredsPassword, setShowCredsPassword] = useState(false);
  const [credsError, setCredsError] = useState<string | null>(null);
  const [savingCreds, setSavingCreds] = useState(false);
  const [copiedCreds, setCopiedCreds] = useState(false);

  // Branch pincode lookup state
  const [pincodeLoading, setPincodeLoading] = useState(false);
  const [pincodeError, setPincodeError] = useState<string | null>(null);
  const [countryOptions, setCountryOptions] = useState<string[]>(['India']);
  const lastLookedUpPincodeRef = useRef<string>('');

  const [signingOut, setSigningOut] = useState(false);
  const [dailyFeedbackOpen, setDailyFeedbackOpen] = useState(false);
  const [feedbackRefreshSignal, setFeedbackRefreshSignal] = useState(0);
  const checkedDailyPromptRef = useRef(false);

  const clinicUnreadQuery = useQuery({
    queryKey: ['notifications', 'clinic', 'unread-count'],
    queryFn: () => fetchUnreadCount('clinic'),
    enabled: Boolean(me),
    refetchInterval: 20_000,
    retry: false,
  });
  const clinicUnreadCount = clinicUnreadQuery.data?.unreadCount ?? 0;

  const clinicSupportUnreadQuery = useQuery({
    queryKey: ['support', 'clinic', 'unread-count'],
    queryFn: () => clinicSupportApi.getUnreadCount(),
    enabled: Boolean(me),
    refetchInterval: 20_000,
    retry: false,
  });
  const clinicSupportUnreadCount = clinicSupportUnreadQuery.data?.unreadCount ?? 0;

  const loadSession = useCallback(async () => {
    try {
      const res = await clinicApi.me();
      setMe(res);
      return res;
    } catch (err) {
      if (err instanceof ClinicApiError && err.status === 401) {
        setLocation('/clinic-login');
      }
      return null;
    } finally {
      setLoadingMe(false);
    }
  }, [setLocation]);

  const loadDoctors = useCallback(async () => {
    setLoadingDoctors(true);
    try {
      const res = await clinicApi.listDoctors();
      setDoctors(res.doctors);
    } catch (err) {
      toast({
        variant: 'destructive',
        title: 'Could not load doctors',
        description: err instanceof Error ? err.message : 'Please refresh the page.',
      });
    } finally {
      setLoadingDoctors(false);
    }
  }, [toast]);

  const loadBranches = useCallback(async () => {
    setLoadingBranches(true);
    try {
      const res = await clinicApi.listBranches();
      setBranches(res.branches);
    } catch (err) {
      toast({
        variant: 'destructive',
        title: 'Could not load branches',
        description: err instanceof Error ? err.message : 'Please refresh the page.',
      });
    } finally {
      setLoadingBranches(false);
    }
  }, [toast]);

  const loadRooms = useCallback(async () => {
    setLoadingRooms(true);
    try {
      const res = await clinicApi.listRooms();
      setRooms(res.rooms);
    } catch {
      // Non-fatal
    } finally {
      setLoadingRooms(false);
    }
  }, []);

  useEffect(() => {
    loadSession().then((session) => {
      if (session) {
        loadDoctors();
        loadBranches();
        loadRooms();
      }
    });
  }, [loadSession, loadDoctors, loadBranches, loadRooms]);

  // Check once-per-day clinic feedback prompt eligibility after session loads
  useEffect(() => {
    if (!me || checkedDailyPromptRef.current) return;
    checkedDailyPromptRef.current = true;
    let active = true;
    let timerId: number | null = null;
    clinicFeedbackApi
      .getPromptStatus()
      .then((res) => {
        if (active && res.shouldPrompt) {
          timerId = window.setTimeout(() => {
            if (active) setDailyFeedbackOpen(true);
          }, 800);
        }
      })
      .catch(() => {
        // Non-fatal
      });
    return () => {
      active = false;
      if (timerId) window.clearTimeout(timerId);
    };
  }, [me]);

  // Automatic Indian pincode lookup in branch dialog
  useEffect(() => {
    if (!branchDialogOpen) return;
    const cleanPin = branchForm.pincode.trim();
    if (cleanPin.length < 6) {
      setPincodeError(null);
      if (lastLookedUpPincodeRef.current && !editingBranch) {
        lastLookedUpPincodeRef.current = '';
        setCountryOptions(['India']);
      }
      return;
    }

    if (!/^[1-9][0-9]{5}$/.test(cleanPin)) {
      setPincodeError('Please enter a valid 6-digit Indian pincode.');
      return;
    }

    if (lastLookedUpPincodeRef.current === cleanPin) return;

    let cancelled = false;
    setPincodeLoading(true);
    setPincodeError(null);

    clinicApi
      .lookupPincode(cleanPin)
      .then((data) => {
        if (cancelled) return;
        lastLookedUpPincodeRef.current = cleanPin;
        const nextCountry = data.country?.trim() || 'India';
        setCountryOptions(data.countries?.length ? data.countries : [nextCountry]);
        setBranchForm((prev) => {
          const matchedState = resolveIndiaState(data.state) ?? data.state?.trim() ?? prev.state;
          const matchedCity =
            resolveIndiaCity(matchedState, data.city, data.cities) ??
            data.city?.trim() ??
            (matchedState !== prev.state ? getDefaultCityForIndiaState(matchedState) : prev.city);
          return {
            ...prev,
            country: nextCountry,
            state: matchedState,
            city: matchedCity,
          };
        });
      })
      .catch((err) => {
        if (cancelled) return;
        setPincodeError(
          err instanceof Error ? err.message : 'Could not find address for this pincode.',
        );
      })
      .finally(() => {
        if (!cancelled) setPincodeLoading(false);
      });

    return () => {
      cancelled = true;
    };
  }, [branchForm.pincode, branchDialogOpen, editingBranch]);

  // Live auto-generation of Branch Code and Branch Token Short Code in Add Branch mode
  useEffect(() => {
    if (!branchDialogOpen || editingBranch) return;
    if (branchCodeManuallyEdited && branchTokenPrefixManuallyEdited) return;

    const existingCodes = new Set(
      branches
        .map((b) => (b.branchCode || '').trim().toUpperCase())
        .filter(Boolean),
    );
    const existingPrefixes = new Set(
      branches
        .map((b) => (b.tokenPrefix || b.effectiveTokenPrefix || '').trim().toUpperCase())
        .filter(Boolean),
    );

    const hasBranchName = extractAlnumWords(branchForm.branchName).length > 0;
    const nextBranchCode = hasBranchName
      ? generateUniqueBranchCode(branchForm.branchName, branchForm.city, existingCodes)
      : '';
    const nextTokenPrefix = hasBranchName
      ? generateUniqueBranchTokenPrefix(branchForm.branchName, existingPrefixes)
      : '';

    setBranchForm((prev) => {
      const updatedCode = branchCodeManuallyEdited ? prev.branchCode : nextBranchCode;
      const updatedPrefix = branchTokenPrefixManuallyEdited ? prev.tokenPrefix : nextTokenPrefix;
      if (updatedCode === prev.branchCode && updatedPrefix === prev.tokenPrefix) {
        return prev;
      }
      return {
        ...prev,
        branchCode: updatedCode,
        tokenPrefix: updatedPrefix,
      };
    });
  }, [
    branchDialogOpen,
    editingBranch,
    branchForm.branchName,
    branchForm.city,
    branchCodeManuallyEdited,
    branchTokenPrefixManuallyEdited,
    branches,
  ]);

  const availableSpecializations = useMemo(() => {
    const unique = new Set<string>();
    for (const doc of doctors) {
      const spec = (doc.specialization || '').trim();
      if (spec) unique.add(spec);
    }
    return Array.from(unique).sort((a, b) => a.localeCompare(b));
  }, [doctors]);

  const hasActiveDoctorFilters =
    doctorSearch.trim().length > 0 ||
    doctorStatusFilter !== 'all' ||
    doctorSpecializationFilter !== 'all' ||
    doctorAvailabilityFilter !== 'all' ||
    doctorDayFilter !== 'all' ||
    doctorBranchFilter !== 'all';

  function clearDoctorFilters() {
    setDoctorSearch('');
    setDoctorStatusFilter('all');
    setDoctorSpecializationFilter('all');
    setDoctorAvailabilityFilter('all');
    setDoctorDayFilter('all');
    setDoctorBranchFilter('all');
  }

  const filteredDoctors = useMemo(() => {
    const q = doctorSearch.trim().toLowerCase();
    return doctors.filter((doc) => {
      if (doctorStatusFilter !== 'all' && doc.status !== doctorStatusFilter) return false;
      if (
        doctorSpecializationFilter !== 'all' &&
        (doc.specialization || '').trim() !== doctorSpecializationFilter
      ) {
        return false;
      }

      const selectedBranchMapping =
        doctorBranchFilter !== 'all' && doctorBranchFilter !== 'unassigned'
          ? (doc.branchMappings || []).find((m) => m.branchId === doctorBranchFilter)
          : undefined;

      if (doctorBranchFilter !== 'all') {
        const mappedIds = (doc.branchMappings || []).map((m) => m.branchId);
        if (doctorBranchFilter === 'unassigned') {
          if (mappedIds.length > 0 || doc.branchId !== null) return false;
        } else {
          const matchesMapping = mappedIds.includes(doctorBranchFilter);
          const matchesPrimary = doc.branchId === doctorBranchFilter;
          if (!matchesMapping && !matchesPrimary) return false;
        }
      }

      if (doctorAvailabilityFilter !== 'all') {
        const availabilityStatus =
          selectedBranchMapping?.todayAvailability?.status ?? doc.todayAvailability?.status;
        if (availabilityStatus !== doctorAvailabilityFilter) return false;
      }

      if (doctorDayFilter !== 'all') {
        const day = doctorDayFilter as DayOfWeek;
        const worksOnDay = selectedBranchMapping
          ? (selectedBranchMapping.clinicDays || []).includes(day) ||
            (selectedBranchMapping.slots || []).some((s) => s.dayOfWeek === day)
          : (doc.clinicDays || []).includes(day) ||
            (doc.slots || []).some((s) => s.dayOfWeek === day) ||
            (doc.branchMappings || []).some(
              (m) =>
                (m.clinicDays || []).includes(day) ||
                (m.slots || []).some((s) => s.dayOfWeek === day),
            );
        if (!worksOnDay) return false;
      }

      if (!q) return true;
      const mappedNames = (doc.branchMappings || [])
        .map((m) => m.branchName.toLowerCase())
        .join(' ');
      return (
        doc.fullName.toLowerCase().includes(q) ||
        formatDoctorName(doc).toLowerCase().includes(q) ||
        doc.specialization.toLowerCase().includes(q) ||
        (doc.qualification || '').toLowerCase().includes(q) ||
        (doc.registrationNumber || '').toLowerCase().includes(q) ||
        (doc.branchName || '').toLowerCase().includes(q) ||
        mappedNames.includes(q)
      );
    });
  }, [
    doctors,
    doctorSearch,
    doctorStatusFilter,
    doctorSpecializationFilter,
    doctorAvailabilityFilter,
    doctorDayFilter,
    doctorBranchFilter,
  ]);

  const activeDoctorCount = useMemo(
    () => doctors.filter((d) => d.status === 'active').length,
    [doctors],
  );
  const activeBranchCount = useMemo(
    () => branches.filter((b) => b.status === 'active').length,
    [branches],
  );

  const unavailabilityDoctor = useMemo(
    () => doctors.find((d) => d.id === unavailabilityDoctorId) ?? null,
    [doctors, unavailabilityDoctorId],
  );

  const qrModalDoctor = useMemo(
    () => doctors.find((d) => d.id === qrModalDoctorId) ?? null,
    [doctors, qrModalDoctorId],
  );

  function handleDoctorUpdated(updated: ClinicDoctor) {
    setDoctors((prev) => prev.map((d) => (d.id === updated.id ? updated : d)));
  }

  const populateFormForAdd = useCallback(() => {
    setEditingDoctor(null);
    const defaultBranchId =
      me?.clinic.clinicType === 'group' && branches.length > 0
        ? (branches.find((b) => b.isPrimary)?.id ?? branches[0].id)
        : 'none';
    const initialMappedIds =
      me?.clinic.clinicType === 'group' && defaultBranchId !== 'none' ? [defaultBranchId] : [];
    const initialBranchSlots: Record<string, EditableSlot[]> = {};
    for (const bid of initialMappedIds) {
      initialBranchSlots[bid] = [];
    }
    setActiveMappingBranchId(initialMappedIds[0] || '');
    setDoctorForm({
      ...EMPTY_DOCTOR_FORM,
      branchId: defaultBranchId,
      slots: [],
      mappedBranchIds: initialMappedIds,
      branchSlots: initialBranchSlots,
    });
    setDoctorFormError(null);
  }, [me, branches]);

  const populateFormForEdit = useCallback((doc: ClinicDoctor) => {
    setEditingDoctor(doc);
    const editableSlots: EditableSlot[] =
      doc.slots && doc.slots.length > 0
        ? doc.slots.map((s) => ({
            clientKey: s.id,
            id: s.id,
            dayOfWeek: s.dayOfWeek,
            startTime: s.startTime,
            endTime: s.endTime,
            label: null,
            roomId: s.roomId ?? null,
            onlineBookingEnabled: s.onlineBookingEnabled !== false,
          }))
        : (doc.clinicDays || []).map((day, idx) => ({
            clientKey: `legacy-${day}-${idx}`,
            dayOfWeek: day,
            startTime: doc.clinicStartTime || '09:00',
            endTime: doc.clinicEndTime || '17:00',
            label: null,
            roomId: null,
            onlineBookingEnabled: true,
          }));

    const mappedBranchIds: string[] = [];
    const branchSlots: Record<string, EditableSlot[]> = {};
    if (doc.branchMappings && doc.branchMappings.length > 0) {
      for (const m of doc.branchMappings) {
        mappedBranchIds.push(m.branchId);
        branchSlots[m.branchId] = (m.slots || []).map((s) => ({
          clientKey: s.id,
          id: s.id,
          dayOfWeek: s.dayOfWeek,
          startTime: s.startTime,
          endTime: s.endTime,
          label: null,
          roomId: s.roomId ?? null,
          onlineBookingEnabled: s.onlineBookingEnabled !== false,
        }));
      }
    } else if (doc.branchId) {
      mappedBranchIds.push(doc.branchId);
      branchSlots[doc.branchId] = editableSlots;
    }

    setActiveMappingBranchId(mappedBranchIds[0] || '');
    setDoctorForm({
      salutation: doc.salutation ?? null,
      fullName: doc.fullName,
      specialization: doc.specialization,
      qualification: doc.qualification || '',
      registrationNumber: doc.registrationNumber || '',
      phone: doc.phone || '',
      email: doc.email || '',
      experienceYears: doc.experienceYears != null ? String(doc.experienceYears) : '',
      consultationFee: doc.consultationFee != null ? String(doc.consultationFee) : '',
      avgConsultationMinutes:
        doc.avgConsultationMinutes != null ? String(doc.avgConsultationMinutes) : '15',
      bio: doc.bio || '',
      branchId: doc.branchId || 'none',
      status: doc.status,
      slots: editableSlots,
      mappedBranchIds,
      branchSlots,
    });
    setDoctorFormError(null);
  }, []);

  useEffect(() => {
    if (!isDoctorFormRoute) {
      initializedFormKeyRef.current = null;
      setDoctorFormError(null);
      return;
    }
    if (!me) return;

    if (isAddDoctorRoute) {
      if (me.sessionScope === 'branch' && Boolean(me.branch)) {
        setLocation('/clinic-portal/doctors');
        return;
      }
      if (me.clinic.clinicType === 'group' && loadingBranches) return;
      if (initializedFormKeyRef.current === 'new') return;
      populateFormForAdd();
      initializedFormKeyRef.current = 'new';
      return;
    }

    if (isEditDoctorRoute && editDoctorId) {
      if (loadingDoctors) return;
      const doc = doctors.find((d) => d.id === editDoctorId);
      if (!doc) {
        setEditingDoctor(null);
        return;
      }
      const key = `edit:${doc.id}`;
      if (initializedFormKeyRef.current === key) return;
      populateFormForEdit(doc);
      initializedFormKeyRef.current = key;
    }
  }, [
    isDoctorFormRoute,
    isAddDoctorRoute,
    isEditDoctorRoute,
    editDoctorId,
    me,
    doctors,
    loadingDoctors,
    loadingBranches,
    populateFormForAdd,
    populateFormForEdit,
    setLocation,
  ]);

  function handleJumpToDoctors() {
    setLocation('/clinic-portal/doctors');
  }

  function openAddDoctor() {
    const trial = me?.clinic?.trial;
    if (trial?.isFreeTrial && doctors.length >= (trial.maxDoctors ?? 1)) {
      toast({
        variant: 'destructive',
        title: 'Free Trial Limit Reached',
        description:
          trial.limitMessage ||
          'Free trial does not allow more than 1 branch and 1 doctor. Please enroll in a plan to add more branches or doctors.',
      });
      return;
    }
    initializedFormKeyRef.current = null;
    setLocation('/clinic-portal/doctors/new');
  }

  function openEditDoctor(doc: ClinicDoctor) {
    initializedFormKeyRef.current = null;
    setLocation(`/clinic-portal/doctors/${encodeURIComponent(doc.id)}/edit`);
  }

  function toggleDoctorBranchMapping(branchId: string) {
    setDoctorForm((prev) => {
      const exists = prev.mappedBranchIds.includes(branchId);
      if (exists) {
        const nextIds = prev.mappedBranchIds.filter((id) => id !== branchId);
        const nextBranchSlots = { ...prev.branchSlots };
        delete nextBranchSlots[branchId];
        if (activeMappingBranchId === branchId) {
          setActiveMappingBranchId(nextIds[0] || '');
        }
        return {
          ...prev,
          mappedBranchIds: nextIds,
          branchSlots: nextBranchSlots,
        };
      }
      const nextIds = [...prev.mappedBranchIds, branchId];
      const nextBranchSlots = {
        ...prev.branchSlots,
        [branchId]: prev.branchSlots[branchId] || [],
      };
      setActiveMappingBranchId(branchId);
      return {
        ...prev,
        mappedBranchIds: nextIds,
        branchSlots: nextBranchSlots,
      };
    });
  }

  const liveFormCrossClinicOverlaps = useMemo(() => {
    if (
      !(
        me?.clinic.clinicType === 'group' &&
        me?.sessionScope !== 'branch' &&
        branches.length > 0 &&
        doctorForm.mappedBranchIds.length >= 2
      )
    ) {
      return [];
    }
    return detectCrossClinicOverlaps(
      doctorForm.mappedBranchIds.map((bid) => ({
        branchId: bid,
        branchName: branches.find((b) => b.id === bid)?.branchName || 'Clinic',
        status: 'active' as const,
        slots: doctorForm.branchSlots[bid] || [],
      })),
    );
  }, [me, branches, doctorForm.mappedBranchIds, doctorForm.branchSlots]);

  const overlappingBranchIdsInForm = useMemo(() => {
    const ids = new Set<string>();
    for (const o of liveFormCrossClinicOverlaps) {
      ids.add(o.clinicA.branchId);
      ids.add(o.clinicB.branchId);
    }
    return ids;
  }, [liveFormCrossClinicOverlaps]);

  async function submitBranchSchedule(
    branchPayload: DoctorBranchMappingPayload,
    confirmOverlaps: boolean,
  ) {
    if (!editingDoctor || !me?.branch) return;
    setSavingDoctor(true);
    setDoctorFormError(null);
    try {
      await clinicApi.upsertDoctorBranchMapping(editingDoctor.id, me.branch.id, {
        ...branchPayload,
        confirmOverlaps,
      });
      setOverlapConfirmState(null);
      toast({
        title: 'Clinic schedule updated',
        description: `${editingDoctor.fullName}'s slots at ${me.branch.branchName} have been updated.`,
      });
      await loadDoctors();
      setLocation('/clinic-portal/doctors');
    } catch (err) {
      if (
        !confirmOverlaps &&
        err instanceof ClinicApiError &&
        err.code === 'CROSS_CLINIC_SCHEDULE_OVERLAP' &&
        Array.isArray(err.data?.overlaps) &&
        err.data.overlaps.length > 0
      ) {
        setOverlapConfirmState({
          overlaps: err.data.overlaps as CrossClinicScheduleOverlap[],
          mode: 'branch',
          branchPayload,
        });
        return;
      }
      setOverlapConfirmState(null);
      setDoctorFormError(
        err instanceof Error ? err.message : 'Could not save clinic schedule.',
      );
    } finally {
      setSavingDoctor(false);
    }
  }

  async function submitDoctorPayload(payload: DoctorPayload, confirmOverlaps: boolean) {
    setSavingDoctor(true);
    setDoctorFormError(null);
    try {
      const finalPayload: DoctorPayload = { ...payload, confirmOverlaps };
      if (editingDoctor) {
        await clinicApi.updateDoctor(editingDoctor.id, finalPayload);
        toast({
          title: 'Doctor updated',
          description: `${payload.fullName} has been updated.`,
        });
      } else {
        await clinicApi.createDoctor(finalPayload);
        toast({
          title: 'Doctor added',
          description: `${payload.fullName} is now listed under your clinic.`,
        });
      }
      setOverlapConfirmState(null);
      await Promise.all([loadDoctors(), loadBranches()]);
      setLocation('/clinic-portal/doctors');
    } catch (err) {
      if (
        !confirmOverlaps &&
        err instanceof ClinicApiError &&
        err.code === 'CROSS_CLINIC_SCHEDULE_OVERLAP' &&
        Array.isArray(err.data?.overlaps) &&
        err.data.overlaps.length > 0
      ) {
        setOverlapConfirmState({
          overlaps: err.data.overlaps as CrossClinicScheduleOverlap[],
          mode: 'doctor',
          doctorPayload: payload,
        });
        return;
      }
      setOverlapConfirmState(null);
      setDoctorFormError(
        err instanceof Error ? err.message : 'Could not save doctor details.',
      );
    } finally {
      setSavingDoctor(false);
    }
  }

  async function handleSaveDoctor(e: FormEvent) {
    e.preventDefault();
    setDoctorFormError(null);

    const inBranchSession = me?.sessionScope === 'branch' && Boolean(me?.branch);
    const inGroupMappingMode =
      !inBranchSession && me?.clinic.clinicType === 'group' && branches.length > 0;

    if (inBranchSession && editingDoctor && me?.branch) {
      for (const slot of doctorForm.slots) {
        if (!slot.startTime || !slot.endTime || slot.endTime <= slot.startTime) {
          setDoctorFormError(
            `End time must be later than start time for ${slot.dayOfWeek} (${slot.startTime || '--'} - ${slot.endTime || '--'}).`,
          );
          return;
        }
      }
      const branchPayload: DoctorBranchMappingPayload = {
        branchId: me.branch.id,
        status: 'active',
        slots: doctorForm.slots.map((s) => ({
          id: s.id || null,
          dayOfWeek: s.dayOfWeek,
          startTime: s.startTime,
          endTime: s.endTime,
          label: null,
          roomId: s.roomId || null,
          onlineBookingEnabled: s.onlineBookingEnabled !== false,
        })),
      };
      await submitBranchSchedule(branchPayload, false);
      return;
    }

    if (doctorForm.fullName.trim().length < 2) {
      setDoctorFormError('Doctor full name is required (at least 2 characters).');
      return;
    }
    if (doctorForm.specialization.trim().length < 2) {
      setDoctorFormError('Specialization is required.');
      return;
    }

    let branchMappingsPayload: DoctorBranchMappingPayload[] | null = null;
    if (inGroupMappingMode) {
      branchMappingsPayload = [];
      for (const bid of doctorForm.mappedBranchIds) {
        const bSlots = doctorForm.branchSlots[bid] || [];
        const bName = branches.find((b) => b.id === bid)?.branchName || 'selected clinic';
        for (const slot of bSlots) {
          if (!slot.startTime || !slot.endTime || slot.endTime <= slot.startTime) {
            setDoctorFormError(
              `End time must be later than start time for ${bName} on ${slot.dayOfWeek}.`,
            );
            return;
          }
        }
        branchMappingsPayload.push({
          branchId: bid,
          status: 'active',
          slots: bSlots.map((s) => ({
            id: s.id || null,
            dayOfWeek: s.dayOfWeek,
            startTime: s.startTime,
            endTime: s.endTime,
            label: null,
            roomId: s.roomId || null,
            onlineBookingEnabled: s.onlineBookingEnabled !== false,
          })),
        });
      }
    } else {
      for (const slot of doctorForm.slots) {
        if (!slot.startTime || !slot.endTime || slot.endTime <= slot.startTime) {
          setDoctorFormError(
            `End time must be later than start time for ${slot.dayOfWeek} (${slot.startTime || '--'} - ${slot.endTime || '--'}).`,
          );
          return;
        }
      }
    }

    const payload: DoctorPayload = {
      salutation: doctorForm.salutation,
      fullName: doctorForm.fullName.trim(),
      specialization: doctorForm.specialization.trim(),
      qualification: doctorForm.qualification.trim() || null,
      registrationNumber: doctorForm.registrationNumber.trim() || null,
      phone: doctorForm.phone.trim() || null,
      email: doctorForm.email.trim() || null,
      experienceYears: doctorForm.experienceYears.trim()
        ? Number(doctorForm.experienceYears)
        : null,
      consultationFee: doctorForm.consultationFee.trim()
        ? Number(doctorForm.consultationFee)
        : null,
      avgConsultationMinutes: doctorForm.avgConsultationMinutes.trim()
        ? Number(doctorForm.avgConsultationMinutes)
        : 15,
      bio: doctorForm.bio.trim() || null,
      branchId: inGroupMappingMode
        ? (doctorForm.mappedBranchIds[0] ?? null)
        : doctorForm.branchId !== 'none'
          ? doctorForm.branchId
          : null,
      status: doctorForm.status,
      slots: inGroupMappingMode
        ? null
        : doctorForm.slots.map((s) => ({
            id: s.id || null,
            dayOfWeek: s.dayOfWeek,
            startTime: s.startTime,
            endTime: s.endTime,
            label: null,
            roomId: s.roomId || null,
            onlineBookingEnabled: s.onlineBookingEnabled !== false,
          })),
      branchMappings: branchMappingsPayload,
    };

    if (inGroupMappingMode && liveFormCrossClinicOverlaps.length > 0) {
      setOverlapConfirmState({
        overlaps: liveFormCrossClinicOverlaps,
        mode: 'doctor',
        doctorPayload: payload,
      });
      return;
    }

    await submitDoctorPayload(payload, false);
  }

  async function handleUpdateDoctorStatus(
    doc: ClinicDoctor,
    nextStatus: 'active' | 'inactive',
  ) {
    setUpdatingDoctorStatusId(doc.id);
    try {
      const res = await clinicApi.updateDoctorStatus(doc.id, nextStatus);
      setDoctors((prev) =>
        prev.map((item) => (item.id === res.doctor.id ? res.doctor : item)),
      );
      setMe((prev) => {
        if (!prev) return prev;
        const delta =
          doc.status === nextStatus ? 0 : nextStatus === 'active' ? 1 : -1;
        return {
          ...prev,
          stats: {
            ...prev.stats,
            activeDoctorCount: Math.max(0, prev.stats.activeDoctorCount + delta),
          },
        };
      });
      toast({
        title: nextStatus === 'inactive' ? 'Doctor marked inactive' : 'Doctor marked active',
        description:
          nextStatus === 'inactive'
            ? `${formatDoctorName(doc)} is now inactive. Their historical schedules and booking records remain preserved.`
            : `${formatDoctorName(doc)} is now active and available for scheduling.`,
      });
    } catch (err) {
      toast({
        variant: 'destructive',
        title:
          nextStatus === 'inactive'
            ? 'Could not mark doctor inactive'
            : 'Could not mark doctor active',
        description: err instanceof Error ? err.message : 'Please try again.',
      });
    } finally {
      setUpdatingDoctorStatusId(null);
      setDoctorPendingDeactivate((prev) => (prev?.id === doc.id ? null : prev));
    }
  }

  function openAddBranch() {
    const trial = me?.clinic?.trial;
    if (trial?.isFreeTrial && branches.length >= (trial.maxBranches ?? 1)) {
      toast({
        variant: 'destructive',
        title: 'Free Trial Limit Reached',
        description:
          trial.limitMessage ||
          'Free trial does not allow more than 1 branch and 1 doctor. Please enroll in a plan to add more branches or doctors.',
      });
      return;
    }
    setEditingBranch(null);
    setBranchCodeManuallyEdited(false);
    setBranchTokenPrefixManuallyEdited(false);
    lastLookedUpPincodeRef.current = '';
    setCountryOptions(['India']);
    setPincodeError(null);
    setBranchForm({
      ...EMPTY_BRANCH_FORM,
      isPrimary: branches.length === 0,
    });
    setBranchFormError(null);
    setBranchDialogOpen(true);
  }

  function openEditBranch(branch: ClinicBranch) {
    setEditingBranch(branch);
    setBranchCodeManuallyEdited(true);
    setBranchTokenPrefixManuallyEdited(true);
    lastLookedUpPincodeRef.current = branch.pincode;
    setCountryOptions([branch.country || 'India']);
    setPincodeError(null);
    setBranchForm({
      branchName: branch.branchName,
      branchCode: branch.branchCode || '',
      tokenPrefix: branch.tokenPrefix || '',
      phone: branch.phone || '',
      email: branch.email || '',
      pincode: branch.pincode,
      country: branch.country || 'India',
      state: branch.state,
      city: branch.city,
      addressLine1: branch.addressLine1,
      addressLine2: branch.addressLine2 || '',
      isPrimary: branch.isPrimary,
      status: branch.status,
    });
    setBranchFormError(null);
    setBranchDialogOpen(true);
  }

  async function handleSaveBranch(e: FormEvent) {
    e.preventDefault();
    setBranchFormError(null);
    if (branchForm.branchName.trim().length < 2) {
      setBranchFormError('Branch name is required.');
      return;
    }
    const rawBranchCode = branchForm.branchCode.trim();
    if (rawBranchCode) {
      const cleanedBranchCode = rawBranchCode
        .toUpperCase()
        .replace(/[^A-Z0-9_-]+/g, '-')
        .replace(/^-+|-+$/g, '');
      if (cleanedBranchCode.length < 2) {
        setBranchFormError('Branch code must contain at least 2 letters or numbers.');
        return;
      }
    }
    const rawTokenPrefix = branchForm.tokenPrefix.trim().toUpperCase();
    if (rawTokenPrefix && !/^[A-Z0-9]{2,6}$/.test(rawTokenPrefix)) {
      setBranchFormError('Branch token short code must be 2 to 6 uppercase letters or numbers.');
      return;
    }
    if (!/^[1-9][0-9]{5}$/.test(branchForm.pincode.trim())) {
      setBranchFormError('Please enter a valid 6-digit Indian pincode.');
      return;
    }
    if (!branchForm.country.trim() || !branchForm.state.trim() || !branchForm.city.trim()) {
      setBranchFormError('Country, State, and City are required.');
      return;
    }
    if (!branchForm.addressLine1.trim()) {
      setBranchFormError('Address Line 1 is required.');
      return;
    }

    const payload: BranchPayload = {
      branchName: branchForm.branchName.trim(),
      branchCode: rawBranchCode ? rawBranchCode.toUpperCase() : null,
      tokenPrefix: rawTokenPrefix || null,
      phone: branchForm.phone.trim() || null,
      email: branchForm.email.trim() || null,
      pincode: branchForm.pincode.trim(),
      country: branchForm.country.trim(),
      state: branchForm.state.trim(),
      city: branchForm.city.trim(),
      addressLine1: branchForm.addressLine1.trim(),
      addressLine2: branchForm.addressLine2.trim() || null,
      isPrimary: branchForm.isPrimary,
      status: branchForm.status,
    };

    setSavingBranch(true);
    try {
      if (editingBranch) {
        await clinicApi.updateBranch(editingBranch.id, payload);
        toast({
          title: 'Branch updated',
          description: `${payload.branchName} has been updated.`,
        });
      } else {
        await clinicApi.createBranch(payload);
        toast({
          title: 'Branch added',
          description: `${payload.branchName} (${payload.city}) is now active.`,
        });
      }
      setBranchDialogOpen(false);
      await Promise.all([loadBranches(), loadDoctors()]);
    } catch (err) {
      setBranchFormError(
        err instanceof Error ? err.message : 'Could not save branch details.',
      );
    } finally {
      setSavingBranch(false);
    }
  }

  async function handleDeleteBranch(branch: ClinicBranch) {
    setDeletingBranchId(branch.id);
    try {
      await clinicApi.deleteBranch(branch.id);
      toast({
        title: 'Branch removed',
        description: `${branch.branchName} has been removed.`,
      });
      await Promise.all([loadBranches(), loadDoctors()]);
    } catch (err) {
      toast({
        variant: 'destructive',
        title: 'Could not remove branch',
        description: err instanceof Error ? err.message : 'Please try again.',
      });
    } finally {
      setDeletingBranchId(null);
    }
  }

  async function handleSetPrimaryBranch(branch: ClinicBranch) {
    try {
      await clinicApi.updateBranch(branch.id, {
        branchName: branch.branchName,
        branchCode: branch.branchCode,
        phone: branch.phone,
        email: branch.email,
        pincode: branch.pincode,
        country: branch.country,
        state: branch.state,
        city: branch.city,
        addressLine1: branch.addressLine1,
        addressLine2: branch.addressLine2,
        isPrimary: true,
        status: branch.status,
      });
      toast({
        title: 'Primary branch updated',
        description: `${branch.branchName} is now your primary branch.`,
      });
      await loadBranches();
    } catch (err) {
      toast({
        variant: 'destructive',
        title: 'Could not update primary branch',
        description: err instanceof Error ? err.message : 'Please try again.',
      });
    }
  }

  function openBranchCredentials(branch: ClinicBranch) {
    setCredsBranch(branch);
    setCredsForm({
      loginId: suggestLoginId(me?.clinic.slug || 'clinic', branch),
      password: branch.hasPassword ? '' : generateStrongPassword(),
      loginEnabled: branch.hasPassword ? branch.loginEnabled : true,
      sendEmail: Boolean(branch.email || me?.clinic.email),
      recipientEmail: branch.email || me?.clinic.email || '',
    });
    setShowCredsPassword(true);
    setCredsError(null);
    setCopiedCreds(false);
  }

  async function handleSaveBranchCredentials(e: FormEvent) {
    e.preventDefault();
    if (!credsBranch) return;
    setCredsError(null);

    const cleanLoginId = credsForm.loginId.trim().toUpperCase();
    if (cleanLoginId.length < 3) {
      setCredsError('Clinic ID must be at least 3 characters (letters, numbers, -, _).');
      return;
    }
    if (!credsBranch.hasPassword && credsForm.password.trim().length < 8) {
      setCredsError('Please set a predefined password of at least 8 characters.');
      return;
    }
    if (credsForm.password.trim() && credsForm.password.trim().length < 8) {
      setCredsError('Password must be at least 8 characters.');
      return;
    }
    if (credsForm.sendEmail && !credsForm.recipientEmail.trim()) {
      setCredsError('Enter a recipient email address to send login credentials.');
      return;
    }
    if (credsForm.sendEmail && !credsForm.password.trim()) {
      setCredsError('Enter a new predefined password when emailing credentials.');
      return;
    }

    setSavingCreds(true);
    try {
      const res = await clinicApi.configureBranchCredentials(credsBranch.id, {
        loginId: cleanLoginId,
        password: credsForm.password.trim() || null,
        loginEnabled: credsForm.loginEnabled,
        sendEmail: credsForm.sendEmail,
        recipientEmail: credsForm.sendEmail ? credsForm.recipientEmail.trim() : null,
      });
      await loadBranches();
      if (credsForm.sendEmail) {
        if (res.emailSent) {
          toast({
            title: 'Credentials saved & emailed',
            description: `Login credentials for ${credsBranch.branchName} (${cleanLoginId}) were emailed to ${res.recipientEmail}.`,
          });
        } else {
          toast({
            variant: 'destructive',
            title: 'Credentials saved, email failed',
            description:
              res.emailError ||
              'Login credentials were saved, but the email could not be delivered. Check SMTP settings.',
          });
        }
      } else {
        toast({
          title: 'Clinic login saved',
          description: `${credsBranch.branchName} can now sign in with Clinic ID ${cleanLoginId}.`,
        });
      }
      setCredsBranch(null);
    } catch (err) {
      setCredsError(
        err instanceof Error ? err.message : 'Could not save clinic login credentials.',
      );
    } finally {
      setSavingCreds(false);
    }
  }

  async function handleCopyCredentials() {
    if (!credsBranch) return;
    const loginUrl = `${window.location.origin}${import.meta.env.BASE_URL}clinic-login`;
    const lines = [
      `Clinic: ${credsBranch.branchName}`,
      `Login URL: ${loginUrl}`,
      `Clinic ID: ${credsForm.loginId.trim().toUpperCase()}`,
      ...(credsForm.password.trim() ? [`Password: ${credsForm.password.trim()}`] : []),
    ];
    try {
      await navigator.clipboard.writeText(lines.join('\n'));
      setCopiedCreds(true);
      setTimeout(() => setCopiedCreds(false), 2000);
    } catch {
      // ignore clipboard errors
    }
  }

  async function handleInviteDoctor(doc: ClinicDoctor) {
    setInvitingDoctorId(doc.id);
    try {
      const res = await clinicApi.inviteDoctor(doc.id);
      setDoctors((prev) => prev.map((d) => (d.id === doc.id ? res.doctor : d)));
      setInviteResultDialog({
        doctorName: formatDoctorName(res.doctor),
        phone: res.phone,
        portalLinkStatus: res.portalLinkStatus,
        accountExists: res.accountExists,
        alreadyAccepted: res.alreadyAccepted,
        setupUrl: res.setupUrl,
        loginUrl: res.loginUrl,
        message: res.message,
        delivery: res.delivery,
      });
    } catch (err) {
      toast({
        title: 'Could not send invite',
        description: err instanceof ClinicApiError ? err.message : 'Unable to send Doctor Portal invite.',
        variant: 'destructive',
      });
    } finally {
      setInvitingDoctorId(null);
    }
  }

  async function handleSignOut() {
    setSigningOut(true);
    try {
      await clinicApi.logout();
    } catch {
      // Ignore network errors on logout
    } finally {
      setSigningOut(false);
      setLocation('/clinic-login');
    }
  }

  if (loadingMe) {
    return (
      <div className="portal-glass-canvas grid min-h-[100dvh] place-items-center p-4">
        <div className="portal-glass-panel flex flex-col items-center gap-3 rounded-2xl px-8 py-7 text-sm font-medium text-[#5A6C86]">
          <Loader2 className="h-7 w-7 animate-spin text-[#315CEB]" />
          Loading your Clinic Portal...
        </div>
      </div>
    );
  }

  if (!me) return null;

  const { clinic } = me;
  const isGroup = clinic.clinicType === 'group';
  const isBranchSession = me.sessionScope === 'branch' && Boolean(me.branch);
  const scopedBranch = isBranchSession ? me.branch : null;
  const publicPageHref = scopedBranch
    ? `${import.meta.env.BASE_URL}c/${clinic.slug}?branch=${encodeURIComponent(scopedBranch.id)}`
    : `${import.meta.env.BASE_URL}c/${clinic.slug}`;

  const onboardingSteps = isBranchSession
    ? [
        {
          key: 'branch-login',
          label: `Signed in as ${scopedBranch?.loginId || scopedBranch?.branchName}`,
          done: true,
          action: null,
        },
        {
          key: 'doctors',
          label: `${doctors.length} mapped doctor${doctors.length === 1 ? '' : 's'}`,
          done: doctors.length > 0,
          action: () => setLocation('/clinic-portal/doctors'),
        },
        {
          key: 'qr',
          label: 'Download clinic & doctor QR codes',
          done: doctors.length > 0,
          action: () => setActiveTab('qr'),
        },
      ]
    : [
        {
          key: 'registered',
          label: 'Clinic account verified',
          done: true,
          action: null,
        },
        ...(isGroup
          ? [
              {
                key: 'branches',
                label:
                  branches.length > 0
                    ? `${branches.length} branch${branches.length === 1 ? '' : 'es'} added`
                    : 'Add your first branch & address',
                done: branches.length > 0,
                action: () => {
                  setActiveTab('branches');
                  openAddBranch();
                },
              },
            ]
          : []),
        {
          key: 'doctors',
          label:
            doctors.length > 0
              ? `${doctors.length} doctor${doctors.length === 1 ? '' : 's'} onboarded`
              : 'Add your doctors',
          done: doctors.length > 0,
          action: () => {
            if (doctors.length > 0) {
              setLocation('/clinic-portal/doctors');
            } else {
              openAddDoctor();
            }
          },
        },
        {
          key: 'qr',
          label: 'Download branded clinic QR code',
          done: doctors.length > 0,
          action: () => setActiveTab('qr'),
        },
      ];

  const completedStepCount = onboardingSteps.filter((s) => s.done).length;

  const isMainWorkspace =
    !isDoctorsSection &&
    !isTokensRoute &&
    !isPatientsRoute &&
    !isReportsRoute &&
    !isNotificationsRoute &&
    !isSupportRoute &&
    !isFeedbackRoute &&
    !isFrontDeskRoute &&
    !isPlanTopupsSection &&
    !isSettingsRoute &&
    !isChangePasswordRoute;

  const selectWorkspaceTab = (tab: 'dashboard' | 'queue' | 'rooms' | 'qr' | 'branches', path: string) => {
    setActiveTab(tab);
    if (!isMainWorkspace) {
      setLocation(path);
    }
  };

  const clinicNavGroups: GlassPortalNavGroup[] = [
    {
      label: 'Operations',
      items: [
        {
          key: 'dashboard',
          label: 'Dashboard',
          icon: LayoutDashboard,
          active: isMainWorkspace && activeTab === 'dashboard',
          onClick: () => selectWorkspaceTab('dashboard', '/clinic-portal'),
          testId: 'button-header-dashboard',
          mobileTestId: 'mobile-button-header-dashboard',
        },
        {
          key: 'queue',
          label: 'Queue Management',
          icon: ListOrdered,
          active: isMainWorkspace && activeTab === 'queue',
          onClick: () => selectWorkspaceTab('queue', '/clinic-portal/queue'),
          testId: 'button-header-queue',
          mobileTestId: 'mobile-button-header-queue',
        },
        {
          key: 'tokens',
          label: 'Tokens & Bookings',
          icon: Ticket,
          active: isTokensRoute,
          onClick: () => setLocation('/clinic-portal/tokens'),
          testId: 'button-header-tokens',
          mobileTestId: 'mobile-button-header-tokens',
        },
        {
          key: 'doctors',
          label: 'Doctors',
          icon: Stethoscope,
          active: isDoctorsSection,
          onClick: handleJumpToDoctors,
          badge: doctors.length,
          testId: 'button-header-doctors',
          mobileTestId: 'mobile-button-header-doctors',
        },
        {
          key: 'patients',
          label: 'Patient Records',
          icon: Users,
          active: isPatientsRoute,
          onClick: () => setLocation('/clinic-portal/patients'),
          testId: 'button-header-patients',
          mobileTestId: 'mobile-button-header-patients',
        },
        {
          key: 'reports',
          label: 'Reports & Analytics',
          icon: BarChart3,
          active: isReportsRoute,
          onClick: () => setLocation('/clinic-portal/reports'),
          testId: 'button-header-reports',
          mobileTestId: 'mobile-button-header-reports',
        },
      ],
    },
    {
      label: 'Clinic Setup',
      items: [
        {
          key: 'rooms',
          label: 'OPD Rooms',
          icon: DoorOpen,
          active: isMainWorkspace && activeTab === 'rooms',
          onClick: () => selectWorkspaceTab('rooms', '/clinic-portal/rooms'),
          badge: rooms.filter((r) => r.status === 'active').length || undefined,
          testId: 'tab-rooms',
          mobileTestId: 'mobile-tab-rooms',
        },
        {
          key: 'front-desk',
          label: 'Front Desk',
          icon: Headset,
          active: isFrontDeskRoute,
          onClick: () => setLocation('/clinic-portal/front-desk'),
          testId: 'tab-front-desk',
          mobileTestId: 'mobile-tab-front-desk',
        },
        {
          key: 'qr',
          label: 'Branded QR Code',
          icon: QrCode,
          active: isMainWorkspace && activeTab === 'qr',
          onClick: () => selectWorkspaceTab('qr', '/clinic-portal/qr'),
          testId: 'tab-qr',
          mobileTestId: 'mobile-tab-qr',
        },
        ...(!isBranchSession
          ? [
              {
                key: 'branches',
                label: isGroup ? 'Clinics & Logins' : 'Clinic Address',
                icon: isGroup ? Network : MapPin,
                active: isMainWorkspace && activeTab === 'branches',
                onClick: () => selectWorkspaceTab('branches', '/clinic-portal/branches'),
                badge: isGroup ? branches.length : undefined,
                testId: 'tab-branches',
                mobileTestId: 'mobile-tab-branches',
              },
            ]
          : []),
      ],
    },
    {
      label: 'Communication',
      items: [
        {
          key: 'notifications',
          label: 'Notifications',
          icon: Bell,
          active: isNotificationsRoute,
          onClick: () => setLocation('/clinic-portal/notifications'),
          badge: clinicUnreadCount > 0 ? clinicUnreadCount : undefined,
          badgeTone: 'alert',
          testId: 'button-header-notifications',
          mobileTestId: 'mobile-button-header-notifications',
        },
        {
          key: 'support',
          label: 'Support',
          icon: LifeBuoy,
          active: isSupportRoute,
          onClick: () => setLocation('/clinic-portal/support'),
          badge: clinicSupportUnreadCount > 0 ? clinicSupportUnreadCount : undefined,
          badgeTone: 'alert',
          testId: 'button-header-support',
          mobileTestId: 'mobile-button-header-support',
        },
        {
          key: 'feedback',
          label: 'Feedback',
          icon: MessageSquareHeart,
          active: isFeedbackRoute,
          onClick: () => setLocation('/clinic-portal/feedback'),
          testId: 'button-header-feedback',
          mobileTestId: 'mobile-button-header-feedback',
        },
      ],
    },
    {
      label: 'Account',
      items: [
        {
          key: 'plan-topups',
          label: 'Plan & Top-Ups',
          icon: CreditCard,
          active: isPlanTopupsSection,
          onClick: () => setLocation('/clinic-portal/plan-topups'),
          badge:
            (quotaUsage ?? me.quotaUsage)?.activeAlerts?.length
              ? (quotaUsage ?? me.quotaUsage)?.activeAlerts.length
              : undefined,
          badgeTone: (quotaUsage ?? me.quotaUsage)?.activeAlerts?.some(
            (a) => a.severity === 'exceeded',
          )
            ? 'alert'
            : undefined,
          testId: 'button-header-plan-topups',
          mobileTestId: 'mobile-button-header-plan-topups',
        },
        {
          key: 'settings',
          label: 'Email Preferences',
          icon: Settings,
          active: isSettingsRoute,
          onClick: () => setLocation('/clinic-portal/settings'),
          testId: 'button-header-settings',
          mobileTestId: 'mobile-button-header-settings',
        },
        {
          key: 'change-password',
          label: 'Change Password',
          icon: KeyRound,
          active: isChangePasswordRoute,
          onClick: () => setLocation('/clinic-portal/change-password'),
          testId: 'button-header-change-password',
          mobileTestId: 'mobile-button-header-change-password',
        },
      ],
    },
  ];

  const headerMeta = isDoctorFormRoute
    ? {
        title: isEditDoctorRoute ? 'Edit Doctor' : 'Add New Doctor',
        subtitle: 'Configure doctor credentials, branch mappings, and weekly OPD slots.',
      }
    : isDoctorsListRoute
      ? {
          title: isBranchSession && scopedBranch ? `Doctors at ${scopedBranch.branchName}` : 'Clinic Doctors',
          subtitle: 'Manage doctor profiles, weekly schedules, unavailability, and QR codes.',
        }
      : isTokensRoute
        ? {
            title:
              isBranchSession && scopedBranch
                ? `Tokens & Bookings · ${scopedBranch.branchName}`
                : 'Tokens & Bookings',
            subtitle:
              'Track generated OPD tokens, filter by doctor, slot, date, status, or source, and inspect full booking details.',
          }
      : isPatientsRoute
        ? {
            title:
              isBranchSession && scopedBranch
                ? `Patient Records · ${scopedBranch.branchName}`
                : 'Patient Records',
            subtitle:
              'Search clinic patients, inspect appointment and token history, and export records.',
          }
      : isReportsRoute
        ? {
            title: 'Reports & Analytics',
            subtitle:
              'Analyze OPD outcomes, wait times, doctor utilization, branch performance, and patient insights.',
          }
        : isNotificationsRoute
        ? {
            title: 'Notifications',
            subtitle: 'Bookings, cancellations, and support updates for your clinic.',
          }
        : isSupportRoute
          ? {
              title: 'Support Tickets',
              subtitle: 'Respond to patient queries or raise tickets to DigiQ Support.',
            }
          : isFeedbackRoute
            ? {
                title: 'Feedback & Reviews',
                subtitle: 'Share your DigiQ experience, check approval status, and manage clinic reviews.',
              }
            : isFrontDeskRoute
              ? {
                  title:
                    isBranchSession && scopedBranch
                      ? `Front Desk Logins · ${scopedBranch.branchName}`
                      : 'Front Desk Logins',
                  subtitle:
                    'Create username/password logins for reception staff and assign specific doctors whose live queues they can manage.',
                }
            : isPlanTopupsLogsRoute
              ? {
                  title: 'SMS & Email Delivery Logs',
                  subtitle:
                    isBranchSession && scopedBranch
                      ? `Shared SMS & Email delivery logs for ${clinic.clinicName}.`
                      : 'Inspect every SMS and Email dispatched for your clinic, filter by channel or status, and review delivery outcomes.',
                }
            : isPlanTopupsRoute
              ? {
                  title: 'Plan & Top-Ups',
                  subtitle:
                    isBranchSession && scopedBranch
                      ? `Shared messaging quota and plan details for ${clinic.clinicName} (read-only on branch login).`
                      : 'Review your current plan, browse available plans and top-up packs, and inspect top-up history.',
                }
            : isSettingsRoute
              ? {
                  title: 'Email Preferences',
                  subtitle:
                    isBranchSession && scopedBranch
                      ? `Control daily OPD summary email timing and opt-out for ${scopedBranch.branchName}.`
                      : isGroup
                        ? 'Choose when to receive group and branch daily OPD summary emails, or opt out anytime.'
                        : 'Choose when to receive daily OPD & token summary emails, or opt out anytime.',
                }
            : isChangePasswordRoute
              ? {
                  title: 'Change Password',
                  subtitle:
                    isBranchSession && scopedBranch
                      ? `Update the sign-in password for ${scopedBranch.branchName}.`
                      : 'Update your Clinic Portal password while keeping this session active.',
                }
              : activeTab === 'queue'
            ? {
                title: 'Live Queue Management',
                subtitle: 'Call tokens, record walk-ins, and control active OPD sessions.',
              }
            : activeTab === 'rooms'
              ? {
                  title: 'OPD Rooms & Token Codes',
                  subtitle: 'Configure consultation rooms/cabins and your clinic short code for queue tokens.',
                }
            : activeTab === 'qr'
              ? {
                  title: 'Branded QR Code',
                  subtitle: 'Download reception posters and shareable patient booking links.',
                }
              : activeTab === 'branches'
                ? {
                    title: isGroup ? 'Clinics & Logins' : 'Clinic Address',
                    subtitle: isGroup
                      ? 'Manage branches, locations, and individual clinic credentials.'
                      : 'Primary clinic location displayed on patient booking pages.',
                  }
                : {
                    title: 'Operations Dashboard',
                    subtitle: 'Real-time slot capacity, live queue tokens, and 7-day booking analytics.',
                  };

  const effectiveQuotaUsage = quotaUsage ?? me.quotaUsage ?? null;
  const openTopupRequestDialog = (defaultChannel?: 'sms' | 'email', packId?: string | null) => {
    if (isBranchSession) return;
    const resolvedChannel: 'sms' | 'email' =
      defaultChannel ??
      effectiveQuotaUsage?.activeAlerts.find((a) => a.severity === 'exceeded')?.channel ??
      effectiveQuotaUsage?.activeAlerts[0]?.channel ??
      'sms';
    setTopupDialogChannel(resolvedChannel);
    setTopupDialogPackId(packId ?? null);
    setTopupDialogOpen(true);
  };

  const refreshQuotaUsage = async (monthToLoad?: string) => {
    const targetMonth = monthToLoad || quotaMonth;
    try {
      const refreshed = await clinicApi.getQuotaUsage(targetMonth);
      setQuotaUsage(refreshed);
    } catch {
      // Keep existing snapshot if refresh fails
    }
  };

  const effectiveBookingLock = effectiveQuotaUsage?.bookingLock ?? clinic.bookingLock ?? null;
  const effectivePlanExpiry = effectiveQuotaUsage?.planExpiry ?? clinic.planExpiry ?? null;
  const trialInfo = clinic.trial;

  const trialTopBanner = effectiveBookingLock?.bookingLocked ? (
    <div
      role="alert"
      data-testid="clinic-trial-countdown-banner"
      data-trial-state="expired"
      data-lock-reason={effectiveBookingLock.reason ?? 'locked'}
      className="flex flex-wrap items-center justify-between gap-3 rounded-2xl border border-rose-300 bg-gradient-to-r from-rose-600 via-rose-600 to-red-600 px-4 py-3 text-white shadow-[0_12px_28px_-14px_rgba(225,29,72,0.75)]"
    >
      <div className="flex min-w-0 items-center gap-3">
        <div className="grid h-9 w-9 shrink-0 place-items-center rounded-xl bg-white/20 text-white">
          <AlertTriangle className="h-4.5 w-4.5" />
        </div>
        <div className="min-w-0">
          <div className="text-sm font-extrabold tracking-tight">
            {effectiveBookingLock.title || 'Patient Booking Locked'} · Patient Booking Locked
          </div>
          <p className="text-xs text-rose-50">
            {effectiveBookingLock.message ||
              'New patient bookings are currently locked. Renew your plan or top up your quota to resume bookings.'}
          </p>
        </div>
      </div>
      <div className="flex shrink-0 flex-wrap items-center gap-2">
        {effectiveBookingLock.reason === 'quota_exhausted' && effectiveQuotaUsage?.hasFixedMonthlyQuota ? (
          isBranchSession ? (
            <span
              data-testid="lock-banner-branch-topup-notice"
              className="inline-flex items-center gap-1.5 rounded-xl bg-white/15 px-3 py-1.5 text-xs font-bold text-white ring-1 ring-white/30"
            >
              <Info className="h-3.5 w-3.5 shrink-0" />
              Top-ups are managed from the main clinic login
            </span>
          ) : (
            <Button
              type="button"
              size="sm"
              variant="secondary"
              onClick={() => openTopupRequestDialog(effectiveBookingLock.exhaustedChannels[0] ?? 'sms')}
              className="h-8 rounded-xl bg-white text-xs font-extrabold text-rose-700 hover:bg-rose-50"
              data-testid="button-lock-banner-request-topup"
            >
              Request Top-Up
            </Button>
          )
        ) : (
          <Button
            type="button"
            size="sm"
            variant="secondary"
            onClick={() => setLocation('/clinic-portal/support')}
            className="h-8 rounded-xl bg-white text-xs font-extrabold text-rose-700 hover:bg-rose-50"
            data-testid="button-lock-banner-contact-renewal"
          >
            Request Plan Renewal
          </Button>
        )}
      </div>
    </div>
  ) : effectivePlanExpiry?.hasPlan && effectivePlanExpiry.isExpiringSoon ? (
    <div
      role="status"
      data-testid="clinic-plan-expiring-banner"
      className="flex flex-wrap items-center justify-between gap-3 rounded-2xl border border-amber-300 bg-gradient-to-r from-amber-50 via-orange-50/90 to-rose-50/85 px-4 py-2.5 text-amber-950 shadow-xs"
    >
      <div className="flex min-w-0 items-center gap-3">
        <div className="grid h-8 w-8 shrink-0 place-items-center rounded-xl bg-amber-500 text-white shadow-xs">
          <AlertTriangle className="h-4 w-4" />
        </div>
        <div className="min-w-0">
          <div className="flex flex-wrap items-center gap-2 text-xs font-extrabold sm:text-[13px]">
            <span>Subscription Plan Expiring Soon</span>
            <span className="inline-flex items-center rounded-full bg-amber-600 px-2.5 py-0.5 text-[11px] font-extrabold text-white tabular-nums">
              {effectivePlanExpiry.daysRemaining}{' '}
              {effectivePlanExpiry.daysRemaining === 1 ? 'day' : 'days'} remaining
            </span>
            {effectivePlanExpiry.planExpiryDateDisplay && (
              <span className="text-[11px] font-semibold opacity-75">
                Expires {effectivePlanExpiry.planExpiryDateDisplay}
              </span>
            )}
          </div>
          <p className="mt-0.5 text-[11.5px] font-medium opacity-85">
            Renew your plan before it expires to avoid interrupting online, walk-in, and phone bookings.
          </p>
        </div>
      </div>
      <Button
        type="button"
        size="sm"
        variant="outline"
        onClick={() => setActiveTab('support')}
        className="h-8 rounded-xl border-amber-400 bg-white text-xs font-bold text-amber-900 hover:bg-amber-100"
      >
        Contact Support to Renew
      </Button>
    </div>
  ) : trialInfo?.isFreeTrial ? (
    trialInfo.isExpired ? (
      <div
        role="alert"
        data-testid="clinic-trial-countdown-banner"
        data-trial-state="expired"
        className="flex flex-wrap items-center justify-between gap-3 rounded-2xl border border-rose-300 bg-gradient-to-r from-rose-600 via-rose-600 to-red-600 px-4 py-3 text-white shadow-[0_12px_28px_-14px_rgba(225,29,72,0.75)]"
      >
        <div className="flex min-w-0 items-center gap-3">
          <div className="grid h-9 w-9 shrink-0 place-items-center rounded-xl bg-white/20 text-white">
            <AlertTriangle className="h-4.5 w-4.5" />
          </div>
          <div className="min-w-0">
            <div className="text-sm font-extrabold tracking-tight">
              30-Day Free Trial Expired · Patient Booking Locked
            </div>
            <p className="text-xs text-rose-50">
              {trialInfo.bookingLockedMessage ||
                'Your 30-day free trial has ended and new patient bookings are currently locked. Enroll in a plan to resume bookings.'}
            </p>
          </div>
        </div>
        <div className="flex shrink-0 items-center gap-2">
          <span className="rounded-full bg-white/20 px-3 py-1 text-xs font-extrabold tabular-nums">
            0 days left
          </span>
        </div>
      </div>
    ) : (
      <div
        role="status"
        data-testid="clinic-trial-countdown-banner"
        data-trial-state={trialInfo.isExpiringSoon ? 'expiring_soon' : 'active'}
        className={cn(
          'flex flex-wrap items-center justify-between gap-3 rounded-2xl border px-4 py-2.5 shadow-xs',
          trialInfo.isExpiringSoon
            ? 'border-amber-300 bg-gradient-to-r from-amber-50 via-orange-50/90 to-rose-50/85 text-amber-950'
            : 'border-[#C8DDF8] bg-gradient-to-r from-[#EEF5FF] via-[#F4F8FF] to-[#EBF9FC] text-[#172B4D]',
        )}
      >
        <div className="flex min-w-0 items-center gap-3">
          <div
            className={cn(
              'grid h-8 w-8 shrink-0 place-items-center rounded-xl',
              trialInfo.isExpiringSoon
                ? 'bg-amber-500 text-white shadow-xs'
                : 'bg-[#172C83] text-white shadow-xs',
            )}
          >
            {trialInfo.isExpiringSoon ? (
              <AlertTriangle className="h-4 w-4" />
            ) : (
              <Clock className="h-4 w-4" />
            )}
          </div>
          <div className="min-w-0">
            <div className="flex flex-wrap items-center gap-2 text-xs sm:text-[13px] font-extrabold">
              <span>
                {trialInfo.isExpiringSoon ? 'Free Trial Expiring Soon' : '30-Day Free Trial'}
              </span>
              <span
                className={cn(
                  'inline-flex items-center rounded-full px-2.5 py-0.5 text-[11px] font-extrabold tabular-nums',
                  trialInfo.isExpiringSoon
                    ? 'bg-amber-600 text-white'
                    : 'bg-[#172C83] text-white',
                )}
                data-testid="clinic-trial-days-remaining"
              >
                {trialInfo.daysRemaining} {trialInfo.daysRemaining === 1 ? 'day' : 'days'} remaining
              </span>
              {trialInfo.trialEndDateDisplay && (
                <span className="text-[11px] font-semibold opacity-75">
                  Ends {trialInfo.trialEndDateDisplay}
                </span>
              )}
            </div>
            <p className="mt-0.5 text-[11.5px] font-medium opacity-85">
              {trialInfo.isExpiringSoon
                ? 'Enroll in a DigiQ plan before your trial expires to avoid locking patient bookings.'
                : 'Free trial includes up to 1 branch and 1 doctor. Enroll in a plan anytime to expand.'}
            </p>
          </div>
        </div>
      </div>
    )
  ) : null;
  const quotaTopBanner =
    effectiveQuotaUsage && effectiveQuotaUsage.activeAlerts.length > 0 ? (
      <QuotaAlertBanner
        quotaUsage={effectiveQuotaUsage}
        isBranchSession={isBranchSession}
        onRequestTopup={!isBranchSession ? openTopupRequestDialog : undefined}
        onOpenDetails={() => {
          setLocation('/clinic-portal/plan-topups');
        }}
      />
    ) : null;

  const combinedTopBanner =
    trialTopBanner || quotaTopBanner ? (
      <div className="space-y-2">
        {trialTopBanner}
        {quotaTopBanner}
      </div>
    ) : null;

  return (
    <GlassPortalShell
      theme="royal"
      brandHref="/clinic-portal"
      topBanner={combinedTopBanner}
      portalLabel={isBranchSession ? 'Branch' : 'Clinic'}
      identityTitle={isBranchSession && scopedBranch ? scopedBranch.branchName : clinic.clinicName}
      identitySubtitle={
        isBranchSession && scopedBranch
          ? `${clinic.clinicName} · ${scopedBranch.city}`
          : `/c/${clinic.slug} · ${clinic.phone}`
      }
      identityTestId="clinic-portal-name"
      identityPill={
        <StatusPill tone={isBranchSession ? 'teal' : isGroup ? 'info' : 'teal'} dot={false}>
          {isBranchSession
            ? `Clinic · ${scopedBranch?.loginId || 'Branch'}`
            : isGroup
              ? 'Group Clinic'
              : 'Individual Clinic'}
        </StatusPill>
      }
      navGroups={clinicNavGroups}
      navAriaLabel="Clinic portal navigation"
      desktopNavTestId="clinic-desktop-nav"
      mobileNavTestId="clinic-mobile-nav"
      headerTitle={headerMeta.title}
      headerSubtitle={headerMeta.subtitle}
      headerActions={
        <>
          <a
            href={publicPageHref}
            target="_blank"
            rel="noreferrer"
            className="portal-glass-pill hidden h-9 items-center gap-1.5 whitespace-nowrap rounded-xl px-3 text-xs font-semibold text-[#172C83] transition-colors hover:bg-white md:inline-flex"
            data-testid="link-header-public-page"
          >
            <ExternalLink className="h-3.5 w-3.5" />
            Public Page
          </a>
          <NotificationsBell
            scope="clinic"
            glass
            onViewAll={() => setLocation('/clinic-portal/notifications')}
            onNavigate={(href) => {
              if (href === '/clinic-portal/queue') {
                setActiveTab('queue');
                setLocation('/clinic-portal/queue');
              } else {
                setLocation(href);
              }
            }}
          />
          <Button
            type="button"
            variant="outline"
            size="sm"
            disabled={signingOut}
            onClick={handleSignOut}
            className="h-9 whitespace-nowrap rounded-xl border-white/90 bg-white/75 text-xs font-semibold text-[#4A5975] shadow-xs backdrop-blur-md hover:bg-white hover:text-[#172B4D]"
            data-testid="button-clinic-signout"
          >
            <LogOut className="h-3.5 w-3.5 sm:mr-1.5" />
            <span className="hidden sm:inline">Sign out</span>
          </Button>
        </>
      }
      sidebarFooter={
        <div className="space-y-2">
          <a
            href={publicPageHref}
            target="_blank"
            rel="noreferrer"
            className="flex w-full items-center justify-center gap-1.5 rounded-xl border border-white/85 bg-white/70 px-3 py-2 text-xs font-semibold text-[#172C83] transition-colors hover:bg-white"
          >
            <ExternalLink className="h-3.5 w-3.5" />
            Open Public QR Page
          </a>
        </div>
      }
    >
      {isDoctorFormRoute ? (
        <div
          className="mx-auto max-w-4xl"
          data-testid="doctor-form-page"
        >
          <div className="mb-5 flex flex-wrap items-center justify-between gap-3">
            <Button
              type="button"
              variant="outline"
              size="sm"
              onClick={() => setLocation('/clinic-portal/doctors')}
              className="h-9 rounded-xl border-[#DCE6F7] bg-white text-xs font-semibold text-[#172C83] hover:bg-[#EAF3FF]"
              data-testid="button-back-to-doctors"
            >
              <ArrowLeft className="mr-1.5 h-3.5 w-3.5" />
              Back to Doctors
            </Button>
          </div>

          <div className="mb-6">
            <h1 className="text-2xl font-extrabold tracking-tight text-[#172B4D]">
              {isBranchSession && editingDoctor && scopedBranch
                ? `Edit Clinic Slots — ${editingDoctor.fullName}`
                : isEditDoctorRoute
                  ? 'Edit Doctor'
                  : 'Add New Doctor'}
            </h1>
            <p className="mt-1 text-sm text-[#718096]">
              {isBranchSession && scopedBranch
                ? `Update weekly working days and predefined time slots for this doctor at ${scopedBranch.branchName}.`
                : isEditDoctorRoute
                  ? 'Update doctor profile, clinic mappings, per-clinic slots, or status.'
                  : 'Add a doctor under your clinic account and configure their weekly schedule.'}
            </p>
          </div>

          {isEditDoctorRoute && loadingDoctors && !editingDoctor ? (
            <div className="flex items-center justify-center rounded-2xl border border-[#DCE6F7] bg-white py-16 text-sm text-[#718096]">
              <Loader2 className="mr-2 h-5 w-5 animate-spin text-[#315CEB]" />
              Loading doctor details...
            </div>
          ) : isEditDoctorRoute && !loadingDoctors && !editingDoctor ? (
            <Panel title="Doctor not found" subtitle="This doctor could not be located under your clinic.">
              <div className="p-6 text-center">
                <EmptyState
                  icon={<Stethoscope className="h-6 w-6" />}
                  title="Doctor not found"
                  description="The doctor may have been removed or is not mapped to this clinic."
                />
                <div className="mt-4">
                  <Button
                    type="button"
                    onClick={() => setLocation('/clinic-portal/doctors')}
                    className="rounded-xl bg-gradient-to-r from-[#172C83] via-[#315CEB] to-[#087DE5] text-xs font-semibold text-white"
                  >
                    <ArrowLeft className="mr-1.5 h-4 w-4" />
                    Return to Doctors
                  </Button>
                </div>
              </div>
            </Panel>
          ) : (
            <form onSubmit={handleSaveDoctor} className="space-y-6">
              {doctorFormError && (
                <div
                  role="alert"
                  className="flex items-start gap-2 rounded-2xl border border-red-200 bg-red-50 px-4 py-3 text-xs text-red-800"
                >
                  <AlertCircle className="mt-0.5 h-4 w-4 shrink-0 text-red-600" />
                  <span>{doctorFormError}</span>
                </div>
              )}

              {isBranchSession && scopedBranch ? (
                <Panel
                  title={scopedBranch.branchName}
                  subtitle={`${formatDoctorName(doctorForm)} · ${doctorForm.specialization}`}
                >
                  <div className="space-y-4 p-5 sm:p-6">
                    <div className="flex items-center gap-2 rounded-xl border border-[#DCE6F7] bg-[#F8FAFE] px-3.5 py-2.5 text-xs font-semibold text-[#172C83]">
                      <Building2 className="h-4 w-4 text-[#315CEB]" />
                      <span>
                        {scopedBranch.branchName} · {formatDoctorName(doctorForm)} ({doctorForm.specialization})
                      </span>
                    </div>
                    <DoctorScheduleEditor
                      slots={doctorForm.slots}
                      onChange={(nextSlots) => setDoctorForm((f) => ({ ...f, slots: nextSlots }))}
                      rooms={rooms.filter((r) => r.branchId === scopedBranch.id)}
                      roomConflictError={doctorFormError}
                    />
                  </div>
                </Panel>
              ) : (
                <>
                  <Panel
                    title="Doctor Profile & Contact"
                    subtitle="Basic credentials, consultation settings, and patient-facing details."
                  >
                    <div className="space-y-5 p-5 sm:p-6">
                      <div className="grid gap-4 sm:grid-cols-12">
                        <div className="space-y-1.5 sm:col-span-3">
                          <Label htmlFor="doc-salutation" className="text-xs font-semibold text-[#172B4D]">
                            Salutation
                          </Label>
                          <DoctorSalutationSelect
                            id="doc-salutation"
                            value={doctorForm.salutation}
                            onChange={(next) =>
                              setDoctorForm((f) => ({ ...f, salutation: next }))
                            }
                            testId="select-doctor-salutation"
                          />
                        </div>

                        <div className="space-y-1.5 sm:col-span-5">
                          <Label htmlFor="doc-name" className="text-xs font-semibold text-[#172B4D]">
                            Doctor Full Name <span className="text-red-500">*</span>
                          </Label>
                          <Input
                            id="doc-name"
                            required
                            value={doctorForm.fullName}
                            onChange={(e) =>
                              setDoctorForm((f) => ({ ...f, fullName: e.target.value }))
                            }
                            placeholder="Ananya Sharma"
                            className="h-10 rounded-xl"
                            data-testid="input-doctor-name"
                          />
                        </div>

                        <div className="space-y-1.5 sm:col-span-4">
                          <Label htmlFor="doc-spec" className="text-xs font-semibold text-[#172B4D]">
                            Specialization <span className="text-red-500">*</span>
                          </Label>
                          <Input
                            id="doc-spec"
                            required
                            list="digiq-specializations"
                            value={doctorForm.specialization}
                            onChange={(e) =>
                              setDoctorForm((f) => ({ ...f, specialization: e.target.value }))
                            }
                            placeholder="e.g. Cardiology"
                            className="h-10 rounded-xl"
                            data-testid="input-doctor-specialization"
                          />
                          <datalist id="digiq-specializations">
                            {SPECIALIZATIONS.map((s) => (
                              <option key={s} value={s} />
                            ))}
                          </datalist>
                        </div>
                      </div>

                      <div className="grid gap-4 sm:grid-cols-2">
                        <div className="space-y-1.5">
                          <Label htmlFor="doc-qual" className="text-xs font-semibold text-[#172B4D]">
                            Qualification
                          </Label>
                          <Input
                            id="doc-qual"
                            value={doctorForm.qualification}
                            onChange={(e) =>
                              setDoctorForm((f) => ({ ...f, qualification: e.target.value }))
                            }
                            placeholder="MBBS, MD"
                            className="h-10 rounded-xl"
                            data-testid="input-doctor-qualification"
                          />
                        </div>

                        <div className="space-y-1.5">
                          <Label htmlFor="doc-reg" className="text-xs font-semibold text-[#172B4D]">
                            Medical Reg. Number
                          </Label>
                          <Input
                            id="doc-reg"
                            value={doctorForm.registrationNumber}
                            onChange={(e) =>
                              setDoctorForm((f) => ({ ...f, registrationNumber: e.target.value }))
                            }
                            placeholder="e.g. KMC-84920"
                            className="h-10 rounded-xl"
                            data-testid="input-doctor-reg"
                          />
                        </div>
                      </div>

                      <div className="grid gap-4 sm:grid-cols-3">
                        <div className="space-y-1.5">
                          <Label htmlFor="doc-exp" className="text-xs font-semibold text-[#172B4D]">
                            Experience (yrs)
                          </Label>
                          <Input
                            id="doc-exp"
                            type="number"
                            min={0}
                            max={80}
                            value={doctorForm.experienceYears}
                            onChange={(e) =>
                              setDoctorForm((f) => ({ ...f, experienceYears: e.target.value }))
                            }
                            placeholder="10"
                            className="h-10 rounded-xl"
                            data-testid="input-doctor-experience"
                          />
                        </div>

                        <div className="space-y-1.5">
                          <Label htmlFor="doc-fee" className="text-xs font-semibold text-[#172B4D]">
                            Consultation Fee (₹)
                          </Label>
                          <Input
                            id="doc-fee"
                            type="number"
                            min={0}
                            max={100000}
                            value={doctorForm.consultationFee}
                            onChange={(e) =>
                              setDoctorForm((f) => ({ ...f, consultationFee: e.target.value }))
                            }
                            placeholder="600"
                            className="h-10 rounded-xl"
                            data-testid="input-doctor-fee"
                          />
                        </div>

                        <div className="space-y-1.5">
                          <Label htmlFor="doc-mins" className="text-xs font-semibold text-[#172B4D]">
                            Avg. Slot (mins)
                          </Label>
                          <Input
                            id="doc-mins"
                            type="number"
                            min={5}
                            max={180}
                            value={doctorForm.avgConsultationMinutes}
                            onChange={(e) =>
                              setDoctorForm((f) => ({
                                ...f,
                                avgConsultationMinutes: e.target.value,
                              }))
                            }
                            placeholder="15"
                            className="h-10 rounded-xl"
                            data-testid="input-doctor-minutes"
                          />
                        </div>
                      </div>

                      <div className="grid gap-4 sm:grid-cols-2">
                        <div className="space-y-1.5">
                          <Label htmlFor="doc-phone" className="text-xs font-semibold text-[#172B4D]">
                            Mobile Number
                          </Label>
                          <Input
                            id="doc-phone"
                            type="tel"
                            value={doctorForm.phone}
                            onChange={(e) => setDoctorForm((f) => ({ ...f, phone: e.target.value }))}
                            placeholder="+91 98765 43210"
                            className="h-10 rounded-xl"
                            data-testid="input-doctor-phone"
                          />
                        </div>

                        <div className="space-y-1.5">
                          <Label htmlFor="doc-email" className="text-xs font-semibold text-[#172B4D]">
                            Email Address
                          </Label>
                          <Input
                            id="doc-email"
                            type="email"
                            value={doctorForm.email}
                            onChange={(e) => setDoctorForm((f) => ({ ...f, email: e.target.value }))}
                            placeholder="doctor@clinic.in"
                            className="h-10 rounded-xl"
                            data-testid="input-doctor-email"
                          />
                        </div>
                      </div>

                      <div className="space-y-1.5">
                        <Label htmlFor="doc-bio" className="text-xs font-semibold text-[#172B4D]">
                          Short Bio
                        </Label>
                        <Textarea
                          id="doc-bio"
                          rows={3}
                          value={doctorForm.bio}
                          onChange={(e) => setDoctorForm((f) => ({ ...f, bio: e.target.value }))}
                          placeholder="Brief clinical focus or patient note..."
                          className="rounded-xl"
                          data-testid="input-doctor-bio"
                        />
                      </div>

                      <div className="flex items-center justify-between rounded-xl border border-[#E6ECF7] bg-[#F8FAFE] px-4 py-3">
                        <div>
                          <div className="text-xs font-semibold text-[#172B4D]">
                            Active on Clinic Profile
                          </div>
                          <div className="text-[11px] text-[#718096]">
                            Inactive doctors are hidden from your public QR landing page.
                          </div>
                        </div>
                        <Switch
                          checked={doctorForm.status === 'active'}
                          onCheckedChange={(checked) =>
                            setDoctorForm((f) => ({ ...f, status: checked ? 'active' : 'inactive' }))
                          }
                          data-testid="switch-doctor-status"
                        />
                      </div>
                    </div>
                  </Panel>

                  <Panel
                    title={
                      isGroup && !isBranchSession && branches.length > 0
                        ? 'Clinic Mapping & Per-Clinic Schedule'
                        : 'Weekly Schedule'
                    }
                    subtitle={
                      isGroup && !isBranchSession && branches.length > 0
                        ? 'Select every clinic where this doctor practices and configure working days and time slots for each.'
                        : 'Configure working days and predefined consultation time slots.'
                    }
                  >
                    <div className="space-y-4 p-5 sm:p-6">
                      {isGroup && !isBranchSession && branches.length > 0 ? (
                        <>
                          <div className="space-y-2.5 rounded-2xl border border-[#DCE6F7] bg-[#F8FAFE] p-4">
                            <div>
                              <Label className="text-xs font-bold text-[#172B4D]">
                                Map Doctor to Clinics ({doctorForm.mappedBranchIds.length} selected)
                              </Label>
                              <p className="text-[11px] text-[#718096]">
                                Select every clinic where this doctor practices, then configure independent working days and slots per clinic below.
                              </p>
                            </div>
                            <div className="flex flex-wrap gap-2">
                              {branches.map((b) => {
                                const selected = doctorForm.mappedBranchIds.includes(b.id);
                                const slotCount = (doctorForm.branchSlots[b.id] || []).length;
                                return (
                                  <button
                                    key={b.id}
                                    type="button"
                                    onClick={() => toggleDoctorBranchMapping(b.id)}
                                    className={cn(
                                      'inline-flex items-center gap-1.5 rounded-xl border px-3 py-1.5 text-xs font-semibold transition-all',
                                      selected
                                        ? 'border-[#315CEB] bg-[#172C83] text-white shadow-sm'
                                        : 'border-[#D8E2F2] bg-white text-[#4A5975] hover:bg-[#EAF3FF]',
                                    )}
                                    data-testid={`toggle-doctor-branch-${b.id}`}
                                  >
                                    <Building2 className="h-3.5 w-3.5" />
                                    <span>{b.branchName}</span>
                                    {selected && (
                                      <span className="rounded-full bg-white/20 px-1.5 py-0.5 text-[10px]">
                                        {slotCount}
                                      </span>
                                    )}
                                  </button>
                                );
                              })}
                            </div>
                          </div>

                          {doctorForm.mappedBranchIds.length > 0 ? (
                            <div className="space-y-3 rounded-2xl border border-[#DCE6F7] bg-white p-4">
                              {liveFormCrossClinicOverlaps.length > 0 && (
                                <div
                                  className="rounded-xl border border-amber-200 bg-amber-50/90 p-3.5 text-amber-950"
                                  data-testid="banner-cross-clinic-overlap-warning"
                                >
                                  <div className="flex items-start gap-2.5">
                                    <AlertTriangle className="mt-0.5 h-4 w-4 shrink-0 text-amber-600" />
                                    <div className="min-w-0 flex-1 space-y-1.5">
                                      <p className="text-xs font-bold text-amber-900">
                                        Schedule overlap detected across clinics ({liveFormCrossClinicOverlaps.length})
                                      </p>
                                      <p className="text-[11px] leading-relaxed text-amber-800">
                                        This doctor has overlapping consultation hours at two or more clinics on the same day. You can still save after confirming.
                                      </p>
                                      <ul className="space-y-1 pt-0.5 text-[11px] text-amber-900">
                                        {liveFormCrossClinicOverlaps.map((o, idx) => (
                                          <li
                                            key={`${o.dayOfWeek}-${o.clinicA.branchId}-${o.clinicB.branchId}-${o.overlapStartTime}-${idx}`}
                                            className="flex flex-wrap items-center gap-x-1.5 gap-y-0.5 rounded-lg bg-white/75 px-2.5 py-1 border border-amber-200/80"
                                          >
                                            <span className="font-bold text-amber-900">
                                              {o.dayOfWeek}
                                            </span>
                                            <span className="text-amber-700">·</span>
                                            <span className="font-semibold">
                                              Overlap {formatSlotRange(o.overlapStartTime, o.overlapEndTime)}
                                            </span>
                                            <span className="text-amber-700">—</span>
                                            <span>
                                              <span className="font-semibold">{o.clinicA.branchName}</span>{' '}
                                              ({formatSlotRange(o.clinicA.startTime, o.clinicA.endTime)}) &amp;{' '}
                                              <span className="font-semibold">{o.clinicB.branchName}</span>{' '}
                                              ({formatSlotRange(o.clinicB.startTime, o.clinicB.endTime)})
                                            </span>
                                          </li>
                                        ))}
                                      </ul>
                                    </div>
                                  </div>
                                </div>
                              )}
                              <div className="flex flex-wrap items-center gap-1.5 border-b border-[#E6ECF7] pb-3">
                                {doctorForm.mappedBranchIds.map((bid) => {
                                  const b = branches.find((br) => br.id === bid);
                                  const isCurrent =
                                    (activeMappingBranchId || doctorForm.mappedBranchIds[0]) === bid;
                                  const slotCount = (doctorForm.branchSlots[bid] || []).length;
                                  const hasBranchOverlap = overlappingBranchIdsInForm.has(bid);
                                  return (
                                    <button
                                      key={bid}
                                      type="button"
                                      onClick={() => setActiveMappingBranchId(bid)}
                                      className={cn(
                                        'inline-flex items-center gap-1.5 rounded-lg px-3 py-1.5 text-xs font-bold transition-all',
                                        isCurrent
                                          ? 'bg-[#EAF3FF] text-[#172C83] ring-1 ring-[#315CEB]/30'
                                          : 'bg-[#F8FAFE] text-[#4A5975] hover:bg-[#EAF3FF]/60',
                                      )}
                                      data-testid={`tab-doctor-branch-schedule-${bid}`}
                                    >
                                      <span>
                                        {b?.branchName || 'Clinic'} ({slotCount} slot
                                        {slotCount === 1 ? '' : 's'})
                                      </span>
                                      {hasBranchOverlap && (
                                        <AlertTriangle
                                          className="h-3.5 w-3.5 text-amber-600"
                                          aria-label="Overlaps with another clinic"
                                        />
                                      )}
                                    </button>
                                  );
                                })}
                              </div>
                              {(() => {
                                const currentBid =
                                  activeMappingBranchId &&
                                  doctorForm.mappedBranchIds.includes(activeMappingBranchId)
                                    ? activeMappingBranchId
                                    : doctorForm.mappedBranchIds[0];
                                return (
                                  <DoctorScheduleEditor
                                    key={currentBid}
                                    slots={doctorForm.branchSlots[currentBid] || []}
                                    onChange={(nextSlots) =>
                                      setDoctorForm((f) => ({
                                        ...f,
                                        branchSlots: {
                                          ...f.branchSlots,
                                          [currentBid]: nextSlots,
                                        },
                                      }))
                                    }
                                    rooms={rooms.filter((r) => r.branchId === currentBid)}
                                    roomConflictError={doctorFormError}
                                  />
                                );
                              })()}
                            </div>
                          ) : (
                            <div className="rounded-xl border border-dashed border-[#D8E2F2] bg-[#F8FAFE] px-4 py-5 text-center text-xs text-[#718096]">
                              Select at least one clinic above to configure per-clinic working days and time slots.
                            </div>
                          )}
                        </>
                      ) : (
                        <DoctorScheduleEditor
                          slots={doctorForm.slots}
                          onChange={(nextSlots) =>
                            setDoctorForm((f) => ({ ...f, slots: nextSlots }))
                          }
                          rooms={rooms}
                          roomConflictError={doctorFormError}
                        />
                      )}
                    </div>
                  </Panel>
                </>
              )}

              <div className="portal-glass-panel flex flex-wrap items-center justify-end gap-3 rounded-2xl px-5 py-4">
                <Button
                  type="button"
                  variant="outline"
                  onClick={() => setLocation('/clinic-portal/doctors')}
                  className="h-10 rounded-xl border-white/85 bg-white/75 px-5 hover:bg-white"
                  data-testid="button-cancel-doctor"
                >
                  Cancel
                </Button>
                <Button
                  type="submit"
                  disabled={savingDoctor}
                  className="h-10 rounded-xl bg-gradient-to-r from-[#172C83] via-[#315CEB] to-[#087DE5] px-6 font-semibold text-white hover:opacity-95"
                  data-testid="button-save-doctor"
                >
                  {savingDoctor ? (
                    <>
                      <Loader2 className="mr-2 h-4 w-4 animate-spin" />
                      Saving...
                    </>
                  ) : editingDoctor ? (
                    'Save Changes'
                  ) : (
                    'Add Doctor'
                  )}
                </Button>
              </div>
            </form>
          )}
        </div>
      ) : isDoctorsListRoute ? (
        <div
          className="space-y-4"
          data-testid="clinic-doctors-page"
        >
          <div className="flex flex-wrap items-center justify-between gap-3">
            <Button
              type="button"
              variant="outline"
              size="sm"
              onClick={() => setLocation('/clinic-portal')}
              className="portal-glass-pill h-9 rounded-xl text-xs font-semibold text-[#172C83] hover:bg-white"
              data-testid="button-back-to-dashboard"
            >
              <ArrowLeft className="mr-1.5 h-3.5 w-3.5" />
              Back to Dashboard
            </Button>
          </div>

          <Panel
            title={isBranchSession && scopedBranch ? `Doctors at ${scopedBranch.branchName}` : 'Clinic Doctors'}
            subtitle={
              isBranchSession && scopedBranch
                ? 'Manage clinic-specific slots, unavailability, and QR codes for doctors mapped to this clinic.'
                : 'Add, edit, and map doctors to clinics with independent per-clinic schedules.'
            }
            actions={
              !isBranchSession ? (
                <Button
                  type="button"
                  onClick={openAddDoctor}
                  className="h-9 rounded-xl bg-gradient-to-r from-[#172C83] via-[#315CEB] to-[#087DE5] text-xs font-semibold text-white hover:opacity-95"
                  data-testid="button-add-doctor"
                >
                  <Plus className="mr-1.5 h-4 w-4" />
                  Add Doctor
                </Button>
              ) : undefined
            }
          >
            {/* Filter Bar */}
            <div className="space-y-3 border-b border-white/75 bg-white/45 px-5 py-3.5">
              <div className="flex flex-col gap-2.5 sm:flex-row sm:items-center">
                <div className="relative flex-1">
                  <Search className="pointer-events-none absolute left-3 top-1/2 h-4 w-4 -translate-y-1/2 text-[#718096]" />
                  <Input
                    value={doctorSearch}
                    onChange={(e) => setDoctorSearch(e.target.value)}
                    placeholder="Search by doctor name, specialization, qualification..."
                    className="h-9 rounded-xl border-[#D8E2F2] bg-white pl-9 text-xs"
                    data-testid="input-search-doctors"
                  />
                </div>

                {hasActiveDoctorFilters && (
                  <div className="flex items-center justify-between gap-2 sm:justify-end">
                    <span
                      className="text-xs font-medium text-[#4A5975]"
                      data-testid="text-doctors-filter-count"
                    >
                      Showing {filteredDoctors.length} of {doctors.length} doctor
                      {doctors.length === 1 ? '' : 's'}
                    </span>
                    <Button
                      type="button"
                      variant="ghost"
                      size="sm"
                      onClick={clearDoctorFilters}
                      className="h-8 rounded-lg px-2.5 text-xs font-semibold text-[#315CEB] hover:bg-[#EAF3FF] hover:text-[#172C83]"
                      data-testid="button-clear-doctor-filters"
                    >
                      <X className="mr-1 h-3.5 w-3.5" />
                      Clear Filters
                    </Button>
                  </div>
                )}
              </div>

              <div className="grid grid-cols-1 gap-2 sm:flex sm:flex-wrap sm:items-center">
                <Select value={doctorStatusFilter} onValueChange={setDoctorStatusFilter}>
                  <SelectTrigger
                    className="h-9 w-full rounded-xl border-[#D8E2F2] bg-white text-xs sm:w-[140px]"
                    data-testid="select-filter-doctor-status"
                  >
                    <SelectValue placeholder="All Statuses" />
                  </SelectTrigger>
                  <SelectContent>
                    <SelectItem value="all">All Statuses</SelectItem>
                    <SelectItem value="active">Active</SelectItem>
                    <SelectItem value="inactive">Inactive</SelectItem>
                  </SelectContent>
                </Select>

                <Select
                  value={doctorSpecializationFilter}
                  onValueChange={setDoctorSpecializationFilter}
                >
                  <SelectTrigger
                    className="h-9 w-full rounded-xl border-[#D8E2F2] bg-white text-xs sm:w-[175px]"
                    data-testid="select-filter-doctor-specialization"
                  >
                    <SelectValue placeholder="All Specializations" />
                  </SelectTrigger>
                  <SelectContent>
                    <SelectItem value="all">All Specializations</SelectItem>
                    {availableSpecializations.map((spec) => (
                      <SelectItem key={spec} value={spec}>
                        {spec}
                      </SelectItem>
                    ))}
                  </SelectContent>
                </Select>

                <Select
                  value={doctorAvailabilityFilter}
                  onValueChange={setDoctorAvailabilityFilter}
                >
                  <SelectTrigger
                    className="h-9 w-full rounded-xl border-[#D8E2F2] bg-white text-xs sm:w-[180px]"
                    data-testid="select-filter-doctor-availability"
                  >
                    <SelectValue placeholder="All Availability" />
                  </SelectTrigger>
                  <SelectContent>
                    <SelectItem value="all">All Availability</SelectItem>
                    <SelectItem value="available">Available Today</SelectItem>
                    <SelectItem value="partial_unavailable">Partially Unavailable</SelectItem>
                    <SelectItem value="off_today">Off Today</SelectItem>
                    <SelectItem value="unavailable_today">Unavailable Today</SelectItem>
                  </SelectContent>
                </Select>

                <Select value={doctorDayFilter} onValueChange={setDoctorDayFilter}>
                  <SelectTrigger
                    className="h-9 w-full rounded-xl border-[#D8E2F2] bg-white text-xs sm:w-[130px]"
                    data-testid="select-filter-doctor-day"
                  >
                    <SelectValue placeholder="All Days" />
                  </SelectTrigger>
                  <SelectContent>
                    <SelectItem value="all">All Days</SelectItem>
                    {DAYS_OF_WEEK.map((day) => (
                      <SelectItem key={day} value={day}>
                        {day}
                      </SelectItem>
                    ))}
                  </SelectContent>
                </Select>

                {isGroup && !isBranchSession && branches.length > 0 && (
                  <Select value={doctorBranchFilter} onValueChange={setDoctorBranchFilter}>
                    <SelectTrigger
                      className="h-9 w-full rounded-xl border-[#D8E2F2] bg-white text-xs sm:w-[175px]"
                      data-testid="select-filter-doctor-branch"
                    >
                      <SelectValue placeholder="All Branches" />
                    </SelectTrigger>
                    <SelectContent>
                      <SelectItem value="all">All Branches</SelectItem>
                      {branches.map((b) => (
                        <SelectItem key={b.id} value={b.id}>
                          {b.branchName}
                        </SelectItem>
                      ))}
                      <SelectItem value="unassigned">Unassigned</SelectItem>
                    </SelectContent>
                  </Select>
                )}
              </div>
            </div>

            {loadingDoctors ? (
              <div className="flex items-center justify-center py-14 text-sm text-[#718096]">
                <Loader2 className="mr-2 h-5 w-5 animate-spin text-[#315CEB]" />
                Loading doctors...
              </div>
            ) : filteredDoctors.length === 0 ? (
              <div className="py-6">
                <EmptyState
                  icon={<Stethoscope className="h-6 w-6" />}
                  title={
                    doctors.length === 0
                      ? 'No doctors added yet'
                      : 'No doctors match your active filters'
                  }
                  description={
                    doctors.length === 0
                      ? 'Add your first doctor so patients can see your care team when they scan your clinic QR code.'
                      : 'No doctors match the current search or filter criteria. Adjust your filters or clear them to view your full roster.'
                  }
                />
                {doctors.length === 0 && !isBranchSession ? (
                  <div className="pb-6 text-center">
                    <Button
                      type="button"
                      onClick={openAddDoctor}
                      className="rounded-xl bg-gradient-to-r from-[#172C83] via-[#315CEB] to-[#087DE5] text-xs font-semibold text-white"
                    >
                      <Plus className="mr-1.5 h-4 w-4" />
                      Add Your First Doctor
                    </Button>
                  </div>
                ) : hasActiveDoctorFilters ? (
                  <div className="pb-6 text-center">
                    <Button
                      type="button"
                      variant="outline"
                      onClick={clearDoctorFilters}
                      className="rounded-xl border-[#D8E2F2] text-xs font-semibold text-[#172C83] hover:bg-[#EAF3FF]"
                      data-testid="button-empty-clear-doctor-filters"
                    >
                      <X className="mr-1.5 h-3.5 w-3.5" />
                      Clear Filters
                    </Button>
                  </div>
                ) : null}
              </div>
            ) : (
              <div className="divide-y divide-[#E6ECF7]" data-testid="list-doctors">
                {filteredDoctors.map((doc) => {
                  const slotWindows = summarizeUniqueSlotWindows(doc.slots || []);
                  const upcomingUnavails = doc.upcomingUnavailabilities || [];
                  const docOverlaps = getDoctorCrossClinicOverlaps(doc);
                  const overlapTooltip = docOverlaps
                    .map(
                      (o) =>
                        `${o.dayOfWeek} ${formatSlotRange(o.overlapStartTime, o.overlapEndTime)}: ${o.clinicA.branchName} & ${o.clinicB.branchName}`,
                    )
                    .join('\n');
                  return (
                    <div
                      key={doc.id}
                      className="flex flex-col gap-4 px-5 py-4 transition-colors hover:bg-[#FAFBFD] lg:flex-row lg:items-center lg:justify-between"
                      data-testid={`doctor-row-${doc.id}`}
                    >
                      <div className="min-w-0 flex-1 space-y-1.5">
                        <div className="flex flex-wrap items-center gap-2">
                          <span className="text-[15px] font-bold text-[#172B4D]">
                            {formatDoctorName(doc)}
                          </span>
                          <span className="rounded-full bg-[#EAF3FF] px-2.5 py-0.5 text-[11px] font-semibold text-[#172C83]">
                            {doc.specialization}
                          </span>
                          <StatusPill tone={doc.status === 'active' ? 'active' : 'expired'}>
                            {doc.status}
                          </StatusPill>
                          <DoctorPortalStatusBadge
                            status={doc.portalLinkStatus}
                            testId={`badge-doctor-portal-status-${doc.id}`}
                          />
                          {docOverlaps.length > 0 && (
                            <span
                              className="inline-flex items-center gap-1 rounded-full border border-amber-200 bg-amber-50 px-2.5 py-0.5 text-[11px] font-bold text-amber-800"
                              title={overlapTooltip}
                              data-testid={`badge-doctor-overlap-${doc.id}`}
                            >
                              <AlertTriangle className="h-3 w-3 text-amber-600" />
                              {docOverlaps.length === 1
                                ? 'Schedule overlap'
                                : `${docOverlaps.length} schedule overlaps`}
                            </span>
                          )}
                          {upcomingUnavails.length > 0 && (
                            <span
                              className="inline-flex items-center gap-1 rounded-full bg-rose-50 px-2.5 py-0.5 text-[11px] font-bold text-rose-700"
                              data-testid={`badge-doctor-unavail-${doc.id}`}
                            >
                              <CalendarOff className="h-3 w-3" />
                              {upcomingUnavails.length === 1
                                ? `Unavailable ${formatIsoDateShort(upcomingUnavails[0].date)}${upcomingUnavails[0].isFullDay ? ' (Full Day)' : ''}`
                                : `${upcomingUnavails.length} upcoming unavailable dates`}
                            </span>
                          )}
                        </div>

                        <div className="flex flex-wrap items-center gap-x-4 gap-y-1 text-xs text-[#718096]">
                          {doc.qualification && <span>{doc.qualification}</span>}
                          {doc.registrationNumber && (
                            <span className="font-mono text-[11px] text-[#4A5975]">
                              Reg: {doc.registrationNumber}
                            </span>
                          )}
                          {doc.experienceYears != null && (
                            <span>{doc.experienceYears} yrs experience</span>
                          )}
                          {doc.consultationFee != null && (
                            <span className="inline-flex items-center font-semibold text-[#172B4D]">
                              <IndianRupee className="h-3 w-3" />
                              {doc.consultationFee}
                            </span>
                          )}
                          {doc.avgConsultationMinutes != null && (
                            <span className="inline-flex items-center gap-1">
                              <Clock className="h-3 w-3" />
                              {doc.avgConsultationMinutes} min/visit
                            </span>
                          )}
                        </div>

                        {/* Per-clinic mappings (Group admin) OR single schedule summary */}
                        {isGroup && !isBranchSession && doc.branchMappings && doc.branchMappings.length > 0 ? (
                          <div className="flex flex-wrap items-center gap-1.5 pt-0.5 text-[11px]">
                            {doc.branchMappings.map((m) => (
                              <span
                                key={m.branchId}
                                className="inline-flex items-center gap-1.5 rounded-lg border border-[#DCE6F7] bg-[#F8FAFE] px-2.5 py-1 text-[#172C83]"
                                data-testid={`badge-doctor-mapping-${doc.id}-${m.branchId}`}
                              >
                                <MapPin className="h-3 w-3 text-[#315CEB]" />
                                <span className="font-bold">{m.branchName}</span>
                                <span className="text-[#718096]">·</span>
                                <span className="font-medium text-[#4A5975]">
                                  {m.clinicDays?.length > 0
                                    ? `${m.clinicDays.join(', ')} (${m.slots.length} slot${m.slots.length === 1 ? '' : 's'})`
                                    : 'No slots yet'}
                                </span>
                              </span>
                            ))}
                          </div>
                        ) : (doc.clinicDays?.length > 0 || slotWindows.length > 0) && (
                          <div className="flex flex-wrap items-center gap-1.5 pt-0.5 text-[11px]">
                            {doc.clinicDays?.length > 0 && (
                              <span className="inline-flex items-center gap-1 rounded-lg bg-[#F4F7FC] px-2 py-0.5 font-semibold text-[#172C83]">
                                <Calendar className="h-3 w-3 text-[#315CEB]" />
                                {doc.clinicDays.join(', ')}
                              </span>
                            )}
                            {slotWindows.length > 0 ? (
                              slotWindows.slice(0, 3).map((win) => (
                                <span
                                  key={win}
                                  className="inline-flex items-center gap-1 rounded-lg border border-[#DCE6F7] bg-white px-2 py-0.5 font-medium text-[#4A5975]"
                                >
                                  <Clock className="h-2.5 w-2.5 text-[#315CEB]" />
                                  {win}
                                </span>
                              ))
                            ) : doc.clinicStartTime && doc.clinicEndTime ? (
                              <span className="inline-flex items-center gap-1 rounded-lg border border-[#DCE6F7] bg-white px-2 py-0.5 font-medium text-[#4A5975]">
                                <Clock className="h-2.5 w-2.5 text-[#315CEB]" />
                                {formatSlotRange(doc.clinicStartTime, doc.clinicEndTime)}
                              </span>
                            ) : null}
                            {slotWindows.length > 3 && (
                              <span className="text-[10px] font-semibold text-[#718096]">
                                +{slotWindows.length - 3} more
                              </span>
                            )}
                          </div>
                        )}

                        <div className="flex flex-wrap items-center gap-x-4 gap-y-1 text-[11px] text-[#718096]">
                          {(!isGroup || isBranchSession) && doc.branchName && (
                            <span className="inline-flex items-center gap-1 font-semibold text-[#315CEB]">
                              <MapPin className="h-3 w-3" />
                              {doc.branchName}
                            </span>
                          )}
                          {doc.phone && (
                            <span className="inline-flex items-center gap-1">
                              <Phone className="h-3 w-3" />
                              {doc.phone}
                            </span>
                          )}
                          {doc.email && (
                            <span className="inline-flex items-center gap-1">
                              <Mail className="h-3 w-3" />
                              {doc.email}
                            </span>
                          )}
                        </div>
                      </div>

                      <div className="flex shrink-0 flex-wrap items-center gap-2">
                        {!isBranchSession && doc.portalLinkStatus !== 'accepted' && (
                          <Button
                            type="button"
                            variant="outline"
                            size="sm"
                            disabled={!doc.phone || invitingDoctorId === doc.id}
                            title={
                              doc.phone
                                ? 'Send or resend Doctor Portal activation invite'
                                : 'Add a mobile number for this doctor first'
                            }
                            onClick={() => handleInviteDoctor(doc)}
                            className="h-8 rounded-lg border-[#B5CEFA] bg-[#F0F6FF] text-xs font-semibold text-[#172C83] hover:bg-[#E2EEFF]"
                            data-testid={`button-invite-doctor-${doc.id}`}
                          >
                            {invitingDoctorId === doc.id ? (
                              <Loader2 className="mr-1.5 h-3.5 w-3.5 animate-spin" />
                            ) : (
                              <Send className="mr-1.5 h-3.5 w-3.5" />
                            )}
                            {doc.portalLinkStatus && doc.portalLinkStatus !== 'not_invited'
                              ? 'Resend Invite'
                              : 'Invite'}
                          </Button>
                        )}
                        <Button
                          type="button"
                          variant="outline"
                          size="sm"
                          onClick={() => setUnavailabilityDoctorId(doc.id)}
                          className="h-8 rounded-lg border-rose-200 bg-rose-50/40 text-xs font-semibold text-rose-700 hover:bg-rose-50"
                          data-testid={`button-doctor-availability-${doc.id}`}
                        >
                          <CalendarOff className="mr-1.5 h-3.5 w-3.5" />
                          Availability
                        </Button>
                        <Button
                          type="button"
                          variant="outline"
                          size="sm"
                          onClick={() => setQrModalDoctorId(doc.id)}
                          className="h-8 rounded-lg border-[#D8E2F2] bg-[#F4F8FF] text-xs font-semibold text-[#172C83] hover:bg-[#EAF3FF]"
                          data-testid={`button-doctor-qr-${doc.id}`}
                        >
                          <QrCode className="mr-1.5 h-3.5 w-3.5" />
                          QR Code
                        </Button>
                        <Button
                          type="button"
                          variant="outline"
                          size="sm"
                          onClick={() => openEditDoctor(doc)}
                          className="h-8 rounded-lg border-[#D8E2F2] text-xs font-semibold text-[#172B4D]"
                          data-testid={`button-edit-doctor-${doc.id}`}
                        >
                          <Edit3 className="mr-1.5 h-3.5 w-3.5" />
                          {isBranchSession ? 'Slots' : 'Edit'}
                        </Button>
                        {!isBranchSession &&
                          (doc.status === 'active' ? (
                            <Button
                              type="button"
                              variant="outline"
                              size="sm"
                              disabled={updatingDoctorStatusId === doc.id}
                              onClick={() => setDoctorPendingDeactivate(doc)}
                              className="h-8 rounded-lg border-amber-200 bg-amber-50/40 text-xs font-semibold text-amber-800 hover:bg-amber-50 hover:text-amber-900"
                              data-testid={`button-mark-inactive-doctor-${doc.id}`}
                            >
                              {updatingDoctorStatusId === doc.id ? (
                                <Loader2 className="mr-1.5 h-3.5 w-3.5 animate-spin" />
                              ) : (
                                <UserX className="mr-1.5 h-3.5 w-3.5" />
                              )}
                              Mark Inactive
                            </Button>
                          ) : (
                            <Button
                              type="button"
                              variant="outline"
                              size="sm"
                              disabled={updatingDoctorStatusId === doc.id}
                              onClick={() => handleUpdateDoctorStatus(doc, 'active')}
                              className="h-8 rounded-lg border-emerald-200 bg-emerald-50/40 text-xs font-semibold text-emerald-700 hover:bg-emerald-50 hover:text-emerald-800"
                              data-testid={`button-mark-active-doctor-${doc.id}`}
                            >
                              {updatingDoctorStatusId === doc.id ? (
                                <Loader2 className="mr-1.5 h-3.5 w-3.5 animate-spin" />
                              ) : (
                                <UserCheck className="mr-1.5 h-3.5 w-3.5" />
                              )}
                              Mark Active
                            </Button>
                          ))}
                      </div>
                    </div>
                  );
                })}
              </div>
            )}
          </Panel>
        </div>
      ) : isTokensRoute ? (
        <TokensBookingsView mode="clinic" me={me} branches={branches} doctors={doctors} />
      ) : isPatientsRoute ? (
        <ClinicPatientsView me={me} branches={branches} doctors={doctors} />
      ) : isReportsRoute ? (
        <ClinicReportsView me={me} branches={branches} doctors={doctors} />
      ) : isNotificationsRoute ? (
        <ClinicNotificationsView
          clinicName={clinic.clinicName}
          scopedBranch={scopedBranch}
          onBackToQueue={() => {
            setActiveTab('queue');
            setLocation('/clinic-portal/queue');
          }}
          onNavigate={(href) => {
            if (href === '/clinic-portal/queue') {
              setActiveTab('queue');
              setLocation('/clinic-portal/queue');
            } else {
              setLocation(href);
            }
          }}
        />
      ) : isSupportRoute ? (
        <ClinicSupportView
          clinicName={clinic.clinicName}
          branchName={scopedBranch?.branchName ?? null}
          initialTicketPrefill={supportTicketPrefill}
          onConsumeTicketPrefill={handleConsumeSupportTicketPrefill}
        />
      ) : isFeedbackRoute ? (
        <PortalFeedbackSection
          role="clinic"
          theme="royal"
          contextLabel={
            isBranchSession && scopedBranch
              ? `${clinic.clinicName} · ${scopedBranch.branchName}`
              : clinic.clinicName
          }
          refreshSignal={feedbackRefreshSignal}
          onUnauthorized={() => setLocation('/clinic-login')}
        />
      ) : isFrontDeskRoute ? (
        <ClinicFrontDeskPanel
          me={me}
          doctors={doctors}
          branches={branches}
        />
      ) : isSettingsRoute ? (
        <div className="mx-auto max-w-3xl space-y-6" data-testid="clinic-settings-section">
          {isBranchSession && scopedBranch ? (
            <>
              <EarlyQueueStartPreferencesCard
                bufferMinutes={clinic.earlyQueueStartBufferMinutes ?? 30}
                defaultBufferMinutes={clinic.defaultEarlyQueueStartBufferMinutes ?? 30}
                readOnly
                readOnlyNote={`Managed by the ${clinic.clinicName} Group Admin. All branches share this early queue start window.`}
                testIdPrefix="clinic-early-queue-start"
              />
              <KioskResetPreferencesCard
                title={`Check-In Kiosk Auto-Reset — ${scopedBranch.branchName}`}
                subtitle="Override how long confirmation and error messages stay on screen at this branch's Check-In Kiosk, or inherit the clinic default."
                allowInheritDefault
                successResetSeconds={
                  scopedBranch.effectiveKioskSuccessResetSeconds ??
                  clinic.kioskSuccessResetSeconds ??
                  8
                }
                errorResetSeconds={
                  scopedBranch.effectiveKioskErrorResetSeconds ??
                  clinic.kioskErrorResetSeconds ??
                  6
                }
                overrideSuccessResetSeconds={scopedBranch.kioskSuccessResetSeconds ?? null}
                overrideErrorResetSeconds={scopedBranch.kioskErrorResetSeconds ?? null}
                inheritedSuccessResetSeconds={clinic.kioskSuccessResetSeconds ?? 8}
                inheritedErrorResetSeconds={clinic.kioskErrorResetSeconds ?? 6}
                defaultSuccessResetSeconds={clinic.defaultKioskSuccessResetSeconds ?? 8}
                defaultErrorResetSeconds={clinic.defaultKioskErrorResetSeconds ?? 6}
                testIdPrefix="clinic-kiosk-reset"
                onSave={async (payload) => {
                  const res = await clinicApi.updateProfile(payload);
                  setMe((prev) =>
                    prev
                      ? {
                          ...prev,
                          clinic: res.clinic,
                          branch: res.branch ?? prev.branch,
                        }
                      : prev,
                  );
                  return { message: res.message };
                }}
              />
              <DailySummaryPreferencesCard
                title={`Daily OPD Summary — ${scopedBranch.branchName}`}
                subtitle="Receive an end-of-day digest of OPDs run, doctor breakdown, and token status for this branch."
                recipientEmail={scopedBranch.email}
                missingEmailNote="No branch email is saved for this location. Ask your Group Admin to add a branch email to receive branch-specific daily summaries."
                sharedGroupEmailNote={
                  scopedBranch.email &&
                  clinic.email &&
                  scopedBranch.email.trim().toLowerCase() === clinic.email.trim().toLowerCase()
                    ? `This branch shares the group email (${clinic.email}), so it is covered by the consolidated group daily summary.`
                    : null
                }
                enabled={scopedBranch.dailySummaryEnabled ?? true}
                preferredHourIst={scopedBranch.dailySummaryHourIst ?? null}
                defaultHourIst={scopedBranch.defaultDailySummaryHourIst ?? 20}
                testIdPrefix="clinic-daily-summary"
                onSave={async (payload) => {
                  const res = await clinicApi.updateProfile(payload);
                  setMe((prev) =>
                    prev
                      ? {
                          ...prev,
                          clinic: res.clinic,
                          branch: res.branch ?? prev.branch,
                        }
                      : prev,
                  );
                  return { message: res.message };
                }}
              />
            </>
          ) : (
            <>
              <EarlyQueueStartPreferencesCard
                bufferMinutes={clinic.earlyQueueStartBufferMinutes ?? 30}
                defaultBufferMinutes={clinic.defaultEarlyQueueStartBufferMinutes ?? 30}
                testIdPrefix="clinic-early-queue-start"
                onSave={async (earlyQueueStartBufferMinutes) => {
                  const res = await clinicApi.updateProfile({ earlyQueueStartBufferMinutes });
                  setMe((prev) =>
                    prev
                      ? {
                          ...prev,
                          clinic: res.clinic,
                        }
                      : prev,
                  );
                  return { message: res.message };
                }}
              />

              <KioskResetPreferencesCard
                title={
                  isGroup
                    ? 'Default Check-In Kiosk Auto-Reset'
                    : 'Check-In Kiosk Auto-Reset'
                }
                subtitle={
                  isGroup
                    ? 'Set the default confirmation and error wait times shared by all branches unless a branch has its own override below.'
                    : 'Control how long confirmation and error messages stay on screen before resetting for the next patient.'
                }
                successResetSeconds={clinic.kioskSuccessResetSeconds ?? 8}
                errorResetSeconds={clinic.kioskErrorResetSeconds ?? 6}
                defaultSuccessResetSeconds={clinic.defaultKioskSuccessResetSeconds ?? 8}
                defaultErrorResetSeconds={clinic.defaultKioskErrorResetSeconds ?? 6}
                testIdPrefix="clinic-kiosk-reset"
                onSave={async (payload) => {
                  const res = await clinicApi.updateProfile(payload);
                  setMe((prev) =>
                    prev
                      ? {
                          ...prev,
                          clinic: res.clinic,
                        }
                      : prev,
                  );
                  return { message: res.message };
                }}
              />

              {isGroup && branches.length > 0 && (
                <div className="space-y-3" data-testid="group-branch-kiosk-reset-preferences">
                  <div>
                    <h3 className="text-sm font-extrabold text-[#172B4D]">
                      Per-Branch Check-In Kiosk Overrides
                    </h3>
                    <p className="text-xs text-[#4A5975]">
                      Customize kiosk confirmation and error auto-reset wait times for individual
                      locations. Branches without an override automatically inherit the clinic
                      default above.
                    </p>
                  </div>
                  <div className="space-y-4">
                    {branches.map((br) => (
                      <KioskResetPreferencesCard
                        key={br.id}
                        compact
                        allowInheritDefault
                        title={br.branchName}
                        subtitle={[br.city, br.branchCode ? `Code: ${br.branchCode}` : null]
                          .filter(Boolean)
                          .join(' · ')}
                        successResetSeconds={
                          br.effectiveKioskSuccessResetSeconds ??
                          clinic.kioskSuccessResetSeconds ??
                          8
                        }
                        errorResetSeconds={
                          br.effectiveKioskErrorResetSeconds ??
                          clinic.kioskErrorResetSeconds ??
                          6
                        }
                        overrideSuccessResetSeconds={br.kioskSuccessResetSeconds ?? null}
                        overrideErrorResetSeconds={br.kioskErrorResetSeconds ?? null}
                        inheritedSuccessResetSeconds={clinic.kioskSuccessResetSeconds ?? 8}
                        inheritedErrorResetSeconds={clinic.kioskErrorResetSeconds ?? 6}
                        defaultSuccessResetSeconds={clinic.defaultKioskSuccessResetSeconds ?? 8}
                        defaultErrorResetSeconds={clinic.defaultKioskErrorResetSeconds ?? 6}
                        testIdPrefix={`branch-kiosk-reset-${br.id}`}
                        onSave={async (payload) => {
                          const res = await clinicApi.updateBranchPreferences(br.id, payload);
                          setBranches((prev) =>
                            prev.map((item) => (item.id === br.id ? res.branch : item)),
                          );
                          return { message: res.message };
                        }}
                      />
                    ))}
                  </div>
                </div>
              )}

              <DailySummaryPreferencesCard
                title={
                  isGroup
                    ? `Group Daily OPD Summary — ${clinic.clinicName}`
                    : `Daily OPD Summary — ${clinic.clinicName}`
                }
                subtitle={
                  isGroup
                    ? 'Receive a consolidated end-of-day digest across all active branches, OPDs, and tokens.'
                    : 'Receive an end-of-day digest of OPDs run, doctors on duty, and token outcomes.'
                }
                recipientEmail={clinic.email}
                enabled={clinic.dailySummaryEnabled ?? true}
                preferredHourIst={clinic.dailySummaryHourIst ?? null}
                defaultHourIst={clinic.defaultDailySummaryHourIst ?? 20}
                testIdPrefix="clinic-daily-summary"
                onSave={async (payload) => {
                  const res = await clinicApi.updateProfile(payload);
                  setMe((prev) =>
                    prev
                      ? {
                          ...prev,
                          clinic: res.clinic,
                        }
                      : prev,
                  );
                  return { message: res.message };
                }}
              />

              {isGroup && branches.length > 0 && (
                <div className="space-y-3" data-testid="group-branch-summary-preferences">
                  <div>
                    <h3 className="text-sm font-extrabold text-[#172B4D]">
                      Individual Branch Daily Summaries
                    </h3>
                    <p className="text-xs text-[#4A5975]">
                      Branches with their own distinct email address receive a branch-specific daily summary.
                      You can adjust each branch&apos;s delivery hour or opt out individually.
                    </p>
                  </div>
                  <div className="space-y-4">
                    {branches.map((br) => {
                      const groupEmailNorm = (clinic.email || '').trim().toLowerCase();
                      const brEmail = (br.email || '').trim();
                      const sharesGroupEmail =
                        Boolean(brEmail) && Boolean(groupEmailNorm) && brEmail.toLowerCase() === groupEmailNorm;
                      return (
                        <DailySummaryPreferencesCard
                          key={br.id}
                          compact
                          title={br.branchName}
                          subtitle={[br.city, br.branchCode ? `Code: ${br.branchCode}` : null]
                            .filter(Boolean)
                            .join(' · ')}
                          recipientEmail={br.email}
                          missingEmailNote="Add a distinct email address to this branch under Clinics & Logins to send a branch-specific digest."
                          sharedGroupEmailNote={
                            sharesGroupEmail
                              ? `Uses the same email as the group (${clinic.email}), so it is included in the consolidated group summary instead of a separate branch email.`
                              : null
                          }
                          enabled={br.dailySummaryEnabled ?? true}
                          preferredHourIst={br.dailySummaryHourIst ?? null}
                          defaultHourIst={br.defaultDailySummaryHourIst ?? 20}
                          testIdPrefix={`branch-daily-summary-${br.id}`}
                          onSave={async (payload) => {
                            const res = await clinicApi.updateBranchPreferences(br.id, payload);
                            setBranches((prev) =>
                              prev.map((item) => (item.id === br.id ? res.branch : item)),
                            );
                            return { message: res.message };
                          }}
                        />
                      );
                    })}
                  </div>
                </div>
              )}
            </>
          )}
        </div>
      ) : isChangePasswordRoute ? (
        <PortalChangePasswordSection
          portalLabel="Clinic Portal"
          accountLabel={
            isBranchSession && scopedBranch
              ? `${scopedBranch.branchName} (${clinic.clinicName})`
              : clinic.clinicName
          }
          accountDetail={
            isBranchSession && scopedBranch
              ? [scopedBranch.loginId ? `Clinic ID: ${scopedBranch.loginId}` : null, scopedBranch.email || scopedBranch.phone]
                  .filter(Boolean)
                  .join(' · ')
              : [clinic.phone, clinic.email].filter(Boolean).join(' · ')
          }
          onSubmitPassword={(payload) => changeClinicPassword(payload, me.csrfToken)}
          onUnauthorized={() => setLocation('/clinic-login')}
        />
      ) : isPlanTopupsLogsRoute ? (
        <div className="space-y-4" data-testid="clinic-plan-topups-logs-view">
          <div className="flex flex-wrap items-center justify-between gap-3 rounded-2xl border border-[#DCE6F7] bg-white/95 px-4 py-3 shadow-xs">
            <div className="flex items-center gap-3">
              <Button
                type="button"
                variant="outline"
                size="sm"
                onClick={() => setLocation('/clinic-portal/plan-topups')}
                data-testid="button-back-to-plan-topups"
                className="h-9 rounded-xl border-[#DCE6F7] bg-white px-3 text-xs font-bold text-[#172C83] hover:bg-[#EEF4FF]"
              >
                <ArrowLeft className="mr-1.5 h-3.5 w-3.5" />
                Back to Plan &amp; Top-Ups
              </Button>
              <div className="hidden h-5 w-px bg-[#DCE6F7] sm:block" />
              <div className="text-xs text-[#5F6F86]">
                Showing clinic-wide SMS &amp; Email delivery logs for{' '}
                <span className="font-bold text-[#172B4D]">
                  {effectiveQuotaUsage?.usageMonthLabel || quotaMonth}
                </span>
              </div>
            </div>
          </div>
          <ClinicDeliveryLogsPanel
            selectedMonth={quotaMonth}
            onMonthChange={setQuotaMonth}
          />
        </div>
      ) : isPlanTopupsRoute ? (
        <ClinicPlanTopupsView
          clinic={clinic}
          stats={me.stats}
          quotaUsage={effectiveQuotaUsage}
          loading={loadingQuota && !effectiveQuotaUsage}
          selectedMonth={quotaMonth}
          onMonthChange={setQuotaMonth}
          isBranchSession={isBranchSession}
          onRequestTopup={!isBranchSession ? openTopupRequestDialog : undefined}
          onOpenDeliveryLogs={() => setLocation('/clinic-portal/plan-topups/logs')}
          onViewSupportTickets={() => setLocation('/clinic-portal/support')}
          onEnquirePlan={handleEnquirePlan}
        />
      ) : (
      <div className="space-y-5">
        {/* Welcome / Onboarding Banner */}
        <section
          className="overflow-hidden rounded-[22px] border border-white/35 bg-gradient-to-br from-[#172C83]/95 via-[#2647B8]/92 to-[#087DE5]/92 p-5 text-white shadow-[0_20px_48px_-20px_rgba(23,44,131,0.52)] backdrop-blur-md sm:p-6"
          data-testid="clinic-onboarding-banner"
        >
          <div className="flex flex-col gap-4 lg:flex-row lg:items-center lg:justify-between">
            <div>
              <div className="text-[11px] font-bold uppercase tracking-[0.16em] text-white/80">
                {isBranchSession && scopedBranch
                  ? `${clinic.clinicName} · Individual Clinic Portal`
                  : `Clinic Onboarding Dashboard · ${completedStepCount} of ${onboardingSteps.length} ready`}
              </div>
              <h1 className="mt-1 text-xl font-extrabold tracking-tight sm:text-2xl">
                Welcome, {isBranchSession && scopedBranch ? scopedBranch.branchName : clinic.clinicName}
              </h1>
              <p className="mt-1 max-w-2xl text-xs text-white/85 sm:text-[13px]">
                {isBranchSession && scopedBranch
                  ? `Manage doctors mapped to ${scopedBranch.branchName}, update per-clinic slots and unavailability, and download your clinic and doctor QR codes.`
                  : `Add your doctors, configure ${isGroup ? 'your clinic branches, per-clinic doctor schedules, and individual clinic logins' : 'your clinic profile'}, and download your branded DigiQ QR code to share with patients.`}
              </p>
            </div>
            <div className="flex flex-wrap items-center gap-2">
              {!isBranchSession && (
                <Button
                  type="button"
                  onClick={openAddDoctor}
                  className="h-10 rounded-xl bg-white text-xs font-bold text-[#172C83] shadow-sm hover:bg-white/95"
                  data-testid="button-banner-add-doctor"
                >
                  <Plus className="mr-1.5 h-4 w-4" />
                  Add Doctor
                </Button>
              )}
              <Button
                type="button"
                variant="outline"
                onClick={() => setActiveTab('qr')}
                className="h-10 rounded-xl border-white/30 bg-white/10 text-xs font-bold text-white hover:bg-white/20 hover:text-white"
                data-testid="button-banner-view-qr"
              >
                <QrCode className="mr-1.5 h-4 w-4" />
                Get Clinic QR
              </Button>
            </div>
          </div>

          {/* Checklist pills */}
          <div className="mt-4 grid gap-2 sm:grid-cols-2 lg:grid-cols-4">
            {onboardingSteps.map((step) => (
              <button
                key={step.key}
                type="button"
                disabled={!step.action}
                onClick={() => step.action?.()}
                className={cn(
                  'flex items-center gap-2 rounded-xl border px-3 py-2 text-left text-xs font-semibold transition-colors',
                  step.done
                    ? 'border-emerald-300/35 bg-emerald-400/15 text-white'
                    : 'border-white/20 bg-white/10 text-white/95 hover:bg-white/20',
                )}
              >
                <CheckCircle2
                  className={cn(
                    'h-4 w-4 shrink-0',
                    step.done ? 'text-emerald-300' : 'text-white/50',
                  )}
                />
                <span className="truncate">{step.label}</span>
              </button>
            ))}
          </div>
        </section>

        {/* Main Workspace Tabs */}
        <Tabs value={activeTab} onValueChange={setActiveTab} className="space-y-5">
          <TabsList className="portal-glass-pill h-auto w-full flex-wrap justify-start gap-1.5 rounded-2xl p-1.5 sm:w-auto">
            <TabsTrigger
              value="dashboard"
              className="rounded-xl px-4 py-2 text-xs font-bold text-[#4A5975] data-[state=active]:bg-gradient-to-r data-[state=active]:from-[#172C83] data-[state=active]:to-[#087DE5] data-[state=active]:text-white data-[state=active]:shadow-sm"
              data-testid="tab-dashboard"
            >
              <LayoutDashboard className="mr-1.5 h-3.5 w-3.5" />
              Dashboard
            </TabsTrigger>
            <TabsTrigger
              value="queue"
              className="rounded-xl px-4 py-2 text-xs font-bold text-[#4A5975] data-[state=active]:bg-gradient-to-r data-[state=active]:from-[#172C83] data-[state=active]:to-[#087DE5] data-[state=active]:text-white data-[state=active]:shadow-sm"
              data-testid="tab-queue"
            >
              <ListOrdered className="mr-1.5 h-3.5 w-3.5" />
              Queue Management
            </TabsTrigger>
            <TabsTrigger
              value="qr"
              className="rounded-xl px-4 py-2 text-xs font-bold text-[#4A5975] data-[state=active]:bg-gradient-to-r data-[state=active]:from-[#172C83] data-[state=active]:to-[#087DE5] data-[state=active]:text-white data-[state=active]:shadow-sm"
              data-testid="tab-qr-inline"
            >
              <QrCode className="mr-1.5 h-3.5 w-3.5" />
              Branded QR Code
            </TabsTrigger>
            {!isBranchSession && (
              <TabsTrigger
                value="branches"
                className="rounded-xl px-4 py-2 text-xs font-bold text-[#4A5975] data-[state=active]:bg-gradient-to-r data-[state=active]:from-[#172C83] data-[state=active]:to-[#087DE5] data-[state=active]:text-white data-[state=active]:shadow-sm"
                data-testid="tab-branches-inline"
              >
                {isGroup ? (
                  <>
                    <Network className="mr-1.5 h-3.5 w-3.5" />
                    Clinics & Logins ({branches.length})
                  </>
                ) : (
                  <>
                    <MapPin className="mr-1.5 h-3.5 w-3.5" />
                    Clinic Address
                  </>
                )}
              </TabsTrigger>
            )}
          </TabsList>

          {/* TAB 0: CLINIC ADMIN DASHBOARD */}
          <TabsContent value="dashboard" className="space-y-6">
            <ClinicDashboardView
              me={me}
              branches={branches}
              onOpenQueueSlot={handleOpenQueueSlot}
              onOpenQueueTab={() => setActiveTab('queue')}
              onJumpToDoctors={handleJumpToDoctors}
            />
            <QuotaUsageSection
              quotaUsage={effectiveQuotaUsage}
              loading={loadingQuota && !effectiveQuotaUsage}
              selectedMonth={quotaMonth}
              onMonthChange={setQuotaMonth}
              mode="clinic"
              isBranchSession={isBranchSession}
              onRequestTopup={!isBranchSession ? openTopupRequestDialog : undefined}
              onViewSupportTickets={() => setLocation('/clinic-portal/support')}
            />
            <ClinicDeliveryLogsPanel
              selectedMonth={quotaMonth}
              onMonthChange={setQuotaMonth}
            />
          </TabsContent>

          {/* TAB 1: QUEUE MANAGEMENT */}
          <TabsContent value="queue">
            <ClinicQueueWorkspace
              me={me}
              doctors={doctors}
              branches={branches}
              initialSelection={queueSelection}
            />
          </TabsContent>

          {/* TAB 1B: OPD ROOMS & TOKEN CODES */}
          <TabsContent value="rooms">
            <ClinicOpdRoomsPanel
              me={me}
              branches={branches}
              rooms={rooms}
              loadingRooms={loadingRooms}
              onRoomsChanged={loadRooms}
              onProfileChanged={async () => {
                await loadSession();
              }}
            />
          </TabsContent>

          {/* TAB 1: BRANDED QR CODE */}
          <TabsContent value="qr">
            <ClinicQrCard
              clinic={clinic}
              branches={branches}
              doctors={doctors}
              activeDoctorCount={activeDoctorCount}
              lockedBranch={scopedBranch}
            />
          </TabsContent>

          {/* TAB 3: BRANCHES & ADDRESSES */}
          <TabsContent value="branches">
            {isGroup ? (
              <Panel
                title="Clinic Branches & Addresses"
                subtitle="Manage multiple locations for your Group clinic and assign doctors to specific branches."
                actions={
                  <Button
                    type="button"
                    onClick={openAddBranch}
                    className="h-9 rounded-xl bg-gradient-to-r from-[#172C83] via-[#315CEB] to-[#087DE5] text-xs font-semibold text-white hover:opacity-95"
                    data-testid="button-add-branch"
                  >
                    <Plus className="mr-1.5 h-4 w-4" />
                    Add Branch
                  </Button>
                }
              >
                {loadingBranches ? (
                  <div className="flex items-center justify-center py-14 text-sm text-[#718096]">
                    <Loader2 className="mr-2 h-5 w-5 animate-spin text-[#315CEB]" />
                    Loading branches...
                  </div>
                ) : branches.length === 0 ? (
                  <div className="py-6">
                    <EmptyState
                      icon={<Network className="h-6 w-6" />}
                      title="No branches configured yet"
                      description="Add each location of your clinic group so patients can choose a branch and you can generate branch-specific QR codes."
                    />
                    <div className="pb-6 text-center">
                      <Button
                        type="button"
                        onClick={openAddBranch}
                        className="rounded-xl bg-gradient-to-r from-[#172C83] via-[#315CEB] to-[#087DE5] text-xs font-semibold text-white"
                      >
                        <Plus className="mr-1.5 h-4 w-4" />
                        Add First Branch
                      </Button>
                    </div>
                  </div>
                ) : (
                  <div className="grid gap-4 p-5 md:grid-cols-2" data-testid="list-branches">
                    {branches.map((branch) => (
                      <div
                        key={branch.id}
                        className={cn(
                          'portal-glass-tile portal-glass-hover flex flex-col justify-between rounded-2xl p-5',
                          branch.isPrimary
                            ? 'border-[#315CEB]/45 ring-1 ring-[#315CEB]/18'
                            : 'border-white/85',
                        )}
                        data-testid={`branch-card-${branch.id}`}
                      >
                        <div>
                          <div className="flex items-start justify-between gap-2">
                            <div>
                              <div className="flex flex-wrap items-center gap-2">
                                <h3 className="text-[15px] font-bold text-[#172B4D]">
                                  {branch.branchName}
                                </h3>
                                {branch.isPrimary && (
                                  <span className="inline-flex items-center gap-1 rounded-full bg-[#EAF3FF] px-2.5 py-0.5 text-[10px] font-bold uppercase tracking-wider text-[#172C83]">
                                    <Star className="h-2.5 w-2.5 fill-current" />
                                    Primary
                                  </span>
                                )}
                                {branch.branchCode && (
                                  <span className="rounded-md bg-[#F4F7FC] px-2 py-0.5 font-mono text-[11px] font-semibold text-[#4A5975]">
                                    {branch.branchCode}
                                  </span>
                                )}
                              </div>
                            </div>
                            <StatusPill tone={branch.status === 'active' ? 'active' : 'expired'}>
                              {branch.status}
                            </StatusPill>
                          </div>

                          <div className="mt-3 flex items-start gap-2 text-xs text-[#4A5975]">
                            <MapPin className="mt-0.5 h-3.5 w-3.5 shrink-0 text-[#315CEB]" />
                            <div>
                              <div>{branch.addressLine1}</div>
                              {branch.addressLine2 && <div>{branch.addressLine2}</div>}
                              <div className="mt-0.5 font-medium text-[#172B4D]">
                                {branch.city}, {branch.state} — {branch.pincode} ({branch.country})
                              </div>
                            </div>
                          </div>

                          <div className="mt-3 flex flex-wrap items-center gap-x-4 gap-y-1 text-[11px] text-[#718096]">
                            <span className="inline-flex items-center gap-1 font-semibold text-[#172B4D]">
                              <Stethoscope className="h-3 w-3 text-[#087DE5]" />
                              {branch.doctorCount} doctor{branch.doctorCount === 1 ? '' : 's'}
                            </span>
                            {branch.loginId && branch.hasPassword ? (
                              <span
                                className={cn(
                                  'inline-flex items-center gap-1 rounded-full px-2 py-0.5 font-mono text-[10px] font-bold',
                                  branch.loginEnabled
                                    ? 'bg-emerald-50 text-emerald-700'
                                    : 'bg-amber-50 text-amber-700',
                                )}
                                data-testid={`badge-branch-login-${branch.id}`}
                              >
                                <ShieldCheck className="h-3 w-3" />
                                {branch.loginEnabled ? `ID: ${branch.loginId}` : `Disabled (${branch.loginId})`}
                              </span>
                            ) : (
                              <span className="inline-flex items-center gap-1 rounded-full bg-[#F4F7FC] px-2 py-0.5 text-[10px] font-semibold text-[#718096]">
                                <KeyRound className="h-3 w-3" />
                                No individual login yet
                              </span>
                            )}
                            {branch.phone && (
                              <span className="inline-flex items-center gap-1">
                                <Phone className="h-3 w-3" />
                                {branch.phone}
                              </span>
                            )}
                            {branch.email && (
                              <span className="inline-flex items-center gap-1">
                                <Mail className="h-3 w-3" />
                                {branch.email}
                              </span>
                            )}
                          </div>
                        </div>

                        <div className="mt-4 flex flex-wrap items-center justify-between gap-2 border-t border-[#F1F5FB] pt-3">
                          {!branch.isPrimary ? (
                            <button
                              type="button"
                              onClick={() => handleSetPrimaryBranch(branch)}
                              className="text-xs font-semibold text-[#315CEB] hover:text-[#172C83]"
                              data-testid={`button-set-primary-${branch.id}`}
                            >
                              Set as primary
                            </button>
                          ) : (
                            <span className="text-[11px] font-medium text-[#718096]">
                              Main reception location
                            </span>
                          )}
                          <div className="flex flex-wrap items-center gap-2">
                            <Button
                              type="button"
                              variant="outline"
                              size="sm"
                              onClick={() => openBranchCredentials(branch)}
                              className="h-8 rounded-lg border-[#D8E2F2] bg-[#F4F8FF] text-xs font-semibold text-[#172C83] hover:bg-[#EAF3FF]"
                              data-testid={`button-branch-login-${branch.id}`}
                            >
                              <KeyRound className="mr-1.5 h-3.5 w-3.5" />
                              {branch.hasPassword ? 'Reset Login' : 'Clinic Login'}
                            </Button>
                            <Button
                              type="button"
                              variant="outline"
                              size="sm"
                              onClick={() => openEditBranch(branch)}
                              className="h-8 rounded-lg border-[#D8E2F2] text-xs font-semibold"
                              data-testid={`button-edit-branch-${branch.id}`}
                            >
                              <Edit3 className="mr-1.5 h-3.5 w-3.5" />
                              Edit
                            </Button>
                            <Button
                              type="button"
                              variant="outline"
                              size="sm"
                              disabled={deletingBranchId === branch.id}
                              onClick={() => handleDeleteBranch(branch)}
                              className="h-8 rounded-lg border-rose-200 text-xs font-semibold text-rose-600 hover:bg-rose-50 hover:text-rose-700"
                              data-testid={`button-delete-branch-${branch.id}`}
                            >
                              {deletingBranchId === branch.id ? (
                                <Loader2 className="h-3.5 w-3.5 animate-spin" />
                              ) : (
                                <Trash2 className="h-3.5 w-3.5" />
                              )}
                            </Button>
                          </div>
                        </div>
                      </div>
                    ))}
                  </div>
                )}
              </Panel>
            ) : (
              <Panel
                title="Registered Clinic Address"
                subtitle="Individual clinic accounts have a single primary practice location."
              >
                <div className="p-6">
                  <div className="flex items-start gap-3 rounded-2xl border border-[#E6ECF7] bg-[#F8FAFE] p-5">
                    <span className="grid h-10 w-10 shrink-0 place-items-center rounded-xl bg-[#EAF3FF] text-[#172C83]">
                      <Building2 className="h-5 w-5" />
                    </span>
                    <div className="space-y-1 text-sm">
                      <div className="font-bold text-[#172B4D]">{clinic.clinicName}</div>
                      {clinic.addressLine1 && (
                        <div className="text-[#4A5975]">{clinic.addressLine1}</div>
                      )}
                      {clinic.addressLine2 && (
                        <div className="text-[#4A5975]">{clinic.addressLine2}</div>
                      )}
                      <div className="font-medium text-[#172B4D]">
                        {[clinic.city, clinic.state, clinic.pincode].filter(Boolean).join(', ')}
                        {clinic.country ? ` (${clinic.country})` : ''}
                      </div>
                      <div className="pt-2 text-xs text-[#718096]">
                        Multi-branch management is available for Group clinic accounts.
                      </div>
                    </div>
                  </div>
                </div>
              </Panel>
            )}
          </TabsContent>
        </Tabs>
      </div>
      )}

      {/* DOCTOR UNAVAILABILITY DIALOG */}
      <DoctorUnavailabilityDialog
        doctor={unavailabilityDoctor}
        open={Boolean(unavailabilityDoctor)}
        onOpenChange={(open) => {
          if (!open) setUnavailabilityDoctorId(null);
        }}
        onDoctorUpdated={handleDoctorUpdated}
        lockedBranchId={scopedBranch?.id ?? null}
        lockedBranchName={scopedBranch?.branchName ?? null}
      />

      {/* QUICK DOCTOR QR CODE DIALOG */}
      <Dialog
        open={Boolean(qrModalDoctor)}
        onOpenChange={(open) => {
          if (!open) setQrModalDoctorId(null);
        }}
      >
        <DialogContent
          className="max-h-[92dvh] w-[calc(100vw-1.5rem)] max-w-[calc(100vw-1.5rem)] overflow-y-auto rounded-2xl p-4 sm:w-[calc(100vw-3rem)] sm:max-w-3xl sm:p-6 lg:max-w-5xl xl:max-w-[1120px]"
          data-testid="dialog-doctor-qr"
        >
          <DialogHeader className="pr-8 text-left">
            <DialogTitle className="flex items-start gap-2 text-base font-extrabold leading-snug text-[#172B4D] sm:items-center sm:text-lg">
              <QrCode className="mt-0.5 h-5 w-5 shrink-0 text-[#315CEB] sm:mt-0" />
              <span className="min-w-0 break-words">
                Doctor QR Code — {formatDoctorName(qrModalDoctor)}
              </span>
            </DialogTitle>
            <DialogDescription className="text-left text-xs sm:text-sm">
              Share or print this doctor’s individual QR code so patients can scan directly to their
              weekly slots and live date availability.
            </DialogDescription>
          </DialogHeader>
          {qrModalDoctor && (
            <ClinicQrCard
              clinic={clinic}
              branches={branches}
              doctors={doctors}
              activeDoctorCount={activeDoctorCount}
              lockedDoctor={qrModalDoctor}
              lockedBranch={scopedBranch}
            />
          )}
        </DialogContent>
      </Dialog>

      {/* INDIVIDUAL CLINIC LOGIN CREDENTIALS DIALOG (Group Clinics) */}
      <Dialog
        open={Boolean(credsBranch)}
        onOpenChange={(open) => {
          if (!open) setCredsBranch(null);
        }}
      >
        <DialogContent
          className="max-h-[90dvh] overflow-y-auto sm:max-w-lg"
          data-testid="dialog-branch-credentials"
        >
          <DialogHeader>
            <DialogTitle className="flex items-center gap-2 text-lg font-extrabold text-[#172B4D]">
              <KeyRound className="h-5 w-5 text-[#315CEB]" />
              Individual Clinic Login — {credsBranch?.branchName}
            </DialogTitle>
            <DialogDescription>
              Create or reset a unique Clinic ID and predefined password so staff at this clinic
              can sign in at /clinic-login and manage only their clinic&apos;s mapped doctors, slots,
              unavailability, and QR codes.
            </DialogDescription>
          </DialogHeader>

          <form onSubmit={handleSaveBranchCredentials} className="space-y-4">
            {credsError && (
              <div
                role="alert"
                className="flex items-start gap-2 rounded-xl border border-red-200 bg-red-50 px-3 py-2.5 text-xs text-red-800"
              >
                <AlertCircle className="mt-0.5 h-4 w-4 shrink-0 text-red-600" />
                <span>{credsError}</span>
              </div>
            )}

            <div className="space-y-1.5">
              <Label htmlFor="creds-login-id" className="text-xs font-semibold text-[#172B4D]">
                Unique Clinic ID <span className="text-red-500">*</span>
              </Label>
              <Input
                id="creds-login-id"
                required
                value={credsForm.loginId}
                onChange={(e) =>
                  setCredsForm((f) => ({
                    ...f,
                    loginId: e.target.value.toUpperCase().replace(/[^A-Z0-9._-]/g, ''),
                  }))
                }
                placeholder="APEX-IND-01"
                className="h-10 rounded-xl font-mono uppercase"
                data-testid="input-branch-login-id"
              />
              <p className="text-[11px] text-[#718096]">
                3–64 characters (letters, numbers, hyphens, underscores). Must be unique across DigiQ.
              </p>
            </div>

            <div className="space-y-1.5">
              <div className="flex items-center justify-between">
                <Label htmlFor="creds-password" className="text-xs font-semibold text-[#172B4D]">
                  Predefined Password {!credsBranch?.hasPassword && <span className="text-red-500">*</span>}
                </Label>
                <button
                  type="button"
                  onClick={() => {
                    setCredsForm((f) => ({ ...f, password: generateStrongPassword() }));
                    setShowCredsPassword(true);
                  }}
                  className="inline-flex items-center gap-1 text-[11px] font-semibold text-[#315CEB] hover:text-[#172C83]"
                  data-testid="button-generate-branch-password"
                >
                  <RefreshCw className="h-3 w-3" />
                  Generate strong password
                </button>
              </div>
              <div className="relative">
                <Input
                  id="creds-password"
                  type={showCredsPassword ? 'text' : 'password'}
                  required={!credsBranch?.hasPassword}
                  value={credsForm.password}
                  onChange={(e) => setCredsForm((f) => ({ ...f, password: e.target.value }))}
                  placeholder={
                    credsBranch?.hasPassword
                      ? 'Leave blank to keep existing password, or enter a new password'
                      : 'Minimum 8 characters'
                  }
                  className="h-10 rounded-xl pr-10 font-mono"
                  data-testid="input-branch-password"
                />
                <button
                  type="button"
                  onClick={() => setShowCredsPassword((v) => !v)}
                  className="absolute right-3 top-1/2 -translate-y-1/2 text-[#718096] hover:text-[#172B4D]"
                  aria-label="Toggle password visibility"
                >
                  {showCredsPassword ? <EyeOff className="h-4 w-4" /> : <Eye className="h-4 w-4" />}
                </button>
              </div>
            </div>

            <div className="flex items-center justify-between rounded-xl border border-[#E6ECF7] bg-[#F8FAFE] px-3.5 py-2.5">
              <div>
                <div className="text-xs font-semibold text-[#172B4D]">Enable Individual Login</div>
                <div className="text-[11px] text-[#718096]">
                  Turn off to temporarily revoke this clinic&apos;s sign-in access.
                </div>
              </div>
              <Switch
                checked={credsForm.loginEnabled}
                onCheckedChange={(checked) =>
                  setCredsForm((f) => ({ ...f, loginEnabled: checked }))
                }
                data-testid="switch-branch-login-enabled"
              />
            </div>

            <div className="space-y-2.5 rounded-xl border border-[#DCE6F7] bg-[#F8FAFE] p-3.5">
              <div className="flex items-center justify-between">
                <div>
                  <div className="text-xs font-semibold text-[#172B4D]">
                    Share Credentials via Email
                  </div>
                  <div className="text-[11px] text-[#718096]">
                    Send Clinic ID, password, and login link using the configured email template.
                  </div>
                </div>
                <Switch
                  checked={credsForm.sendEmail}
                  onCheckedChange={(checked) =>
                    setCredsForm((f) => ({ ...f, sendEmail: checked }))
                  }
                  data-testid="switch-branch-send-email"
                />
              </div>
              {credsForm.sendEmail && (
                <div className="space-y-1">
                  <Label htmlFor="creds-email" className="text-xs font-semibold text-[#172B4D]">
                    Recipient Email <span className="text-red-500">*</span>
                  </Label>
                  <Input
                    id="creds-email"
                    type="email"
                    required
                    value={credsForm.recipientEmail}
                    onChange={(e) =>
                      setCredsForm((f) => ({ ...f, recipientEmail: e.target.value }))
                    }
                    placeholder="branch-manager@clinic.in"
                    className="h-9 rounded-xl bg-white"
                    data-testid="input-branch-creds-email"
                  />
                </div>
              )}
            </div>

            <DialogFooter className="flex-wrap items-center justify-between gap-2 pt-2 sm:justify-between">
              <Button
                type="button"
                variant="outline"
                size="sm"
                onClick={handleCopyCredentials}
                className="rounded-xl text-xs"
                data-testid="button-copy-branch-creds"
              >
                <Copy className="mr-1.5 h-3.5 w-3.5" />
                {copiedCreds ? 'Copied!' : 'Copy Details'}
              </Button>
              <div className="flex items-center gap-2">
                <Button
                  type="button"
                  variant="outline"
                  onClick={() => setCredsBranch(null)}
                  className="rounded-xl"
                >
                  Cancel
                </Button>
                <Button
                  type="submit"
                  disabled={savingCreds}
                  className="rounded-xl bg-gradient-to-r from-[#172C83] via-[#315CEB] to-[#087DE5] font-semibold text-white"
                  data-testid="button-save-branch-creds"
                >
                  {savingCreds ? (
                    <>
                      <Loader2 className="mr-2 h-4 w-4 animate-spin" />
                      Saving...
                    </>
                  ) : credsForm.sendEmail ? (
                    <>
                      <Send className="mr-1.5 h-3.5 w-3.5" />
                      Save & Email
                    </>
                  ) : (
                    'Save Credentials'
                  )}
                </Button>
              </div>
            </DialogFooter>
          </form>
        </DialogContent>
      </Dialog>

      {/* ADD / EDIT BRANCH DIALOG (Group Clinics) */}
      <Dialog open={branchDialogOpen} onOpenChange={setBranchDialogOpen}>
        <DialogContent className="max-h-[90dvh] overflow-y-auto sm:max-w-xl">
          <DialogHeader>
            <DialogTitle className="text-lg font-extrabold text-[#172B4D]">
              {editingBranch ? 'Edit Branch' : 'Add Clinic Branch'}
            </DialogTitle>
            <DialogDescription>
              Enter a 6-digit Indian pincode to auto-fill Country, State, and City.
            </DialogDescription>
          </DialogHeader>

          <form onSubmit={handleSaveBranch} className="space-y-4">
            {branchFormError && (
              <div
                role="alert"
                className="flex items-start gap-2 rounded-xl border border-red-200 bg-red-50 px-3 py-2.5 text-xs text-red-800"
              >
                <AlertCircle className="mt-0.5 h-4 w-4 shrink-0 text-red-600" />
                <span>{branchFormError}</span>
              </div>
            )}

            <div className="grid gap-3.5 sm:grid-cols-3">
              <div className="space-y-1.5 sm:col-span-2">
                <Label htmlFor="branch-name" className="text-xs font-semibold text-[#172B4D]">
                  Branch Name <span className="text-red-500">*</span>
                </Label>
                <Input
                  id="branch-name"
                  required
                  value={branchForm.branchName}
                  onChange={(e) =>
                    setBranchForm((f) => ({ ...f, branchName: e.target.value }))
                  }
                  placeholder="e.g. Indiranagar Flagship"
                  className="h-10 rounded-xl"
                  data-testid="input-branch-name"
                />
              </div>

              <div className="space-y-1.5">
                <Label htmlFor="branch-code" className="text-xs font-semibold text-[#172B4D]">
                  Branch Code{' '}
                  {!editingBranch && (
                    <span className="font-normal text-[#718096]">(Auto)</span>
                  )}
                </Label>
                <Input
                  id="branch-code"
                  value={branchForm.branchCode}
                  onChange={(e) => {
                    setBranchCodeManuallyEdited(true);
                    setBranchForm((f) => ({ ...f, branchCode: e.target.value.toUpperCase() }));
                  }}
                  placeholder="Auto (e.g. BEN-IND)"
                  className="h-10 rounded-xl font-mono uppercase"
                  data-testid="input-branch-code"
                />
              </div>

              <div className="space-y-1.5 sm:col-span-2">
                <Label htmlFor="branch-token-prefix" className="text-xs font-semibold text-[#172B4D]">
                  Branch Token Short Code{' '}
                  <span className="font-normal text-[#718096]">
                    ({editingBranch ? '2–6 chars, editable' : 'Auto-generated, editable, 2–6 chars'})
                  </span>
                </Label>
                <Input
                  id="branch-token-prefix"
                  value={branchForm.tokenPrefix}
                  onChange={(e) => {
                    setBranchTokenPrefixManuallyEdited(true);
                    setBranchForm((f) => ({
                      ...f,
                      tokenPrefix: e.target.value.toUpperCase().replace(/[^A-Z0-9]/g, '').slice(0, 6),
                    }));
                  }}
                  placeholder="Auto-generated from branch name (e.g. IND)"
                  maxLength={6}
                  className="h-10 rounded-xl font-mono uppercase tracking-wider"
                  data-testid="input-branch-token-prefix"
                />
              </div>
            </div>

            <div className="grid gap-3.5 sm:grid-cols-2">
              <div className="space-y-1.5">
                <Label htmlFor="branch-pincode" className="text-xs font-semibold text-[#172B4D]">
                  Indian Pincode <span className="text-red-500">*</span>
                </Label>
                <div className="relative">
                  <Input
                    id="branch-pincode"
                    required
                    inputMode="numeric"
                    maxLength={6}
                    value={branchForm.pincode}
                    onChange={(e) =>
                      setBranchForm((f) => ({
                        ...f,
                        pincode: e.target.value.replace(/\D/g, '').slice(0, 6),
                      }))
                    }
                    placeholder="560038"
                    className="h-10 rounded-xl pr-9 font-mono"
                    data-testid="input-branch-pincode"
                  />
                  {pincodeLoading && (
                    <Loader2 className="absolute right-3 top-1/2 h-4 w-4 -translate-y-1/2 animate-spin text-[#315CEB]" />
                  )}
                </div>
                {pincodeError && <p className="text-[11px] text-red-600">{pincodeError}</p>}
              </div>

              <div className="space-y-1.5">
                <Label htmlFor="branch-country" className="text-xs font-semibold text-[#172B4D]">
                  Country <span className="text-red-500">*</span>
                </Label>
                {countryOptions.length > 0 ? (
                  <Select
                    value={branchForm.country}
                    onValueChange={(v) => setBranchForm((f) => ({ ...f, country: v }))}
                  >
                    <SelectTrigger className="h-10 rounded-xl" data-testid="select-branch-country">
                      <SelectValue placeholder="Country" />
                    </SelectTrigger>
                    <SelectContent>
                      {countryOptions.map((c) => (
                        <SelectItem key={c} value={c}>
                          {c}
                        </SelectItem>
                      ))}
                    </SelectContent>
                  </Select>
                ) : (
                  <Input
                    id="branch-country"
                    required
                    value={branchForm.country}
                    onChange={(e) => setBranchForm((f) => ({ ...f, country: e.target.value }))}
                    placeholder="India"
                    className="h-10 rounded-xl"
                    data-testid="input-branch-country"
                  />
                )}
              </div>
            </div>

            <IndiaLocationFields
              state={branchForm.state}
              city={branchForm.city}
              onChange={({ state: nextState, city: nextCity }) =>
                setBranchForm((f) => ({ ...f, state: nextState, city: nextCity }))
              }
              stateId="branch-state"
              cityId="branch-city"
              stateTestId="select-branch-state"
              cityTestId="select-branch-city"
              stateLabel="State"
              cityLabel="City"
              required
              modal
              gridClassName="grid gap-3.5 sm:grid-cols-2"
              labelClassName="text-xs font-semibold text-[#172B4D]"
              triggerClassName="h-10 rounded-xl bg-white"
            />

            <div className="space-y-1.5">
              <Label htmlFor="branch-addr1" className="text-xs font-semibold text-[#172B4D]">
                Address Line 1 <span className="text-red-500">*</span>
              </Label>
              <Input
                id="branch-addr1"
                required
                value={branchForm.addressLine1}
                onChange={(e) =>
                  setBranchForm((f) => ({ ...f, addressLine1: e.target.value }))
                }
                placeholder="Building, street, floor"
                className="h-10 rounded-xl"
                data-testid="input-branch-address1"
              />
            </div>

            <div className="space-y-1.5">
              <Label htmlFor="branch-addr2" className="text-xs font-semibold text-[#172B4D]">
                Address Line 2
              </Label>
              <Input
                id="branch-addr2"
                value={branchForm.addressLine2}
                onChange={(e) =>
                  setBranchForm((f) => ({ ...f, addressLine2: e.target.value }))
                }
                placeholder="Landmark or locality (optional)"
                className="h-10 rounded-xl"
                data-testid="input-branch-address2"
              />
            </div>

            <div className="grid gap-3.5 sm:grid-cols-2">
              <div className="space-y-1.5">
                <Label htmlFor="branch-phone" className="text-xs font-semibold text-[#172B4D]">
                  Branch Reception Phone
                </Label>
                <Input
                  id="branch-phone"
                  type="tel"
                  value={branchForm.phone}
                  onChange={(e) => setBranchForm((f) => ({ ...f, phone: e.target.value }))}
                  placeholder="+91 98765 43210"
                  className="h-10 rounded-xl"
                  data-testid="input-branch-phone"
                />
              </div>

              <div className="space-y-1.5">
                <Label htmlFor="branch-email" className="text-xs font-semibold text-[#172B4D]">
                  Branch Email
                </Label>
                <Input
                  id="branch-email"
                  type="email"
                  value={branchForm.email}
                  onChange={(e) => setBranchForm((f) => ({ ...f, email: e.target.value }))}
                  placeholder="branch@clinic.in"
                  className="h-10 rounded-xl"
                  data-testid="input-branch-email"
                />
              </div>
            </div>

            <div className="grid gap-2.5 sm:grid-cols-2">
              <div className="flex items-center justify-between rounded-xl border border-[#E6ECF7] bg-[#F8FAFE] px-3.5 py-2.5">
                <div>
                  <div className="text-xs font-semibold text-[#172B4D]">Primary Branch</div>
                  <div className="text-[11px] text-[#718096]">Default main location</div>
                </div>
                <Switch
                  checked={branchForm.isPrimary}
                  onCheckedChange={(checked) =>
                    setBranchForm((f) => ({ ...f, isPrimary: checked }))
                  }
                  data-testid="switch-branch-primary"
                />
              </div>

              <div className="flex items-center justify-between rounded-xl border border-[#E6ECF7] bg-[#F8FAFE] px-3.5 py-2.5">
                <div>
                  <div className="text-xs font-semibold text-[#172B4D]">Active Status</div>
                  <div className="text-[11px] text-[#718096]">Visible on patient QR</div>
                </div>
                <Switch
                  checked={branchForm.status === 'active'}
                  onCheckedChange={(checked) =>
                    setBranchForm((f) => ({ ...f, status: checked ? 'active' : 'inactive' }))
                  }
                  data-testid="switch-branch-status"
                />
              </div>
            </div>

            <DialogFooter className="gap-2 pt-2">
              <Button
                type="button"
                variant="outline"
                onClick={() => setBranchDialogOpen(false)}
                className="rounded-xl"
              >
                Cancel
              </Button>
              <Button
                type="submit"
                disabled={savingBranch}
                className="rounded-xl bg-gradient-to-r from-[#172C83] via-[#315CEB] to-[#087DE5] font-semibold text-white"
                data-testid="button-save-branch"
              >
                {savingBranch ? (
                  <>
                    <Loader2 className="mr-2 h-4 w-4 animate-spin" />
                    Saving...
                  </>
                ) : editingBranch ? (
                  'Save Branch'
                ) : (
                  'Add Branch'
                )}
              </Button>
            </DialogFooter>
          </form>
        </DialogContent>
      </Dialog>

      <AlertDialog
        open={Boolean(overlapConfirmState)}
        onOpenChange={(open) => {
          if (!open && !savingDoctor) {
            setOverlapConfirmState(null);
          }
        }}
      >
        <AlertDialogContent
          className="max-w-lg rounded-2xl border-amber-200"
          data-testid="dialog-cross-clinic-overlap-confirm"
        >
          <AlertDialogHeader>
            <AlertDialogTitle className="flex items-center gap-2 text-[#172B4D]">
              <span className="flex h-8 w-8 shrink-0 items-center justify-center rounded-xl bg-amber-100 text-amber-700">
                <AlertTriangle className="h-4 w-4" />
              </span>
              <span>Overlapping multi-clinic schedule detected</span>
            </AlertDialogTitle>
            <AlertDialogDescription className="text-xs leading-relaxed text-[#4A5975]">
              This doctor is scheduled during overlapping hours at more than one clinic on the same weekday. Review the conflicts below — you can go back to adjust the slots or save anyway.
            </AlertDialogDescription>
          </AlertDialogHeader>
          <div className="max-h-64 space-y-2 overflow-y-auto py-1">
            {(overlapConfirmState?.overlaps || []).map((o, idx) => (
              <div
                key={`${o.dayOfWeek}-${o.clinicA.branchId}-${o.clinicB.branchId}-${o.overlapStartTime}-${idx}`}
                className="rounded-xl border border-amber-200/80 bg-amber-50/70 px-3 py-2.5 text-xs"
                data-testid={`overlap-item-${idx}`}
              >
                <div className="flex flex-wrap items-center justify-between gap-2">
                  <span className="rounded-md bg-amber-200/70 px-2 py-0.5 text-[11px] font-bold text-amber-950">
                    {o.dayOfWeek}
                  </span>
                  <span className="font-bold text-amber-900">
                    Overlap: {formatSlotRange(o.overlapStartTime, o.overlapEndTime)}
                  </span>
                </div>
                <div className="mt-1.5 space-y-0.5 text-[11px] text-[#4A5975]">
                  <div>
                    <span className="font-semibold text-[#172B4D]">{o.clinicA.branchName}</span>:{' '}
                    {formatSlotRange(o.clinicA.startTime, o.clinicA.endTime)}
                  </div>
                  <div>
                    <span className="font-semibold text-[#172B4D]">{o.clinicB.branchName}</span>:{' '}
                    {formatSlotRange(o.clinicB.startTime, o.clinicB.endTime)}
                  </div>
                </div>
              </div>
            ))}
          </div>
          <AlertDialogFooter>
            <AlertDialogCancel
              disabled={savingDoctor}
              className="rounded-xl text-xs"
              data-testid="button-cancel-overlap-dialog"
            >
              Cancel &amp; Adjust
            </AlertDialogCancel>
            <AlertDialogAction
              disabled={!overlapConfirmState || savingDoctor}
              onClick={(e) => {
                e.preventDefault();
                if (!overlapConfirmState) return;
                if (overlapConfirmState.mode === 'branch' && overlapConfirmState.branchPayload) {
                  submitBranchSchedule(overlapConfirmState.branchPayload, true);
                } else if (overlapConfirmState.mode === 'doctor' && overlapConfirmState.doctorPayload) {
                  submitDoctorPayload(overlapConfirmState.doctorPayload, true);
                }
              }}
              className="rounded-xl bg-amber-600 text-xs font-semibold text-white hover:bg-amber-700"
              data-testid="button-confirm-save-overlaps"
            >
              {savingDoctor ? (
                <>
                  <Loader2 className="mr-1.5 h-3.5 w-3.5 animate-spin" />
                  Saving...
                </>
              ) : (
                'Save Anyway'
              )}
            </AlertDialogAction>
          </AlertDialogFooter>
        </AlertDialogContent>
      </AlertDialog>

      <AlertDialog
        open={Boolean(doctorPendingDeactivate)}
        onOpenChange={(open) => {
          if (!open && !updatingDoctorStatusId) {
            setDoctorPendingDeactivate(null);
          }
        }}
      >
        <AlertDialogContent className="rounded-2xl border-[#DCE6F7]">
          <AlertDialogHeader>
            <AlertDialogTitle className="text-[#172B4D]">
              Mark {doctorPendingDeactivate?.fullName} as inactive?
            </AlertDialogTitle>
            <AlertDialogDescription className="text-xs leading-relaxed text-[#4A5975]">
              This doctor will be hidden from active patient booking and public QR pages.
              Their historical schedules, queues, and booking records will remain preserved,
              and you can mark them active again at any time.
            </AlertDialogDescription>
          </AlertDialogHeader>
          <AlertDialogFooter>
            <AlertDialogCancel
              disabled={Boolean(updatingDoctorStatusId)}
              className="rounded-xl text-xs"
            >
              Cancel
            </AlertDialogCancel>
            <AlertDialogAction
              disabled={!doctorPendingDeactivate || Boolean(updatingDoctorStatusId)}
              onClick={(e) => {
                e.preventDefault();
                if (doctorPendingDeactivate) {
                  handleUpdateDoctorStatus(doctorPendingDeactivate, 'inactive');
                }
              }}
              className="rounded-xl bg-amber-600 text-xs font-semibold text-white hover:bg-amber-700"
              data-testid="button-confirm-mark-inactive"
            >
              {updatingDoctorStatusId ? (
                <>
                  <Loader2 className="mr-1.5 h-3.5 w-3.5 animate-spin" />
                  Updating...
                </>
              ) : (
                'Mark Inactive'
              )}
            </AlertDialogAction>
          </AlertDialogFooter>
        </AlertDialogContent>
      </AlertDialog>

      <DoctorInviteResultDialog
        data={inviteResultDialog}
        onClose={() => setInviteResultDialog(null)}
      />

      <RequestTopupDialog
        open={!isBranchSession && topupDialogOpen}
        onOpenChange={setTopupDialogOpen}
        quotaUsage={effectiveQuotaUsage}
        selectedMonth={quotaMonth}
        initialChannel={topupDialogChannel}
        initialPackId={topupDialogPackId}
        onSubmit={async (payload) => {
          const res = await clinicApi.requestQuotaTopup(payload);
          toast({
            title: 'Top-up request submitted',
            description: res.message,
          });
          await refreshQuotaUsage(payload.usageMonth || quotaMonth);
          return {
            ticketNumber: res.ticket.ticketNumber,
            message: res.message,
          };
        }}
        onViewSupportTickets={() => {
          setTopupDialogOpen(false);
          setLocation('/clinic-portal/support');
        }}
      />

      <DigiQFeedbackModal
        open={dailyFeedbackOpen}
        onOpenChange={setDailyFeedbackOpen}
        role="clinic"
        title="How is DigiQ working for your clinic today?"
        subtitle="Quick daily check-in — your rating helps us improve clinic workflows."
        contextLabel={
          isBranchSession && scopedBranch
            ? `${clinic.clinicName} · ${scopedBranch.branchName}`
            : clinic.clinicName
        }
        dismissLabel="Not Today"
        onDismiss={() => {
          clinicFeedbackApi.dismissPrompt().catch(() => {});
        }}
        onSubmit={async ({ rating, comment }) => {
          const res = await clinicFeedbackApi.create({
            rating,
            comment,
            source: 'daily_prompt',
          });
          toast({
            title: 'Feedback submitted',
            description: res.message || 'Thank you for sharing your clinic feedback.',
          });
          setFeedbackRefreshSignal((n) => n + 1);
        }}
      />
    </GlassPortalShell>
  );
}
