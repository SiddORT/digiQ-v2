import { useMemo, useState } from 'react';
import {
  BookOpen,
  Building2,
  CheckCircle2,
  Lightbulb,
  Printer,
  Search,
  ShieldCheck,
  Stethoscope,
  Users,
  X,
} from 'lucide-react';
import {
  MANUAL_ROLES,
  USER_MANUAL_SECTIONS,
  type ManualRoleKey,
} from '@/data/documentation-content';
import { EmptyState, Panel, StatusPill } from '@/components/kit';
import { Button } from '@/components/ui/button';
import { Input } from '@/components/ui/input';
import { cn } from '@/lib/utils';

const ROLE_ICONS: Record<ManualRoleKey, typeof ShieldCheck> = {
  super_admin: ShieldCheck,
  clinic_portal: Building2,
  doctor_portal: Stethoscope,
  patient_experience: Users,
};

const ROLE_ACCENTS: Record<ManualRoleKey, string> = {
  super_admin: 'from-[#172C83] to-[#315CEB]',
  clinic_portal: 'from-[#087DE5] to-[#12BFD0]',
  doctor_portal: 'from-[#0E7490] to-[#14B8A6]',
  patient_experience: 'from-[#315CEB] to-[#6366F1]',
};

export function UserManualView() {
  const [search, setSearch] = useState('');
  const [activeRole, setActiveRole] = useState<ManualRoleKey | 'all'>('all');

  const filteredSections = useMemo(() => {
    const q = search.trim().toLowerCase();
    return USER_MANUAL_SECTIONS.filter((sec) => {
      if (activeRole !== 'all' && sec.role !== activeRole) return false;
      if (!q) return true;
      const haystack = [
        sec.title,
        sec.summary,
        sec.routeHint ?? '',
        ...sec.keywords,
        ...sec.steps.flatMap((s) => [s.title, s.detail]),
        ...(sec.tips ?? []),
      ]
        .join(' ')
        .toLowerCase();
      return haystack.includes(q);
    });
  }, [search, activeRole]);

  const groupedByRole = useMemo(() => {
    return MANUAL_ROLES.map((role) => ({
      role,
      sections: filteredSections.filter((s) => s.role === role.key),
    })).filter((g) => g.sections.length > 0);
  }, [filteredSections]);

  const jumpToSection = (id: string) => {
    const el = document.getElementById(`manual-${id}`);
    if (el) {
      el.scrollIntoView({ behavior: 'smooth', block: 'start' });
    }
  };

  return (
    <div className="space-y-6" data-testid="view-user-manual">
      {/* Print-only title banner */}
      <div className="hidden print:block print:border-b print:border-slate-300 print:pb-4">
        <div className="text-xs font-bold uppercase tracking-widest text-slate-500">DigiQ Platform Documentation</div>
        <h1 className="mt-1 text-2xl font-extrabold text-slate-900">DigiQ User Manual (v1.0)</h1>
        <p className="mt-1 text-sm text-slate-600">
          Role-organized operating guide for Super Admins, Clinics, Doctors, and Patients.
        </p>
      </div>

      {/* Controls bar */}
      <Panel className="print:hidden" bodyClass="p-4 sm:p-5">
        <div className="flex flex-col gap-3 lg:flex-row lg:items-center lg:justify-between">
          <div className="relative flex-1 max-w-md">
            <Search className="pointer-events-none absolute left-3 top-1/2 h-4 w-4 -translate-y-1/2 text-[#718096]" />
            <Input
              value={search}
              onChange={(e) => setSearch(e.target.value)}
              placeholder="Search workflows, portals, QR codes, RBAC, OTP…"
              className="h-10 rounded-xl border-[#DCE6F7] bg-white pl-9 pr-9 text-sm"
              data-testid="input-manual-search"
            />
            {search && (
              <button
                type="button"
                onClick={() => setSearch('')}
                aria-label="Clear search"
                className="absolute right-2.5 top-1/2 -translate-y-1/2 rounded-md p-1 text-[#718096] hover:bg-slate-100 hover:text-[#172B4D]"
              >
                <X className="h-3.5 w-3.5" />
              </button>
            )}
          </div>

          <div className="flex flex-wrap items-center gap-2">
            <span className="text-xs font-medium text-[#718096]" data-testid="text-manual-count">
              {filteredSections.length} of {USER_MANUAL_SECTIONS.length} guides
            </span>
            <Button
              type="button"
              variant="outline"
              size="sm"
              onClick={() => window.print()}
              className="rounded-xl border-[#DCE6F7] bg-white text-[#172C83] hover:bg-[#F4F8FF]"
              data-testid="button-print-manual"
            >
              <Printer className="mr-1.5 h-3.5 w-3.5" />
              Print Manual
            </Button>
          </div>
        </div>

        <div className="mt-3.5 flex flex-wrap gap-1.5">
          <button
            type="button"
            onClick={() => setActiveRole('all')}
            data-testid="filter-manual-role-all"
            className={cn(
              'rounded-xl px-3 py-1.5 text-xs font-semibold transition-colors',
              activeRole === 'all'
                ? 'bg-[#172C83] text-white shadow-sm'
                : 'border border-[#DCE6F7] bg-white text-[#455E87] hover:bg-[#F4F8FF] hover:text-[#172C83]',
            )}
          >
            All Portals ({USER_MANUAL_SECTIONS.length})
          </button>
          {MANUAL_ROLES.map((role) => {
            const Icon = ROLE_ICONS[role.key];
            const count = USER_MANUAL_SECTIONS.filter((s) => s.role === role.key).length;
            const active = activeRole === role.key;
            return (
              <button
                key={role.key}
                type="button"
                onClick={() => setActiveRole(role.key)}
                data-testid={`filter-manual-role-${role.key}`}
                className={cn(
                  'inline-flex items-center gap-1.5 rounded-xl px-3 py-1.5 text-xs font-semibold transition-colors',
                  active
                    ? 'bg-[#172C83] text-white shadow-sm'
                    : 'border border-[#DCE6F7] bg-white text-[#455E87] hover:bg-[#F4F8FF] hover:text-[#172C83]',
                )}
              >
                <Icon className="h-3.5 w-3.5" />
                {role.shortLabel} ({count})
              </button>
            );
          })}
        </div>
      </Panel>

      {groupedByRole.length === 0 ? (
        <Panel>
          <EmptyState
            icon={<BookOpen className="h-5 w-5" />}
            title="No matching manual guides"
            description="Try a different keyword such as queue, QR, RBAC, OTP, or clear the portal filter."
            action={
              <Button
                type="button"
                variant="outline"
                size="sm"
                onClick={() => {
                  setSearch('');
                  setActiveRole('all');
                }}
              >
                Reset filters
              </Button>
            }
          />
        </Panel>
      ) : (
        <div className="grid grid-cols-1 gap-6 xl:grid-cols-[260px_minmax(0,1fr)]">
          {/* Sticky Table of Contents */}
          <aside className="hidden xl:block print:hidden">
            <div className="glass-card sticky top-20 p-4">
              <div className="mb-3 flex items-center gap-2 text-[11px] font-bold uppercase tracking-[0.14em] text-[#718096]">
                <BookOpen className="h-3.5 w-3.5 text-[#315CEB]" />
                Table of Contents
              </div>
              <nav className="max-h-[calc(100vh-12rem)] space-y-3.5 overflow-y-auto pr-1" aria-label="User manual sections">
                {groupedByRole.map(({ role, sections }) => (
                  <div key={role.key}>
                    <div className="mb-1 text-[11px] font-bold text-[#172C83]">{role.shortLabel}</div>
                    <ul className="space-y-1 border-l border-[#DCE6F7] pl-2.5">
                      {sections.map((sec) => (
                        <li key={sec.id}>
                          <button
                            type="button"
                            onClick={() => jumpToSection(sec.id)}
                            className="w-full rounded-md px-1.5 py-1 text-left text-xs text-[#455E87] transition-colors hover:bg-[#EAF0FE]/70 hover:text-[#172C83]"
                          >
                            {sec.title}
                          </button>
                        </li>
                      ))}
                    </ul>
                  </div>
                ))}
              </nav>
            </div>
          </aside>

          {/* Main Manual Content */}
          <div className="space-y-8">
            {groupedByRole.map(({ role, sections }) => {
              const RoleIcon = ROLE_ICONS[role.key];
              return (
                <section key={role.key} className="space-y-4 print:break-inside-avoid-page">
                  <div className="flex flex-wrap items-center justify-between gap-3 rounded-2xl border border-[#DCE6F7] bg-white/90 px-5 py-4 shadow-sm">
                    <div className="flex items-center gap-3">
                      <span
                        className={cn(
                          'grid h-10 w-10 shrink-0 place-items-center rounded-xl bg-gradient-to-br text-white shadow-sm',
                          ROLE_ACCENTS[role.key],
                        )}
                      >
                        <RoleIcon className="h-5 w-5" />
                      </span>
                      <div>
                        <h2 className="text-base font-extrabold text-[#172B4D]">{role.label}</h2>
                        <p className="text-xs text-[#718096]">{role.tagline}</p>
                      </div>
                    </div>
                    <code className="rounded-lg border border-[#DCE6F7] bg-[#F4F8FF] px-2.5 py-1 font-mono text-[11px] font-semibold text-[#172C83]">
                      {role.entryRoute}
                    </code>
                  </div>

                  <div className="space-y-4">
                    {sections.map((sec) => (
                      <article
                        key={sec.id}
                        id={`manual-${sec.id}`}
                        className="glass-card scroll-mt-24 overflow-hidden print:break-inside-avoid print:border print:border-slate-200 print:shadow-none"
                      >
                        <header className="flex flex-wrap items-start justify-between gap-2 border-b border-[#E6ECF7] px-5 py-4">
                          <div className="min-w-0">
                            <h3 className="text-[15px] font-bold text-[#172B4D]">{sec.title}</h3>
                            <p className="mt-0.5 text-xs text-[#718096]">{sec.summary}</p>
                          </div>
                          {sec.routeHint && (
                            <StatusPill tone="info" dot={false}>
                              <span className="font-mono text-[10px] normal-case">{sec.routeHint}</span>
                            </StatusPill>
                          )}
                        </header>

                        <div className="space-y-4 p-5">
                          <ol className="space-y-3">
                            {sec.steps.map((step, idx) => (
                              <li key={step.title} className="flex gap-3">
                                <span className="mt-0.5 grid h-6 w-6 shrink-0 place-items-center rounded-full bg-[#EAF0FE] font-mono text-[11px] font-bold text-[#172C83]">
                                  {idx + 1}
                                </span>
                                <div className="min-w-0">
                                  <div className="flex items-center gap-1.5 text-[13px] font-semibold text-[#172B4D]">
                                    <CheckCircle2 className="h-3.5 w-3.5 shrink-0 text-emerald-600 print:hidden" />
                                    <span>{step.title}</span>
                                  </div>
                                  <p className="mt-0.5 text-[13px] leading-relaxed text-[#4A5568]">
                                    {step.detail}
                                  </p>
                                </div>
                              </li>
                            ))}
                          </ol>

                          {sec.tips && sec.tips.length > 0 && (
                            <div className="rounded-xl border border-[#CBE7FA] bg-[#F2F9FF] px-4 py-3">
                              <div className="mb-1 flex items-center gap-1.5 text-[11px] font-bold uppercase tracking-wider text-[#087DE5]">
                                <Lightbulb className="h-3.5 w-3.5" />
                                Operational Note
                              </div>
                              <ul className="space-y-1 text-xs text-[#2E4268]">
                                {sec.tips.map((tip) => (
                                  <li key={tip}>• {tip}</li>
                                ))}
                              </ul>
                            </div>
                          )}
                        </div>
                      </article>
                    ))}
                  </div>
                </section>
              );
            })}
          </div>
        </div>
      )}
    </div>
  );
}
