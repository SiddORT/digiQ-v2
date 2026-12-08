import { Link, useLocation } from 'wouter';
import { CalendarRange, ArrowRight, MonitorSmartphone } from 'lucide-react';
import { NAV } from '@/components/app-shell';
import { PageHeader } from '@/components/kit';

const BLURBS: Record<string, string> = {
  '/clinics': 'Onboard clinic branches, configure operating hours and departments.',
  '/doctors': 'Manage practitioner profiles, specialities and consultation slots.',
  '/patients': 'Search patient records, visit history and consent status.',
  '/appointments': 'Schedule, reschedule and reconcile appointments across clinics.',
  '/qr-management': 'Generate and rotate check-in QR codes for each counter.',
  '/queue-management': 'Monitor live token queues and wait-time thresholds.',
  '/notifications': 'Control system alerts delivered to staff and patients.',
  '/email-templates': 'Author branded transactional email templates.',
  '/sms-templates': 'Manage DLT-compliant SMS templates and variables.',
  '/communication-settings': 'Configure email, SMS and WhatsApp gateway providers.',
  '/reports-analytics': 'Throughput, wait-time and utilisation reporting across the network.',
};

export default function ModuleShellPage() {
  const [location] = useLocation();
  const item = NAV.find((n) => n.href === location);
  const Icon = item?.icon ?? CalendarRange;
  return (
    <div>
      <PageHeader eyebrow="Operations module" title={item?.label ?? 'Module'} description={BLURBS[location]} />
      <section className="glass-card rise relative overflow-hidden p-8 md:p-12" data-testid="panel-module-shell">
        <div className="pointer-events-none absolute -right-24 -top-24 h-72 w-72 rounded-full bg-gradient-to-br from-[#315CEB]/15 to-[#12BFD0]/15" />
        <div className="relative max-w-xl">
          <span className="grid h-14 w-14 place-items-center rounded-2xl bg-gradient-to-br from-[#172C83] to-[#315CEB] text-white"><Icon className="h-6 w-6" /></span>
          <div className="mt-6 inline-flex items-center gap-2 rounded-full bg-[#E3F8FA] px-3 py-1 text-[11px] font-bold uppercase tracking-[0.14em] text-[#0B8E9B]"><CalendarRange className="h-3.5 w-3.5" />Phase 2</div>
          <h2 className="mt-3 text-2xl font-extrabold tracking-tight text-[#172B4D]">Scheduled for the next development phase</h2>
          <p className="mt-2 text-[14px] leading-relaxed text-[#718096]">
            The {item?.label ?? 'module'} workspace is reserved in navigation so permissions and audit coverage are in place before it ships. Phase 1 delivers Super Admin authentication, session control and the security audit trail.
          </p>
          <div className="mt-6 flex flex-wrap gap-2">
            <Link href="/dashboard" className="inline-flex items-center gap-1.5 rounded-xl bg-[#172C83] px-4 py-2.5 text-[13px] font-semibold text-white hover:bg-[#10235D]" data-testid="link-module-dashboard">Back to dashboard<ArrowRight className="h-4 w-4" /></Link>
            <Link href="/sessions" className="inline-flex items-center gap-1.5 rounded-xl border border-[#DCE4F5] bg-white px-4 py-2.5 text-[13px] font-semibold text-[#172C83] hover:bg-[#F4F7FC]" data-testid="link-module-sessions"><MonitorSmartphone className="h-4 w-4" />Active sessions</Link>
          </div>
        </div>
      </section>
    </div>
  );
}
