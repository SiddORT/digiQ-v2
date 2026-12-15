import { useEffect, useMemo, useState } from 'react';
import { useLocation } from 'wouter';
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import {
  AlertTriangle,
  Building2,
  Calendar,
  CheckCircle2,
  CreditCard,
  ExternalLink,
  Loader2,
  Lock,
  Mail,
  MessageSquare,
  PlusCircle,
  RefreshCw,
  RotateCw,
  Search,
  Sparkles,
  Ticket,
  X,
} from 'lucide-react';
import {
  EmptyState,
  ErrorState,
  Panel,
  StatCard,
  TableSkeleton,
} from '@/components/kit';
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
import { useToast } from '@/hooks/use-toast';
import { errorMessage, isUnauthorized, triggerUnauthorized } from '@/lib/auth';
import { adminClinicDetailsApi } from '@/lib/admin-clinic-details-api';
import {
  billingCycleLabel,
  computeDefaultExpiryDateInput,
  fetchAssignableClinics,
  fetchEnrolledClinicsOverview,
  formatInr,
  pricingModelLabel,
  todayDateInputIst,
  type EnrolledClinicPlanOverviewItem,
  type SubscriptionPlan,
} from '@/lib/plans-api';
import { cn } from '@/lib/utils';

function currentMonthIst(): string {
  const now = new Date();
  const ist = new Date(now.getTime() + 5.5 * 60 * 60 * 1000);
  return ist.toISOString().slice(0, 7);
}

export function EnableClinicPlanDialog({
  open,
  onOpenChange,
  plans,
  initialPlanId,
  initialClinic,
  onSuccess,
}: {
  open: boolean;
  onOpenChange: (open: boolean) => void;
  plans: SubscriptionPlan[];
  initialPlanId?: string | null;
  initialClinic?: { id: string; clinicName: string; currentPlanId?: string | null } | null;
  onSuccess?: () => void;
}) {
  const { toast } = useToast();
  const qc = useQueryClient();

  const activePlans = useMemo(
    () => plans.filter((p) => p.status === 'active' && p.pricingModel !== 'free_plan'),
    [plans],
  );

  const [clinicSearch, setClinicSearch] = useState('');
  const [selectedClinicId, setSelectedClinicId] = useState<string>('');
  const [selectedPlanId, setSelectedPlanId] = useState<string>('');
  const [startDate, setStartDate] = useState<string>(todayDateInputIst());
  const [expiryDate, setExpiryDate] = useState<string>('');
  const [formError, setFormError] = useState<string | null>(null);

  const clinicsQuery = useQuery({
    queryKey: ['superadmin-assignable-clinics', clinicSearch],
    queryFn: () => fetchAssignableClinics(clinicSearch),
    enabled: open && !initialClinic,
  });

  useEffect(() => {
    if (!open) return;
    const today = todayDateInputIst();
    const resolvedPlanId =
      initialPlanId || initialClinic?.currentPlanId || activePlans[0]?.id || '';
    const matchedPlan = plans.find((p) => p.id === resolvedPlanId) ?? activePlans[0];
    setClinicSearch('');
    setSelectedClinicId(initialClinic?.id ?? '');
    setSelectedPlanId(resolvedPlanId);
    setStartDate(today);
    setExpiryDate(computeDefaultExpiryDateInput(matchedPlan?.billingCycle, today));
    setFormError(null);
  }, [open, initialPlanId, initialClinic, activePlans, plans]);

  const selectedPlan = useMemo(
    () => plans.find((p) => p.id === selectedPlanId) ?? null,
    [plans, selectedPlanId],
  );

  const assignMutation = useMutation({
    mutationFn: () =>
      adminClinicDetailsApi.assignPlan(selectedClinicId, selectedPlanId, {
        planStartedAt: startDate || undefined,
        planExpiresAt: expiryDate || undefined,
      }),
    onSuccess: (res) => {
      toast({
        title: initialClinic ? 'Plan renewed / updated' : 'Plan enabled for clinic',
        description: res.message,
      });
      qc.invalidateQueries({ queryKey: ['superadmin-enrolled-clinics'] });
      qc.invalidateQueries({ queryKey: ['admin-clinic-details', selectedClinicId] });
      qc.invalidateQueries({ queryKey: ['admin-clinic-quota-usage', selectedClinicId] });
      onOpenChange(false);
      onSuccess?.();
    },
    onError: (err) => {
      if (isUnauthorized(err)) {
        triggerUnauthorized();
        return;
      }
      setFormError(errorMessage(err, 'Failed to enable subscription plan.'));
    },
  });

  function handleSubmit(e: React.FormEvent) {
    e.preventDefault();
    setFormError(null);
    if (!selectedClinicId) {
      setFormError('Please select a clinic.');
      return;
    }
    if (!selectedPlanId) {
      setFormError('Please select an active subscription plan.');
      return;
    }
    if (startDate && expiryDate && expiryDate <= startDate) {
      setFormError('Expiry date must be after the start date.');
      return;
    }
    assignMutation.mutate();
  }

  return (
    <Dialog open={open} onOpenChange={onOpenChange}>
      <DialogContent
        className="flex max-h-[min(90vh,calc(100dvh-2rem))] max-w-lg flex-col gap-0 overflow-hidden rounded-2xl border-[#DCE6F7] p-0 sm:rounded-2xl sm:p-0"
        data-testid="dialog-enable-clinic-plan"
      >
        <div className="shrink-0 border-b border-[#EEF4FF] bg-gradient-to-r from-[#F6F9FF] to-[#EEF4FF] py-4 pl-6 pr-12">
          <DialogHeader className="text-left">
            <div className="flex items-start gap-2.5">
              <div className="grid h-9 w-9 shrink-0 place-items-center rounded-xl bg-gradient-to-br from-[#172C83] to-[#087DE5] text-white shadow-xs">
                <CreditCard className="h-4.5 w-4.5" />
              </div>
              <div className="min-w-0">
                <DialogTitle className="text-base font-extrabold leading-snug text-[#172B4D]">
                  {initialClinic ? `Renew / Update Plan — ${initialClinic.clinicName}` : 'Enable Plan for Clinic'}
                </DialogTitle>
                <DialogDescription className="mt-0.5 text-xs text-[#5F6F86]">
                  Assign or renew a subscription plan with an explicit expiry date. Bookings unlock immediately on renewal.
                </DialogDescription>
              </div>
            </div>
          </DialogHeader>
        </div>

        <form onSubmit={handleSubmit} className="flex min-h-0 flex-1 flex-col">
          <div className="min-h-0 flex-1 space-y-4 overflow-y-auto px-6 py-5">
          {/* Clinic selector */}
          {!initialClinic && (
            <div className="space-y-1.5">
              <Label className="text-xs font-bold text-[#172B4D]">1. Select Clinic</Label>
              <div className="relative">
                <Search className="pointer-events-none absolute left-3 top-1/2 h-3.5 w-3.5 -translate-y-1/2 text-[#718096]" />
                <Input
                  type="text"
                  value={clinicSearch}
                  onChange={(e) => setClinicSearch(e.target.value)}
                  placeholder="Filter clinics by name, phone, or city…"
                  className="h-9 rounded-xl border-[#DCE6F7] pl-8.5 text-xs"
                  data-testid="input-enable-plan-clinic-search"
                />
              </div>
              <select
                value={selectedClinicId}
                onChange={(e) => setSelectedClinicId(e.target.value)}
                required
                className="h-10 w-full rounded-xl border border-[#DCE6F7] bg-white px-3 text-xs font-semibold text-[#172B4D] focus:border-[#315CEB] focus:outline-none"
                data-testid="select-enable-plan-clinic"
              >
                <option value="">
                  {clinicsQuery.isLoading ? 'Loading clinics…' : 'Choose a clinic…'}
                </option>
                {(clinicsQuery.data ?? []).map((c) => (
                  <option key={c.id} value={c.id}>
                    {c.clinicName} {c.city ? `(${c.city})` : ''} · {c.phone}
                  </option>
                ))}
              </select>
            </div>
          )}

          {/* Plan selector */}
          <div className="space-y-1.5">
            <Label className="text-xs font-bold text-[#172B4D]">
              {initialClinic ? '1. Subscription Plan' : '2. Subscription Plan'}
            </Label>
            <select
              value={selectedPlanId}
              onChange={(e) => {
                const nextId = e.target.value;
                setSelectedPlanId(nextId);
                const matched = plans.find((p) => p.id === nextId);
                setExpiryDate(computeDefaultExpiryDateInput(matched?.billingCycle, startDate));
              }}
              required
              className="h-10 w-full rounded-xl border border-[#DCE6F7] bg-white px-3 text-xs font-semibold text-[#172B4D] focus:border-[#315CEB] focus:outline-none"
              data-testid="select-enable-plan-plan"
            >
              <option value="">Select an active plan…</option>
              {activePlans.map((p) => (
                <option key={p.id} value={p.id}>
                  {p.name} — {formatInr(p.baseAmount)}/{billingCycleLabel(p.billingCycle)} (
                  {pricingModelLabel(p.pricingModel)})
                </option>
              ))}
            </select>
            {selectedPlan && selectedPlan.pricingModel === 'fixed_monthly_quota' && (
              <p className="text-[11px] font-medium text-[#0A7D8C]">
                Includes {(selectedPlan.monthlySmsQuota ?? 0).toLocaleString('en-IN')} SMS &amp;{' '}
                {(selectedPlan.monthlyEmailQuota ?? 0).toLocaleString('en-IN')} Emails per month.
              </p>
            )}
          </div>

          {/* Start & Expiry dates */}
          <div className="grid grid-cols-2 gap-3">
            <div className="space-y-1.5">
              <Label className="text-xs font-bold text-[#172B4D]">Plan Start Date</Label>
              <Input
                type="date"
                value={startDate}
                onChange={(e) => {
                  const nextStart = e.target.value;
                  setStartDate(nextStart);
                  if (nextStart) {
                    setExpiryDate(computeDefaultExpiryDateInput(selectedPlan?.billingCycle, nextStart));
                  }
                }}
                required
                className="h-10 rounded-xl border-[#DCE6F7] text-xs font-semibold"
                data-testid="input-enable-plan-start-date"
              />
            </div>
            <div className="space-y-1.5">
              <Label className="text-xs font-bold text-[#172B4D]">Plan Expiry Date</Label>
              <Input
                type="date"
                value={expiryDate}
                onChange={(e) => setExpiryDate(e.target.value)}
                required
                className="h-10 rounded-xl border-[#DCE6F7] text-xs font-semibold"
                data-testid="input-enable-plan-expiry-date"
              />
            </div>
          </div>

          <div className="rounded-xl border border-[#DCE6F7] bg-[#F8FAFF] px-3.5 py-2.5 text-[11.5px] text-[#4A5975]">
            Default expiry is calculated from the plan&apos;s billing cycle (
            <strong>{billingCycleLabel(selectedPlan?.billingCycle ?? 'monthly')}</strong>). You can
            adjust the expiry date before confirming.
          </div>

          {formError && (
            <div
              role="alert"
              className="rounded-xl border border-rose-200 bg-rose-50 px-3 py-2 text-xs font-semibold text-rose-700"
            >
              {formError}
            </div>
          )}
          </div>

          <DialogFooter className="shrink-0 gap-2 border-t border-[#EEF4FF] bg-white px-6 py-4 sm:justify-end sm:space-x-0">
            <Button
              type="button"
              variant="outline"
              onClick={() => onOpenChange(false)}
              disabled={assignMutation.isPending}
              className="rounded-xl border-[#DCE6F7] text-xs font-bold"
            >
              Cancel
            </Button>
            <Button
              type="submit"
              disabled={assignMutation.isPending}
              className="rounded-xl bg-[#172C83] px-4 text-xs font-bold text-white hover:bg-[#0F2066]"
              data-testid="button-confirm-enable-clinic-plan"
            >
              {assignMutation.isPending && <Loader2 className="mr-1.5 h-3.5 w-3.5 animate-spin" />}
              {initialClinic ? 'Confirm Renewal' : 'Enable Plan'}
            </Button>
          </DialogFooter>
        </form>
      </DialogContent>
    </Dialog>
  );
}

function QuickCreditTopupDialog({
  open,
  onOpenChange,
  clinicItem,
  selectedMonth,
}: {
  open: boolean;
  onOpenChange: (open: boolean) => void;
  clinicItem: EnrolledClinicPlanOverviewItem | null;
  selectedMonth: string;
}) {
  const { toast } = useToast();
  const qc = useQueryClient();

  const [channel, setChannel] = useState<'sms' | 'email'>('sms');
  const [packId, setPackId] = useState<string>('');
  const [customQty, setCustomQty] = useState<string>('500');
  const [customAmount, setCustomAmount] = useState<string>('');
  const [note, setNote] = useState<string>('');
  const [formError, setFormError] = useState<string | null>(null);

  useEffect(() => {
    if (!open || !clinicItem) return;
    const defaultCh: 'sms' | 'email' =
      clinicItem.email.alertStatus === 'exceeded' && clinicItem.sms.alertStatus !== 'exceeded'
        ? 'email'
        : 'sms';
    setChannel(defaultCh);
    const matchingPacks = (clinicItem.plan?.topupPacks ?? []).filter((p) => p.channel === defaultCh);
    setPackId(matchingPacks[0]?.id ?? '');
    setCustomQty('500');
    setCustomAmount('');
    setNote('');
    setFormError(null);
  }, [open, clinicItem]);

  const channelPacks = (clinicItem?.plan?.topupPacks ?? []).filter((p) => p.channel === channel);

  const creditMutation = useMutation({
    mutationFn: () => {
      if (!clinicItem) throw new Error('No clinic selected.');
      if (packId) {
        return adminClinicDetailsApi.creditQuotaTopup(clinicItem.clinicId, {
          channel,
          topupPackId: packId,
          usageMonth: selectedMonth,
          note: note.trim() || null,
        });
      }
      const qty = Number.parseInt(customQty, 10);
      const amt = customAmount.trim() ? Number.parseFloat(customAmount) : null;
      return adminClinicDetailsApi.creditQuotaTopup(clinicItem.clinicId, {
        channel,
        quantity: qty,
        amount: amt != null && Number.isFinite(amt) ? amt : null,
        usageMonth: selectedMonth,
        note: note.trim() || null,
      });
    },
    onSuccess: (res) => {
      toast({
        title: 'Top-up credited',
        description: res.message,
      });
      qc.invalidateQueries({ queryKey: ['superadmin-enrolled-clinics'] });
      if (clinicItem) {
        qc.invalidateQueries({ queryKey: ['admin-clinic-quota-usage', clinicItem.clinicId] });
      }
      onOpenChange(false);
    },
    onError: (err) => {
      if (isUnauthorized(err)) {
        triggerUnauthorized();
        return;
      }
      setFormError(errorMessage(err, 'Failed to credit top-up balance.'));
    },
  });

  function handleSubmit(e: React.FormEvent) {
    e.preventDefault();
    setFormError(null);
    if (!packId) {
      const qty = Number.parseInt(customQty, 10);
      if (!Number.isFinite(qty) || qty < 1) {
        setFormError('Quantity must be at least 1.');
        return;
      }
    }
    creditMutation.mutate();
  }

  return (
    <Dialog open={open} onOpenChange={onOpenChange}>
      <DialogContent
        className="flex max-h-[min(90vh,calc(100dvh-2rem))] max-w-md flex-col gap-0 overflow-hidden rounded-2xl border-[#DCE6F7] p-0 sm:rounded-2xl sm:p-0"
        data-testid="dialog-quick-credit-topup"
      >
        <div className="shrink-0 border-b border-[#EEF4FF] bg-gradient-to-r from-[#F6F9FF] to-[#EEF4FF] py-4 pl-6 pr-12">
          <DialogHeader className="text-left">
            <DialogTitle className="text-base font-extrabold leading-snug text-[#172B4D]">
              Credit Top-Up — {clinicItem?.clinicName}
            </DialogTitle>
            <DialogDescription className="mt-0.5 text-xs text-[#5F6F86]">
              Crediting a top-up for {clinicItem?.usageMonthLabel || selectedMonth} immediately restores remaining allowance and unlocks bookings.
            </DialogDescription>
          </DialogHeader>
        </div>

        <form onSubmit={handleSubmit} className="flex min-h-0 flex-1 flex-col">
          <div className="min-h-0 flex-1 space-y-3.5 overflow-y-auto px-6 py-5">
            <div className="grid grid-cols-2 gap-2.5">
              <div>
                <Label className="mb-1 block text-xs font-bold text-[#172B4D]">Channel</Label>
                <select
                  value={channel}
                  onChange={(e) => {
                    const next = e.target.value as 'sms' | 'email';
                    setChannel(next);
                    const packs = (clinicItem?.plan?.topupPacks ?? []).filter((p) => p.channel === next);
                    setPackId(packs[0]?.id ?? '');
                  }}
                  className="h-9 w-full rounded-xl border border-[#DCE6F7] bg-white px-3 text-xs font-semibold"
                  data-testid="select-quick-topup-channel"
                >
                  <option value="sms">SMS Top-Up</option>
                  <option value="email">Email Top-Up</option>
                </select>
              </div>
              <div>
                <Label className="mb-1 block text-xs font-bold text-[#172B4D]">Pack / Custom</Label>
                <select
                  value={packId}
                  onChange={(e) => setPackId(e.target.value)}
                  className="h-9 w-full rounded-xl border border-[#DCE6F7] bg-white px-3 text-xs font-semibold"
                  data-testid="select-quick-topup-pack"
                >
                  <option value="">Custom quantity</option>
                  {channelPacks.map((p) => (
                    <option key={p.id} value={p.id}>
                      {p.label || `${p.quantity.toLocaleString('en-IN')} ${p.channel.toUpperCase()}`} ({formatInr(p.price)})
                    </option>
                  ))}
                </select>
              </div>
            </div>

            {!packId && (
              <div className="grid grid-cols-2 gap-2.5">
                <div>
                  <Label className="mb-1 block text-xs font-bold text-[#172B4D]">Quantity</Label>
                  <Input
                    type="number"
                    min={1}
                    required
                    value={customQty}
                    onChange={(e) => setCustomQty(e.target.value)}
                    className="h-9 rounded-xl border-[#DCE6F7] text-xs font-semibold"
                    data-testid="input-quick-topup-qty"
                  />
                </div>
                <div>
                  <Label className="mb-1 block text-xs font-bold text-[#172B4D]">Amount (₹, opt.)</Label>
                  <Input
                    type="number"
                    min={0}
                    step="0.01"
                    value={customAmount}
                    onChange={(e) => setCustomAmount(e.target.value)}
                    placeholder="e.g. 250"
                    className="h-9 rounded-xl border-[#DCE6F7] text-xs font-semibold"
                  />
                </div>
              </div>
            )}

            <div>
              <Label className="mb-1 block text-xs font-bold text-[#172B4D]">Note (optional)</Label>
              <Input
                type="text"
                value={note}
                onChange={(e) => setNote(e.target.value)}
                placeholder="e.g. Invoice #2026-104 or urgent unlock"
                className="h-9 rounded-xl border-[#DCE6F7] text-xs"
                data-testid="input-quick-topup-note"
              />
            </div>

            {formError && (
              <div className="rounded-xl border border-rose-200 bg-rose-50 px-3 py-2 text-xs font-semibold text-rose-700">
                {formError}
              </div>
            )}
          </div>

          <DialogFooter className="shrink-0 gap-2 border-t border-[#EEF4FF] bg-white px-6 py-4 sm:justify-end sm:space-x-0">
            <Button
              type="button"
              variant="outline"
              onClick={() => onOpenChange(false)}
              disabled={creditMutation.isPending}
              className="rounded-xl border-[#DCE6F7] text-xs font-bold"
            >
              Cancel
            </Button>
            <Button
              type="submit"
              disabled={creditMutation.isPending}
              className="rounded-xl bg-[#087DE5] px-4 text-xs font-bold text-white hover:bg-[#0669C2]"
              data-testid="button-confirm-quick-topup"
            >
              {creditMutation.isPending && <Loader2 className="mr-1.5 h-3.5 w-3.5 animate-spin" />}
              Credit Balance
            </Button>
          </DialogFooter>
        </form>
      </DialogContent>
    </Dialog>
  );
}

export function EnrolledClinicsPanel({
  plans,
  onOpenEnablePlanForClinic,
}: {
  plans: SubscriptionPlan[];
  onOpenEnablePlanForClinic: (clinic?: {
    id: string;
    clinicName: string;
    currentPlanId?: string | null;
  }) => void;
}) {
  const [, setLocation] = useLocation();
  const [selectedMonth, setSelectedMonth] = useState<string>(currentMonthIst());
  const [search, setSearch] = useState('');
  const [lockStatus, setLockStatus] = useState<string>('all');
  const [pricingModel, setPricingModel] = useState<string>('all');
  const [topupClinic, setTopupClinic] = useState<EnrolledClinicPlanOverviewItem | null>(null);

  const overviewQuery = useQuery({
    queryKey: [
      'superadmin-enrolled-clinics',
      selectedMonth,
      lockStatus,
      pricingModel,
      search.trim(),
    ],
    queryFn: () =>
      fetchEnrolledClinicsOverview({
        month: selectedMonth,
        lockStatus,
        pricingModel,
        search,
      }),
  });

  const data = overviewQuery.data;
  const summary = data?.summary;
  const items = data?.items ?? [];
  const hasFilters = lockStatus !== 'all' || pricingModel !== 'all' || search.trim() !== '';

  return (
    <div className="space-y-5" data-testid="enrolled-clinics-overview-panel">
      {/* Summary metrics */}
      <div className="grid gap-4 sm:grid-cols-2 xl:grid-cols-5">
        <StatCard
          label="Enrolled Clinics"
          value={summary?.enrolledClinics ?? 0}
          hint={`${summary?.fixedMonthlyCount ?? 0} Fixed · ${summary?.tieredCount ?? 0} Tiered`}
          icon={<Building2 className="h-4 w-4" />}
          accent="linear-gradient(135deg,#172C83,#315CEB)"
          loading={overviewQuery.isLoading}
          testId="stat-enrolled-total"
        />
        <StatCard
          label="Bookings Locked"
          value={summary?.lockedCount ?? 0}
          hint={`${summary?.expiredPlanCount ?? 0} plan expired · ${summary?.exceededCount ?? 0} quota 100%`}
          icon={<Lock className="h-4 w-4" />}
          accent="linear-gradient(135deg,#DC2626,#E11D48)"
          loading={overviewQuery.isLoading}
          testId="stat-enrolled-locked"
        />
        <StatCard
          label="Expiring / Low Quota"
          value={(summary?.expiringSoonCount ?? 0) + (summary?.approachingCount ?? 0)}
          hint={`${summary?.expiringSoonCount ?? 0} expiring ≤5d · ${summary?.approachingCount ?? 0} at 80%+`}
          icon={<AlertTriangle className="h-4 w-4" />}
          accent="linear-gradient(135deg,#D97706,#F59E0B)"
          loading={overviewQuery.isLoading}
          testId="stat-enrolled-warning"
        />
        <StatCard
          label="Pending Top-Up Req."
          value={summary?.pendingTopupRequestsCount ?? 0}
          hint="Open top-up tickets"
          icon={<Ticket className="h-4 w-4" />}
          accent="linear-gradient(135deg,#087DE5,#12BFD0)"
          loading={overviewQuery.isLoading}
          testId="stat-enrolled-pending-topups"
        />
        <StatCard
          label="Top-Ups Credited"
          value={summary?.totalTopupCreditsMonth ?? 0}
          hint={`Credited in ${data?.usageMonthLabel || selectedMonth}`}
          icon={<CheckCircle2 className="h-4 w-4" />}
          accent="linear-gradient(135deg,#0D9488,#10B981)"
          loading={overviewQuery.isLoading}
          testId="stat-enrolled-credited-topups"
        />
      </div>

      {/* Filters */}
      <Panel
        title="Enrolled Clinics & Top-Ups"
        subtitle="Track every clinic's active plan, expiry date, booking lock status, SMS/Email quota consumption, and top-up activity"
        bodyClass="p-5"
        actions={
          <div className="flex flex-wrap items-center gap-2">
            <Input
              type="month"
              value={selectedMonth}
              onChange={(e) => {
                if (e.target.value) setSelectedMonth(e.target.value);
              }}
              className="h-9 w-38 rounded-xl border-[#DCE6F7] text-xs font-semibold"
              data-testid="input-enrolled-month"
            />
            <Button
              type="button"
              variant="outline"
              size="sm"
              onClick={() => overviewQuery.refetch()}
              disabled={overviewQuery.isFetching}
              className="h-9 rounded-xl text-xs font-bold"
            >
              <RotateCw className={cn('mr-1.5 h-3.5 w-3.5', overviewQuery.isFetching && 'animate-spin')} />
              Refresh
            </Button>
            <Button
              type="button"
              size="sm"
              onClick={() => onOpenEnablePlanForClinic()}
              className="h-9 rounded-xl bg-[#172C83] text-xs font-bold text-white hover:bg-[#0F2066]"
              data-testid="button-enrolled-enable-plan"
            >
              <PlusCircle className="mr-1.5 h-3.5 w-3.5" />
              Enable Plan for Clinic
            </Button>
          </div>
        }
      >
        <div className="mb-4 flex flex-wrap items-center gap-2.5">
          <div className="relative min-w-[220px] flex-1">
            <Search className="pointer-events-none absolute left-3 top-1/2 h-3.5 w-3.5 -translate-y-1/2 text-[#718096]" />
            <Input
              type="text"
              value={search}
              onChange={(e) => setSearch(e.target.value)}
              placeholder="Search clinic name, phone, email, city, or plan…"
              className="h-9 rounded-xl border-[#DCE6F7] pl-8.5 text-xs"
              data-testid="input-enrolled-search"
            />
          </div>

          <select
            value={lockStatus}
            onChange={(e) => setLockStatus(e.target.value)}
            className="h-9 rounded-xl border border-[#DCE6F7] bg-white px-3 text-xs font-semibold text-[#172B4D]"
            data-testid="select-enrolled-lock-status"
          >
            <option value="all">All Statuses</option>
            <option value="locked">Bookings Locked (All)</option>
            <option value="plan_expired">Plan Expired</option>
            <option value="quota_exhausted">Quota Exhausted (100%)</option>
            <option value="expiring_soon">Expiring Soon (≤5 days)</option>
            <option value="healthy">Healthy &amp; Active</option>
          </select>

          <select
            value={pricingModel}
            onChange={(e) => setPricingModel(e.target.value)}
            className="h-9 rounded-xl border border-[#DCE6F7] bg-white px-3 text-xs font-semibold text-[#172B4D]"
            data-testid="select-enrolled-pricing-model"
          >
            <option value="all">All Pricing Models</option>
            <option value="fixed_monthly_quota">Fixed Monthly</option>
            <option value="per_patient_tiered">Per-Patient Tiered</option>
          </select>

          {hasFilters && (
            <Button
              type="button"
              variant="ghost"
              size="sm"
              onClick={() => {
                setLockStatus('all');
                setPricingModel('all');
                setSearch('');
              }}
              className="h-9 rounded-xl text-xs font-semibold text-[#5F6F86]"
            >
              <X className="mr-1 h-3.5 w-3.5" />
              Clear
            </Button>
          )}
        </div>

        {overviewQuery.isLoading ? (
          <TableSkeleton rows={5} cols={6} />
        ) : overviewQuery.isError ? (
          <ErrorState
            message={errorMessage(overviewQuery.error, 'Failed to load enrolled clinics overview.')}
            onRetry={() => overviewQuery.refetch()}
          />
        ) : items.length === 0 ? (
          <EmptyState
            icon={<Building2 className="h-5 w-5" />}
            title="No enrolled clinics match your filters"
            description={
              hasFilters
                ? 'Try clearing your search or status filters.'
                : 'Enable a subscription plan for a clinic to start tracking expiry dates, monthly SMS/Email quotas, and top-ups.'
            }
          />
        ) : (
          <div className="overflow-x-auto rounded-xl border border-[#E6ECF7]">
            <table className="w-full min-w-[980px] border-collapse text-left text-xs">
              <thead>
                <tr className="border-b border-[#E6ECF7] bg-[#F8FAFF] text-[10.5px] font-extrabold uppercase tracking-wider text-[#5F6F86]">
                  <th className="px-3.5 py-2.5">Clinic</th>
                  <th className="px-3.5 py-2.5">Active Plan &amp; Expiry</th>
                  <th className="px-3.5 py-2.5">Booking Status</th>
                  <th className="px-3.5 py-2.5">SMS &amp; Email Usage</th>
                  <th className="px-3.5 py-2.5">Top-Ups</th>
                  <th className="px-3.5 py-2.5 text-right">Quick Actions</th>
                </tr>
              </thead>
              <tbody className="divide-y divide-[#EEF4FF] bg-white">
                {items.map((item) => {
                  const lock = item.bookingLock;
                  const exp = item.planExpiry;
                  return (
                    <tr
                      key={item.clinicId}
                      className="hover:bg-[#F9FBFF]"
                      data-testid={`enrolled-clinic-row-${item.clinicId}`}
                    >
                      <td className="px-3.5 py-3 align-top">
                        <button
                          type="button"
                          onClick={() => setLocation(`/clinics/${item.clinicId}?tab=quota`)}
                          className="text-left font-extrabold text-[#172C83] hover:underline"
                        >
                          {item.clinicName}
                        </button>
                        <div className="mt-0.5 text-[11px] text-[#5F6F86]">
                          {item.clinicPhone}
                          {item.clinicCity ? ` · ${item.clinicCity}` : ''}
                        </div>
                        <span className="mt-1 inline-block rounded bg-[#F1F5FB] px-1.5 py-0.5 text-[10px] font-semibold capitalize text-[#4A5975]">
                          {item.clinicType}
                        </span>
                      </td>

                      <td className="px-3.5 py-3 align-top">
                        <div className="flex flex-wrap items-center gap-1.5">
                          <span className="inline-flex items-center gap-1 rounded-full bg-[#EEF4FF] px-2 py-0.5 text-[11px] font-bold text-[#172C83]">
                            <Sparkles className="h-3 w-3" />
                            {item.plan?.name ?? '—'}
                          </span>
                          <span className="rounded-md bg-slate-100 px-1.5 py-0.5 text-[10px] font-semibold text-slate-600">
                            {item.hasFixedMonthlyQuota ? 'Fixed Monthly' : 'Tiered'}
                          </span>
                        </div>
                        <div className="mt-1.5 flex items-center gap-1.5 text-[11px] text-[#5F6F86]">
                          <Calendar className="h-3 w-3 text-[#315CEB]" />
                          <span>
                            {exp?.planStartDateDisplay || '—'} →{' '}
                            <strong
                              className={cn(
                                exp?.isExpired
                                  ? 'text-rose-700'
                                  : exp?.isExpiringSoon
                                    ? 'text-amber-700'
                                    : 'text-[#172B4D]',
                              )}
                            >
                              {exp?.planExpiryDateDisplay || 'No expiry'}
                            </strong>
                          </span>
                        </div>
                        {exp?.daysRemaining != null && (
                          <div className="mt-1">
                            <span
                              className={cn(
                                'inline-flex items-center rounded-full px-2 py-0.5 text-[10px] font-bold ring-1',
                                exp.isExpired
                                  ? 'bg-rose-50 text-rose-700 ring-rose-200'
                                  : exp.isExpiringSoon
                                    ? 'bg-amber-50 text-amber-800 ring-amber-200'
                                    : 'bg-emerald-50 text-emerald-700 ring-emerald-200',
                              )}
                            >
                              {exp.isExpired
                                ? 'Expired'
                                : `${exp.daysRemaining} day${exp.daysRemaining === 1 ? '' : 's'} left`}
                            </span>
                          </div>
                        )}
                      </td>

                      <td className="px-3.5 py-3 align-top">
                        {lock?.bookingLocked ? (
                          <span className="inline-flex items-center gap-1 rounded-full bg-rose-600 px-2.5 py-1 text-[10.5px] font-extrabold text-white">
                            <Lock className="h-3 w-3" />
                            {lock.reason === 'plan_expired'
                              ? 'Locked · Plan Expired'
                              : lock.reason === 'quota_exhausted'
                                ? 'Locked · Quota 100%'
                                : 'Bookings Locked'}
                          </span>
                        ) : (
                          <span className="inline-flex items-center gap-1 rounded-full bg-emerald-50 px-2.5 py-1 text-[10.5px] font-bold text-emerald-700 ring-1 ring-emerald-200">
                            <CheckCircle2 className="h-3 w-3" />
                            Active
                          </span>
                        )}
                      </td>

                      <td className="px-3.5 py-3 align-top">
                        <div className="space-y-1.5 min-w-[185px]">
                          {/* SMS */}
                          <div>
                            <div className="flex items-center justify-between text-[11px]">
                              <span className="inline-flex items-center gap-1 font-bold text-[#172B4D]">
                                <MessageSquare className="h-3 w-3 text-[#315CEB]" />
                                SMS
                              </span>
                              <span className="font-mono font-semibold text-[#4A5975]">
                                {item.sms.used.toLocaleString('en-IN')}
                                {item.sms.totalAllowance != null
                                  ? ` / ${item.sms.totalAllowance.toLocaleString('en-IN')}`
                                  : ''}
                              </span>
                            </div>
                            {item.sms.totalAllowance != null && (
                              <div className="mt-0.5 h-1.5 w-full overflow-hidden rounded-full bg-[#EEF4FF]">
                                <div
                                  className={cn(
                                    'h-full rounded-full',
                                    item.sms.alertStatus === 'exceeded'
                                      ? 'bg-rose-600'
                                      : item.sms.alertStatus === 'approaching'
                                        ? 'bg-amber-500'
                                        : 'bg-emerald-500',
                                  )}
                                  style={{
                                    width: `${Math.min(100, item.sms.utilizationPercent ?? 0)}%`,
                                  }}
                                />
                              </div>
                            )}
                          </div>
                          {/* Email */}
                          <div>
                            <div className="flex items-center justify-between text-[11px]">
                              <span className="inline-flex items-center gap-1 font-bold text-[#172B4D]">
                                <Mail className="h-3 w-3 text-[#0B8E9B]" />
                                Email
                              </span>
                              <span className="font-mono font-semibold text-[#4A5975]">
                                {item.email.used.toLocaleString('en-IN')}
                                {item.email.totalAllowance != null
                                  ? ` / ${item.email.totalAllowance.toLocaleString('en-IN')}`
                                  : ''}
                              </span>
                            </div>
                            {item.email.totalAllowance != null && (
                              <div className="mt-0.5 h-1.5 w-full overflow-hidden rounded-full bg-[#EEF4FF]">
                                <div
                                  className={cn(
                                    'h-full rounded-full',
                                    item.email.alertStatus === 'exceeded'
                                      ? 'bg-rose-600'
                                      : item.email.alertStatus === 'approaching'
                                        ? 'bg-amber-500'
                                        : 'bg-emerald-500',
                                  )}
                                  style={{
                                    width: `${Math.min(100, item.email.utilizationPercent ?? 0)}%`,
                                  }}
                                />
                              </div>
                            )}
                          </div>
                        </div>
                      </td>

                      <td className="px-3.5 py-3 align-top">
                        <div className="space-y-1">
                          {item.pendingTopupRequestCount > 0 ? (
                            <span className="inline-flex items-center gap-1 rounded-full bg-amber-100 px-2 py-0.5 text-[10.5px] font-bold text-amber-900">
                              <Ticket className="h-3 w-3" />
                              {item.pendingTopupRequestCount} pending request
                              {item.pendingTopupRequestCount === 1 ? '' : 's'}
                            </span>
                          ) : (
                            <span className="text-[11px] text-[#718096]">No pending requests</span>
                          )}
                          <div className="text-[11px] font-semibold text-[#172C83]">
                            {item.topupCredits.length} credited this month
                          </div>
                          {item.topupCredits.length > 0 && (
                            <div className="text-[10.5px] text-[#5F6F86]">
                              +{item.sms.topupCredited.toLocaleString('en-IN')} SMS · +
                              {item.email.topupCredited.toLocaleString('en-IN')} Email
                            </div>
                          )}
                        </div>
                      </td>

                      <td className="px-3.5 py-3 align-top text-right">
                        <div className="flex flex-wrap justify-end gap-1.5">
                          <Button
                            type="button"
                            size="sm"
                            variant="outline"
                            onClick={() =>
                              onOpenEnablePlanForClinic({
                                id: item.clinicId,
                                clinicName: item.clinicName,
                                currentPlanId: item.plan?.id ?? null,
                              })
                            }
                            className="h-8 rounded-lg border-[#DCE6F7] px-2.5 text-[11px] font-bold text-[#172C83]"
                            data-testid={`button-renew-plan-${item.clinicId}`}
                          >
                            <RefreshCw className="mr-1 h-3 w-3" />
                            Renew
                          </Button>
                          {item.hasFixedMonthlyQuota && (
                            <Button
                              type="button"
                              size="sm"
                              onClick={() => setTopupClinic(item)}
                              className="h-8 rounded-lg bg-[#087DE5] px-2.5 text-[11px] font-bold text-white hover:bg-[#0669C2]"
                              data-testid={`button-credit-topup-${item.clinicId}`}
                            >
                              <PlusCircle className="mr-1 h-3 w-3" />
                              Top-Up
                            </Button>
                          )}
                          <Button
                            type="button"
                            size="sm"
                            variant="ghost"
                            onClick={() => setLocation(`/clinics/${item.clinicId}?tab=quota`)}
                            className="h-8 rounded-lg px-2 text-[11px] font-semibold text-[#5F6F86]"
                            title="Open clinic Plan & Quota tab"
                          >
                            <ExternalLink className="h-3.5 w-3.5" />
                          </Button>
                        </div>
                      </td>
                    </tr>
                  );
                })}
              </tbody>
            </table>
          </div>
        )}
      </Panel>

      <QuickCreditTopupDialog
        open={Boolean(topupClinic)}
        onOpenChange={(open) => {
          if (!open) setTopupClinic(null);
        }}
        clinicItem={topupClinic}
        selectedMonth={selectedMonth}
      />
    </div>
  );
}
