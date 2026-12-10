import { cn } from '@/lib/utils';

const LOGO_SRC = `${import.meta.env.BASE_URL}digiq-logo.png`;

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

export function DigiQLogo({
  className,
  onDark = false,
  imgClassName,
}: {
  className?: string;
  onDark?: boolean;
  imgClassName?: string;
}) {
  return (
    <div
      className={cn(
        'inline-flex items-center justify-center',
        onDark && 'rounded-2xl bg-white/95 px-4 py-2.5 shadow-[0_8px_24px_-8px_rgba(16,35,93,0.45)] ring-1 ring-white/40 backdrop-blur-sm',
        className,
      )}
      data-testid="brand-logo"
    >
      <img
        src={LOGO_SRC}
        alt="DigiQ Doctors — Know. Plan. Arrive. Consult."
        width={1529}
        height={778}
        className={cn('h-12 w-auto max-w-full object-contain select-none', imgClassName)}
      />
    </div>
  );
}

export function DigiQWordmark({ light = false, collapsed = false }: { light?: boolean; collapsed?: boolean }) {
  if (collapsed) {
    return (
      <div className="flex items-center justify-center" data-testid="brand-logo">
        <DigiQMark className="h-9 w-9" />
      </div>
    );
  }
  return (
    <div className="flex w-full items-center justify-center" data-testid="brand-logo">
      <div
        className={cn(
          'inline-flex items-center justify-center rounded-xl',
          light ? 'bg-white/95 px-3 py-1.5 shadow-sm' : 'bg-transparent p-0',
        )}
      >
        <img
          src={LOGO_SRC}
          alt="DigiQ Doctors"
          className="h-12 w-auto max-w-[180px] object-contain select-none"
        />
      </div>
    </div>
  );
}
