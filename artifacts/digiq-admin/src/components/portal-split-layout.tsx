import { useState, type ReactNode } from 'react';
import { Link } from 'wouter';
import { ArrowLeft } from 'lucide-react';
import { DigiQLogo } from '@/components/brand-logo';
import { cn } from '@/lib/utils';

export type SplitOrientation = 'form-left' | 'photo-left';
export type SplitTheme = 'royal' | 'teal';

interface PortalSplitLayoutProps {
  orientation: SplitOrientation;
  theme: SplitTheme;
  imageSrc: string;
  imageAlt?: string;
  imageClassName?: string;
  badge: string;
  badgeIcon?: ReactNode;
  title: string;
  subtitle: string;
  photoHighlight?: ReactNode;
  mobileHeroBadge?: ReactNode;
  backHref?: string;
  backLabel?: string;
  backTestId?: string;
  logoHref?: string;
  logoAriaLabel?: string;
  logoTestId?: string;
  cardClassName?: string;
  children: ReactNode;
  footer?: ReactNode;
}

export function PortalSplitLayout({
  orientation,
  theme,
  imageSrc,
  imageAlt = '',
  imageClassName,
  badge,
  badgeIcon,
  title,
  subtitle,
  photoHighlight,
  mobileHeroBadge,
  backHref,
  backLabel = 'Back',
  backTestId = 'link-back-portals',
  logoHref,
  logoAriaLabel,
  logoTestId = 'link-portal-logo',
  cardClassName,
  children,
  footer,
}: PortalSplitLayoutProps) {
  const isFormLeft = orientation === 'form-left';
  const isRoyal = theme === 'royal';
  const resolvedLogoHref =
    logoHref !== undefined ? logoHref : backHref === '/' ? '/' : undefined;

  const [imgLoadState, setImgLoadState] = useState<{
    baseSrc: string;
    retrySrc: string | null;
    failed: boolean;
  }>({ baseSrc: imageSrc, retrySrc: null, failed: false });

  const currentImgState =
    imgLoadState.baseSrc === imageSrc
      ? imgLoadState
      : { baseSrc: imageSrc, retrySrc: null, failed: false };

  const activeImageSrc = currentImgState.retrySrc ?? imageSrc;

  const handleImageError = () => {
    if (
      !currentImgState.retrySrc &&
      imageSrc &&
      !imageSrc.startsWith('data:') &&
      !imageSrc.startsWith('blob:')
    ) {
      const separator = imageSrc.includes('?') ? '&' : '?';
      setImgLoadState({
        baseSrc: imageSrc,
        retrySrc: `${imageSrc}${separator}retry=${Date.now()}`,
        failed: false,
      });
      return;
    }

    setImgLoadState({
      baseSrc: imageSrc,
      retrySrc: currentImgState.retrySrc,
      failed: true,
    });
  };

  return (
    <div
      className={cn(
        'portal-glass-scope relative flex min-h-[100dvh] w-full flex-col overflow-x-clip lg:grid lg:grid-cols-2',
        isRoyal ? 'portal-glass-canvas' : 'portal-glass-canvas-teal',
      )}
    >
      {/* Optional back navigation pill — only rendered when backHref is explicitly provided */}
      {backHref && (
        <div className="absolute left-4 top-4 z-30 sm:left-6 sm:top-6 lg:left-8 lg:top-7">
          <Link
            href={backHref}
            data-testid={backTestId}
            className={cn(
              'inline-flex items-center gap-1.5 rounded-full border px-3.5 py-1.5 text-[12px] font-semibold backdrop-blur-md transition-colors',
              isFormLeft
                ? 'border-white/25 bg-[#0B1B4D]/45 text-white hover:bg-[#0B1B4D]/65 lg:border-white/85 lg:bg-white/75 lg:text-[#172B4D] lg:shadow-xs lg:hover:bg-white'
                : 'border-white/30 bg-[#063647]/40 text-white hover:bg-[#063647]/60',
            )}
          >
            <ArrowLeft className="h-3.5 w-3.5" />
            {backLabel}
          </Link>
        </div>
      )}

      {/* Photography panel — curved top hero banner on mobile, sticky full-viewport 50% column on desktop */}
      <aside
        aria-label={imageAlt || `${badge} visual`}
        className={cn(
          'relative h-56 w-full shrink-0 overflow-hidden rounded-b-[2rem] sm:h-64 lg:sticky lg:top-0 lg:h-[100dvh] lg:rounded-none',
          isFormLeft ? 'lg:order-2' : 'lg:order-1',
          isRoyal ? 'bg-[#0F2157]' : 'bg-[#0A4D5E]',
        )}
      >
        {!currentImgState.failed && activeImageSrc && (
          <img
            src={activeImageSrc}
            alt={imageAlt}
            loading="eager"
            decoding="async"
            onError={handleImageError}
            className={cn(
              'absolute inset-0 h-full w-full object-cover select-none',
              imageClassName ?? 'object-center',
            )}
          />
        )}

        {/* Portal-specific atmospheric gradient overlay */}
        <div
          aria-hidden="true"
          className={cn(
            'pointer-events-none absolute inset-0',
            isRoyal
              ? 'bg-gradient-to-t from-[#0A1847]/92 via-[#172C83]/35 to-[#0B1B4D]/25 lg:from-[#0A1847]/90 lg:via-[#172C83]/22 lg:to-[#0B1B4D]/10'
              : 'bg-gradient-to-t from-[#063A4B]/82 via-[#0A7D8C]/24 to-[#063A4B]/20 lg:from-[#063A4B]/78 lg:via-[#0D8A99]/18 lg:to-[#087DE5]/12',
          )}
        />

        {/* Mobile compact hero accent */}
        {mobileHeroBadge && (
          <div className="absolute right-4 top-4 z-20 sm:right-6 sm:top-6 lg:hidden">
            {mobileHeroBadge}
          </div>
        )}

        {/* Desktop bottom highlight / preview strip */}
        {photoHighlight && (
          <div className="pointer-events-none relative z-10 hidden h-full flex-col justify-end p-8 lg:flex xl:p-12">
            <div className="pointer-events-auto">{photoHighlight}</div>
          </div>
        )}
      </aside>

      {/* Form panel — frosted glass card over soft ambient gradient */}
      <main
        className={cn(
          'relative z-20 -mt-10 flex flex-1 flex-col items-center px-4 pb-10 sm:px-6 lg:mt-0 lg:px-10 lg:pb-12 lg:pt-16 xl:px-14',
          isFormLeft ? 'lg:order-1' : 'lg:order-2',
        )}
      >
        <div
          className={cn(
            'portal-glass-panel rise w-full rounded-[24px] p-6 sm:p-8 lg:my-auto',
            cardClassName ?? 'max-w-[460px]',
            isRoyal ? 'border-white/90' : 'border-white/90',
          )}
        >
          {/* Brand + Portal Header */}
          <div className="mb-6 flex flex-col items-center text-center lg:items-start lg:text-left">
            {resolvedLogoHref ? (
              <Link
                href={resolvedLogoHref}
                data-testid={logoTestId}
                aria-label={
                  logoAriaLabel ??
                  (resolvedLogoHref === '/' ? 'DigiQ — Go to homepage' : 'DigiQ')
                }
                className={cn(
                  'group inline-flex rounded-2xl transition-all duration-200 hover:opacity-90 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-offset-2 focus-visible:ring-offset-white/80',
                  isRoyal
                    ? 'hover:drop-shadow-[0_6px_14px_rgba(49,92,235,0.18)] focus-visible:ring-[#315CEB]'
                    : 'hover:drop-shadow-[0_6px_14px_rgba(10,125,140,0.2)] focus-visible:ring-[#0A7D8C]',
                )}
              >
                <DigiQLogo imgClassName="h-28 sm:h-32 transition-transform duration-200 motion-safe:group-hover:scale-[1.02] motion-safe:group-active:scale-[0.99]" />
              </Link>
            ) : (
              <DigiQLogo imgClassName="h-28 sm:h-32" />
            )}
            <span
              className={cn(
                'mt-5 inline-flex items-center gap-1.5 rounded-full border px-3 py-1 text-[10.5px] font-bold uppercase tracking-[0.13em]',
                isRoyal
                  ? 'border-[#D4E2FA] bg-[#EDF4FF] text-[#172C83]'
                  : 'border-[#BCEBF0] bg-[#E6F8FA] text-[#0A6C7A]',
              )}
            >
              {badgeIcon}
              {badge}
            </span>
            <h1 className="mt-3 text-2xl font-extrabold tracking-tight text-[#172B4D] sm:text-[26px]">
              {title}
            </h1>
            <p className="mt-1.5 text-[13.5px] leading-relaxed text-[#5F6F86]">
              {subtitle}
            </p>
          </div>

          {children}

          {footer && (
            <div className="mt-6 border-t border-[#E6ECF7] pt-5 text-[13px] text-[#5F6F86]">
              {footer}
            </div>
          )}

          <p className="mt-6 text-center text-[11px] font-medium text-[#8C9AB0] lg:text-left">
            DigiQ Healthcare Operations Platform · Know. Plan. Arrive. Consult.
          </p>
        </div>
      </main>
    </div>
  );
}
