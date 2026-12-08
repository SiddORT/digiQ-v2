import { cn } from '@/lib/utils';

export function DigiQMark({ className }: { className?: string }) {
  return (
    <svg viewBox="0 0 48 48" className={cn('h-9 w-9', className)} aria-label="DigiQ" role="img">
      <defs>
        <linearGradient id="dq-g" x1="0" y1="0" x2="1" y2="1">
          <stop offset="0" stopColor="#315CEB" />
          <stop offset="0.55" stopColor="#087DE5" />
          <stop offset="1" stopColor="#12BFD0" />
        </linearGradient>
      </defs>
      <rect x="2" y="2" width="44" height="44" rx="12" fill="url(#dq-g)" />
      <circle cx="23" cy="23" r="11" fill="none" stroke="#fff" strokeWidth="4" />
      <path d="M29 29 L37 37" stroke="#fff" strokeWidth="4.2" strokeLinecap="round" />
      <path d="M23 18 v10 M18 23 h10" stroke="#fff" strokeWidth="2.6" strokeLinecap="round" opacity="0.95" />
      <circle cx="38.5" cy="11" r="2.4" fill="#fff" opacity="0.9" />
    </svg>
  );
}

export function DigiQWordmark({ light = false, collapsed = false }: { light?: boolean; collapsed?: boolean }) {
  return (
    <div className="flex items-center gap-2.5" data-testid="brand-logo">
      <DigiQMark />
      {!collapsed && (
        <div className="leading-tight">
          <div className={cn('text-[17px] font-extrabold tracking-tight', light ? 'text-white' : 'text-[#172C83]')}>
            Digi<span className="text-[#12BFD0]">Q</span>
          </div>
          <div className={cn('text-[10px] font-semibold uppercase tracking-[0.18em]', light ? 'text-white/55' : 'text-[#718096]')}>
            Super Admin
          </div>
        </div>
      )}
    </div>
  );
}
