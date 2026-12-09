import { useMemo, useState } from 'react';
import { ArrowDown, ArrowUp, ArrowUpDown, Download, Loader2 } from 'lucide-react';
import { Button } from '@/components/ui/button';
import { useToast } from '@/hooks/use-toast';
import { downloadReportCsv, type ReportFilterParams, type ReportTabKey } from '@/lib/reports-api';
import { errorMessage, isUnauthorized, triggerUnauthorized } from '@/lib/auth';
import { cn } from '@/lib/utils';

export type SortDir = 'asc' | 'desc';

export function useSortableRows<T, K extends keyof T>(
  rows: T[],
  defaultKey: K,
  defaultDir: SortDir = 'desc',
) {
  const [sortKey, setSortKey] = useState<K>(defaultKey);
  const [sortDir, setSortDir] = useState<SortDir>(defaultDir);

  const toggleSort = (key: K) => {
    if (sortKey === key) {
      setSortDir((prev) => (prev === 'asc' ? 'desc' : 'asc'));
    } else {
      setSortKey(key);
      setSortDir('desc');
    }
  };

  const sorted = useMemo(() => {
    const copy = [...rows];
    copy.sort((a, b) => {
      const av = a[sortKey];
      const bv = b[sortKey];
      if (av === bv) return 0;
      if (av === null || av === undefined) return 1;
      if (bv === null || bv === undefined) return -1;
      let cmp = 0;
      if (typeof av === 'number' && typeof bv === 'number') {
        cmp = av - bv;
      } else {
        cmp = String(av).localeCompare(String(bv), undefined, { sensitivity: 'base', numeric: true });
      }
      return sortDir === 'asc' ? cmp : -cmp;
    });
    return copy;
  }, [rows, sortKey, sortDir]);

  return { sorted, sortKey, sortDir, toggleSort };
}

export function SortableTh<K extends string>({
  label,
  colKey,
  activeKey,
  dir,
  onSort,
  align = 'left',
}: {
  label: string;
  colKey: K;
  activeKey: K;
  dir: SortDir;
  onSort: (k: K) => void;
  align?: 'left' | 'right';
}) {
  const isActive = activeKey === colKey;
  return (
    <th
      className={cn(
        'whitespace-nowrap px-4 py-3 text-[11px] font-bold uppercase tracking-wider text-[#5A6B89]',
        align === 'right' ? 'text-right' : 'text-left',
      )}
    >
      <button
        type="button"
        onClick={() => onSort(colKey)}
        className={cn(
          'inline-flex items-center gap-1 transition-colors hover:text-[#172C83]',
          align === 'right' && 'flex-row-reverse',
          isActive && 'text-[#172C83]',
        )}
      >
        <span>{label}</span>
        {isActive ? (
          dir === 'asc' ? (
            <ArrowUp className="h-3 w-3 text-[#315CEB]" />
          ) : (
            <ArrowDown className="h-3 w-3 text-[#315CEB]" />
          )
        ) : (
          <ArrowUpDown className="h-3 w-3 opacity-40" />
        )}
      </button>
    </th>
  );
}

export function CsvExportButton({
  report,
  params,
  table,
  canDownload,
  label = 'Export CSV',
  testId,
  disabled,
}: {
  report: ReportTabKey;
  params: ReportFilterParams;
  table?: string;
  canDownload: boolean;
  label?: string;
  testId: string;
  disabled?: boolean;
}) {
  const { toast } = useToast();
  const [exporting, setExporting] = useState(false);

  if (!canDownload) return null;

  const handleExport = async () => {
    setExporting(true);
    try {
      const filename = await downloadReportCsv(report, params, table);
      toast({
        title: 'CSV exported',
        description: `Downloaded ${filename}`,
      });
    } catch (e: unknown) {
      if (isUnauthorized(e)) {
        triggerUnauthorized();
        return;
      }
      toast({
        title: 'Export failed',
        description: errorMessage(e, 'Could not download CSV report.'),
        variant: 'destructive',
      });
    } finally {
      setExporting(false);
    }
  };

  return (
    <Button
      type="button"
      size="sm"
      variant="outline"
      onClick={handleExport}
      disabled={exporting || disabled}
      className="h-8 rounded-lg border-[#D5E1F5] bg-white px-3 text-xs font-semibold text-[#172C83] hover:bg-[#F1F6FF]"
      data-testid={testId}
    >
      {exporting ? (
        <Loader2 className="mr-1.5 h-3.5 w-3.5 animate-spin" />
      ) : (
        <Download className="mr-1.5 h-3.5 w-3.5" />
      )}
      {exporting ? 'Exporting…' : label}
    </Button>
  );
}

export function fmtMinutes(val: number | null | undefined): string {
  if (val === null || val === undefined) return '—';
  return `${val.toFixed(1)} min`;
}

export function fmtPct(val: number | null | undefined): string {
  if (val === null || val === undefined) return '—';
  return `${val.toFixed(1)}%`;
}

export const CHART_TOOLTIP_STYLE = {
  backgroundColor: '#FFFFFF',
  border: '1px solid #DCE6F7',
  borderRadius: '12px',
  boxShadow: '0 10px 30px -10px rgba(23,44,131,0.18)',
  fontSize: '12px',
  color: '#172B4D',
};

export const PALETTE = {
  navy: '#172C83',
  royal: '#315CEB',
  azure: '#087DE5',
  teal: '#12BFD0',
  emerald: '#10B981',
  amber: '#F59E0B',
  rose: '#E11D48',
  slate: '#64748B',
  violet: '#7C3AED',
};
