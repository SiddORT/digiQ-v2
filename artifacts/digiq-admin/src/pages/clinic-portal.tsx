import { useCallback, useEffect, useMemo, useRef, useState, type FormEvent } from 'react';
import { Link, useLocation } from 'wouter';
import {
  AlertCircle,
  Building2,
  Calendar,
  CalendarOff,
  CheckCircle2,
  Clock,
  Edit3,
  ExternalLink,
  Globe,
  IndianRupee,
  Loader2,
  LogOut,
  Mail,
  MapPin,
  Network,
  Phone,
  Plus,
  QrCode,
  Search,
  Star,
  Stethoscope,
  Trash2,
} from 'lucide-react';
import { DigiQLogo } from '@/components/brand-logo';
import { ClinicQrCard } from '@/components/clinic-qr-card';
import {
  DoctorScheduleEditor,
  type EditableSlot,
} from '@/components/doctor-schedule-editor';
import { DoctorUnavailabilityDialog } from '@/components/doctor-unavailability-dialog';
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
  type ClinicMeResponse,
  type DoctorPayload,
} from '@/lib/clinic-api';
import {
  formatIsoDateShort,
  formatSlotRange,
  summarizeUniqueSlotWindows,
} from '@/lib/schedule-utils';
import { cn } from '@/lib/utils';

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
}

const EMPTY_DOCTOR_FORM: DoctorFormState = {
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
};

interface BranchFormState {
  branchName: string;
  branchCode: string;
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
  phone: '',
  email: '',
  pincode: '',
  country: '',
  state: '',
  city: '',
  addressLine1: '',
  addressLine2: '',
  isPrimary: false,
  status: 'active',
};

export default function ClinicPortalPage() {
  const [, setLocation] = useLocation();
  const { toast } = useToast();

  const [me, setMe] = useState<ClinicMeResponse | null>(null);
  const [loadingMe, setLoadingMe] = useState(true);
  const [activeTab, setActiveTab] = useState('doctors');

  // Doctors state
  const [doctors, setDoctors] = useState<ClinicDoctor[]>([]);
  const [loadingDoctors, setLoadingDoctors] = useState(false);
  const [doctorSearch, setDoctorSearch] = useState('');
  const [doctorStatusFilter, setDoctorStatusFilter] = useState<string>('all');
  const [doctorBranchFilter, setDoctorBranchFilter] = useState<string>('all');

  // Branches state
  const [branches, setBranches] = useState<ClinicBranch[]>([]);
  const [loadingBranches, setLoadingBranches] = useState(false);

  // Doctor modal state
  const [doctorDialogOpen, setDoctorDialogOpen] = useState(false);
  const [editingDoctor, setEditingDoctor] = useState<ClinicDoctor | null>(null);
  const [doctorForm, setDoctorForm] = useState<DoctorFormState>(EMPTY_DOCTOR_FORM);
  const [doctorFormError, setDoctorFormError] = useState<string | null>(null);
  const [savingDoctor, setSavingDoctor] = useState(false);
  const [deletingDoctorId, setDeletingDoctorId] = useState<string | null>(null);

  // Doctor Unavailability & Quick QR modal state
  const [unavailabilityDoctorId, setUnavailabilityDoctorId] = useState<string | null>(null);
  const [qrModalDoctorId, setQrModalDoctorId] = useState<string | null>(null);
  const doctorsSectionRef = useRef<HTMLDivElement | null>(null);

  // Branch modal state
  const [branchDialogOpen, setBranchDialogOpen] = useState(false);
  const [editingBranch, setEditingBranch] = useState<ClinicBranch | null>(null);
  const [branchForm, setBranchForm] = useState<BranchFormState>(EMPTY_BRANCH_FORM);
  const [branchFormError, setBranchFormError] = useState<string | null>(null);
  const [savingBranch, setSavingBranch] = useState(false);
  const [deletingBranchId, setDeletingBranchId] = useState<string | null>(null);

  // Branch pincode lookup state
  const [pincodeLoading, setPincodeLoading] = useState(false);
  const [pincodeError, setPincodeError] = useState<string | null>(null);
  const [countryOptions, setCountryOptions] = useState<string[]>([]);
  const [stateOptions, setStateOptions] = useState<string[]>([]);
  const [cityOptions, setCityOptions] = useState<string[]>([]);
  const lastLookedUpPincodeRef = useRef<string>('');

  const [signingOut, setSigningOut] = useState(false);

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

  useEffect(() => {
    loadSession().then((session) => {
      if (session) {
        loadDoctors();
        loadBranches();
      }
    });
  }, [loadSession, loadDoctors, loadBranches]);

  // Automatic Indian pincode lookup in branch dialog
  useEffect(() => {
    if (!branchDialogOpen) return;
    const cleanPin = branchForm.pincode.trim();
    if (cleanPin.length < 6) {
      setPincodeError(null);
      if (lastLookedUpPincodeRef.current && !editingBranch) {
        lastLookedUpPincodeRef.current = '';
        setCountryOptions([]);
        setStateOptions([]);
        setCityOptions([]);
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
        setCountryOptions(data.countries || (data.country ? [data.country] : []));
        setStateOptions(data.states || (data.state ? [data.state] : []));
        setCityOptions(data.cities || (data.city ? [data.city] : []));
        setBranchForm((prev) => ({
          ...prev,
          country: data.country || prev.country,
          state: data.state || prev.state,
          city: data.city || prev.city,
        }));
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

  const filteredDoctors = useMemo(() => {
    const q = doctorSearch.trim().toLowerCase();
    return doctors.filter((doc) => {
      if (doctorStatusFilter !== 'all' && doc.status !== doctorStatusFilter) return false;
      if (doctorBranchFilter !== 'all') {
        if (doctorBranchFilter === 'unassigned' && doc.branchId !== null) return false;
        if (doctorBranchFilter !== 'unassigned' && doc.branchId !== doctorBranchFilter) return false;
      }
      if (!q) return true;
      return (
        doc.fullName.toLowerCase().includes(q) ||
        doc.specialization.toLowerCase().includes(q) ||
        (doc.qualification || '').toLowerCase().includes(q) ||
        (doc.registrationNumber || '').toLowerCase().includes(q) ||
        (doc.branchName || '').toLowerCase().includes(q)
      );
    });
  }, [doctors, doctorSearch, doctorStatusFilter, doctorBranchFilter]);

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

  function handleJumpToDoctors() {
    setActiveTab('doctors');
    window.requestAnimationFrame(() => {
      doctorsSectionRef.current?.scrollIntoView({ behavior: 'smooth', block: 'start' });
    });
  }

  function openAddDoctor() {
    setEditingDoctor(null);
    setDoctorForm({
      ...EMPTY_DOCTOR_FORM,
      branchId:
        me?.clinic.clinicType === 'group' && branches.length > 0
          ? (branches.find((b) => b.isPrimary)?.id ?? branches[0].id)
          : 'none',
      slots: [],
    });
    setDoctorFormError(null);
    setDoctorDialogOpen(true);
  }

  function openEditDoctor(doc: ClinicDoctor) {
    setEditingDoctor(doc);
    const editableSlots: EditableSlot[] =
      doc.slots && doc.slots.length > 0
        ? doc.slots.map((s) => ({
            clientKey: s.id,
            id: s.id,
            dayOfWeek: s.dayOfWeek,
            startTime: s.startTime,
            endTime: s.endTime,
            label: s.label || '',
          }))
        : (doc.clinicDays || []).map((day, idx) => ({
            clientKey: `legacy-${day}-${idx}`,
            dayOfWeek: day,
            startTime: doc.clinicStartTime || '09:00',
            endTime: doc.clinicEndTime || '17:00',
            label: 'OPD',
          }));

    setDoctorForm({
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
    });
    setDoctorFormError(null);
    setDoctorDialogOpen(true);
  }

  async function handleSaveDoctor(e: FormEvent) {
    e.preventDefault();
    setDoctorFormError(null);
    if (doctorForm.fullName.trim().length < 2) {
      setDoctorFormError('Doctor full name is required (at least 2 characters).');
      return;
    }
    if (doctorForm.specialization.trim().length < 2) {
      setDoctorFormError('Specialization is required.');
      return;
    }

    for (const slot of doctorForm.slots) {
      if (!slot.startTime || !slot.endTime || slot.endTime <= slot.startTime) {
        setDoctorFormError(
          `End time must be later than start time for ${slot.dayOfWeek} (${slot.startTime || '--'} - ${slot.endTime || '--'}).`,
        );
        return;
      }
    }

    const payload: DoctorPayload = {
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
      branchId: doctorForm.branchId !== 'none' ? doctorForm.branchId : null,
      status: doctorForm.status,
      slots: doctorForm.slots.map((s) => ({
        id: s.id || null,
        dayOfWeek: s.dayOfWeek,
        startTime: s.startTime,
        endTime: s.endTime,
        label: s.label?.trim() || null,
      })),
    };

    setSavingDoctor(true);
    try {
      if (editingDoctor) {
        await clinicApi.updateDoctor(editingDoctor.id, payload);
        toast({
          title: 'Doctor updated',
          description: `${payload.fullName} has been updated.`,
        });
      } else {
        await clinicApi.createDoctor(payload);
        toast({
          title: 'Doctor added',
          description: `${payload.fullName} is now listed under your clinic.`,
        });
      }
      setDoctorDialogOpen(false);
      await Promise.all([loadDoctors(), loadBranches()]);
    } catch (err) {
      setDoctorFormError(
        err instanceof Error ? err.message : 'Could not save doctor details.',
      );
    } finally {
      setSavingDoctor(false);
    }
  }

  async function handleDeleteDoctor(doc: ClinicDoctor) {
    setDeletingDoctorId(doc.id);
    try {
      await clinicApi.deleteDoctor(doc.id);
      toast({
        title: 'Doctor removed',
        description: `${doc.fullName} has been removed from your clinic.`,
      });
      await Promise.all([loadDoctors(), loadBranches()]);
    } catch (err) {
      toast({
        variant: 'destructive',
        title: 'Could not remove doctor',
        description: err instanceof Error ? err.message : 'Please try again.',
      });
    } finally {
      setDeletingDoctorId(null);
    }
  }

  function openAddBranch() {
    setEditingBranch(null);
    lastLookedUpPincodeRef.current = '';
    setCountryOptions([]);
    setStateOptions([]);
    setCityOptions([]);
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
    lastLookedUpPincodeRef.current = branch.pincode;
    setCountryOptions([branch.country]);
    setStateOptions([branch.state]);
    setCityOptions([branch.city]);
    setPincodeError(null);
    setBranchForm({
      branchName: branch.branchName,
      branchCode: branch.branchCode || '',
      phone: branch.phone || '',
      email: branch.email || '',
      pincode: branch.pincode,
      country: branch.country,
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
      branchCode: branchForm.branchCode.trim() || null,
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
      <div className="grid min-h-[100dvh] place-items-center bg-[#F4F7FC]">
        <div className="flex flex-col items-center gap-3 text-sm text-[#718096]">
          <Loader2 className="h-7 w-7 animate-spin text-[#315CEB]" />
          Loading your Clinic Portal...
        </div>
      </div>
    );
  }

  if (!me) return null;

  const { clinic } = me;
  const isGroup = clinic.clinicType === 'group';

  const onboardingSteps = [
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
        setActiveTab('doctors');
        openAddDoctor();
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

  return (
    <div className="min-h-[100dvh] bg-[#F4F7FC]">
      {/* Clinic Portal Top Bar */}
      <header className="sticky top-0 z-30 border-b border-[#E6ECF7] bg-white/95 backdrop-blur-md">
        <div className="mx-auto flex max-w-6xl items-center justify-between gap-3 px-4 py-3 sm:px-6">
          <div className="flex min-w-0 items-center gap-3">
            <Link href="/clinic-portal" className="shrink-0">
              <DigiQLogo imgClassName="h-10" />
            </Link>
            <div className="hidden h-6 w-px bg-[#E6ECF7] sm:block" />
            <div className="min-w-0">
              <div className="flex items-center gap-2">
                <span
                  className="truncate text-sm font-extrabold text-[#172B4D]"
                  data-testid="clinic-portal-name"
                >
                  {clinic.clinicName}
                </span>
                <StatusPill tone={isGroup ? 'info' : 'teal'} dot={false}>
                  {isGroup ? 'Group Clinic' : 'Individual Clinic'}
                </StatusPill>
              </div>
              <div className="flex items-center gap-2 text-[11px] text-[#718096]">
                <span className="font-mono font-semibold text-[#315CEB]">
                  /c/{clinic.slug}
                </span>
                <span>·</span>
                <span>{clinic.phone}</span>
              </div>
            </div>
          </div>

          <div className="flex shrink-0 items-center gap-2">
            <Button
              type="button"
              variant="outline"
              size="sm"
              onClick={handleJumpToDoctors}
              className={cn(
                'h-9 rounded-xl border-[#DCE6F7] text-xs font-semibold',
                activeTab === 'doctors'
                  ? 'bg-[#EAF3FF] text-[#172C83]'
                  : 'bg-white text-[#4A5975] hover:bg-[#F8FAFE]',
              )}
              data-testid="button-header-doctors"
            >
              <Stethoscope className="mr-1.5 h-3.5 w-3.5" />
              Doctors
              <span className="ml-1.5 rounded-full bg-[#172C83]/10 px-1.5 py-0.5 text-[10px] font-bold text-[#172C83]">
                {doctors.length}
              </span>
            </Button>
            <Button
              type="button"
              size="sm"
              onClick={openAddDoctor}
              className="h-9 rounded-xl bg-gradient-to-r from-[#172C83] via-[#315CEB] to-[#087DE5] text-xs font-semibold text-white hover:opacity-95"
              data-testid="button-header-add-doctor"
            >
              <Plus className="mr-1.5 h-3.5 w-3.5" />
              <span className="hidden sm:inline">Add Doctor</span>
              <span className="sm:hidden">Add</span>
            </Button>
            <a
              href={`${import.meta.env.BASE_URL}c/${clinic.slug}`}
              target="_blank"
              rel="noreferrer"
              className="hidden items-center gap-1.5 rounded-xl border border-[#DCE6F7] bg-[#F8FAFE] px-3 py-2 text-xs font-semibold text-[#172C83] transition-colors hover:bg-[#EAF3FF] md:inline-flex"
              data-testid="link-header-public-page"
            >
              <ExternalLink className="h-3.5 w-3.5" />
              Public Page
            </a>
            <Button
              type="button"
              variant="outline"
              size="sm"
              disabled={signingOut}
              onClick={handleSignOut}
              className="h-9 rounded-xl border-[#DCE6F7] text-xs font-semibold text-[#4A5975]"
              data-testid="button-clinic-signout"
            >
              <LogOut className="mr-1.5 h-3.5 w-3.5" />
              <span className="hidden sm:inline">Sign out</span>
            </Button>
          </div>
        </div>
      </header>

      <main className="mx-auto max-w-6xl px-4 py-6 sm:px-6 sm:py-8">
        {/* Welcome / Onboarding Banner */}
        <section
          className="mb-6 overflow-hidden rounded-2xl bg-gradient-to-br from-[#172C83] via-[#2647B8] to-[#087DE5] p-5 text-white shadow-[0_18px_45px_-18px_rgba(23,44,131,0.55)] sm:p-6"
          data-testid="clinic-onboarding-banner"
        >
          <div className="flex flex-col gap-4 lg:flex-row lg:items-center lg:justify-between">
            <div>
              <div className="text-[11px] font-bold uppercase tracking-[0.16em] text-white/80">
                Clinic Onboarding Dashboard · {completedStepCount} of {onboardingSteps.length} ready
              </div>
              <h1 className="mt-1 text-xl font-extrabold tracking-tight sm:text-2xl">
                Welcome, {clinic.clinicName}
              </h1>
              <p className="mt-1 max-w-2xl text-xs text-white/85 sm:text-[13px]">
                Add your doctors, configure{' '}
                {isGroup ? 'your clinic branches and addresses' : 'your clinic profile'}, and
                download your branded DigiQ QR code to share with patients.
              </p>
            </div>
            <div className="flex flex-wrap items-center gap-2">
              <Button
                type="button"
                onClick={openAddDoctor}
                className="h-10 rounded-xl bg-white text-xs font-bold text-[#172C83] shadow-sm hover:bg-white/95"
                data-testid="button-banner-add-doctor"
              >
                <Plus className="mr-1.5 h-4 w-4" />
                Add Doctor
              </Button>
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

        {/* KPI Cards */}
        <section className="mb-6 grid gap-4 sm:grid-cols-2 lg:grid-cols-4">
          <StatCard
            label="Total Doctors"
            value={doctors.length}
            hint={`${activeDoctorCount} active on patient QR`}
            accent="linear-gradient(135deg, #172C83, #315CEB)"
            icon={<Stethoscope className="h-4.5 w-4.5" />}
            testId="stat-doctors-total"
          />
          <StatCard
            label={isGroup ? 'Clinic Branches' : 'Clinic Location'}
            value={isGroup ? branches.length : clinic.city || 'India'}
            hint={
              isGroup
                ? `${activeBranchCount} active branch${activeBranchCount === 1 ? '' : 'es'}`
                : `${clinic.state || ''} ${clinic.pincode || ''}`.trim() || 'Registered address'
            }
            accent="linear-gradient(135deg, #087DE5, #12BFD0)"
            icon={isGroup ? <Network className="h-4.5 w-4.5" /> : <MapPin className="h-4.5 w-4.5" />}
            testId="stat-branches-or-location"
          />
          <StatCard
            label="Clinic Slug"
            value={`/${clinic.slug}`}
            hint="Unique patient QR link"
            accent="linear-gradient(135deg, #315CEB, #087DE5)"
            icon={<Globe className="h-4.5 w-4.5" />}
            testId="stat-clinic-slug"
          />
          <StatCard
            label="QR Status"
            value="Ready"
            hint="PNG poster & vector SVG"
            accent="linear-gradient(135deg, #0B8E9B, #12BFD0)"
            icon={<QrCode className="h-4.5 w-4.5" />}
            testId="stat-qr-status"
          />
        </section>

        {/* Main Workspace Tabs */}
        <Tabs value={activeTab} onValueChange={setActiveTab} className="space-y-5">
          <TabsList className="h-auto w-full justify-start gap-1.5 rounded-2xl border border-[#DCE6F7] bg-white p-1.5 sm:w-auto">
            <TabsTrigger
              value="doctors"
              className="rounded-xl px-4 py-2 text-xs font-bold data-[state=active]:bg-[#172C83] data-[state=active]:text-white"
              data-testid="tab-doctors"
            >
              <Stethoscope className="mr-1.5 h-3.5 w-3.5" />
              Doctors ({doctors.length})
            </TabsTrigger>
            <TabsTrigger
              value="qr"
              className="rounded-xl px-4 py-2 text-xs font-bold data-[state=active]:bg-[#172C83] data-[state=active]:text-white"
              data-testid="tab-qr"
            >
              <QrCode className="mr-1.5 h-3.5 w-3.5" />
              Branded QR Code
            </TabsTrigger>
            <TabsTrigger
              value="branches"
              className="rounded-xl px-4 py-2 text-xs font-bold data-[state=active]:bg-[#172C83] data-[state=active]:text-white"
              data-testid="tab-branches"
            >
              {isGroup ? (
                <>
                  <Network className="mr-1.5 h-3.5 w-3.5" />
                  Branches & Addresses ({branches.length})
                </>
              ) : (
                <>
                  <MapPin className="mr-1.5 h-3.5 w-3.5" />
                  Clinic Address
                </>
              )}
            </TabsTrigger>
          </TabsList>

          {/* TAB 1: DOCTORS */}
          <TabsContent value="doctors" ref={doctorsSectionRef}>
            <Panel
              title="Clinic Doctors"
              subtitle="Add, edit, and manage the doctors practicing at your clinic."
              actions={
                <Button
                  type="button"
                  onClick={openAddDoctor}
                  className="h-9 rounded-xl bg-gradient-to-r from-[#172C83] via-[#315CEB] to-[#087DE5] text-xs font-semibold text-white hover:opacity-95"
                  data-testid="button-add-doctor"
                >
                  <Plus className="mr-1.5 h-4 w-4" />
                  Add Doctor
                </Button>
              }
            >
              {/* Filter Bar */}
              <div className="flex flex-col gap-3 border-b border-[#E6ECF7] bg-[#F8FAFE] px-5 py-3.5 sm:flex-row sm:items-center">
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

                <div className="flex flex-wrap items-center gap-2">
                  <Select value={doctorStatusFilter} onValueChange={setDoctorStatusFilter}>
                    <SelectTrigger
                      className="h-9 w-[135px] rounded-xl border-[#D8E2F2] bg-white text-xs"
                      data-testid="select-filter-doctor-status"
                    >
                      <SelectValue placeholder="Status" />
                    </SelectTrigger>
                    <SelectContent>
                      <SelectItem value="all">All Statuses</SelectItem>
                      <SelectItem value="active">Active</SelectItem>
                      <SelectItem value="inactive">Inactive</SelectItem>
                    </SelectContent>
                  </Select>

                  {isGroup && branches.length > 0 && (
                    <Select value={doctorBranchFilter} onValueChange={setDoctorBranchFilter}>
                      <SelectTrigger
                        className="h-9 w-[175px] rounded-xl border-[#D8E2F2] bg-white text-xs"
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
                        : 'No doctors match your filters'
                    }
                    description={
                      doctors.length === 0
                        ? 'Add your first doctor so patients can see your care team when they scan your clinic QR code.'
                        : 'Try clearing your search or changing the status/branch filter.'
                    }
                  />
                  {doctors.length === 0 && (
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
                  )}
                </div>
              ) : (
                <div className="divide-y divide-[#E6ECF7]" data-testid="list-doctors">
                  {filteredDoctors.map((doc) => {
                    const slotWindows = summarizeUniqueSlotWindows(doc.slots || []);
                    const upcomingUnavails = doc.upcomingUnavailabilities || [];
                    return (
                      <div
                        key={doc.id}
                        className="flex flex-col gap-4 px-5 py-4 transition-colors hover:bg-[#FAFBFD] lg:flex-row lg:items-center lg:justify-between"
                        data-testid={`doctor-row-${doc.id}`}
                      >
                        <div className="min-w-0 flex-1 space-y-1.5">
                          <div className="flex flex-wrap items-center gap-2">
                            <span className="text-[15px] font-bold text-[#172B4D]">
                              {doc.fullName}
                            </span>
                            <span className="rounded-full bg-[#EAF3FF] px-2.5 py-0.5 text-[11px] font-semibold text-[#172C83]">
                              {doc.specialization}
                            </span>
                            <StatusPill tone={doc.status === 'active' ? 'active' : 'expired'}>
                              {doc.status}
                            </StatusPill>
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

                          {/* Working days & predefined slots */}
                          {(doc.clinicDays?.length > 0 || slotWindows.length > 0) && (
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
                            {doc.branchName && (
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
                            Edit
                          </Button>
                          <Button
                            type="button"
                            variant="outline"
                            size="sm"
                            disabled={deletingDoctorId === doc.id}
                            onClick={() => handleDeleteDoctor(doc)}
                            className="h-8 rounded-lg border-rose-200 text-xs font-semibold text-rose-600 hover:bg-rose-50 hover:text-rose-700"
                            data-testid={`button-delete-doctor-${doc.id}`}
                          >
                            {deletingDoctorId === doc.id ? (
                              <Loader2 className="h-3.5 w-3.5 animate-spin" />
                            ) : (
                              <Trash2 className="h-3.5 w-3.5" />
                            )}
                          </Button>
                        </div>
                      </div>
                    );
                  })}
                </div>
              )}
            </Panel>
          </TabsContent>

          {/* TAB 2: BRANDED QR CODE */}
          <TabsContent value="qr">
            <ClinicQrCard
              clinic={clinic}
              branches={branches}
              doctors={doctors}
              activeDoctorCount={activeDoctorCount}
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
                          'flex flex-col justify-between rounded-2xl border bg-white p-5 shadow-sm transition-all',
                          branch.isPrimary
                            ? 'border-[#315CEB]/40 ring-1 ring-[#315CEB]/15'
                            : 'border-[#E6ECF7]',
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
                          <div className="flex items-center gap-2">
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
      </main>

      {/* ADD / EDIT DOCTOR DIALOG */}
      <Dialog open={doctorDialogOpen} onOpenChange={setDoctorDialogOpen}>
        <DialogContent className="max-h-[90dvh] overflow-y-auto sm:max-w-xl">
          <DialogHeader>
            <DialogTitle className="text-lg font-extrabold text-[#172B4D]">
              {editingDoctor ? 'Edit Doctor' : 'Add New Doctor'}
            </DialogTitle>
            <DialogDescription>
              {editingDoctor
                ? 'Update doctor profile, specialization, consultation details, or status.'
                : 'Add a doctor under your clinic account so patients can discover them via your QR code.'}
            </DialogDescription>
          </DialogHeader>

          <form onSubmit={handleSaveDoctor} className="space-y-4">
            {doctorFormError && (
              <div
                role="alert"
                className="flex items-start gap-2 rounded-xl border border-red-200 bg-red-50 px-3 py-2.5 text-xs text-red-800"
              >
                <AlertCircle className="mt-0.5 h-4 w-4 shrink-0 text-red-600" />
                <span>{doctorFormError}</span>
              </div>
            )}

            <div className="grid gap-3.5 sm:grid-cols-2">
              <div className="space-y-1.5">
                <Label htmlFor="doc-name" className="text-xs font-semibold text-[#172B4D]">
                  Doctor Full Name <span className="text-red-500">*</span>
                </Label>
                <Input
                  id="doc-name"
                  required
                  value={doctorForm.fullName}
                  onChange={(e) => setDoctorForm((f) => ({ ...f, fullName: e.target.value }))}
                  placeholder="Dr. Ananya Sharma"
                  className="h-10 rounded-xl"
                  data-testid="input-doctor-name"
                />
              </div>

              <div className="space-y-1.5">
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

            <div className="grid gap-3.5 sm:grid-cols-2">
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

            {isGroup && (
              <div className="space-y-1.5">
                <Label className="text-xs font-semibold text-[#172B4D]">Assigned Branch</Label>
                <Select
                  value={doctorForm.branchId}
                  onValueChange={(v) => setDoctorForm((f) => ({ ...f, branchId: v }))}
                >
                  <SelectTrigger
                    className="h-10 rounded-xl"
                    data-testid="select-doctor-branch"
                  >
                    <SelectValue placeholder="Select branch (optional)" />
                  </SelectTrigger>
                  <SelectContent>
                    <SelectItem value="none">Not assigned to a specific branch</SelectItem>
                    {branches.map((b) => (
                      <SelectItem key={b.id} value={b.id}>
                        {b.branchName} ({b.city})
                      </SelectItem>
                    ))}
                  </SelectContent>
                </Select>
              </div>
            )}

            <div className="grid gap-3.5 sm:grid-cols-3">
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
                    setDoctorForm((f) => ({ ...f, avgConsultationMinutes: e.target.value }))
                  }
                  placeholder="15"
                  className="h-10 rounded-xl"
                  data-testid="input-doctor-minutes"
                />
              </div>
            </div>

            <div className="grid gap-3.5 sm:grid-cols-2">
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

            <DoctorScheduleEditor
              slots={doctorForm.slots}
              onChange={(nextSlots) => setDoctorForm((f) => ({ ...f, slots: nextSlots }))}
            />

            <div className="space-y-1.5">
              <Label htmlFor="doc-bio" className="text-xs font-semibold text-[#172B4D]">
                Short Bio
              </Label>
              <Textarea
                id="doc-bio"
                rows={2}
                value={doctorForm.bio}
                onChange={(e) => setDoctorForm((f) => ({ ...f, bio: e.target.value }))}
                placeholder="Brief clinical focus or patient note..."
                className="rounded-xl"
                data-testid="input-doctor-bio"
              />
            </div>

            <div className="flex items-center justify-between rounded-xl border border-[#E6ECF7] bg-[#F8FAFE] px-3.5 py-2.5">
              <div>
                <div className="text-xs font-semibold text-[#172B4D]">Active on Clinic Profile</div>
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

            <DialogFooter className="gap-2 pt-2">
              <Button
                type="button"
                variant="outline"
                onClick={() => setDoctorDialogOpen(false)}
                className="rounded-xl"
              >
                Cancel
              </Button>
              <Button
                type="submit"
                disabled={savingDoctor}
                className="rounded-xl bg-gradient-to-r from-[#172C83] via-[#315CEB] to-[#087DE5] font-semibold text-white"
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
            </DialogFooter>
          </form>
        </DialogContent>
      </Dialog>

      {/* DOCTOR UNAVAILABILITY DIALOG */}
      <DoctorUnavailabilityDialog
        doctor={unavailabilityDoctor}
        open={Boolean(unavailabilityDoctor)}
        onOpenChange={(open) => {
          if (!open) setUnavailabilityDoctorId(null);
        }}
        onDoctorUpdated={handleDoctorUpdated}
      />

      {/* QUICK DOCTOR QR CODE DIALOG */}
      <Dialog
        open={Boolean(qrModalDoctor)}
        onOpenChange={(open) => {
          if (!open) setQrModalDoctorId(null);
        }}
      >
        <DialogContent
          className="max-h-[92dvh] overflow-y-auto sm:max-w-4xl"
          data-testid="dialog-doctor-qr"
        >
          <DialogHeader>
            <DialogTitle className="flex items-center gap-2 text-lg font-extrabold text-[#172B4D]">
              <QrCode className="h-5 w-5 text-[#315CEB]" />
              Doctor QR Code — {qrModalDoctor?.fullName}
            </DialogTitle>
            <DialogDescription>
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
            />
          )}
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
                  Branch Code
                </Label>
                <Input
                  id="branch-code"
                  value={branchForm.branchCode}
                  onChange={(e) =>
                    setBranchForm((f) => ({ ...f, branchCode: e.target.value }))
                  }
                  placeholder="BLR-IND"
                  className="h-10 rounded-xl font-mono uppercase"
                  data-testid="input-branch-code"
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

            <div className="grid gap-3.5 sm:grid-cols-2">
              <div className="space-y-1.5">
                <Label htmlFor="branch-state" className="text-xs font-semibold text-[#172B4D]">
                  State <span className="text-red-500">*</span>
                </Label>
                {stateOptions.length > 0 ? (
                  <Select
                    value={branchForm.state}
                    onValueChange={(v) => setBranchForm((f) => ({ ...f, state: v }))}
                  >
                    <SelectTrigger className="h-10 rounded-xl" data-testid="select-branch-state">
                      <SelectValue placeholder="State" />
                    </SelectTrigger>
                    <SelectContent>
                      {stateOptions.map((s) => (
                        <SelectItem key={s} value={s}>
                          {s}
                        </SelectItem>
                      ))}
                    </SelectContent>
                  </Select>
                ) : (
                  <Input
                    id="branch-state"
                    required
                    value={branchForm.state}
                    onChange={(e) => setBranchForm((f) => ({ ...f, state: e.target.value }))}
                    placeholder="Karnataka"
                    className="h-10 rounded-xl"
                    data-testid="input-branch-state"
                  />
                )}
              </div>

              <div className="space-y-1.5">
                <Label htmlFor="branch-city" className="text-xs font-semibold text-[#172B4D]">
                  City <span className="text-red-500">*</span>
                </Label>
                {cityOptions.length > 0 ? (
                  <Select
                    value={branchForm.city}
                    onValueChange={(v) => setBranchForm((f) => ({ ...f, city: v }))}
                  >
                    <SelectTrigger className="h-10 rounded-xl" data-testid="select-branch-city">
                      <SelectValue placeholder="City" />
                    </SelectTrigger>
                    <SelectContent>
                      {cityOptions.map((c) => (
                        <SelectItem key={c} value={c}>
                          {c}
                        </SelectItem>
                      ))}
                    </SelectContent>
                  </Select>
                ) : (
                  <Input
                    id="branch-city"
                    required
                    value={branchForm.city}
                    onChange={(e) => setBranchForm((f) => ({ ...f, city: e.target.value }))}
                    placeholder="Bengaluru"
                    className="h-10 rounded-xl"
                    data-testid="input-branch-city"
                  />
                )}
              </div>
            </div>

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
    </div>
  );
}
