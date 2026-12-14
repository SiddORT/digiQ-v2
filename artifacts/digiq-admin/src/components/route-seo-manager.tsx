import { useEffect } from 'react';
import { useLocation } from 'wouter';

export const HOME_TITLE = 'DigiQ — Smart OPD Queue & Clinic Management Platform';
export const HOME_DESCRIPTION =
  'Replace crowded clinic waiting rooms with QR booking, live digital tokens, and automated WhatsApp & SMS turn alerts. Built for clinics, doctors, and patients.';
const OG_IMAGE_PATH = '/og-image.jpg';
const OG_IMAGE_WIDTH = '1200';
const OG_IMAGE_HEIGHT = '630';

interface RouteMeta {
  title: string;
  description: string;
  indexable: boolean;
}

function normalizeOrigin(raw?: string): string {
  if (!raw) return '';
  const trimmed = raw.trim().replace(/\/+$/, '');
  if (!/^https?:\/\//i.test(trimmed)) return '';
  return trimmed;
}

function getSiteOrigin(): string {
  const configured = normalizeOrigin(import.meta.env.VITE_SITE_URL as string | undefined);
  if (configured) return configured;
  if (typeof window !== 'undefined' && window.location?.origin) {
    return window.location.origin.replace(/\/+$/, '');
  }
  return '';
}

function resolveRouteMeta(pathname: string): RouteMeta {
  const cleanPath = pathname === '/' ? '/' : pathname.replace(/\/+$/, '');

  if (cleanPath === '/') {
    return {
      title: HOME_TITLE,
      description: HOME_DESCRIPTION,
      indexable: true,
    };
  }
  if (cleanPath === '/privacy-policy') {
    return {
      title: 'Privacy Policy — DigiQ Healthcare Operations Platform',
      description:
        'How DigiQ collects, uses, protects, and governs personal data across our healthcare OPD queue management platform under GDPR and India DPDP Act, 2023.',
      indexable: true,
    };
  }
  if (cleanPath === '/terms-and-conditions') {
    return {
      title: 'Terms & Conditions — DigiQ Healthcare Operations Platform',
      description:
        'Terms governing clinic registration, doctor portal access, patient accounts, and QR-based OPD slot booking on the DigiQ Healthcare Operations Platform.',
      indexable: true,
    };
  }

  const exactTitles: Record<string, string> = {
    '/portals': 'Portals | DigiQ',
    '/admin': 'Admin Sign In | DigiQ',
    '/login': 'Admin Sign In | DigiQ',
    '/admin/set-password': 'Set Admin Password | DigiQ',
    '/admin/reset-password': 'Reset Admin Password | DigiQ',
    '/patient-login': 'Patient Sign In | DigiQ',
    '/my-tokens': 'Patient Portal | DigiQ',
    '/clinic-login': 'Clinic Sign In | DigiQ',
    '/clinic-reset-password': 'Reset Clinic Password | DigiQ',
    '/clinic-portal': 'Clinic Portal | DigiQ',
    '/clinic-portal/tokens': 'Tokens & Bookings | DigiQ',
    '/clinic-portal/patients': 'Patient Records | DigiQ',
    '/clinic-portal/front-desk': 'Front Desk Logins | DigiQ',
    '/doctor-login': 'Doctor Sign In | DigiQ',
    '/doctor-activate': 'Activate Doctor Account | DigiQ',
    '/doctor-portal': 'Doctor Portal | DigiQ',
    '/doctor-portal/tokens': 'Tokens & Bookings | DigiQ',
    '/frontdesk-login': 'Front Desk Sign In | DigiQ',
    '/frontdesk-portal': 'Front Desk Portal | DigiQ',
    '/register-clinic': 'Register Clinic | DigiQ',
    '/guest-booking': 'Guest Booking | DigiQ',
    '/dashboard': 'Dashboard | DigiQ Admin',
    '/clinics': 'Clinics | DigiQ Admin',
    '/free-trials': 'Free Trials | DigiQ Admin',
    '/paid-plans': 'Paid Plans & Renewals | DigiQ Admin',
    '/plans': 'Subscription Plans | DigiQ Admin',
    '/plans/new': 'New Subscription Plan | DigiQ Admin',
    '/enquiries': 'Website Enquiries | DigiQ Admin',
    '/feedbacks': 'Feedback Moderation | DigiQ Admin',
    '/doctors': 'Doctors | DigiQ Admin',
    '/doctors/new': 'Add Doctor | DigiQ Admin',
    '/specializations': 'Specializations | DigiQ Admin',
    '/sessions': 'Active Sessions | DigiQ Admin',
    '/audit-logs': 'Audit Logs | DigiQ Admin',
    '/admin-users': 'Admin Users | DigiQ Admin',
    '/role-master': 'Role Master | DigiQ Admin',
    '/role-master/new': 'New Role | DigiQ Admin',
    '/settings': 'Settings | DigiQ Admin',
    '/change-password': 'Change Password | DigiQ Admin',
    '/communication-settings': 'Communication Settings | DigiQ Admin',
    '/email-templates': 'Email Templates | DigiQ Admin',
    '/sms-templates': 'SMS Templates | DigiQ Admin',
    '/communication-logs': 'Communication Logs | DigiQ Admin',
    '/notifications': 'Notifications | DigiQ Admin',
    '/support-tickets': 'Support Tickets | DigiQ Admin',
    '/reports-analytics': 'Reports & Analytics | DigiQ Admin',
    '/documentation': 'Documentation | DigiQ Admin',
    '/patients': 'Patients | DigiQ Admin',
    '/appointments': 'Appointments | DigiQ Admin',
    '/qr-management': 'QR Management | DigiQ Admin',
    '/queue-management': 'Queue Management | DigiQ Admin',
  };

  if (exactTitles[cleanPath]) {
    return {
      title: exactTitles[cleanPath],
      description: 'DigiQ clinic operations and appointment management application.',
      indexable: false,
    };
  }

  if (cleanPath.startsWith('/my-tokens/')) {
    return {
      title: 'Patient Portal | DigiQ',
      description: 'View your DigiQ digital tokens and clinic appointments.',
      indexable: false,
    };
  }
  if (cleanPath.startsWith('/clinic-portal/')) {
    return {
      title: 'Clinic Portal | DigiQ',
      description: 'Manage clinic queues, doctors, and appointments on DigiQ.',
      indexable: false,
    };
  }
  if (cleanPath.startsWith('/doctor-portal/')) {
    return {
      title: 'Doctor Portal | DigiQ',
      description: 'Manage OPD consultations and live patient tokens on DigiQ.',
      indexable: false,
    };
  }
  if (/^\/c\/[^/]+\/kiosk$/.test(cleanPath)) {
    return {
      title: 'Check-In Kiosk | DigiQ',
      description: 'Scan your DigiQ token QR to check in for your OPD visit.',
      indexable: false,
    };
  }
  if (/^\/c\/[^/]+\/display$/.test(cleanPath)) {
    return {
      title: 'Waiting Room Display | DigiQ',
      description: 'Live OPD waiting room queue display powered by DigiQ.',
      indexable: false,
    };
  }
  if (/^\/c\/[^/]+\/doctors\/[^/]+$/.test(cleanPath)) {
    return {
      title: 'Doctor Booking | DigiQ',
      description: 'Book an OPD appointment token on DigiQ.',
      indexable: false,
    };
  }
  if (/^\/c\/[^/]+$/.test(cleanPath)) {
    return {
      title: 'Clinic Booking | DigiQ',
      description: 'Book an OPD appointment token on DigiQ.',
      indexable: false,
    };
  }
  if (cleanPath.startsWith('/clinics/')) {
    return {
      title: 'Clinic Details | DigiQ Admin',
      description: 'DigiQ Super Admin clinic management.',
      indexable: false,
    };
  }
  if (cleanPath.startsWith('/doctors/')) {
    return {
      title: 'Edit Doctor | DigiQ Admin',
      description: 'DigiQ Super Admin doctor profile and schedule management.',
      indexable: false,
    };
  }
  if (cleanPath.startsWith('/plans/')) {
    return {
      title: 'Edit Subscription Plan | DigiQ Admin',
      description: 'DigiQ Super Admin subscription plan management.',
      indexable: false,
    };
  }
  if (cleanPath.startsWith('/role-master/')) {
    return {
      title: 'Edit Role | DigiQ Admin',
      description: 'DigiQ Super Admin role management.',
      indexable: false,
    };
  }
  if (cleanPath.startsWith('/email-templates/')) {
    return {
      title: 'Email Template | DigiQ Admin',
      description: 'DigiQ Super Admin email template management.',
      indexable: false,
    };
  }
  if (cleanPath.startsWith('/documentation/')) {
    return {
      title: 'Documentation | DigiQ Admin',
      description: 'DigiQ platform documentation.',
      indexable: false,
    };
  }

  return {
    title: 'Page Not Found | DigiQ',
    description: 'The requested page could not be found on DigiQ.',
    indexable: false,
  };
}

function upsertMeta(attr: 'name' | 'property', key: string, content: string) {
  let el = document.head.querySelector<HTMLMetaElement>(`meta[${attr}="${key}"]`);
  if (!el) {
    el = document.createElement('meta');
    el.setAttribute(attr, key);
    document.head.appendChild(el);
  }
  el.setAttribute('content', content);
}

function removeMeta(attr: 'name' | 'property', key: string) {
  const el = document.head.querySelector<HTMLMetaElement>(`meta[${attr}="${key}"]`);
  if (el) el.remove();
}

function upsertCanonical(href: string) {
  let el = document.head.querySelector<HTMLLinkElement>('link[rel="canonical"]');
  if (!el) {
    el = document.createElement('link');
    el.setAttribute('rel', 'canonical');
    document.head.appendChild(el);
  }
  el.setAttribute('href', href);
}

function removeCanonical() {
  const el = document.head.querySelector<HTMLLinkElement>('link[rel="canonical"]');
  if (el) el.remove();
}

export function RouteSeoManager() {
  const [location] = useLocation();

  useEffect(() => {
    const meta = resolveRouteMeta(location);
    document.title = meta.title;
    upsertMeta('name', 'description', meta.description);

    if (meta.indexable) {
      const cleanPath = location === '/' ? '/' : location.replace(/\/+$/, '');
      const origin = getSiteOrigin();
      const canonicalUrl = origin ? `${origin}${cleanPath}` : cleanPath;
      const ogImageUrl = origin ? `${origin}${OG_IMAGE_PATH}` : OG_IMAGE_PATH;

      upsertMeta('name', 'robots', 'index, follow');
      if (origin) {
        upsertCanonical(canonicalUrl);
        upsertMeta('property', 'og:url', canonicalUrl);
      } else {
        removeCanonical();
        removeMeta('property', 'og:url');
      }
      upsertMeta('property', 'og:title', meta.title);
      upsertMeta('property', 'og:description', meta.description);
      upsertMeta('property', 'og:image', ogImageUrl);
      upsertMeta('property', 'og:image:width', OG_IMAGE_WIDTH);
      upsertMeta('property', 'og:image:height', OG_IMAGE_HEIGHT);
      upsertMeta('name', 'twitter:title', meta.title);
      upsertMeta('name', 'twitter:description', meta.description);
      upsertMeta('name', 'twitter:image', ogImageUrl);
    } else {
      upsertMeta('name', 'robots', 'noindex, nofollow');
      removeCanonical();
      removeMeta('property', 'og:url');
      upsertMeta('property', 'og:title', meta.title);
      upsertMeta('property', 'og:description', meta.description);
      upsertMeta('name', 'twitter:title', meta.title);
      upsertMeta('name', 'twitter:description', meta.description);
    }
  }, [location]);

  return null;
}
