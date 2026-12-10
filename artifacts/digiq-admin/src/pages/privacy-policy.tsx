import { LegalPageLayout, type LegalSectionItem } from '@/components/legal-page-layout';

const SECTIONS: LegalSectionItem[] = [
  { id: 'overview', number: '01', title: 'Overview & Regulatory Scope' },
  { id: 'roles', number: '02', title: 'Data Fiduciary, Controller & Processor Roles' },
  { id: 'data-collected', number: '03', title: 'Personal Data We Collect' },
  { id: 'consent-notice', number: '04', title: 'Consent Notice & Purpose of Processing' },
  { id: 'retention', number: '05', title: 'Data Retention & Deletion' },
  { id: 'security', number: '06', title: 'Security Safeguards & Breach Notification' },
  { id: 'sharing', number: '07', title: 'Data Sharing & Cross-Border Transfers' },
  { id: 'rights', number: '08', title: 'Your Rights (GDPR & DPDP Act, 2023)' },
  { id: 'children', number: '09', title: 'Children & Minor Patients' },
  { id: 'grievance', number: '10', title: 'Grievance Redressal & DPO Contact' },
];

export default function PrivacyPolicyPage() {
  return (
    <LegalPageLayout
      pageTitle="Privacy Policy — DigiQ Healthcare Operations Platform"
      documentKind="privacy"
      badge="Privacy & Data Protection"
      heading="Privacy Policy"
      subtitle="How DigiQ collects, uses, protects, and governs personal data across our healthcare OPD queue management, clinic registration, and digital token booking platform under GDPR and India's Digital Personal Data Protection (DPDP) Act, 2023."
      lastUpdated="December 10, 2026"
      sections={SECTIONS}
    >
      {/* 01 */}
      <section id="overview" className="scroll-mt-24 space-y-3">
        <h2 className="text-xl font-bold text-[#10214B]">01. Overview &amp; Regulatory Scope</h2>
        <p className="text-[14.5px] leading-relaxed text-[#3B4B6B]">
          DigiQ Healthcare Operations Platform (&ldquo;DigiQ&rdquo;, &ldquo;we&rdquo;, &ldquo;us&rdquo;, or &ldquo;our&rdquo;) provides cloud-based
          outpatient department (OPD) queue management, doctor scheduling, QR-based appointment token booking,
          and operational communication tools for healthcare clinics, hospitals, doctors, and patients.
        </p>
        <p className="text-[14.5px] leading-relaxed text-[#3B4B6B]">
          We are committed to protecting personal data in compliance with applicable data protection laws,
          specifically including:
        </p>
        <ul className="list-disc space-y-1.5 pl-5 text-[14.5px] leading-relaxed text-[#3B4B6B]">
          <li>
            <strong>India&apos;s Digital Personal Data Protection Act, 2023 (DPDP Act, 2023)</strong> and rules
            notified thereunder, governing the processing of digital personal data of Data Principals in India.
          </li>
          <li>
            <strong>The General Data Protection Regulation (EU/UK GDPR)</strong>, where applicable to individuals
            located in the European Economic Area (EEA) or the United Kingdom.
          </li>
        </ul>
      </section>

      {/* 02 */}
      <section id="roles" className="scroll-mt-24 space-y-3 border-t border-[#E8EFFB] pt-7">
        <h2 className="text-xl font-bold text-[#10214B]">
          02. Data Fiduciary, Controller &amp; Processor Roles
        </h2>
        <div className="grid gap-4 sm:grid-cols-2">
          <div className="rounded-2xl border border-[#DCE6F7] bg-[#F8FAFE] p-4">
            <h3 className="text-sm font-bold text-[#172C83]">When DigiQ acts as Data Fiduciary / Controller</h3>
            <p className="mt-1.5 text-[13.5px] leading-relaxed text-[#4A5975]">
              For platform-level clinic administrator accounts, doctor portal accounts, patient portal accounts,
              OTP authentication records, consent timestamps, security audit logs, and website enquiries, DigiQ
              determines the purposes and means of processing as a Data Fiduciary (DPDP Act) / Data Controller (GDPR).
            </p>
          </div>
          <div className="rounded-2xl border border-[#CBEFF3] bg-[#F3FCFD] p-4">
            <h3 className="text-sm font-bold text-[#0A6E7B]">When DigiQ acts as Data Processor</h3>
            <p className="mt-1.5 text-[13.5px] leading-relaxed text-[#3B5962]">
              When a patient books an OPD slot with a specific registered clinic or doctor, that healthcare clinic
              acts as the primary Data Fiduciary / Controller for clinical scheduling and patient care records, and
              DigiQ processes queue token and visit coordination data on the clinic&apos;s instructions.
            </p>
          </div>
        </div>
      </section>

      {/* 03 */}
      <section id="data-collected" className="scroll-mt-24 space-y-3 border-t border-[#E8EFFB] pt-7">
        <h2 className="text-xl font-bold text-[#10214B]">03. Personal Data We Collect</h2>
        <p className="text-[14.5px] leading-relaxed text-[#3B4B6B]">
          We collect only the personal data strictly necessary for operating DigiQ&apos;s scheduling and queue
          services (data minimization):
        </p>
        <ul className="list-disc space-y-2 pl-5 text-[14.5px] leading-relaxed text-[#3B4B6B]">
          <li>
            <strong>Clinic &amp; Administrator Registration Data:</strong> Clinic name, clinic type (individual or
            group), mobile number, email address, branch details, address, pincode, city, state, country, hashed
            account password, and consent acceptance timestamp.
          </li>
          <li>
            <strong>Doctor Account &amp; Schedule Data:</strong> Full name, specialization, qualifications,
            contact details, consultation duration, OPD room assignments, and availability schedules.
          </li>
          <li>
            <strong>Patient Account &amp; Booking Data:</strong> Full name, mobile number, optional email address,
            optional age and gender, optional visit notes provided during slot booking, booked clinic/doctor/slot
            details, token numbers, queue status, and consent acceptance timestamp.
          </li>
          <li>
            <strong>Authentication &amp; Security Metadata:</strong> Hashed OTP verification challenges, session
            identifiers, device name, browser user-agent, IP address, and audit logs for account security and abuse
            prevention.
          </li>
        </ul>
      </section>

      {/* 04 */}
      <section id="consent-notice" className="scroll-mt-24 space-y-3 border-t border-[#E8EFFB] pt-7">
        <h2 className="text-xl font-bold text-[#10214B]">
          04. Consent Notice &amp; Purpose of Processing
        </h2>
        <p className="text-[14.5px] leading-relaxed text-[#3B4B6B]">
          In accordance with <strong>Section 5 and Section 6 of the DPDP Act, 2023</strong> and{' '}
          <strong>Article 6(1)(a) &amp; Article 7 of the GDPR</strong>, DigiQ obtains your free, specific,
          informed, unconditional, and unambiguous consent via an unchecked consent checkbox prior to creating any
          new clinic or patient account, and records the UTC timestamp of your acceptance.
        </p>
        <p className="text-[14.5px] leading-relaxed text-[#3B4B6B]">
          We process your personal data strictly for the following specified purposes:
        </p>
        <ul className="list-disc space-y-1.5 pl-5 text-[14.5px] leading-relaxed text-[#3B4B6B]">
          <li>Verifying your identity via SMS or email One-Time Passwords (OTP) and managing account sessions.</li>
          <li>Provisioning clinic, doctor, and patient accounts and enabling QR-code or portal OPD slot booking.</li>
          <li>Generating live queue tokens, estimating consultation arrival times, and sending transactional booking confirmations, reminders, and queue turn alerts.</li>
          <li>Preventing fraud, unauthorized access, duplicate spam bookings, and maintaining platform security audit trails.</li>
          <li>Complying with applicable legal, regulatory, and healthcare record-keeping obligations.</li>
        </ul>
        <p className="text-[13.5px] leading-relaxed text-[#5F6F86]">
          Where applicable under GDPR, we may also rely on contractual necessity (Art. 6(1)(b)) to deliver
          requested booking services, legal obligation (Art. 6(1)(c)), or legitimate interests (Art. 6(1)(f)) for
          network and information security.
        </p>
      </section>

      {/* 05 */}
      <section id="retention" className="scroll-mt-24 space-y-3 border-t border-[#E8EFFB] pt-7">
        <h2 className="text-xl font-bold text-[#10214B]">05. Data Retention &amp; Deletion</h2>
        <p className="text-[14.5px] leading-relaxed text-[#3B4B6B]">
          We retain personal data only for as long as necessary to fulfil the purposes for which it was collected
          or as required by applicable law (DPDP Act Section 8(7) and GDPR Art. 5(1)(e)):
        </p>
        <ul className="list-disc space-y-1.5 pl-5 text-[14.5px] leading-relaxed text-[#3B4B6B]">
          <li>
            <strong>Account Profiles:</strong> Retained while your clinic, doctor, or patient account remains
            active, and deleted or anonymized within a reasonable period after account closure or a verified
            erasure request unless statutory retention applies.
          </li>
          <li>
            <strong>OTP Challenges &amp; Sessions:</strong> Short-lived verification codes expire automatically
            within minutes; expired session records are periodically purged.
          </li>
          <li>
            <strong>Booking, Consent &amp; Security Audit Records:</strong> Retained for the duration needed to
            support clinic operational history, resolve disputes, and demonstrate regulatory compliance.
          </li>
        </ul>
      </section>

      {/* 06 */}
      <section id="security" className="scroll-mt-24 space-y-3 border-t border-[#E8EFFB] pt-7">
        <h2 className="text-xl font-bold text-[#10214B]">
          06. Security Safeguards &amp; Breach Notification
        </h2>
        <p className="text-[14.5px] leading-relaxed text-[#3B4B6B]">
          We implement reasonable technical and organizational security safeguards to prevent personal data breaches,
          including TLS encryption in transit, strong password hashing, hashed OTP and session tokens, CSRF
          protection, role-based access controls, brute-force lockouts, and immutable audit logging.
        </p>
        <p className="text-[14.5px] leading-relaxed text-[#3B4B6B]">
          In the event of a personal data breach, DigiQ will notify affected Data Principals / Data Subjects and
          relevant authorities — including the Data Protection Board of India under Section 8(6) of the DPDP Act,
          2023 and applicable EU/UK supervisory authorities under Articles 33–34 of the GDPR — within statutory
          timelines.
        </p>
      </section>

      {/* 07 */}
      <section id="sharing" className="scroll-mt-24 space-y-3 border-t border-[#E8EFFB] pt-7">
        <h2 className="text-xl font-bold text-[#10214B]">
          07. Data Sharing &amp; Cross-Border Transfers
        </h2>
        <p className="text-[14.5px] leading-relaxed text-[#3B4B6B]">
          We do <strong>not</strong> sell personal data or use patient health booking records for third-party
          advertising. Personal data is shared strictly on a need-to-know basis with:
        </p>
        <ul className="list-disc space-y-1.5 pl-5 text-[14.5px] leading-relaxed text-[#3B4B6B]">
          <li>
            <strong>The Healthcare Clinic &amp; Doctor You Book With:</strong> To manage your OPD queue position
            and consultation.
          </li>
          <li>
            <strong>Authorized Infrastructure &amp; Communication Processors:</strong> Cloud hosting, database,
            SMS/OTP gateway, and transactional email providers bound by confidentiality and data processing
            agreements.
          </li>
          <li>
            <strong>Legal &amp; Regulatory Authorities:</strong> Where disclosure is strictly required by law,
            court order, or statutory authority.
          </li>
        </ul>
        <p className="text-[14.5px] leading-relaxed text-[#3B4B6B]">
          Where personal data is transferred across borders, we ensure appropriate safeguards in compliance with
          GDPR Chapter V (such as Standard Contractual Clauses) and restrictions notified by the Central Government
          under Section 16 of the DPDP Act, 2023.
        </p>
      </section>

      {/* 08 */}
      <section id="rights" className="scroll-mt-24 space-y-3 border-t border-[#E8EFFB] pt-7">
        <h2 className="text-xl font-bold text-[#10214B]">
          08. Your Rights (GDPR &amp; DPDP Act, 2023)
        </h2>
        <p className="text-[14.5px] leading-relaxed text-[#3B4B6B]">
          Depending on your jurisdiction, you have the following rights regarding your personal data:
        </p>
        <ul className="list-disc space-y-1.5 pl-5 text-[14.5px] leading-relaxed text-[#3B4B6B]">
          <li>
            <strong>Right to Access / Information:</strong> Obtain confirmation and a summary of personal data
            processed about you, processing activities, and identities of processors with whom it is shared.
          </li>
          <li>
            <strong>Right to Correction &amp; Completion:</strong> Request rectification, completion, or updating
            of inaccurate or incomplete personal data.
          </li>
          <li>
            <strong>Right to Erasure (&ldquo;Right to be Forgotten&rdquo;):</strong> Request deletion of your
            personal data when it is no longer necessary for the purpose collected, subject to legal retention
            requirements.
          </li>
          <li>
            <strong>Right to Withdraw Consent:</strong> Withdraw your consent at any time as easily as it was
            given. Withdrawal does not affect the lawfulness of processing carried out prior to withdrawal.
          </li>
          <li>
            <strong>Right to Data Portability, Restriction &amp; Objection (GDPR):</strong> Receive your personal
            data in a structured, machine-readable format or restrict/object to certain processing.
          </li>
          <li>
            <strong>Right to Grievance Redressal &amp; Right to Nominate (DPDP Act, 2023):</strong> Lodge a
            grievance with our Grievance Officer and nominate another individual to exercise your rights in the
            event of death or incapacity (Section 14).
          </li>
        </ul>
      </section>

      {/* 09 */}
      <section id="children" className="scroll-mt-24 space-y-3 border-t border-[#E8EFFB] pt-7">
        <h2 className="text-xl font-bold text-[#10214B]">09. Children &amp; Minor Patients</h2>
        <p className="text-[14.5px] leading-relaxed text-[#3B4B6B]">
          In compliance with Section 9 of the DPDP Act, 2023 (individuals under 18 years of age) and Article 8 of
          the GDPR, DigiQ accounts must be created by adults or by a parent/lawful guardian booking on behalf of a
          minor patient. We do not engage in behavioural monitoring or targeted advertising directed at children.
        </p>
      </section>

      {/* 10 */}
      <section id="grievance" className="scroll-mt-24 space-y-3 border-t border-[#E8EFFB] pt-7">
        <h2 className="text-xl font-bold text-[#10214B]">
          10. Grievance Redressal &amp; Data Protection Contact
        </h2>
        <p className="text-[14.5px] leading-relaxed text-[#3B4B6B]">
          To exercise any of your GDPR or DPDP Act, 2023 rights, withdraw consent, or raise a privacy concern,
          please contact our Data Protection &amp; Grievance Officer:
        </p>
        <div className="rounded-2xl border border-[#DCE6F7] bg-[#F7FAFF] p-5 text-[14px] text-[#172B4D]">
          <div className="font-bold text-[#172C83]">Data Protection &amp; Grievance Officer — DigiQ</div>
          <div className="mt-2 space-y-1 text-[#3B4B6B]">
            <p>
              <strong>Email:</strong>{' '}
              <a href="mailto:onerooftech@gmail.com" className="font-semibold text-[#087DE5] hover:underline">
                onerooftech@gmail.com
              </a>
            </p>
            <p>
              <strong>Response Timeline:</strong> We acknowledge privacy and grievance requests promptly and
              resolve them within the statutory periods prescribed under the DPDP Act, 2023 and GDPR (generally
              within 30 days).
            </p>
            <p className="pt-1 text-xs text-[#5F6F86]">
              If your concern remains unresolved, you retain the right to lodge a complaint with the Data
              Protection Board of India (under the DPDP Act, 2023) or your local EU/UK Data Protection Supervisory
              Authority (under GDPR).
            </p>
          </div>
        </div>
      </section>
    </LegalPageLayout>
  );
}
