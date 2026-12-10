import { useEffect, type ReactNode } from 'react';
import { Link } from 'wouter';
import { ArrowLeft, ArrowRight, FileText, ShieldCheck } from 'lucide-react';
import { DigiQLogo } from '@/components/brand-logo';

export interface LegalSectionItem {
  id: string;
  number: string;
  title: string;
}

interface LegalPageLayoutProps {
  pageTitle: string;
  documentKind: 'privacy' | 'terms';
  badge: string;
  heading: string;
  subtitle: string;
  lastUpdated: string;
  sections: LegalSectionItem[];
  children: ReactNode;
}

export function LegalPageLayout({
  pageTitle,
  documentKind,
  badge,
  heading,
  subtitle,
  lastUpdated,
  sections,
  children,
}: LegalPageLayoutProps) {
  useEffect(() => {
    const previousTitle = document.title;
    document.title = pageTitle;
    window.scrollTo({ top: 0, behavior: 'auto' });
    return () => {
      document.title = previousTitle;
    };
  }, [pageTitle]);

  return (
    <div className="min-h-screen bg-[#F7FAFF] text-[#172B4D] antialiased selection:bg-[#12BFD0]/25 selection:text-[#172C83]">
      {/* Top Navbar matching DigiQ Website */}
      <header className="sticky top-0 z-40 border-b border-white/75 bg-white/80 backdrop-blur-xl supports-[backdrop-filter]:bg-white/70">
        <div className="mx-auto flex max-w-[1320px] items-center justify-between gap-4 px-4 py-3 sm:px-6 lg:px-10">
          <Link href="/" className="flex shrink-0 items-center gap-2.5" data-testid="legal-link-home-logo">
            <DigiQLogo imgClassName="h-9 sm:h-10" />
          </Link>

          <nav className="hidden items-center gap-6 text-[13.5px] font-semibold text-[#3B4B6B] md:flex">
            <Link href="/" className="transition-colors hover:text-[#172C83]">
              Home
            </Link>
            <Link
              href="/privacy-policy"
              className={
                documentKind === 'privacy'
                  ? 'text-[#172C83] underline decoration-[#12BFD0] decoration-2 underline-offset-4'
                  : 'transition-colors hover:text-[#172C83]'
              }
            >
              Privacy Policy
            </Link>
            <Link
              href="/terms-and-conditions"
              className={
                documentKind === 'terms'
                  ? 'text-[#172C83] underline decoration-[#12BFD0] decoration-2 underline-offset-4'
                  : 'transition-colors hover:text-[#172C83]'
              }
            >
              Terms &amp; Conditions
            </Link>
          </nav>

          <div className="flex shrink-0 items-center gap-2.5">
            <Link
              href="/"
              className="inline-flex items-center gap-1.5 rounded-xl border border-[#D4E3FA] bg-white px-3.5 py-2 text-[12.5px] font-semibold text-[#172C83] transition-colors hover:bg-[#EEF5FF]"
            >
              <ArrowLeft className="h-3.5 w-3.5" />
              Back to DigiQ
            </Link>
            <Link
              href="/register-clinic"
              className="hidden items-center gap-1.5 rounded-xl bg-gradient-to-r from-[#172C83] via-[#315CEB] to-[#087DE5] px-4 py-2 text-[12.5px] font-semibold text-white shadow-[0_10px_22px_-10px_rgba(49,92,235,0.65)] transition-all hover:brightness-105 sm:inline-flex"
            >
              Register Clinic
              <ArrowRight className="h-3.5 w-3.5" />
            </Link>
          </div>
        </div>
      </header>

      {/* Hero Banner */}
      <section className="hero-daylight-sky relative overflow-hidden border-b border-[#DCE8FA] py-12 sm:py-16">
        <div
          aria-hidden="true"
          className="pointer-events-none absolute -left-24 top-0 h-64 w-[380px] rounded-full bg-white/55 blur-3xl"
        />
        <div
          aria-hidden="true"
          className="pointer-events-none absolute right-[-4%] top-8 h-64 w-[380px] rounded-full bg-[#BCEEF6]/45 blur-3xl"
        />
        <div className="relative mx-auto max-w-[1320px] px-4 sm:px-6 lg:px-10">
          <div className="max-w-3xl space-y-4">
            <div className="inline-flex items-center gap-2 rounded-full border border-[#BFE0F8] bg-white/85 px-3.5 py-1.5 text-[11.5px] font-bold uppercase tracking-[0.12em] text-[#172C83] shadow-xs backdrop-blur-sm">
              {documentKind === 'privacy' ? (
                <ShieldCheck className="h-3.5 w-3.5 text-[#087DE5]" />
              ) : (
                <FileText className="h-3.5 w-3.5 text-[#087DE5]" />
              )}
              {badge}
            </div>
            <h1 className="text-3xl font-extrabold tracking-tight text-[#10214B] sm:text-4xl">
              {heading}
            </h1>
            <p className="text-[15px] leading-relaxed text-[#425470] sm:text-base">
              {subtitle}
            </p>
            <div className="flex flex-wrap items-center gap-3 pt-1 text-xs font-semibold text-[#526584]">
              <span className="rounded-lg border border-[#D4E3FA] bg-white/85 px-3 py-1.5">
                Last Updated: {lastUpdated}
              </span>
              <span className="rounded-lg border border-[#BEEAF0] bg-[#ECFAFC] px-3 py-1.5 text-[#0A6E7B]">
                GDPR &amp; India DPDP Act, 2023 Aligned
              </span>
            </div>
          </div>
        </div>
      </section>

      {/* Main Content + Sticky Section Navigation */}
      <main className="mx-auto max-w-[1320px] px-4 py-10 sm:px-6 lg:px-10 lg:py-14">
        <div className="grid grid-cols-1 gap-8 lg:grid-cols-12 lg:items-start">
          {/* Desktop Sticky Table of Contents */}
          <aside className="lg:sticky lg:top-24 lg:col-span-3">
            <div className="rounded-2xl border border-[#DCE6F7] bg-white p-5 shadow-xs">
              <div className="mb-3 text-[11px] font-bold uppercase tracking-[0.12em] text-[#5F6F86]">
                Contents
              </div>
              <nav className="space-y-1">
                {sections.map((sec) => (
                  <a
                    key={sec.id}
                    href={`#${sec.id}`}
                    className="flex items-start gap-2 rounded-lg px-2.5 py-1.5 text-[12.5px] font-medium text-[#4A5975] transition-colors hover:bg-[#F0F6FF] hover:text-[#172C83]"
                  >
                    <span className="w-5 shrink-0 font-mono text-[11px] font-bold text-[#087DE5]">
                      {sec.number}
                    </span>
                    <span className="leading-snug">{sec.title}</span>
                  </a>
                ))}
              </nav>

              <div className="mt-5 border-t border-[#E6EEF9] pt-4">
                <div className="text-[11px] font-bold uppercase tracking-[0.12em] text-[#5F6F86]">
                  Related Document
                </div>
                {documentKind === 'privacy' ? (
                  <Link
                    href="/terms-and-conditions"
                    className="mt-2 inline-flex items-center gap-1.5 text-xs font-semibold text-[#172C83] hover:text-[#087DE5] hover:underline"
                  >
                    Read Terms &amp; Conditions
                    <ArrowRight className="h-3.5 w-3.5" />
                  </Link>
                ) : (
                  <Link
                    href="/privacy-policy"
                    className="mt-2 inline-flex items-center gap-1.5 text-xs font-semibold text-[#172C83] hover:text-[#087DE5] hover:underline"
                  >
                    Read Privacy Policy
                    <ArrowRight className="h-3.5 w-3.5" />
                  </Link>
                )}
              </div>
            </div>
          </aside>

          {/* Document Body */}
          <article className="space-y-8 rounded-3xl border border-[#DCE6F7] bg-white p-6 shadow-xs sm:p-9 lg:col-span-9 lg:p-11">
            {children}
          </article>
        </div>
      </main>

      {/* Footer matching DigiQ Website */}
      <footer className="border-t border-[#DCE6F7] bg-white/85">
        <div className="mx-auto flex max-w-[1320px] flex-col items-center justify-between gap-6 px-4 py-8 sm:px-6 md:flex-row lg:px-10">
          <div className="flex flex-col items-center gap-2 md:items-start">
            <DigiQLogo imgClassName="h-8" />
            <p className="text-xs font-medium text-[#64748B]">
              DigiQ Healthcare Operations Platform · Know. Plan. Arrive. Consult.
            </p>
          </div>
          <div className="flex flex-wrap items-center justify-center gap-5 text-xs font-semibold text-[#4A5975]">
            <Link href="/" className="hover:text-[#172C83]">Home</Link>
            <Link href="/register-clinic" className="hover:text-[#172C83]">Register Clinic</Link>
            <Link href="/guest-booking" className="hover:text-[#172C83]">Guest Booking</Link>
            <Link href="/privacy-policy" className="hover:text-[#172C83]">Privacy Policy</Link>
            <Link href="/terms-and-conditions" className="hover:text-[#172C83]">Terms &amp; Conditions</Link>
          </div>
        </div>
      </footer>
    </div>
  );
}
