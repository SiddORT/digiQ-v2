import { useMemo, useState } from 'react';
import { useLocation } from 'wouter';
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import {
  CreditCard,
  CheckCircle2,
  PauseCircle,
  PlayCircle,
  Building2,
  Stethoscope,
  Search,
  RotateCw,
  Plus,
  Pencil,
  Copy,
  X,
  LayoutGrid,
  Table2,
  Sparkles,
  Calculator,
  Check,
  Infinity as InfinityIcon,
  Layers,
  Mail,
  MessageCircle,
  MessageSquare,
  Radio,
  UserCheck,
  Users,
  Eye,
  Gift,
  ShieldCheck,
} from 'lucide-react';
import {
  PageHeader,
  Panel,
  StatCard,
  StatusPill,
  ErrorState,
  EmptyState,
  TableSkeleton,
  type Tone,
} from '@/components/kit';
import { Input } from '@/components/ui/input';
import { Label } from '@/components/ui/label';
import { Button } from '@/components/ui/button';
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
import { errorMessage, isUnauthorized, triggerUnauthorized } from '@/lib/auth';
import {
  billingCycleLabel,
  billingCycleShort,
  communicationShortLabel,
  DEFAULT_FEATURE_CATALOG,
  duplicatePlan,
  fetchPlans,
  formatInr,
  formatTierRange,
  formatTopupPackSummary,
  formatUnitRateInr,
  isFixedMonthlyPlan,
  isFreePlan,
  patchPlanStatus,
  pricingModelLabel,
  splitCatalogByCategory,
  splitPlanFeatures,
  targetTypeLabel,
  type PlanBillingCycle,
  type PlanPricingModel,
  type PlanStatus,
  type PlanTargetType,
  type SubscriptionPlan,
} from '@/lib/plans-api';
import { PlanDetailDialog } from '@/components/plans/plan-detail-dialog';
import {
  EnableClinicPlanDialog,
  EnrolledClinicsPanel,
} from '@/components/plans/enrolled-clinics-panel';

function statusTone(status: PlanStatus): Tone {
  return status === 'active' ? 'active' : 'expired';
}

function targetTone(target: PlanTargetType): Tone {
  if (target === 'group') return 'navy';
  if (target === 'both') return 'info';
  return 'teal';
}

function formatLimit(limit: number | null, singular: string, plural: string): string {
  if (limit === null) return 'Unlimited';
  return `${limit} ${limit === 1 ? singular : plural}`;
}

export default function PlansPage() {
  const [, setLocation] = useLocation();
  const qc = useQueryClient();
  const { toast } = useToast();

  const [activeSection, setActiveSection] = useState<'catalog' | 'enrolled'>('catalog');
  const [enableDialogOpen, setEnableDialogOpen] = useState(false);
  const [enableDialogPlanId, setEnableDialogPlanId] = useState<string | null>(null);
  const [enableDialogClinic, setEnableDialogClinic] = useState<{
    id: string;
    clinicName: string;
    currentPlanId?: string | null;
  } | null>(null);

  const [viewMode, setViewMode] = useState<'cards' | 'table'>('cards');
  const [statusFilter, setStatusFilter] = useState<'all' | PlanStatus>('all');
  const [targetFilter, setTargetFilter] = useState<'all' | PlanTargetType>('all');
  const [pricingModelFilter, setPricingModelFilter] = useState<'all' | PlanPricingModel>('all');
  const [cycleFilter, setCycleFilter] = useState<'all' | PlanBillingCycle>('all');
  const [search, setSearch] = useState('');

  const [previewPlan, setPreviewPlan] = useState<SubscriptionPlan | null>(null);
  const [statusConfirm, setStatusConfirm] = useState<{
    plan: SubscriptionPlan;
    nextStatus: PlanStatus;
  } | null>(null);

  const queryParams = {
    status: statusFilter,
    targetType: targetFilter,
    pricingModel: pricingModelFilter,
    billingCycle: cycleFilter,
    search,
  };

  const { data, isLoading, isError, error, refetch, isFetching } = useQuery({
    queryKey: ['superadmin-plans', queryParams],
    queryFn: () => fetchPlans(queryParams),
  });

  const featureCatalog = data?.featureCatalog ?? DEFAULT_FEATURE_CATALOG;
  const { modules: moduleCatalog, communicationChannels: communicationCatalog } = useMemo(
    () => splitCatalogByCategory(featureCatalog),
    [featureCatalog],
  );
  const featureLabelMap = useMemo(
    () => new Map(featureCatalog.map((f) => [f.key, f.label])),
    [featureCatalog],
  );

  const duplicateMutation = useMutation({
    mutationFn: (planId: string) => duplicatePlan(planId),
    onSuccess: (res) => {
      qc.invalidateQueries({ queryKey: ['superadmin-plans'] });
      setPreviewPlan(null);
      toast({
        title: 'Plan duplicated',
        description: `${res.message} Opened as a draft so you can customize and activate it.`,
      });
      setLocation(`/plans/${res.plan.id}/edit`);
    },
    onError: (e: unknown) => {
      if (isUnauthorized(e)) {
        triggerUnauthorized();
        return;
      }
      toast({
        title: 'Could not duplicate plan',
        description: errorMessage(e, 'Failed to duplicate subscription plan.'),
        variant: 'destructive',
      });
    },
  });

  const statusMutation = useMutation({
    mutationFn: ({ id, nextStatus }: { id: string; nextStatus: PlanStatus }) =>
      patchPlanStatus(id, nextStatus),
    onSuccess: (res) => {
      qc.invalidateQueries({ queryKey: ['superadmin-plans'] });
      if (previewPlan && previewPlan.id === res.plan.id) {
        setPreviewPlan(res.plan);
      }
      setStatusConfirm(null);
      toast({
        title: 'Plan status updated',
        description: res.message,
      });
    },
    onError: (e: unknown) => {
      if (isUnauthorized(e)) {
        triggerUnauthorized();
        return;
      }
      toast({
        title: 'Could not update plan status',
        description: errorMessage(e, 'Failed to update plan status.'),
        variant: 'destructive',
      });
    },
  });

  const openCreatePage = () => {
    setLocation('/plans/new');
  };

  const openCreateFixedMonthlyPage = () => {
    setLocation('/plans/new?model=fixed_monthly_quota');
  };

  const openEditPage = (plan: SubscriptionPlan) => {
    setLocation(`/plans/${plan.id}/edit`);
  };

  const requestStatusToggle = (plan: SubscriptionPlan) => {
    const nextStatus: PlanStatus = plan.status === 'active' ? 'inactive' : 'active';
    setStatusConfirm({ plan, nextStatus });
  };

  const hasFilters =
    statusFilter !== 'all' ||
    targetFilter !== 'all' ||
    pricingModelFilter !== 'all' ||
    cycleFilter !== 'all' ||
    search.trim() !== '';

  const resetFilters = () => {
    setStatusFilter('all');
    setTargetFilter('all');
    setPricingModelFilter('all');
    setCycleFilter('all');
    setSearch('');
  };

  const summary = data?.summary;
  const items = data?.items ?? [];

  return (
    <div>
      <PageHeader
        eyebrow="Commercial SaaS Pricing"
        title="Subscription Plans"
        description="Define commercial plans for Individual clinics and Clinic Groups — offer Per-Patient Tiered plans alongside Fixed Monthly SMS & Email quota plans with top-ups."
        actions={
          <>
            <Button
              type="button"
              variant="outline"
              onClick={() => refetch()}
              disabled={isFetching}
              className="rounded-xl"
              data-testid="button-refresh-plans"
            >
              <RotateCw className={`mr-1.5 h-4 w-4 ${isFetching ? 'animate-spin' : ''}`} />
              Refresh
            </Button>
            <Button
              type="button"
              variant="outline"
              onClick={() => {
                setEnableDialogPlanId(null);
                setEnableDialogClinic(null);
                setEnableDialogOpen(true);
              }}
              className="rounded-xl border-[#315CEB]/40 bg-[#EEF4FF] text-[#172C83] hover:bg-[#E1ECFF]"
              data-testid="button-header-enable-plan-for-clinic"
            >
              <UserCheck className="mr-1.5 h-4 w-4" />
              Enable Plan for Clinic
            </Button>
            <Button
              type="button"
              variant="outline"
              onClick={openCreateFixedMonthlyPage}
              className="rounded-xl border-[#0B8E9B]/40 bg-[#E8FAFC]/70 text-[#0A7D8C] hover:bg-[#D7F5F9] hover:text-[#08626E]"
              data-testid="button-create-fixed-monthly-plan"
            >
              <MessageSquare className="mr-1.5 h-4 w-4" />
              New Fixed Monthly Plan
            </Button>
            <Button
              type="button"
              onClick={openCreatePage}
              className="rounded-xl bg-[#172C83] text-white hover:bg-[#10235D]"
              data-testid="button-create-plan"
            >
              <Plus className="mr-1.5 h-4 w-4" />
              Create Plan
            </Button>
          </>
        }
      />

      {/* Section Tabs: Plan Catalog vs Enrolled Clinics & Top-Ups */}
      <div
        className="mb-5 inline-flex items-center rounded-2xl border border-[#DCE6F7] bg-white p-1 shadow-xs"
        role="tablist"
        aria-label="Subscription plans sections"
      >
        <button
          type="button"
          role="tab"
          aria-selected={activeSection === 'catalog'}
          onClick={() => setActiveSection('catalog')}
          data-testid="tab-plans-catalog"
          className={`inline-flex items-center gap-2 rounded-xl px-4 py-2 text-xs font-bold transition-all ${
            activeSection === 'catalog'
              ? 'bg-[#172C83] text-white shadow-xs'
              : 'text-[#455E87] hover:bg-[#F4F8FF] hover:text-[#172C83]'
          }`}
        >
          <CreditCard className="h-3.5 w-3.5" />
          Plan Catalog
        </button>
        <button
          type="button"
          role="tab"
          aria-selected={activeSection === 'enrolled'}
          onClick={() => setActiveSection('enrolled')}
          data-testid="tab-plans-enrolled-clinics"
          className={`inline-flex items-center gap-2 rounded-xl px-4 py-2 text-xs font-bold transition-all ${
            activeSection === 'enrolled'
              ? 'bg-[#172C83] text-white shadow-xs'
              : 'text-[#455E87] hover:bg-[#F4F8FF] hover:text-[#172C83]'
          }`}
        >
          <Users className="h-3.5 w-3.5" />
          Enrolled Clinics &amp; Top-Ups
        </button>
      </div>

      {activeSection === 'enrolled' ? (
        <EnrolledClinicsPanel
          plans={items}
          onOpenEnablePlanForClinic={(clinic) => {
            setEnableDialogPlanId(clinic?.currentPlanId ?? null);
            setEnableDialogClinic(clinic ?? null);
            setEnableDialogOpen(true);
          }}
        />
      ) : (
      <>
      {/* Summary metrics */}
      <div className="mb-5 grid gap-4 sm:grid-cols-2 xl:grid-cols-4">
        <StatCard
          label="Total Plans"
          value={summary?.total ?? 0}
          hint="Configured SaaS tiers"
          icon={<CreditCard className="h-4 w-4" />}
          accent="linear-gradient(135deg,#172C83,#315CEB)"
          loading={isLoading}
          testId="stat-plans-total"
        />
        <StatCard
          label="Active Plans"
          value={summary?.active ?? 0}
          hint="Available for enrollment"
          icon={<CheckCircle2 className="h-4 w-4" />}
          accent="linear-gradient(135deg,#0D9488,#10B981)"
          loading={isLoading}
          testId="stat-plans-active"
        />
        <StatCard
          label="Inactive Plans"
          value={summary?.inactive ?? 0}
          hint="Drafts or retired tiers"
          icon={<PauseCircle className="h-4 w-4" />}
          accent="linear-gradient(135deg,#64748B,#94A3B8)"
          loading={isLoading}
          testId="stat-plans-inactive"
        />
        <StatCard
          label="Group-Eligible"
          value={summary?.groupEligible ?? 0}
          hint="Supports multi-branch groups"
          icon={<Building2 className="h-4 w-4" />}
          accent="linear-gradient(135deg,#0891B2,#12BFD0)"
          loading={isLoading}
          testId="stat-plans-group-eligible"
        />
      </div>

      {/* Filters & View Switcher */}
      <Panel
        title="Filter & View"
        subtitle="Search plans by name, code, or description, filter by segment or billing cycle, and switch between Card and Table layouts"
        bodyClass="p-5"
        className="mb-5"
        actions={
          <div
            className="inline-flex items-center rounded-xl border border-[#DCE6F7] bg-[#F8FAFE] p-1"
            role="group"
            aria-label="Plans layout switcher"
          >
            <button
              type="button"
              onClick={() => setViewMode('cards')}
              data-testid="button-view-cards"
              className={`inline-flex items-center gap-1.5 rounded-lg px-3 py-1.5 text-xs font-semibold transition-all ${
                viewMode === 'cards'
                  ? 'bg-[#172C83] text-white shadow-sm'
                  : 'text-[#455E87] hover:bg-white hover:text-[#172C83]'
              }`}
            >
              <LayoutGrid className="h-3.5 w-3.5" />
              Card View
            </button>
            <button
              type="button"
              onClick={() => setViewMode('table')}
              data-testid="button-view-table"
              className={`inline-flex items-center gap-1.5 rounded-lg px-3 py-1.5 text-xs font-semibold transition-all ${
                viewMode === 'table'
                  ? 'bg-[#172C83] text-white shadow-sm'
                  : 'text-[#455E87] hover:bg-white hover:text-[#172C83]'
              }`}
            >
              <Table2 className="h-3.5 w-3.5" />
              Table View
            </button>
          </div>
        }
      >
        <div className="grid gap-3.5 sm:grid-cols-2 xl:grid-cols-12">
          <div className="space-y-1.5 sm:col-span-2 xl:col-span-3">
            <Label htmlFor="plans-search" className="text-xs font-semibold text-[#455E87]">
              Search Plans
            </Label>
            <div className="relative">
              <Search className="pointer-events-none absolute left-3 top-1/2 h-4 w-4 -translate-y-1/2 text-[#718096]" />
              <Input
                id="plans-search"
                value={search}
                onChange={(e) => setSearch(e.target.value)}
                placeholder="Search Starter, Growth, Fixed, code…"
                className="h-10 rounded-xl pl-9"
                data-testid="input-plans-search"
              />
            </div>
          </div>

          <div className="space-y-1.5 xl:col-span-2">
            <Label htmlFor="plans-pricing-model" className="text-xs font-semibold text-[#455E87]">
              Pricing Model
            </Label>
            <Select
              value={pricingModelFilter}
              onValueChange={(v) => setPricingModelFilter(v as typeof pricingModelFilter)}
            >
              <SelectTrigger
                id="plans-pricing-model"
                className="h-10 rounded-xl"
                data-testid="select-plans-pricing-model"
              >
                <SelectValue />
              </SelectTrigger>
              <SelectContent>
                <SelectItem value="all">All Models</SelectItem>
                <SelectItem value="free_plan">Free Plan</SelectItem>
                <SelectItem value="per_patient_tiered">Per-Patient Tiered</SelectItem>
                <SelectItem value="fixed_monthly_quota">Fixed Monthly</SelectItem>
              </SelectContent>
            </Select>
          </div>

          <div className="space-y-1.5 xl:col-span-2">
            <Label htmlFor="plans-status" className="text-xs font-semibold text-[#455E87]">
              Status
            </Label>
            <Select
              value={statusFilter}
              onValueChange={(v) => setStatusFilter(v as typeof statusFilter)}
            >
              <SelectTrigger id="plans-status" className="h-10 rounded-xl" data-testid="select-plans-status">
                <SelectValue />
              </SelectTrigger>
              <SelectContent>
                <SelectItem value="all">All Statuses</SelectItem>
                <SelectItem value="active">Active</SelectItem>
                <SelectItem value="inactive">Inactive</SelectItem>
              </SelectContent>
            </Select>
          </div>

          <div className="space-y-1.5 xl:col-span-2">
            <Label htmlFor="plans-target" className="text-xs font-semibold text-[#455E87]">
              Target Clinic Type
            </Label>
            <Select
              value={targetFilter}
              onValueChange={(v) => setTargetFilter(v as typeof targetFilter)}
            >
              <SelectTrigger id="plans-target" className="h-10 rounded-xl" data-testid="select-plans-target">
                <SelectValue />
              </SelectTrigger>
              <SelectContent>
                <SelectItem value="all">All Clinic Types</SelectItem>
                <SelectItem value="individual">Individual Only</SelectItem>
                <SelectItem value="group">Group Only</SelectItem>
                <SelectItem value="both">Both (Individual & Group)</SelectItem>
              </SelectContent>
            </Select>
          </div>

          <div className="space-y-1.5 xl:col-span-2">
            <Label htmlFor="plans-cycle" className="text-xs font-semibold text-[#455E87]">
              Billing Cycle
            </Label>
            <Select
              value={cycleFilter}
              onValueChange={(v) => setCycleFilter(v as typeof cycleFilter)}
            >
              <SelectTrigger id="plans-cycle" className="h-10 rounded-xl" data-testid="select-plans-cycle">
                <SelectValue />
              </SelectTrigger>
              <SelectContent>
                <SelectItem value="all">All Cycles</SelectItem>
                <SelectItem value="monthly">Monthly</SelectItem>
                <SelectItem value="quarterly">Quarterly</SelectItem>
                <SelectItem value="yearly">Yearly</SelectItem>
              </SelectContent>
            </Select>
          </div>

          <div className="flex items-end xl:col-span-1">
            {hasFilters && (
              <Button
                type="button"
                variant="outline"
                onClick={resetFilters}
                className="h-10 w-full rounded-xl px-2.5 text-xs"
                data-testid="button-clear-plans-filters"
                title="Clear all filters"
              >
                <X className="h-3.5 w-3.5" />
                <span className="ml-1 lg:hidden">Clear</span>
              </Button>
            )}
          </div>
        </div>
      </Panel>

      {/* Content Area */}
      {isLoading ? (
        viewMode === 'cards' ? (
          <div className="grid gap-5 md:grid-cols-2 xl:grid-cols-3">
            {[1, 2, 3].map((n) => (
              <div key={n} className="glass-card p-5 space-y-4">
                <Skeleton className="h-5 w-40" />
                <Skeleton className="h-10 w-32" />
                <Skeleton className="h-24 w-full rounded-xl" />
                <Skeleton className="h-28 w-full rounded-xl" />
              </div>
            ))}
          </div>
        ) : (
          <Panel title="Subscription Plans">
            <TableSkeleton rows={5} cols={7} />
          </Panel>
        )
      ) : isError ? (
        <Panel>
          <ErrorState
            message={errorMessage(error, 'Failed to load subscription plans.')}
            onRetry={() => refetch()}
          />
        </Panel>
      ) : items.length === 0 ? (
        <Panel>
          <EmptyState
            icon={<CreditCard className="h-5 w-5" />}
            title="No subscription plans match your filters"
            description={
              hasFilters
                ? 'Try clearing or adjusting your search, status, clinic type, or billing cycle filter.'
                : 'Create your first DigiQ subscription plan to define base fees and per-patient pricing tiers.'
            }
          />
        </Panel>
      ) : viewMode === 'cards' ? (
        /* CARD VIEW */
        <div
          className="grid gap-5 md:grid-cols-2 xl:grid-cols-3"
          data-testid="plans-card-grid"
        >
          {items.map((plan) => {
            const isInactive = plan.status === 'inactive';
            const freePlan = isFreePlan(plan);
            return (
              <article
                key={plan.id}
                data-testid={`card-plan-${plan.id}`}
                className={`glass-card rise relative flex flex-col overflow-hidden transition-all duration-200 hover:-translate-y-0.5 ${
                  plan.isRecommended
                    ? 'ring-2 ring-[#315CEB]/55 shadow-[0_14px_34px_-16px_rgba(49,92,235,0.45)]'
                    : freePlan
                      ? 'ring-1 ring-emerald-300/70'
                      : ''
                } ${isInactive ? 'opacity-80' : ''}`}
              >
                {/* Top accent bar */}
                <div
                  className="h-1.5 w-full"
                  style={{
                    background: freePlan
                      ? 'linear-gradient(90deg,#059669,#10B981,#14B8A6)'
                      : plan.isRecommended
                        ? 'linear-gradient(90deg,#172C83,#315CEB,#12BFD0)'
                        : plan.targetType === 'group'
                          ? 'linear-gradient(90deg,#172C83,#4F46E5)'
                          : 'linear-gradient(90deg,#0B8E9B,#12BFD0)',
                  }}
                />

                <div className="flex flex-1 flex-col p-5">
                  {/* Top badges */}
                  <div className="mb-3 flex flex-wrap items-center justify-between gap-2">
                    <div className="flex flex-wrap items-center gap-1.5">
                      <StatusPill tone={targetTone(plan.targetType)} dot={false}>
                        {plan.targetType === 'group' ? (
                          <Building2 className="h-3 w-3" />
                        ) : (
                          <Stethoscope className="h-3 w-3" />
                        )}
                        {targetTypeLabel(plan.targetType)}
                      </StatusPill>
                      <span
                        data-testid={`badge-plan-model-${plan.id}`}
                        className={`inline-flex items-center gap-1 rounded-full px-2 py-0.5 text-[10px] font-bold ring-1 ${
                          freePlan
                            ? 'bg-emerald-50 text-emerald-700 ring-emerald-300/70'
                            : isFixedMonthlyPlan(plan)
                              ? 'bg-[#E8FAFC] text-[#0A7D8C] ring-[#0B8E9B]/30'
                              : 'bg-[#EEF4FC] text-[#172C83] ring-[#315CEB]/20'
                        }`}
                      >
                        {freePlan && <Gift className="h-2.5 w-2.5" />}
                        {pricingModelLabel(plan.pricingModel)}
                      </span>
                      {plan.isRecommended && (
                        <span className="inline-flex items-center gap-1 rounded-full bg-amber-100 px-2 py-0.5 text-[10px] font-bold text-amber-800 ring-1 ring-amber-300/60">
                          <Sparkles className="h-2.5 w-2.5" />
                          Recommended
                        </span>
                      )}
                    </div>
                    <StatusPill tone={statusTone(plan.status)} testId={`pill-plan-status-${plan.id}`}>
                      {plan.status}
                    </StatusPill>
                  </div>

                  {/* Plan Name & Code */}
                  <div className="flex items-baseline justify-between gap-2">
                    <h3 className="text-lg font-extrabold tracking-tight text-[#172B4D]">
                      {plan.name}
                    </h3>
                    {plan.planCode && (
                      <span className="shrink-0 rounded-md bg-[#F1F5FB] px-1.5 py-0.5 font-mono text-[10.5px] font-semibold text-[#315CEB]">
                        {plan.planCode}
                      </span>
                    )}
                  </div>
                  {plan.description && (
                    <p className="mt-1 line-clamp-2 text-xs leading-relaxed text-[#718096]">
                      {plan.description}
                    </p>
                  )}

                  {/* Pricing Hero */}
                  <div
                    className={`mt-4 rounded-2xl border px-4 py-3.5 ${
                      freePlan
                        ? 'border-emerald-200/80 bg-gradient-to-br from-emerald-50/70 to-white'
                        : 'border-[#E6ECF7] bg-gradient-to-br from-[#F7FAFF] to-white'
                    }`}
                  >
                    <div className="flex items-baseline gap-1.5">
                      <span
                        className={`font-mono text-3xl font-extrabold tracking-tight ${
                          freePlan ? 'text-emerald-700' : 'text-[#172C83]'
                        }`}
                      >
                        {formatInr(plan.baseAmount)}
                      </span>
                      <span className="text-xs font-semibold text-[#718096]">
                        {freePlan
                          ? `/ ${plan.trialDays ?? 30}-day trial`
                          : billingCycleShort(plan.billingCycle)}
                      </span>
                    </div>
                    <div className="mt-1 flex flex-wrap items-center gap-x-2.5 gap-y-0.5 text-[11px] text-[#5A6B89]">
                      <span>
                        {freePlan
                          ? 'Auto-assigned on clinic registration'
                          : isFixedMonthlyPlan(plan)
                            ? 'Fixed monthly subscription'
                            : `${billingCycleLabel(plan.billingCycle)} base fee`}
                      </span>
                      {!freePlan && plan.trialDays !== null && plan.trialDays > 0 && (
                        <span className="font-semibold text-emerald-700">
                          · {plan.trialDays}-day free trial
                        </span>
                      )}
                      {!freePlan && plan.setupFee !== null && plan.setupFee > 0 && (
                        <span>· {formatInr(plan.setupFee)} setup</span>
                      )}
                    </div>
                  </div>

                  {/* Capacity limits */}
                  <div className="mt-3.5 grid grid-cols-2 gap-2">
                    <div className="rounded-xl border border-[#E6ECF7] bg-[#F8FAFE] px-3 py-2">
                      <div className="flex items-center gap-1 text-[10px] font-bold uppercase tracking-wider text-[#718096]">
                        <Building2 className="h-3 w-3 text-[#315CEB]" />
                        Clinics
                      </div>
                      <div className="mt-0.5 flex items-center gap-1 font-mono text-xs font-bold text-[#172B4D]">
                        {plan.maxClinics === null && <InfinityIcon className="h-3.5 w-3.5 text-emerald-600" />}
                        {formatLimit(plan.maxClinics, 'clinic', 'clinics')}
                      </div>
                    </div>
                    <div className="rounded-xl border border-[#E6ECF7] bg-[#F8FAFE] px-3 py-2">
                      <div className="flex items-center gap-1 text-[10px] font-bold uppercase tracking-wider text-[#718096]">
                        <Stethoscope className="h-3 w-3 text-[#0B8E9B]" />
                        Doctors
                      </div>
                      <div className="mt-0.5 flex items-center gap-1 font-mono text-xs font-bold text-[#172B4D]">
                        {plan.maxDoctors === null && <InfinityIcon className="h-3.5 w-3.5 text-emerald-600" />}
                        {formatLimit(plan.maxDoctors, 'doctor', 'doctors')}
                      </div>
                    </div>
                  </div>

                  {/* Pricing model breakdown: Free Trial Rules OR Fixed Monthly Quotas & Top-Ups OR Per-Patient Tiers */}
                  {freePlan ? (
                    <div
                      className="mt-3.5 rounded-xl border border-emerald-200/80 bg-emerald-50/50 p-3"
                      data-testid={`card-plan-free-trial-${plan.id}`}
                    >
                      <div className="mb-1.5 flex items-center justify-between text-[10px] font-bold uppercase tracking-wider text-emerald-800">
                        <span className="flex items-center gap-1">
                          <ShieldCheck className="h-3 w-3 text-emerald-600" />
                          Free Trial Rules
                        </span>
                        <span className="font-mono">{plan.trialDays ?? 30} days</span>
                      </div>
                      <ul className="space-y-1 text-[11px] text-[#2E4268]">
                        <li className="flex items-start gap-1.5">
                          <span className="mt-1 h-1.5 w-1.5 shrink-0 rounded-full bg-emerald-500" />
                          <span>Auto-assigned on clinic signup at ₹0</span>
                        </li>
                        <li className="flex items-start gap-1.5">
                          <span className="mt-1 h-1.5 w-1.5 shrink-0 rounded-full bg-emerald-500" />
                          <span>
                            Capped at {formatLimit(plan.maxClinics, 'branch', 'branches')} &amp;{' '}
                            {formatLimit(plan.maxDoctors, 'doctor', 'doctors')}
                          </span>
                        </li>
                        <li className="flex items-start gap-1.5">
                          <span className="mt-1 h-1.5 w-1.5 shrink-0 rounded-full bg-amber-500" />
                          <span>
                            Booking locks after {plan.trialDays ?? 30} days until upgraded
                          </span>
                        </li>
                      </ul>
                    </div>
                  ) : isFixedMonthlyPlan(plan) ? (
                    <div
                      className="mt-3.5 rounded-xl border border-[#BFEAEF] bg-[#F4FCFD] p-3"
                      data-testid={`card-plan-quotas-${plan.id}`}
                    >
                      <div className="mb-2 flex items-center justify-between text-[10px] font-bold uppercase tracking-wider text-[#0A7D8C]">
                        <span>Monthly SMS &amp; Email Quotas</span>
                        <span className="font-mono">
                          {(plan.topupPacks ?? []).length} top-up pack
                          {(plan.topupPacks ?? []).length === 1 ? '' : 's'}
                        </span>
                      </div>
                      <div className="grid grid-cols-2 gap-2">
                        <div className="rounded-lg border border-[#DCE6F7] bg-white px-2.5 py-2">
                          <div className="flex items-center gap-1 text-[10px] font-semibold text-[#5A6B89]">
                            <MessageSquare className="h-3 w-3 text-[#315CEB]" />
                            SMS / mo
                          </div>
                          <div className="mt-0.5 font-mono text-sm font-extrabold text-[#172C83]">
                            {(plan.monthlySmsQuota ?? 0).toLocaleString('en-IN')}
                          </div>
                          {plan.smsTopupPerUnitPrice !== null && (
                            <div className="text-[10px] font-medium text-[#5A6B89]">
                              Extra: {formatUnitRateInr(plan.smsTopupPerUnitPrice)}/SMS
                            </div>
                          )}
                        </div>
                        <div className="rounded-lg border border-[#DCE6F7] bg-white px-2.5 py-2">
                          <div className="flex items-center gap-1 text-[10px] font-semibold text-[#5A6B89]">
                            <Mail className="h-3 w-3 text-[#0B8E9B]" />
                            Emails / mo
                          </div>
                          <div className="mt-0.5 font-mono text-sm font-extrabold text-[#172C83]">
                            {(plan.monthlyEmailQuota ?? 0).toLocaleString('en-IN')}
                          </div>
                          {plan.emailTopupPerUnitPrice !== null && (
                            <div className="text-[10px] font-medium text-[#5A6B89]">
                              Extra: {formatUnitRateInr(plan.emailTopupPerUnitPrice)}/email
                            </div>
                          )}
                        </div>
                      </div>
                      {(plan.topupPacks ?? []).length > 0 && (
                        <div className="mt-2.5 border-t border-[#D7EEF2] pt-2">
                          <div className="mb-1 text-[10px] font-bold uppercase tracking-wider text-[#5A6B89]">
                            Top-Up Packs
                          </div>
                          <div className="flex flex-wrap gap-1">
                            {plan.topupPacks.slice(0, 4).map((pack, idx) => (
                              <span
                                key={pack.id ?? idx}
                                className="inline-flex items-center rounded-md border border-[#DCE6F7] bg-white px-2 py-0.5 font-mono text-[10.5px] font-semibold text-[#172B4D]"
                              >
                                {formatTopupPackSummary(pack)}
                              </span>
                            ))}
                            {plan.topupPacks.length > 4 && (
                              <span className="inline-flex items-center px-1.5 text-[10.5px] font-semibold text-[#0B8E9B]">
                                +{plan.topupPacks.length - 4} more
                              </span>
                            )}
                          </div>
                        </div>
                      )}
                    </div>
                  ) : (
                    <div className="mt-3.5 rounded-xl border border-[#DCE6F7] bg-white p-3">
                      <div className="mb-1.5 flex items-center justify-between text-[10px] font-bold uppercase tracking-wider text-[#5A6B89]">
                        <span>Monthly Per-Patient Pricing</span>
                        <span className="text-[#315CEB]">{plan.patientTiers.length} tiers</span>
                      </div>
                      <div className="divide-y divide-[#EEF2FA]">
                        {plan.patientTiers.map((tier, idx) => (
                          <div
                            key={tier.id ?? idx}
                            className="flex items-center justify-between py-1 text-xs"
                          >
                            <span className="font-mono text-[#455E87]">
                              {formatTierRange(tier)} patients
                            </span>
                            <span className="font-mono font-bold text-[#172C83]">
                              {formatInr(tier.pricePerPatient, 2)}
                              <span className="font-sans text-[10px] font-normal text-[#718096]">
                                /pt
                              </span>
                            </span>
                          </div>
                        ))}
                      </div>
                    </div>
                  )}

                  {/* Communication Channels */}
                  {(() => {
                    const { moduleKeys, communicationKeys } = splitPlanFeatures(
                      plan.features,
                      featureCatalog,
                    );
                    const activeCommSet = new Set(communicationKeys);
                    return (
                      <>
                        <div className="mt-4" data-testid={`card-plan-channels-${plan.id}`}>
                          <div className="mb-1.5 flex items-center justify-between text-[10px] font-bold uppercase tracking-wider text-[#5A6B89]">
                            <span className="flex items-center gap-1.5">
                              <Radio className="h-3 w-3 text-[#0B8E9B]" />
                              Communication Channels
                            </span>
                            <span className="font-mono text-[#0B8E9B]">
                              {communicationKeys.length}/{communicationCatalog.length}
                            </span>
                          </div>
                          <div className="flex flex-wrap gap-1.5">
                            {communicationCatalog.map((channel) => {
                              const active = activeCommSet.has(channel.key);
                              const ChannelIcon =
                                channel.key === 'sms_notifications'
                                  ? MessageSquare
                                  : channel.key === 'waba_notifications'
                                    ? MessageCircle
                                    : Mail;
                              return (
                                <span
                                  key={channel.key}
                                  title={
                                    active
                                      ? `${channel.label}: Active`
                                      : `${channel.label}: Inactive`
                                  }
                                  className={`inline-flex items-center gap-1 rounded-full border px-2.5 py-0.5 text-[11px] font-semibold ${
                                    active
                                      ? 'border-emerald-200 bg-emerald-50 text-emerald-700'
                                      : 'border-[#E2EAF6] bg-[#F8FAFE] text-[#94A3B8] line-through'
                                  }`}
                                >
                                  <ChannelIcon className="h-3 w-3 shrink-0" />
                                  {communicationShortLabel(channel.key)}
                                </span>
                              );
                            })}
                          </div>
                        </div>

                        {/* Enabled DigiQ Modules */}
                        <div className="mt-4 flex-1">
                          <div className="mb-2 flex items-center justify-between text-[10px] font-bold uppercase tracking-wider text-[#5A6B89]">
                            <span className="flex items-center gap-1.5">
                              <Layers className="h-3 w-3 text-[#315CEB]" />
                              DigiQ Modules ({moduleKeys.length}/{moduleCatalog.length})
                            </span>
                            {freePlan && (
                              <span className="font-semibold text-[#64748B]">
                                {moduleCatalog.length - moduleKeys.length} unavailable
                              </span>
                            )}
                          </div>
                          {freePlan ? (
                            <ul className="space-y-1.5" data-testid={`card-plan-modules-${plan.id}`}>
                              {moduleCatalog.map((mod) => {
                                const accessible = moduleKeys.includes(mod.key);
                                return (
                                  <li
                                    key={mod.key}
                                    className={`flex items-center gap-2 text-xs ${
                                      accessible ? 'text-[#2E4268]' : 'text-[#94A3B8] line-through'
                                    }`}
                                  >
                                    {accessible ? (
                                      <span className="grid h-4 w-4 shrink-0 place-items-center rounded-full bg-emerald-50 text-emerald-600">
                                        <Check className="h-2.5 w-2.5" />
                                      </span>
                                    ) : (
                                      <span className="grid h-4 w-4 shrink-0 place-items-center rounded-full bg-slate-100 text-slate-400">
                                        <X className="h-2.5 w-2.5" />
                                      </span>
                                    )}
                                    <span className="truncate">{mod.label}</span>
                                  </li>
                                );
                              })}
                            </ul>
                          ) : (
                            <ul className="space-y-1.5">
                              {moduleKeys.slice(0, 6).map((key) => (
                                <li key={key} className="flex items-center gap-2 text-xs text-[#2E4268]">
                                  <span className="grid h-4 w-4 shrink-0 place-items-center rounded-full bg-emerald-50 text-emerald-600">
                                    <Check className="h-2.5 w-2.5" />
                                  </span>
                                  <span className="truncate">{featureLabelMap.get(key) ?? key}</span>
                                </li>
                              ))}
                              {moduleKeys.length > 6 && (
                                <li className="pl-6 text-[11px] font-semibold text-[#315CEB]">
                                  +{moduleKeys.length - 6} more DigiQ modules
                                </li>
                              )}
                              {plan.customHighlights.slice(0, 2).map((h, i) => (
                                <li key={`hl-${i}`} className="flex items-center gap-2 text-xs text-[#455E87]">
                                  <span className="grid h-4 w-4 shrink-0 place-items-center rounded-full bg-[#E3F8FA] text-[#0B8E9B]">
                                    <Sparkles className="h-2.5 w-2.5" />
                                  </span>
                                  <span className="truncate">{h}</span>
                                </li>
                              ))}
                            </ul>
                          )}
                        </div>
                      </>
                    );
                  })()}
                </div>

                {/* Card Actions Footer */}
                <div className="flex flex-wrap items-center justify-between gap-2 border-t border-[#E6ECF7] bg-[#F8FAFE]/80 px-4 py-3">
                  <div className="flex items-center gap-1">
                    <Button
                      type="button"
                      variant="ghost"
                      size="sm"
                      onClick={() => setPreviewPlan(plan)}
                      className="h-8 rounded-lg px-2.5 text-xs font-semibold text-[#315CEB] hover:bg-[#EAF0FE]"
                      data-testid={`button-preview-plan-${plan.id}`}
                    >
                      {freePlan ? (
                        <>
                          <Eye className="mr-1 h-3.5 w-3.5" />
                          Details
                        </>
                      ) : (
                        <>
                          <Calculator className="mr-1 h-3.5 w-3.5" />
                          Estimate
                        </>
                      )}
                    </Button>
                    {!freePlan && plan.status === 'active' && (
                      <Button
                        type="button"
                        variant="ghost"
                        size="sm"
                        onClick={() => {
                          setEnableDialogPlanId(plan.id);
                          setEnableDialogClinic(null);
                          setEnableDialogOpen(true);
                        }}
                        className="h-8 rounded-lg px-2.5 text-xs font-bold text-[#0A7D8C] hover:bg-[#E8FAFC]"
                        data-testid={`button-enable-plan-${plan.id}`}
                      >
                        <UserCheck className="mr-1 h-3.5 w-3.5" />
                        Enable
                      </Button>
                    )}
                  </div>

                  <div className="flex items-center gap-1">
                    <Button
                      type="button"
                      variant="outline"
                      size="sm"
                      onClick={() => openEditPage(plan)}
                      className="h-8 rounded-lg bg-white px-2.5 text-xs"
                      data-testid={`button-edit-plan-${plan.id}`}
                    >
                      <Pencil className="mr-1 h-3 w-3" />
                      Edit
                    </Button>
                    {!freePlan && (
                      <Button
                        type="button"
                        variant="outline"
                        size="sm"
                        disabled={duplicateMutation.isPending}
                        onClick={() => duplicateMutation.mutate(plan.id)}
                        className="h-8 rounded-lg bg-white px-2 text-xs"
                        title="Duplicate plan"
                        data-testid={`button-duplicate-plan-${plan.id}`}
                      >
                        <Copy className="h-3.5 w-3.5" />
                      </Button>
                    )}
                    <Button
                      type="button"
                      variant="outline"
                      size="sm"
                      onClick={() => requestStatusToggle(plan)}
                      className={`h-8 rounded-lg bg-white px-2.5 text-xs ${
                        plan.status === 'active'
                          ? 'text-amber-700 hover:bg-amber-50 hover:text-amber-800'
                          : 'text-emerald-700 hover:bg-emerald-50 hover:text-emerald-800'
                      }`}
                      data-testid={`button-toggle-plan-status-${plan.id}`}
                    >
                      {plan.status === 'active' ? (
                        <>
                          <PauseCircle className="mr-1 h-3.5 w-3.5" />
                          Deactivate
                        </>
                      ) : (
                        <>
                          <PlayCircle className="mr-1 h-3.5 w-3.5" />
                          Activate
                        </>
                      )}
                    </Button>
                  </div>
                </div>
              </article>
            );
          })}
        </div>
      ) : (
        /* TABLE VIEW */
        <Panel
          title="Subscription Plans Comparison"
          subtitle={`Showing ${items.length} matching subscription plan${items.length === 1 ? '' : 's'}`}
        >
          <div className="overflow-x-auto" data-testid="plans-table-view">
            <table className="w-full min-w-[1040px] text-left text-[13px]">
              <thead>
                <tr className="border-b border-[#E6ECF7] bg-[#F8FAFE] text-[11px] font-bold uppercase tracking-wider text-[#5A6B89]">
                  <th className="px-4 py-3">Plan & Code</th>
                  <th className="px-4 py-3">Target</th>
                  <th className="px-4 py-3">Price</th>
                  <th className="px-4 py-3">Limits</th>
                  <th className="px-4 py-3">Tiers / Quotas &amp; Top-Ups</th>
                  <th className="px-4 py-3">Modules</th>
                  <th className="px-4 py-3">Status</th>
                  <th className="px-4 py-3 text-right">Actions</th>
                </tr>
              </thead>
              <tbody className="divide-y divide-[#EEF2FA]">
                {items.map((plan) => {
                  const freePlan = isFreePlan(plan);
                  return (
                  <tr
                    key={plan.id}
                    className={`transition-colors hover:bg-[#F7FAFF] ${freePlan ? 'bg-emerald-50/25' : ''}`}
                    data-testid={`row-plan-${plan.id}`}
                  >
                    <td className="px-4 py-3.5">
                      <div className="flex flex-wrap items-center gap-1.5 font-semibold text-[#172B4D]">
                        <span>{plan.name}</span>
                        {plan.isRecommended && (
                          <span className="inline-flex items-center gap-0.5 rounded-full bg-amber-100 px-1.5 py-0.5 text-[10px] font-bold text-amber-800">
                            <Sparkles className="h-2.5 w-2.5" />
                            Top
                          </span>
                        )}
                      </div>
                      <div className="mt-1 flex flex-wrap items-center gap-1.5">
                        <span
                          className={`inline-flex items-center gap-1 rounded-md px-1.5 py-0.5 text-[10px] font-bold ${
                            freePlan
                              ? 'bg-emerald-100 text-emerald-800'
                              : isFixedMonthlyPlan(plan)
                                ? 'bg-[#E8FAFC] text-[#0A7D8C]'
                                : 'bg-[#EEF4FC] text-[#172C83]'
                          }`}
                        >
                          {freePlan && <Gift className="h-2.5 w-2.5" />}
                          {pricingModelLabel(plan.pricingModel)}
                        </span>
                        {plan.planCode && (
                          <span className="font-mono text-[11px] text-[#315CEB]">
                            {plan.planCode}
                          </span>
                        )}
                      </div>
                    </td>

                    <td className="whitespace-nowrap px-4 py-3.5">
                      <StatusPill tone={targetTone(plan.targetType)} dot={false}>
                        {targetTypeLabel(plan.targetType)}
                      </StatusPill>
                    </td>

                    <td className="whitespace-nowrap px-4 py-3.5">
                      <div className={`font-mono font-bold ${freePlan ? 'text-emerald-700' : 'text-[#172C83]'}`}>
                        {formatInr(plan.baseAmount)}
                        <span className="font-sans text-[11px] font-normal text-[#718096]">
                          {freePlan ? ` / ${plan.trialDays ?? 30}d` : billingCycleShort(plan.billingCycle)}
                        </span>
                      </div>
                      <div className="text-[11px] text-[#718096]">
                        {freePlan
                          ? 'Auto-assigned on signup'
                          : `${billingCycleLabel(plan.billingCycle)}${plan.trialDays ? ` · ${plan.trialDays}d trial` : ''}`}
                      </div>
                    </td>

                    <td className="whitespace-nowrap px-4 py-3.5 text-xs">
                      <div className="text-[#172B4D]">
                        <span className="font-semibold">Clinics:</span>{' '}
                        <span className="font-mono">{formatLimit(plan.maxClinics, 'clinic', 'clinics')}</span>
                      </div>
                      <div className="text-[#5A6B89]">
                        <span className="font-semibold">Doctors:</span>{' '}
                        <span className="font-mono">{formatLimit(plan.maxDoctors, 'doctor', 'doctors')}</span>
                      </div>
                    </td>

                    <td className="px-4 py-3.5">
                      {freePlan ? (
                        <div className="space-y-1 text-[11px]">
                          <div className="flex flex-wrap gap-1">
                            <span className="inline-flex items-center rounded-md border border-emerald-200 bg-emerald-50 px-2 py-0.5 font-semibold text-emerald-800">
                              Auto-assigned on signup
                            </span>
                            <span className="inline-flex items-center rounded-md border border-amber-200 bg-amber-50 px-2 py-0.5 font-semibold text-amber-800">
                              Locks after {plan.trialDays ?? 30}d
                            </span>
                          </div>
                        </div>
                      ) : isFixedMonthlyPlan(plan) ? (
                        <div className="space-y-1">
                          <div className="flex flex-wrap gap-1">
                            <span className="inline-flex items-center gap-1 rounded-md border border-[#DCE6F7] bg-[#F8FAFE] px-2 py-0.5 font-mono text-[11px] text-[#172B4D]">
                              <MessageSquare className="h-3 w-3 text-[#315CEB]" />
                              {(plan.monthlySmsQuota ?? 0).toLocaleString('en-IN')} SMS/mo
                            </span>
                            <span className="inline-flex items-center gap-1 rounded-md border border-[#DCE6F7] bg-[#F8FAFE] px-2 py-0.5 font-mono text-[11px] text-[#172B4D]">
                              <Mail className="h-3 w-3 text-[#0B8E9B]" />
                              {(plan.monthlyEmailQuota ?? 0).toLocaleString('en-IN')} Email/mo
                            </span>
                          </div>
                          <div className="flex flex-wrap gap-1 text-[10.5px] text-[#5A6B89]">
                            {plan.smsTopupPerUnitPrice !== null && (
                              <span className="font-mono">
                                {formatUnitRateInr(plan.smsTopupPerUnitPrice)}/SMS
                              </span>
                            )}
                            {plan.emailTopupPerUnitPrice !== null && (
                              <span className="font-mono">
                                · {formatUnitRateInr(plan.emailTopupPerUnitPrice)}/email
                              </span>
                            )}
                            {(plan.topupPacks ?? []).length > 0 && (
                              <span className="font-semibold text-[#0B8E9B]">
                                · {plan.topupPacks.length} pack{plan.topupPacks.length === 1 ? '' : 's'}
                              </span>
                            )}
                          </div>
                        </div>
                      ) : (
                        <div className="flex flex-wrap gap-1">
                          {plan.patientTiers.map((tier, idx) => (
                            <span
                              key={tier.id ?? idx}
                              className="inline-flex items-center gap-1 rounded-md border border-[#DCE6F7] bg-[#F8FAFE] px-2 py-0.5 font-mono text-[11px] text-[#172B4D]"
                            >
                              <span className="text-[#5A6B89]">{formatTierRange(tier)}:</span>
                              <span className="font-bold text-[#172C83]">
                                {formatInr(tier.pricePerPatient, 2)}
                              </span>
                            </span>
                          ))}
                        </div>
                      )}
                    </td>

                    <td className="whitespace-nowrap px-4 py-3.5">
                      {(() => {
                        const { moduleKeys, communicationKeys } = splitPlanFeatures(
                          plan.features,
                          featureCatalog,
                        );
                        const activeCommSet = new Set(communicationKeys);
                        return (
                          <div className="space-y-1.5">
                            <span className="inline-block rounded-lg bg-[#EAF0FE] px-2 py-0.5 font-mono text-xs font-semibold text-[#172C83]">
                              {moduleKeys.length}/{moduleCatalog.length} modules
                            </span>
                            <div className="flex flex-wrap gap-1">
                              {communicationCatalog.map((ch) => {
                                const active = activeCommSet.has(ch.key);
                                return (
                                  <span
                                    key={ch.key}
                                    className={`rounded-md px-1.5 py-0.5 text-[10px] font-semibold ${
                                      active
                                        ? 'bg-emerald-50 text-emerald-700'
                                        : 'bg-slate-100 text-slate-400 line-through'
                                    }`}
                                  >
                                    {communicationShortLabel(ch.key)}
                                  </span>
                                );
                              })}
                            </div>
                          </div>
                        );
                      })()}
                    </td>

                    <td className="whitespace-nowrap px-4 py-3.5">
                      <StatusPill tone={statusTone(plan.status)}>
                        {plan.status}
                      </StatusPill>
                    </td>

                    <td className="whitespace-nowrap px-4 py-3.5 text-right">
                      <div className="inline-flex items-center gap-1">
                        <Button
                          type="button"
                          variant="ghost"
                          size="sm"
                          onClick={() => setPreviewPlan(plan)}
                          className="h-8 rounded-lg px-2 text-xs text-[#315CEB] hover:bg-[#EAF0FE]"
                          title={freePlan ? 'View Free Plan details & accessible features' : 'Preview & estimate monthly cost'}
                        >
                          {freePlan ? (
                            <Eye className="h-3.5 w-3.5" />
                          ) : (
                            <Calculator className="h-3.5 w-3.5" />
                          )}
                        </Button>
                        <Button
                          type="button"
                          variant="outline"
                          size="sm"
                          onClick={() => openEditPage(plan)}
                          className="h-8 rounded-lg px-2.5 text-xs"
                        >
                          <Pencil className="mr-1 h-3 w-3" />
                          Edit
                        </Button>
                        {!freePlan && (
                          <Button
                            type="button"
                            variant="outline"
                            size="sm"
                            disabled={duplicateMutation.isPending}
                            onClick={() => duplicateMutation.mutate(plan.id)}
                            className="h-8 rounded-lg px-2 text-xs"
                            title="Duplicate plan"
                          >
                            <Copy className="h-3.5 w-3.5" />
                          </Button>
                        )}
                        <Button
                          type="button"
                          variant="outline"
                          size="sm"
                          onClick={() => requestStatusToggle(plan)}
                          className={`h-8 rounded-lg px-2.5 text-xs ${
                            plan.status === 'active'
                              ? 'text-amber-700 hover:bg-amber-50'
                              : 'text-emerald-700 hover:bg-emerald-50'
                          }`}
                        >
                          {plan.status === 'active' ? 'Deactivate' : 'Activate'}
                        </Button>
                      </div>
                    </td>
                  </tr>
                  );
                })}
              </tbody>
            </table>
          </div>
        </Panel>
      )}

      {/* Detail & Monthly Cost Estimator Modal */}
      <PlanDetailDialog
        plan={previewPlan}
        open={Boolean(previewPlan)}
        onOpenChange={(open) => {
          if (!open) setPreviewPlan(null);
        }}
        featureCatalog={featureCatalog}
        onEdit={(plan) => openEditPage(plan)}
        onDuplicate={(plan) => duplicateMutation.mutate(plan.id)}
      />

      </>
      )}

      {/* Enable / Renew Plan for Clinic Dialog */}
      <EnableClinicPlanDialog
        open={enableDialogOpen}
        onOpenChange={setEnableDialogOpen}
        plans={items}
        initialPlanId={enableDialogPlanId}
        initialClinic={enableDialogClinic}
      />

      {/* Activate / Deactivate Confirmation Dialog */}
      <AlertDialog
        open={Boolean(statusConfirm)}
        onOpenChange={(open) => {
          if (!open) setStatusConfirm(null);
        }}
      >
        <AlertDialogContent className="rounded-2xl">
          <AlertDialogHeader>
            <AlertDialogTitle className="text-[#172B4D]">
              {statusConfirm?.nextStatus === 'inactive'
                ? `Deactivate "${statusConfirm.plan.name}"?`
                : `Activate "${statusConfirm?.plan.name}"?`}
            </AlertDialogTitle>
            <AlertDialogDescription>
              {statusConfirm?.nextStatus === 'inactive'
                ? 'Deactivating this plan hides it from new commercial enrollments while preserving its pricing configuration and audit history. You can reactivate it anytime.'
                : 'Activating this plan marks it as live in the DigiQ subscription catalog and records an audit log entry.'}
            </AlertDialogDescription>
          </AlertDialogHeader>
          <AlertDialogFooter>
            <AlertDialogCancel data-testid="button-cancel-plan-status">Cancel</AlertDialogCancel>
            <AlertDialogAction
              data-testid="button-confirm-plan-status"
              disabled={statusMutation.isPending}
              className={
                statusConfirm?.nextStatus === 'inactive'
                  ? 'bg-amber-600 text-white hover:bg-amber-700'
                  : 'bg-emerald-600 text-white hover:bg-emerald-700'
              }
              onClick={(e) => {
                e.preventDefault();
                if (!statusConfirm) return;
                statusMutation.mutate({
                  id: statusConfirm.plan.id,
                  nextStatus: statusConfirm.nextStatus,
                });
              }}
            >
              {statusMutation.isPending
                ? 'Updating…'
                : statusConfirm?.nextStatus === 'inactive'
                  ? 'Confirm Deactivate'
                  : 'Confirm Activate'}
            </AlertDialogAction>
          </AlertDialogFooter>
        </AlertDialogContent>
      </AlertDialog>
    </div>
  );
}
