import { useEffect, type ReactNode } from 'react';
import { QueryCache, QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { ErrorBoundary } from '@/components/error-boundary';
import { Toaster } from '@/components/ui/toaster';
import { TooltipProvider } from '@/components/ui/tooltip';
import NotFound from '@/pages/not-found';
import { Route, Switch, useLocation, Router as WouterRouter, Redirect } from 'wouter';
import { getGetCurrentAdminQueryKey } from '@workspace/api-client-react';
import { ProtectedShell } from '@/components/app-shell';
import { isUnauthorized, setUnauthorizedHandler, triggerUnauthorized } from '@/lib/auth';
import PortalHomePage from '@/pages/portal-home';
import {
  PatientLoginPage,
  ClinicLoginPage,
  RegisterClinicPage,
  GuestBookingPage,
} from '@/pages/portal-pages';
import LoginPage from '@/pages/login';
import DashboardPage from '@/pages/dashboard';
import SessionsPage from '@/pages/sessions';
import AuditLogsPage from '@/pages/audit-logs';
import AdminUsersPage from '@/pages/admin-users';
import SettingsPage from '@/pages/settings';
import ChangePasswordPage from '@/pages/change-password';
import CommunicationSettingsPage from '@/pages/communication-settings';
import EmailTemplatesPage from '@/pages/email-templates';
import SmsTemplatesPage from '@/pages/sms-templates';
import CommunicationLogsPage from '@/pages/communication-logs';
import ModuleShellPage from '@/pages/module-shell';
import ClinicPortalPage from '@/pages/clinic-portal';
import ClinicResetPasswordPage from '@/pages/clinic-reset-password';
import DoctorLoginPage from '@/pages/doctor-login';
import DoctorActivatePage from '@/pages/doctor-activate';
import DoctorPortalPage from '@/pages/doctor-portal';
import FrontDeskLoginPage from '@/pages/frontdesk-login';
import FrontDeskPortalPage from '@/pages/frontdesk-portal';
import PublicClinicPage from '@/pages/public-clinic';
import PublicDoctorPage from '@/pages/public-doctor';
import WaitingRoomDisplayPage from '@/pages/waiting-room-display';
import CheckInKioskPage from '@/pages/checkin-kiosk';
import PatientTokensPage from '@/pages/patient-tokens';

import ClinicsPage from '@/pages/clinics';
import FreeTrialsPage from '@/pages/free-trials';
import PaidPlansPage from '@/pages/paid-plans';
import ClinicDetailsPage from '@/pages/clinic-details';
import DoctorsPage from '@/pages/doctors';
import DoctorEditorPage from '@/pages/doctor-editor';
import SpecializationsPage from '@/pages/specializations';
import NotificationsPage from '@/pages/notifications';
import SupportTicketsPage from '@/pages/support-tickets';
import ReportsAnalyticsPage from '@/pages/reports-analytics';

import PlansPage from '@/pages/plans';

import { AdminResetPasswordPage, AdminSetPasswordPage } from '@/pages/admin-password-token';

import RoleEditorPage from '@/pages/role-editor';
import PlanEditorPage from '@/pages/plan-editor';

import WebsiteHomePage from '@/pages/website-home';
import EnquiriesPage from '@/pages/enquiries';
import FeedbacksPage from '@/pages/feedbacks';
import DocumentationPage from '@/pages/documentation';
import { RouteSeoManager } from '@/components/route-seo-manager';

import PrivacyPolicyPage from '@/pages/privacy-policy';
import TermsAndConditionsPage from '@/pages/terms-and-conditions';

const PUBLIC_PATHS = new Set([
  '/',
  '/portals',
  '/admin',
  '/admin/set-password',
  '/admin/reset-password',
  '/login',
  '/patient-login',
  '/my-tokens',
  '/clinic-login',
  '/clinic-reset-password',
  '/clinic-portal',
  '/doctor-login',
  '/doctor-activate',
  '/doctor-portal',
  '/frontdesk-login',
  '/frontdesk-portal',
  '/register-clinic',
  '/guest-booking',
  '/privacy-policy',
  '/terms-and-conditions',
]);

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

const MODULES = ['/patients', '/appointments', '/qr-management', '/queue-management'];

function UnauthorizedWatcher() {
  const [location, setLocation] = useLocation();
  useEffect(() => {
    setUnauthorizedHandler(() => {
      if (
        PUBLIC_PATHS.has(location) ||
        location.startsWith('/c/') ||
        location.startsWith('/clinic-portal') ||
        location.startsWith('/doctor-portal') ||
        location.startsWith('/frontdesk-portal') ||
        location.startsWith('/my-tokens')
      ) return;
      queryClient.removeQueries({ predicate: (q) => q.queryKey[0] !== getGetCurrentAdminQueryKey()[0] });
      queryClient.setQueryData(getGetCurrentAdminQueryKey(), undefined);
      setLocation('/admin');
    });
    return () => setUnauthorizedHandler(null);
  }, [location, setLocation]);
  return null;
}

function Router() {
  return (
    <RoutedErrorBoundary>
      <Switch>
        <Route path="/" component={WebsiteHomePage} />
        <Route path="/portals" component={PortalHomePage} />
        <Route path="/admin" component={LoginPage} />
        <Route path="/admin/set-password" component={AdminSetPasswordPage} />
        <Route path="/admin/reset-password" component={AdminResetPasswordPage} />
        <Route path="/login">{() => <Redirect to="/admin" />}</Route>
        <Route path="/patient-login" component={PatientLoginPage} />
        <Route path="/my-tokens/:section" component={PatientTokensPage} />
        <Route path="/my-tokens" component={PatientTokensPage} />
        <Route path="/clinic-login" component={ClinicLoginPage} />
        <Route path="/clinic-reset-password" component={ClinicResetPasswordPage} />
        <Route path="/clinic-portal/doctors/new" component={ClinicPortalPage} />
        <Route path="/clinic-portal/doctors/:doctorId/edit" component={ClinicPortalPage} />
        <Route path="/clinic-portal/plan-topups/logs" component={ClinicPortalPage} />
        <Route path="/clinic-portal/:section" component={ClinicPortalPage} />
        <Route path="/clinic-portal" component={ClinicPortalPage} />
        <Route path="/doctor-login" component={DoctorLoginPage} />
        <Route path="/doctor-activate" component={DoctorActivatePage} />
        <Route path="/doctor-portal/:section" component={DoctorPortalPage} />
        <Route path="/doctor-portal" component={DoctorPortalPage} />
        <Route path="/frontdesk-login" component={FrontDeskLoginPage} />
        <Route path="/frontdesk-portal/:section" component={FrontDeskPortalPage} />
        <Route path="/frontdesk-portal" component={FrontDeskPortalPage} />
        <Route path="/c/:slug/display" component={WaitingRoomDisplayPage} />
        <Route path="/c/:slug/kiosk" component={CheckInKioskPage} />
        <Route path="/c/:slug/doctors/:doctorId" component={PublicDoctorPage} />
        <Route path="/c/:slug" component={PublicClinicPage} />
        <Route path="/register-clinic" component={RegisterClinicPage} />
        <Route path="/guest-booking" component={GuestBookingPage} />
        <Route path="/privacy-policy" component={PrivacyPolicyPage} />
        <Route path="/terms-and-conditions" component={TermsAndConditionsPage} />
        <Route>
          <ProtectedShell>
            <Switch>
              <Route path="/dashboard" component={DashboardPage} />
              <Route path="/clinics" component={ClinicsPage} />
              <Route path="/free-trials" component={FreeTrialsPage} />
              <Route path="/paid-plans" component={PaidPlansPage} />
              <Route path="/clinics/:clinicId" component={ClinicDetailsPage} />
              <Route path="/plans/new" component={PlanEditorPage} />
              <Route path="/plans/:planId/edit" component={PlanEditorPage} />
              <Route path="/plans" component={PlansPage} />
              <Route path="/enquiries" component={EnquiriesPage} />
              <Route path="/feedbacks" component={FeedbacksPage} />
              <Route path="/doctors/new" component={DoctorEditorPage} />
              <Route path="/doctors/:doctorId/edit" component={DoctorEditorPage} />
              <Route path="/doctors" component={DoctorsPage} />
              <Route path="/specializations" component={SpecializationsPage} />
              <Route path="/sessions" component={SessionsPage} />
              <Route path="/audit-logs" component={AuditLogsPage} />
              <Route path="/admin-users">{() => <AdminUsersPage />}</Route>
              <Route path="/role-master/new" component={RoleEditorPage} />
              <Route path="/role-master/:roleId/edit" component={RoleEditorPage} />
              <Route path="/role-master">{() => <AdminUsersPage defaultTab="roles" />}</Route>
              <Route path="/settings" component={SettingsPage} />
              <Route path="/change-password" component={ChangePasswordPage} />
              <Route path="/communication-settings" component={CommunicationSettingsPage} />
              <Route path="/email-templates" component={EmailTemplatesPage} />
              <Route path="/email-templates/:id" component={EmailTemplatesPage} />
              <Route path="/sms-templates" component={SmsTemplatesPage} />
              <Route path="/communication-logs" component={CommunicationLogsPage} />
              <Route path="/notifications" component={NotificationsPage} />
              <Route path="/support-tickets" component={SupportTicketsPage} />
              <Route path="/reports-analytics" component={ReportsAnalyticsPage} />
              <Route path="/documentation/:tab" component={DocumentationPage} />
              <Route path="/documentation" component={DocumentationPage} />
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
          <RouteSeoManager />
          <UnauthorizedWatcher />
          <Router />
        </WouterRouter>
        <Toaster />
      </TooltipProvider>
    </QueryClientProvider>
  );
}

export default App;
