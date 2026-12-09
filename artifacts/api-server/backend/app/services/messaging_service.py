import json
import logging
import re
import smtplib
import ssl
from dataclasses import dataclass
from email.mime.multipart import MIMEMultipart
from email.mime.text import MIMEText
from email.utils import formataddr

import httpx
from sqlalchemy.orm import Session

from app.models import CommunicationChannelSetting, CommunicationTemplate

logger = logging.getLogger("digiq.messaging")

DEFAULT_CLINIC_REG_EMAIL_HTML = """<!DOCTYPE html>
<html lang="en">
<head>
  <meta charset="UTF-8" />
  <meta name="viewport" content="width=device-width, initial-scale=1.0" />
  <title>DigiQ Clinic Registration OTP</title>
</head>
<body style="margin:0;padding:0;background-color:#F4F7FC;font-family:-apple-system,BlinkMacSystemFont,'Segoe UI',Roboto,Helvetica,Arial,sans-serif;color:#172B4D;">
  <table role="presentation" width="100%" cellspacing="0" cellpadding="0" style="background-color:#F4F7FC;padding:32px 16px;">
    <tr>
      <td align="center">
        <table role="presentation" width="100%" cellspacing="0" cellpadding="0" style="max-width:560px;background-color:#FFFFFF;border-radius:16px;border:1px solid #E2EAF6;overflow:hidden;box-shadow:0 12px 32px -16px rgba(16,35,93,0.16);">
          <tr>
            <td style="background:linear-gradient(135deg,#10235D 0%,#172C83 58%,#087DE5 100%);padding:26px 32px;text-align:center;">
              <div style="font-size:22px;font-weight:800;letter-spacing:-0.02em;color:#FFFFFF;">DigiQ Doctors</div>
              <div style="margin-top:4px;font-size:11px;font-weight:600;letter-spacing:0.16em;text-transform:uppercase;color:#9DEAF2;">Clinic Onboarding Verification</div>
            </td>
          </tr>
          <tr>
            <td style="padding:32px;">
              <p style="margin:0 0 12px;font-size:15px;line-height:1.6;color:#172B4D;">Hello <strong>{{clinic_name}}</strong>,</p>
              <p style="margin:0 0 24px;font-size:14px;line-height:1.65;color:#4A5975;">
                Thank you for starting your clinic registration on <strong>DigiQ Doctors</strong>. Use the one-time verification code below to confirm your email address and continue onboarding.
              </p>
              <div style="margin:0 0 24px;padding:20px;border-radius:14px;background-color:#F0F6FF;border:1px solid #C8DDF8;text-align:center;">
                <div style="font-size:11px;font-weight:700;letter-spacing:0.14em;text-transform:uppercase;color:#315CEB;margin-bottom:8px;">Your Verification OTP</div>
                <div style="font-family:'SFMono-Regular',Consolas,'Liberation Mono',Menlo,monospace;font-size:34px;font-weight:800;letter-spacing:0.24em;color:#10235D;">{{otp}}</div>
              </div>
              <p style="margin:0 0 10px;font-size:13px;line-height:1.6;color:#4A5975;">
                This code is valid for <strong>{{expiry_minutes}} minutes</strong>. For your security, please do not share this OTP with anyone.
              </p>
              <p style="margin:0;font-size:12px;line-height:1.6;color:#718096;">
                If you did not request this clinic registration, you can safely ignore this email.
              </p>
            </td>
          </tr>
          <tr>
            <td style="background-color:#F8FAFE;border-top:1px solid #E6ECF7;padding:18px 32px;text-align:center;font-size:11px;color:#718096;">
              DigiQ Healthcare Operations Platform · Know. Plan. Arrive. Consult.
            </td>
          </tr>
        </table>
      </td>
    </tr>
  </table>
</body>
</html>"""

DEFAULT_CLINIC_WELCOME_EMAIL_HTML = """<!DOCTYPE html>
<html lang="en">
<head>
  <meta charset="UTF-8" />
  <meta name="viewport" content="width=device-width, initial-scale=1.0" />
  <title>Welcome to DigiQ</title>
</head>
<body style="margin:0;padding:0;background-color:#F4F7FC;font-family:-apple-system,BlinkMacSystemFont,'Segoe UI',Roboto,Helvetica,Arial,sans-serif;color:#172B4D;">
  <table role="presentation" width="100%" cellspacing="0" cellpadding="0" style="background-color:#F4F7FC;padding:32px 16px;">
    <tr>
      <td align="center">
        <table role="presentation" width="100%" cellspacing="0" cellpadding="0" style="max-width:560px;background-color:#FFFFFF;border-radius:16px;border:1px solid #E2EAF6;overflow:hidden;box-shadow:0 12px 32px -16px rgba(16,35,93,0.16);">
          <tr>
            <td style="background:linear-gradient(135deg,#10235D 0%,#172C83 58%,#087DE5 100%);padding:28px 32px;text-align:center;">
              <div style="font-size:22px;font-weight:800;letter-spacing:-0.02em;color:#FFFFFF;">Welcome to DigiQ</div>
              <div style="margin-top:4px;font-size:11px;font-weight:600;letter-spacing:0.16em;text-transform:uppercase;color:#9DEAF2;">Your Clinic Account Is Ready</div>
            </td>
          </tr>
          <tr>
            <td style="padding:32px;">
              <p style="margin:0 0 12px;font-size:15px;line-height:1.6;color:#172B4D;">Hello <strong>{{clinic_name}}</strong>,</p>
              <p style="margin:0 0 20px;font-size:14px;line-height:1.65;color:#4A5975;">
                Welcome to <strong>DigiQ</strong>! Your clinic has been successfully registered with the unique portal handle <strong>{{clinic_slug}}</strong>.
              </p>
              <div style="margin:0 0 22px;padding:18px 20px;border-radius:14px;background-color:#F0F6FF;border:1px solid #C8DDF8;">
                <div style="font-size:11px;font-weight:700;letter-spacing:0.12em;text-transform:uppercase;color:#315CEB;margin-bottom:10px;">Next Steps to Go Live</div>
                <p style="margin:0 0 8px;font-size:13px;line-height:1.6;color:#172B4D;">1. Log in to your Clinic Portal using your registered credentials.</p>
                <p style="margin:0 0 8px;font-size:13px;line-height:1.6;color:#172B4D;">2. Add doctors and configure consultation schedules.</p>
                <p style="margin:0;font-size:13px;line-height:1.6;color:#172B4D;">3. Generate your clinic QR code to share with patients for effortless queue booking.</p>
              </div>
              <div style="margin:0 0 24px;text-align:center;">
                <a href="{{login_url}}" style="display:inline-block;padding:13px 28px;border-radius:10px;background-color:#172C83;color:#FFFFFF;font-size:14px;font-weight:700;text-decoration:none;">Log In to Clinic Portal</a>
              </div>
              <p style="margin:0;font-size:12px;line-height:1.6;color:#718096;">
                If the button above does not work, copy and paste this link into your browser: {{login_url}}
              </p>
            </td>
          </tr>
          <tr>
            <td style="background-color:#F8FAFE;border-top:1px solid #E6ECF7;padding:18px 32px;text-align:center;font-size:11px;color:#718096;">
              DigiQ Healthcare Operations Platform · Know. Plan. Arrive. Consult.
            </td>
          </tr>
        </table>
      </td>
    </tr>
  </table>
</body>
</html>"""

DEFAULT_CLINIC_REG_SMS_BODY = (
    "Your DigiQ Clinic Registration OTP is {{otp}}. "
    "Valid for {{expiry_minutes}} minutes. Do not share this code with anyone. - DigiQ Doctors"
)

DEFAULT_CLINIC_LOGIN_SMS_BODY = (
    "Your DigiQ Clinic Portal login OTP for {{clinic_name}} is {{otp}}. "
    "Valid for {{expiry_minutes}} minutes. Do not share this code with anyone. - DigiQ Doctors"
)

DEFAULT_CLINIC_PASSWORD_RESET_SMS_BODY = (
    "Your DigiQ password reset OTP for {{clinic_name}} is {{otp}}. "
    "Valid for {{expiry_minutes}} minutes. If you did not request this, ignore this SMS. - DigiQ Doctors"
)

DEFAULT_PATIENT_LOGIN_SMS_BODY = (
    "Your DigiQ Patient Portal sign-in OTP is {{otp}}. "
    "Valid for {{expiry_minutes}} minutes. Do not share this code with anyone. - DigiQ Doctors"
)

DEFAULT_PATIENT_GUEST_BOOKING_SMS_BODY = (
    "Your DigiQ booking verification OTP is {{otp}}. "
    "Valid for {{expiry_minutes}} minutes. Do not share this code with anyone. - DigiQ Doctors"
)

DEFAULT_SUPPORT_TICKET_REPLIED_SMS_BODY = (
    "DigiQ Support: {{responder_name}} replied to ticket {{ticket_number}} ({{ticket_subject}}). "
    "Sign in to DigiQ to view the reply."
)

DEFAULT_SUPPORT_TICKET_RESOLVED_SMS_BODY = (
    "DigiQ Support: Ticket {{ticket_number}} ({{ticket_subject}}) has been marked resolved by {{responder_name}}. - DigiQ"
)

DEFAULT_DOCTOR_PORTAL_INVITE_SMS_BODY = (
    "Hello Dr. {{doctor_name}}, {{clinic_name}} has invited you to activate your DigiQ Doctor Portal. "
    "Complete setup here: {{setup_url}} - DigiQ Doctors"
)

DEFAULT_DOCTOR_CLINIC_LINKED_SMS_BODY = (
    "Hello Dr. {{doctor_name}}, {{clinic_name}} has added you as a doctor on DigiQ. "
    "Sign in to your Doctor Portal to accept the invitation: {{login_url}} - DigiQ Doctors"
)

DEFAULT_DOCTOR_ACTIVATION_OTP_SMS_BODY = (
    "Your DigiQ Doctor Portal activation OTP is {{otp}}. "
    "Valid for {{expiry_minutes}} minutes. Do not share this code with anyone. - DigiQ Doctors"
)

DEFAULT_DOCTOR_PASSWORD_RESET_OTP_SMS_BODY = (
    "Your DigiQ Doctor Portal password reset OTP is {{otp}}. "
    "Valid for {{expiry_minutes}} minutes. If you did not request this, ignore this SMS. - DigiQ Doctors"
)

DEFAULT_DOCTOR_PORTAL_INVITE_EMAIL_HTML = """<!DOCTYPE html>
<html lang="en">
<head>
  <meta charset="UTF-8" />
  <meta name="viewport" content="width=device-width, initial-scale=1.0" />
  <title>Activate Your DigiQ Doctor Portal</title>
</head>
<body style="margin:0;padding:0;background-color:#F4F7FC;font-family:-apple-system,BlinkMacSystemFont,'Segoe UI',Roboto,Helvetica,Arial,sans-serif;color:#172B4D;">
  <table role="presentation" width="100%" cellspacing="0" cellpadding="0" style="background-color:#F4F7FC;padding:32px 16px;">
    <tr>
      <td align="center">
        <table role="presentation" width="100%" cellspacing="0" cellpadding="0" style="max-width:560px;background-color:#FFFFFF;border-radius:16px;border:1px solid #E2EAF6;overflow:hidden;box-shadow:0 12px 32px -16px rgba(16,35,93,0.16);">
          <tr>
            <td style="background:linear-gradient(135deg,#10235D 0%,#172C83 58%,#087DE5 100%);padding:26px 32px;text-align:center;">
              <div style="font-size:22px;font-weight:800;letter-spacing:-0.02em;color:#FFFFFF;">DigiQ Doctor Portal</div>
              <div style="margin-top:4px;font-size:11px;font-weight:600;letter-spacing:0.16em;text-transform:uppercase;color:#9DEAF2;">Account Activation Invite</div>
            </td>
          </tr>
          <tr>
            <td style="padding:32px;">
              <p style="margin:0 0 12px;font-size:15px;line-height:1.6;color:#172B4D;">Hello <strong>{{doctor_name}}</strong>,</p>
              <p style="margin:0 0 22px;font-size:14px;line-height:1.65;color:#4A5975;">
                <strong>{{clinic_name}}</strong> has invited you to activate your <strong>DigiQ Doctor Portal</strong> account. Verify your mobile number via OTP and set a password to manage your OPD queues, consultation slots, unavailabilities, and patient lists across all your clinics.
              </p>
              <div style="margin:0 0 24px;text-align:center;">
                <a href="{{setup_url}}" style="display:inline-block;padding:13px 28px;border-radius:10px;background-color:#172C83;color:#FFFFFF;font-size:14px;font-weight:700;text-decoration:none;">Activate Doctor Account</a>
              </div>
              <p style="margin:0;font-size:12px;line-height:1.6;color:#718096;word-break:break-all;">
                If the button above does not work, copy and paste this link into your browser: {{setup_url}}
              </p>
            </td>
          </tr>
          <tr>
            <td style="background-color:#F8FAFE;border-top:1px solid #E6ECF7;padding:18px 32px;text-align:center;font-size:11px;color:#718096;">
              DigiQ Healthcare Operations Platform · Know. Plan. Arrive. Consult.
            </td>
          </tr>
        </table>
      </td>
    </tr>
  </table>
</body>
</html>"""

DEFAULT_SUPPORT_TICKET_REPLIED_EMAIL_HTML = """<!DOCTYPE html>
<html lang="en">
<head>
  <meta charset="UTF-8" />
  <meta name="viewport" content="width=device-width, initial-scale=1.0" />
  <title>New Reply on Support Ticket {{ticket_number}}</title>
</head>
<body style="margin:0;padding:0;background-color:#F4F7FC;font-family:-apple-system,BlinkMacSystemFont,'Segoe UI',Roboto,Helvetica,Arial,sans-serif;color:#172B4D;">
  <table role="presentation" width="100%" cellspacing="0" cellpadding="0" style="background-color:#F4F7FC;padding:32px 16px;">
    <tr>
      <td align="center">
        <table role="presentation" width="100%" cellspacing="0" cellpadding="0" style="max-width:560px;background-color:#FFFFFF;border-radius:16px;border:1px solid #E2EAF6;overflow:hidden;box-shadow:0 12px 32px -16px rgba(16,35,93,0.16);">
          <tr>
            <td style="background:linear-gradient(135deg,#10235D 0%,#172C83 58%,#087DE5 100%);padding:26px 32px;text-align:center;">
              <div style="font-size:22px;font-weight:800;letter-spacing:-0.02em;color:#FFFFFF;">DigiQ Support</div>
              <div style="margin-top:4px;font-size:11px;font-weight:600;letter-spacing:0.16em;text-transform:uppercase;color:#9DEAF2;">Ticket Update · {{ticket_number}}</div>
            </td>
          </tr>
          <tr>
            <td style="padding:32px;">
              <p style="margin:0 0 12px;font-size:15px;line-height:1.6;color:#172B4D;">Hello <strong>{{recipient_name}}</strong>,</p>
              <p style="margin:0 0 20px;font-size:14px;line-height:1.65;color:#4A5975;">
                <strong>{{responder_name}}</strong> posted a new reply on your support ticket <strong>{{ticket_number}}</strong> ({{category_label}}): <strong>{{ticket_subject}}</strong>.
              </p>
              <div style="margin:0 0 24px;padding:18px 20px;border-radius:14px;background-color:#F0F6FF;border:1px solid #C8DDF8;">
                <div style="font-size:11px;font-weight:700;letter-spacing:0.12em;text-transform:uppercase;color:#315CEB;margin-bottom:8px;">Latest Reply</div>
                <p style="margin:0;font-size:14px;line-height:1.6;color:#172B4D;white-space:pre-line;">{{reply_preview}}</p>
              </div>
              <div style="margin:0 0 24px;text-align:center;">
                <a href="{{portal_url}}" style="display:inline-block;padding:13px 28px;border-radius:10px;background-color:#172C83;color:#FFFFFF;font-size:14px;font-weight:700;text-decoration:none;">View Ticket in DigiQ</a>
              </div>
              <p style="margin:0;font-size:12px;line-height:1.6;color:#718096;word-break:break-all;">
                If the button above does not work, copy and paste this link into your browser: {{portal_url}}
              </p>
            </td>
          </tr>
          <tr>
            <td style="background-color:#F8FAFE;border-top:1px solid #E6ECF7;padding:18px 32px;text-align:center;font-size:11px;color:#718096;">
              DigiQ Healthcare Operations Platform · Know. Plan. Arrive. Consult.
            </td>
          </tr>
        </table>
      </td>
    </tr>
  </table>
</body>
</html>"""

DEFAULT_SUPPORT_TICKET_RESOLVED_EMAIL_HTML = """<!DOCTYPE html>
<html lang="en">
<head>
  <meta charset="UTF-8" />
  <meta name="viewport" content="width=device-width, initial-scale=1.0" />
  <title>Support Ticket {{ticket_number}} Resolved</title>
</head>
<body style="margin:0;padding:0;background-color:#F4F7FC;font-family:-apple-system,BlinkMacSystemFont,'Segoe UI',Roboto,Helvetica,Arial,sans-serif;color:#172B4D;">
  <table role="presentation" width="100%" cellspacing="0" cellpadding="0" style="background-color:#F4F7FC;padding:32px 16px;">
    <tr>
      <td align="center">
        <table role="presentation" width="100%" cellspacing="0" cellpadding="0" style="max-width:560px;background-color:#FFFFFF;border-radius:16px;border:1px solid #E2EAF6;overflow:hidden;box-shadow:0 12px 32px -16px rgba(16,35,93,0.16);">
          <tr>
            <td style="background:linear-gradient(135deg,#10235D 0%,#172C83 58%,#087DE5 100%);padding:26px 32px;text-align:center;">
              <div style="font-size:22px;font-weight:800;letter-spacing:-0.02em;color:#FFFFFF;">DigiQ Support</div>
              <div style="margin-top:4px;font-size:11px;font-weight:600;letter-spacing:0.16em;text-transform:uppercase;color:#9DEAF2;">Ticket Resolved · {{ticket_number}}</div>
            </td>
          </tr>
          <tr>
            <td style="padding:32px;">
              <p style="margin:0 0 12px;font-size:15px;line-height:1.6;color:#172B4D;">Hello <strong>{{recipient_name}}</strong>,</p>
              <p style="margin:0 0 20px;font-size:14px;line-height:1.65;color:#4A5975;">
                Your support ticket <strong>{{ticket_number}}</strong> ({{category_label}}) — <strong>{{ticket_subject}}</strong> — has been marked as resolved by <strong>{{responder_name}}</strong>.
              </p>
              <div style="margin:0 0 24px;padding:16px 20px;border-radius:14px;background-color:#ECFDF5;border:1px solid #A7F3D0;">
                <div style="font-size:11px;font-weight:700;letter-spacing:0.12em;text-transform:uppercase;color:#047857;margin-bottom:6px;">Status: Resolved</div>
                <p style="margin:0;font-size:13.5px;line-height:1.6;color:#065F46;">
                  You can review the full conversation history anytime in DigiQ. If you need further assistance, feel free to raise a new support ticket.
                </p>
              </div>
              <div style="margin:0 0 24px;text-align:center;">
                <a href="{{portal_url}}" style="display:inline-block;padding:13px 28px;border-radius:10px;background-color:#172C83;color:#FFFFFF;font-size:14px;font-weight:700;text-decoration:none;">View Ticket in DigiQ</a>
              </div>
              <p style="margin:0;font-size:12px;line-height:1.6;color:#718096;word-break:break-all;">
                If the button above does not work, copy and paste this link into your browser: {{portal_url}}
              </p>
            </td>
          </tr>
          <tr>
            <td style="background-color:#F8FAFE;border-top:1px solid #E6ECF7;padding:18px 32px;text-align:center;font-size:11px;color:#718096;">
              DigiQ Healthcare Operations Platform · Know. Plan. Arrive. Consult.
            </td>
          </tr>
        </table>
      </td>
    </tr>
  </table>
</body>
</html>"""

DEFAULT_CLINIC_PASSWORD_RESET_EMAIL_HTML = """<!DOCTYPE html>
<html lang="en">
<head>
  <meta charset="UTF-8" />
  <meta name="viewport" content="width=device-width, initial-scale=1.0" />
  <title>Reset Your DigiQ Clinic Password</title>
</head>
<body style="margin:0;padding:0;background-color:#F4F7FC;font-family:-apple-system,BlinkMacSystemFont,'Segoe UI',Roboto,Helvetica,Arial,sans-serif;color:#172B4D;">
  <table role="presentation" width="100%" cellspacing="0" cellpadding="0" style="background-color:#F4F7FC;padding:32px 16px;">
    <tr>
      <td align="center">
        <table role="presentation" width="100%" cellspacing="0" cellpadding="0" style="max-width:560px;background-color:#FFFFFF;border-radius:16px;border:1px solid #E2EAF6;overflow:hidden;box-shadow:0 12px 32px -16px rgba(16,35,93,0.16);">
          <tr>
            <td style="background:linear-gradient(135deg,#10235D 0%,#172C83 58%,#087DE5 100%);padding:26px 32px;text-align:center;">
              <div style="font-size:22px;font-weight:800;letter-spacing:-0.02em;color:#FFFFFF;">DigiQ Doctors</div>
              <div style="margin-top:4px;font-size:11px;font-weight:600;letter-spacing:0.16em;text-transform:uppercase;color:#9DEAF2;">Clinic Account Security</div>
            </td>
          </tr>
          <tr>
            <td style="padding:32px;">
              <p style="margin:0 0 12px;font-size:15px;line-height:1.6;color:#172B4D;">Hello <strong>{{clinic_name}}</strong>,</p>
              <p style="margin:0 0 22px;font-size:14px;line-height:1.65;color:#4A5975;">
                We received a request to reset the password for your <strong>DigiQ Clinic Portal</strong> account. Click the button below to choose a new password.
              </p>
              <div style="margin:0 0 24px;text-align:center;">
                <a href="{{reset_url}}" style="display:inline-block;padding:13px 28px;border-radius:10px;background-color:#172C83;color:#FFFFFF;font-size:14px;font-weight:700;text-decoration:none;">Reset Clinic Password</a>
              </div>
              <div style="margin:0 0 20px;padding:14px 16px;border-radius:12px;background-color:#F0F6FF;border:1px solid #C8DDF8;font-size:12.5px;line-height:1.6;color:#334155;">
                This password reset link is valid for <strong>{{expiry_minutes}} minutes</strong> and can only be used once. Completing a reset will sign out all existing clinic sessions for your protection.
              </div>
              <p style="margin:0 0 10px;font-size:12px;line-height:1.6;color:#718096;word-break:break-all;">
                If the button above does not work, copy and paste this link into your browser: {{reset_url}}
              </p>
              <p style="margin:0;font-size:12px;line-height:1.6;color:#718096;">
                If you did not request a password reset, you can safely ignore this email — your password will remain unchanged.
              </p>
            </td>
          </tr>
          <tr>
            <td style="background-color:#F8FAFE;border-top:1px solid #E6ECF7;padding:18px 32px;text-align:center;font-size:11px;color:#718096;">
              DigiQ Healthcare Operations Platform · Know. Plan. Arrive. Consult.
            </td>
          </tr>
        </table>
      </td>
    </tr>
  </table>
</body>
</html>"""

DEFAULT_BRANCH_CREDENTIALS_EMAIL_HTML = """<!DOCTYPE html>
<html lang="en">
<head>
  <meta charset="UTF-8" />
  <meta name="viewport" content="width=device-width, initial-scale=1.0" />
  <title>Your DigiQ Clinic Portal Login Credentials</title>
</head>
<body style="margin:0;padding:0;background-color:#F4F7FC;font-family:-apple-system,BlinkMacSystemFont,'Segoe UI',Roboto,Helvetica,Arial,sans-serif;color:#172B4D;">
  <table role="presentation" width="100%" cellspacing="0" cellpadding="0" style="background-color:#F4F7FC;padding:32px 16px;">
    <tr>
      <td align="center">
        <table role="presentation" width="100%" cellspacing="0" cellpadding="0" style="max-width:560px;background-color:#FFFFFF;border-radius:16px;border:1px solid #E2EAF6;overflow:hidden;box-shadow:0 12px 32px -16px rgba(16,35,93,0.16);">
          <tr>
            <td style="background:linear-gradient(135deg,#10235D 0%,#172C83 58%,#087DE5 100%);padding:26px 32px;text-align:center;">
              <div style="font-size:22px;font-weight:800;letter-spacing:-0.02em;color:#FFFFFF;">DigiQ Doctors</div>
              <div style="margin-top:4px;font-size:11px;font-weight:600;letter-spacing:0.16em;text-transform:uppercase;color:#9DEAF2;">Individual Clinic Access</div>
            </td>
          </tr>
          <tr>
            <td style="padding:32px;">
              <p style="margin:0 0 12px;font-size:15px;line-height:1.6;color:#172B4D;">Hello <strong>{{branch_name}}</strong> team,</p>
              <p style="margin:0 0 22px;font-size:14px;line-height:1.65;color:#4A5975;">
                Your Group Clinic administrator at <strong>{{group_name}}</strong> has configured individual Clinic Portal login credentials for <strong>{{branch_name}}</strong>. Use the credentials below to sign in and manage your mapped doctors, schedules, unavailability, and clinic QR codes.
              </p>
              <div style="margin:0 0 24px;padding:20px 22px;border-radius:14px;background-color:#F0F6FF;border:1px solid #C8DDF8;">
                <div style="font-size:11px;font-weight:700;letter-spacing:0.14em;text-transform:uppercase;color:#315CEB;margin-bottom:12px;">Your Clinic Login Credentials</div>
                <table role="presentation" width="100%" cellspacing="0" cellpadding="0" style="font-size:13.5px;color:#172B4D;">
                  <tr>
                    <td style="padding:5px 0;color:#4A5975;width:130px;">Clinic Group:</td>
                    <td style="padding:5px 0;font-weight:700;">{{group_name}}</td>
                  </tr>
                  <tr>
                    <td style="padding:5px 0;color:#4A5975;">Clinic / Branch:</td>
                    <td style="padding:5px 0;font-weight:700;">{{branch_name}}</td>
                  </tr>
                  <tr>
                    <td style="padding:5px 0;color:#4A5975;">Clinic ID:</td>
                    <td style="padding:5px 0;font-family:'SFMono-Regular',Consolas,'Liberation Mono',Menlo,monospace;font-size:15px;font-weight:800;color:#10235D;">{{clinic_login_id}}</td>
                  </tr>
                  <tr>
                    <td style="padding:5px 0;color:#4A5975;">Password:</td>
                    <td style="padding:5px 0;font-family:'SFMono-Regular',Consolas,'Liberation Mono',Menlo,monospace;font-size:15px;font-weight:800;color:#10235D;">{{password}}</td>
                  </tr>
                </table>
              </div>
              <div style="margin:0 0 24px;text-align:center;">
                <a href="{{login_url}}" style="display:inline-block;padding:13px 28px;border-radius:10px;background-color:#172C83;color:#FFFFFF;font-size:14px;font-weight:700;text-decoration:none;">Sign In to Clinic Portal</a>
              </div>
              <p style="margin:0 0 10px;font-size:12px;line-height:1.6;color:#718096;word-break:break-all;">
                Login URL: {{login_url}}
              </p>
              <p style="margin:0;font-size:12px;line-height:1.6;color:#718096;">
                Please keep these credentials confidential. If you need a password reset, contact your Group Clinic administrator at {{group_name}}.
              </p>
            </td>
          </tr>
          <tr>
            <td style="background-color:#F8FAFE;border-top:1px solid #E6ECF7;padding:18px 32px;text-align:center;font-size:11px;color:#718096;">
              DigiQ Healthcare Operations Platform · Know. Plan. Arrive. Consult.
            </td>
          </tr>
        </table>
      </td>
    </tr>
  </table>
</body>
</html>"""

DEFAULT_ADMIN_USER_INVITE_EMAIL_HTML = """<!DOCTYPE html>
<html lang="en">
<head>
  <meta charset="UTF-8" />
  <meta name="viewport" content="width=device-width, initial-scale=1.0" />
  <title>You're Invited to DigiQ Admin</title>
</head>
<body style="margin:0;padding:0;background-color:#F4F7FC;font-family:-apple-system,BlinkMacSystemFont,'Segoe UI',Roboto,Helvetica,Arial,sans-serif;color:#172B4D;">
  <table role="presentation" width="100%" cellspacing="0" cellpadding="0" style="background-color:#F4F7FC;padding:32px 16px;">
    <tr>
      <td align="center">
        <table role="presentation" width="100%" cellspacing="0" cellpadding="0" style="max-width:560px;background-color:#FFFFFF;border-radius:16px;border:1px solid #E2EAF6;overflow:hidden;box-shadow:0 12px 32px -16px rgba(16,35,93,0.16);">
          <tr>
            <td style="background:linear-gradient(135deg,#10235D 0%,#172C83 58%,#087DE5 100%);padding:26px 32px;text-align:center;">
              <div style="font-size:22px;font-weight:800;letter-spacing:-0.02em;color:#FFFFFF;">DigiQ Admin</div>
              <div style="margin-top:4px;font-size:11px;font-weight:600;letter-spacing:0.16em;text-transform:uppercase;color:#9DEAF2;">Administrator Account Invitation</div>
            </td>
          </tr>
          <tr>
            <td style="padding:32px;">
              <p style="margin:0 0 12px;font-size:15px;line-height:1.6;color:#172B4D;">Hello <strong>{{admin_name}}</strong>,</p>
              <p style="margin:0 0 20px;font-size:14px;line-height:1.65;color:#4A5975;">
                <strong>{{invited_by_name}}</strong> has invited you to join the <strong>DigiQ Admin</strong> portal with the role <strong>{{role_name}}</strong>. Click the button below to set your password and activate your account.
              </p>
              <div style="margin:0 0 24px;text-align:center;">
                <a href="{{setup_url}}" style="display:inline-block;padding:13px 28px;border-radius:10px;background-color:#172C83;color:#FFFFFF;font-size:14px;font-weight:700;text-decoration:none;">Set Password &amp; Activate Account</a>
              </div>
              <div style="margin:0 0 20px;padding:14px 16px;border-radius:12px;background-color:#F0F6FF;border:1px solid #C8DDF8;font-size:12.5px;line-height:1.6;color:#334155;">
                This invitation link is valid for <strong>{{expiry_hours}} hours</strong> and can only be used once. If the link expires, ask your administrator to resend your invite.
              </div>
              <p style="margin:0 0 10px;font-size:12px;line-height:1.6;color:#718096;word-break:break-all;">
                If the button above does not work, copy and paste this link into your browser: {{setup_url}}
              </p>
              <p style="margin:0;font-size:12px;line-height:1.6;color:#718096;">
                If you were not expecting this invitation, you can safely ignore this email.
              </p>
            </td>
          </tr>
          <tr>
            <td style="background-color:#F8FAFE;border-top:1px solid #E6ECF7;padding:18px 32px;text-align:center;font-size:11px;color:#718096;">
              DigiQ Healthcare Operations Platform · Know. Plan. Arrive. Consult.
            </td>
          </tr>
        </table>
      </td>
    </tr>
  </table>
</body>
</html>"""

DEFAULT_ADMIN_PASSWORD_RESET_EMAIL_HTML = """<!DOCTYPE html>
<html lang="en">
<head>
  <meta charset="UTF-8" />
  <meta name="viewport" content="width=device-width, initial-scale=1.0" />
  <title>Reset Your DigiQ Admin Password</title>
</head>
<body style="margin:0;padding:0;background-color:#F4F7FC;font-family:-apple-system,BlinkMacSystemFont,'Segoe UI',Roboto,Helvetica,Arial,sans-serif;color:#172B4D;">
  <table role="presentation" width="100%" cellspacing="0" cellpadding="0" style="background-color:#F4F7FC;padding:32px 16px;">
    <tr>
      <td align="center">
        <table role="presentation" width="100%" cellspacing="0" cellpadding="0" style="max-width:560px;background-color:#FFFFFF;border-radius:16px;border:1px solid #E2EAF6;overflow:hidden;box-shadow:0 12px 32px -16px rgba(16,35,93,0.16);">
          <tr>
            <td style="background:linear-gradient(135deg,#10235D 0%,#172C83 58%,#087DE5 100%);padding:26px 32px;text-align:center;">
              <div style="font-size:22px;font-weight:800;letter-spacing:-0.02em;color:#FFFFFF;">DigiQ Admin</div>
              <div style="margin-top:4px;font-size:11px;font-weight:600;letter-spacing:0.16em;text-transform:uppercase;color:#9DEAF2;">Password Reset Request</div>
            </td>
          </tr>
          <tr>
            <td style="padding:32px;">
              <p style="margin:0 0 12px;font-size:15px;line-height:1.6;color:#172B4D;">Hello <strong>{{admin_name}}</strong>,</p>
              <p style="margin:0 0 22px;font-size:14px;line-height:1.65;color:#4A5975;">
                We received a request to reset the password for your <strong>DigiQ Admin</strong> account. Click the button below to choose a new password.
              </p>
              <div style="margin:0 0 24px;text-align:center;">
                <a href="{{reset_url}}" style="display:inline-block;padding:13px 28px;border-radius:10px;background-color:#172C83;color:#FFFFFF;font-size:14px;font-weight:700;text-decoration:none;">Reset Admin Password</a>
              </div>
              <div style="margin:0 0 20px;padding:14px 16px;border-radius:12px;background-color:#F0F6FF;border:1px solid #C8DDF8;font-size:12.5px;line-height:1.6;color:#334155;">
                This password reset link is valid for <strong>{{expiry_minutes}} minutes</strong> and can only be used once. Completing a reset will sign out all existing admin sessions for your protection.
              </div>
              <p style="margin:0 0 10px;font-size:12px;line-height:1.6;color:#718096;word-break:break-all;">
                If the button above does not work, copy and paste this link into your browser: {{reset_url}}
              </p>
              <p style="margin:0;font-size:12px;line-height:1.6;color:#718096;">
                If you did not request a password reset, you can safely ignore this email — your password will remain unchanged.
              </p>
            </td>
          </tr>
          <tr>
            <td style="background-color:#F8FAFE;border-top:1px solid #E6ECF7;padding:18px 32px;text-align:center;font-size:11px;color:#718096;">
              DigiQ Healthcare Operations Platform · Know. Plan. Arrive. Consult.
            </td>
          </tr>
        </table>
      </td>
    </tr>
  </table>
</body>
</html>"""

DEFAULT_TEMPLATES = [
    {
        "channel": "email",
        "template_key": "clinic_registration_otp",
        "name": "Clinic Registration OTP",
        "description": "Sent to a clinic's contact email with a one-time passcode during clinic registration.",
        "subject": "Verify your DigiQ Clinic Registration — OTP {{otp}}",
        "body": DEFAULT_CLINIC_REG_EMAIL_HTML,
        "dlt_template_id": None,
        "variables": ["clinic_name", "otp", "expiry_minutes"],
    },
    {
        "channel": "email",
        "template_key": "clinic_registration_welcome",
        "name": "Clinic Registration Welcome",
        "description": "Sent to a clinic's email upon completing registration with a link to log in, add doctors, and generate a shareable QR code.",
        "subject": "Welcome to DigiQ, {{clinic_name}}!",
        "body": DEFAULT_CLINIC_WELCOME_EMAIL_HTML,
        "dlt_template_id": None,
        "variables": ["clinic_name", "clinic_slug", "login_url"],
    },
    {
        "channel": "email",
        "template_key": "clinic_password_reset_link",
        "name": "Clinic Forgot Password Link",
        "description": "Sent to a clinic's registered email address with a secure one-time link to reset their Clinic Portal password.",
        "subject": "Reset your DigiQ Clinic Portal password",
        "body": DEFAULT_CLINIC_PASSWORD_RESET_EMAIL_HTML,
        "dlt_template_id": None,
        "variables": ["clinic_name", "reset_url", "expiry_minutes"],
    },
    {
        "channel": "email",
        "template_key": "clinic_branch_login_credentials",
        "name": "Individual Clinic Login Credentials",
        "description": "Sent to an individual clinic branch under a Group account with its unique Clinic ID, predefined password, and Clinic Portal sign-in link.",
        "subject": "Your DigiQ Clinic Portal Login Credentials — {{branch_name}}",
        "body": DEFAULT_BRANCH_CREDENTIALS_EMAIL_HTML,
        "dlt_template_id": None,
        "variables": ["group_name", "branch_name", "clinic_login_id", "password", "login_url"],
    },
    {
        "channel": "sms",
        "template_key": "clinic_registration_otp",
        "name": "Clinic Registration OTP",
        "description": "DLT-approved SMS sent via KIT API with the clinic registration verification OTP.",
        "subject": None,
        "body": DEFAULT_CLINIC_REG_SMS_BODY,
        "dlt_template_id": "",
        "variables": ["clinic_name", "otp", "expiry_minutes"],
    },
    {
        "channel": "sms",
        "template_key": "clinic_login_otp",
        "name": "Clinic Login OTP",
        "description": "DLT-approved SMS sent via KIT API with a 6-digit one-time passcode for Clinic Portal OTP sign-in.",
        "subject": None,
        "body": DEFAULT_CLINIC_LOGIN_SMS_BODY,
        "dlt_template_id": "",
        "variables": ["clinic_name", "otp", "expiry_minutes"],
    },
    {
        "channel": "sms",
        "template_key": "clinic_password_reset_otp",
        "name": "Clinic Password Reset Verification OTP",
        "description": "DLT-approved SMS sent via KIT API to verify a clinic's mobile number before resetting their password.",
        "subject": None,
        "body": DEFAULT_CLINIC_PASSWORD_RESET_SMS_BODY,
        "dlt_template_id": "",
        "variables": ["clinic_name", "otp", "expiry_minutes"],
    },
    {
        "channel": "sms",
        "template_key": "patient_login_otp",
        "name": "Patient Login OTP",
        "description": "DLT-approved SMS sent via KIT API with a 6-digit OTP for patient account sign-in.",
        "subject": None,
        "body": DEFAULT_PATIENT_LOGIN_SMS_BODY,
        "dlt_template_id": "",
        "variables": ["otp", "expiry_minutes"],
    },
    {
        "channel": "sms",
        "template_key": "patient_guest_booking_otp",
        "name": "Patient Guest Booking OTP",
        "description": "DLT-approved SMS sent via KIT API to verify a guest patient's mobile number before confirming a slot token.",
        "subject": None,
        "body": DEFAULT_PATIENT_GUEST_BOOKING_SMS_BODY,
        "dlt_template_id": "",
        "variables": ["otp", "expiry_minutes"],
    },
    {
        "channel": "email",
        "template_key": "support_ticket_replied",
        "name": "Support Ticket Reply Alert",
        "description": "Sent to a patient or clinic when a clinic or DigiQ Support replies to their support ticket.",
        "subject": "New reply on Support Ticket {{ticket_number}} — {{ticket_subject}}",
        "body": DEFAULT_SUPPORT_TICKET_REPLIED_EMAIL_HTML,
        "dlt_template_id": None,
        "variables": [
            "recipient_name",
            "responder_name",
            "ticket_number",
            "ticket_subject",
            "category_label",
            "reply_preview",
            "portal_url",
        ],
    },
    {
        "channel": "email",
        "template_key": "support_ticket_resolved",
        "name": "Support Ticket Resolved Alert",
        "description": "Sent to a patient or clinic when a clinic or DigiQ Support marks their support ticket as resolved.",
        "subject": "Support Ticket {{ticket_number}} Resolved — {{ticket_subject}}",
        "body": DEFAULT_SUPPORT_TICKET_RESOLVED_EMAIL_HTML,
        "dlt_template_id": None,
        "variables": [
            "recipient_name",
            "responder_name",
            "ticket_number",
            "ticket_subject",
            "category_label",
            "portal_url",
        ],
    },
    {
        "channel": "sms",
        "template_key": "support_ticket_replied",
        "name": "Support Ticket Reply Alert",
        "description": "DLT-approved SMS sent via KIT API when a clinic or DigiQ Support replies to a support ticket.",
        "subject": None,
        "body": DEFAULT_SUPPORT_TICKET_REPLIED_SMS_BODY,
        "dlt_template_id": "",
        "variables": ["recipient_name", "responder_name", "ticket_number", "ticket_subject"],
    },
    {
        "channel": "sms",
        "template_key": "support_ticket_resolved",
        "name": "Support Ticket Resolved Alert",
        "description": "DLT-approved SMS sent via KIT API when a clinic or DigiQ Support marks a support ticket as resolved.",
        "subject": None,
        "body": DEFAULT_SUPPORT_TICKET_RESOLVED_SMS_BODY,
        "dlt_template_id": "",
        "variables": ["recipient_name", "responder_name", "ticket_number", "ticket_subject"],
    },
    {
        "channel": "email",
        "template_key": "doctor_portal_invite",
        "name": "Doctor Portal Activation Invite",
        "description": "Sent to a doctor's email with a one-time setup link to verify their mobile number and set a Doctor Portal password.",
        "subject": "{{clinic_name}} invited you to DigiQ Doctor Portal",
        "body": DEFAULT_DOCTOR_PORTAL_INVITE_EMAIL_HTML,
        "dlt_template_id": None,
        "variables": ["doctor_name", "clinic_name", "setup_url"],
    },
    {
        "channel": "sms",
        "template_key": "doctor_portal_invite",
        "name": "Doctor Portal Activation Invite",
        "description": "DLT-approved SMS sent via KIT API with a setup link for a doctor to activate their Doctor Portal account.",
        "subject": None,
        "body": DEFAULT_DOCTOR_PORTAL_INVITE_SMS_BODY,
        "dlt_template_id": "",
        "variables": ["doctor_name", "clinic_name", "setup_url"],
    },
    {
        "channel": "sms",
        "template_key": "doctor_clinic_linked_invite",
        "name": "Doctor New Clinic Invitation",
        "description": "DLT-approved SMS sent via KIT API when an existing Doctor Portal account is invited by another clinic.",
        "subject": None,
        "body": DEFAULT_DOCTOR_CLINIC_LINKED_SMS_BODY,
        "dlt_template_id": "",
        "variables": ["doctor_name", "clinic_name", "login_url"],
    },
    {
        "channel": "sms",
        "template_key": "doctor_activation_otp",
        "name": "Doctor Portal Activation OTP",
        "description": "DLT-approved SMS sent via KIT API with a 6-digit OTP to verify a doctor's mobile number during account setup.",
        "subject": None,
        "body": DEFAULT_DOCTOR_ACTIVATION_OTP_SMS_BODY,
        "dlt_template_id": "",
        "variables": ["doctor_name", "otp", "expiry_minutes"],
    },
    {
        "channel": "sms",
        "template_key": "doctor_password_reset_otp",
        "name": "Doctor Password Reset OTP",
        "description": "DLT-approved SMS sent via KIT API with a 6-digit OTP to reset a Doctor Portal password.",
        "subject": None,
        "body": DEFAULT_DOCTOR_PASSWORD_RESET_OTP_SMS_BODY,
        "dlt_template_id": "",
        "variables": ["doctor_name", "otp", "expiry_minutes"],
    },
    {
        "channel": "email",
        "template_key": "admin_user_invite",
        "name": "Admin User Invite",
        "description": "Sent to a newly invited DigiQ Admin user with a one-time link to set their password and activate their account.",
        "subject": "You're invited to DigiQ Admin — Set your password",
        "body": DEFAULT_ADMIN_USER_INVITE_EMAIL_HTML,
        "dlt_template_id": None,
        "variables": ["admin_name", "role_name", "invited_by_name", "setup_url", "expiry_hours"],
    },
    {
        "channel": "email",
        "template_key": "admin_password_reset",
        "name": "Admin Password Reset",
        "description": "Sent to a DigiQ Admin user with a time-limited one-time link to reset their password.",
        "subject": "Reset your DigiQ Admin password",
        "body": DEFAULT_ADMIN_PASSWORD_RESET_EMAIL_HTML,
        "dlt_template_id": None,
        "variables": ["admin_name", "reset_url", "expiry_minutes"],
    },
]

SAMPLE_TEMPLATE_DATA: dict[str, str] = {
    "clinic_name": "Apex Care Clinic",
    "clinic_slug": "apex-care-clinic",
    "group_name": "Apex Care Group",
    "branch_name": "Indiranagar Flagship Clinic",
    "clinic_login_id": "APEX-IND-01",
    "password": "Clinic@2026!",
    "login_url": "https://app.digi-q.in/clinic-login",
    "reset_url": "https://app.digi-q.in/admin/reset-password?token=sample-reset-token",
    "setup_url": "https://app.digi-q.in/admin/set-password?token=sample-invite-token",
    "admin_name": "Priya Nair",
    "role_name": "Clinic Manager",
    "invited_by_name": "DigiQ Super Admin",
    "expiry_hours": "48",
    "otp": "482916",
    "expiry_minutes": "30",
    "recipient_name": "Aarav Mehta",
    "responder_name": "DigiQ Support",
    "ticket_number": "TKT-8X4P2M",
    "ticket_subject": "Appointment slot confirmation issue",
    "category_label": "Booking / Token Issue",
    "reply_preview": "We have reviewed your slot booking and updated your queue token.",
    "portal_url": "https://app.digi-q.in/my-tokens?tab=support",
}


@dataclass(frozen=True)
class DeliveryResult:
    attempted: bool
    sent: bool
    reason: str | None = None


def render_template_text(text: str | None, variables: dict[str, str]) -> str:
    return re.sub(
        r"\{\{\s*([a-zA-Z0-9_]+)\s*\}\}",
        lambda m: str(variables.get(m.group(1), m.group(0))),
        text or "",
    )


def strip_html(html: str) -> str:
    text = re.sub(r"<style[^>]*>.*?</style>", " ", html, flags=re.IGNORECASE | re.DOTALL)
    text = re.sub(r"<br\s*/?>", "\n", text, flags=re.IGNORECASE)
    text = re.sub(r"</(p|div|tr|h[1-6])>", "\n", text, flags=re.IGNORECASE)
    text = re.sub(r"<[^>]+>", " ", text)
    text = re.sub(r"[ \t]+", " ", text)
    text = re.sub(r"\n\s*\n+", "\n\n", text)
    return text.strip()


def ensure_default_templates(db: Session) -> None:
    created_any = False
    for spec in DEFAULT_TEMPLATES:
        exists = (
            db.query(CommunicationTemplate)
            .filter(
                CommunicationTemplate.channel == spec["channel"],
                CommunicationTemplate.template_key == spec["template_key"],
            )
            .first()
        )
        if not exists:
            db.add(
                CommunicationTemplate(
                    channel=spec["channel"],
                    template_key=spec["template_key"],
                    name=spec["name"],
                    description=spec["description"],
                    subject=spec["subject"],
                    body=spec["body"],
                    dlt_template_id=spec["dlt_template_id"],
                    variables_json=json.dumps(spec["variables"]),
                    is_active=True,
                )
            )
            created_any = True
    if created_any:
        db.commit()


def _load_json(raw: str | None) -> dict:
    if not raw:
        return {}
    try:
        parsed = json.loads(raw)
        return parsed if isinstance(parsed, dict) else {}
    except Exception:
        return {}


def send_raw_email(
    db: Session,
    *,
    to_email: str,
    subject: str,
    html_body: str,
    require_enabled: bool = True,
) -> DeliveryResult:
    smtp_row = db.get(CommunicationChannelSetting, "smtp")
    if not smtp_row:
        return DeliveryResult(attempted=False, sent=False, reason="SMTP is not configured.")
    if require_enabled and not smtp_row.enabled:
        return DeliveryResult(attempted=False, sent=False, reason="SMTP channel is disabled.")

    cfg = _load_json(smtp_row.config_json)
    sec = _load_json(smtp_row.secret_json)

    host = (cfg.get("host") or "").strip()
    port = int(cfg.get("port") or 587)
    encryption = (cfg.get("encryption") or "starttls").lower()
    username = (cfg.get("username") or "").strip()
    password = (sec.get("password") or "").strip()
    from_name = (cfg.get("fromName") or "DigiQ Doctors").strip()
    from_email = (cfg.get("fromEmail") or username).strip()
    reply_to = (cfg.get("replyToEmail") or "").strip()

    if not host or not from_email:
        return DeliveryResult(attempted=False, sent=False, reason="SMTP host and From Email are required.")

    rendered_text = strip_html(html_body)

    msg = MIMEMultipart("alternative")
    msg["Subject"] = subject
    msg["From"] = formataddr((from_name, from_email))
    msg["To"] = to_email
    if reply_to:
        msg["Reply-To"] = reply_to

    msg.attach(MIMEText(rendered_text, "plain", "utf-8"))
    msg.attach(MIMEText(html_body, "html", "utf-8"))

    try:
        if encryption == "ssl_tls":
            context = ssl.create_default_context()
            with smtplib.SMTP_SSL(host, port, timeout=15, context=context) as server:
                if username and password:
                    server.login(username, password)
                server.sendmail(from_email, [to_email], msg.as_string())
        else:
            with smtplib.SMTP(host, port, timeout=15) as server:
                server.ehlo()
                if encryption == "starttls":
                    context = ssl.create_default_context()
                    server.starttls(context=context)
                    server.ehlo()
                if username and password:
                    server.login(username, password)
                server.sendmail(from_email, [to_email], msg.as_string())
        return DeliveryResult(attempted=True, sent=True)
    except Exception as exc:
        logger.warning("SMTP send failed to %s: %s", to_email, exc)
        return DeliveryResult(attempted=True, sent=False, reason=f"SMTP send failed: {exc}")


def send_template_email(
    db: Session,
    *,
    template_key: str,
    to_email: str,
    variables: dict[str, str],
) -> DeliveryResult:
    ensure_default_templates(db)
    template = (
        db.query(CommunicationTemplate)
        .filter(
            CommunicationTemplate.channel == "email",
            CommunicationTemplate.template_key == template_key,
        )
        .first()
    )
    if not template or not template.is_active:
        return DeliveryResult(attempted=False, sent=False, reason="Email template is not active.")

    rendered_subject = render_template_text(template.subject or "", variables)
    rendered_html = render_template_text(template.body or "", variables)
    return send_raw_email(
        db,
        to_email=to_email,
        subject=rendered_subject,
        html_body=rendered_html,
        require_enabled=True,
    )


def send_template_sms(
    db: Session,
    *,
    template_key: str,
    to_phone: str,
    variables: dict[str, str],
) -> DeliveryResult:
    ensure_default_templates(db)
    template = (
        db.query(CommunicationTemplate)
        .filter(
            CommunicationTemplate.channel == "sms",
            CommunicationTemplate.template_key == template_key,
        )
        .first()
    )
    if not template or not template.is_active:
        return DeliveryResult(attempted=False, sent=False, reason="SMS template is not active.")

    sms_row = db.get(CommunicationChannelSetting, "sms")
    if not sms_row:
        return DeliveryResult(attempted=False, sent=False, reason="SMS gateway is not configured.")
    if not sms_row.enabled:
        return DeliveryResult(attempted=False, sent=False, reason="SMS channel is disabled.")

    cfg = _load_json(sms_row.config_json)
    sec = _load_json(sms_row.secret_json)

    api_base_url = (cfg.get("apiBaseUrl") or "https://api.keepintouch.life/kitversion01/api/DripMaster/SendSMS").strip()
    sender_id = (cfg.get("senderId") or "").strip()
    bearer_token = (sec.get("bearerToken") or "").strip()
    client_key = (sec.get("clientKey") or "").strip()
    api_key = (sec.get("apiKey") or "").strip()

    if not api_base_url or not bearer_token or not client_key or not api_key or not sender_id:
        return DeliveryResult(attempted=False, sent=False, reason="KIT API SMS settings are incomplete.")

    digits = re.sub(r"\D+", "", to_phone.strip())
    if len(digits) == 10:
        country_code, mobile = "91", digits
    elif len(digits) > 10:
        country_code, mobile = digits[:-10], digits[-10:]
    else:
        country_code, mobile = "91", digits

    rendered_body = render_template_text(template.body or "", variables)
    dlt_template_id = (template.dlt_template_id or "").strip()

    headers: dict[str, str] = {
        "Authorization": f"Bearer {bearer_token}",
        "Content-Type": "application/json",
        "Accept": "application/json",
    }

    payload = {
        "countryCode": country_code,
        "mobile": mobile,
        "senderId": sender_id,
        "message": rendered_body,
        "apiKey": api_key,
        "clientId": client_key,
        "templateId": dlt_template_id,
    }

    try:
        with httpx.Client(timeout=45.0) as client:
            resp = client.post(api_base_url, json=payload, headers=headers)
        if 200 <= resp.status_code < 300:
            try:
                body_json = resp.json()
                if isinstance(body_json, dict) and (body_json.get("Success") is False or body_json.get("success") is False):
                    msg = body_json.get("Message") or body_json.get("message") or resp.text[:200]
                    logger.warning("KIT API rejected SMS to %s: %s", to_phone, msg)
                    return DeliveryResult(attempted=True, sent=False, reason=f"KIT API rejected SMS: {msg}")
            except Exception:
                pass
            return DeliveryResult(attempted=True, sent=True)
        logger.warning("SMS gateway returned status %s for %s", resp.status_code, to_phone)
        return DeliveryResult(
            attempted=True,
            sent=False,
            reason=f"SMS gateway rejected request (HTTP {resp.status_code}).",
        )
    except Exception as exc:
        logger.warning("SMS send failed to %s: %s", to_phone, exc)
        return DeliveryResult(attempted=True, sent=False, reason=f"SMS send failed: {exc}")
