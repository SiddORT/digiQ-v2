import { useEffect, type ReactNode } from 'react';
import { QueryCache, QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { ErrorBoundary } from '@/components/error-boundary';
import { Toaster } from '@/components/ui/toaster';
import { TooltipProvider } from '@/components/ui/tooltip';
import NotFound from '@/pages/not-found';
import { Route, Switch, useLocation, Router as WouterRouter } from 'wouter';
import { useGetCurrentAdmin, getGetCurrentAdminQueryKey } from '@workspace/api-client-react';
import { ProtectedShell } from '@/components/app-shell';
import { DigiQMark } from '@/components/brand-logo';
import { isUnauthorized, setUnauthorizedHandler, triggerUnauthorized } from '@/lib/auth';
import LoginPage from '@/pages/login';
import DashboardPage from '@/pages/dashboard';
import SessionsPage from '@/pages/sessions';
import AuditLogsPage from '@/pages/audit-logs';
import AdminUsersPage from '@/pages/admin-users';
import SettingsPage from '@/pages/settings';
import CommunicationSettingsPage from '@/pages/communication-settings';
import ModuleShellPage from '@/pages/module-shell';

const queryClient = new QueryClient({
  queryCache: new QueryCache({
    onError: (err) => { if (isUnauthorized(err)) triggerUnauthorized(); },
  }),
  defaultOptions: {
    queries: {
      refetchOnWindowFocus: false,
      retry: (count, err) => !isUnauthorized(err) && count < 1,
    },
  },
});

const MODULES = ['/clinics', '/doctors', '/patients', '/appointments', '/qr-management', '/queue-management', '/notifications', '/email-templates', '/sms-templates', '/reports-analytics'];

function UnauthorizedWatcher() {
  const [location, setLocation] = useLocation();
  useEffect(() => {
    setUnauthorizedHandler(() => {
      if (location === '/login') return;
      queryClient.removeQueries({ predicate: (q) => q.queryKey[0] !== getGetCurrentAdminQueryKey()[0] });
      queryClient.setQueryData(getGetCurrentAdminQueryKey(), undefined);
      setLocation('/login');
    });
    return () => setUnauthorizedHandler(null);
  }, [location, setLocation]);
  return null;
}

function RootRedirect() {
  const [, setLocation] = useLocation();
  const { data, isError } = useGetCurrentAdmin({ query: { queryKey: getGetCurrentAdminQueryKey(), retry: false } });
  useEffect(() => {
    if (data) setLocation('/dashboard');
    else if (isError) setLocation('/login');
  }, [data, isError, setLocation]);
  return (
    <div className="app-bg flex min-h-[100dvh] items-center justify-center">
      <DigiQMark className="h-12 w-12 live-dot" />
    </div>
  );
}

function Router() {
  return (
    <RoutedErrorBoundary>
      <Switch>
        <Route path="/login" component={LoginPage} />
        <Route path="/" component={RootRedirect} />
        <Route>
          <ProtectedShell>
            <Switch>
              <Route path="/dashboard" component={DashboardPage} />
              <Route path="/sessions" component={SessionsPage} />
              <Route path="/audit-logs" component={AuditLogsPage} />
              <Route path="/admin-users" component={AdminUsersPage} />
              <Route path="/settings" component={SettingsPage} />
              <Route path="/communication-settings" component={CommunicationSettingsPage} />
              {MODULES.map((m) => <Route key={m} path={m} component={ModuleShellPage} />)}
              <Route component={NotFound} />
            </Switch>
          </ProtectedShell>
        </Route>
      </Switch>
    </RoutedErrorBoundary>
  );
}

function RoutedErrorBoundary({ children }: { children: ReactNode }) {
  const [location] = useLocation();
  return <ErrorBoundary resetKey={location}>{children}</ErrorBoundary>;
}

function App() {
  return (
    <QueryClientProvider client={queryClient}>
      <TooltipProvider>
        <WouterRouter base={import.meta.env.BASE_URL.replace(/\/$/, '')}>
          <UnauthorizedWatcher />
          <Router />
        </WouterRouter>
        <Toaster />
      </TooltipProvider>
    </QueryClientProvider>
  );
}

export default App;
