import { useEffect } from 'react';
import { useLocation, useRoute } from 'wouter';
import { BookOpen, Code2, FileText } from 'lucide-react';
import { PageHeader } from '@/components/kit';
import { UserManualView } from '@/components/documentation/user-manual-view';
import { VersionDocView } from '@/components/documentation/version-doc-view';
import { ApiDocsView } from '@/components/documentation/api-docs-view';
import { cn } from '@/lib/utils';

type DocTabKey = 'user-manual' | 'version-1' | 'api-docs';

const DOC_TABS: Array<{
  key: DocTabKey;
  label: string;
  subtitle: string;
  icon: typeof BookOpen;
  href: string;
}> = [
  {
    key: 'user-manual',
    label: 'User Manual',
    subtitle: 'Role-organized operating guides',
    icon: BookOpen,
    href: '/documentation/user-manual',
  },
  {
    key: 'version-1',
    label: 'Version 1.0 Document',
    subtitle: 'v1.0.0 release & feature baseline',
    icon: FileText,
    href: '/documentation/version-1',
  },
  {
    key: 'api-docs',
    label: 'API Documentation',
    subtitle: 'Live authenticated OpenAPI catalog',
    icon: Code2,
    href: '/documentation/api-docs',
  },
];

function resolveTab(raw?: string): DocTabKey {
  if (raw === 'version-1' || raw === 'api-docs' || raw === 'user-manual') {
    return raw;
  }
  return 'user-manual';
}

export default function DocumentationPage() {
  const [, setLocation] = useLocation();
  const [matchedWithTab, params] = useRoute<{ tab?: string }>('/documentation/:tab');
  const activeTab = resolveTab(matchedWithTab ? params?.tab : undefined);

  useEffect(() => {
    const tabMeta = DOC_TABS.find((t) => t.key === activeTab);
    if (tabMeta) {
      document.title = `${tabMeta.label} · Documentation · DigiQ Admin`;
    }
  }, [activeTab]);

  return (
    <div className="space-y-6" data-testid="page-documentation">
      <div className="print:hidden">
        <PageHeader
          eyebrow="Admin Resources"
          title="Documentation Hub"
          description="In-app reference for DigiQ operating workflows, Version 1.0 release capabilities, and live backend API contracts."
        />

        {/* Sub-view Switcher */}
        <div
          className="glass-card grid grid-cols-1 gap-2 p-2 sm:grid-cols-3"
          role="tablist"
          aria-label="Documentation sections"
        >
          {DOC_TABS.map((tab) => {
            const Icon = tab.icon;
            const active = activeTab === tab.key;
            return (
              <button
                key={tab.key}
                type="button"
                role="tab"
                aria-selected={active}
                onClick={() => setLocation(tab.href)}
                data-testid={`tab-doc-${tab.key}`}
                className={cn(
                  'flex items-center gap-3 rounded-xl px-4 py-3 text-left transition-all duration-150',
                  active
                    ? 'bg-gradient-to-r from-[#172C83] to-[#315CEB] text-white shadow-md'
                    : 'bg-white/60 text-[#2E4268] hover:bg-white hover:text-[#172C83]',
                )}
              >
                <span
                  className={cn(
                    'grid h-9 w-9 shrink-0 place-items-center rounded-xl',
                    active ? 'bg-white/15 text-white' : 'bg-[#EAF0FE] text-[#315CEB]',
                  )}
                >
                  <Icon className="h-4 w-4" />
                </span>
                <span className="min-w-0">
                  <span className="block truncate text-[13px] font-bold">{tab.label}</span>
                  <span
                    className={cn(
                      'block truncate text-[11px]',
                      active ? 'text-blue-100' : 'text-[#718096]',
                    )}
                  >
                    {tab.subtitle}
                  </span>
                </span>
              </button>
            );
          })}
        </div>
      </div>

      {activeTab === 'user-manual' && <UserManualView />}
      {activeTab === 'version-1' && <VersionDocView />}
      {activeTab === 'api-docs' && <ApiDocsView />}
    </div>
  );
}
