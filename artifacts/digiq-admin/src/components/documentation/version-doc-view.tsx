import { useMemo, useState } from 'react';
import {
  CheckCircle2,
  Cpu,
  Download,
  FileText,
  Globe,
  Layers,
  Loader2,
  Printer,
  Search,
  ShieldCheck,
  X,
} from 'lucide-react';
import {
  VERSION_1_METADATA,
  VERSION_1_MODULES,
  VERSION_CATEGORIES,
  type VersionCategoryKey,
} from '@/data/documentation-content';
import { EmptyState, Panel, StatusPill } from '@/components/kit';
import { Button } from '@/components/ui/button';
import { Input } from '@/components/ui/input';
import { useToast } from '@/hooks/use-toast';
import { exportVersionDocPdf } from '@/lib/documentation-pdf';
import { cn } from '@/lib/utils';

export function VersionDocView() {
  const { toast } = useToast();
  const [category, setCategory] = useState<VersionCategoryKey | 'all'>('all');
  const [search, setSearch] = useState('');
  const [exportingPdf, setExportingPdf] = useState(false);

  const filteredModules = useMemo(() => {
    const q = search.trim().toLowerCase();
    return VERSION_1_MODULES.filter((mod) => {
      if (category !== 'all' && mod.category !== category) return false;
      if (!q) return true;
      const text = [
        mod.title,
        mod.summary,
        ...mod.capabilities,
        ...(mod.routes ?? []),
      ]
        .join(' ')
        .toLowerCase();
      return text.includes(q);
    });
  }, [category, search]);

  const totalCapabilities = useMemo(
    () => VERSION_1_MODULES.reduce((acc, m) => acc + m.capabilities.length, 0),
    [],
  );

  const handleDownloadPdf = async () => {
    if (exportingPdf || filteredModules.length === 0) return;
    setExportingPdf(true);
    try {
      const parts: string[] = [];
      if (category !== 'all') {
        const cat = VERSION_CATEGORIES.find((c) => c.key === category);
        if (cat) parts.push(cat.label);
      }
      if (search.trim()) parts.push(`"${search.trim()}"`);
      const filename = await exportVersionDocPdf({
        modules: filteredModules,
        filterLabel: parts.length > 0 ? parts.join(' · ') : undefined,
      });
      toast({
        title: 'Version 1.0 PDF downloaded',
        description: `Saved ${filename}.`,
      });
    } catch (err) {
      toast({
        title: 'PDF export failed',
        description: err instanceof Error ? err.message : 'Could not generate Version 1.0 PDF.',
        variant: 'destructive',
      });
    } finally {
      setExportingPdf(false);
    }
  };

  return (
    <div className="space-y-6" data-testid="view-version-1">
      {/* Release Header Card */}
      <section className="relative overflow-hidden rounded-2xl border border-[#C6DAF7] bg-gradient-to-br from-[#172C83] via-[#1C3B9E] to-[#087DE5] p-6 text-white shadow-lg print:border print:border-slate-300 print:bg-white print:text-slate-900 print:shadow-none">
        <div className="flex flex-col gap-4 md:flex-row md:items-start md:justify-between">
          <div>
            <div className="inline-flex items-center gap-2 rounded-full bg-white/15 px-3 py-1 text-[11px] font-bold uppercase tracking-[0.14em] text-cyan-200 print:border print:border-slate-300 print:bg-slate-100 print:text-slate-700">
              <FileText className="h-3.5 w-3.5" />
              Release Specification · {VERSION_1_METADATA.version}
            </div>
            <h2 className="mt-3 text-2xl font-extrabold tracking-tight">
              {VERSION_1_METADATA.productName}
            </h2>
            <p className="mt-1.5 max-w-2xl text-sm text-blue-100 print:text-slate-600">
              Complete Version 1.0 feature inventory and architectural baseline covering every portal,
              communication channel, reporting suite, and security control currently implemented.
            </p>
          </div>
          <div className="flex shrink-0 flex-wrap items-center gap-2 print:hidden">
            <Button
              type="button"
              size="sm"
              disabled={exportingPdf || filteredModules.length === 0}
              onClick={handleDownloadPdf}
              className="rounded-xl bg-white text-[#172C83] shadow-sm hover:bg-blue-50"
              data-testid="button-download-version-pdf"
            >
              {exportingPdf ? (
                <Loader2 className="mr-1.5 h-3.5 w-3.5 animate-spin" />
              ) : (
                <Download className="mr-1.5 h-3.5 w-3.5" />
              )}
              {exportingPdf ? 'Generating PDF…' : 'Download PDF'}
            </Button>
            <Button
              type="button"
              variant="secondary"
              size="sm"
              onClick={() => window.print()}
              className="rounded-xl bg-white/15 text-white hover:bg-white/25"
              data-testid="button-print-version-doc"
            >
              <Printer className="mr-1.5 h-3.5 w-3.5" />
              Print Spec
            </Button>
          </div>
        </div>

        <div className="mt-6 grid grid-cols-1 gap-3 sm:grid-cols-2 lg:grid-cols-4">
          <div className="rounded-xl border border-white/15 bg-white/10 px-4 py-3 backdrop-blur-sm print:border-slate-200 print:bg-slate-50">
            <div className="flex items-center gap-1.5 text-[10px] font-bold uppercase tracking-wider text-blue-200 print:text-slate-500">
              <Layers className="h-3.5 w-3.5" />
              Release Version
            </div>
            <div className="mt-1 font-mono text-base font-bold">{VERSION_1_METADATA.version}</div>
            <div className="text-[11px] text-blue-100/90 print:text-slate-600">{VERSION_1_METADATA.releaseStatus}</div>
          </div>

          <div className="rounded-xl border border-white/15 bg-white/10 px-4 py-3 backdrop-blur-sm print:border-slate-200 print:bg-slate-50">
            <div className="flex items-center gap-1.5 text-[10px] font-bold uppercase tracking-wider text-blue-200 print:text-slate-500">
              <Cpu className="h-3.5 w-3.5" />
              Platform Stack
            </div>
            <div className="mt-1 text-xs font-semibold leading-snug">{VERSION_1_METADATA.architecture}</div>
          </div>

          <div className="rounded-xl border border-white/15 bg-white/10 px-4 py-3 backdrop-blur-sm print:border-slate-200 print:bg-slate-50">
            <div className="flex items-center gap-1.5 text-[10px] font-bold uppercase tracking-wider text-blue-200 print:text-slate-500">
              <Globe className="h-3.5 w-3.5" />
              Portals & Surfaces
            </div>
            <div className="mt-1 text-xs font-semibold">{VERSION_1_METADATA.portalsCount}</div>
            <div className="mt-0.5 text-[11px] text-blue-100/90 print:text-slate-600">{VERSION_1_METADATA.timezone}</div>
          </div>

          <div className="rounded-xl border border-white/15 bg-white/10 px-4 py-3 backdrop-blur-sm print:border-slate-200 print:bg-slate-50">
            <div className="flex items-center gap-1.5 text-[10px] font-bold uppercase tracking-wider text-blue-200 print:text-slate-500">
              <ShieldCheck className="h-3.5 w-3.5" />
              Feature Inventory
            </div>
            <div className="mt-1 font-mono text-base font-bold">
              {VERSION_1_MODULES.length} modules · {totalCapabilities} capabilities
            </div>
            <div className="text-[11px] text-blue-100/90 print:text-slate-600">{VERSION_1_METADATA.apiVersion}</div>
          </div>
        </div>
      </section>

      {/* Filter & Search bar */}
      <Panel className="print:hidden" bodyClass="p-4 sm:p-5">
        <div className="flex flex-col gap-3 lg:flex-row lg:items-center lg:justify-between">
          <div className="relative flex-1 max-w-md">
            <Search className="pointer-events-none absolute left-3 top-1/2 h-4 w-4 -translate-y-1/2 text-[#718096]" />
            <Input
              value={search}
              onChange={(e) => setSearch(e.target.value)}
              placeholder="Filter v1.0 modules, capabilities, or routes…"
              className="h-10 rounded-xl border-[#DCE6F7] bg-white pl-9 pr-9 text-sm"
              data-testid="input-version-search"
            />
            {search && (
              <button
                type="button"
                onClick={() => setSearch('')}
                aria-label="Clear filter"
                className="absolute right-2.5 top-1/2 -translate-y-1/2 rounded-md p-1 text-[#718096] hover:bg-slate-100 hover:text-[#172B4D]"
              >
                <X className="h-3.5 w-3.5" />
              </button>
            )}
          </div>
          <span className="text-xs font-medium text-[#718096]" data-testid="text-version-count">
            Showing {filteredModules.length} of {VERSION_1_MODULES.length} modules
          </span>
        </div>

        <div className="mt-3.5 flex flex-wrap gap-1.5">
          <button
            type="button"
            onClick={() => setCategory('all')}
            data-testid="filter-version-cat-all"
            className={cn(
              'rounded-xl px-3 py-1.5 text-xs font-semibold transition-colors',
              category === 'all'
                ? 'bg-[#172C83] text-white shadow-sm'
                : 'border border-[#DCE6F7] bg-white text-[#455E87] hover:bg-[#F4F8FF] hover:text-[#172C83]',
            )}
          >
            All Modules ({VERSION_1_MODULES.length})
          </button>
          {VERSION_CATEGORIES.map((cat) => {
            const count = VERSION_1_MODULES.filter((m) => m.category === cat.key).length;
            const active = category === cat.key;
            return (
              <button
                key={cat.key}
                type="button"
                onClick={() => setCategory(cat.key)}
                data-testid={`filter-version-cat-${cat.key}`}
                className={cn(
                  'rounded-xl px-3 py-1.5 text-xs font-semibold transition-colors',
                  active
                    ? 'bg-[#172C83] text-white shadow-sm'
                    : 'border border-[#DCE6F7] bg-white text-[#455E87] hover:bg-[#F4F8FF] hover:text-[#172C83]',
                )}
              >
                {cat.label} ({count})
              </button>
            );
          })}
        </div>
      </Panel>

      {/* Module Inventory Grid */}
      {filteredModules.length === 0 ? (
        <Panel>
          <EmptyState
            icon={<FileText className="h-5 w-5" />}
            title="No matching Version 1.0 modules"
            description="Adjust your keyword or category filter to view the full release inventory."
            action={
              <Button
                type="button"
                variant="outline"
                size="sm"
                onClick={() => {
                  setSearch('');
                  setCategory('all');
                }}
              >
                Show all modules
              </Button>
            }
          />
        </Panel>
      ) : (
        <div className="grid grid-cols-1 gap-5 lg:grid-cols-2">
          {filteredModules.map((mod) => {
            const catLabel =
              VERSION_CATEGORIES.find((c) => c.key === mod.category)?.label ?? mod.category;
            return (
              <article
                key={mod.id}
                className="glass-card flex flex-col overflow-hidden print:break-inside-avoid print:border print:border-slate-200 print:shadow-none"
              >
                <header className="flex items-start justify-between gap-3 border-b border-[#E6ECF7] px-5 py-4">
                  <div className="min-w-0">
                    <div className="mb-1 text-[10px] font-bold uppercase tracking-[0.14em] text-[#087DE5]">
                      {catLabel}
                    </div>
                    <h3 className="text-[15px] font-bold text-[#172B4D]">{mod.title}</h3>
                    <p className="mt-0.5 text-xs text-[#718096]">{mod.summary}</p>
                  </div>
                  <StatusPill tone="success" dot>
                    v1.0
                  </StatusPill>
                </header>

                <div className="flex flex-1 flex-col justify-between gap-4 p-5">
                  <ul className="space-y-2">
                    {mod.capabilities.map((cap) => (
                      <li key={cap} className="flex items-start gap-2 text-[13px] text-[#2E4268]">
                        <CheckCircle2 className="mt-0.5 h-4 w-4 shrink-0 text-emerald-600" />
                        <span>{cap}</span>
                      </li>
                    ))}
                  </ul>

                  {mod.routes && mod.routes.length > 0 && (
                    <div className="flex flex-wrap items-center gap-1.5 border-t border-[#EDF2FA] pt-3">
                      <span className="text-[10px] font-bold uppercase tracking-wider text-[#718096]">
                        Routes:
                      </span>
                      {mod.routes.map((route) => (
                        <code
                          key={route}
                          className="rounded-md border border-[#DCE6F7] bg-[#F4F8FF] px-2 py-0.5 font-mono text-[11px] text-[#172C83]"
                        >
                          {route}
                        </code>
                      ))}
                    </div>
                  )}
                </div>
              </article>
            );
          })}
        </div>
      )}
    </div>
  );
}
