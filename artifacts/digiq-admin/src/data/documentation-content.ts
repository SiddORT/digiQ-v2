export type ManualRoleKey = 'super_admin' | 'clinic_portal' | 'doctor_portal' | 'patient_experience';

export interface ManualGuideStep {
  title: string;
  detail: string;
}

export interface ManualScreenshot {
  src: string;
  alt: string;
  caption: string;
}

export interface ManualSection {
  id: string;
  role: ManualRoleKey;
  title: string;
  summary: string;
  routeHint?: string;
  steps: ManualGuideStep[];
  tips?: string[];
  screenshots?: ManualScreenshot[];
  keywords: string[];
}

export interface ManualRoleMeta {
  key: ManualRoleKey;
  label: string;
  shortLabel: string;
  tagline: string;
  entryRoute: string;
}

export const MANUAL_ROLES: ManualRoleMeta[] = [
  {
    key: 'super_admin',
    label: 'Super Admin Console',
    shortLabel: 'Super Admin',
    tagline: 'Platform governance, clinic onboarding, RBAC, communications, support, and analytics.',
    entryRoute: '/admin → /dashboard',
  },
  {
    key: 'clinic_portal',
    label: 'Clinic Portal',
    shortLabel: 'Clinic Portal',
    tagline: 'Day-to-day clinic operations, multi-branch management, doctors, OPD rooms, live queues, and QR posters.',
    entryRoute: '/clinic-login → /clinic-portal',
  },
  {
    key: 'doctor_portal',
    label: 'Doctor Portal',
    shortLabel: 'Doctor Portal',
    tagline: 'Doctor onboarding, multi-clinic affiliations, OPD queue consultation controls, and patient records.',
    entryRoute: '/doctor-login → /doctor-portal',
  },
  {
    key: 'patient_experience',
    label: 'Patient Experience & Public Surfaces',
    shortLabel: 'Patient Experience',
    tagline: 'QR code slot booking, guest booking, My Tokens portal, notifications, feedback, and waiting-room TV display.',
    entryRoute: '/c/:slug · /patient-login · /my-tokens',
  },
];

export const USER_MANUAL_SECTIONS: ManualSection[] = [
  // ── SUPER ADMIN CONSOLE ────────────────────────────────────────────────
  {
    id: 'sa-dashboard-operations',
    role: 'super_admin',
    title: 'Dashboard & Operations Overview',
    summary: 'Monitor platform-wide clinic growth, active doctors, live OPD token volumes, booking channels, and security telemetry.',
    routeHint: '/dashboard',
    steps: [
      {
        title: 'Review live operations KPIs',
        detail: 'Check total/active/pending clinics, doctor portal adoption rate, today’s token funnel (waiting, in consultation, completed, cancelled), and open support tickets.',
      },
      {
        title: 'Inspect 14-day trends & channel mix',
        detail: 'Track daily token trends and compare QR scan, Online Portal, Walk-in, and Phone booking volumes across your permitted clinic scope.',
      },
      {
        title: 'Act on pending clinic registrations',
        detail: 'Use the Pending Clinics queue to jump straight to clinic review pages for fast activation or rejection.',
      },
    ],
    tips: [
      'Non-Super Admin roles with city, pincode, or custom clinic scoping automatically see metrics filtered strictly to their assigned clinics.',
    ],
    screenshots: [
      {
        src: 'manual-screenshots/super-admin-login.jpg',
        alt: 'DigiQ Super Admin Console sign-in screen',
        caption: 'Super Admin Console sign-in (/admin) with role enforcement, session controls, and audit logging.',
      },
      {
        src: 'manual-screenshots/portals-hub.jpg',
        alt: 'DigiQ Portals directory connecting Admin, Clinic, Doctor, and Patient workspaces',
        caption: 'DigiQ multi-portal entry hub (/portals) providing direct access to every role portal.',
      },
    ],
    keywords: ['dashboard', 'kpi', 'metrics', 'trends', 'channels', 'pending clinics', 'super admin'],
  },
  {
    id: 'sa-clinics-plans',
    role: 'super_admin',
    title: 'Clinic Onboarding, Branches & Subscription Plans',
    summary: 'Approve, suspend, or inspect individual and group clinics, and manage public subscription plans and website enquiries.',
    routeHint: '/clinics · /plans · /enquiries',
    steps: [
      {
        title: 'Review clinic registrations',
        detail: 'Open Clinics to filter by status (pending, active, suspended), clinic type (individual vs. group), city, or search term. Click any clinic to inspect branches, doctors, and metadata.',
      },
      {
        title: 'Update clinic status',
        detail: 'Activate approved clinics so they can access the Clinic Portal and publish public QR booking pages, or suspend clinics to block logins and bookings.',
      },
      {
        title: 'Configure subscription plans',
        detail: 'Open Plans (Super Admin only) to create or edit pricing tiers, billing cycles, doctor/branch limits, and feature checklists displayed on the public website.',
      },
      {
        title: 'Follow up on website enquiries',
        detail: 'Track demo and early-access leads in Enquiries, update lead status, and record follow-up notes.',
      },
    ],
    screenshots: [
      {
        src: 'manual-screenshots/website-home.jpg',
        alt: 'DigiQ public website showcasing clinic onboarding and live OPD flow',
        caption: 'Public DigiQ website (/) powered by Super Admin subscription plans, testimonials, and lead enquiries.',
      },
    ],
    keywords: ['clinics', 'branches', 'group', 'plans', 'pricing', 'enquiries', 'onboarding', 'approve'],
  },
  {
    id: 'sa-doctors-specializations',
    role: 'super_admin',
    title: 'Doctors Directory & Specializations Master',
    summary: 'Manage the platform-wide medical specialization catalog and inspect doctor profiles across all clinics.',
    routeHint: '/doctors · /specializations',
    steps: [
      {
        title: 'Maintain Specializations Master',
        detail: 'Add, rename, or toggle active status for medical specializations. Active specializations appear in clinic doctor forms and public booking filters.',
      },
      {
        title: 'Audit Doctors across clinics',
        detail: 'Open Doctors to search by name, specialization, clinic, or portal activation status and verify active/inactive availability.',
      },
    ],
    keywords: ['doctors', 'specializations', 'catalog', 'directory', 'activation'],
  },
  {
    id: 'sa-support-feedback',
    role: 'super_admin',
    title: 'Support Tickets & Patient Feedback Moderation',
    summary: 'Resolve patient and clinic support escalations and moderate patient ratings for the public testimonials carousel.',
    routeHint: '/support-tickets · /feedbacks',
    steps: [
      {
        title: 'Triage support tickets',
        detail: 'Filter Support Tickets by status, priority, or category, review conversation history, assign status updates, and post admin replies.',
      },
      {
        title: 'Moderate patient feedback',
        detail: 'Open Feedbacks to inspect patient star ratings and comments, approve verified testimonials for the website carousel, or hide inappropriate entries.',
      },
    ],
    keywords: ['support', 'tickets', 'feedback', 'ratings', 'moderation', 'carousel', 'reviews'],
  },
  {
    id: 'sa-communications',
    role: 'super_admin',
    title: 'Email & SMS Templates, Gateways & Logs',
    summary: 'Configure SMTP/email and SMS providers, customize event-driven notification templates, and inspect delivery logs.',
    routeHint: '/communication-settings · /email-templates · /sms-templates · /communication-logs',
    steps: [
      {
        title: 'Configure communication gateways',
        detail: 'Open Communication Settings to set up email (SMTP/API) and SMS gateway credentials, sender IDs, and test message delivery.',
      },
      {
        title: 'Customize Email & SMS templates',
        detail: 'Edit subject lines, HTML/plain-text bodies, DLT template IDs, and dynamic variables (e.g., token number, clinic name, OTP) for lifecycle events.',
      },
      {
        title: 'Audit delivery logs',
        detail: 'Open Communication Logs (via the profile menu) to verify sent, failed, or queued dispatches with timestamps and recipient details.',
      },
    ],
    tips: [
      'Admin password-change security alerts are delivered via email only.',
      'Templates for upcoming workflow events can be pre-configured in draft mode until their workflow is active.',
    ],
    keywords: ['email', 'sms', 'templates', 'smtp', 'gateway', 'logs', 'otp', 'dlt', 'notifications'],
  },
  {
    id: 'sa-security-rbac',
    role: 'super_admin',
    title: 'Role Master, Admin Users, Sessions & Audit Logs',
    summary: 'Enforce least-privilege access with granular module permissions, clinic scoping, session revocation, and immutable audit trails.',
    routeHint: '/role-master · /admin-users · /sessions · /audit-logs · /reports-analytics',
    steps: [
      {
        title: 'Define custom roles in Role Master',
        detail: 'Create roles with per-module actions (view, add, edit, status, download) and clinic scope rules (All, by City, by Pincode, or Custom clinic list).',
      },
      {
        title: 'Invite & manage Admin Users',
        detail: 'Invite new administrators by email; they receive a secure one-time set-password link. Suspend or reassign roles at any time.',
      },
      {
        title: 'Monitor Sessions & Audit Logs',
        detail: 'Review active devices in Active Sessions, revoke individual or all sessions, and inspect Audit Logs & Login Attempts for failed or suspicious sign-ins.',
      },
      {
        title: 'Export Reports & Analytics',
        detail: 'Open Reports & Analytics to analyze appointment volume, clinic performance, doctor throughput, and feedback ratings with CSV export.',
      },
    ],
    keywords: ['rbac', 'roles', 'permissions', 'admin users', 'sessions', 'audit logs', 'reports', 'csv', 'security'],
  },

  // ── CLINIC PORTAL ──────────────────────────────────────────────────────
  {
    id: 'cp-registration-login',
    role: 'clinic_portal',
    title: 'Clinic Registration, Login & Multi-Branch Setup',
    summary: 'Register an individual clinic or multi-branch hospital group, sign in securely, and manage branch profiles.',
    routeHint: '/register-clinic · /clinic-login · /clinic-portal',
    steps: [
      {
        title: 'Register your clinic',
        detail: 'Complete the onboarding wizard at /register-clinic with clinic type (Individual or Group), contact phone/email, address, and password.',
      },
      {
        title: 'Sign in to the Clinic Portal',
        detail: 'Log in at /clinic-login using email/phone + password or Login OTP. Group admins can switch across branches using the branch selector.',
      },
      {
        title: 'Manage branches & clinic profile',
        detail: 'Update clinic address, timings, contact numbers, and add or manage group branches from the Clinic Profile and Branches sections.',
      },
    ],
    screenshots: [
      {
        src: 'manual-screenshots/clinic-registration.jpg',
        alt: 'DigiQ Clinic Registration onboarding screen',
        caption: 'Self-service Clinic Registration wizard (/register-clinic) with 6-digit SMS OTP verification.',
      },
      {
        src: 'manual-screenshots/clinic-portal-login.jpg',
        alt: 'DigiQ Clinic Portal sign-in screen',
        caption: 'Clinic Portal sign-in (/clinic-login) supporting Password and Login OTP across individual and group clinics.',
      },
    ],
    keywords: ['clinic login', 'register clinic', 'branches', 'group', 'otp', 'profile'],
  },
  {
    id: 'cp-doctors-opd',
    role: 'clinic_portal',
    title: 'Doctors, Consultation Schedules & OPD Rooms',
    summary: 'Add doctors, configure weekly shift schedules and slot durations, invite doctors to the Doctor Portal, and organize OPD rooms.',
    routeHint: '/clinic-portal/doctors · /clinic-portal/opd-rooms',
    steps: [
      {
        title: 'Add & configure doctors',
        detail: 'Create doctor profiles with specialization, qualification, consultation fee, average consultation time, and active status.',
      },
      {
        title: 'Set weekly schedules & breaks',
        detail: 'Configure day-of-week availability, morning/evening sessions, and slot capacities so patients only see valid booking times.',
      },
      {
        title: 'Manage OPD rooms & doctor portal invites',
        detail: 'Create physical OPD rooms/cabins, assign doctors to rooms for multi-OPD queues, and send Doctor Portal activation invitations.',
      },
    ],
    keywords: ['doctors', 'schedule', 'slots', 'opd rooms', 'cabin', 'invite', 'availability'],
  },
  {
    id: 'cp-live-queue-qr',
    role: 'clinic_portal',
    title: 'Live Queue Management, Walk-ins & QR Posters',
    summary: 'Operate the real-time OPD token queue, register walk-in patients, broadcast delays, and export printable QR booking posters.',
    routeHint: '/clinic-portal/queue · /clinic-portal/qr-codes',
    steps: [
      {
        title: 'Call, complete, or reschedule tokens',
        detail: 'From Live Queue, advance the active token to In Consultation, mark Completed, mark No-Show, or reschedule patients to another slot.',
      },
      {
        title: 'Add walk-in & phone bookings',
        detail: 'Register walk-in patients directly at reception to generate an instant sequential token synced with online QR bookings.',
      },
      {
        title: 'Broadcast OPD delays & launch TV display',
        detail: 'Post delay notices when a doctor is running behind schedule and open /c/:slug/display on a waiting-room screen with audio token announcements.',
      },
      {
        title: 'Generate & download QR posters',
        detail: 'Open QR Codes to download high-resolution PNG posters for the clinic or individual doctors so patients can scan and book immediately.',
      },
    ],
    screenshots: [
      {
        src: 'manual-screenshots/waiting-room-tv-display.jpg',
        alt: 'Live Waiting-Room TV Display synced with Clinic Portal OPD queues',
        caption: 'Live Waiting-Room TV Display (/c/:slug/display) synced in real time with Clinic Portal OPD queues.',
      },
    ],
    keywords: ['live queue', 'tokens', 'walk-in', 'delay', 'qr code', 'poster', 'tv display', 'reception'],
  },

  // ── DOCTOR PORTAL ──────────────────────────────────────────────────────
  {
    id: 'dp-activation-affiliations',
    role: 'doctor_portal',
    title: 'Account Activation & Multi-Clinic Affiliations',
    summary: 'Activate your Doctor Portal account from a clinic invitation and switch seamlessly between multiple affiliated clinics.',
    routeHint: '/doctor-activate · /doctor-login · /doctor-portal',
    steps: [
      {
        title: 'Activate via invitation link',
        detail: 'Open the activation link emailed or shared by your clinic, set a strong password, and verify your profile details.',
      },
      {
        title: 'Sign in with password or OTP',
        detail: 'Access /doctor-login using your registered email/mobile and password, or request a one-time Login OTP.',
      },
      {
        title: 'Switch active clinic context',
        detail: 'If you practice at multiple clinics, accept pending clinic invitations and use the clinic switcher to view each clinic’s schedule and queue.',
      },
    ],
    screenshots: [
      {
        src: 'manual-screenshots/doctor-portal-login.jpg',
        alt: 'DigiQ Doctor Portal sign-in screen for multi-clinic practice',
        caption: 'Doctor Portal sign-in (/doctor-login) with Password and Mobile OTP access to multi-clinic OPD schedules.',
      },
    ],
    keywords: ['doctor activate', 'doctor login', 'invitation', 'multi-clinic', 'affiliations', 'otp'],
  },
  {
    id: 'dp-opd-patients',
    role: 'doctor_portal',
    title: 'OPD Queue Consultation Flow & Patient History',
    summary: 'Call the next patient from your cabin, manage consultation states, review patient visit history, and update personal availability.',
    routeHint: '/doctor-portal/queue · /doctor-portal/patients',
    steps: [
      {
        title: 'Run your live OPD queue',
        detail: 'View waiting tokens for your assigned OPD room/date, call the next patient, mark consultation complete, or flag missed tokens.',
      },
      {
        title: 'Review patient visits & schedules',
        detail: 'Inspect past patient visits under Patients and keep your profile and password up to date from Doctor Portal settings.',
      },
    ],
    keywords: ['opd queue', 'consultation', 'call next', 'patients', 'doctor portal', 'history'],
  },

  // ── PATIENT EXPERIENCE ─────────────────────────────────────────────────
  {
    id: 'px-qr-guest-booking',
    role: 'patient_experience',
    title: 'QR Code & Guest Appointment Booking',
    summary: 'Book a clinic token in seconds by scanning a clinic or doctor QR code, choosing a slot, and verifying via mobile OTP.',
    routeHint: '/c/:slug · /c/:slug/doctors/:doctorId · /guest-booking',
    steps: [
      {
        title: 'Scan QR or open clinic booking link',
        detail: 'Patients visit /c/:slug (clinic page) or /c/:slug/doctors/:doctorId (direct doctor page) without needing to install an app.',
      },
      {
        title: 'Select doctor, date & time slot',
        detail: 'Pick an available doctor and session slot, enter patient name and mobile number, and confirm via SMS OTP.',
      },
      {
        title: 'Receive instant digital token',
        detail: 'An instant token number with live queue position and estimated wait time is issued and accessible in My Tokens.',
      },
    ],
    screenshots: [
      {
        src: 'manual-screenshots/patient-qr-booking.jpg',
        alt: 'Public clinic QR booking page with branch selection',
        caption: 'Public Clinic QR booking page (/c/:slug) allowing patients to choose a clinic branch and view mapped doctors.',
      },
      {
        src: 'manual-screenshots/patient-doctor-slots.jpg',
        alt: 'Direct doctor QR booking page showing 30-day open dates and time slots',
        caption: 'Direct Doctor QR booking view (/c/:slug/doctors/:doctorId) with live 30-day dates, fees, and open slot counts.',
      },
      {
        src: 'manual-screenshots/patient-guest-booking.jpg',
        alt: 'Patient Guest Booking clinic search and express token flow',
        caption: 'Express Patient Guest Booking (/guest-booking) to search clinics and book a verified token without signup.',
      },
    ],
    keywords: ['qr booking', 'guest booking', 'slot', 'otp', 'token', 'public clinic'],
  },
  {
    id: 'px-my-tokens-display',
    role: 'patient_experience',
    title: 'My Tokens Portal, Reminders, Support & Waiting-Room TV',
    summary: 'Track live queue position, reschedule or cancel appointments, submit feedback or support tickets, and view live TV screens.',
    routeHint: '/patient-login · /my-tokens · /c/:slug/display',
    steps: [
      {
        title: 'Sign in with mobile OTP',
        detail: 'Visit /patient-login and verify your mobile number via OTP to access all active and past bookings at /my-tokens.',
      },
      {
        title: 'Track, reschedule, or cancel tokens',
        detail: 'View live queue position, receive automated pre-appointment reminders, reschedule to another open slot, or cancel if plans change.',
      },
      {
        title: 'Rate visits & raise support tickets',
        detail: 'Submit star ratings and comments after completed consultations, check in-app notifications, or open a support ticket if you need help.',
      },
      {
        title: 'Follow Waiting-Room TV Display',
        detail: 'Clinics display /c/:slug/display on waiting-room screens showing currently called tokens per OPD room, up-next queues, and optional voice announcements.',
      },
    ],
    screenshots: [
      {
        src: 'manual-screenshots/patient-portal-login.jpg',
        alt: 'Patient Portal passwordless Mobile OTP sign-in screen',
        caption: 'Patient Portal sign-in (/patient-login) using 6-digit Mobile OTP to view active and past tokens in My Tokens.',
      },
      {
        src: 'manual-screenshots/waiting-room-tv-display.jpg',
        alt: 'Waiting-Room TV Display showing active OPD rooms and next tokens',
        caption: 'High-contrast Waiting-Room TV Display (/c/:slug/display) with live OPD room status and up-next token queue.',
      },
    ],
    keywords: ['my tokens', 'patient portal', 'reminders', 'reschedule', 'cancel', 'feedback', 'tv display', 'waiting room'],
  },
];

// ── VERSION 1.0 DOCUMENT CONTENT ───────────────────────────────────────────

export type VersionCategoryKey =
  | 'super_admin'
  | 'clinic_opd'
  | 'doctor_portal'
  | 'patient_public'
  | 'communications'
  | 'reports_analytics'
  | 'security_governance';

export interface VersionFeatureModule {
  id: string;
  category: VersionCategoryKey;
  title: string;
  summary: string;
  capabilities: string[];
  routes?: string[];
}

export const VERSION_1_METADATA = {
  productName: 'DigiQ Healthcare Queue & OPD Platform',
  version: 'v1.0.0',
  releaseStatus: 'Production Baseline (v1.0)',
  architecture: 'React 19 + Vite + Tailwind · FastAPI (Python 3.12) · PostgreSQL + SQLAlchemy',
  apiVersion: 'OpenAPI 3.1 · REST JSON (/api)',
  timezone: 'IST (Asia/Kolkata) for OPD queues & daily reporting',
  portalsCount: '4 Role Portals + Public QR & TV Display',
};

export const VERSION_CATEGORIES: Array<{ key: VersionCategoryKey; label: string }> = [
  { key: 'super_admin', label: 'Super Admin' },
  { key: 'clinic_opd', label: 'Clinic & OPD' },
  { key: 'doctor_portal', label: 'Doctor Portal' },
  { key: 'patient_public', label: 'Patient & Public' },
  { key: 'communications', label: 'Communications' },
  { key: 'reports_analytics', label: 'Reports & Analytics' },
  { key: 'security_governance', label: 'Security & RBAC' },
];

export const VERSION_1_MODULES: VersionFeatureModule[] = [
  {
    id: 'v1-super-admin-ops',
    category: 'super_admin',
    title: 'Super Admin Operations & Dashboard',
    summary: 'Central command center for clinic lifecycle management, platform health metrics, subscription plans, and website lead capture.',
    capabilities: [
      'Operations & Security Dashboard with 14-day token trends, booking channel breakdown, and pending clinic queue',
      'Individual & Multi-Branch Group Clinic directory with approval, activation, suspension, and detail inspection',
      'Subscription Plans editor (pricing, billing cycle, doctor/branch limits, feature bullets) powering the public website',
      'Website Enquiries inbox with lead tracking and status management',
      'Specializations Master catalog and global Doctors directory',
    ],
    routes: ['/dashboard', '/clinics', '/plans', '/enquiries', '/doctors', '/specializations'],
  },
  {
    id: 'v1-support-feedback',
    category: 'super_admin',
    title: 'Support Desk & Feedback Moderation',
    summary: 'End-to-end issue resolution and verified patient rating moderation.',
    capabilities: [
      'Support ticket triage with priority, category, status lifecycle, and threaded replies',
      'Patient feedback moderation queue with star ratings, clinic/doctor attribution, and website carousel publishing controls',
      'Real-time in-app notification bell with unread counts and deep links',
    ],
    routes: ['/support-tickets', '/feedbacks', '/notifications'],
  },
  {
    id: 'v1-clinic-portal',
    category: 'clinic_opd',
    title: 'Clinic Portal & Multi-OPD Queue Engine',
    summary: 'Complete reception and clinic administration suite supporting single clinics and multi-branch hospital groups.',
    capabilities: [
      'Self-service clinic registration workflow with individual and multi-branch group support',
      'Doctor management with weekly shift schedules, consultation fees, and Doctor Portal invitations',
      'Multi-OPD room / cabin management and doctor-to-room assignment',
      'Live Queue console: call next token, start/complete consultation, mark no-show, walk-in/phone registration, and slot rescheduling',
      'OPD delay broadcast alerts and automated turn-approaching queue status updates',
      'Branded clinic & per-doctor QR code modal with full-URL high-resolution PNG poster export',
    ],
    routes: ['/register-clinic', '/clinic-login', '/clinic-portal'],
  },
  {
    id: 'v1-doctor-portal',
    category: 'doctor_portal',
    title: 'Doctor Portal & Multi-Clinic Practice',
    summary: 'Dedicated workspace for doctors to manage consultations across one or more affiliated clinics.',
    capabilities: [
      'Invitation-based account activation with secure password setup and Login OTP support',
      'Multi-clinic affiliation invitations and instant clinic context switcher',
      'Dedicated OPD queue screen for calling tokens and updating consultation statuses',
      'Patient visit history lookup and self-service password/profile management',
    ],
    routes: ['/doctor-activate', '/doctor-login', '/doctor-portal'],
  },
  {
    id: 'v1-patient-public',
    category: 'patient_public',
    title: 'Patient Booking, My Tokens & Waiting-Room TV',
    summary: 'Frictionless mobile-first patient journey from QR scan to cabin entry.',
    capabilities: [
      'Public marketing website with live pricing plans, interactive Patient Journey showcase, testimonials carousel, and demo enquiry form',
      'Public clinic (/c/:slug) and doctor (/c/:slug/doctors/:doctorId) QR booking pages plus Guest Booking flow',
      'Passwordless Mobile OTP authentication for My Tokens patient portal',
      'Live token status tracking, self-service appointment rescheduling & cancellation, notifications, feedback submission, and support tickets',
      'High-contrast Waiting-Room TV Display (/c/:slug/display) with auto-refresh, called-token highlight animation, and optional voice announcements',
    ],
    routes: ['/', '/c/:slug', '/c/:slug/display', '/guest-booking', '/patient-login', '/my-tokens'],
  },
  {
    id: 'v1-communications',
    category: 'communications',
    title: 'Multi-Channel Communications & Reminder Scheduler',
    summary: 'Configurable email and SMS messaging infrastructure with template management and delivery auditing.',
    capabilities: [
      'Communication Settings for email (SMTP/provider) and SMS gateway configuration with test dispatch',
      'Event-driven Email Templates and SMS Templates (with DLT ID support and dynamic variable placeholders)',
      'Automated background Appointment Reminder scheduler with configurable lead time, polling interval, and batch size',
      'Communication Logs recording dispatch status, channel, recipient, and error diagnostics',
    ],
    routes: ['/communication-settings', '/email-templates', '/sms-templates', '/communication-logs'],
  },
  {
    id: 'v1-reports',
    category: 'reports_analytics',
    title: 'Reports, Analytics & CSV Export',
    summary: 'Operational and executive reporting across Super Admin and Clinic Portals.',
    capabilities: [
      'Super Admin Reports & Analytics covering appointment throughput, clinic growth, doctor performance, and feedback ratings',
      'Clinic Portal analytics dashboard with date-range filters and branch comparisons',
      'Safe CSV export with formula-injection sanitization across all downloadable tables',
    ],
    routes: ['/reports-analytics', '/clinic-portal/reports'],
  },
  {
    id: 'v1-security',
    category: 'security_governance',
    title: 'Security, RBAC, Session Control & Documentation Hub',
    summary: 'Defense-in-depth security controls protecting all four portals and APIs.',
    capabilities: [
      'Role Master with granular per-module permissions (view, add, edit, status, download) and clinic scope enforcement (All, City, Pincode, Custom)',
      'Admin user invitation workflow with one-time password setup and reset tokens',
      'Argon2id password hashing, strong password policy, login rate limiting, and automatic account lockout after repeated failures',
      'HttpOnly session cookies per portal, double-submit CSRF tokens verified in constant time, and strict security/no-store headers',
      'Multi-device Active Sessions manager (revoke single device or logout all devices) and immutable Audit Logs + Login Attempt history',
      'In-app Admin Documentation Hub with User Manual, Version 1.0 Document, and authenticated live OpenAPI Explorer (no public Swagger in production)',
    ],
    routes: ['/role-master', '/admin-users', '/sessions', '/audit-logs', '/settings', '/documentation'],
  },
];
