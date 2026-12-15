import json
import logging
import re
import smtplib
import ssl
from dataclasses import dataclass
from email.mime.multipart import MIMEMultipart
from email.mime.text import MIMEText
from email.mime.image import MIMEImage
from email.utils import formataddr

import httpx
from sqlalchemy.orm import Session

from app.models import CommunicationChannelSetting, CommunicationTemplate

logger = logging.getLogger("digiq.messaging")

# These catalog entries are configurable in advance, but have no event producer yet.
FUTURE_TEMPLATE_EVENTS = {
    "clinic_registration_approved": "Clinic registration has no separate approval workflow yet.",
}


def template_event_unavailable_reason(channel: str, template_key: str) -> str | None:
    if channel == "sms" and template_key == "admin_password_changed":
        return "Admin accounts do not have a mobile recipient for password-change SMS."
    return FUTURE_TEMPLATE_EVENTS.get(template_key)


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

DEFAULT_CLINIC_LOGIN_OTP_EMAIL_HTML = """<!DOCTYPE html>
<html lang="en">
<head>
  <meta charset="UTF-8" />
  <meta name="viewport" content="width=device-width, initial-scale=1.0" />
  <title>DigiQ Clinic Portal Login OTP</title>
</head>
<body style="margin:0;padding:0;background-color:#F4F7FC;font-family:-apple-system,BlinkMacSystemFont,'Segoe UI',Roboto,Helvetica,Arial,sans-serif;color:#172B4D;">
  <table role="presentation" width="100%" cellspacing="0" cellpadding="0" style="background-color:#F4F7FC;padding:32px 16px;">
    <tr>
      <td align="center">
        <table role="presentation" width="100%" cellspacing="0" cellpadding="0" style="max-width:560px;background-color:#FFFFFF;border-radius:16px;border:1px solid #E2EAF6;overflow:hidden;box-shadow:0 12px 32px -16px rgba(16,35,93,0.16);">
          <tr>
            <td style="background:linear-gradient(135deg,#10235D 0%,#172C83 58%,#087DE5 100%);padding:26px 32px;text-align:center;">
              <div style="font-size:22px;font-weight:800;letter-spacing:-0.02em;color:#FFFFFF;">DigiQ Doctors</div>
              <div style="margin-top:4px;font-size:11px;font-weight:600;letter-spacing:0.16em;text-transform:uppercase;color:#9DEAF2;">Clinic Portal Sign-In Verification</div>
            </td>
          </tr>
          <tr>
            <td style="padding:32px;">
              <p style="margin:0 0 12px;font-size:15px;line-height:1.6;color:#172B4D;">Hello <strong>{{clinic_name}}</strong>,</p>
              <p style="margin:0 0 24px;font-size:14px;line-height:1.65;color:#4A5975;">
                Use the one-time passcode below to sign in to your <strong>DigiQ Clinic Portal</strong>.
              </p>
              <div style="margin:0 0 24px;padding:20px;border-radius:14px;background-color:#F0F6FF;border:1px solid #C8DDF8;text-align:center;">
                <div style="font-size:11px;font-weight:700;letter-spacing:0.14em;text-transform:uppercase;color:#315CEB;margin-bottom:8px;">Your Login OTP</div>
                <div style="font-family:'SFMono-Regular',Consolas,'Liberation Mono',Menlo,monospace;font-size:34px;font-weight:800;letter-spacing:0.24em;color:#10235D;">{{otp}}</div>
              </div>
              <p style="margin:0 0 10px;font-size:13px;line-height:1.6;color:#4A5975;">
                This code is valid for <strong>{{expiry_minutes}} minutes</strong>. For your security, please do not share this OTP with anyone.
              </p>
              <p style="margin:0;font-size:12px;line-height:1.6;color:#718096;">
                If you did not request a Clinic Portal login code, you can safely ignore this email.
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
              <div style="margin:0 0 20px;padding:16px 20px;border-radius:14px;background-color:#ECFDF5;border:1px solid #A7F3D0;">
                <div style="font-size:11px;font-weight:700;letter-spacing:0.12em;text-transform:uppercase;color:#047857;margin-bottom:6px;">30-Day Free Trial Activated</div>
                <p style="margin:0 0 6px;font-size:13.5px;line-height:1.6;color:#065F46;">
                  Your clinic starts with an automatic <strong>30-day free trial</strong> active through <strong>{{trial_end_date}}</strong>.
                </p>
                <p style="margin:0;font-size:12.5px;line-height:1.55;color:#065F46;">
                  During the free trial, your account includes up to <strong>1 branch</strong> and <strong>1 doctor</strong>. Enroll in a plan before your trial ends to keep patient bookings running without interruption.
                </p>
              </div>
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
    "Hello {{doctor_name}}, {{clinic_name}} has invited you to activate your DigiQ Doctor Portal. "
    "Complete setup here: {{setup_url}} - DigiQ Doctors"
)

DEFAULT_DOCTOR_CLINIC_LINKED_SMS_BODY = (
    "Hello {{doctor_name}}, {{clinic_name}} has added you as a doctor on DigiQ. "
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

def _branded_email_html(
    *,
    title: str,
    header_title: str,
    header_subtitle: str,
    body_html: str,
) -> str:
    return f"""<!DOCTYPE html>
<html lang="en">
<head>
  <meta charset="UTF-8" />
  <meta name="viewport" content="width=device-width, initial-scale=1.0" />
  <title>{title}</title>
</head>
<body style="margin:0;padding:0;background-color:#F4F7FC;font-family:-apple-system,BlinkMacSystemFont,'Segoe UI',Roboto,Helvetica,Arial,sans-serif;color:#172B4D;">
  <table role="presentation" width="100%" cellspacing="0" cellpadding="0" style="background-color:#F4F7FC;padding:32px 16px;">
    <tr>
      <td align="center">
        <table role="presentation" width="100%" cellspacing="0" cellpadding="0" style="max-width:560px;background-color:#FFFFFF;border-radius:16px;border:1px solid #E2EAF6;overflow:hidden;box-shadow:0 12px 32px -16px rgba(16,35,93,0.16);">
          <tr>
            <td style="background:linear-gradient(135deg,#10235D 0%,#172C83 58%,#087DE5 100%);padding:26px 32px;text-align:center;">
              <div style="font-size:22px;font-weight:800;letter-spacing:-0.02em;color:#FFFFFF;">{header_title}</div>
              <div style="margin-top:4px;font-size:11px;font-weight:600;letter-spacing:0.16em;text-transform:uppercase;color:#9DEAF2;">{header_subtitle}</div>
            </td>
          </tr>
          <tr>
            <td style="padding:32px;">
              {body_html}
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


DEFAULT_ADMIN_PASSWORD_CHANGED_EMAIL_HTML = _branded_email_html(
    title="DigiQ Admin Password Changed",
    header_title="DigiQ Admin",
    header_subtitle="Security Confirmation",
    body_html="""<p style="margin:0 0 12px;font-size:15px;line-height:1.6;color:#172B4D;">Hello <strong>{{admin_name}}</strong>,</p>
              <p style="margin:0 0 20px;font-size:14px;line-height:1.65;color:#4A5975;">
                Your <strong>DigiQ Admin</strong> account password was successfully updated on <strong>{{changed_at}}</strong>.
              </p>
              <div style="margin:0 0 22px;padding:16px 20px;border-radius:14px;background-color:#F0F6FF;border:1px solid #C8DDF8;font-size:13px;line-height:1.6;color:#172B4D;">
                If you made this change, no further action is needed. If you did not authorize this update, contact your Super Admin immediately.
              </div>
              <div style="margin:0 0 16px;text-align:center;">
                <a href="{{login_url}}" style="display:inline-block;padding:13px 28px;border-radius:10px;background-color:#172C83;color:#FFFFFF;font-size:14px;font-weight:700;text-decoration:none;">Sign In to DigiQ Admin</a>
              </div>""",
)

DEFAULT_CLINIC_PASSWORD_CHANGED_EMAIL_HTML = _branded_email_html(
    title="DigiQ Clinic Password Changed",
    header_title="DigiQ Doctors",
    header_subtitle="Clinic Account Security",
    body_html="""<p style="margin:0 0 12px;font-size:15px;line-height:1.6;color:#172B4D;">Hello <strong>{{clinic_name}}</strong>,</p>
              <p style="margin:0 0 20px;font-size:14px;line-height:1.65;color:#4A5975;">
                The password for your <strong>DigiQ Clinic Portal</strong> account was updated on <strong>{{changed_at}}</strong>. All prior active sessions have been signed out for your protection.
              </p>
              <div style="margin:0 0 22px;padding:16px 20px;border-radius:14px;background-color:#F0F6FF;border:1px solid #C8DDF8;font-size:13px;line-height:1.6;color:#172B4D;">
                If you did not request this password change, please reset your password immediately or contact DigiQ Support.
              </div>
              <div style="margin:0 0 16px;text-align:center;">
                <a href="{{login_url}}" style="display:inline-block;padding:13px 28px;border-radius:10px;background-color:#172C83;color:#FFFFFF;font-size:14px;font-weight:700;text-decoration:none;">Sign In to Clinic Portal</a>
              </div>""",
)

DEFAULT_DOCTOR_LOGIN_OTP_EMAIL_HTML = _branded_email_html(
    title="DigiQ Doctor Portal Login OTP",
    header_title="DigiQ Doctor Portal",
    header_subtitle="Doctor Portal Sign-In Verification",
    body_html="""<p style="margin:0 0 12px;font-size:15px;line-height:1.6;color:#172B4D;">Hello <strong>{{doctor_name}}</strong>,</p>
              <p style="margin:0 0 22px;font-size:14px;line-height:1.65;color:#4A5975;">
                Use the 6-digit one-time verification code below to sign in to your <strong>DigiQ Doctor Portal</strong>.
              </p>
              <div style="margin:0 0 24px;padding:20px;border-radius:14px;background-color:#F0F6FF;border:1px solid #C8DDF8;text-align:center;">
                <div style="font-size:11px;font-weight:700;letter-spacing:0.14em;text-transform:uppercase;color:#315CEB;margin-bottom:8px;">Your Login OTP</div>
                <div style="font-family:'SFMono-Regular',Consolas,'Liberation Mono',Menlo,monospace;font-size:34px;font-weight:800;letter-spacing:0.24em;color:#10235D;">{{otp}}</div>
              </div>
              <p style="margin:0 0 10px;font-size:13px;line-height:1.6;color:#4A5975;">
                This code is valid for <strong>{{expiry_minutes}} minutes</strong>. For your security, please do not share this OTP with anyone.
              </p>
              <p style="margin:0;font-size:12px;line-height:1.6;color:#718096;">
                If you did not request a Doctor Portal login code, you can safely ignore this email.
              </p>""",
)

DEFAULT_DOCTOR_PASSWORD_RESET_LINK_EMAIL_HTML = _branded_email_html(
    title="DigiQ Doctor Portal Password Reset OTP",
    header_title="DigiQ Doctor Portal",
    header_subtitle="Password Reset Verification",
    body_html="""<p style="margin:0 0 12px;font-size:15px;line-height:1.6;color:#172B4D;">Hello <strong>{{doctor_name}}</strong>,</p>
              <p style="margin:0 0 22px;font-size:14px;line-height:1.65;color:#4A5975;">
                We received a request to reset your <strong>DigiQ Doctor Portal</strong> password. Enter the 6-digit one-time verification code below to continue.
              </p>
              <div style="margin:0 0 24px;padding:20px;border-radius:14px;background-color:#F0F6FF;border:1px solid #C8DDF8;text-align:center;">
                <div style="font-size:11px;font-weight:700;letter-spacing:0.14em;text-transform:uppercase;color:#315CEB;margin-bottom:8px;">Your Password Reset OTP</div>
                <div style="font-family:'SFMono-Regular',Consolas,'Liberation Mono',Menlo,monospace;font-size:34px;font-weight:800;letter-spacing:0.24em;color:#10235D;">{{otp}}</div>
              </div>
              <p style="margin:0 0 10px;font-size:13px;line-height:1.6;color:#4A5975;">
                This code is valid for <strong>{{expiry_minutes}} minutes</strong>. For your security, please do not share this OTP with anyone.
              </p>
              <p style="margin:0;font-size:12px;line-height:1.6;color:#718096;">
                If you did not request a password reset, you can safely ignore this email.
              </p>""",
)

DEFAULT_DOCTOR_PASSWORD_CHANGED_EMAIL_HTML = _branded_email_html(
    title="DigiQ Doctor Portal Password Changed",
    header_title="DigiQ Doctor Portal",
    header_subtitle="Security Confirmation",
    body_html="""<p style="margin:0 0 12px;font-size:15px;line-height:1.6;color:#172B4D;">Hello <strong>{{doctor_name}}</strong>,</p>
              <p style="margin:0 0 20px;font-size:14px;line-height:1.65;color:#4A5975;">
                Your <strong>DigiQ Doctor Portal</strong> password was updated on <strong>{{changed_at}}</strong>. All previous active sessions have been signed out.
              </p>
              <div style="margin:0 0 22px;padding:16px 20px;border-radius:14px;background-color:#F0F6FF;border:1px solid #C8DDF8;font-size:13px;line-height:1.6;color:#172B4D;">
                If you did not make this change, reset your password right away or contact DigiQ Support.
              </div>
              <div style="margin:0 0 16px;text-align:center;">
                <a href="{{login_url}}" style="display:inline-block;padding:13px 28px;border-radius:10px;background-color:#172C83;color:#FFFFFF;font-size:14px;font-weight:700;text-decoration:none;">Sign In to Doctor Portal</a>
              </div>""",
)

DEFAULT_CLINIC_APPROVED_EMAIL_HTML = _branded_email_html(
    title="Your DigiQ Clinic Account Is Approved",
    header_title="DigiQ Doctors",
    header_subtitle="Clinic Registration Approved",
    body_html="""<p style="margin:0 0 12px;font-size:15px;line-height:1.6;color:#172B4D;">Hello <strong>{{clinic_name}}</strong>,</p>
              <p style="margin:0 0 20px;font-size:14px;line-height:1.65;color:#4A5975;">
                Great news! Your clinic registration on <strong>DigiQ</strong> (portal handle <strong>{{clinic_slug}}</strong>) has been approved and is ready to accept patient bookings.
              </p>
              <div style="margin:0 0 24px;text-align:center;">
                <a href="{{login_url}}" style="display:inline-block;padding:13px 28px;border-radius:10px;background-color:#172C83;color:#FFFFFF;font-size:14px;font-weight:700;text-decoration:none;">Open Clinic Portal</a>
              </div>""",
)

DEFAULT_DOCTOR_ACTIVATION_WELCOME_EMAIL_HTML = _branded_email_html(
    title="Welcome to DigiQ Doctor Portal",
    header_title="DigiQ Doctor Portal",
    header_subtitle="Account Activated",
    body_html="""<p style="margin:0 0 12px;font-size:15px;line-height:1.6;color:#172B4D;">Hello <strong>{{doctor_name}}</strong>,</p>
              <p style="margin:0 0 20px;font-size:14px;line-height:1.65;color:#4A5975;">
                Your <strong>DigiQ Doctor Portal</strong> account is now active and linked with <strong>{{clinic_name}}</strong>. You can now manage live OPD queues, consultation slots, unavailabilities, and patient lists from one place.
              </p>
              <div style="margin:0 0 24px;text-align:center;">
                <a href="{{login_url}}" style="display:inline-block;padding:13px 28px;border-radius:10px;background-color:#172C83;color:#FFFFFF;font-size:14px;font-weight:700;text-decoration:none;">Open Doctor Portal</a>
              </div>""",
)

DEFAULT_DOCTOR_CLINIC_LINKED_EMAIL_HTML = _branded_email_html(
    title="New Clinic Invitation on DigiQ",
    header_title="DigiQ Doctor Portal",
    header_subtitle="Multi-Clinic Invitation",
    body_html="""<p style="margin:0 0 12px;font-size:15px;line-height:1.6;color:#172B4D;">Hello <strong>{{doctor_name}}</strong>,</p>
              <p style="margin:0 0 20px;font-size:14px;line-height:1.65;color:#4A5975;">
                <strong>{{clinic_name}}</strong> has added you as a consulting doctor on <strong>DigiQ</strong>. Sign in to your Doctor Portal to review and accept this clinic invitation.
              </p>
              <div style="margin:0 0 24px;text-align:center;">
                <a href="{{login_url}}" style="display:inline-block;padding:13px 28px;border-radius:10px;background-color:#172C83;color:#FFFFFF;font-size:14px;font-weight:700;text-decoration:none;">Review Invitation</a>
              </div>""",
)

DEFAULT_PATIENT_WELCOME_EMAIL_HTML = _branded_email_html(
    title="Welcome to DigiQ Patient Portal",
    header_title="DigiQ Doctors",
    header_subtitle="Patient Account Ready",
    body_html="""<p style="margin:0 0 12px;font-size:15px;line-height:1.6;color:#172B4D;">Hello <strong>{{patient_name}}</strong>,</p>
              <p style="margin:0 0 20px;font-size:14px;line-height:1.65;color:#4A5975;">
                Welcome to <strong>DigiQ</strong>! Your Patient Portal account is ready. Track live OPD queue tokens, view recommended arrival times, and manage upcoming clinic visits effortlessly.
              </p>
              <div style="margin:0 0 24px;text-align:center;">
                <a href="{{portal_url}}" style="display:inline-block;padding:13px 28px;border-radius:10px;background-color:#172C83;color:#FFFFFF;font-size:14px;font-weight:700;text-decoration:none;">Open My Tokens</a>
              </div>""",
)

CHECK_IN_QR_HTML = """<table role="presentation" width="100%" cellspacing="0" cellpadding="0" style="margin:0 0 20px;background-color:#F8FAFE;border:1px solid #DCE7F7;border-radius:14px;">
  <tr>
    <td align="center" style="padding:20px 20px 18px;text-align:center;">
      <div style="margin:0 0 12px;font-size:11px;font-weight:700;letter-spacing:0.12em;text-transform:uppercase;color:#315CEB;">Check-In QR Pass</div>
      <table role="presentation" cellspacing="0" cellpadding="0" align="center" style="margin:0 auto;background-color:#FFFFFF;border:1px solid #E2EAF6;border-radius:12px;">
        <tr>
          <td align="center" style="padding:12px;background-color:#FFFFFF;border-radius:12px;">
            <img src="cid:digiq-check-in" width="208" height="208" alt="Token check-in QR code" style="display:block;width:208px;height:208px;border:0;outline:none;text-decoration:none;margin:0 auto;" />
          </td>
        </tr>
      </table>
      <p style="margin:14px 0 6px;font-size:13.5px;line-height:1.55;color:#172B4D;">Show this QR at the front desk or scan it at the clinic Check-In Kiosk on your appointment date.</p>
      <p style="margin:0;font-size:12px;line-height:1.5;color:#64748B;">Keep this pass private. A PNG copy is attached.</p>
    </td>
  </tr>
</table>"""

_BRANDED_FOOTER_BOUNDARY_RE = re.compile(
    r"(</td>\s*</tr>\s*<tr\b[^>]*>\s*<td\b[^>]*>(?:(?!</td\b).)*?DigiQ Healthcare Operations Platform)",
    re.IGNORECASE | re.DOTALL,
)


def _inject_check_in_qr_html(rendered_html: str) -> str:
    if "cid:digiq-check-in" in rendered_html:
        return rendered_html
    updated_html, replacements = _BRANDED_FOOTER_BOUNDARY_RE.subn(
        lambda match: f"{CHECK_IN_QR_HTML}\n{match.group(1)}",
        rendered_html,
        count=1,
    )
    if replacements:
        return updated_html
    updated_html, replacements = re.subn(
        r"</body>",
        lambda match: f"{CHECK_IN_QR_HTML}{match.group(0)}",
        rendered_html,
        count=1,
        flags=re.IGNORECASE,
    )
    if replacements:
        return updated_html
    return rendered_html + CHECK_IN_QR_HTML

DEFAULT_APPOINTMENT_BOOKED_PATIENT_EMAIL_HTML = _branded_email_html(
    title="Appointment Confirmed — Token {{token_code}}",
    header_title="DigiQ Doctors",
    header_subtitle="Appointment Confirmed · {{token_code}}",
    body_html="""<p style="margin:0 0 12px;font-size:15px;line-height:1.6;color:#172B4D;">Hello <strong>{{patient_name}}</strong>,</p>
              <p style="margin:0 0 20px;font-size:14px;line-height:1.65;color:#4A5975;">
                Your appointment token with <strong>{{doctor_name}}</strong> at <strong>{{clinic_name}}</strong> is confirmed.
              </p>
              <div style="margin:0 0 24px;padding:18px 20px;border-radius:14px;background-color:#F0F6FF;border:1px solid #C8DDF8;">
                <div style="font-size:11px;font-weight:700;letter-spacing:0.12em;text-transform:uppercase;color:#315CEB;margin-bottom:10px;">Token Details</div>
                <table role="presentation" width="100%" cellspacing="0" cellpadding="0" style="font-size:13.5px;color:#172B4D;">
                  <tr><td style="padding:4px 0;color:#4A5975;width:140px;">Token Number:</td><td style="padding:4px 0;font-weight:800;color:#10235D;">{{token_code}}</td></tr>
                  <tr><td style="padding:4px 0;color:#4A5975;">Doctor:</td><td style="padding:4px 0;font-weight:700;">{{doctor_name}}</td></tr>
                  <tr><td style="padding:4px 0;color:#4A5975;">Clinic / Branch:</td><td style="padding:4px 0;font-weight:700;">{{clinic_name}} ({{branch_name}})</td></tr>
                  <tr><td style="padding:4px 0;color:#4A5975;">Date &amp; Slot:</td><td style="padding:4px 0;font-weight:700;">{{booking_date}} · {{slot_time}}</td></tr>
                  <tr><td style="padding:4px 0;color:#4A5975;">Tentative Turn:</td><td style="padding:4px 0;font-weight:700;">{{tentative_time}} (Arrive by {{arrival_time}})</td></tr>
                </table>
              </div>
              <div style="margin:0 0 16px;text-align:center;">
                {{check_in_qr_html}}
                <a href="{{portal_url}}" style="display:inline-block;padding:13px 28px;border-radius:10px;background-color:#172C83;color:#FFFFFF;font-size:14px;font-weight:700;text-decoration:none;">Track Live Queue</a>
              </div>""",
)

DEFAULT_APPOINTMENT_BOOKED_CLINIC_EMAIL_HTML = _branded_email_html(
    title="New Appointment Booked — Token {{token_code}}",
    header_title="DigiQ Clinic Operations",
    header_subtitle="New Booking · {{token_code}}",
    body_html="""<p style="margin:0 0 12px;font-size:15px;line-height:1.6;color:#172B4D;">Hello <strong>{{clinic_name}}</strong> team,</p>
              <p style="margin:0 0 20px;font-size:14px;line-height:1.65;color:#4A5975;">
                A new <strong>{{booking_source}}</strong> appointment has been booked for <strong>{{doctor_name}}</strong>.
              </p>
              <div style="margin:0 0 24px;padding:18px 20px;border-radius:14px;background-color:#F0F6FF;border:1px solid #C8DDF8;">
                <table role="presentation" width="100%" cellspacing="0" cellpadding="0" style="font-size:13.5px;color:#172B4D;">
                  <tr><td style="padding:4px 0;color:#4A5975;width:130px;">Token:</td><td style="padding:4px 0;font-weight:800;color:#10235D;">{{token_code}}</td></tr>
                  <tr><td style="padding:4px 0;color:#4A5975;">Patient:</td><td style="padding:4px 0;font-weight:700;">{{patient_name}} ({{patient_phone}})</td></tr>
                  <tr><td style="padding:4px 0;color:#4A5975;">Doctor:</td><td style="padding:4px 0;font-weight:700;">{{doctor_name}}</td></tr>
                  <tr><td style="padding:4px 0;color:#4A5975;">Branch:</td><td style="padding:4px 0;font-weight:700;">{{branch_name}}</td></tr>
                  <tr><td style="padding:4px 0;color:#4A5975;">Date &amp; Slot:</td><td style="padding:4px 0;font-weight:700;">{{booking_date}} · {{slot_time}}</td></tr>
                </table>
              </div>
              <div style="margin:0 0 16px;text-align:center;">
                <a href="{{portal_url}}" style="display:inline-block;padding:13px 28px;border-radius:10px;background-color:#172C83;color:#FFFFFF;font-size:14px;font-weight:700;text-decoration:none;">Open Live OPD Queue</a>
              </div>""",
)

DEFAULT_APPOINTMENT_RESCHEDULED_EMAIL_HTML = _branded_email_html(
    title="Appointment Rescheduled — Token {{token_code}}",
    header_title="DigiQ Doctors",
    header_subtitle="Appointment Rescheduled",
    body_html="""<p style="margin:0 0 12px;font-size:15px;line-height:1.6;color:#172B4D;">Hello <strong>{{patient_name}}</strong>,</p>
              <p style="margin:0 0 20px;font-size:14px;line-height:1.65;color:#4A5975;">
                Your appointment with <strong>{{doctor_name}}</strong> at <strong>{{clinic_name}}</strong> has been rescheduled.
              </p>
              <div style="margin:0 0 24px;padding:18px 20px;border-radius:14px;background-color:#F0F6FF;border:1px solid #C8DDF8;font-size:13.5px;line-height:1.7;color:#172B4D;">
                <strong>New Token:</strong> {{token_code}}<br/>
                <strong>Date &amp; Slot:</strong> {{booking_date}} · {{slot_time}}<br/>
                <strong>Tentative Time:</strong> {{tentative_time}}
              </div>
              <div style="margin:0 0 16px;text-align:center;">
                <a href="{{portal_url}}" style="display:inline-block;padding:13px 28px;border-radius:10px;background-color:#172C83;color:#FFFFFF;font-size:14px;font-weight:700;text-decoration:none;">View Updated Token</a>
              </div>""",
)

DEFAULT_APPOINTMENT_CANCELLED_BY_PATIENT_EMAIL_HTML = _branded_email_html(
    title="Patient Cancelled Token {{token_code}}",
    header_title="DigiQ Clinic Operations",
    header_subtitle="Appointment Cancelled by Patient",
    body_html="""<p style="margin:0 0 12px;font-size:15px;line-height:1.6;color:#172B4D;">Hello <strong>{{clinic_name}}</strong> team,</p>
              <p style="margin:0 0 20px;font-size:14px;line-height:1.65;color:#4A5975;">
                <strong>{{patient_name}}</strong> ({{patient_phone}}) cancelled Token <strong>{{token_code}}</strong> with <strong>{{doctor_name}}</strong> for {{booking_date}} ({{slot_time}}).
              </p>
              <div style="margin:0 0 22px;padding:16px 20px;border-radius:14px;background-color:#FEF2F2;border:1px solid #FECACA;font-size:13px;line-height:1.6;color:#991B1B;">
                <strong>Branch:</strong> {{branch_name}}<br/>
                <strong>Reason:</strong> {{reason}}
              </div>
              <div style="margin:0 0 16px;text-align:center;">
                <a href="{{portal_url}}" style="display:inline-block;padding:13px 28px;border-radius:10px;background-color:#172C83;color:#FFFFFF;font-size:14px;font-weight:700;text-decoration:none;">View Clinic Queue</a>
              </div>""",
)

DEFAULT_APPOINTMENT_CANCELLED_BY_CLINIC_EMAIL_HTML = _branded_email_html(
    title="Appointment Cancelled — Token {{token_code}}",
    header_title="DigiQ Doctors",
    header_subtitle="Appointment Cancelled",
    body_html="""<p style="margin:0 0 12px;font-size:15px;line-height:1.6;color:#172B4D;">Hello <strong>{{patient_name}}</strong>,</p>
              <p style="margin:0 0 20px;font-size:14px;line-height:1.65;color:#4A5975;">
                Your Token <strong>{{token_code}}</strong> with <strong>{{doctor_name}}</strong> at <strong>{{clinic_name}}</strong> ({{branch_name}}) on {{booking_date}} ({{slot_time}}) has been cancelled.
              </p>
              <div style="margin:0 0 22px;padding:16px 20px;border-radius:14px;background-color:#FEF2F2;border:1px solid #FECACA;font-size:13px;line-height:1.6;color:#991B1B;">
                <strong>Reason:</strong> {{reason}}
              </div>
              <div style="margin:0 0 16px;text-align:center;">
                <a href="{{portal_url}}" style="display:inline-block;padding:13px 28px;border-radius:10px;background-color:#172C83;color:#FFFFFF;font-size:14px;font-weight:700;text-decoration:none;">View My Tokens</a>
              </div>""",
)

DEFAULT_APPOINTMENT_REMINDER_EMAIL_HTML = _branded_email_html(
    title="Appointment Reminder — Token {{token_code}}",
    header_title="DigiQ Doctors",
    header_subtitle="Upcoming Appointment Reminder",
    body_html="""<p style="margin:0 0 12px;font-size:15px;line-height:1.6;color:#172B4D;">Hello <strong>{{patient_name}}</strong>,</p>
              <p style="margin:0 0 20px;font-size:14px;line-height:1.65;color:#4A5975;">
                This is a reminder for your upcoming appointment with <strong>{{doctor_name}}</strong> at <strong>{{clinic_name}}</strong>.
              </p>
              <div style="margin:0 0 24px;padding:18px 20px;border-radius:14px;background-color:#F0F6FF;border:1px solid #C8DDF8;font-size:13.5px;line-height:1.7;color:#172B4D;">
                <strong>Token:</strong> {{token_code}}<br/>
                <strong>Date &amp; Slot:</strong> {{booking_date}} · {{slot_time}}<br/>
                <strong>Recommended Arrival:</strong> {{arrival_time}}
              </div>
              <div style="margin:0 0 16px;text-align:center;">
                <a href="{{portal_url}}" style="display:inline-block;padding:13px 28px;border-radius:10px;background-color:#172C83;color:#FFFFFF;font-size:14px;font-weight:700;text-decoration:none;">Check Live Queue Status</a>
              </div>""",
)

DEFAULT_QUEUE_TURN_APPROACHING_EMAIL_HTML = _branded_email_html(
    title="Your Turn Is Approaching — Token {{token_code}}",
    header_title="DigiQ Live Queue",
    header_subtitle="Turn Approaching Alert",
    body_html="""<p style="margin:0 0 12px;font-size:15px;line-height:1.6;color:#172B4D;">Hello <strong>{{patient_name}}</strong>,</p>
              <p style="margin:0 0 20px;font-size:14px;line-height:1.65;color:#4A5975;">
                Your turn for <strong>{{doctor_name}}</strong> at <strong>{{clinic_name}}</strong> is approaching. Only <strong>{{patients_ahead}}</strong> waiting patients are ahead of you.
              </p>
              <div style="margin:0 0 24px;padding:18px 20px;border-radius:14px;background-color:#ECFEFF;border:1px solid #A5F3FC;font-size:13.5px;line-height:1.7;color:#155E75;">
                <strong>Your Token:</strong> {{token_code}}<br/>
                <strong>Patients Ahead:</strong> {{patients_ahead}}<br/>
                <strong>OPD Cabin / Room:</strong> {{room_name}}<br/>
                <strong>Estimated Consultation:</strong> {{tentative_time}}
              </div>
              <div style="margin:0 0 16px;text-align:center;">
                <a href="{{portal_url}}" style="display:inline-block;padding:13px 28px;border-radius:10px;background-color:#172C83;color:#FFFFFF;font-size:14px;font-weight:700;text-decoration:none;">Track Live Queue</a>
              </div>""",
)

DEFAULT_QUEUE_TURN_NEXT_EMAIL_HTML = _branded_email_html(
    title="You Are Next in Queue — Token {{token_code}}",
    header_title="DigiQ Live Queue",
    header_subtitle="You Are Up Next",
    body_html="""<p style="margin:0 0 12px;font-size:15px;line-height:1.6;color:#172B4D;">Hello <strong>{{patient_name}}</strong>,</p>
              <p style="margin:0 0 20px;font-size:14px;line-height:1.65;color:#4A5975;">
                You are <strong>next in line</strong> to see <strong>{{doctor_name}}</strong> at <strong>{{clinic_name}}</strong>. Please wait near the OPD room so you do not miss your call.
              </p>
              <div style="margin:0 0 24px;padding:18px 20px;border-radius:14px;background-color:#ECFDF5;border:1px solid #A7F3D0;font-size:13.5px;line-height:1.7;color:#065F46;">
                <strong>Your Token:</strong> {{token_code}}<br/>
                <strong>Queue Status:</strong> Next in Line<br/>
                <strong>OPD Cabin / Room:</strong> {{room_name}}<br/>
                <strong>Estimated Time:</strong> {{tentative_time}}
              </div>
              <div style="margin:0 0 16px;text-align:center;">
                <a href="{{portal_url}}" style="display:inline-block;padding:13px 28px;border-radius:10px;background-color:#172C83;color:#FFFFFF;font-size:14px;font-weight:700;text-decoration:none;">Open Live Queue</a>
              </div>""",
)

DEFAULT_TOKEN_MISSED_EMAIL_HTML = _branded_email_html(
    title="Queue Turn Missed — Token {{token_code}}",
    header_title="DigiQ Doctors",
    header_subtitle="OPD Queue Update",
    body_html="""<p style="margin:0 0 12px;font-size:15px;line-height:1.6;color:#172B4D;">Hello <strong>{{patient_name}}</strong>,</p>
              <p style="margin:0 0 20px;font-size:14px;line-height:1.65;color:#4A5975;">
                Your turn for Token <strong>{{token_code}}</strong> with <strong>{{doctor_name}}</strong> at <strong>{{clinic_name}}</strong> was marked as missed (miss #{{miss_count}}).
              </p>
              <div style="margin:0 0 24px;padding:16px 20px;border-radius:14px;background-color:#FFFBEB;border:1px solid #FDE68A;font-size:13.5px;line-height:1.65;color:#92400E;">
                You have been repositioned to waiting position <strong>#{{queue_position}}</strong> (tentative time <strong>{{tentative_time}}</strong>). Please check in at the clinic desk to avoid automatic cancellation on a second miss.
              </div>
              <div style="margin:0 0 16px;text-align:center;">
                <a href="{{portal_url}}" style="display:inline-block;padding:13px 28px;border-radius:10px;background-color:#172C83;color:#FFFFFF;font-size:14px;font-weight:700;text-decoration:none;">View Live Queue</a>
              </div>""",
)

DEFAULT_OPD_SESSION_STATUS_EMAIL_HTML = _branded_email_html(
    title="OPD Queue Update — {{session_status}}",
    header_title="DigiQ Doctors",
    header_subtitle="OPD Session {{session_status}}",
    body_html="""<p style="margin:0 0 12px;font-size:15px;line-height:1.6;color:#172B4D;">Hello <strong>{{patient_name}}</strong>,</p>
              <p style="margin:0 0 20px;font-size:14px;line-height:1.65;color:#4A5975;">
                The OPD queue for <strong>{{doctor_name}}</strong> at <strong>{{clinic_name}}</strong> ({{booking_date}}, {{slot_time}}) has been updated to <strong>{{session_status}}</strong>.
              </p>
              <div style="margin:0 0 24px;padding:16px 20px;border-radius:14px;background-color:#F0F6FF;border:1px solid #C8DDF8;font-size:13.5px;line-height:1.65;color:#172B4D;">
                <strong>Your Token:</strong> {{token_code}}<br/>
                <strong>Clinic Note:</strong> {{reason}}
              </div>
              <div style="margin:0 0 16px;text-align:center;">
                <a href="{{portal_url}}" style="display:inline-block;padding:13px 28px;border-radius:10px;background-color:#172C83;color:#FFFFFF;font-size:14px;font-weight:700;text-decoration:none;">Check Live Queue</a>
              </div>""",
)

DEFAULT_OPD_ROOM_CHANGED_EMAIL_HTML = _branded_email_html(
    title="OPD Room Updated — {{room_name}}",
    header_title="DigiQ Doctors",
    header_subtitle="OPD Room Update",
    body_html="""<p style="margin:0 0 12px;font-size:15px;line-height:1.6;color:#172B4D;">Hello <strong>{{patient_name}}</strong>,</p>
              <p style="margin:0 0 20px;font-size:14px;line-height:1.65;color:#4A5975;">
                Please note that <strong>{{doctor_name}}</strong>'s OPD session at <strong>{{clinic_name}}</strong> ({{booking_date}}, {{slot_time}}) has moved to a new consultation room.
              </p>
              <div style="margin:0 0 24px;padding:16px 20px;border-radius:14px;background-color:#F0F6FF;border:1px solid #C8DDF8;font-size:13.5px;line-height:1.65;color:#172B4D;">
                <strong>Your Token:</strong> {{token_code}}<br/>
                <strong>New OPD Room:</strong> {{room_name}}<br/>
                <strong>Previous Room:</strong> {{previous_room_name}}
              </div>
              <div style="margin:0 0 16px;text-align:center;">
                <a href="{{portal_url}}" style="display:inline-block;padding:13px 28px;border-radius:10px;background-color:#172C83;color:#FFFFFF;font-size:14px;font-weight:700;text-decoration:none;">View Live Queue</a>
              </div>""",
)

DEFAULT_CONSULTATION_COMPLETED_EMAIL_HTML = _branded_email_html(
    title="Consultation Completed — Token {{token_code}}",
    header_title="DigiQ Doctors",
    header_subtitle="Visit Completed",
    body_html="""<p style="margin:0 0 12px;font-size:15px;line-height:1.6;color:#172B4D;">Hello <strong>{{patient_name}}</strong>,</p>
              <p style="margin:0 0 20px;font-size:14px;line-height:1.65;color:#4A5975;">
                Thank you for visiting <strong>{{clinic_name}}</strong>. Your consultation (Token <strong>{{token_code}}</strong>) with <strong>{{doctor_name}}</strong> on {{booking_date}} is marked complete.
              </p>
              <div style="margin:0 0 24px;text-align:center;">
                <a href="{{portal_url}}" style="display:inline-block;padding:13px 28px;border-radius:10px;background-color:#172C83;color:#FFFFFF;font-size:14px;font-weight:700;text-decoration:none;">View Visit History</a>
              </div>""",
)

DEFAULT_CLINIC_ACTIVATED_EMAIL_HTML = _branded_email_html(
    title="Your DigiQ Clinic Account Is Active",
    header_title="DigiQ Doctors",
    header_subtitle="Account Activated",
    body_html="""<p style="margin:0 0 12px;font-size:15px;line-height:1.6;color:#172B4D;">Hello <strong>{{clinic_name}}</strong>,</p>
              <p style="margin:0 0 20px;font-size:14px;line-height:1.65;color:#4A5975;">
                Your clinic account (<strong>{{clinic_slug}}</strong>) on <strong>DigiQ</strong> is now <strong>Active</strong>. You can sign in to manage doctors, schedules, and live OPD queues.
              </p>
              <div style="margin:0 0 22px;padding:16px 20px;border-radius:14px;background-color:#ECFDF5;border:1px solid #A7F3D0;font-size:13px;line-height:1.6;color:#065F46;">
                <strong>Note:</strong> {{reason}}
              </div>
              <div style="margin:0 0 16px;text-align:center;">
                <a href="{{login_url}}" style="display:inline-block;padding:13px 28px;border-radius:10px;background-color:#172C83;color:#FFFFFF;font-size:14px;font-weight:700;text-decoration:none;">Sign In to Clinic Portal</a>
              </div>""",
)

DEFAULT_CLINIC_SUSPENDED_EMAIL_HTML = _branded_email_html(
    title="DigiQ Clinic Account Status Update — {{status_label}}",
    header_title="DigiQ Doctors",
    header_subtitle="Account Status Notice",
    body_html="""<p style="margin:0 0 12px;font-size:15px;line-height:1.6;color:#172B4D;">Hello <strong>{{clinic_name}}</strong>,</p>
              <p style="margin:0 0 20px;font-size:14px;line-height:1.65;color:#4A5975;">
                Your clinic account status on <strong>DigiQ</strong> has been updated to <strong>{{status_label}}</strong>. Clinic Portal sign-in and public queue bookings may be restricted until reactivated.
              </p>
              <div style="margin:0 0 22px;padding:16px 20px;border-radius:14px;background-color:#FEF2F2;border:1px solid #FECACA;font-size:13px;line-height:1.6;color:#991B1B;">
                <strong>Reason:</strong> {{reason}}
              </div>
              <p style="margin:0;font-size:13px;line-height:1.6;color:#4A5975;">
                If you believe this was in error or need assistance, please contact DigiQ Support at {{support_url}}.
              </p>""",
)

DEFAULT_DOCTOR_STATUS_CHANGED_EMAIL_HTML = _branded_email_html(
    title="Doctor Profile Status Updated — {{status_label}}",
    header_title="DigiQ Doctor Portal",
    header_subtitle="Profile Status Update",
    body_html="""<p style="margin:0 0 12px;font-size:15px;line-height:1.6;color:#172B4D;">Hello <strong>{{doctor_name}}</strong>,</p>
              <p style="margin:0 0 20px;font-size:14px;line-height:1.65;color:#4A5975;">
                Your doctor profile at <strong>{{clinic_name}}</strong> has been marked as <strong>{{status_label}}</strong> on DigiQ.
              </p>
              <div style="margin:0 0 24px;text-align:center;">
                <a href="{{login_url}}" style="display:inline-block;padding:13px 28px;border-radius:10px;background-color:#172C83;color:#FFFFFF;font-size:14px;font-weight:700;text-decoration:none;">Open Doctor Portal</a>
              </div>""",
)

DEFAULT_SUPPORT_TICKET_CREATED_EMAIL_HTML = _branded_email_html(
    title="Support Ticket {{ticket_number}} Received",
    header_title="DigiQ Support",
    header_subtitle="Ticket Received · {{ticket_number}}",
    body_html="""<p style="margin:0 0 12px;font-size:15px;line-height:1.6;color:#172B4D;">Hello <strong>{{recipient_name}}</strong>,</p>
              <p style="margin:0 0 20px;font-size:14px;line-height:1.65;color:#4A5975;">
                We have received your support ticket <strong>{{ticket_number}}</strong> ({{category_label}}): <strong>{{ticket_subject}}</strong>. Our team will review it and reply shortly.
              </p>
              <div style="margin:0 0 24px;text-align:center;">
                <a href="{{portal_url}}" style="display:inline-block;padding:13px 28px;border-radius:10px;background-color:#172C83;color:#FFFFFF;font-size:14px;font-weight:700;text-decoration:none;">View Support Ticket</a>
              </div>""",
)

# Concise DLT-ready SMS bodies for the expanded catalog
DEFAULT_ADMIN_PASSWORD_CHANGED_SMS_BODY = (
    "DigiQ Security: Password for your Admin account ({{admin_name}}) was changed on {{changed_at}}. "
    "If you did not do this, contact your Super Admin immediately."
)
DEFAULT_CLINIC_PASSWORD_CHANGED_SMS_BODY = (
    "DigiQ Security: Password for {{clinic_name}} Clinic Portal was changed on {{changed_at}}. "
    "If you did not do this, reset your password immediately. - DigiQ"
)
DEFAULT_DOCTOR_LOGIN_OTP_SMS_BODY = (
    "Your DigiQ Doctor Portal login OTP for {{doctor_name}} is {{otp}}. "
    "Valid for {{expiry_minutes}} minutes. Do not share this code. - DigiQ Doctors"
)
DEFAULT_DOCTOR_PASSWORD_CHANGED_SMS_BODY = (
    "DigiQ Security: Your Doctor Portal password ({{doctor_name}}) was changed on {{changed_at}}. "
    "If you did not do this, contact DigiQ Support immediately."
)
DEFAULT_CLINIC_WELCOME_SMS_BODY = (
    "Welcome to DigiQ, {{clinic_name}}! Your clinic portal ({{clinic_slug}}) is ready. "
    "Sign in at {{login_url}} to add doctors and generate QR codes. - DigiQ Doctors"
)
DEFAULT_CLINIC_APPROVED_SMS_BODY = (
    "Congratulations {{clinic_name}}! Your DigiQ clinic registration is approved. "
    "Sign in at {{login_url}} to start accepting patient tokens. - DigiQ Doctors"
)
DEFAULT_BRANCH_CREDENTIALS_SMS_BODY = (
    "DigiQ Clinic Access for {{branch_name}} ({{group_name}}): Clinic ID {{clinic_login_id}}, "
    "Password {{password}}. Sign in at {{login_url}} - DigiQ Doctors"
)
DEFAULT_DOCTOR_ACTIVATION_WELCOME_SMS_BODY = (
    "Welcome {{doctor_name}}! Your DigiQ Doctor Portal is active and linked to {{clinic_name}}. "
    "Sign in at {{login_url}} - DigiQ Doctors"
)
DEFAULT_PATIENT_WELCOME_SMS_BODY = (
    "Welcome to DigiQ, {{patient_name}}! Track your live OPD queue tokens anytime at {{portal_url}} - DigiQ Doctors"
)
DEFAULT_APPOINTMENT_BOOKED_PATIENT_SMS_BODY = (
    "Confirmed: Token {{token_code}} for {{patient_name}} with {{doctor_name}} at {{clinic_name}} "
    "on {{booking_date}} ({{slot_time}}). Arrive by {{arrival_time}}. - DigiQ"
)
DEFAULT_APPOINTMENT_BOOKED_CLINIC_SMS_BODY = (
    "New {{booking_source}} booking: Token {{token_code}} for {{patient_name}} ({{patient_phone}}) "
    "with {{doctor_name}} on {{booking_date}} ({{slot_time}}). - DigiQ"
)
DEFAULT_APPOINTMENT_RESCHEDULED_SMS_BODY = (
    "Rescheduled: Token {{token_code}} for {{patient_name}} with {{doctor_name}} at {{clinic_name}} "
    "is now on {{booking_date}} ({{slot_time}}), est. {{tentative_time}}. - DigiQ"
)
DEFAULT_APPOINTMENT_CANCELLED_BY_PATIENT_SMS_BODY = (
    "Cancelled by patient: Token {{token_code}} ({{patient_name}}) with {{doctor_name}} "
    "on {{booking_date}} ({{tentative_time}}) has been cancelled. - DigiQ"
)
DEFAULT_APPOINTMENT_CANCELLED_BY_CLINIC_SMS_BODY = (
    "Appointment cancelled: Token {{token_code}} with {{doctor_name}} at {{clinic_name}} "
    "on {{booking_date}} ({{tentative_time}}) was cancelled. Reason: {{reason}} - DigiQ"
)
DEFAULT_APPOINTMENT_REMINDER_SMS_BODY = (
    "Reminder: Token {{token_code}} with {{doctor_name}} at {{clinic_name}} on {{booking_date}} "
    "({{slot_time}}). Recommended arrival: {{arrival_time}}. - DigiQ"
)
DEFAULT_QUEUE_TURN_APPROACHING_SMS_BODY = (
    "Almost your turn, {{patient_name}}! Token {{token_code}} for {{doctor_name}} at {{clinic_name}} "
    "({{room_name}}) has {{patients_ahead}} ahead. Est. time: {{tentative_time}}. - DigiQ"
)
DEFAULT_QUEUE_TURN_NEXT_SMS_BODY = (
    "You are next, {{patient_name}}! Token {{token_code}} for {{doctor_name}} at {{clinic_name}}. "
    "Please wait near {{room_name}} (est. {{tentative_time}}). - DigiQ"
)
DEFAULT_TOKEN_CALLED_SMS_BODY = (
    "Your turn now! Token {{token_code}} ({{patient_name}}) is called by {{doctor_name}} "
    "at {{clinic_name}}. Please proceed to {{room_name}}. - DigiQ"
)
DEFAULT_TOKEN_MISSED_SMS_BODY = (
    "Missed turn #{{miss_count}} for Token {{token_code}} with {{doctor_name}} at {{clinic_name}}. "
    "Moved to pos #{{queue_position}} (est. {{tentative_time}}). Check in at desk. - DigiQ"
)
DEFAULT_TOKEN_LATE_INSERTED_SMS_BODY = (
    "Queue updated: Token {{token_code}} with {{doctor_name}} at {{clinic_name}} was reinserted "
    "at pos #{{queue_position}} (est. {{tentative_time}}). - DigiQ"
)
DEFAULT_OPD_SESSION_STATUS_SMS_BODY = (
    "OPD Update ({{clinic_name}}): {{doctor_name}}'s {{slot_time}} queue on {{booking_date}} "
    "is {{session_status}}. Token {{token_code}}. Note: {{reason}} - DigiQ"
)
DEFAULT_OPD_ROOM_CHANGED_SMS_BODY = (
    "OPD Room Update ({{clinic_name}}): {{doctor_name}}'s {{slot_time}} consultation has moved "
    "to {{room_name}} (was {{previous_room_name}}). Token {{token_code}} - DigiQ"
)
DEFAULT_CONSULTATION_COMPLETED_SMS_BODY = (
    "Thank you {{patient_name}}! Your consultation (Token {{token_code}}) with {{doctor_name}} "
    "at {{clinic_name}} is complete. View history: {{portal_url}} - DigiQ"
)
DEFAULT_CLINIC_ACTIVATED_SMS_BODY = (
    "DigiQ Update: Your clinic account {{clinic_name}} is now Active. "
    "Sign in at {{login_url}} to manage doctors and live OPD queues. - DigiQ"
)
DEFAULT_CLINIC_SUSPENDED_SMS_BODY = (
    "DigiQ Notice: Your clinic account {{clinic_name}} status changed to {{status_label}}. "
    "Reason: {{reason}}. Contact DigiQ Support for help."
)
DEFAULT_DOCTOR_STATUS_CHANGED_SMS_BODY = (
    "DigiQ Update: {{doctor_name}}, your profile at {{clinic_name}} is now {{status_label}}. "
    "Check details at {{login_url}} - DigiQ"
)
DEFAULT_SUPPORT_TICKET_CREATED_SMS_BODY = (
    "DigiQ Support: Ticket {{ticket_number}} ({{ticket_subject}}) has been received. "
    "Our team will respond shortly. - DigiQ"
)

DEFAULT_CLINIC_DAILY_SUMMARY_EMAIL_HTML = _branded_email_html(
    title="Clinic Daily OPD & Token Summary",
    header_title="DigiQ Doctors",
    header_subtitle="Clinic Daily Summary",
    body_html="""<p style="margin:0 0 6px;font-size:15px;line-height:1.5;color:#172B4D;">Hello <strong>{{clinic_name}}</strong>,</p>
              <p style="margin:0 0 20px;font-size:13px;line-height:1.6;color:#4A5975;">
                Here is your end-of-day OPD and token snapshot for <strong>{{summary_date}}</strong>.
              </p>
              <table role="presentation" width="100%" cellspacing="0" cellpadding="0" style="margin:0 0 18px;border-collapse:separate;border-spacing:8px 0;">
                <tr>
                  <td width="33%" style="padding:14px 12px;border-radius:12px;background-color:#F0F6FF;border:1px solid #C8DDF8;text-align:center;">
                    <div style="font-size:11px;font-weight:700;text-transform:uppercase;letter-spacing:0.06em;color:#315CEB;">OPDs Run</div>
                    <div style="margin-top:4px;font-size:24px;font-weight:800;color:#10235D;">{{opds_run}}</div>
                  </td>
                  <td width="33%" style="padding:14px 12px;border-radius:12px;background-color:#F0F6FF;border:1px solid #C8DDF8;text-align:center;">
                    <div style="font-size:11px;font-weight:700;text-transform:uppercase;letter-spacing:0.06em;color:#315CEB;">Total Tokens</div>
                    <div style="margin-top:4px;font-size:24px;font-weight:800;color:#10235D;">{{total_tokens}}</div>
                  </td>
                  <td width="33%" style="padding:14px 12px;border-radius:12px;background-color:#F0F6FF;border:1px solid #C8DDF8;text-align:center;">
                    <div style="font-size:11px;font-weight:700;text-transform:uppercase;letter-spacing:0.06em;color:#315CEB;">Doctors On Duty</div>
                    <div style="margin-top:4px;font-size:24px;font-weight:800;color:#10235D;">{{doctors_on_duty}}</div>
                  </td>
                </tr>
              </table>
              <table role="presentation" width="100%" cellspacing="0" cellpadding="0" style="margin:0 0 22px;border-radius:12px;background-color:#F8FAFE;border:1px solid #E2EAF6;">
                <tr>
                  <td width="25%" style="padding:12px 8px;text-align:center;border-right:1px solid #E2EAF6;">
                    <div style="font-size:11px;color:#64748B;">Completed</div>
                    <div style="margin-top:2px;font-size:16px;font-weight:700;color:#0F766E;">{{completed_tokens}}</div>
                  </td>
                  <td width="25%" style="padding:12px 8px;text-align:center;border-right:1px solid #E2EAF6;">
                    <div style="font-size:11px;color:#64748B;">Waiting / Active</div>
                    <div style="margin-top:2px;font-size:16px;font-weight:700;color:#1D4ED8;">{{active_tokens}}</div>
                  </td>
                  <td width="25%" style="padding:12px 8px;text-align:center;border-right:1px solid #E2EAF6;">
                    <div style="font-size:11px;color:#64748B;">Missed / No-Show</div>
                    <div style="margin-top:2px;font-size:16px;font-weight:700;color:#B45309;">{{missed_tokens}}</div>
                  </td>
                  <td width="25%" style="padding:12px 8px;text-align:center;">
                    <div style="font-size:11px;color:#64748B;">Cancelled</div>
                    <div style="margin-top:2px;font-size:16px;font-weight:700;color:#B91C1C;">{{cancelled_tokens}}</div>
                  </td>
                </tr>
              </table>
              <div style="margin:0 0 8px;font-size:12px;font-weight:700;text-transform:uppercase;letter-spacing:0.06em;color:#4A5975;">Doctor-Wise Breakdown</div>
              <table role="presentation" width="100%" cellspacing="0" cellpadding="0" style="margin:0 0 22px;border-collapse:collapse;border:1px solid #E2EAF6;border-radius:10px;overflow:hidden;font-size:13px;">
                <thead>
                  <tr style="background-color:#F0F6FF;color:#10235D;">
                    <th align="left" style="padding:9px 12px;font-size:11px;font-weight:700;text-transform:uppercase;letter-spacing:0.04em;border-bottom:1px solid #E2EAF6;">Doctor</th>
                    <th align="right" style="padding:9px 10px;font-size:11px;font-weight:700;text-transform:uppercase;letter-spacing:0.04em;border-bottom:1px solid #E2EAF6;">OPDs</th>
                    <th align="right" style="padding:9px 10px;font-size:11px;font-weight:700;text-transform:uppercase;letter-spacing:0.04em;border-bottom:1px solid #E2EAF6;">Tokens</th>
                    <th align="right" style="padding:9px 12px;font-size:11px;font-weight:700;text-transform:uppercase;letter-spacing:0.04em;border-bottom:1px solid #E2EAF6;">Completed</th>
                  </tr>
                </thead>
                <tbody>
                  {{doctor_breakdown_rows}}
                </tbody>
              </table>
              <div style="margin:0 0 8px;text-align:center;">
                <a href="{{portal_url}}" style="display:inline-block;padding:12px 26px;border-radius:10px;background-color:#172C83;color:#FFFFFF;font-size:13px;font-weight:700;text-decoration:none;">Open Clinic Portal</a>
              </div>""",
)

DEFAULT_CLINIC_GROUP_DAILY_SUMMARY_EMAIL_HTML = _branded_email_html(
    title="Clinic Group Daily OPD & Token Summary",
    header_title="DigiQ Doctors",
    header_subtitle="Clinic Group Daily Summary",
    body_html="""<p style="margin:0 0 6px;font-size:15px;line-height:1.5;color:#172B4D;">Hello <strong>{{group_name}}</strong>,</p>
              <p style="margin:0 0 20px;font-size:13px;line-height:1.6;color:#4A5975;">
                Here is your group-wide end-of-day OPD and token summary for <strong>{{summary_date}}</strong>.
              </p>
              <table role="presentation" width="100%" cellspacing="0" cellpadding="0" style="margin:0 0 18px;border-collapse:separate;border-spacing:6px 0;">
                <tr>
                  <td width="25%" style="padding:13px 8px;border-radius:12px;background-color:#F0F6FF;border:1px solid #C8DDF8;text-align:center;">
                    <div style="font-size:10px;font-weight:700;text-transform:uppercase;letter-spacing:0.05em;color:#315CEB;">Branches</div>
                    <div style="margin-top:4px;font-size:22px;font-weight:800;color:#10235D;">{{active_branches}}</div>
                  </td>
                  <td width="25%" style="padding:13px 8px;border-radius:12px;background-color:#F0F6FF;border:1px solid #C8DDF8;text-align:center;">
                    <div style="font-size:10px;font-weight:700;text-transform:uppercase;letter-spacing:0.05em;color:#315CEB;">OPDs Run</div>
                    <div style="margin-top:4px;font-size:22px;font-weight:800;color:#10235D;">{{opds_run}}</div>
                  </td>
                  <td width="25%" style="padding:13px 8px;border-radius:12px;background-color:#F0F6FF;border:1px solid #C8DDF8;text-align:center;">
                    <div style="font-size:10px;font-weight:700;text-transform:uppercase;letter-spacing:0.05em;color:#315CEB;">Total Tokens</div>
                    <div style="margin-top:4px;font-size:22px;font-weight:800;color:#10235D;">{{total_tokens}}</div>
                  </td>
                  <td width="25%" style="padding:13px 8px;border-radius:12px;background-color:#F0F6FF;border:1px solid #C8DDF8;text-align:center;">
                    <div style="font-size:10px;font-weight:700;text-transform:uppercase;letter-spacing:0.05em;color:#315CEB;">Active Doctors</div>
                    <div style="margin-top:4px;font-size:22px;font-weight:800;color:#10235D;">{{active_doctors}}</div>
                  </td>
                </tr>
              </table>
              <table role="presentation" width="100%" cellspacing="0" cellpadding="0" style="margin:0 0 22px;border-radius:12px;background-color:#F8FAFE;border:1px solid #E2EAF6;">
                <tr>
                  <td width="25%" style="padding:12px 8px;text-align:center;border-right:1px solid #E2EAF6;">
                    <div style="font-size:11px;color:#64748B;">Completed</div>
                    <div style="margin-top:2px;font-size:16px;font-weight:700;color:#0F766E;">{{completed_tokens}}</div>
                  </td>
                  <td width="25%" style="padding:12px 8px;text-align:center;border-right:1px solid #E2EAF6;">
                    <div style="font-size:11px;color:#64748B;">Waiting / Active</div>
                    <div style="margin-top:2px;font-size:16px;font-weight:700;color:#1D4ED8;">{{active_tokens}}</div>
                  </td>
                  <td width="25%" style="padding:12px 8px;text-align:center;border-right:1px solid #E2EAF6;">
                    <div style="font-size:11px;color:#64748B;">Missed / No-Show</div>
                    <div style="margin-top:2px;font-size:16px;font-weight:700;color:#B45309;">{{missed_tokens}}</div>
                  </td>
                  <td width="25%" style="padding:12px 8px;text-align:center;">
                    <div style="font-size:11px;color:#64748B;">Cancelled</div>
                    <div style="margin-top:2px;font-size:16px;font-weight:700;color:#B91C1C;">{{cancelled_tokens}}</div>
                  </td>
                </tr>
              </table>
              <div style="margin:0 0 8px;font-size:12px;font-weight:700;text-transform:uppercase;letter-spacing:0.06em;color:#4A5975;">Branch-Wise Breakdown</div>
              <table role="presentation" width="100%" cellspacing="0" cellpadding="0" style="margin:0 0 22px;border-collapse:collapse;border:1px solid #E2EAF6;border-radius:10px;overflow:hidden;font-size:13px;">
                <thead>
                  <tr style="background-color:#F0F6FF;color:#10235D;">
                    <th align="left" style="padding:9px 10px;font-size:11px;font-weight:700;text-transform:uppercase;letter-spacing:0.04em;border-bottom:1px solid #E2EAF6;">Branch</th>
                    <th align="right" style="padding:9px 8px;font-size:11px;font-weight:700;text-transform:uppercase;letter-spacing:0.04em;border-bottom:1px solid #E2EAF6;">OPDs</th>
                    <th align="right" style="padding:9px 8px;font-size:11px;font-weight:700;text-transform:uppercase;letter-spacing:0.04em;border-bottom:1px solid #E2EAF6;">Doctors</th>
                    <th align="right" style="padding:9px 8px;font-size:11px;font-weight:700;text-transform:uppercase;letter-spacing:0.04em;border-bottom:1px solid #E2EAF6;">Tokens</th>
                    <th align="right" style="padding:9px 10px;font-size:11px;font-weight:700;text-transform:uppercase;letter-spacing:0.04em;border-bottom:1px solid #E2EAF6;">Done</th>
                  </tr>
                </thead>
                <tbody>
                  {{branch_breakdown_rows}}
                </tbody>
              </table>
              <div style="margin:0 0 8px;text-align:center;">
                <a href="{{portal_url}}" style="display:inline-block;padding:12px 26px;border-radius:10px;background-color:#172C83;color:#FFFFFF;font-size:13px;font-weight:700;text-decoration:none;">Open Group Dashboard</a>
              </div>""",
)

DEFAULT_DOCTOR_DAILY_SUMMARY_EMAIL_HTML = _branded_email_html(
    title="Doctor Daily OPD & Token Summary",
    header_title="DigiQ Doctors",
    header_subtitle="Doctor Daily Summary",
    body_html="""<p style="margin:0 0 6px;font-size:15px;line-height:1.5;color:#172B4D;">Hello <strong>{{doctor_name}}</strong>,</p>
              <p style="margin:0 0 20px;font-size:13px;line-height:1.6;color:#4A5975;">
                Here is your consolidated end-of-day OPD and token summary for <strong>{{summary_date}}</strong>.
              </p>
              <table role="presentation" width="100%" cellspacing="0" cellpadding="0" style="margin:0 0 18px;border-collapse:separate;border-spacing:8px 0;">
                <tr>
                  <td width="33%" style="padding:14px 12px;border-radius:12px;background-color:#F0F6FF;border:1px solid #C8DDF8;text-align:center;">
                    <div style="font-size:11px;font-weight:700;text-transform:uppercase;letter-spacing:0.06em;color:#315CEB;">OPDs Run</div>
                    <div style="margin-top:4px;font-size:24px;font-weight:800;color:#10235D;">{{opds_run}}</div>
                  </td>
                  <td width="33%" style="padding:14px 12px;border-radius:12px;background-color:#F0F6FF;border:1px solid #C8DDF8;text-align:center;">
                    <div style="font-size:11px;font-weight:700;text-transform:uppercase;letter-spacing:0.06em;color:#315CEB;">Total Tokens</div>
                    <div style="margin-top:4px;font-size:24px;font-weight:800;color:#10235D;">{{total_tokens}}</div>
                  </td>
                  <td width="33%" style="padding:14px 12px;border-radius:12px;background-color:#F0F6FF;border:1px solid #C8DDF8;text-align:center;">
                    <div style="font-size:11px;font-weight:700;text-transform:uppercase;letter-spacing:0.06em;color:#315CEB;">Clinics</div>
                    <div style="margin-top:4px;font-size:24px;font-weight:800;color:#10235D;">{{clinics_count}}</div>
                  </td>
                </tr>
              </table>
              <table role="presentation" width="100%" cellspacing="0" cellpadding="0" style="margin:0 0 22px;border-radius:12px;background-color:#F8FAFE;border:1px solid #E2EAF6;">
                <tr>
                  <td width="25%" style="padding:12px 8px;text-align:center;border-right:1px solid #E2EAF6;">
                    <div style="font-size:11px;color:#64748B;">Completed</div>
                    <div style="margin-top:2px;font-size:16px;font-weight:700;color:#0F766E;">{{completed_tokens}}</div>
                  </td>
                  <td width="25%" style="padding:12px 8px;text-align:center;border-right:1px solid #E2EAF6;">
                    <div style="font-size:11px;color:#64748B;">Waiting / Active</div>
                    <div style="margin-top:2px;font-size:16px;font-weight:700;color:#1D4ED8;">{{active_tokens}}</div>
                  </td>
                  <td width="25%" style="padding:12px 8px;text-align:center;border-right:1px solid #E2EAF6;">
                    <div style="font-size:11px;color:#64748B;">Missed / No-Show</div>
                    <div style="margin-top:2px;font-size:16px;font-weight:700;color:#B45309;">{{missed_tokens}}</div>
                  </td>
                  <td width="25%" style="padding:12px 8px;text-align:center;">
                    <div style="font-size:11px;color:#64748B;">Cancelled</div>
                    <div style="margin-top:2px;font-size:16px;font-weight:700;color:#B91C1C;">{{cancelled_tokens}}</div>
                  </td>
                </tr>
              </table>
              <div style="margin:0 0 8px;font-size:12px;font-weight:700;text-transform:uppercase;letter-spacing:0.06em;color:#4A5975;">Clinic / Branch Breakdown</div>
              <table role="presentation" width="100%" cellspacing="0" cellpadding="0" style="margin:0 0 22px;border-collapse:collapse;border:1px solid #E2EAF6;border-radius:10px;overflow:hidden;font-size:13px;">
                <thead>
                  <tr style="background-color:#F0F6FF;color:#10235D;">
                    <th align="left" style="padding:9px 12px;font-size:11px;font-weight:700;text-transform:uppercase;letter-spacing:0.04em;border-bottom:1px solid #E2EAF6;">Clinic / Branch</th>
                    <th align="right" style="padding:9px 10px;font-size:11px;font-weight:700;text-transform:uppercase;letter-spacing:0.04em;border-bottom:1px solid #E2EAF6;">OPDs</th>
                    <th align="right" style="padding:9px 10px;font-size:11px;font-weight:700;text-transform:uppercase;letter-spacing:0.04em;border-bottom:1px solid #E2EAF6;">Tokens</th>
                    <th align="right" style="padding:9px 12px;font-size:11px;font-weight:700;text-transform:uppercase;letter-spacing:0.04em;border-bottom:1px solid #E2EAF6;">Completed</th>
                  </tr>
                </thead>
                <tbody>
                  {{clinic_breakdown_rows}}
                </tbody>
              </table>
              <div style="margin:0 0 8px;text-align:center;">
                <a href="{{portal_url}}" style="display:inline-block;padding:12px 26px;border-radius:10px;background-color:#172C83;color:#FFFFFF;font-size:13px;font-weight:700;text-decoration:none;">Open Doctor Portal</a>
              </div>""",
)

DEFAULT_CLINIC_TRIAL_EXPIRY_REMINDER_EMAIL_HTML = """<!DOCTYPE html>
<html lang="en">
<head>
  <meta charset="UTF-8" />
  <meta name="viewport" content="width=device-width, initial-scale=1.0" />
  <title>Your DigiQ Free Trial Expires Soon</title>
</head>
<body style="margin:0;padding:0;background-color:#F4F7FC;font-family:-apple-system,BlinkMacSystemFont,'Segoe UI',Roboto,Helvetica,Arial,sans-serif;color:#172B4D;">
  <table role="presentation" width="100%" cellspacing="0" cellpadding="0" style="background-color:#F4F7FC;padding:32px 16px;">
    <tr>
      <td align="center">
        <table role="presentation" width="100%" cellspacing="0" cellpadding="0" style="max-width:560px;background-color:#FFFFFF;border-radius:16px;border:1px solid #E2EAF6;overflow:hidden;box-shadow:0 12px 32px -16px rgba(16,35,93,0.16);">
          <tr>
            <td style="background:linear-gradient(135deg,#92400E 0%,#D97706 58%,#F59E0B 100%);padding:26px 32px;text-align:center;">
              <div style="font-size:22px;font-weight:800;letter-spacing:-0.02em;color:#FFFFFF;">DigiQ Free Trial Reminder</div>
              <div style="margin-top:4px;font-size:11px;font-weight:600;letter-spacing:0.16em;text-transform:uppercase;color:#FEF3C7;">{{days_remaining}} {{day_label}} Remaining</div>
            </td>
          </tr>
          <tr>
            <td style="padding:32px;">
              <p style="margin:0 0 12px;font-size:15px;line-height:1.6;color:#172B4D;">Hello <strong>{{clinic_name}}</strong>,</p>
              <p style="margin:0 0 20px;font-size:14px;line-height:1.65;color:#4A5975;">
                Your <strong>30-day DigiQ free trial</strong> will expire in <strong>{{days_remaining}} {{day_label}}</strong> on <strong>{{trial_end_date}}</strong>.
              </p>
              <div style="margin:0 0 22px;padding:18px 20px;border-radius:14px;background-color:#FFFBEB;border:1px solid #FDE68A;">
                <div style="font-size:11px;font-weight:700;letter-spacing:0.12em;text-transform:uppercase;color:#B45309;margin-bottom:8px;">Action Required: Enroll in a Plan</div>
                <p style="margin:0;font-size:13.5px;line-height:1.6;color:#78350F;">
                  Once your free trial expires, new patient bookings across your QR links, Clinic Portal, Doctor Portal, and Front Desk Portal will be locked. Enroll in a DigiQ plan now to keep your queues running smoothly and unlock additional branches and doctors.
                </p>
              </div>
              <div style="margin:0 0 24px;text-align:center;">
                <a href="{{login_url}}" style="display:inline-block;padding:13px 28px;border-radius:10px;background-color:#172C83;color:#FFFFFF;font-size:14px;font-weight:700;text-decoration:none;">Open Clinic Portal</a>
              </div>
              <p style="margin:0;font-size:12px;line-height:1.6;color:#718096;word-break:break-all;">
                Clinic Portal link: {{login_url}}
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

DEFAULT_ADMIN_CLINIC_TRIAL_EXPIRY_ALERT_EMAIL_HTML = """<!DOCTYPE html>
<html lang="en">
<head>
  <meta charset="UTF-8" />
  <meta name="viewport" content="width=device-width, initial-scale=1.0" />
  <title>Clinic Free Trial Expiring Soon</title>
</head>
<body style="margin:0;padding:0;background-color:#F4F7FC;font-family:-apple-system,BlinkMacSystemFont,'Segoe UI',Roboto,Helvetica,Arial,sans-serif;color:#172B4D;">
  <table role="presentation" width="100%" cellspacing="0" cellpadding="0" style="background-color:#F4F7FC;padding:32px 16px;">
    <tr>
      <td align="center">
        <table role="presentation" width="100%" cellspacing="0" cellpadding="0" style="max-width:560px;background-color:#FFFFFF;border-radius:16px;border:1px solid #E2EAF6;overflow:hidden;box-shadow:0 12px 32px -16px rgba(16,35,93,0.16);">
          <tr>
            <td style="background:linear-gradient(135deg,#10235D 0%,#172C83 58%,#087DE5 100%);padding:26px 32px;text-align:center;">
              <div style="font-size:22px;font-weight:800;letter-spacing:-0.02em;color:#FFFFFF;">DigiQ Super Admin Alert</div>
              <div style="margin-top:4px;font-size:11px;font-weight:600;letter-spacing:0.16em;text-transform:uppercase;color:#9DEAF2;">Free Trial Follow-Up · {{days_remaining}} {{day_label}} Left</div>
            </td>
          </tr>
          <tr>
            <td style="padding:32px;">
              <p style="margin:0 0 12px;font-size:15px;line-height:1.6;color:#172B4D;">Hello Super Admin,</p>
              <p style="margin:0 0 20px;font-size:14px;line-height:1.65;color:#4A5975;">
                <strong>{{clinic_name}}</strong> ({{clinic_type}}) has <strong>{{days_remaining}} {{day_label}}</strong> remaining in its 30-day free trial (ending <strong>{{trial_end_date}}</strong>). Please contact the clinic to assist with plan enrollment before patient bookings are locked.
              </p>
              <div style="margin:0 0 22px;padding:18px 20px;border-radius:14px;background-color:#F0F6FF;border:1px solid #C8DDF8;">
                <div style="font-size:11px;font-weight:700;letter-spacing:0.12em;text-transform:uppercase;color:#315CEB;margin-bottom:10px;">Clinic Contact Details</div>
                <p style="margin:0 0 6px;font-size:13.5px;color:#172B4D;"><strong>Clinic:</strong> {{clinic_name}} ({{clinic_type}})</p>
                <p style="margin:0 0 6px;font-size:13.5px;color:#172B4D;"><strong>Phone:</strong> {{clinic_phone}}</p>
                <p style="margin:0 0 6px;font-size:13.5px;color:#172B4D;"><strong>Email:</strong> {{clinic_email}}</p>
                <p style="margin:0;font-size:13.5px;color:#172B4D;"><strong>Trial Ends:</strong> {{trial_end_date}}</p>
              </div>
              <div style="margin:0 0 24px;text-align:center;">
                <a href="{{admin_trials_url}}" style="display:inline-block;padding:13px 28px;border-radius:10px;background-color:#172C83;color:#FFFFFF;font-size:14px;font-weight:700;text-decoration:none;">View Free Trials List</a>
              </div>
              <p style="margin:0;font-size:12px;line-height:1.6;color:#718096;word-break:break-all;">
                Super Admin link: {{admin_trials_url}}
              </p>
            </td>
          </tr>
          <tr>
            <td style="background-color:#F8FAFE;border-top:1px solid #E6ECF7;padding:18px 32px;text-align:center;font-size:11px;color:#718096;">
              DigiQ Healthcare Operations Platform · Super Admin Operations
            </td>
          </tr>
        </table>
      </td>
    </tr>
  </table>
</body>
</html>"""

DEFAULT_CLINIC_PLAN_EXPIRY_REMINDER_EMAIL_HTML = """<!DOCTYPE html>
<html lang="en">
<head>
  <meta charset="UTF-8" />
  <meta name="viewport" content="width=device-width, initial-scale=1.0" />
  <title>Your DigiQ Subscription Plan Expires Soon</title>
</head>
<body style="margin:0;padding:0;background-color:#F4F7FC;font-family:-apple-system,BlinkMacSystemFont,'Segoe UI',Roboto,Helvetica,Arial,sans-serif;color:#172B4D;">
  <table role="presentation" width="100%" cellspacing="0" cellpadding="0" style="background-color:#F4F7FC;padding:32px 16px;">
    <tr>
      <td align="center">
        <table role="presentation" width="100%" cellspacing="0" cellpadding="0" style="max-width:560px;background-color:#FFFFFF;border-radius:16px;border:1px solid #E2EAF6;overflow:hidden;box-shadow:0 12px 32px -16px rgba(16,35,93,0.16);">
          <tr>
            <td style="background:linear-gradient(135deg,#92400E 0%,#D97706 58%,#F59E0B 100%);padding:26px 32px;text-align:center;">
              <div style="font-size:22px;font-weight:800;letter-spacing:-0.02em;color:#FFFFFF;">DigiQ Plan Renewal Reminder</div>
              <div style="margin-top:4px;font-size:11px;font-weight:600;letter-spacing:0.16em;text-transform:uppercase;color:#FEF3C7;">{{days_remaining}} {{day_label}} Remaining</div>
            </td>
          </tr>
          <tr>
            <td style="padding:32px;">
              <p style="margin:0 0 12px;font-size:15px;line-height:1.6;color:#172B4D;">Hello <strong>{{clinic_name}}</strong>,</p>
              <p style="margin:0 0 20px;font-size:14px;line-height:1.65;color:#4A5975;">
                Your <strong>{{plan_name}}</strong> ({{billing_cycle}}) subscription plan will expire in <strong>{{days_remaining}} {{day_label}}</strong> on <strong>{{plan_expiry_date}}</strong>.
              </p>
              <div style="margin:0 0 22px;padding:18px 20px;border-radius:14px;background-color:#FFFBEB;border:1px solid #FDE68A;">
                <div style="font-size:11px;font-weight:700;letter-spacing:0.12em;text-transform:uppercase;color:#B45309;margin-bottom:8px;">Action Required: Renew Your Plan</div>
                <p style="margin:0;font-size:13.5px;line-height:1.6;color:#78350F;">
                  Once your subscription plan expires, new patient bookings across your QR links, Clinic Portal, Doctor Portal, and Front Desk Portal will be locked. Please contact DigiQ Super Admin to renew your plan before <strong>{{plan_expiry_date}}</strong> so your queues continue uninterrupted.
                </p>
              </div>
              <div style="margin:0 0 24px;text-align:center;">
                <a href="{{login_url}}" style="display:inline-block;padding:13px 28px;border-radius:10px;background-color:#172C83;color:#FFFFFF;font-size:14px;font-weight:700;text-decoration:none;">Open Clinic Portal</a>
              </div>
              <p style="margin:0;font-size:12px;line-height:1.6;color:#718096;word-break:break-all;">
                Clinic Portal link: {{login_url}}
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

DEFAULT_ADMIN_CLINIC_PLAN_EXPIRY_ALERT_EMAIL_HTML = """<!DOCTYPE html>
<html lang="en">
<head>
  <meta charset="UTF-8" />
  <meta name="viewport" content="width=device-width, initial-scale=1.0" />
  <title>Clinic Paid Plan Expiring Soon</title>
</head>
<body style="margin:0;padding:0;background-color:#F4F7FC;font-family:-apple-system,BlinkMacSystemFont,'Segoe UI',Roboto,Helvetica,Arial,sans-serif;color:#172B4D;">
  <table role="presentation" width="100%" cellspacing="0" cellpadding="0" style="background-color:#F4F7FC;padding:32px 16px;">
    <tr>
      <td align="center">
        <table role="presentation" width="100%" cellspacing="0" cellpadding="0" style="max-width:560px;background-color:#FFFFFF;border-radius:16px;border:1px solid #E2EAF6;overflow:hidden;box-shadow:0 12px 32px -16px rgba(16,35,93,0.16);">
          <tr>
            <td style="background:linear-gradient(135deg,#10235D 0%,#172C83 58%,#087DE5 100%);padding:26px 32px;text-align:center;">
              <div style="font-size:22px;font-weight:800;letter-spacing:-0.02em;color:#FFFFFF;">DigiQ Super Admin Alert</div>
              <div style="margin-top:4px;font-size:11px;font-weight:600;letter-spacing:0.16em;text-transform:uppercase;color:#9DEAF2;">Plan Renewal Follow-Up · {{days_remaining}} {{day_label}} Left</div>
            </td>
          </tr>
          <tr>
            <td style="padding:32px;">
              <p style="margin:0 0 12px;font-size:15px;line-height:1.6;color:#172B4D;">Hello Super Admin,</p>
              <p style="margin:0 0 20px;font-size:14px;line-height:1.65;color:#4A5975;">
                <strong>{{clinic_name}}</strong> ({{clinic_type}}) has <strong>{{days_remaining}} {{day_label}}</strong> remaining on its <strong>{{plan_name}}</strong> ({{billing_cycle}}) plan (expiring <strong>{{plan_expiry_date}}</strong>). Please contact the clinic to assist with renewal before patient bookings are locked.
              </p>
              <div style="margin:0 0 22px;padding:18px 20px;border-radius:14px;background-color:#F0F6FF;border:1px solid #C8DDF8;">
                <div style="font-size:11px;font-weight:700;letter-spacing:0.12em;text-transform:uppercase;color:#315CEB;margin-bottom:10px;">Clinic &amp; Plan Details</div>
                <p style="margin:0 0 6px;font-size:13.5px;color:#172B4D;"><strong>Clinic:</strong> {{clinic_name}} ({{clinic_type}})</p>
                <p style="margin:0 0 6px;font-size:13.5px;color:#172B4D;"><strong>Plan:</strong> {{plan_name}} ({{billing_cycle}})</p>
                <p style="margin:0 0 6px;font-size:13.5px;color:#172B4D;"><strong>Phone:</strong> {{clinic_phone}}</p>
                <p style="margin:0 0 6px;font-size:13.5px;color:#172B4D;"><strong>Email:</strong> {{clinic_email}}</p>
                <p style="margin:0;font-size:13.5px;color:#172B4D;"><strong>Plan Expires:</strong> {{plan_expiry_date}}</p>
              </div>
              <div style="margin:0 0 24px;text-align:center;">
                <a href="{{admin_clinic_url}}" style="display:inline-block;padding:13px 28px;border-radius:10px;background-color:#172C83;color:#FFFFFF;font-size:14px;font-weight:700;text-decoration:none;">Open Clinic Profile</a>
              </div>
              <p style="margin:0;font-size:12px;line-height:1.6;color:#718096;word-break:break-all;">
                Super Admin link: {{admin_clinic_url}}
              </p>
            </td>
          </tr>
          <tr>
            <td style="background-color:#F8FAFE;border-top:1px solid #E6ECF7;padding:18px 32px;text-align:center;font-size:11px;color:#718096;">
              DigiQ Healthcare Operations Platform · Super Admin Operations
            </td>
          </tr>
        </table>
      </td>
    </tr>
  </table>
</body>
</html>"""

DEFAULT_CLINIC_PLAN_EXPIRED_EMAIL_HTML = """<!DOCTYPE html>
<html lang="en">
<head>
  <meta charset="UTF-8" />
  <meta name="viewport" content="width=device-width, initial-scale=1.0" />
  <title>Your DigiQ Subscription Plan Has Expired</title>
</head>
<body style="margin:0;padding:0;background-color:#F4F7FC;font-family:-apple-system,BlinkMacSystemFont,'Segoe UI',Roboto,Helvetica,Arial,sans-serif;color:#172B4D;">
  <table role="presentation" width="100%" cellspacing="0" cellpadding="0" style="background-color:#F4F7FC;padding:32px 16px;">
    <tr>
      <td align="center">
        <table role="presentation" width="100%" cellspacing="0" cellpadding="0" style="max-width:560px;background-color:#FFFFFF;border-radius:16px;border:1px solid #E2EAF6;overflow:hidden;box-shadow:0 12px 32px -16px rgba(16,35,93,0.16);">
          <tr>
            <td style="background:linear-gradient(135deg,#991B1B 0%,#DC2626 58%,#EF4444 100%);padding:26px 32px;text-align:center;">
              <div style="font-size:22px;font-weight:800;letter-spacing:-0.02em;color:#FFFFFF;">DigiQ Subscription Expired</div>
              <div style="margin-top:4px;font-size:11px;font-weight:600;letter-spacing:0.16em;text-transform:uppercase;color:#FEE2E2;">Patient Bookings Locked</div>
            </td>
          </tr>
          <tr>
            <td style="padding:32px;">
              <p style="margin:0 0 12px;font-size:15px;line-height:1.6;color:#172B4D;">Hello <strong>{{clinic_name}}</strong>,</p>
              <p style="margin:0 0 20px;font-size:14px;line-height:1.65;color:#4A5975;">
                Your <strong>{{plan_name}}</strong> ({{billing_cycle}}) subscription plan expired on <strong>{{plan_expiry_date}}</strong>.
              </p>
              <div style="margin:0 0 22px;padding:18px 20px;border-radius:14px;background-color:#FEF2F2;border:1px solid #FECACA;">
                <div style="font-size:11px;font-weight:700;letter-spacing:0.12em;text-transform:uppercase;color:#B91C1C;margin-bottom:8px;">Patient Bookings Are Currently Locked</div>
                <p style="margin:0;font-size:13.5px;line-height:1.6;color:#7F1D1D;">
                  New patient bookings across your QR links, Clinic Portal, Doctor Portal, and Front Desk Portal are paused until your plan is renewed. Please contact DigiQ Super Admin to renew your subscription and resume bookings immediately.
                </p>
              </div>
              <div style="margin:0 0 24px;text-align:center;">
                <a href="{{login_url}}" style="display:inline-block;padding:13px 28px;border-radius:10px;background-color:#172C83;color:#FFFFFF;font-size:14px;font-weight:700;text-decoration:none;">Open Clinic Portal</a>
              </div>
              <p style="margin:0;font-size:12px;line-height:1.6;color:#718096;word-break:break-all;">
                Clinic Portal link: {{login_url}}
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

DEFAULT_ADMIN_CLINIC_PLAN_EXPIRED_ALERT_EMAIL_HTML = """<!DOCTYPE html>
<html lang="en">
<head>
  <meta charset="UTF-8" />
  <meta name="viewport" content="width=device-width, initial-scale=1.0" />
  <title>Clinic Paid Plan Expired — Bookings Locked</title>
</head>
<body style="margin:0;padding:0;background-color:#F4F7FC;font-family:-apple-system,BlinkMacSystemFont,'Segoe UI',Roboto,Helvetica,Arial,sans-serif;color:#172B4D;">
  <table role="presentation" width="100%" cellspacing="0" cellpadding="0" style="background-color:#F4F7FC;padding:32px 16px;">
    <tr>
      <td align="center">
        <table role="presentation" width="100%" cellspacing="0" cellpadding="0" style="max-width:560px;background-color:#FFFFFF;border-radius:16px;border:1px solid #E2EAF6;overflow:hidden;box-shadow:0 12px 32px -16px rgba(16,35,93,0.16);">
          <tr>
            <td style="background:linear-gradient(135deg,#991B1B 0%,#DC2626 58%,#EF4444 100%);padding:26px 32px;text-align:center;">
              <div style="font-size:22px;font-weight:800;letter-spacing:-0.02em;color:#FFFFFF;">DigiQ Super Admin Alert</div>
              <div style="margin-top:4px;font-size:11px;font-weight:600;letter-spacing:0.16em;text-transform:uppercase;color:#FEE2E2;">Plan Expired · Bookings Locked</div>
            </td>
          </tr>
          <tr>
            <td style="padding:32px;">
              <p style="margin:0 0 12px;font-size:15px;line-height:1.6;color:#172B4D;">Hello Super Admin,</p>
              <p style="margin:0 0 20px;font-size:14px;line-height:1.65;color:#4A5975;">
                <strong>{{clinic_name}}</strong> ({{clinic_type}})'s <strong>{{plan_name}}</strong> ({{billing_cycle}}) subscription plan expired on <strong>{{plan_expiry_date}}</strong>. Patient bookings are now locked until the plan is renewed.
              </p>
              <div style="margin:0 0 22px;padding:18px 20px;border-radius:14px;background-color:#FEF2F2;border:1px solid #FECACA;">
                <div style="font-size:11px;font-weight:700;letter-spacing:0.12em;text-transform:uppercase;color:#B91C1C;margin-bottom:10px;">Clinic &amp; Plan Details</div>
                <p style="margin:0 0 6px;font-size:13.5px;color:#172B4D;"><strong>Clinic:</strong> {{clinic_name}} ({{clinic_type}})</p>
                <p style="margin:0 0 6px;font-size:13.5px;color:#172B4D;"><strong>Plan:</strong> {{plan_name}} ({{billing_cycle}})</p>
                <p style="margin:0 0 6px;font-size:13.5px;color:#172B4D;"><strong>Phone:</strong> {{clinic_phone}}</p>
                <p style="margin:0 0 6px;font-size:13.5px;color:#172B4D;"><strong>Email:</strong> {{clinic_email}}</p>
                <p style="margin:0;font-size:13.5px;color:#172B4D;"><strong>Expired On:</strong> {{plan_expiry_date}}</p>
              </div>
              <div style="margin:0 0 24px;text-align:center;">
                <a href="{{admin_clinic_url}}" style="display:inline-block;padding:13px 28px;border-radius:10px;background-color:#172C83;color:#FFFFFF;font-size:14px;font-weight:700;text-decoration:none;">Open Clinic Profile</a>
              </div>
              <p style="margin:0;font-size:12px;line-height:1.6;color:#718096;word-break:break-all;">
                Super Admin link: {{admin_clinic_url}}
              </p>
            </td>
          </tr>
          <tr>
            <td style="background-color:#F8FAFE;border-top:1px solid #E6ECF7;padding:18px 32px;text-align:center;font-size:11px;color:#718096;">
              DigiQ Healthcare Operations Platform · Super Admin Operations
            </td>
          </tr>
        </table>
      </td>
    </tr>
  </table>
</body>
</html>"""

DEFAULT_CLINIC_QUOTA_WARNING_EMAIL_HTML = """<!DOCTYPE html>
<html lang="en">
<head>
  <meta charset="UTF-8" />
  <meta name="viewport" content="width=device-width, initial-scale=1.0" />
  <title>DigiQ Monthly {{channel_label}} Quota Warning</title>
</head>
<body style="margin:0;padding:0;background-color:#F4F7FC;font-family:-apple-system,BlinkMacSystemFont,'Segoe UI',Roboto,Helvetica,Arial,sans-serif;color:#172B4D;">
  <table role="presentation" width="100%" cellspacing="0" cellpadding="0" style="background-color:#F4F7FC;padding:32px 16px;">
    <tr>
      <td align="center">
        <table role="presentation" width="100%" cellspacing="0" cellpadding="0" style="max-width:560px;background-color:#FFFFFF;border-radius:16px;border:1px solid #E2EAF6;overflow:hidden;box-shadow:0 12px 32px -16px rgba(16,35,93,0.16);">
          <tr>
            <td style="background:linear-gradient(135deg,#92400E 0%,#D97706 58%,#F59E0B 100%);padding:26px 32px;text-align:center;">
              <div style="font-size:22px;font-weight:800;letter-spacing:-0.02em;color:#FFFFFF;">{{channel_label}} Quota Warning</div>
              <div style="margin-top:4px;font-size:11px;font-weight:600;letter-spacing:0.16em;text-transform:uppercase;color:#FEF3C7;">{{utilization_percent}}% Used · {{usage_month_label}}</div>
            </td>
          </tr>
          <tr>
            <td style="padding:32px;">
              <p style="margin:0 0 12px;font-size:15px;line-height:1.6;color:#172B4D;">Hello <strong>{{clinic_name}}</strong>,</p>
              <p style="margin:0 0 20px;font-size:14px;line-height:1.65;color:#4A5975;">
                Your clinic has used <strong>{{utilization_percent}}%</strong> of its monthly <strong>{{channel_label}}</strong> allowance for <strong>{{usage_month_label}}</strong> under the <strong>{{plan_name}}</strong> plan.
              </p>
              <div style="margin:0 0 22px;padding:18px 20px;border-radius:14px;background-color:#FFFBEB;border:1px solid #FDE68A;">
                <div style="font-size:11px;font-weight:700;letter-spacing:0.12em;text-transform:uppercase;color:#B45309;margin-bottom:10px;">Monthly {{channel_label}} Usage Summary</div>
                <table role="presentation" width="100%" cellspacing="0" cellpadding="0" style="font-size:13.5px;color:#172B4D;">
                  <tr>
                    <td style="padding:4px 0;color:#78350F;">Plan:</td>
                    <td align="right" style="padding:4px 0;font-weight:700;color:#78350F;">{{plan_name}}</td>
                  </tr>
                  <tr>
                    <td style="padding:4px 0;color:#78350F;">Billing Month:</td>
                    <td align="right" style="padding:4px 0;font-weight:700;color:#78350F;">{{usage_month_label}}</td>
                  </tr>
                  <tr>
                    <td style="padding:4px 0;color:#78350F;">Used / Allowance:</td>
                    <td align="right" style="padding:4px 0;font-weight:700;color:#78350F;">{{used_count}} / {{total_allowance}}</td>
                  </tr>
                  <tr>
                    <td style="padding:4px 0;color:#78350F;">Remaining:</td>
                    <td align="right" style="padding:4px 0;font-weight:700;color:#B45309;">{{remaining_count}}</td>
                  </tr>
                </table>
              </div>
              <p style="margin:0 0 22px;font-size:13.5px;line-height:1.6;color:#4A5975;">
                To avoid overage charges once you reach 100%, consider requesting a {{channel_label}} top-up pack from DigiQ support.
              </p>
              <div style="margin:0 0 24px;text-align:center;">
                <a href="{{portal_url}}" style="display:inline-block;padding:13px 28px;border-radius:10px;background-color:#172C83;color:#FFFFFF;font-size:14px;font-weight:700;text-decoration:none;">View Usage in Clinic Portal</a>
              </div>
              <p style="margin:0;font-size:12px;line-height:1.6;color:#718096;word-break:break-all;">
                Clinic Portal link: {{portal_url}}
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

DEFAULT_CLINIC_QUOTA_EXCEEDED_EMAIL_HTML = """<!DOCTYPE html>
<html lang="en">
<head>
  <meta charset="UTF-8" />
  <meta name="viewport" content="width=device-width, initial-scale=1.0" />
  <title>DigiQ Monthly {{channel_label}} Quota Reached</title>
</head>
<body style="margin:0;padding:0;background-color:#F4F7FC;font-family:-apple-system,BlinkMacSystemFont,'Segoe UI',Roboto,Helvetica,Arial,sans-serif;color:#172B4D;">
  <table role="presentation" width="100%" cellspacing="0" cellpadding="0" style="background-color:#F4F7FC;padding:32px 16px;">
    <tr>
      <td align="center">
        <table role="presentation" width="100%" cellspacing="0" cellpadding="0" style="max-width:560px;background-color:#FFFFFF;border-radius:16px;border:1px solid #E2EAF6;overflow:hidden;box-shadow:0 12px 32px -16px rgba(16,35,93,0.16);">
          <tr>
            <td style="background:linear-gradient(135deg,#7F1D1D 0%,#B91C1C 58%,#DC2626 100%);padding:26px 32px;text-align:center;">
              <div style="font-size:22px;font-weight:800;letter-spacing:-0.02em;color:#FFFFFF;">{{channel_label}} Quota Reached</div>
              <div style="margin-top:4px;font-size:11px;font-weight:600;letter-spacing:0.16em;text-transform:uppercase;color:#FEE2E2;">{{utilization_percent}}% Used · {{usage_month_label}}</div>
            </td>
          </tr>
          <tr>
            <td style="padding:32px;">
              <p style="margin:0 0 12px;font-size:15px;line-height:1.6;color:#172B4D;">Hello <strong>{{clinic_name}}</strong>,</p>
              <p style="margin:0 0 20px;font-size:14px;line-height:1.65;color:#4A5975;">
                Your clinic has reached or exceeded its monthly <strong>{{channel_label}}</strong> allowance for <strong>{{usage_month_label}}</strong> under the <strong>{{plan_name}}</strong> plan.
              </p>
              <div style="margin:0 0 22px;padding:18px 20px;border-radius:14px;background-color:#FEF2F2;border:1px solid #FECACA;">
                <div style="font-size:11px;font-weight:700;letter-spacing:0.12em;text-transform:uppercase;color:#B91C1C;margin-bottom:10px;">Monthly {{channel_label}} Usage Summary</div>
                <table role="presentation" width="100%" cellspacing="0" cellpadding="0" style="font-size:13.5px;color:#7F1D1D;">
                  <tr>
                    <td style="padding:4px 0;">Plan:</td>
                    <td align="right" style="padding:4px 0;font-weight:700;">{{plan_name}}</td>
                  </tr>
                  <tr>
                    <td style="padding:4px 0;">Billing Month:</td>
                    <td align="right" style="padding:4px 0;font-weight:700;">{{usage_month_label}}</td>
                  </tr>
                  <tr>
                    <td style="padding:4px 0;">Used / Allowance:</td>
                    <td align="right" style="padding:4px 0;font-weight:700;">{{used_count}} / {{total_allowance}}</td>
                  </tr>
                  <tr>
                    <td style="padding:4px 0;">Overage Messages:</td>
                    <td align="right" style="padding:4px 0;font-weight:700;color:#B91C1C;">{{overage_count}}</td>
                  </tr>
                </table>
              </div>
              <p style="margin:0 0 22px;font-size:13.5px;line-height:1.6;color:#4A5975;">
                Additional {{channel_label}} sends will accrue as overage unless a top-up pack is credited. Please contact DigiQ support to add a top-up pack and restore your remaining allowance.
              </p>
              <div style="margin:0 0 24px;text-align:center;">
                <a href="{{portal_url}}" style="display:inline-block;padding:13px 28px;border-radius:10px;background-color:#172C83;color:#FFFFFF;font-size:14px;font-weight:700;text-decoration:none;">Open Clinic Portal</a>
              </div>
              <p style="margin:0;font-size:12px;line-height:1.6;color:#718096;word-break:break-all;">
                Clinic Portal link: {{portal_url}}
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

DEFAULT_ADMIN_CLINIC_QUOTA_WARNING_EMAIL_HTML = """<!DOCTYPE html>
<html lang="en">
<head>
  <meta charset="UTF-8" />
  <meta name="viewport" content="width=device-width, initial-scale=1.0" />
  <title>Super Admin Alert: Clinic {{channel_label}} Quota Warning</title>
</head>
<body style="margin:0;padding:0;background-color:#F4F7FC;font-family:-apple-system,BlinkMacSystemFont,'Segoe UI',Roboto,Helvetica,Arial,sans-serif;color:#172B4D;">
  <table role="presentation" width="100%" cellspacing="0" cellpadding="0" style="background-color:#F4F7FC;padding:32px 16px;">
    <tr>
      <td align="center">
        <table role="presentation" width="100%" cellspacing="0" cellpadding="0" style="max-width:560px;background-color:#FFFFFF;border-radius:16px;border:1px solid #E2EAF6;overflow:hidden;box-shadow:0 12px 32px -16px rgba(16,35,93,0.16);">
          <tr>
            <td style="background:linear-gradient(135deg,#10235D 0%,#172C83 58%,#087DE5 100%);padding:26px 32px;text-align:center;">
              <div style="font-size:22px;font-weight:800;letter-spacing:-0.02em;color:#FFFFFF;">DigiQ Super Admin Alert</div>
              <div style="margin-top:4px;font-size:11px;font-weight:600;letter-spacing:0.16em;text-transform:uppercase;color:#FEF3C7;">{{channel_label}} Quota Warning · {{utilization_percent}}% Used</div>
            </td>
          </tr>
          <tr>
            <td style="padding:32px;">
              <p style="margin:0 0 12px;font-size:15px;line-height:1.6;color:#172B4D;">Hello Super Admin,</p>
              <p style="margin:0 0 20px;font-size:14px;line-height:1.65;color:#4A5975;">
                <strong>{{clinic_name}}</strong> ({{clinic_type}}) has reached <strong>{{utilization_percent}}%</strong> of its monthly <strong>{{channel_label}}</strong> allowance for <strong>{{usage_month_label}}</strong>.
              </p>
              <div style="margin:0 0 20px;padding:18px 20px;border-radius:14px;background-color:#FFFBEB;border:1px solid #FDE68A;">
                <div style="font-size:11px;font-weight:700;letter-spacing:0.12em;text-transform:uppercase;color:#B45309;margin-bottom:10px;">Quota Usage Details</div>
                <p style="margin:0 0 6px;font-size:13.5px;color:#78350F;"><strong>Plan:</strong> {{plan_name}}</p>
                <p style="margin:0 0 6px;font-size:13.5px;color:#78350F;"><strong>Channel:</strong> {{channel_label}} ({{usage_month_label}})</p>
                <p style="margin:0 0 6px;font-size:13.5px;color:#78350F;"><strong>Used / Allowance:</strong> {{used_count}} / {{total_allowance}} ({{utilization_percent}}%)</p>
                <p style="margin:0;font-size:13.5px;color:#78350F;"><strong>Remaining:</strong> {{remaining_count}}</p>
              </div>
              <div style="margin:0 0 22px;padding:16px 20px;border-radius:14px;background-color:#F0F6FF;border:1px solid #C8DDF8;">
                <div style="font-size:11px;font-weight:700;letter-spacing:0.12em;text-transform:uppercase;color:#315CEB;margin-bottom:8px;">Clinic Contact</div>
                <p style="margin:0 0 4px;font-size:13.5px;color:#172B4D;"><strong>Phone:</strong> {{clinic_phone}}</p>
                <p style="margin:0;font-size:13.5px;color:#172B4D;"><strong>Email:</strong> {{clinic_email}}</p>
              </div>
              <div style="margin:0 0 24px;text-align:center;">
                <a href="{{admin_clinic_url}}" style="display:inline-block;padding:13px 28px;border-radius:10px;background-color:#172C83;color:#FFFFFF;font-size:14px;font-weight:700;text-decoration:none;">Review Clinic Quota</a>
              </div>
              <p style="margin:0;font-size:12px;line-height:1.6;color:#718096;word-break:break-all;">
                Super Admin link: {{admin_clinic_url}}
              </p>
            </td>
          </tr>
          <tr>
            <td style="background-color:#F8FAFE;border-top:1px solid #E6ECF7;padding:18px 32px;text-align:center;font-size:11px;color:#718096;">
              DigiQ Healthcare Operations Platform · Super Admin Operations
            </td>
          </tr>
        </table>
      </td>
    </tr>
  </table>
</body>
</html>"""

DEFAULT_ADMIN_CLINIC_QUOTA_EXCEEDED_EMAIL_HTML = """<!DOCTYPE html>
<html lang="en">
<head>
  <meta charset="UTF-8" />
  <meta name="viewport" content="width=device-width, initial-scale=1.0" />
  <title>Super Admin Alert: Clinic {{channel_label}} Quota Exceeded</title>
</head>
<body style="margin:0;padding:0;background-color:#F4F7FC;font-family:-apple-system,BlinkMacSystemFont,'Segoe UI',Roboto,Helvetica,Arial,sans-serif;color:#172B4D;">
  <table role="presentation" width="100%" cellspacing="0" cellpadding="0" style="background-color:#F4F7FC;padding:32px 16px;">
    <tr>
      <td align="center">
        <table role="presentation" width="100%" cellspacing="0" cellpadding="0" style="max-width:560px;background-color:#FFFFFF;border-radius:16px;border:1px solid #E2EAF6;overflow:hidden;box-shadow:0 12px 32px -16px rgba(16,35,93,0.16);">
          <tr>
            <td style="background:linear-gradient(135deg,#7F1D1D 0%,#B91C1C 58%,#DC2626 100%);padding:26px 32px;text-align:center;">
              <div style="font-size:22px;font-weight:800;letter-spacing:-0.02em;color:#FFFFFF;">DigiQ Super Admin Alert</div>
              <div style="margin-top:4px;font-size:11px;font-weight:600;letter-spacing:0.16em;text-transform:uppercase;color:#FEE2E2;">{{channel_label}} Quota Reached · {{utilization_percent}}% Used</div>
            </td>
          </tr>
          <tr>
            <td style="padding:32px;">
              <p style="margin:0 0 12px;font-size:15px;line-height:1.6;color:#172B4D;">Hello Super Admin,</p>
              <p style="margin:0 0 20px;font-size:14px;line-height:1.65;color:#4A5975;">
                <strong>{{clinic_name}}</strong> ({{clinic_type}}) has reached or exceeded 100% of its monthly <strong>{{channel_label}}</strong> allowance for <strong>{{usage_month_label}}</strong>. Follow up with the clinic or credit a top-up pack to restore allowance.
              </p>
              <div style="margin:0 0 20px;padding:18px 20px;border-radius:14px;background-color:#FEF2F2;border:1px solid #FECACA;">
                <div style="font-size:11px;font-weight:700;letter-spacing:0.12em;text-transform:uppercase;color:#B91C1C;margin-bottom:10px;">Quota &amp; Overage Summary</div>
                <p style="margin:0 0 6px;font-size:13.5px;color:#7F1D1D;"><strong>Plan:</strong> {{plan_name}}</p>
                <p style="margin:0 0 6px;font-size:13.5px;color:#7F1D1D;"><strong>Channel:</strong> {{channel_label}} ({{usage_month_label}})</p>
                <p style="margin:0 0 6px;font-size:13.5px;color:#7F1D1D;"><strong>Used / Allowance:</strong> {{used_count}} / {{total_allowance}} ({{utilization_percent}}%)</p>
                <p style="margin:0;font-size:13.5px;color:#7F1D1D;"><strong>Overage Messages:</strong> {{overage_count}}</p>
              </div>
              <div style="margin:0 0 22px;padding:16px 20px;border-radius:14px;background-color:#F0F6FF;border:1px solid #C8DDF8;">
                <div style="font-size:11px;font-weight:700;letter-spacing:0.12em;text-transform:uppercase;color:#315CEB;margin-bottom:8px;">Clinic Contact</div>
                <p style="margin:0 0 4px;font-size:13.5px;color:#172B4D;"><strong>Phone:</strong> {{clinic_phone}}</p>
                <p style="margin:0;font-size:13.5px;color:#172B4D;"><strong>Email:</strong> {{clinic_email}}</p>
              </div>
              <div style="margin:0 0 24px;text-align:center;">
                <a href="{{admin_clinic_url}}" style="display:inline-block;padding:13px 28px;border-radius:10px;background-color:#172C83;color:#FFFFFF;font-size:14px;font-weight:700;text-decoration:none;">Manage Clinic Quota &amp; Top-Ups</a>
              </div>
              <p style="margin:0;font-size:12px;line-height:1.6;color:#718096;word-break:break-all;">
                Super Admin link: {{admin_clinic_url}}
              </p>
            </td>
          </tr>
          <tr>
            <td style="background-color:#F8FAFE;border-top:1px solid #E6ECF7;padding:18px 32px;text-align:center;font-size:11px;color:#718096;">
              DigiQ Healthcare Operations Platform · Super Admin Operations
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
        "template_key": "clinic_login_otp",
        "name": "Clinic Login OTP",
        "description": "Sent to a clinic's registered email address with a 6-digit one-time passcode for Clinic Portal OTP sign-in.",
        "subject": "Your DigiQ Clinic Portal Login OTP — {{otp}}",
        "body": DEFAULT_CLINIC_LOGIN_OTP_EMAIL_HTML,
        "dlt_template_id": None,
        "variables": ["clinic_name", "otp", "expiry_minutes"],
        "is_active": True,
    },
    {
        "channel": "email",
        "template_key": "clinic_registration_welcome",
        "name": "Clinic Registration Welcome",
        "description": "Sent to a clinic's email upon completing registration with 30-day free trial details, login link, and onboarding steps.",
        "subject": "Welcome to DigiQ, {{clinic_name}}! Your 30-Day Free Trial Is Active",
        "body": DEFAULT_CLINIC_WELCOME_EMAIL_HTML,
        "dlt_template_id": None,
        "variables": ["clinic_name", "clinic_slug", "login_url", "trial_end_date"],
    },
    {
        "channel": "email",
        "template_key": "clinic_trial_expiry_reminder",
        "name": "Clinic Free Trial Expiry Reminder",
        "description": "Automated email reminder sent to clinics at 5, 3, and 1 day before their 30-day free trial expires.",
        "subject": "Your DigiQ Free Trial expires in {{days_remaining}} {{day_label}} — Enroll in a Plan",
        "body": DEFAULT_CLINIC_TRIAL_EXPIRY_REMINDER_EMAIL_HTML,
        "dlt_template_id": None,
        "variables": ["clinic_name", "days_remaining", "day_label", "trial_end_date", "login_url"],
        "is_active": True,
    },
    {
        "channel": "email",
        "template_key": "admin_clinic_trial_expiry_alert",
        "name": "Super Admin Clinic Trial Expiry Alert",
        "description": "Automated email alert sent to Super Admins at 5, 3, and 1 day before a clinic's 30-day free trial expires.",
        "subject": "Action Needed: {{clinic_name}} Free Trial expires in {{days_remaining}} {{day_label}}",
        "body": DEFAULT_ADMIN_CLINIC_TRIAL_EXPIRY_ALERT_EMAIL_HTML,
        "dlt_template_id": None,
        "variables": [
            "clinic_name",
            "clinic_type",
            "clinic_phone",
            "clinic_email",
            "days_remaining",
            "day_label",
            "trial_end_date",
            "admin_trials_url",
        ],
        "is_active": True,
    },
    {
        "channel": "email",
        "template_key": "clinic_plan_expiry_reminder",
        "name": "Clinic Paid Plan Expiry Reminder",
        "description": "Automated email reminder sent to clinics at 5, 3, and 1 day before their paid subscription plan expires.",
        "subject": "Your DigiQ {{plan_name}} plan expires in {{days_remaining}} {{day_label}} — Renew Now",
        "body": DEFAULT_CLINIC_PLAN_EXPIRY_REMINDER_EMAIL_HTML,
        "dlt_template_id": None,
        "variables": [
            "clinic_name",
            "plan_name",
            "billing_cycle",
            "days_remaining",
            "day_label",
            "plan_expiry_date",
            "login_url",
        ],
        "is_active": True,
    },
    {
        "channel": "email",
        "template_key": "admin_clinic_plan_expiry_alert",
        "name": "Super Admin Clinic Paid Plan Expiry Alert",
        "description": "Automated email alert sent to Super Admins at 5, 3, and 1 day before a clinic's paid subscription plan expires.",
        "subject": "Action Needed: {{clinic_name}} ({{plan_name}}) expires in {{days_remaining}} {{day_label}}",
        "body": DEFAULT_ADMIN_CLINIC_PLAN_EXPIRY_ALERT_EMAIL_HTML,
        "dlt_template_id": None,
        "variables": [
            "clinic_name",
            "clinic_type",
            "clinic_phone",
            "clinic_email",
            "plan_name",
            "billing_cycle",
            "days_remaining",
            "day_label",
            "plan_expiry_date",
            "admin_clinic_url",
        ],
        "is_active": True,
    },
    {
        "channel": "email",
        "template_key": "clinic_plan_expired",
        "name": "Clinic Paid Plan Expired & Bookings Locked",
        "description": "Automated day-0 email alert sent to clinics when their paid subscription plan expires and patient bookings lock.",
        "subject": "Action Required: Your DigiQ {{plan_name}} plan has expired — Bookings Locked",
        "body": DEFAULT_CLINIC_PLAN_EXPIRED_EMAIL_HTML,
        "dlt_template_id": None,
        "variables": [
            "clinic_name",
            "plan_name",
            "billing_cycle",
            "plan_expiry_date",
            "login_url",
        ],
        "is_active": True,
    },
    {
        "channel": "email",
        "template_key": "admin_clinic_plan_expired_alert",
        "name": "Super Admin Clinic Paid Plan Expired Alert",
        "description": "Automated day-0 email alert sent to Super Admins when a clinic's paid subscription plan expires and patient bookings lock.",
        "subject": "Plan Expired (Bookings Locked): {{clinic_name}} — {{plan_name}}",
        "body": DEFAULT_ADMIN_CLINIC_PLAN_EXPIRED_ALERT_EMAIL_HTML,
        "dlt_template_id": None,
        "variables": [
            "clinic_name",
            "clinic_type",
            "clinic_phone",
            "clinic_email",
            "plan_name",
            "billing_cycle",
            "plan_expiry_date",
            "admin_clinic_url",
        ],
        "is_active": True,
    },
    {
        "channel": "email",
        "template_key": "clinic_quota_warning",
        "name": "Clinic Monthly Quota Warning (80%)",
        "description": "Sent to a clinic's contact email when monthly SMS or Email usage reaches 80% of the clinic's monthly allowance.",
        "subject": "{{channel_label}} Quota Alert: {{utilization_percent}}% used for {{usage_month_label}}",
        "body": DEFAULT_CLINIC_QUOTA_WARNING_EMAIL_HTML,
        "dlt_template_id": None,
        "variables": [
            "clinic_name",
            "plan_name",
            "channel_label",
            "usage_month_label",
            "used_count",
            "total_allowance",
            "remaining_count",
            "utilization_percent",
            "portal_url",
        ],
        "is_active": True,
    },
    {
        "channel": "email",
        "template_key": "clinic_quota_exceeded",
        "name": "Clinic Monthly Quota Exceeded (100%)",
        "description": "Sent to a clinic's contact email when monthly SMS or Email usage reaches or exceeds 100% of the clinic's monthly allowance.",
        "subject": "Action Required: {{channel_label}} monthly quota reached for {{usage_month_label}}",
        "body": DEFAULT_CLINIC_QUOTA_EXCEEDED_EMAIL_HTML,
        "dlt_template_id": None,
        "variables": [
            "clinic_name",
            "plan_name",
            "channel_label",
            "usage_month_label",
            "used_count",
            "total_allowance",
            "overage_count",
            "utilization_percent",
            "portal_url",
        ],
        "is_active": True,
    },
    {
        "channel": "email",
        "template_key": "admin_clinic_quota_warning",
        "name": "Super Admin Clinic Quota Warning (80%)",
        "description": "Sent to active Super Admins when a clinic's monthly SMS or Email usage reaches 80% of its monthly allowance.",
        "subject": "Quota Warning: {{clinic_name}} at {{utilization_percent}}% {{channel_label}} usage ({{usage_month_label}})",
        "body": DEFAULT_ADMIN_CLINIC_QUOTA_WARNING_EMAIL_HTML,
        "dlt_template_id": None,
        "variables": [
            "clinic_name",
            "clinic_type",
            "clinic_phone",
            "clinic_email",
            "plan_name",
            "channel_label",
            "usage_month_label",
            "used_count",
            "total_allowance",
            "remaining_count",
            "utilization_percent",
            "admin_clinic_url",
        ],
        "is_active": True,
    },
    {
        "channel": "email",
        "template_key": "admin_clinic_quota_exceeded",
        "name": "Super Admin Clinic Quota Exceeded (100%)",
        "description": "Sent to active Super Admins when a clinic's monthly SMS or Email usage reaches or exceeds 100% of its monthly allowance.",
        "subject": "Action Needed: {{clinic_name}} reached {{channel_label}} quota ({{usage_month_label}})",
        "body": DEFAULT_ADMIN_CLINIC_QUOTA_EXCEEDED_EMAIL_HTML,
        "dlt_template_id": None,
        "variables": [
            "clinic_name",
            "clinic_type",
            "clinic_phone",
            "clinic_email",
            "plan_name",
            "channel_label",
            "usage_month_label",
            "used_count",
            "total_allowance",
            "overage_count",
            "utilization_percent",
            "admin_clinic_url",
        ],
        "is_active": True,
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
    # --- Expanded Catalog: Auth & Security ---
    {
        "channel": "email",
        "template_key": "admin_password_changed",
        "name": "Admin Password Changed Alert",
        "description": "Security confirmation sent to an Admin user after their password is updated or reset.",
        "subject": "Your DigiQ Admin password was changed",
        "body": DEFAULT_ADMIN_PASSWORD_CHANGED_EMAIL_HTML,
        "dlt_template_id": None,
        "variables": ["admin_name", "changed_at", "login_url"],
        "is_active": True,
    },
    {
        "channel": "email",
        "template_key": "clinic_password_changed",
        "name": "Clinic Password Changed Alert",
        "description": "Security confirmation sent to a clinic's email after their Clinic Portal password is changed or reset.",
        "subject": "Your DigiQ Clinic Portal password was changed",
        "body": DEFAULT_CLINIC_PASSWORD_CHANGED_EMAIL_HTML,
        "dlt_template_id": None,
        "variables": ["clinic_name", "changed_at", "login_url"],
        "is_active": True,
    },
    {
        "channel": "sms",
        "template_key": "clinic_password_changed",
        "name": "Clinic Password Changed Alert",
        "description": "Security SMS alert sent to a clinic's mobile number after their password is changed or reset.",
        "subject": None,
        "body": DEFAULT_CLINIC_PASSWORD_CHANGED_SMS_BODY,
        "dlt_template_id": "",
        "variables": ["clinic_name", "changed_at"],
        "is_active": True,
    },
    {
        "channel": "email",
        "template_key": "doctor_login_otp",
        "name": "Doctor Login OTP",
        "description": "Sent to a doctor's email address with a 6-digit one-time passcode for Doctor Portal OTP sign-in.",
        "subject": "Your DigiQ Doctor Portal Login OTP — {{otp}}",
        "body": DEFAULT_DOCTOR_LOGIN_OTP_EMAIL_HTML,
        "dlt_template_id": None,
        "variables": ["doctor_name", "otp", "expiry_minutes"],
        "is_active": True,
    },
    {
        "channel": "sms",
        "template_key": "doctor_login_otp",
        "name": "Doctor Login OTP",
        "description": "DLT-ready SMS with a 6-digit OTP for Doctor Portal mobile OTP sign-in.",
        "subject": None,
        "body": DEFAULT_DOCTOR_LOGIN_OTP_SMS_BODY,
        "dlt_template_id": "",
        "variables": ["doctor_name", "otp", "expiry_minutes"],
        "is_active": True,
    },
    {
        "channel": "email",
        "template_key": "doctor_password_reset_link",
        "name": "Doctor Password Reset OTP",
        "description": "Sent to a doctor's email with a 6-digit OTP to reset their Doctor Portal password.",
        "subject": "Your DigiQ Doctor Portal password reset OTP",
        "body": DEFAULT_DOCTOR_PASSWORD_RESET_LINK_EMAIL_HTML,
        "dlt_template_id": None,
        "variables": ["doctor_name", "otp", "expiry_minutes"],
        "is_active": True,
    },
    {
        "channel": "email",
        "template_key": "doctor_password_changed",
        "name": "Doctor Password Changed Alert",
        "description": "Security confirmation sent to a doctor's email after their Doctor Portal password is updated or reset.",
        "subject": "Your DigiQ Doctor Portal password was changed",
        "body": DEFAULT_DOCTOR_PASSWORD_CHANGED_EMAIL_HTML,
        "dlt_template_id": None,
        "variables": ["doctor_name", "changed_at", "login_url"],
        "is_active": True,
    },
    {
        "channel": "sms",
        "template_key": "doctor_password_changed",
        "name": "Doctor Password Changed Alert",
        "description": "Security SMS alert sent to a doctor's mobile number after their Doctor Portal password is changed or reset.",
        "subject": None,
        "body": DEFAULT_DOCTOR_PASSWORD_CHANGED_SMS_BODY,
        "dlt_template_id": "",
        "variables": ["doctor_name", "changed_at"],
        "is_active": True,
    },
    # --- Expanded Catalog: Registration & Onboarding ---
    {
        "channel": "sms",
        "template_key": "clinic_registration_welcome",
        "name": "Clinic Registration Welcome",
        "description": "Welcome SMS sent to a clinic's mobile number upon completing registration.",
        "subject": None,
        "body": DEFAULT_CLINIC_WELCOME_SMS_BODY,
        "dlt_template_id": "",
        "variables": ["clinic_name", "clinic_slug", "login_url"],
        "is_active": True,
    },
    {
        "channel": "email",
        "template_key": "clinic_registration_approved",
        "name": "Clinic Registration Approved",
        "description": "Sent to a clinic's email when their registration is approved by Super Admin.",
        "subject": "Your DigiQ clinic registration is approved — {{clinic_name}}",
        "body": DEFAULT_CLINIC_APPROVED_EMAIL_HTML,
        "dlt_template_id": None,
        "variables": ["clinic_name", "clinic_slug", "login_url"],
        "is_active": False,
    },
    {
        "channel": "sms",
        "template_key": "clinic_registration_approved",
        "name": "Clinic Registration Approved",
        "description": "SMS sent to a clinic's mobile number when their registration is approved by Super Admin.",
        "subject": None,
        "body": DEFAULT_CLINIC_APPROVED_SMS_BODY,
        "dlt_template_id": "",
        "variables": ["clinic_name", "login_url"],
        "is_active": False,
    },
    {
        "channel": "sms",
        "template_key": "clinic_branch_login_credentials",
        "name": "Branch Login Credentials",
        "description": "SMS sent to a clinic branch's mobile number with its Clinic ID, password, and login link.",
        "subject": None,
        "body": DEFAULT_BRANCH_CREDENTIALS_SMS_BODY,
        "dlt_template_id": "",
        "variables": ["group_name", "branch_name", "clinic_login_id", "password", "login_url"],
        "is_active": True,
    },
    {
        "channel": "email",
        "template_key": "doctor_activation_welcome",
        "name": "Doctor Activation Welcome",
        "description": "Sent to a doctor's email after they verify OTP and activate their Doctor Portal account.",
        "subject": "Welcome to DigiQ Doctor Portal, {{doctor_name}}",
        "body": DEFAULT_DOCTOR_ACTIVATION_WELCOME_EMAIL_HTML,
        "dlt_template_id": None,
        "variables": ["doctor_name", "clinic_name", "login_url"],
        "is_active": True,
    },
    {
        "channel": "sms",
        "template_key": "doctor_activation_welcome",
        "name": "Doctor Activation Welcome",
        "description": "Welcome SMS sent to a doctor after activating their Doctor Portal account.",
        "subject": None,
        "body": DEFAULT_DOCTOR_ACTIVATION_WELCOME_SMS_BODY,
        "dlt_template_id": "",
        "variables": ["doctor_name", "clinic_name", "login_url"],
        "is_active": True,
    },
    {
        "channel": "email",
        "template_key": "doctor_clinic_linked_invite",
        "name": "Doctor New Clinic Invitation",
        "description": "Sent to an existing active Doctor Portal user's email when another clinic invites them to join.",
        "subject": "{{clinic_name}} invited you to join on DigiQ",
        "body": DEFAULT_DOCTOR_CLINIC_LINKED_EMAIL_HTML,
        "dlt_template_id": None,
        "variables": ["doctor_name", "clinic_name", "login_url"],
        "is_active": True,
    },
    {
        "channel": "email",
        "template_key": "patient_registration_welcome",
        "name": "Patient Registration Welcome",
        "description": "Welcome email sent to a patient when their DigiQ Patient Portal account is first created.",
        "subject": "Welcome to DigiQ, {{patient_name}}!",
        "body": DEFAULT_PATIENT_WELCOME_EMAIL_HTML,
        "dlt_template_id": None,
        "variables": ["patient_name", "portal_url"],
        "is_active": True,
    },
    {
        "channel": "sms",
        "template_key": "patient_registration_welcome",
        "name": "Patient Registration Welcome",
        "description": "Welcome SMS sent to a patient when their DigiQ Patient Portal account is first created.",
        "subject": None,
        "body": DEFAULT_PATIENT_WELCOME_SMS_BODY,
        "dlt_template_id": "",
        "variables": ["patient_name", "portal_url"],
        "is_active": True,
    },
    # --- Expanded Catalog: Appointments, Tokens & OPD Queue ---
    {
        "channel": "email",
        "template_key": "appointment_booked_patient",
        "name": "Appointment Booked (Patient)",
        "description": "Booking confirmation email sent to a patient with token number, slot timing, and arrival time.",
        "subject": "Appointment Confirmed — Token {{token_code}} with {{doctor_name}}",
        "body": DEFAULT_APPOINTMENT_BOOKED_PATIENT_EMAIL_HTML,
        "dlt_template_id": None,
        "variables": [
            "check_in_qr_html",
            "patient_name",
            "token_code",
            "doctor_name",
            "clinic_name",
            "branch_name",
            "booking_date",
            "slot_time",
            "tentative_time",
            "arrival_time",
            "portal_url",
        ],
        "is_active": True,
    },
    {
        "channel": "sms",
        "template_key": "appointment_booked_patient",
        "name": "Appointment Booked (Patient)",
        "description": "Booking confirmation SMS sent to a patient with token code, doctor, slot, and arrival time.",
        "subject": None,
        "body": DEFAULT_APPOINTMENT_BOOKED_PATIENT_SMS_BODY,
        "dlt_template_id": "",
        "variables": [
            "patient_name",
            "token_code",
            "doctor_name",
            "clinic_name",
            "booking_date",
            "slot_time",
            "tentative_time",
            "arrival_time",
        ],
        "is_active": True,
    },
    {
        "channel": "email",
        "template_key": "appointment_booked_clinic",
        "name": "Appointment Booked Alert (Clinic)",
        "description": "Alert email sent to a clinic when a new online or manual appointment token is booked.",
        "subject": "New Appointment — Token {{token_code}} ({{patient_name}})",
        "body": DEFAULT_APPOINTMENT_BOOKED_CLINIC_EMAIL_HTML,
        "dlt_template_id": None,
        "variables": [
            "clinic_name",
            "branch_name",
            "doctor_name",
            "patient_name",
            "patient_phone",
            "token_code",
            "booking_date",
            "slot_time",
            "tentative_time",
            "booking_source",
            "portal_url",
        ],
        "is_active": True,
    },
    {
        "channel": "sms",
        "template_key": "appointment_booked_clinic",
        "name": "Appointment Booked Alert (Clinic)",
        "description": "Alert SMS sent to a clinic when a new patient appointment token is booked.",
        "subject": None,
        "body": DEFAULT_APPOINTMENT_BOOKED_CLINIC_SMS_BODY,
        "dlt_template_id": "",
        "variables": [
            "booking_source",
            "token_code",
            "patient_name",
            "patient_phone",
            "doctor_name",
            "booking_date",
            "slot_time",
            "tentative_time",
        ],
        "is_active": True,
    },
    {
        "channel": "email",
        "template_key": "appointment_rescheduled",
        "name": "Appointment Rescheduled",
        "description": "Sent to a patient when their appointment token is moved to a new date or time slot.",
        "subject": "Appointment Rescheduled — Token {{token_code}} ({{booking_date}})",
        "body": DEFAULT_APPOINTMENT_RESCHEDULED_EMAIL_HTML,
        "dlt_template_id": None,
        "variables": [
            "patient_name",
            "token_code",
            "doctor_name",
            "clinic_name",
            "booking_date",
            "slot_time",
            "tentative_time",
            "portal_url",
        ],
        "is_active": True,
    },
    {
        "channel": "sms",
        "template_key": "appointment_rescheduled",
        "name": "Appointment Rescheduled",
        "description": "SMS sent to a patient when their appointment is rescheduled to a new slot.",
        "subject": None,
        "body": DEFAULT_APPOINTMENT_RESCHEDULED_SMS_BODY,
        "dlt_template_id": "",
        "variables": [
            "patient_name",
            "token_code",
            "doctor_name",
            "clinic_name",
            "booking_date",
            "slot_time",
            "tentative_time",
        ],
        "is_active": True,
    },
    {
        "channel": "email",
        "template_key": "appointment_cancelled_by_patient",
        "name": "Appointment Cancelled by Patient",
        "description": "Alert email sent to a clinic when a patient cancels their booked appointment token.",
        "subject": "Patient Cancelled Token {{token_code}} — {{patient_name}}",
        "body": DEFAULT_APPOINTMENT_CANCELLED_BY_PATIENT_EMAIL_HTML,
        "dlt_template_id": None,
        "variables": [
            "clinic_name",
            "branch_name",
            "doctor_name",
            "patient_name",
            "patient_phone",
            "token_code",
            "booking_date",
            "slot_time",
            "tentative_time",
            "arrival_time",
            "reason",
            "portal_url",
        ],
        "is_active": True,
    },
    {
        "channel": "sms",
        "template_key": "appointment_cancelled_by_patient",
        "name": "Appointment Cancelled by Patient",
        "description": "Alert SMS sent to a clinic when a patient cancels their booked appointment token.",
        "subject": None,
        "body": DEFAULT_APPOINTMENT_CANCELLED_BY_PATIENT_SMS_BODY,
        "dlt_template_id": "",
        "variables": [
            "token_code",
            "patient_name",
            "doctor_name",
            "booking_date",
            "slot_time",
            "tentative_time",
            "arrival_time",
            "reason",
        ],
        "is_active": True,
    },
    {
        "channel": "email",
        "template_key": "appointment_cancelled_by_clinic",
        "name": "Appointment Cancelled by Clinic",
        "description": "Notification email sent to a patient when clinic staff cancels their appointment or it auto-cancels.",
        "subject": "Appointment Cancelled — Token {{token_code}} at {{clinic_name}}",
        "body": DEFAULT_APPOINTMENT_CANCELLED_BY_CLINIC_EMAIL_HTML,
        "dlt_template_id": None,
        "variables": [
            "patient_name",
            "token_code",
            "doctor_name",
            "clinic_name",
            "branch_name",
            "booking_date",
            "slot_time",
            "tentative_time",
            "arrival_time",
            "reason",
            "portal_url",
        ],
        "is_active": True,
    },
    {
        "channel": "sms",
        "template_key": "appointment_cancelled_by_clinic",
        "name": "Appointment Cancelled by Clinic",
        "description": "Notification SMS sent to a patient when clinic staff cancels their token or it auto-cancels.",
        "subject": None,
        "body": DEFAULT_APPOINTMENT_CANCELLED_BY_CLINIC_SMS_BODY,
        "dlt_template_id": "",
        "variables": [
            "patient_name",
            "token_code",
            "doctor_name",
            "clinic_name",
            "booking_date",
            "slot_time",
            "tentative_time",
            "arrival_time",
            "reason",
        ],
        "is_active": True,
    },
    {
        "channel": "email",
        "template_key": "appointment_reminder",
        "name": "Appointment Reminder",
        "description": "Pre-visit reminder email sent to patients ahead of their scheduled appointment slot.",
        "subject": "Reminder: Token {{token_code}} with {{doctor_name}} on {{booking_date}}",
        "body": DEFAULT_APPOINTMENT_REMINDER_EMAIL_HTML,
        "dlt_template_id": None,
        "variables": [
            "patient_name",
            "token_code",
            "doctor_name",
            "clinic_name",
            "booking_date",
            "slot_time",
            "tentative_time",
            "arrival_time",
            "portal_url",
        ],
        "is_active": True,
    },
    {
        "channel": "sms",
        "template_key": "appointment_reminder",
        "name": "Appointment Reminder",
        "description": "Pre-visit reminder SMS sent to patients ahead of their scheduled appointment slot.",
        "subject": None,
        "body": DEFAULT_APPOINTMENT_REMINDER_SMS_BODY,
        "dlt_template_id": "",
        "variables": [
            "patient_name",
            "token_code",
            "doctor_name",
            "clinic_name",
            "booking_date",
            "slot_time",
            "tentative_time",
            "arrival_time",
        ],
        "is_active": True,
    },
    {
        "channel": "email",
        "template_key": "queue_turn_approaching",
        "name": "Queue Turn Approaching",
        "description": "Email alert sent to a waiting patient when 3 or 2 patients remain ahead of their turn.",
        "subject": "Your Turn Is Approaching — Token {{token_code}} ({{patients_ahead}} ahead)",
        "body": DEFAULT_QUEUE_TURN_APPROACHING_EMAIL_HTML,
        "dlt_template_id": None,
        "variables": [
            "patient_name",
            "token_code",
            "doctor_name",
            "clinic_name",
            "room_name",
            "patients_ahead",
            "tentative_time",
            "portal_url",
        ],
        "is_active": True,
    },
    {
        "channel": "sms",
        "template_key": "queue_turn_approaching",
        "name": "Queue Turn Approaching",
        "description": "SMS alert sent to a waiting patient when 3 or 2 patients remain ahead of their turn.",
        "subject": None,
        "body": DEFAULT_QUEUE_TURN_APPROACHING_SMS_BODY,
        "dlt_template_id": "",
        "variables": [
            "patient_name",
            "token_code",
            "doctor_name",
            "clinic_name",
            "room_name",
            "patients_ahead",
            "tentative_time",
        ],
        "is_active": True,
    },
    {
        "channel": "email",
        "template_key": "queue_turn_next",
        "name": "Queue Turn Next",
        "description": "Email alert sent to a waiting patient when they are next in line for consultation.",
        "subject": "You Are Next in Queue — Token {{token_code}} ({{room_name}})",
        "body": DEFAULT_QUEUE_TURN_NEXT_EMAIL_HTML,
        "dlt_template_id": None,
        "variables": [
            "patient_name",
            "token_code",
            "doctor_name",
            "clinic_name",
            "room_name",
            "tentative_time",
            "portal_url",
        ],
        "is_active": True,
    },
    {
        "channel": "sms",
        "template_key": "queue_turn_next",
        "name": "Queue Turn Next",
        "description": "SMS alert sent to a waiting patient when they are next in line for consultation.",
        "subject": None,
        "body": DEFAULT_QUEUE_TURN_NEXT_SMS_BODY,
        "dlt_template_id": "",
        "variables": [
            "patient_name",
            "token_code",
            "doctor_name",
            "clinic_name",
            "room_name",
            "tentative_time",
        ],
        "is_active": True,
    },
    {
        "channel": "sms",
        "template_key": "token_called",
        "name": "Queue Token Called",
        "description": "SMS sent to a patient when their token is called into consultation.",
        "subject": None,
        "body": DEFAULT_TOKEN_CALLED_SMS_BODY,
        "dlt_template_id": "",
        "variables": ["token_code", "patient_name", "doctor_name", "clinic_name", "room_name"],
        "is_active": True,
    },
    {
        "channel": "email",
        "template_key": "token_missed",
        "name": "Queue Token Missed",
        "description": "Email sent to a patient when their queue turn is marked missed and repositioned.",
        "subject": "Queue Turn Missed — Token {{token_code}} at {{clinic_name}}",
        "body": DEFAULT_TOKEN_MISSED_EMAIL_HTML,
        "dlt_template_id": None,
        "variables": [
            "patient_name",
            "token_code",
            "doctor_name",
            "clinic_name",
            "miss_count",
            "queue_position",
            "tentative_time",
            "portal_url",
        ],
        "is_active": True,
    },
    {
        "channel": "sms",
        "template_key": "token_missed",
        "name": "Queue Token Missed",
        "description": "SMS sent to a patient when their queue turn is marked missed and moved back.",
        "subject": None,
        "body": DEFAULT_TOKEN_MISSED_SMS_BODY,
        "dlt_template_id": "",
        "variables": [
            "miss_count",
            "token_code",
            "doctor_name",
            "clinic_name",
            "queue_position",
            "tentative_time",
        ],
        "is_active": True,
    },
    {
        "channel": "sms",
        "template_key": "token_late_inserted",
        "name": "Queue Token Late Inserted",
        "description": "SMS sent to a late-arriving patient when staff reinserts their token into the waiting queue.",
        "subject": None,
        "body": DEFAULT_TOKEN_LATE_INSERTED_SMS_BODY,
        "dlt_template_id": "",
        "variables": ["token_code", "doctor_name", "clinic_name", "queue_position", "tentative_time"],
        "is_active": True,
    },
    {
        "channel": "email",
        "template_key": "opd_session_status_changed",
        "name": "OPD Session Paused / Stopped / Resumed",
        "description": "Email sent to waiting patients when an OPD queue session is paused, resumed, stopped, or ended.",
        "subject": "OPD Queue {{session_status}} — {{doctor_name}} ({{clinic_name}})",
        "body": DEFAULT_OPD_SESSION_STATUS_EMAIL_HTML,
        "dlt_template_id": None,
        "variables": [
            "patient_name",
            "token_code",
            "doctor_name",
            "clinic_name",
            "booking_date",
            "slot_time",
            "session_status",
            "reason",
            "portal_url",
        ],
        "is_active": True,
    },
    {
        "channel": "sms",
        "template_key": "opd_session_status_changed",
        "name": "OPD Session Paused / Stopped / Resumed",
        "description": "SMS sent to waiting patients when an OPD queue session is paused, resumed, stopped, or ended.",
        "subject": None,
        "body": DEFAULT_OPD_SESSION_STATUS_SMS_BODY,
        "dlt_template_id": "",
        "variables": [
            "clinic_name",
            "doctor_name",
            "slot_time",
            "booking_date",
            "session_status",
            "token_code",
            "reason",
        ],
        "is_active": True,
    },
    {
        "channel": "email",
        "template_key": "opd_room_changed",
        "name": "OPD Room Changed",
        "description": "Optional email alert sent to waiting patients when a doctor switches OPD rooms during a live session.",
        "subject": "OPD Room Updated: {{room_name}} — {{doctor_name}} ({{clinic_name}})",
        "body": DEFAULT_OPD_ROOM_CHANGED_EMAIL_HTML,
        "dlt_template_id": None,
        "variables": [
            "patient_name",
            "token_code",
            "doctor_name",
            "clinic_name",
            "booking_date",
            "slot_time",
            "previous_room_name",
            "room_name",
            "portal_url",
        ],
        "is_active": True,
    },
    {
        "channel": "sms",
        "template_key": "opd_room_changed",
        "name": "OPD Room Changed",
        "description": "Optional SMS alert sent to waiting patients when a doctor switches OPD rooms during a live session.",
        "subject": None,
        "body": DEFAULT_OPD_ROOM_CHANGED_SMS_BODY,
        "dlt_template_id": "",
        "variables": [
            "clinic_name",
            "doctor_name",
            "slot_time",
            "room_name",
            "previous_room_name",
            "token_code",
        ],
        "is_active": True,
    },
    {
        "channel": "email",
        "template_key": "consultation_completed",
        "name": "Consultation Completed",
        "description": "Follow-up email sent to a patient when their consultation is marked completed.",
        "subject": "Consultation Completed — Token {{token_code}} at {{clinic_name}}",
        "body": DEFAULT_CONSULTATION_COMPLETED_EMAIL_HTML,
        "dlt_template_id": None,
        "variables": [
            "patient_name",
            "token_code",
            "doctor_name",
            "clinic_name",
            "booking_date",
            "portal_url",
        ],
        "is_active": True,
    },
    {
        "channel": "sms",
        "template_key": "consultation_completed",
        "name": "Consultation Completed",
        "description": "Follow-up SMS sent to a patient when their consultation is marked completed.",
        "subject": None,
        "body": DEFAULT_CONSULTATION_COMPLETED_SMS_BODY,
        "dlt_template_id": "",
        "variables": [
            "patient_name",
            "token_code",
            "doctor_name",
            "clinic_name",
            "booking_date",
            "arrival_time",
            "portal_url",
        ],
        "is_active": True,
    },
    # --- Expanded Catalog: Account Status & Support ---
    {
        "channel": "email",
        "template_key": "clinic_account_activated",
        "name": "Clinic Account Activated",
        "description": "Sent to a clinic's email when Super Admin activates or reactivates their account.",
        "subject": "Your DigiQ Clinic Account Is Active — {{clinic_name}}",
        "body": DEFAULT_CLINIC_ACTIVATED_EMAIL_HTML,
        "dlt_template_id": None,
        "variables": ["clinic_name", "clinic_slug", "reason", "login_url"],
        "is_active": True,
    },
    {
        "channel": "sms",
        "template_key": "clinic_account_activated",
        "name": "Clinic Account Activated",
        "description": "SMS sent to a clinic's mobile number when Super Admin activates or reactivates their account.",
        "subject": None,
        "body": DEFAULT_CLINIC_ACTIVATED_SMS_BODY,
        "dlt_template_id": "",
        "variables": ["clinic_name", "login_url"],
        "is_active": True,
    },
    {
        "channel": "email",
        "template_key": "clinic_account_suspended",
        "name": "Clinic Account Suspended / Deactivated",
        "description": "Sent to a clinic's email when Super Admin suspends or places their account on hold.",
        "subject": "DigiQ Clinic Account Status Update — {{status_label}}",
        "body": DEFAULT_CLINIC_SUSPENDED_EMAIL_HTML,
        "dlt_template_id": None,
        "variables": ["clinic_name", "status_label", "reason", "support_url"],
        "is_active": True,
    },
    {
        "channel": "sms",
        "template_key": "clinic_account_suspended",
        "name": "Clinic Account Suspended / Deactivated",
        "description": "SMS sent to a clinic's mobile number when Super Admin suspends or places their account on hold.",
        "subject": None,
        "body": DEFAULT_CLINIC_SUSPENDED_SMS_BODY,
        "dlt_template_id": "",
        "variables": ["clinic_name", "status_label", "reason"],
        "is_active": True,
    },
    {
        "channel": "email",
        "template_key": "doctor_status_changed",
        "name": "Doctor Status Changed",
        "description": "Sent to a doctor's email when their active/inactive status is changed by a clinic or Super Admin.",
        "subject": "Doctor Profile Marked {{status_label}} — {{clinic_name}}",
        "body": DEFAULT_DOCTOR_STATUS_CHANGED_EMAIL_HTML,
        "dlt_template_id": None,
        "variables": ["doctor_name", "clinic_name", "status_label", "login_url"],
        "is_active": True,
    },
    {
        "channel": "sms",
        "template_key": "doctor_status_changed",
        "name": "Doctor Status Changed",
        "description": "SMS sent to a doctor's mobile number when their active/inactive status changes.",
        "subject": None,
        "body": DEFAULT_DOCTOR_STATUS_CHANGED_SMS_BODY,
        "dlt_template_id": "",
        "variables": ["doctor_name", "clinic_name", "status_label", "login_url"],
        "is_active": True,
    },
    {
        "channel": "email",
        "template_key": "support_ticket_created",
        "name": "Support Ticket Created Acknowledgement",
        "description": "Confirmation email sent to a patient or clinic right after they raise a new support ticket.",
        "subject": "Support Ticket {{ticket_number}} Received — {{ticket_subject}}",
        "body": DEFAULT_SUPPORT_TICKET_CREATED_EMAIL_HTML,
        "dlt_template_id": None,
        "variables": ["recipient_name", "ticket_number", "ticket_subject", "category_label", "portal_url"],
        "is_active": True,
    },
    {
        "channel": "sms",
        "template_key": "support_ticket_created",
        "name": "Support Ticket Created Acknowledgement",
        "description": "Confirmation SMS sent to a patient or clinic right after they raise a new support ticket.",
        "subject": None,
        "body": DEFAULT_SUPPORT_TICKET_CREATED_SMS_BODY,
        "dlt_template_id": "",
        "variables": ["ticket_number", "ticket_subject"],
        "is_active": True,
    },
    # --- Daily End-of-Day Summaries (Email only) ---
    {
        "channel": "email",
        "template_key": "clinic_daily_summary",
        "name": "Clinic Daily Summary",
        "description": "Concise end-of-day OPD, token, and doctor summary sent to each individual clinic or branch.",
        "subject": "Daily OPD & Token Summary — {{clinic_name}} ({{summary_date}})",
        "body": DEFAULT_CLINIC_DAILY_SUMMARY_EMAIL_HTML,
        "dlt_template_id": None,
        "variables": [
            "clinic_name",
            "summary_date",
            "opds_run",
            "doctors_on_duty",
            "total_tokens",
            "completed_tokens",
            "active_tokens",
            "missed_tokens",
            "cancelled_tokens",
            "doctor_breakdown_rows",
            "portal_url",
        ],
        "is_active": True,
    },
    {
        "channel": "email",
        "template_key": "clinic_group_daily_summary",
        "name": "Clinic Group Daily Summary",
        "description": "Concise end-of-day group-wide OPD, token, doctor, and branch breakdown sent to each clinic group.",
        "subject": "Daily Group OPD & Token Summary — {{group_name}} ({{summary_date}})",
        "body": DEFAULT_CLINIC_GROUP_DAILY_SUMMARY_EMAIL_HTML,
        "dlt_template_id": None,
        "variables": [
            "group_name",
            "summary_date",
            "active_branches",
            "opds_run",
            "active_doctors",
            "total_tokens",
            "completed_tokens",
            "active_tokens",
            "missed_tokens",
            "cancelled_tokens",
            "branch_breakdown_rows",
            "portal_url",
        ],
        "is_active": True,
    },
    {
        "channel": "email",
        "template_key": "doctor_daily_summary",
        "name": "Doctor Daily Summary",
        "description": "Concise end-of-day OPD and token summary sent to each doctor across their clinics and branches.",
        "subject": "Daily OPD & Token Summary — {{doctor_name}} ({{summary_date}})",
        "body": DEFAULT_DOCTOR_DAILY_SUMMARY_EMAIL_HTML,
        "dlt_template_id": None,
        "variables": [
            "doctor_name",
            "summary_date",
            "opds_run",
            "clinics_count",
            "total_tokens",
            "completed_tokens",
            "active_tokens",
            "missed_tokens",
            "cancelled_tokens",
            "clinic_breakdown_rows",
            "portal_url",
        ],
        "is_active": True,
    },
]

SAMPLE_TEMPLATE_DATA: dict[str, str] = {
    "clinic_name": "Apex Care Clinic",
    "clinic_slug": "apex-care-clinic",
    "clinic_type": "Individual Clinic",
    "clinic_phone": "+919820011223",
    "clinic_email": "care@apexcareclinic.in",
    "trial_end_date": "13 Jan 2027",
    "days_remaining": "5",
    "day_label": "days",
    "admin_trials_url": "https://app.digi-q.in/free-trials",
    "plan_name": "DigiQ Pro Fixed Monthly",
    "channel_label": "SMS",
    "usage_month_label": "December 2026",
    "used_count": "800",
    "total_allowance": "1,000",
    "remaining_count": "200",
    "overage_count": "45",
    "utilization_percent": "80",
    "admin_clinic_url": "https://app.digi-q.in/clinics",
    "group_name": "Apex Care Group",
    "branch_name": "Indiranagar Flagship Clinic",
    "clinic_login_id": "APEX-IND-01",
    "password": "Clinic@2026!",
    "login_url": "https://app.digi-q.in/clinic-login",
    "reset_url": "https://app.digi-q.in/admin/reset-password?token=sample-reset-token",
    "setup_url": "https://app.digi-q.in/admin/set-password?token=sample-invite-token",
    "support_url": "https://app.digi-q.in/clinic-portal/support",
    "admin_name": "Priya Nair",
    "role_name": "Clinic Manager",
    "invited_by_name": "DigiQ Super Admin",
    "expiry_hours": "48",
    "otp": "482916",
    "expiry_minutes": "10",
    "changed_at": "09 Dec 2026, 11:30 AM IST",
    "doctor_name": "Ananya Sharma",
    "patient_name": "Aarav Mehta",
    "patient_phone": "+919876543210",
    "token_code": "T-04",
    "booking_date": "2026-12-10",
    "slot_time": "10:00 AM – 12:00 PM",
    "tentative_time": "10:45 AM",
    "arrival_time": "10:35 AM",
    "booking_source": "QR Patient Booking",
    "room_name": "OPD Room 2 (Cabin B)",
    "previous_room_name": "OPD Room 1 (Cabin A)",
    "queue_position": "5",
    "patients_ahead": "2",
    "miss_count": "1",
    "session_status": "Paused",
    "status_label": "Suspended",
    "reason": "Doctor called for an urgent hospital round",
    "recipient_name": "Aarav Mehta",
    "responder_name": "DigiQ Support",
    "ticket_number": "TKT-8X4P2M",
    "ticket_subject": "Appointment slot confirmation issue",
    "category_label": "Booking / Token Issue",
    "reply_preview": "We have reviewed your slot booking and updated your queue token.",
    "portal_url": "https://app.digi-q.in/my-tokens?tab=support",
    "summary_date": "10 Dec 2026",
    "opds_run": "4",
    "doctors_on_duty": "3",
    "active_doctors": "6",
    "active_branches": "3",
    "clinics_count": "2",
    "total_tokens": "48",
    "completed_tokens": "41",
    "active_tokens": "2",
    "missed_tokens": "3",
    "cancelled_tokens": "2",
    "doctor_breakdown_rows": (
        '<tr><td style="padding:9px 12px;border-bottom:1px solid #EDF2FA;color:#172B4D;font-weight:600;">Dr. Ananya Sharma</td>'
        '<td align="right" style="padding:9px 10px;border-bottom:1px solid #EDF2FA;color:#4A5975;">2</td>'
        '<td align="right" style="padding:9px 10px;border-bottom:1px solid #EDF2FA;color:#172B4D;font-weight:600;">28</td>'
        '<td align="right" style="padding:9px 12px;border-bottom:1px solid #EDF2FA;color:#0F766E;font-weight:600;">25</td></tr>'
        '<tr><td style="padding:9px 12px;color:#172B4D;font-weight:600;">Dr. Vikram Rao</td>'
        '<td align="right" style="padding:9px 10px;color:#4A5975;">2</td>'
        '<td align="right" style="padding:9px 10px;color:#172B4D;font-weight:600;">20</td>'
        '<td align="right" style="padding:9px 12px;color:#0F766E;font-weight:600;">16</td></tr>'
    ),
    "branch_breakdown_rows": (
        '<tr><td style="padding:9px 10px;border-bottom:1px solid #EDF2FA;color:#172B4D;font-weight:600;">Indiranagar Flagship</td>'
        '<td align="right" style="padding:9px 8px;border-bottom:1px solid #EDF2FA;color:#4A5975;">2</td>'
        '<td align="right" style="padding:9px 8px;border-bottom:1px solid #EDF2FA;color:#4A5975;">3</td>'
        '<td align="right" style="padding:9px 8px;border-bottom:1px solid #EDF2FA;color:#172B4D;font-weight:600;">30</td>'
        '<td align="right" style="padding:9px 10px;border-bottom:1px solid #EDF2FA;color:#0F766E;font-weight:600;">26</td></tr>'
        '<tr><td style="padding:9px 10px;color:#172B4D;font-weight:600;">Koramangala Annex</td>'
        '<td align="right" style="padding:9px 8px;color:#4A5975;">2</td>'
        '<td align="right" style="padding:9px 8px;color:#4A5975;">3</td>'
        '<td align="right" style="padding:9px 8px;color:#172B4D;font-weight:600;">18</td>'
        '<td align="right" style="padding:9px 10px;color:#0F766E;font-weight:600;">15</td></tr>'
    ),
    "clinic_breakdown_rows": (
        '<tr><td style="padding:9px 12px;border-bottom:1px solid #EDF2FA;color:#172B4D;font-weight:600;">Apex Care Clinic — Indiranagar</td>'
        '<td align="right" style="padding:9px 10px;border-bottom:1px solid #EDF2FA;color:#4A5975;">2</td>'
        '<td align="right" style="padding:9px 10px;border-bottom:1px solid #EDF2FA;color:#172B4D;font-weight:600;">28</td>'
        '<td align="right" style="padding:9px 12px;border-bottom:1px solid #EDF2FA;color:#0F766E;font-weight:600;">25</td></tr>'
        '<tr><td style="padding:9px 12px;color:#172B4D;font-weight:600;">City Heart Centre</td>'
        '<td align="right" style="padding:9px 10px;color:#4A5975;">1</td>'
        '<td align="right" style="padding:9px 10px;color:#172B4D;font-weight:600;">14</td>'
        '<td align="right" style="padding:9px 12px;color:#0F766E;font-weight:600;">12</td></tr>'
    ),
}


@dataclass(frozen=True)
class DeliveryResult:
    attempted: bool
    sent: bool
    reason: str | None = None


@dataclass(frozen=True)
class ChannelReadiness:
    ready: bool
    reason: str | None = None


_ONLY_DR_PREFIX_RE = re.compile(r"^(?:dr\.?\s*)+$", re.IGNORECASE)
_LEADING_DR_DOTS_RE = re.compile(r"^(?:dr\.\s*)+", re.IGNORECASE)


def deduplicate_doctor_salutation(name: str | None) -> str:
    """Canonicalize and collapse repeated or missing-space leading doctor salutations.

    Preserves a single configured salutation (e.g. "Dr.", "Prof. Dr."), leaves names
    without a salutation untouched, and falls back to the trimmed value if nothing
    would remain after stripping prefixes.
    """
    trimmed = (name or "").strip()
    if not trimmed:
        return ""
    if _ONLY_DR_PREFIX_RE.match(trimmed):
        return trimmed

    spaced = _LEADING_DR_DOTS_RE.sub(
        lambda m: re.sub(r"(?i)dr\.", "Dr. ", m.group(0)),
        trimmed,
    )
    from app.services.doctor_name_service import extract_leading_salutation

    sal, rest = extract_leading_salutation(spaced)
    if sal is not None and rest:
        return f"{sal} {rest}"
    return trimmed


def normalize_sms_template_variables(variables: dict[str, str]) -> dict[str, str]:
    if not variables or "doctor_name" not in variables:
        return variables
    raw_doctor_name = variables.get("doctor_name")
    if raw_doctor_name is None:
        return variables
    normalized = dict(variables)
    normalized["doctor_name"] = deduplicate_doctor_salutation(str(raw_doctor_name))
    return normalized


def render_template_text(text: str | None, variables: dict[str, str]) -> str:
    raw = text or ""
    doctor_name_val = variables.get("doctor_name")
    if doctor_name_val:
        from app.services.doctor_name_service import has_leading_salutation

        if has_leading_salutation(str(doctor_name_val)):
            raw = re.sub(
                r"\bDr\.?\s+(\{\{\s*doctor_name\s*\}\})",
                r"\1",
                raw,
                flags=re.IGNORECASE,
            )
    def _replace_var(match: re.Match[str]) -> str:
        key = match.group(1)
        if key in variables:
            return str(variables[key])
        normalized_key = key.replace("-", "_")
        if normalized_key in variables:
            return str(variables[normalized_key])
        return match.group(0)

    return re.sub(
        r"\{\{\s*([a-zA-Z0-9_-]+)\s*\}\}",
        _replace_var,
        raw,
    )


_SMS_GSM7_TRANSLATION = str.maketrans(
    {
        "\u2010": "-",
        "\u2011": "-",
        "\u2012": "-",
        "\u2013": "-",
        "\u2014": "-",
        "\u2015": "-",
        "\u2212": "-",
        "\u2018": "'",
        "\u2019": "'",
        "\u201a": "'",
        "\u201b": "'",
        "\u2032": "'",
        "\u201c": '"',
        "\u201d": '"',
        "\u201e": '"',
        "\u201f": '"',
        "\u2033": '"',
        "\u2026": "...",
        "\u00b7": "-",
        "\u2022": "-",
        "\u00a0": " ",
        "\u2002": " ",
        "\u2003": " ",
        "\u2004": " ",
        "\u2005": " ",
        "\u2006": " ",
        "\u2007": " ",
        "\u2008": " ",
        "\u2009": " ",
        "\u200a": " ",
        "\u202f": " ",
        "\u205f": " ",
        "\u3000": " ",
        "\u200b": "",
        "\ufeff": "",
    }
)


def normalize_sms_text(text: str | None) -> str:
    if not text:
        return ""
    return text.translate(_SMS_GSM7_TRANSLATION)


def render_sms_template_text(text: str | None, variables: dict[str, str]) -> str:
    rendered = render_template_text(text, normalize_sms_template_variables(variables))
    return normalize_sms_text(rendered)


def strip_html(html: str) -> str:
    text = re.sub(r"<style[^>]*>.*?</style>", " ", html, flags=re.IGNORECASE | re.DOTALL)
    text = re.sub(r"<br\s*/?>", "\n", text, flags=re.IGNORECASE)
    text = re.sub(r"</(p|div|tr|h[1-6])>", "\n", text, flags=re.IGNORECASE)
    text = re.sub(r"<[^>]+>", " ", text)
    text = re.sub(r"[ \t]+", " ", text)
    text = re.sub(r"\n\s*\n+", "\n\n", text)
    return text.strip()


def ensure_default_templates(db: Session, *, commit: bool = True) -> None:
    changed_any = False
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
                    is_active=bool(spec.get("is_active", True)),
                )
            )
            changed_any = True
        else:
            spec_vars = list(spec.get("variables") or [])
            try:
                existing_vars = json.loads(exists.variables_json or "[]")
                if not isinstance(existing_vars, list):
                    existing_vars = []
            except Exception:
                existing_vars = []
            existing_set = set(existing_vars)
            missing_vars = [v for v in spec_vars if v not in existing_set]
            if missing_vars:
                exists.variables_json = json.dumps([*existing_vars, *missing_vars])
                changed_any = True
    if changed_any:
        if commit:
            db.commit()
        else:
            db.flush()


def _load_json(raw: str | None) -> dict:
    if not raw:
        return {}
    try:
        parsed = json.loads(raw)
        return parsed if isinstance(parsed, dict) else {}
    except Exception:
        return {}


def check_smtp_channel_ready(
    db: Session,
    *,
    require_enabled: bool = True,
) -> ChannelReadiness:
    """Fast local-only check whether SMTP is configured and enabled (no network I/O)."""
    smtp_row = db.get(CommunicationChannelSetting, "smtp")
    if not smtp_row:
        return ChannelReadiness(ready=False, reason="SMTP is not configured.")
    if require_enabled and not smtp_row.enabled:
        return ChannelReadiness(ready=False, reason="SMTP channel is disabled.")

    cfg = _load_json(smtp_row.config_json)
    host = (cfg.get("host") or "").strip()
    username = (cfg.get("username") or "").strip()
    from_email = (cfg.get("fromEmail") or username).strip()
    if not host or not from_email:
        return ChannelReadiness(ready=False, reason="SMTP host and From Email are required.")
    return ChannelReadiness(ready=True, reason=None)


def check_template_email_ready(
    db: Session,
    *,
    template_key: str,
) -> ChannelReadiness:
    """Fast local-only check whether an email template is active and SMTP is ready."""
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
        return ChannelReadiness(ready=False, reason="Email template is not active.")
    return check_smtp_channel_ready(db, require_enabled=True)


def check_template_sms_ready(
    db: Session,
    *,
    template_key: str,
) -> ChannelReadiness:
    """Fast local-only check whether an SMS template is active and KIT SMS is configured."""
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
        return ChannelReadiness(ready=False, reason="SMS template is not active.")

    sms_row = db.get(CommunicationChannelSetting, "sms")
    if not sms_row:
        return ChannelReadiness(ready=False, reason="SMS gateway is not configured.")
    if not sms_row.enabled:
        return ChannelReadiness(ready=False, reason="SMS channel is disabled.")

    cfg = _load_json(sms_row.config_json)
    sec = _load_json(sms_row.secret_json)
    api_base_url = (cfg.get("apiBaseUrl") or "https://api.keepintouch.life/kitversion01/api/DripMaster/SendSMS").strip()
    sender_id = (cfg.get("senderId") or "").strip()
    bearer_token = (sec.get("bearerToken") or "").strip()
    client_key = (sec.get("clientKey") or "").strip()
    api_key = (sec.get("apiKey") or "").strip()

    if not api_base_url or not bearer_token or not client_key or not api_key or not sender_id:
        return ChannelReadiness(ready=False, reason="KIT API SMS settings are incomplete.")
    return ChannelReadiness(ready=True, reason=None)


def build_email_body(html_body: str, *, qr_png: bytes | None = None) -> MIMEMultipart:
    """Build mixed > related > alternative for reliable inline and download support."""
    alternative = MIMEMultipart("alternative")
    alternative.attach(MIMEText(strip_html(html_body), "plain", "utf-8"))
    alternative.attach(MIMEText(html_body, "html", "utf-8"))
    if qr_png is None:
        return alternative
    related = MIMEMultipart("related")
    related.attach(alternative)
    image = MIMEImage(qr_png, _subtype="png")
    image.add_header("Content-ID", "<digiq-check-in>")
    image.add_header("Content-Disposition", "inline", filename="token-check-in.png")
    related.attach(image)
    mixed = MIMEMultipart("mixed")
    mixed.attach(related)
    attachment = MIMEImage(qr_png, _subtype="png")
    attachment.add_header("Content-Disposition", "attachment", filename="token-check-in.png")
    mixed.attach(attachment)
    return mixed


def send_raw_email(
    db: Session,
    *,
    to_email: str,
    subject: str,
    html_body: str,
    require_enabled: bool = True,
    qr_png: bytes | None = None,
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

    msg = build_email_body(html_body, qr_png=qr_png)
    msg["Subject"] = subject
    msg["From"] = formataddr((from_name, from_email))
    msg["To"] = to_email
    if reply_to:
        msg["Reply-To"] = reply_to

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

    qr_png = None
    email_variables = dict(variables)
    if template_key == "appointment_booked_patient":
        from app.services.token_qr_service import generate_qr_png
        payload = email_variables.pop("check_in_qr_payload", None)
        email_variables["check_in_qr_html"] = CHECK_IN_QR_HTML if payload else ""
        if payload:
            qr_png = generate_qr_png(payload)
    rendered_subject = render_template_text(template.subject or "", email_variables)
    rendered_html = render_template_text(template.body or "", email_variables)
    # Existing clinic-customized templates also receive the QR without overwriting them.
    if qr_png:
        rendered_html = _inject_check_in_qr_html(rendered_html)
    return send_raw_email(
        db,
        to_email=to_email,
        subject=rendered_subject,
        html_body=rendered_html,
        require_enabled=True,
        **({"qr_png": qr_png} if qr_png is not None else {}),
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
    elif len(digits) == 11 and digits.startswith("0"):
        country_code, mobile = "91", digits[1:]
    elif len(digits) > 10:
        country_code, mobile = digits[:-10], digits[-10:]
    else:
        country_code, mobile = "91", digits

    rendered_body = render_sms_template_text(template.body or "", variables)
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
