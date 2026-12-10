import { Link } from 'wouter';
import { LegalPageLayout, type LegalSectionItem } from '@/components/legal-page-layout';

const SECTIONS: LegalSectionItem[] = [
  { id: 'acceptance', number: '01', title: 'Acceptance of Terms & Eligibility' },
  { id: 'platform-scope', number: '02', title: 'Platform Scope & Healthcare Disclaimer' },
  { id: 'clinic-obligations', number: '03', title: 'Clinic & Doctor Account Obligations' },
  { id: 'patient-booking', number: '04', title: 'Patient Accounts, OTP & Queue Tokens' },
  { id: 'data-protection', number: '05', title: 'Data Protection (GDPR & DPDP Act, 2023)' },
  { id: 'communications', number: '06', title: 'Transactional Communications' },
  { id: 'acceptable-use', number: '07', title: 'Acceptable Use & Prohibited Conduct' },
  { id: 'liability', number: '08', title: 'Availability, IP & Limitation of Liability' },
  { id: 'termination', number: '09', title: 'Suspension & Account Closure' },
  { id: 'governing-law', number: '10', title: 'Governing Law & Contact' },
];

export default function TermsAndConditionsPage() {
  return (
    <LegalPageLayout
      pageTitle="Terms & Conditions — DigiQ Healthcare Operations Platform"
      documentKind="terms"
      badge="Terms of Service"
      heading="Terms & Conditions"
      subtitle="The terms governing clinic registration, doctor portal access, patient accounts, and QR-based OPD slot booking on the DigiQ Healthcare Operations Platform."
      lastUpdated="December 10, 2026"
      sections={SECTIONS}
    >
      {/* 01 */}
      <section id="acceptance" className="scroll-mt-24 space-y-3">
        <h2 className="text-xl font-bold text-[#10214B]">01. Acceptance of Terms &amp; Eligibility</h2>
        <p className="text-[14.5px] leading-relaxed text-[#3B4B6B]">
          By registering a clinic, activating a doctor account, creating a patient account, or booking an OPD queue
          slot on the DigiQ Healthcare Operations Platform (&ldquo;DigiQ&rdquo;), you agree to be bound by these
          Terms &amp; Conditions and our{' '}
          <Link href="/privacy-policy" className="font-semibold text-[#087DE5] hover:underline">
            Privacy Policy
          </Link>
          .
        </p>
        <p className="text-[14.5px] leading-relaxed text-[#3B4B6B]">
          You must be at least 18 years old and legally competent to enter into a binding agreement to register an
          account. Parents or lawful guardians may book OPD tokens on behalf of minor patients using their own
          verified account.
        </p>
      </section>

      {/* 02 */}
      <section id="platform-scope" className="scroll-mt-24 space-y-3 border-t border-[#E8EFFB] pt-7">
        <h2 className="text-xl font-bold text-[#10214B]">
          02. Platform Scope &amp; Healthcare Disclaimer
        </h2>
        <p className="text-[14.5px] leading-relaxed text-[#3B4B6B]">
          DigiQ provides digital OPD queue orchestration, appointment slot scheduling, live token tracking, and
          automated operational notifications.{' '}
          <strong>
            DigiQ is not a hospital, clinic, or medical service provider and does not provide medical advice,
            diagnosis, or treatment.
          </strong>
        </p>
        <p className="text-[14.5px] leading-relaxed text-[#3B4B6B]">
          All clinical consultations, medical decisions, consultation fees, and patient care remain solely the
          responsibility of the registered healthcare clinic and its licensed doctors. In a medical emergency,
          patients should immediately contact local emergency services rather than relying on OPD queue tokens.
        </p>
      </section>

      {/* 03 */}
      <section id="clinic-obligations" className="scroll-mt-24 space-y-3 border-t border-[#E8EFFB] pt-7">
        <h2 className="text-xl font-bold text-[#10214B]">03. Clinic &amp; Doctor Account Obligations</h2>
        <ul className="list-disc space-y-1.5 pl-5 text-[14.5px] leading-relaxed text-[#3B4B6B]">
          <li>
            <strong>Accurate Registration:</strong> Clinics represent that all clinic details, branch addresses,
            doctor qualifications, and schedule configurations entered on DigiQ are accurate, lawful, and kept up
            to date.
          </li>
          <li>
            <strong>Account Security:</strong> Clinic administrators and doctors are responsible for safeguarding
            passwords, OTP credentials, and active device sessions, and for promptly revoking access when staff
            roles change.
          </li>
          <li>
            <strong>Independent Compliance:</strong> Clinics act as independent Data Fiduciaries / Controllers for
            patient care and must handle patient information accessed through DigiQ in compliance with applicable
            healthcare confidentiality rules, India&apos;s DPDP Act, 2023, and GDPR where applicable.
          </li>
        </ul>
      </section>

      {/* 04 */}
      <section id="patient-booking" className="scroll-mt-24 space-y-3 border-t border-[#E8EFFB] pt-7">
        <h2 className="text-xl font-bold text-[#10214B]">
          04. Patient Accounts, OTP Verification &amp; Queue Tokens
        </h2>
        <ul className="list-disc space-y-1.5 pl-5 text-[14.5px] leading-relaxed text-[#3B4B6B]">
          <li>
            <strong>Verified Mobile Identity:</strong> Patient sign-in and guest QR bookings require mobile number
            verification via 6-digit OTP to prevent fraudulent or duplicate bookings.
          </li>
          <li>
            <strong>Estimated Arrival Times:</strong> Queue positions and tentative arrival times displayed by
            DigiQ are real-time estimates based on average consultation durations. Actual consultation times may
            vary due to clinical urgencies, emergencies, or doctor schedule adjustments.
          </li>
          <li>
            <strong>Cancellations &amp; Rescheduling:</strong> Patients are encouraged to cancel unused tokens
            promptly so waiting slots remain available for other patients. Clinics may pause, reschedule, or close
            OPD queues when operationally necessary.
          </li>
        </ul>
      </section>

      {/* 05 */}
      <section id="data-protection" className="scroll-mt-24 space-y-3 border-t border-[#E8EFFB] pt-7">
        <h2 className="text-xl font-bold text-[#10214B]">
          05. Data Protection (GDPR &amp; India DPDP Act, 2023)
        </h2>
        <p className="text-[14.5px] leading-relaxed text-[#3B4B6B]">
          DigiQ collects and processes personal data strictly in accordance with our{' '}
          <Link href="/privacy-policy" className="font-semibold text-[#087DE5] hover:underline">
            Privacy Policy
          </Link>
          , the <strong>EU/UK General Data Protection Regulation (GDPR)</strong>, and{' '}
          <strong>India&apos;s Digital Personal Data Protection (DPDP) Act, 2023</strong>.
        </p>
        <p className="text-[14.5px] leading-relaxed text-[#3B4B6B]">
          Before any new clinic or patient account is created, DigiQ requires explicit affirmative consent via an
          unchecked consent checkbox and stores the UTC timestamp of your consent acceptance as an auditable
          compliance record. You may exercise your rights of access, correction, erasure, consent withdrawal,
          nomination, or grievance redressal at any time as detailed in the Privacy Policy.
        </p>
      </section>

      {/* 06 */}
      <section id="communications" className="scroll-mt-24 space-y-3 border-t border-[#E8EFFB] pt-7">
        <h2 className="text-xl font-bold text-[#10214B]">06. Transactional Communications</h2>
        <p className="text-[14.5px] leading-relaxed text-[#3B4B6B]">
          By registering or booking a token on DigiQ, you consent to receive essential transactional SMS and email
          communications necessary for the service, including OTP verification codes, booking confirmations,
          approaching queue turn reminders, schedule changes, and clinic/doctor operational summaries.
        </p>
      </section>

      {/* 07 */}
      <section id="acceptable-use" className="scroll-mt-24 space-y-3 border-t border-[#E8EFFB] pt-7">
        <h2 className="text-xl font-bold text-[#10214B]">07. Acceptable Use &amp; Prohibited Conduct</h2>
        <p className="text-[14.5px] leading-relaxed text-[#3B4B6B]">You agree not to:</p>
        <ul className="list-disc space-y-1.5 pl-5 text-[14.5px] leading-relaxed text-[#3B4B6B]">
          <li>Impersonate another person, clinic, or medical practitioner, or submit false booking details.</li>
          <li>Attempt to bypass OTP verification, rate limits, CSRF protections, or access controls.</li>
          <li>Use automated bots or scrapers to hoard appointment slots or disrupt clinic queue operations.</li>
          <li>Upload unlawful, defamatory, or malicious content in notes, feedback, or profile fields.</li>
        </ul>
      </section>

      {/* 08 */}
      <section id="liability" className="scroll-mt-24 space-y-3 border-t border-[#E8EFFB] pt-7">
        <h2 className="text-xl font-bold text-[#10214B]">
          08. Service Availability, Intellectual Property &amp; Limitation of Liability
        </h2>
        <p className="text-[14.5px] leading-relaxed text-[#3B4B6B]">
          All DigiQ software, trademarks, logos, interfaces, and documentation are the intellectual property of
          DigiQ or its licensors. While we strive for high availability, DigiQ is provided on an &ldquo;as
          is&rdquo; and &ldquo;as available&rdquo; basis and may occasionally undergo maintenance or experience
          telecom/SMS carrier delays outside our control.
        </p>
        <p className="text-[14.5px] leading-relaxed text-[#3B4B6B]">
          To the maximum extent permitted by applicable law, DigiQ shall not be liable for indirect, incidental, or
          consequential damages arising from clinic consultation delays, third-party telecom outages, or clinical
          outcomes.
        </p>
      </section>

      {/* 09 */}
      <section id="termination" className="scroll-mt-24 space-y-3 border-t border-[#E8EFFB] pt-7">
        <h2 className="text-xl font-bold text-[#10214B]">09. Suspension &amp; Account Closure</h2>
        <p className="text-[14.5px] leading-relaxed text-[#3B4B6B]">
          We may suspend or terminate access to accounts that violate these Terms, pose a security risk, or engage
          in abusive booking activity. You may request closure of your account or deletion of your personal data at
          any time by contacting our Grievance &amp; Support team.
        </p>
      </section>

      {/* 10 */}
      <section id="governing-law" className="scroll-mt-24 space-y-3 border-t border-[#E8EFFB] pt-7">
        <h2 className="text-xl font-bold text-[#10214B]">10. Governing Law &amp; Contact</h2>
        <p className="text-[14.5px] leading-relaxed text-[#3B4B6B]">
          These Terms &amp; Conditions are governed by the laws of India, without prejudice to mandatory consumer
          and data protection rights applicable under the EU/UK GDPR for residents of the EEA or United Kingdom.
        </p>
        <div className="rounded-2xl border border-[#DCE6F7] bg-[#F7FAFF] p-5 text-[14px] text-[#172B4D]">
          <div className="font-bold text-[#172C83]">Legal &amp; Compliance Contact — DigiQ</div>
          <p className="mt-1.5 text-[#3B4B6B]">
            For questions about these Terms &amp; Conditions or data protection compliance, contact{' '}
            <a href="mailto:onerooftech@gmail.com" className="font-semibold text-[#087DE5] hover:underline">
              onerooftech@gmail.com
            </a>
            .
          </p>
        </div>
      </section>
    </LegalPageLayout>
  );
}
