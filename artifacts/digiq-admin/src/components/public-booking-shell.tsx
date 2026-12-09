import type { ReactNode } from 'react';
import { Link } from 'wouter';
import { ArrowLeft, Ticket, UserRound } from 'lucide-react';
import { DigiQLogo } from '@/components/brand-logo';
import type { PatientAccount } from '@/lib/patient-api';
import { cn } from '@/lib/utils';

export interface PublicBookingBackLink {
  href: string;
  label: string;
  mobileLabel?: string;
  testId?: string;
}

export interface PublicBookingHeaderProps {
  backLink?: PublicBookingBackLink | null;
  patient: PatientAccount | null;
  signInReturnPath: string;
  signedInLabelPrefix?: string;
  myTokensTestId?: string;
  signInTestId?: string;
}

export function PublicBookingHeader({
  backLink,
  patient,
  signInReturnPath,
  signedInLabelPrefix = 'My Tokens',
  myTokensTestId,
  signInTestId,
}: PublicBookingHeaderProps) {
  const firstName = patient?.fullName.split(' ')[0];

  return (
    <header className="portal-glass-topbar sticky top-0 z-30 rounded-none border-x-0 border-t-0">
      <div className="mx-auto flex max-w-4xl items-center justify-between gap-3 px-4 py-3 sm:px-6">
        <div className="flex items-center gap-2.5 sm:gap-3">
          <Link href="/" className="shrink-0">
            <DigiQLogo imgClassName="h-9 sm:h-10" />
          </Link>
          {backLink && (
            <Link
              href={backLink.href}
              className="inline-flex items-center gap-1.5 rounded-full border border-[#CBEFF3] bg-white/80 px-3 py-1.5 text-xs font-semibold text-[#0A6C7A] shadow-2xs backdrop-blur-md transition-colors hover:border-[#12BFD0] hover:bg-white hover:text-[#087DE5]"
              data-testid={backLink.testId}
            >
              <ArrowLeft className="h-3.5 w-3.5" />
              {backLink.mobileLabel ? (
                <>
                  <span className="hidden sm:inline">{backLink.label}</span>
                  <span className="sm:hidden">{backLink.mobileLabel}</span>
                </>
              ) : (
                <span>{backLink.label}</span>
              )}
            </Link>
          )}
        </div>

        <div className="flex items-center gap-2">
          {patient ? (
            <Link
              href="/my-tokens"
              className="inline-flex items-center gap-1.5 rounded-full border border-[#BFEAEF] bg-[#E8FAFC]/90 px-3.5 py-1.5 text-xs font-semibold text-[#0A6C7A] shadow-2xs backdrop-blur-md transition-colors hover:border-[#12BFD0] hover:bg-white"
              data-testid={myTokensTestId}
            >
              <Ticket className="h-3.5 w-3.5 text-[#087DE5]" />
              <span>
                {signedInLabelPrefix} ({firstName})
              </span>
            </Link>
          ) : (
            <Link
              href={`/patient-login?next=${encodeURIComponent(signInReturnPath)}`}
              className="inline-flex items-center gap-1.5 rounded-full border border-[#CBEFF3] bg-white/80 px-3.5 py-1.5 text-xs font-semibold text-[#0A6C7A] shadow-2xs backdrop-blur-md transition-colors hover:border-[#12BFD0] hover:bg-white hover:text-[#087DE5]"
              data-testid={signInTestId}
            >
              <UserRound className="h-3.5 w-3.5" />
              <span>Patient Sign In</span>
            </Link>
          )}
        </div>
      </div>
    </header>
  );
}

export interface PublicBookingShellProps extends PublicBookingHeaderProps {
  children: ReactNode;
  mainClassName?: string;
}

export function PublicBookingShell({
  children,
  mainClassName,
  ...headerProps
}: PublicBookingShellProps) {
  return (
    <div className="portal-glass-scope portal-glass-canvas-teal min-h-[100dvh]">
      <PublicBookingHeader {...headerProps} />
      <main className={cn('mx-auto max-w-4xl px-4 py-6 sm:px-6 sm:py-8', mainClassName)}>
        {children}
      </main>
    </div>
  );
}

export interface PublicBookingHeroProps {
  imageSrc: string;
  imageClassName?: string;
  overlayClassName?: string;
  contentClassName?: string;
  aside?: ReactNode;
  children: ReactNode;
}

export function PublicBookingHero({
  imageSrc,
  imageClassName,
  overlayClassName,
  contentClassName,
  aside,
  children,
}: PublicBookingHeroProps) {
  return (
    <section className="rise relative overflow-hidden rounded-[24px] border border-white/40 bg-[#0A4D5E] text-white shadow-[0_22px_48px_-20px_rgba(6,54,71,0.55)]">
      <img
        src={imageSrc}
        alt=""
        aria-hidden="true"
        className={cn(
          'absolute inset-0 h-full w-full select-none object-cover',
          imageClassName ?? 'object-center',
        )}
      />
      <div
        aria-hidden="true"
        className={cn(
          'pointer-events-none absolute inset-0 bg-gradient-to-r from-[#063A4B]/92 via-[#09596B]/84 to-[#087DE5]/68',
          overlayClassName,
        )}
      />
      <div className="relative z-10 flex flex-col gap-5 p-6 sm:p-8 lg:flex-row lg:items-end lg:justify-between">
        <div className={cn('max-w-xl', contentClassName)}>{children}</div>

        {aside && (
          <div className="inline-flex items-center gap-3.5 rounded-2xl border border-white/35 bg-white/92 px-4 py-3 text-[#172B4D] shadow-[0_18px_40px_-14px_rgba(6,54,71,0.5)] backdrop-blur-md lg:shrink-0">
            {aside}
          </div>
        )}
      </div>
    </section>
  );
}
