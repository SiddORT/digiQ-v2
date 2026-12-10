import type { ReactNode } from 'react';
import { AlertTriangle, Inbox, RotateCw } from 'lucide-react';
import { cn } from '@/lib/utils';
import { Button } from '@/components/ui/button';
import { Skeleton } from '@/components/ui/skeleton';

export function PageHeader({ eyebrow, title, description, actions }: { eyebrow?: string; title: string; description?: string; actions?: ReactNode }) {
  return (
    <div className="rise mb-6 flex flex-col gap-4 md:flex-row md:items-end md:justify-between">
      <div>
        {eyebrow && <div className="mb-1.5 text-[11px] font-bold uppercase tracking-[0.16em] text-[#087DE5]">{eyebrow}</div>}
        <h1 className="text-2xl font-extrabold tracking-tight text-[#172B4D] md:text-[28px]" data-testid="text-page-title">{title}</h1>
        {description && <p className="mt-1 max-w-2xl text-sm text-[#718096]">{description}</p>}
      </div>
      {actions && <div className="flex flex-wrap items-center gap-2">{actions}</div>}
    </div>
  );
}

export function Panel({ title, subtitle, actions, children, className, bodyClass }: { title?: string; subtitle?: string; actions?: ReactNode; children: ReactNode; className?: string; bodyClass?: string }) {
  return (
    <section className={cn('glass-card rise overflow-hidden', className)}>
      {title && (
        <header className="flex flex-wrap items-center justify-between gap-3 border-b border-[#E6ECF7] px-4 py-3.5 sm:px-5 sm:py-4">
          <div className="min-w-0">
            <h2 className="text-[15px] font-bold text-[#172B4D]">{title}</h2>
            {subtitle && <p className="text-xs text-[#718096]">{subtitle}</p>}
          </div>
          {actions}
        </header>
      )}
      <div className={bodyClass}>{children}</div>
    </section>
  );
}

const tones = {
  success: 'bg-emerald-50 text-emerald-700 ring-emerald-600/15',
  active: 'bg-emerald-50 text-emerald-700 ring-emerald-600/15',
  failure: 'bg-rose-50 text-rose-700 ring-rose-600/15',
  revoked: 'bg-rose-50 text-rose-700 ring-rose-600/15',
  warning: 'bg-amber-50 text-amber-700 ring-amber-600/20',
  expired: 'bg-slate-100 text-slate-600 ring-slate-500/15',
  info: 'bg-[#EAF0FE] text-[#315CEB] ring-[#315CEB]/15',
  teal: 'bg-[#E3F8FA] text-[#0B8E9B] ring-[#12BFD0]/25',
  navy: 'bg-[#172C83] text-white ring-[#172C83]',
} as const;
export type Tone = keyof typeof tones;

export function StatusPill({ tone, children, dot = true, testId }: { tone: Tone; children: ReactNode; dot?: boolean; testId?: string }) {
  return (
    <span data-testid={testId} className={cn('inline-flex items-center gap-1.5 whitespace-nowrap rounded-full px-2.5 py-0.5 text-[11px] font-semibold capitalize ring-1 ring-inset', tones[tone])}>
      {dot && <span className="h-1.5 w-1.5 rounded-full bg-current opacity-80" />}
      {children}
    </span>
  );
}

export function StatCard({ label, value, icon, hint, accent, loading, testId }: { label: string; value?: number | string; icon: ReactNode; hint?: string; accent: string; loading?: boolean; testId: string }) {
  return (
    <div className="glass-card rise group relative overflow-hidden p-5 transition-transform duration-200 hover:-translate-y-0.5">
      <div className="absolute inset-x-0 top-0 h-[3px]" style={{ background: accent }} />
      <div className="flex items-start justify-between">
        <span className="text-[12px] font-semibold uppercase tracking-wider text-[#718096]">{label}</span>
        <span className="grid h-9 w-9 place-items-center rounded-xl text-white" style={{ background: accent }}>{icon}</span>
      </div>
      {loading ? <Skeleton className="mt-3 h-9 w-20" /> : (
        <div className="mt-2 font-mono text-[32px] font-semibold tracking-tight text-[#172B4D]" data-testid={testId}>{value ?? '—'}</div>
      )}
      {hint && <div className="mt-1 text-xs text-[#718096]">{hint}</div>}
    </div>
  );
}

export function ErrorState({ message, onRetry }: { message: string; onRetry?: () => void }) {
  return (
    <div className="flex flex-col items-center justify-center gap-3 px-6 py-12 text-center" data-testid="state-error">
      <span className="grid h-11 w-11 place-items-center rounded-2xl bg-rose-50 text-rose-600"><AlertTriangle className="h-5 w-5" /></span>
      <div>
        <div className="font-semibold text-[#172B4D]">Could not load data</div>
        <div className="mt-0.5 text-sm text-[#718096]">{message}</div>
      </div>
      {onRetry && <Button variant="outline" size="sm" onClick={onRetry} data-testid="button-retry"><RotateCw className="mr-1.5 h-3.5 w-3.5" />Retry</Button>}
    </div>
  );
}

export function EmptyState({ title, description, icon, action }: { title: string; description?: string; icon?: ReactNode; action?: ReactNode }) {
  return (
    <div className="flex flex-col items-center justify-center gap-3 px-6 py-12 text-center" data-testid="state-empty">
      <span className="grid h-12 w-12 place-items-center rounded-2xl bg-[#EAF0FE] text-[#315CEB]">{icon ?? <Inbox className="h-5 w-5" />}</span>
      <div>
        <div className="font-semibold text-[#172B4D]">{title}</div>
        {description && <div className="mt-0.5 max-w-sm text-sm text-[#718096]">{description}</div>}
      </div>
      {action && <div className="mt-1">{action}</div>}
    </div>
  );
}

export function TableSkeleton({ rows = 5, cols = 5 }: { rows?: number; cols?: number }) {
  return (
    <div className="space-y-3 p-5">
      {Array.from({ length: rows }).map((_, r) => (
        <div key={r} className="flex gap-4">
          {Array.from({ length: cols }).map((__, c) => <Skeleton key={c} className="h-5 flex-1" />)}
        </div>
      ))}
    </div>
  );
}

export const TableRowsSkeleton = TableSkeleton;

export const th = 'px-4 py-3 text-left text-[11px] font-bold uppercase tracking-wider text-[#718096] whitespace-nowrap';
export const td = 'px-4 py-3.5 text-[13px] text-[#172B4D] align-middle';
