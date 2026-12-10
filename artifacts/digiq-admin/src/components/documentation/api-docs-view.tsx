import { useMemo, useState } from 'react';
import { useQuery } from '@tanstack/react-query';
import {
  AlertTriangle,
  Check,
  ChevronDown,
  ChevronRight,
  Code2,
  Copy,
  Download,
  KeyRound,
  Lock,
  Search,
  Server,
  Shield,
  X,
} from 'lucide-react';
import { adminFetchJson, errorMessage } from '@/lib/auth';
import { EmptyState, ErrorState, Panel, StatCard, StatusPill, th, td } from '@/components/kit';
import { Button } from '@/components/ui/button';
import { Input } from '@/components/ui/input';
import { Skeleton } from '@/components/ui/skeleton';
import { useToast } from '@/hooks/use-toast';
import { cn } from '@/lib/utils';

interface PortalAuthMeta {
  portal: string;
  sessionCookie: string;
  csrfCookie: string;
  csrfHeader: string;
  loginMechanism: string;
  sessionPolicy: string;
}

interface ErrorCodeMeta {
  status: number;
  code: string;
  meaning: string;
}

interface OpenApiSchemaObject {
  type?: string | string[];
  format?: string;
  description?: string;
  enum?: unknown[];
  default?: unknown;
  required?: string[];
  properties?: Record<string, OpenApiSchemaObject>;
  items?: OpenApiSchemaObject;
  anyOf?: OpenApiSchemaObject[];
  oneOf?: OpenApiSchemaObject[];
  allOf?: OpenApiSchemaObject[];
  $ref?: string;
  title?: string;
}

interface OpenApiParameter {
  name: string;
  in: string;
  required?: boolean;
  description?: string;
  schema?: OpenApiSchemaObject;
}

interface OpenApiMediaType {
  schema?: OpenApiSchemaObject;
}

interface OpenApiOperation {
  summary?: string;
  description?: string;
  operationId?: string;
  tags?: string[];
  parameters?: OpenApiParameter[];
  requestBody?: {
    required?: boolean;
    description?: string;
    content?: Record<string, OpenApiMediaType>;
  };
  responses?: Record<
    string,
    {
      description?: string;
      content?: Record<string, OpenApiMediaType>;
    }
  >;
}

interface OpenApiSpec {
  openapi: string;
  info?: { title?: string; version?: string };
  paths: Record<string, Record<string, OpenApiOperation>>;
  components?: {
    schemas?: Record<string, OpenApiSchemaObject>;
  };
}

interface AdminOpenApiDocResponse {
  generatedAt: string;
  metadata: {
    title: string;
    version: string;
    environment: string;
    baseUrl: string;
    publicDocsEnabled: boolean;
    authentication: PortalAuthMeta[];
    csrf: {
      headerName: string;
      protectedMethods: string[];
      safeMethods: string[];
      description: string;
    };
    errorFormat: {
      schema: Record<string, string>;
      commonCodes: ErrorCodeMeta[];
    };
    rateLimiting: {
      loginPerMinute: number;
      maxFailedAttempts: number;
      lockoutDurationMinutes: number;
    };
  };
  summary: {
    totalPaths: number;
    totalOperations: number;
    tagCounts: Record<string, number>;
    methodCounts: Record<string, number>;
  };
  openapi: OpenApiSpec;
}

interface EndpointEntry {
  id: string;
  method: string;
  path: string;
  tag: string;
  tags: string[];
  summary: string;
  description?: string;
  operationId?: string;
  parameters: OpenApiParameter[];
  requestBody?: OpenApiOperation['requestBody'];
  responses: NonNullable<OpenApiOperation['responses']>;
}

const HTTP_METHOD_STYLES: Record<string, string> = {
  GET: 'bg-emerald-50 text-emerald-700 ring-emerald-600/20',
  POST: 'bg-[#EAF0FE] text-[#315CEB] ring-[#315CEB]/20',
  PUT: 'bg-amber-50 text-amber-700 ring-amber-600/20',
  PATCH: 'bg-violet-50 text-violet-700 ring-violet-600/20',
  DELETE: 'bg-rose-50 text-rose-700 ring-rose-600/20',
};

const METHOD_FILTERS = ['ALL', 'GET', 'POST', 'PUT', 'PATCH', 'DELETE'] as const;

function resolveSchemaRef(
  schema: OpenApiSchemaObject | undefined,
  schemas: Record<string, OpenApiSchemaObject>,
  depth = 0,
): OpenApiSchemaObject | undefined {
  if (!schema || depth > 5) return schema;
  if (schema.$ref) {
    const refName = schema.$ref.split('/').pop() ?? '';
    const target = schemas[refName];
    if (target) {
      return resolveSchemaRef(target, schemas, depth + 1);
    }
  }
  return schema;
}

function formatSchemaType(
  schema: OpenApiSchemaObject | undefined,
  schemas: Record<string, OpenApiSchemaObject>,
): string {
  if (!schema) return 'any';
  if (schema.$ref) {
    return schema.$ref.split('/').pop() ?? 'object';
  }
  if (schema.anyOf && schema.anyOf.length > 0) {
    return schema.anyOf.map((s) => formatSchemaType(s, schemas)).join(' | ');
  }
  if (schema.oneOf && schema.oneOf.length > 0) {
    return schema.oneOf.map((s) => formatSchemaType(s, schemas)).join(' | ');
  }
  if (schema.type === 'array') {
    return `${formatSchemaType(schema.items, schemas)}[]`;
  }
  if (Array.isArray(schema.type)) {
    return schema.type.join(' | ');
  }
  const base = schema.type ?? (schema.properties ? 'object' : 'any');
  return schema.format ? `${base} (${schema.format})` : base;
}

function SchemaViewer({
  schema,
  schemas,
  label,
}: {
  schema: OpenApiSchemaObject | undefined;
  schemas: Record<string, OpenApiSchemaObject>;
  label?: string;
}) {
  const [showRaw, setShowRaw] = useState(false);
  const resolved = resolveSchemaRef(schema, schemas);
  if (!resolved) {
    return <div className="text-xs text-[#718096]">No schema body defined.</div>;
  }

  const refName = schema?.$ref?.split('/').pop();
  const properties = resolved.properties ? Object.entries(resolved.properties) : [];
  const requiredSet = new Set(resolved.required ?? []);

  return (
    <div className="space-y-2">
      <div className="flex flex-wrap items-center justify-between gap-2">
        <div className="flex items-center gap-2 text-xs">
          {label && <span className="font-semibold text-[#172B4D]">{label}</span>}
          <code className="rounded bg-[#EAF0FE] px-1.5 py-0.5 font-mono text-[11px] font-semibold text-[#172C83]">
            {refName ?? formatSchemaType(resolved, schemas)}
          </code>
        </div>
        <button
          type="button"
          onClick={() => setShowRaw((v) => !v)}
          className="text-[11px] font-semibold text-[#315CEB] hover:text-[#172C83]"
        >
          {showRaw ? 'Hide JSON schema' : 'View JSON schema'}
        </button>
      </div>

      {properties.length > 0 && !showRaw && (
        <div className="overflow-x-auto rounded-xl border border-[#E6ECF7] bg-white">
          <table className="w-full text-left">
            <thead className="border-b border-[#E6ECF7] bg-[#F8FAFE]">
              <tr>
                <th className="px-3 py-2 text-[10px] font-bold uppercase tracking-wider text-[#718096]">Field</th>
                <th className="px-3 py-2 text-[10px] font-bold uppercase tracking-wider text-[#718096]">Type</th>
                <th className="px-3 py-2 text-[10px] font-bold uppercase tracking-wider text-[#718096]">Required</th>
                <th className="px-3 py-2 text-[10px] font-bold uppercase tracking-wider text-[#718096]">Notes</th>
              </tr>
            </thead>
            <tbody className="divide-y divide-[#EDF2FA] text-xs">
              {properties.map(([propName, propSchema]) => (
                <tr key={propName}>
                  <td className="px-3 py-2 font-mono font-semibold text-[#172B4D]">{propName}</td>
                  <td className="px-3 py-2 font-mono text-[11px] text-[#315CEB]">
                    {formatSchemaType(propSchema, schemas)}
                  </td>
                  <td className="px-3 py-2">
                    {requiredSet.has(propName) ? (
                      <span className="rounded bg-rose-50 px-1.5 py-0.5 text-[10px] font-semibold text-rose-700">
                        required
                      </span>
                    ) : (
                      <span className="text-[11px] text-[#718096]">optional</span>
                    )}
                  </td>
                  <td className="px-3 py-2 text-[#4A5568]">
                    {propSchema.description ?? (propSchema.enum ? `Enum: ${propSchema.enum.join(', ')}` : '—')}
                  </td>
                </tr>
              ))}
            </tbody>
          </table>
        </div>
      )}

      {(showRaw || properties.length === 0) && (
        <pre className="max-h-64 overflow-auto rounded-xl border border-[#DCE6F7] bg-[#0F1E46] p-3 font-mono text-[11px] leading-relaxed text-blue-100">
          {JSON.stringify(resolved, null, 2)}
        </pre>
      )}
    </div>
  );
}

export function ApiDocsView() {
  const { toast } = useToast();
  const [search, setSearch] = useState('');
  const [methodFilter, setMethodFilter] = useState<(typeof METHOD_FILTERS)[number]>('ALL');
  const [selectedTag, setSelectedTag] = useState<string>('ALL');
  const [expandedIds, setExpandedIds] = useState<Record<string, boolean>>({});
  const [showConventions, setShowConventions] = useState(true);
  const [copiedSpec, setCopiedSpec] = useState(false);
  const [copiedPathId, setCopiedPathId] = useState<string | null>(null);

  const apiUrl = `${import.meta.env.BASE_URL}api/admin/documentation/openapi`;
  const { data, isLoading, isError, error, refetch } = useQuery<AdminOpenApiDocResponse>({
    queryKey: ['admin-documentation-openapi'],
    queryFn: () =>
      adminFetchJson<AdminOpenApiDocResponse>(
        apiUrl,
        { method: 'GET' },
        'Could not load live API documentation schema.',
      ),
    staleTime: 60_000,
  });

  const allEndpoints = useMemo<EndpointEntry[]>(() => {
    if (!data?.openapi?.paths) return [];
    const list: EndpointEntry[] = [];
    for (const [path, pathItem] of Object.entries(data.openapi.paths)) {
      if (!pathItem || typeof pathItem !== 'object') continue;
      for (const methodKey of ['get', 'post', 'put', 'patch', 'delete']) {
        const op = pathItem[methodKey];
        if (!op) continue;
        const tags = op.tags && op.tags.length > 0 ? op.tags : ['general'];
        const method = methodKey.toUpperCase();
        list.push({
          id: `${method}:${path}`,
          method,
          path,
          tag: tags[0],
          tags,
          summary: op.summary || op.operationId || `${method} ${path}`,
          description: op.description,
          operationId: op.operationId,
          parameters: op.parameters ?? [],
          requestBody: op.requestBody,
          responses: op.responses ?? {},
        });
      }
    }
    return list.sort((a, b) => a.tag.localeCompare(b.tag) || a.path.localeCompare(b.path));
  }, [data]);

  const filteredEndpoints = useMemo(() => {
    const q = search.trim().toLowerCase();
    return allEndpoints.filter((ep) => {
      if (methodFilter !== 'ALL' && ep.method !== methodFilter) return false;
      if (selectedTag !== 'ALL' && !ep.tags.includes(selectedTag)) return false;
      if (!q) return true;
      const hay = `${ep.method} ${ep.path} ${ep.summary} ${ep.description ?? ''} ${ep.operationId ?? ''} ${ep.tags.join(' ')}`.toLowerCase();
      return hay.includes(q);
    });
  }, [allEndpoints, search, methodFilter, selectedTag]);

  const groupedEndpoints = useMemo(() => {
    const map = new Map<string, EndpointEntry[]>();
    for (const ep of filteredEndpoints) {
      const arr = map.get(ep.tag) ?? [];
      arr.push(ep);
      map.set(ep.tag, arr);
    }
    return Array.from(map.entries()).sort((a, b) => a[0].localeCompare(b[0]));
  }, [filteredEndpoints]);

  const schemas = data?.openapi?.components?.schemas ?? {};

  const toggleExpand = (id: string) =>
    setExpandedIds((prev) => ({ ...prev, [id]: !prev[id] }));

  const handleCopySpec = async () => {
    if (!data?.openapi) return;
    try {
      await navigator.clipboard.writeText(JSON.stringify(data.openapi, null, 2));
      setCopiedSpec(true);
      toast({ title: 'OpenAPI JSON copied', description: 'Live OpenAPI specification copied to clipboard.' });
      setTimeout(() => setCopiedSpec(false), 2000);
    } catch {
      toast({ title: 'Copy failed', description: 'Clipboard access was blocked by the browser.', variant: 'destructive' });
    }
  };

  const handleDownloadSpec = () => {
    if (!data?.openapi) return;
    const blob = new Blob([JSON.stringify(data.openapi, null, 2)], { type: 'application/json' });
    const url = URL.createObjectURL(blob);
    const a = document.createElement('a');
    a.href = url;
    a.download = `digiq-openapi-v${data.metadata.version}.json`;
    document.body.appendChild(a);
    a.click();
    a.remove();
    URL.revokeObjectURL(url);
    toast({ title: 'Specification downloaded', description: `Saved digiq-openapi-v${data.metadata.version}.json` });
  };

  const handleCopyPath = async (id: string, method: string, path: string) => {
    try {
      await navigator.clipboard.writeText(`${method} ${path}`);
      setCopiedPathId(id);
      setTimeout(() => setCopiedPathId(null), 1500);
    } catch {
      /* ignore */
    }
  };

  if (isLoading) {
    return (
      <div className="space-y-4" data-testid="state-api-docs-loading">
        <div className="grid grid-cols-1 gap-4 sm:grid-cols-2 lg:grid-cols-4">
          {Array.from({ length: 4 }).map((_, i) => (
            <Skeleton key={i} className="h-28 rounded-2xl" />
          ))}
        </div>
        <Skeleton className="h-64 rounded-2xl" />
        <Skeleton className="h-80 rounded-2xl" />
      </div>
    );
  }

  if (isError || !data) {
    return (
      <Panel>
        <ErrorState
          message={errorMessage(error, 'Failed to load live OpenAPI documentation.')}
          onRetry={() => refetch()}
        />
      </Panel>
    );
  }

  const tagEntries = Object.entries(data.summary.tagCounts);

  return (
    <div className="space-y-6" data-testid="view-api-docs">
      {/* Top KPI Summary */}
      <div className="grid grid-cols-1 gap-4 sm:grid-cols-2 lg:grid-cols-4">
        <StatCard
          label="Live Endpoints"
          value={data.summary.totalOperations}
          hint={`${data.summary.totalPaths} unique URL paths`}
          icon={<Code2 className="h-4 w-4" />}
          accent="linear-gradient(135deg,#172C83,#315CEB)"
          testId="stat-api-operations"
        />
        <StatCard
          label="Domain Groups"
          value={tagEntries.length}
          hint={`Base path: ${data.metadata.baseUrl}`}
          icon={<Server className="h-4 w-4" />}
          accent="linear-gradient(135deg,#087DE5,#12BFD0)"
          testId="stat-api-domains"
        />
        <StatCard
          label="API Version"
          value={`v${data.metadata.version}`}
          hint={`OpenAPI ${data.openapi.openapi} · ${data.metadata.environment}`}
          icon={<KeyRound className="h-4 w-4" />}
          accent="linear-gradient(135deg,#0F766E,#14B8A6)"
          testId="stat-api-version"
        />
        <StatCard
          label="Public Swagger"
          value={data.metadata.publicDocsEnabled ? 'Dev Only' : 'Disabled'}
          hint="Admin-authenticated schema endpoint"
          icon={<Lock className="h-4 w-4" />}
          accent="linear-gradient(135deg,#4338CA,#6366F1)"
          testId="stat-api-public-docs"
        />
      </div>

      {/* Spec Actions + Auth / CSRF / Error Conventions */}
      <Panel
        title="Authentication, CSRF & Error Conventions"
        subtitle="Live security contract enforced by the FastAPI backend across all DigiQ portals."
        actions={
          <div className="flex flex-wrap items-center gap-2">
            <Button
              type="button"
              variant="outline"
              size="sm"
              onClick={handleCopySpec}
              className="rounded-xl border-[#DCE6F7] bg-white text-[#172C83]"
              data-testid="button-copy-openapi"
            >
              {copiedSpec ? <Check className="mr-1.5 h-3.5 w-3.5 text-emerald-600" /> : <Copy className="mr-1.5 h-3.5 w-3.5" />}
              {copiedSpec ? 'Copied JSON' : 'Copy OpenAPI JSON'}
            </Button>
            <Button
              type="button"
              size="sm"
              onClick={handleDownloadSpec}
              className="rounded-xl bg-[#172C83] text-white hover:bg-[#10235D]"
              data-testid="button-download-openapi"
            >
              <Download className="mr-1.5 h-3.5 w-3.5" />
              Download JSON
            </Button>
            <Button
              type="button"
              variant="ghost"
              size="sm"
              onClick={() => setShowConventions((v) => !v)}
              className="rounded-xl text-xs text-[#455E87]"
              data-testid="button-toggle-conventions"
            >
              {showConventions ? 'Collapse' : 'Expand'}
            </Button>
          </div>
        }
      >
        {showConventions && (
          <div className="space-y-6 p-5">
            {/* Portal Auth Models */}
            <div>
              <h3 className="mb-2.5 flex items-center gap-2 text-xs font-bold uppercase tracking-wider text-[#172C83]">
                <Shield className="h-3.5 w-3.5 text-[#315CEB]" />
                Portal Authentication & Session Models
              </h3>
              <div className="overflow-x-auto rounded-xl border border-[#E6ECF7]">
                <table className="w-full">
                  <thead className="border-b border-[#E6ECF7] bg-[#F8FAFE]">
                    <tr>
                      <th className={th}>Portal</th>
                      <th className={th}>Session Cookie</th>
                      <th className={th}>CSRF Cookie</th>
                      <th className={th}>Login Mechanism</th>
                      <th className={th}>Session Policy</th>
                    </tr>
                  </thead>
                  <tbody className="divide-y divide-[#EDF2FA] bg-white">
                    {data.metadata.authentication.map((auth) => (
                      <tr key={auth.portal}>
                        <td className={cn(td, 'font-semibold whitespace-nowrap')}>{auth.portal}</td>
                        <td className={cn(td, 'font-mono text-xs text-[#315CEB]')}>{auth.sessionCookie}</td>
                        <td className={cn(td, 'font-mono text-xs text-[#0B8E9B]')}>{auth.csrfCookie}</td>
                        <td className={cn(td, 'text-xs text-[#4A5568]')}>{auth.loginMechanism}</td>
                        <td className={cn(td, 'text-xs text-[#718096]')}>{auth.sessionPolicy}</td>
                      </tr>
                    ))}
                  </tbody>
                </table>
              </div>
            </div>

            {/* CSRF & Rate Limiting + Error Format */}
            <div className="grid grid-cols-1 gap-4 lg:grid-cols-2">
              <div className="rounded-xl border border-[#E6ECF7] bg-[#F8FAFE] p-4">
                <div className="text-xs font-bold uppercase tracking-wider text-[#172C83]">
                  CSRF Protection & Rate Limiting
                </div>
                <p className="mt-1.5 text-xs leading-relaxed text-[#4A5568]">
                  {data.metadata.csrf.description}
                </p>
                <div className="mt-3 flex flex-wrap items-center gap-1.5 text-[11px]">
                  <span className="font-semibold text-[#172B4D]">Header:</span>
                  <code className="rounded bg-white px-2 py-0.5 font-mono font-semibold text-[#315CEB] ring-1 ring-[#DCE6F7]">
                    {data.metadata.csrf.headerName}
                  </code>
                  <span className="ml-2 font-semibold text-[#172B4D]">Protected:</span>
                  {data.metadata.csrf.protectedMethods.map((m) => (
                    <span
                      key={m}
                      className={cn(
                        'rounded px-1.5 py-0.5 font-mono text-[10px] font-bold ring-1 ring-inset',
                        HTTP_METHOD_STYLES[m] ?? 'bg-slate-100 text-slate-700',
                      )}
                    >
                      {m}
                    </span>
                  ))}
                </div>
                <div className="mt-3 grid grid-cols-3 gap-2 border-t border-[#E2EAF6] pt-3 text-center">
                  <div className="rounded-lg bg-white p-2 ring-1 ring-[#E6ECF7]">
                    <div className="font-mono text-sm font-bold text-[#172C83]">
                      {data.metadata.rateLimiting.loginPerMinute}/min
                    </div>
                    <div className="text-[10px] text-[#718096]">Login Rate Limit</div>
                  </div>
                  <div className="rounded-lg bg-white p-2 ring-1 ring-[#E6ECF7]">
                    <div className="font-mono text-sm font-bold text-[#172C83]">
                      {data.metadata.rateLimiting.maxFailedAttempts}
                    </div>
                    <div className="text-[10px] text-[#718096]">Max Failures</div>
                  </div>
                  <div className="rounded-lg bg-white p-2 ring-1 ring-[#E6ECF7]">
                    <div className="font-mono text-sm font-bold text-[#172C83]">
                      {data.metadata.rateLimiting.lockoutDurationMinutes}m
                    </div>
                    <div className="text-[10px] text-[#718096]">Lockout Window</div>
                  </div>
                </div>
              </div>

              <div className="rounded-xl border border-[#E6ECF7] bg-[#F8FAFE] p-4">
                <div className="flex items-center gap-1.5 text-xs font-bold uppercase tracking-wider text-[#172C83]">
                  <AlertTriangle className="h-3.5 w-3.5 text-amber-600" />
                  Standard Error Envelope
                </div>
                <pre className="mt-2 rounded-lg bg-[#0F1E46] p-3 font-mono text-[11px] text-blue-100">
                  {JSON.stringify(data.metadata.errorFormat.schema, null, 2)}
                </pre>
                <div className="mt-2.5 max-h-36 space-y-1 overflow-y-auto pr-1 text-[11px]">
                  {data.metadata.errorFormat.commonCodes.map((c) => (
                    <div key={`${c.status}-${c.code}`} className="flex items-baseline gap-2">
                      <span className="w-8 shrink-0 font-mono font-bold text-[#172C83]">{c.status}</span>
                      <code className="shrink-0 font-mono font-semibold text-rose-700">{c.code}</code>
                      <span className="text-[#4A5568]">— {c.meaning}</span>
                    </div>
                  ))}
                </div>
              </div>
            </div>
          </div>
        )}
      </Panel>

      {/* Endpoint Explorer Controls */}
      <Panel
        title="Live Endpoint Catalog"
        subtitle={`Showing ${filteredEndpoints.length} of ${allEndpoints.length} operations across ${groupedEndpoints.length} domain(s). Read-only reference (live execution disabled).`}
        bodyClass="p-4 sm:p-5 space-y-4"
      >
        <div className="flex flex-col gap-3 lg:flex-row lg:items-center lg:justify-between">
          <div className="relative flex-1 max-w-md">
            <Search className="pointer-events-none absolute left-3 top-1/2 h-4 w-4 -translate-y-1/2 text-[#718096]" />
            <Input
              value={search}
              onChange={(e) => setSearch(e.target.value)}
              placeholder="Search path, summary, tag, or operationId…"
              className="h-10 rounded-xl border-[#DCE6F7] bg-white pl-9 pr-9 text-sm"
              data-testid="input-api-search"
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

          <div className="flex flex-wrap items-center gap-1.5">
            {METHOD_FILTERS.map((m) => (
              <button
                key={m}
                type="button"
                onClick={() => setMethodFilter(m)}
                data-testid={`filter-api-method-${m.toLowerCase()}`}
                className={cn(
                  'rounded-lg px-2.5 py-1 font-mono text-[11px] font-bold transition-colors',
                  methodFilter === m
                    ? 'bg-[#172C83] text-white'
                    : 'border border-[#DCE6F7] bg-white text-[#455E87] hover:bg-[#F4F8FF]',
                )}
              >
                {m}
              </button>
            ))}
          </div>
        </div>

        {/* Domain / Tag Filter Pills */}
        <div className="flex flex-wrap gap-1.5 border-t border-[#EDF2FA] pt-3">
          <button
            type="button"
            onClick={() => setSelectedTag('ALL')}
            data-testid="filter-api-tag-all"
            className={cn(
              'rounded-xl px-2.5 py-1 text-[11px] font-semibold transition-colors',
              selectedTag === 'ALL'
                ? 'bg-[#315CEB] text-white'
                : 'border border-[#DCE6F7] bg-white text-[#455E87] hover:bg-[#F4F8FF]',
            )}
          >
            All Domains ({allEndpoints.length})
          </button>
          {tagEntries.map(([tag, count]) => (
            <button
              key={tag}
              type="button"
              onClick={() => setSelectedTag(tag)}
              data-testid={`filter-api-tag-${tag}`}
              className={cn(
                'rounded-xl px-2.5 py-1 text-[11px] font-semibold capitalize transition-colors',
                selectedTag === tag
                  ? 'bg-[#315CEB] text-white'
                  : 'border border-[#DCE6F7] bg-white text-[#455E87] hover:bg-[#F4F8FF]',
              )}
            >
              {tag.replace(/[-_]/g, ' ')} ({count})
            </button>
          ))}
        </div>

        {/* Grouped Endpoint Accordions */}
        {groupedEndpoints.length === 0 ? (
          <EmptyState
            icon={<Code2 className="h-5 w-5" />}
            title="No endpoints match your filter"
            description="Clear the search text, HTTP method, or domain filter to see all live API routes."
            action={
              <Button
                type="button"
                variant="outline"
                size="sm"
                onClick={() => {
                  setSearch('');
                  setMethodFilter('ALL');
                  setSelectedTag('ALL');
                }}
              >
                Reset filters
              </Button>
            }
          />
        ) : (
          <div className="space-y-5">
            {groupedEndpoints.map(([tag, endpoints]) => (
              <div key={tag} className="space-y-2">
                <div className="flex items-center justify-between px-1">
                  <h3 className="text-xs font-extrabold uppercase tracking-[0.14em] text-[#172C83]">
                    {tag.replace(/[-_]/g, ' ')}
                  </h3>
                  <StatusPill tone="info" dot={false}>
                    {endpoints.length} {endpoints.length === 1 ? 'endpoint' : 'endpoints'}
                  </StatusPill>
                </div>

                <div className="divide-y divide-[#E6ECF7] overflow-hidden rounded-2xl border border-[#DCE6F7] bg-white">
                  {endpoints.map((ep) => {
                    const expanded = Boolean(expandedIds[ep.id]);
                    const reqContent = ep.requestBody?.content;
                    const reqMediaType = reqContent ? Object.keys(reqContent)[0] : undefined;
                    const reqSchema = reqMediaType ? reqContent?.[reqMediaType]?.schema : undefined;
                    const responseEntries = Object.entries(ep.responses);

                    return (
                      <div key={ep.id} data-testid={`api-endpoint-${ep.method.toLowerCase()}`}>
                        <button
                          type="button"
                          onClick={() => toggleExpand(ep.id)}
                          aria-expanded={expanded}
                          className="flex w-full items-center gap-3 px-4 py-3 text-left transition-colors hover:bg-[#F8FAFE]"
                        >
                          {expanded ? (
                            <ChevronDown className="h-4 w-4 shrink-0 text-[#315CEB]" />
                          ) : (
                            <ChevronRight className="h-4 w-4 shrink-0 text-[#94A3B8]" />
                          )}
                          <span
                            className={cn(
                              'w-16 shrink-0 rounded-lg px-2 py-0.5 text-center font-mono text-[11px] font-bold ring-1 ring-inset',
                              HTTP_METHOD_STYLES[ep.method] ?? 'bg-slate-100 text-slate-700',
                            )}
                          >
                            {ep.method}
                          </span>
                          <code className="min-w-0 truncate font-mono text-[13px] font-semibold text-[#172B4D]">
                            {ep.path}
                          </code>
                          <span className="ml-auto hidden truncate text-xs text-[#718096] md:inline">
                            {ep.summary}
                          </span>
                        </button>

                        {expanded && (
                          <div className="space-y-4 border-t border-[#EDF2FA] bg-[#F8FAFE]/70 px-5 py-4">
                            <div className="flex flex-wrap items-start justify-between gap-2">
                              <div>
                                <div className="text-sm font-bold text-[#172B4D]">{ep.summary}</div>
                                {ep.description && (
                                  <p className="mt-1 text-xs leading-relaxed text-[#4A5568]">
                                    {ep.description}
                                  </p>
                                )}
                                {ep.operationId && (
                                  <div className="mt-1.5 text-[11px] text-[#718096]">
                                    Operation ID:{' '}
                                    <code className="font-mono text-[#172C83]">{ep.operationId}</code>
                                  </div>
                                )}
                              </div>
                              <Button
                                type="button"
                                variant="outline"
                                size="sm"
                                onClick={() => handleCopyPath(ep.id, ep.method, ep.path)}
                                className="h-8 rounded-lg border-[#DCE6F7] bg-white text-xs"
                              >
                                {copiedPathId === ep.id ? (
                                  <Check className="mr-1 h-3 w-3 text-emerald-600" />
                                ) : (
                                  <Copy className="mr-1 h-3 w-3" />
                                )}
                                {copiedPathId === ep.id ? 'Copied' : 'Copy route'}
                              </Button>
                            </div>

                            {/* Parameters */}
                            {ep.parameters.length > 0 && (
                              <div>
                                <div className="mb-1.5 text-[11px] font-bold uppercase tracking-wider text-[#172C83]">
                                  Parameters
                                </div>
                                <div className="overflow-x-auto rounded-xl border border-[#E6ECF7] bg-white">
                                  <table className="w-full text-left">
                                    <thead className="border-b border-[#E6ECF7] bg-[#F8FAFE]">
                                      <tr>
                                        <th className="px-3 py-2 text-[10px] font-bold uppercase tracking-wider text-[#718096]">Name</th>
                                        <th className="px-3 py-2 text-[10px] font-bold uppercase tracking-wider text-[#718096]">In</th>
                                        <th className="px-3 py-2 text-[10px] font-bold uppercase tracking-wider text-[#718096]">Type</th>
                                        <th className="px-3 py-2 text-[10px] font-bold uppercase tracking-wider text-[#718096]">Required</th>
                                        <th className="px-3 py-2 text-[10px] font-bold uppercase tracking-wider text-[#718096]">Description</th>
                                      </tr>
                                    </thead>
                                    <tbody className="divide-y divide-[#EDF2FA] text-xs">
                                      {ep.parameters.map((param) => (
                                        <tr key={`${param.in}-${param.name}`}>
                                          <td className="px-3 py-2 font-mono font-semibold text-[#172B4D]">{param.name}</td>
                                          <td className="px-3 py-2 font-mono text-[11px] text-[#0B8E9B]">{param.in}</td>
                                          <td className="px-3 py-2 font-mono text-[11px] text-[#315CEB]">
                                            {formatSchemaType(param.schema, schemas)}
                                          </td>
                                          <td className="px-3 py-2">
                                            {param.required ? (
                                              <span className="rounded bg-rose-50 px-1.5 py-0.5 text-[10px] font-semibold text-rose-700">
                                                required
                                              </span>
                                            ) : (
                                              <span className="text-[11px] text-[#718096]">optional</span>
                                            )}
                                          </td>
                                          <td className="px-3 py-2 text-[#4A5568]">{param.description ?? '—'}</td>
                                        </tr>
                                      ))}
                                    </tbody>
                                  </table>
                                </div>
                              </div>
                            )}

                            {/* Request Body */}
                            {ep.requestBody && (
                              <div>
                                <div className="mb-1.5 flex items-center gap-2 text-[11px] font-bold uppercase tracking-wider text-[#172C83]">
                                  <span>Request Body</span>
                                  {reqMediaType && (
                                    <code className="rounded bg-white px-1.5 py-0.5 font-mono text-[10px] font-normal normal-case text-[#718096] ring-1 ring-[#E6ECF7]">
                                      {reqMediaType}
                                    </code>
                                  )}
                                </div>
                                <SchemaViewer schema={reqSchema} schemas={schemas} />
                              </div>
                            )}

                            {/* Responses */}
                            {responseEntries.length > 0 && (
                              <div>
                                <div className="mb-1.5 text-[11px] font-bold uppercase tracking-wider text-[#172C83]">
                                  Responses
                                </div>
                                <div className="space-y-2.5">
                                  {responseEntries.map(([statusCode, respObj]) => {
                                    const mediaType = respObj.content ? Object.keys(respObj.content)[0] : undefined;
                                    const respSchema = mediaType ? respObj.content?.[mediaType]?.schema : undefined;
                                    const isSuccess = statusCode.startsWith('2');
                                    return (
                                      <div
                                        key={statusCode}
                                        className="rounded-xl border border-[#E6ECF7] bg-white p-3"
                                      >
                                        <div className="flex flex-wrap items-center gap-2">
                                          <span
                                            className={cn(
                                              'rounded-md px-2 py-0.5 font-mono text-[11px] font-bold',
                                              isSuccess
                                                ? 'bg-emerald-50 text-emerald-700'
                                                : 'bg-amber-50 text-amber-700',
                                            )}
                                          >
                                            {statusCode}
                                          </span>
                                          <span className="text-xs font-medium text-[#172B4D]">
                                            {respObj.description || 'Response'}
                                          </span>
                                          {mediaType && (
                                            <code className="ml-auto font-mono text-[10px] text-[#718096]">
                                              {mediaType}
                                            </code>
                                          )}
                                        </div>
                                        {respSchema && (
                                          <div className="mt-2.5 border-t border-[#EDF2FA] pt-2.5">
                                            <SchemaViewer schema={respSchema} schemas={schemas} />
                                          </div>
                                        )}
                                      </div>
                                    );
                                  })}
                                </div>
                              </div>
                            )}
                          </div>
                        )}
                      </div>
                    );
                  })}
                </div>
              </div>
            ))}
          </div>
        )}
      </Panel>
    </div>
  );
}
