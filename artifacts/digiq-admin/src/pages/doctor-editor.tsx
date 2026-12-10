import { useEffect, useMemo, useRef, useState, type FormEvent } from 'react';
import { useLocation, useRoute } from 'wouter';
import { useQuery, useQueryClient } from '@tanstack/react-query';
import {
  AlertTriangle,
  ArrowLeft,
  Building2,
  Loader2,
  ShieldOff,
  Stethoscope,
} from 'lucide-react';
import { EmptyState, ErrorState, PageHeader, Panel } from '@/components/kit';
import { useAdminPermission } from '@/components/app-shell';
import {
  DoctorScheduleEditor,
  type EditableSlot,
} from '@/components/doctor-schedule-editor';
import { DoctorSalutationSelect } from '@/components/doctor-salutation-select';
import { DEFAULT_DOCTOR_SALUTATION, formatDoctorName } from '@/lib/doctor-name';
import { Input } from '@/components/ui/input';
import { Label } from '@/components/ui/label';
import { Button } from '@/components/ui/button';
import { Textarea } from '@/components/ui/textarea';
import { Switch } from '@/components/ui/switch';
import { Skeleton } from '@/components/ui/skeleton';
import {
  Select,
  SelectContent,
  SelectItem,
  SelectTrigger,
  SelectValue,
} from '@/components/ui/select';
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
import { useToast } from '@/hooks/use-toast';
import {
  adminFetchJson,
  asApiError,
  errorMessage,
  isUnauthorized,
  triggerUnauthorized,
} from '@/lib/auth';
import type {
  ClinicOpdRoom,
  CrossClinicScheduleOverlap,
  DayOfWeek,
  DoctorBranchMappingPayload,
  DoctorSlot,
  DoctorSlotPayload,
} from '@/lib/clinic-api';
import {
  detectCrossClinicOverlaps,
  formatSlotRange,
} from '@/lib/schedule-utils';
import { cn } from '@/lib/utils';
import type { SpecializationItem } from '@/pages/specializations';
import type { ClinicRegistrationItem } from '@/pages/clinics';
import type { AdminDoctorItem, DoctorStatus } from '@/pages/doctors';

const DOCTORS_API = `${import.meta.env.BASE_URL}api/doctors`;
const SPECIALIZATIONS_API = `${import.meta.env.BASE_URL}api/specializations`;
const CLINICS_API = `${import.meta.env.BASE_URL}api/clinics`;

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

const DOCTOR_HONORIFICS = new Set([
  'DR',
  'PROF',
  'MR',
  'MRS',
  'MS',
  'MISS',
  'SMT',
  'SHRI',
]);

function extractAlnumWords(text: string): string[] {
  return (text.toUpperCase().match(/[A-Z0-9]+/g) || []).filter(Boolean);
}

function getDoctorCandidatePrefixes(fullName: string): string[] {
  const words = extractAlnumWords(fullName);
  const stripped = words.filter((w) => !DOCTOR_HONORIFICS.has(w));
  const chosen = stripped.length > 0 ? stripped : words;
  if (chosen.length === 0) return ['DOC'];

  const candidates: string[] = [];
  if (chosen.length >= 2) {
    const first = chosen[0];
    const last = chosen[chosen.length - 1];
    candidates.push((first[0] + last.slice(0, 2)).slice(0, 4));
    candidates.push((first[0] + last[0]).slice(0, 4));
    candidates.push((first.slice(0, 2) + last[0]).slice(0, 4));
    candidates.push(last.slice(0, 3));
    candidates.push(first.slice(0, 3));
    candidates.push((first.slice(0, 2) + last.slice(0, 2)).slice(0, 4));
  } else {
    const word = chosen[0];
    candidates.push(
      word.length >= 3 ? word.slice(0, 3) : (word + 'DR').slice(0, 3),
    );
    candidates.push(
      word.length >= 4 ? word.slice(0, 4) : (word + 'DOC').slice(0, 4),
    );
  }

  const seen = new Set<string>();
  const uniqueCandidates: string[] = [];
  for (const c of candidates) {
    const clean = c
      .toUpperCase()
      .replace(/[^A-Z0-9]/g, '')
      .slice(0, 6);
    if (clean.length >= 2 && !seen.has(clean)) {
      seen.add(clean);
      uniqueCandidates.push(clean);
    }
  }
  return uniqueCandidates.length > 0 ? uniqueCandidates : ['DOC'];
}

function generateUniqueDoctorTokenPrefix(
  fullName: string,
  existingPrefixes: Set<string>,
): string {
  const candidates = getDoctorCandidatePrefixes(fullName);
  for (const cand of candidates) {
    if (!existingPrefixes.has(cand)) return cand;
  }
  const base = candidates[0];
  let suffix = 2;
  while (true) {
    const suffixStr = String(suffix);
    const candidate = `${base.slice(0, 6 - suffixStr.length)}${suffixStr}`;
    if (!existingPrefixes.has(candidate)) return candidate;
    suffix += 1;
  }
}

interface ClinicSchedulingBranch {
  id: string;
  branchName: string;
  branchCode: string | null;
  city: string | null;
  isPrimary: boolean;
  status: 'active' | 'inactive';
  tokenPrefix: string | null;
  effectiveTokenPrefix: string | null;
}

interface ClinicSchedulingContextResponse {
  clinic: {
    id: string;
    clinicName: string;
    clinicType: 'individual' | 'group';
    tokenPrefix: string | null;
    effectiveTokenPrefix: string | null;
  };
  branches: ClinicSchedulingBranch[];
  rooms: ClinicOpdRoom[];
  existingDoctorTokenPrefixes: Array<{
    doctorId: string;
    tokenPrefix: string;
  }>;
}

interface AdminDoctorSavePayload {
  salutation: string | null;
  fullName: string;
  tokenPrefix: string | null;
  specializationId: string;
  qualification: string | null;
  registrationNumber: string | null;
  experienceYears: number | null;
  consultationFee: number | null;
  avgConsultationMinutes: number | null;
  phoneCountryCode: string;
  phone: string | null;
  email: string | null;
  bio: string | null;
  clinicId: string | null;
  branchId: string | null;
  status: DoctorStatus;
  slots: DoctorSlotPayload[] | null;
  branchMappings: DoctorBranchMappingPayload[] | null;
  confirmOverlaps?: boolean;
}

interface DoctorFormState {
  salutation: string | null;
  fullName: string;
  tokenPrefix: string;
  specializationId: string;
  clinicId: string;
  qualification: string;
  registrationNumber: string;
  experienceYears: string;
  consultationFee: string;
  avgConsultationMinutes: string;
  phoneCountryCode: string;
  phone: string;
  email: string;
  bio: string;
  status: DoctorStatus;
  slots: EditableSlot[];
  mappedBranchIds: string[];
  branchSlots: Record<string, EditableSlot[]>;
}

const EMPTY_FORM: DoctorFormState = {
  salutation: DEFAULT_DOCTOR_SALUTATION,
  fullName: '',
  tokenPrefix: '',
  specializationId: '',
  clinicId: 'none',
  qualification: '',
  registrationNumber: '',
  experienceYears: '',
  consultationFee: '',
  avgConsultationMinutes: '15',
  phoneCountryCode: '+91',
  phone: '',
  email: '',
  bio: '',
  status: 'active',
  slots: [],
  mappedBranchIds: [],
  branchSlots: {},
};

async function fetchSpecializationOptions(
  status: 'all' | 'active',
): Promise<SpecializationItem[]> {
  const data = await adminFetchJson<{ items?: SpecializationItem[] }>(
    `${SPECIALIZATIONS_API}?status=${status}&pageSize=200`,
    {},
    'Failed to load specialization options.',
  );
  return data.items ?? [];
}

async function fetchClinicOptions(): Promise<ClinicRegistrationItem[]> {
  const data = await adminFetchJson<{ items?: ClinicRegistrationItem[] }>(
    `${CLINICS_API}?status=all&pageSize=100`,
    {},
    'Failed to load clinic options.',
  );
  return data.items ?? [];
}

async function fetchDoctorDetail(doctorId: string): Promise<AdminDoctorItem> {
  const data = await adminFetchJson<{ doctor: AdminDoctorItem }>(
    `${DOCTORS_API}/${encodeURIComponent(doctorId)}`,
    {},
    'Failed to load doctor details.',
  );
  return data.doctor;
}

async function fetchClinicContext(
  clinicId: string,
): Promise<ClinicSchedulingContextResponse> {
  return adminFetchJson<ClinicSchedulingContextResponse>(
    `${DOCTORS_API}/clinic-context/${encodeURIComponent(clinicId)}`,
    {},
    'Failed to load clinic scheduling details.',
  );
}

function mapSlotsToEditable(slots: DoctorSlot[]): EditableSlot[] {
  return slots.map((s) => ({
    clientKey: s.id,
    id: s.id,
    dayOfWeek: s.dayOfWeek,
    startTime: s.startTime,
    endTime: s.endTime,
    label: null,
    roomId: s.roomId ?? null,
  }));
}

export default function DoctorEditorPage() {
  const [, setLocation] = useLocation();
  const [isEditRoute, editParams] = useRoute('/doctors/:doctorId/edit');
  const qc = useQueryClient();
  const { toast } = useToast();
  const { can } = useAdminPermission();

  const isEditMode = Boolean(isEditRoute);
  const doctorId = isEditMode ? (editParams?.doctorId ?? '') : '';
  const canPerformAction = isEditMode
    ? can('doctors', 'edit')
    : can('doctors', 'add');

  const [form, setForm] = useState<DoctorFormState>(EMPTY_FORM);
  const [tokenPrefixManuallyEdited, setTokenPrefixManuallyEdited] =
    useState(false);
  const [activeMappingBranchId, setActiveMappingBranchId] = useState('');
  const [formError, setFormError] = useState<string | null>(null);
  const [saving, setSaving] = useState(false);
  const [overlapConfirmState, setOverlapConfirmState] = useState<{
    overlaps: CrossClinicScheduleOverlap[];
    payload: AdminDoctorSavePayload;
  } | null>(null);

  const initializedEditKeyRef = useRef<string | null>(null);
  const autoSelectedGroupClinicRef = useRef<string | null>(null);

  const { data: activeSpecializations = [] } = useQuery({
    queryKey: ['superadmin-specializations-options', 'active'],
    queryFn: () => fetchSpecializationOptions('active'),
    enabled: canPerformAction,
  });

  const { data: allSpecializations = [] } = useQuery({
    queryKey: ['superadmin-specializations-options', 'all'],
    queryFn: () => fetchSpecializationOptions('all'),
    enabled: canPerformAction && isEditMode,
  });

  const { data: clinics = [] } = useQuery({
    queryKey: ['superadmin-clinics-options'],
    queryFn: fetchClinicOptions,
    enabled: canPerformAction,
  });

  const doctorQuery = useQuery({
    queryKey: ['superadmin-doctor', doctorId],
    queryFn: () => fetchDoctorDetail(doctorId),
    enabled: canPerformAction && isEditMode && Boolean(doctorId),
  });

  const editingDoctor = doctorQuery.data ?? null;

  const selectedClinicId = form.clinicId !== 'none' ? form.clinicId : null;

  const clinicContextQuery = useQuery({
    queryKey: ['superadmin-doctor-clinic-context', selectedClinicId],
    queryFn: () => fetchClinicContext(selectedClinicId!),
    enabled: canPerformAction && Boolean(selectedClinicId),
  });

  const clinicContext = clinicContextQuery.data ?? null;
  const branches = clinicContext?.branches ?? [];
  const isGroupClinic =
    Boolean(selectedClinicId) &&
    clinicContext?.clinic.clinicType === 'group' &&
    branches.length > 0;

  // Populate form when editing doctor loads
  useEffect(() => {
    if (!isEditMode || !editingDoctor) return;
    if (initializedEditKeyRef.current === editingDoctor.id) return;

    const editableSlots: EditableSlot[] =
      editingDoctor.slots && editingDoctor.slots.length > 0
        ? mapSlotsToEditable(
            editingDoctor.slots.filter((s) => !s.branchId),
          )
        : (editingDoctor.clinicDays || []).map((day, idx) => ({
            clientKey: `legacy-${day}-${idx}`,
            dayOfWeek: day,
            startTime: editingDoctor.clinicStartTime || '09:00',
            endTime: editingDoctor.clinicEndTime || '17:00',
            label: null,
            roomId: null,
          }));

    const mappedBranchIds: string[] = [];
    const branchSlots: Record<string, EditableSlot[]> = {};
    if (
      editingDoctor.branchMappings &&
      editingDoctor.branchMappings.length > 0
    ) {
      for (const m of editingDoctor.branchMappings) {
        mappedBranchIds.push(m.branchId);
        branchSlots[m.branchId] = mapSlotsToEditable(m.slots || []);
      }
    } else if (editingDoctor.branchId) {
      mappedBranchIds.push(editingDoctor.branchId);
      branchSlots[editingDoctor.branchId] =
        editingDoctor.slots && editingDoctor.slots.length > 0
          ? mapSlotsToEditable(editingDoctor.slots)
          : editableSlots;
    }

    const matchedSpecId =
      editingDoctor.specializationId ??
      allSpecializations.find(
        (s) =>
          s.name.toLowerCase() === editingDoctor.specialization.toLowerCase(),
      )?.id ??
      '';

    setForm({
      salutation: editingDoctor.salutation ?? null,
      fullName: editingDoctor.fullName,
      tokenPrefix:
        editingDoctor.tokenPrefix || editingDoctor.effectiveTokenPrefix || '',
      specializationId: matchedSpecId,
      clinicId: editingDoctor.clinicId ?? 'none',
      qualification: editingDoctor.qualification || '',
      registrationNumber: editingDoctor.registrationNumber || '',
      experienceYears:
        editingDoctor.experienceYears != null
          ? String(editingDoctor.experienceYears)
          : '',
      consultationFee:
        editingDoctor.consultationFee != null
          ? String(editingDoctor.consultationFee)
          : '',
      avgConsultationMinutes:
        editingDoctor.avgConsultationMinutes != null
          ? String(editingDoctor.avgConsultationMinutes)
          : '15',
      phoneCountryCode: editingDoctor.phoneCountryCode || '+91',
      phone: editingDoctor.phone || '',
      email: editingDoctor.email || '',
      bio: editingDoctor.bio || '',
      status: editingDoctor.status,
      slots: editableSlots,
      mappedBranchIds,
      branchSlots,
    });
    setActiveMappingBranchId(mappedBranchIds[0] || '');
    setTokenPrefixManuallyEdited(true);
    setFormError(null);
    initializedEditKeyRef.current = editingDoctor.id;
    autoSelectedGroupClinicRef.current = editingDoctor.clinicId ?? null;
  }, [isEditMode, editingDoctor, allSpecializations]);

  // Fill specializationId in edit mode if allSpecializations loaded after doctorQuery
  useEffect(() => {
    if (
      !isEditMode ||
      !editingDoctor ||
      form.specializationId ||
      allSpecializations.length === 0
    ) {
      return;
    }
    const matched = allSpecializations.find(
      (s) =>
        s.name.toLowerCase() === editingDoctor.specialization.toLowerCase(),
    );
    if (matched) {
      setForm((prev) => ({ ...prev, specializationId: matched.id }));
    }
  }, [isEditMode, editingDoctor, form.specializationId, allSpecializations]);

  // Default specialization in create mode once activeSpecializations loads
  useEffect(() => {
    if (isEditMode) return;
    if (!form.specializationId && activeSpecializations.length > 0) {
      setForm((prev) => ({
        ...prev,
        specializationId: activeSpecializations[0].id,
      }));
    }
  }, [isEditMode, form.specializationId, activeSpecializations]);

  // Auto-select primary/first branch when switching to a group clinic with no branches selected yet
  useEffect(() => {
    if (!selectedClinicId || !clinicContext) return;
    if (
      clinicContext.clinic.clinicType === 'group' &&
      clinicContext.branches.length > 0 &&
      autoSelectedGroupClinicRef.current !== selectedClinicId
    ) {
      autoSelectedGroupClinicRef.current = selectedClinicId;
      setForm((prev) => {
        if (prev.mappedBranchIds.length > 0) return prev;
        const primary =
          clinicContext.branches.find((b) => b.isPrimary) ??
          clinicContext.branches[0];
        if (!primary) return prev;
        setActiveMappingBranchId(primary.id);
        return {
          ...prev,
          mappedBranchIds: [primary.id],
          branchSlots: {
            ...prev.branchSlots,
            [primary.id]: prev.branchSlots[primary.id] || [],
          },
        };
      });
    }
  }, [selectedClinicId, clinicContext]);

  // Live auto-generation of Doctor Token Short Code in Add mode
  useEffect(() => {
    if (isEditMode || tokenPrefixManuallyEdited) return;

    const existingPrefixes = new Set(
      (clinicContext?.existingDoctorTokenPrefixes ?? [])
        .map((p) => p.tokenPrefix.trim().toUpperCase())
        .filter(Boolean),
    );

    const hasMeaningfulName = extractAlnumWords(form.fullName).some(
      (w) => !DOCTOR_HONORIFICS.has(w),
    );
    const nextTokenPrefix = hasMeaningfulName
      ? generateUniqueDoctorTokenPrefix(form.fullName, existingPrefixes)
      : '';

    setForm((prev) => {
      if (prev.tokenPrefix === nextTokenPrefix) return prev;
      return { ...prev, tokenPrefix: nextTokenPrefix };
    });
  }, [
    isEditMode,
    form.fullName,
    tokenPrefixManuallyEdited,
    clinicContext?.existingDoctorTokenPrefixes,
  ]);

  // Specialization options: all active specializations + doctor's current inactive one if editing
  const specializationOptions = useMemo(() => {
    const list = [...activeSpecializations];
    if (
      editingDoctor?.specializationId &&
      !list.some((s) => s.id === editingDoctor.specializationId)
    ) {
      const existingSpec = allSpecializations.find(
        (s) => s.id === editingDoctor.specializationId,
      );
      if (existingSpec) {
        list.unshift(existingSpec);
      }
    }
    return list;
  }, [activeSpecializations, allSpecializations, editingDoctor?.specializationId]);

  // Merge active OPD rooms from clinicContext with any inactive rooms already assigned to this doctor's slots
  const mergedRooms = useMemo<ClinicOpdRoom[]>(() => {
    if (!selectedClinicId) return [];
    const byId = new Map<string, ClinicOpdRoom>();
    for (const r of clinicContext?.rooms ?? []) {
      byId.set(r.id, r);
    }
    if (editingDoctor && editingDoctor.clinicId === selectedClinicId) {
      const allDoctorSlots: DoctorSlot[] = [
        ...(editingDoctor.slots || []),
        ...(editingDoctor.branchMappings || []).flatMap((m) => m.slots || []),
      ];
      for (const s of allDoctorSlots) {
        if (s.room && !byId.has(s.room.id)) {
          byId.set(s.room.id, {
            id: s.room.id,
            clinicId: selectedClinicId,
            branchId: s.branchId ?? null,
            branchName: null,
            roomName: s.room.roomName,
            roomCode: s.room.roomCode,
            floorOrWing: s.room.floorOrWing ?? null,
            notes: null,
            status: s.room.status ?? 'inactive',
            createdAt: null,
            updatedAt: null,
          });
        }
      }
    }
    return Array.from(byId.values());
  }, [selectedClinicId, clinicContext?.rooms, editingDoctor]);

  const liveFormCrossClinicOverlaps = useMemo(() => {
    if (!isGroupClinic || form.mappedBranchIds.length < 2) {
      return [];
    }
    return detectCrossClinicOverlaps(
      form.mappedBranchIds.map((bid) => ({
        branchId: bid,
        branchName:
          branches.find((b) => b.id === bid)?.branchName || 'Clinic',
        status: 'active' as const,
        slots: form.branchSlots[bid] || [],
      })),
    );
  }, [isGroupClinic, branches, form.mappedBranchIds, form.branchSlots]);

  const overlappingBranchIdsInForm = useMemo(() => {
    const ids = new Set<string>();
    for (const o of liveFormCrossClinicOverlaps) {
      ids.add(o.clinicA.branchId);
      ids.add(o.clinicB.branchId);
    }
    return ids;
  }, [liveFormCrossClinicOverlaps]);

  function handleClinicChange(nextClinicId: string) {
    setFormError(null);
    autoSelectedGroupClinicRef.current = null;
    setActiveMappingBranchId('');
    setForm((prev) => ({
      ...prev,
      clinicId: nextClinicId,
      // Strip room assignments that belonged to the previous clinic
      slots: prev.slots.map((s) => ({ ...s, roomId: null })),
      mappedBranchIds: [],
      branchSlots: {},
    }));
  }

  function toggleDoctorBranchMapping(branchId: string) {
    setForm((prev) => {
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

  async function submitPayload(
    payload: AdminDoctorSavePayload,
    confirmOverlaps: boolean,
  ) {
    setSaving(true);
    setFormError(null);
    try {
      const finalPayload: AdminDoctorSavePayload = {
        ...payload,
        confirmOverlaps,
      };
      const url = isEditMode
        ? `${DOCTORS_API}/${encodeURIComponent(doctorId)}`
        : DOCTORS_API;
      const res = await adminFetchJson<{
        doctor: AdminDoctorItem;
        message: string;
      }>(
        url,
        {
          method: isEditMode ? 'PUT' : 'POST',
          body: JSON.stringify(finalPayload),
        },
        'Failed to save doctor.',
      );
      setOverlapConfirmState(null);
      await Promise.all([
        qc.invalidateQueries({ queryKey: ['superadmin-doctors'] }),
        qc.invalidateQueries({ queryKey: ['superadmin-specializations'] }),
        ...(isEditMode
          ? [qc.invalidateQueries({ queryKey: ['superadmin-doctor', doctorId] })]
          : []),
      ]);
      toast({
        title: isEditMode ? 'Doctor updated' : 'Doctor added',
        description: res.message,
      });
      setLocation('/doctors');
    } catch (err) {
      if (isUnauthorized(err)) {
        triggerUnauthorized();
        return;
      }
      const apiErr = asApiError(err);
      if (
        !confirmOverlaps &&
        apiErr.data?.code === 'CROSS_CLINIC_SCHEDULE_OVERLAP' &&
        Array.isArray(apiErr.data?.overlaps) &&
        apiErr.data.overlaps.length > 0
      ) {
        setOverlapConfirmState({
          overlaps: apiErr.data.overlaps as CrossClinicScheduleOverlap[],
          payload,
        });
        return;
      }
      setOverlapConfirmState(null);
      setFormError(errorMessage(err, 'Failed to save doctor.'));
    } finally {
      setSaving(false);
    }
  }

  async function handleSubmit(e: FormEvent) {
    e.preventDefault();
    setFormError(null);

    if (form.fullName.trim().length < 2) {
      setFormError('Doctor full name must be at least 2 characters.');
      return;
    }
    if (!form.specializationId) {
      setFormError('Please select a specialization from the master list.');
      return;
    }
    if (form.email.trim() && !form.email.trim().includes('@')) {
      setFormError('Please enter a valid email address.');
      return;
    }
    if (form.phone.trim()) {
      const digits = form.phone.replace(/\D/g, '');
      if (digits.length < 6 || digits.length > 15) {
        setFormError('Phone number must contain between 6 and 15 digits.');
        return;
      }
    }
    const rawTokenPrefix = form.tokenPrefix.trim().toUpperCase();
    if (rawTokenPrefix && !/^[A-Z0-9]{2,6}$/.test(rawTokenPrefix)) {
      setFormError(
        'Doctor token short code must be 2 to 6 uppercase letters or numbers.',
      );
      return;
    }

    let branchMappingsPayload: DoctorBranchMappingPayload[] | null = null;
    if (isGroupClinic) {
      branchMappingsPayload = [];
      for (const bid of form.mappedBranchIds) {
        const bSlots = form.branchSlots[bid] || [];
        const bName =
          branches.find((b) => b.id === bid)?.branchName || 'selected clinic';
        for (const slot of bSlots) {
          if (!slot.startTime || !slot.endTime || slot.endTime <= slot.startTime) {
            setFormError(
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
          })),
        });
      }
    } else {
      for (const slot of form.slots) {
        if (!slot.startTime || !slot.endTime || slot.endTime <= slot.startTime) {
          setFormError(
            `End time must be later than start time for ${slot.dayOfWeek} (${slot.startTime || '--'} - ${slot.endTime || '--'}).`,
          );
          return;
        }
      }
    }

    const payload: AdminDoctorSavePayload = {
      salutation: form.salutation,
      fullName: form.fullName.trim(),
      tokenPrefix: rawTokenPrefix || null,
      specializationId: form.specializationId,
      qualification: form.qualification.trim() || null,
      registrationNumber: form.registrationNumber.trim() || null,
      experienceYears: form.experienceYears.trim()
        ? Number(form.experienceYears)
        : null,
      consultationFee: form.consultationFee.trim()
        ? Number(form.consultationFee)
        : null,
      avgConsultationMinutes: form.avgConsultationMinutes.trim()
        ? Number(form.avgConsultationMinutes)
        : 15,
      phoneCountryCode: form.phoneCountryCode,
      phone: form.phone.trim() || null,
      email: form.email.trim() || null,
      bio: form.bio.trim() || null,
      clinicId: selectedClinicId,
      branchId: isGroupClinic ? (form.mappedBranchIds[0] ?? null) : null,
      status: form.status,
      slots: isGroupClinic
        ? null
        : form.slots.map((s) => ({
            id: s.id || null,
            dayOfWeek: s.dayOfWeek,
            startTime: s.startTime,
            endTime: s.endTime,
            label: null,
            roomId: selectedClinicId ? (s.roomId || null) : null,
          })),
      branchMappings: branchMappingsPayload,
    };

    if (isGroupClinic && liveFormCrossClinicOverlaps.length > 0) {
      setOverlapConfirmState({
        overlaps: liveFormCrossClinicOverlaps,
        payload,
      });
      return;
    }

    await submitPayload(payload, false);
  }

  if (!canPerformAction) {
    return (
      <div>
        <PageHeader
          eyebrow="Operations"
          title={isEditMode ? 'Edit Doctor' : 'Add Doctor'}
          actions={
            <Button
              type="button"
              variant="outline"
              onClick={() => setLocation('/doctors')}
              className="rounded-xl"
            >
              <ArrowLeft className="mr-1.5 h-4 w-4" />
              Back to Doctors
            </Button>
          }
        />
        <Panel>
          <EmptyState
            icon={<ShieldOff className="h-5 w-5" />}
            title="Permission required"
            description={`You do not have permission to ${isEditMode ? 'edit' : 'add'} doctors.`}
          />
        </Panel>
      </div>
    );
  }

  if (isEditMode && doctorQuery.isLoading) {
    return (
      <div className="space-y-5">
        <PageHeader
          eyebrow="Operations"
          title="Edit Doctor"
          description="Loading doctor profile and weekly schedule…"
          actions={
            <Button
              type="button"
              variant="outline"
              onClick={() => setLocation('/doctors')}
              className="rounded-xl"
            >
              <ArrowLeft className="mr-1.5 h-4 w-4" />
              Back to Doctors
            </Button>
          }
        />
        <Panel>
          <div className="space-y-4 p-6">
            <Skeleton className="h-10 w-full rounded-xl" />
            <Skeleton className="h-10 w-full rounded-xl" />
            <Skeleton className="h-32 w-full rounded-xl" />
          </div>
        </Panel>
      </div>
    );
  }

  if (isEditMode && doctorQuery.isError) {
    return (
      <div className="space-y-5">
        <PageHeader
          eyebrow="Operations"
          title="Edit Doctor"
          actions={
            <Button
              type="button"
              variant="outline"
              onClick={() => setLocation('/doctors')}
              className="rounded-xl"
            >
              <ArrowLeft className="mr-1.5 h-4 w-4" />
              Back to Doctors
            </Button>
          }
        />
        <Panel>
          <ErrorState
            message={errorMessage(
              doctorQuery.error,
              'Failed to load doctor details.',
            )}
            onRetry={() => doctorQuery.refetch()}
          />
        </Panel>
      </div>
    );
  }

  const clinicTokenPrefixPreview =
    clinicContext?.clinic.effectiveTokenPrefix || 'CLN';
  const doctorTokenPrefixPreview =
    form.tokenPrefix || editingDoctor?.effectiveTokenPrefix || 'DR';

  return (
    <div className="space-y-5" data-testid="page-admin-doctor-editor">
      <PageHeader
        eyebrow="Operations · Doctors"
        title={isEditMode ? 'Edit Doctor' : 'Add Doctor'}
        description={
          isEditMode
            ? `Update profile details, token short code, OPD room assignments, and weekly schedule for ${editingDoctor ? formatDoctorName(editingDoctor) : 'this doctor'}.`
            : 'Register a doctor with full credentials, token short code, clinic assignment, and weekly consultation slots.'
        }
        actions={
          <Button
            type="button"
            variant="outline"
            onClick={() => setLocation('/doctors')}
            className="rounded-xl"
            data-testid="button-back-to-doctors"
          >
            <ArrowLeft className="mr-1.5 h-4 w-4" />
            Back to Doctors
          </Button>
        }
      />

      <form onSubmit={handleSubmit} className="space-y-5">
        {formError && (
          <div
            className="flex items-start gap-2.5 rounded-2xl border border-rose-200 bg-rose-50 px-4 py-3 text-xs font-medium text-rose-800"
            role="alert"
            data-testid="text-doctor-form-error"
          >
            <AlertTriangle className="mt-0.5 h-4 w-4 shrink-0 text-rose-600" />
            <span>{formError}</span>
          </div>
        )}

        {/* Panel 1: Doctor Profile & Contact */}
        <Panel
          title="Doctor Profile & Contact"
          subtitle="Basic credentials, consultation settings, clinic assignment, and patient-facing details."
        >
          <div className="space-y-5 p-5 sm:p-6">
            <div className="grid gap-4 sm:grid-cols-12">
              <div className="space-y-1.5 sm:col-span-3">
                <Label
                  htmlFor="doc-salutation"
                  className="text-xs font-semibold text-[#172B4D]"
                >
                  Salutation
                </Label>
                <DoctorSalutationSelect
                  id="doc-salutation"
                  value={form.salutation}
                  onChange={(next) =>
                    setForm((f) => ({ ...f, salutation: next }))
                  }
                  testId="select-doctor-salutation"
                />
              </div>

              <div className="space-y-1.5 sm:col-span-5">
                <Label
                  htmlFor="doc-name"
                  className="text-xs font-semibold text-[#172B4D]"
                >
                  Doctor Full Name <span className="text-red-500">*</span>
                </Label>
                <Input
                  id="doc-name"
                  required
                  maxLength={160}
                  value={form.fullName}
                  onChange={(e) =>
                    setForm((f) => ({ ...f, fullName: e.target.value }))
                  }
                  placeholder="Ananya Sharma"
                  className="h-10 rounded-xl"
                  data-testid="input-doctor-name"
                />
              </div>

              <div className="space-y-1.5 sm:col-span-4">
                <Label
                  htmlFor="doc-spec"
                  className="text-xs font-semibold text-[#172B4D]"
                >
                  Specialization <span className="text-red-500">*</span>
                </Label>
                <Select
                  value={form.specializationId}
                  onValueChange={(v) =>
                    setForm((f) => ({ ...f, specializationId: v }))
                  }
                >
                  <SelectTrigger
                    id="doc-spec"
                    className="h-10 rounded-xl"
                    data-testid="select-doctor-specialization"
                  >
                    <SelectValue placeholder="Select specialization" />
                  </SelectTrigger>
                  <SelectContent>
                    {specializationOptions.map((spec) => (
                      <SelectItem key={spec.id} value={spec.id}>
                        {spec.name}
                        {spec.status === 'inactive' ? ' (Inactive)' : ''}
                      </SelectItem>
                    ))}
                  </SelectContent>
                </Select>
              </div>
            </div>

            <div className="grid gap-4 sm:grid-cols-2">
              <div className="space-y-1.5">
                <Label
                  htmlFor="doc-clinic"
                  className="text-xs font-semibold text-[#172B4D]"
                >
                  Clinic{' '}
                  <span className="font-normal text-[#718096]">(optional)</span>
                </Label>
                <Select value={form.clinicId} onValueChange={handleClinicChange}>
                  <SelectTrigger
                    id="doc-clinic"
                    className="h-10 rounded-xl"
                    data-testid="select-doctor-clinic"
                  >
                    <SelectValue />
                  </SelectTrigger>
                  <SelectContent>
                    <SelectItem value="none">No clinic assigned</SelectItem>
                    {clinics.map((c) => (
                      <SelectItem key={c.id} value={c.id}>
                        {c.clinicName}
                      </SelectItem>
                    ))}
                  </SelectContent>
                </Select>
                {selectedClinicId && clinicContextQuery.isLoading && (
                  <p className="flex items-center gap-1.5 text-[11px] text-[#718096]">
                    <Loader2 className="h-3 w-3 animate-spin" />
                    Loading clinic branches and OPD rooms…
                  </p>
                )}
              </div>

              <div className="space-y-1.5">
                <Label
                  htmlFor="doc-token-prefix"
                  className="text-xs font-semibold text-[#172B4D]"
                >
                  Doctor Token Short Code{' '}
                  <span className="font-normal text-[#718096]">
                    (
                    {isEditMode
                      ? '2–6 chars, editable'
                      : 'Auto-generated, editable, 2–6 chars'}
                    )
                  </span>
                </Label>
                <Input
                  id="doc-token-prefix"
                  value={form.tokenPrefix}
                  onChange={(e) => {
                    setTokenPrefixManuallyEdited(true);
                    setForm((f) => ({
                      ...f,
                      tokenPrefix: e.target.value
                        .toUpperCase()
                        .replace(/[^A-Z0-9]/g, '')
                        .slice(0, 6),
                    }));
                  }}
                  placeholder={
                    editingDoctor?.effectiveTokenPrefix
                      ? `Auto: ${editingDoctor.effectiveTokenPrefix}`
                      : 'Auto-generated from doctor name (e.g. ASH)'
                  }
                  maxLength={6}
                  className="h-10 rounded-xl font-mono uppercase tracking-wider"
                  data-testid="input-doctor-token-prefix"
                />
                <p className="text-[11px] text-[#718096]">
                  2–6 letters/digits used in token codes like{' '}
                  <span
                    className="font-mono font-semibold text-[#172C83]"
                    data-testid="text-token-code-preview"
                  >
                    {clinicTokenPrefixPreview}-{doctorTokenPrefixPreview}-01
                  </span>
                  .
                </p>
              </div>
            </div>

            <div className="grid gap-4 sm:grid-cols-2">
              <div className="space-y-1.5">
                <Label
                  htmlFor="doc-qual"
                  className="text-xs font-semibold text-[#172B4D]"
                >
                  Qualification
                </Label>
                <Input
                  id="doc-qual"
                  maxLength={160}
                  value={form.qualification}
                  onChange={(e) =>
                    setForm((f) => ({ ...f, qualification: e.target.value }))
                  }
                  placeholder="MBBS, MD"
                  className="h-10 rounded-xl"
                  data-testid="input-doctor-qualification"
                />
              </div>

              <div className="space-y-1.5">
                <Label
                  htmlFor="doc-reg"
                  className="text-xs font-semibold text-[#172B4D]"
                >
                  Medical Reg. Number
                </Label>
                <Input
                  id="doc-reg"
                  maxLength={80}
                  value={form.registrationNumber}
                  onChange={(e) =>
                    setForm((f) => ({
                      ...f,
                      registrationNumber: e.target.value,
                    }))
                  }
                  placeholder="e.g. KMC-84920"
                  className="h-10 rounded-xl"
                  data-testid="input-doctor-reg"
                />
              </div>
            </div>

            <div className="grid gap-4 sm:grid-cols-3">
              <div className="space-y-1.5">
                <Label
                  htmlFor="doc-exp"
                  className="text-xs font-semibold text-[#172B4D]"
                >
                  Experience (yrs)
                </Label>
                <Input
                  id="doc-exp"
                  type="number"
                  min={0}
                  max={80}
                  value={form.experienceYears}
                  onChange={(e) =>
                    setForm((f) => ({ ...f, experienceYears: e.target.value }))
                  }
                  placeholder="10"
                  className="h-10 rounded-xl"
                  data-testid="input-doctor-experience"
                />
              </div>

              <div className="space-y-1.5">
                <Label
                  htmlFor="doc-fee"
                  className="text-xs font-semibold text-[#172B4D]"
                >
                  Consultation Fee (₹)
                </Label>
                <Input
                  id="doc-fee"
                  type="number"
                  min={0}
                  max={100000}
                  value={form.consultationFee}
                  onChange={(e) =>
                    setForm((f) => ({ ...f, consultationFee: e.target.value }))
                  }
                  placeholder="600"
                  className="h-10 rounded-xl"
                  data-testid="input-doctor-fee"
                />
              </div>

              <div className="space-y-1.5">
                <Label
                  htmlFor="doc-mins"
                  className="text-xs font-semibold text-[#172B4D]"
                >
                  Avg. Slot (mins)
                </Label>
                <Input
                  id="doc-mins"
                  type="number"
                  min={5}
                  max={180}
                  value={form.avgConsultationMinutes}
                  onChange={(e) =>
                    setForm((f) => ({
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
                <Label
                  htmlFor="doc-phone"
                  className="text-xs font-semibold text-[#172B4D]"
                >
                  Phone Number
                </Label>
                <div className="flex flex-col gap-2 sm:flex-row">
                  <Select
                    value={form.phoneCountryCode}
                    onValueChange={(v) =>
                      setForm((f) => ({ ...f, phoneCountryCode: v }))
                    }
                  >
                    <SelectTrigger
                      className="h-10 w-full shrink-0 rounded-xl sm:w-[165px]"
                      data-testid="select-doctor-country-code"
                    >
                      <SelectValue />
                    </SelectTrigger>
                    <SelectContent>
                      {COUNTRY_CODES.map((c) => (
                        <SelectItem key={c.code} value={c.code}>
                          {c.label}
                        </SelectItem>
                      ))}
                    </SelectContent>
                  </Select>
                  <Input
                    id="doc-phone"
                    type="tel"
                    maxLength={20}
                    value={form.phone}
                    onChange={(e) =>
                      setForm((f) => ({ ...f, phone: e.target.value }))
                    }
                    placeholder="9876543210"
                    className="h-10 flex-1 rounded-xl"
                    data-testid="input-doctor-phone"
                  />
                </div>
              </div>

              <div className="space-y-1.5">
                <Label
                  htmlFor="doc-email"
                  className="text-xs font-semibold text-[#172B4D]"
                >
                  Email Address
                </Label>
                <Input
                  id="doc-email"
                  type="email"
                  maxLength={255}
                  value={form.email}
                  onChange={(e) =>
                    setForm((f) => ({ ...f, email: e.target.value }))
                  }
                  placeholder="doctor@clinic.in"
                  className="h-10 rounded-xl"
                  data-testid="input-doctor-email"
                />
              </div>
            </div>

            <div className="space-y-1.5">
              <Label
                htmlFor="doc-bio"
                className="text-xs font-semibold text-[#172B4D]"
              >
                Short Bio
              </Label>
              <Textarea
                id="doc-bio"
                rows={3}
                maxLength={1000}
                value={form.bio}
                onChange={(e) =>
                  setForm((f) => ({ ...f, bio: e.target.value }))
                }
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
                  Inactive doctors are hidden from public QR booking pages.
                </div>
              </div>
              <Switch
                checked={form.status === 'active'}
                onCheckedChange={(checked) =>
                  setForm((f) => ({
                    ...f,
                    status: checked ? 'active' : 'inactive',
                  }))
                }
                data-testid="switch-doctor-status"
              />
            </div>
          </div>
        </Panel>

        {/* Panel 2: Weekly Schedule or Clinic Mapping & Per-Clinic Schedule */}
        <Panel
          title={
            isGroupClinic
              ? 'Clinic Mapping & Per-Clinic Schedule'
              : 'Weekly Schedule'
          }
          subtitle={
            isGroupClinic
              ? 'Select every branch where this doctor practices and configure working days, time slots, and OPD rooms for each.'
              : 'Configure working days, predefined consultation time slots, and OPD room assignments.'
          }
        >
          <div className="space-y-4 p-5 sm:p-6">
            {selectedClinicId && clinicContextQuery.isError && (
              <div className="rounded-xl border border-rose-200 bg-rose-50 px-3.5 py-2.5 text-xs text-rose-800">
                {errorMessage(
                  clinicContextQuery.error,
                  'Could not load branches and OPD rooms for the selected clinic.',
                )}
              </div>
            )}

            {isGroupClinic ? (
              <>
                <div className="space-y-2.5 rounded-2xl border border-[#DCE6F7] bg-[#F8FAFE] p-4">
                  <div>
                    <Label className="text-xs font-bold text-[#172B4D]">
                      Map Doctor to Clinics ({form.mappedBranchIds.length}{' '}
                      selected)
                    </Label>
                    <p className="text-[11px] text-[#718096]">
                      Select every branch where this doctor practices, then
                      configure independent working days, slots, and OPD rooms
                      per branch below.
                    </p>
                  </div>
                  <div className="flex flex-wrap gap-2">
                    {branches.map((b) => {
                      const selected = form.mappedBranchIds.includes(b.id);
                      const slotCount = (form.branchSlots[b.id] || []).length;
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

                {form.mappedBranchIds.length > 0 ? (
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
                              Schedule overlap detected across clinics (
                              {liveFormCrossClinicOverlaps.length})
                            </p>
                            <p className="text-[11px] leading-relaxed text-amber-800">
                              This doctor has overlapping consultation hours at
                              two or more clinics on the same day. You can still
                              save after confirming.
                            </p>
                            <ul className="space-y-1 pt-0.5 text-[11px] text-amber-900">
                              {liveFormCrossClinicOverlaps.map((o, idx) => (
                                <li
                                  key={`${o.dayOfWeek}-${o.clinicA.branchId}-${o.clinicB.branchId}-${o.overlapStartTime}-${idx}`}
                                  className="flex flex-wrap items-center gap-x-1.5 gap-y-0.5 rounded-lg border border-amber-200/80 bg-white/75 px-2.5 py-1"
                                >
                                  <span className="font-bold text-amber-900">
                                    {o.dayOfWeek}
                                  </span>
                                  <span className="text-amber-700">·</span>
                                  <span className="font-semibold">
                                    Overlap{' '}
                                    {formatSlotRange(
                                      o.overlapStartTime,
                                      o.overlapEndTime,
                                    )}
                                  </span>
                                  <span className="text-amber-700">—</span>
                                  <span>
                                    <span className="font-semibold">
                                      {o.clinicA.branchName}
                                    </span>{' '}
                                    (
                                    {formatSlotRange(
                                      o.clinicA.startTime,
                                      o.clinicA.endTime,
                                    )}
                                    ) &amp;{' '}
                                    <span className="font-semibold">
                                      {o.clinicB.branchName}
                                    </span>{' '}
                                    (
                                    {formatSlotRange(
                                      o.clinicB.startTime,
                                      o.clinicB.endTime,
                                    )}
                                    )
                                  </span>
                                </li>
                              ))}
                            </ul>
                          </div>
                        </div>
                      </div>
                    )}

                    <div className="flex flex-wrap items-center gap-1.5 border-b border-[#E6ECF7] pb-3">
                      {form.mappedBranchIds.map((bid) => {
                        const b = branches.find((br) => br.id === bid);
                        const isCurrent =
                          (activeMappingBranchId || form.mappedBranchIds[0]) ===
                          bid;
                        const slotCount = (form.branchSlots[bid] || []).length;
                        const hasBranchOverlap =
                          overlappingBranchIdsInForm.has(bid);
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
                        form.mappedBranchIds.includes(activeMappingBranchId)
                          ? activeMappingBranchId
                          : form.mappedBranchIds[0];
                      return (
                        <DoctorScheduleEditor
                          key={currentBid}
                          slots={form.branchSlots[currentBid] || []}
                          onChange={(nextSlots) =>
                            setForm((f) => ({
                              ...f,
                              branchSlots: {
                                ...f.branchSlots,
                                [currentBid]: nextSlots,
                              },
                            }))
                          }
                          rooms={mergedRooms.filter(
                            (r) => r.branchId === currentBid,
                          )}
                          roomConflictError={formError}
                        />
                      );
                    })()}
                  </div>
                ) : (
                  <div className="rounded-xl border border-dashed border-[#D8E2F2] bg-[#F8FAFE] px-4 py-5 text-center text-xs text-[#718096]">
                    Select at least one clinic branch above to configure
                    per-branch working days and time slots.
                  </div>
                )}
              </>
            ) : (
              <DoctorScheduleEditor
                slots={form.slots}
                onChange={(nextSlots) =>
                  setForm((f) => ({ ...f, slots: nextSlots }))
                }
                rooms={
                  selectedClinicId
                    ? mergedRooms.filter((r) => !r.branchId)
                    : []
                }
                roomConflictError={formError}
              />
            )}
          </div>
        </Panel>

        <div className="flex flex-wrap items-center justify-end gap-3 rounded-2xl border border-[#E6ECF7] bg-white px-5 py-4 shadow-sm">
          <Button
            type="button"
            variant="outline"
            onClick={() => setLocation('/doctors')}
            disabled={saving}
            className="h-10 rounded-xl px-5"
            data-testid="button-cancel-doctor"
          >
            Cancel
          </Button>
          <Button
            type="submit"
            disabled={saving}
            className="h-10 rounded-xl bg-gradient-to-r from-[#172C83] via-[#315CEB] to-[#087DE5] px-6 font-semibold text-white hover:opacity-95"
            data-testid="button-save-doctor"
          >
            {saving ? (
              <>
                <Loader2 className="mr-2 h-4 w-4 animate-spin" />
                Saving…
              </>
            ) : (
              <>
                <Stethoscope className="mr-2 h-4 w-4" />
                {isEditMode ? 'Save Changes' : 'Add Doctor'}
              </>
            )}
          </Button>
        </div>
      </form>

      {/* Cross-clinic overlap confirmation dialog */}
      <AlertDialog
        open={Boolean(overlapConfirmState)}
        onOpenChange={(open) => {
          if (!open && !saving) {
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
              This doctor is scheduled during overlapping hours at more than one
              clinic on the same weekday. Review the conflicts below — you can
              go back to adjust the slots or save anyway.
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
                    Overlap:{' '}
                    {formatSlotRange(o.overlapStartTime, o.overlapEndTime)}
                  </span>
                </div>
                <div className="mt-1.5 space-y-0.5 text-[11px] text-[#4A5975]">
                  <div>
                    <span className="font-semibold text-[#172B4D]">
                      {o.clinicA.branchName}
                    </span>
                    : {formatSlotRange(o.clinicA.startTime, o.clinicA.endTime)}
                  </div>
                  <div>
                    <span className="font-semibold text-[#172B4D]">
                      {o.clinicB.branchName}
                    </span>
                    : {formatSlotRange(o.clinicB.startTime, o.clinicB.endTime)}
                  </div>
                </div>
              </div>
            ))}
          </div>
          <AlertDialogFooter>
            <AlertDialogCancel
              disabled={saving}
              className="rounded-xl text-xs"
              data-testid="button-cancel-overlap-dialog"
            >
              Cancel &amp; Adjust
            </AlertDialogCancel>
            <AlertDialogAction
              disabled={!overlapConfirmState || saving}
              onClick={(e) => {
                e.preventDefault();
                if (!overlapConfirmState) return;
                submitPayload(overlapConfirmState.payload, true);
              }}
              className="rounded-xl bg-amber-600 text-xs font-semibold text-white hover:bg-amber-700"
              data-testid="button-confirm-save-overlaps"
            >
              {saving ? (
                <>
                  <Loader2 className="mr-1.5 h-3.5 w-3.5 animate-spin" />
                  Saving…
                </>
              ) : (
                'Save Anyway'
              )}
            </AlertDialogAction>
          </AlertDialogFooter>
        </AlertDialogContent>
      </AlertDialog>
    </div>
  );
}
