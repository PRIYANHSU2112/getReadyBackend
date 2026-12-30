import express, { Router } from 'express';
import { logger } from '@getready/logger';
import { config } from '../config/index.js';

const APP_PROFILES = {
  customer: {
    role: 'customer',
    appName: 'GetReady',
    packageName: 'com.getreadyApp',
    audience: 'customers booking at-home salon, grooming, facial, bridal, and wellness services across India',
    extraDataNote:
      'Service address details, GPS location (only when you choose to detect your location for doorstep service delivery), booking preferences, and wallet/membership activity.',
    primary: '#B53059',
    primaryDark: '#881337',
    tintBg: '#FDF2F8',
    tintBorder: '#FBCFE8',
    pillBg: '#FCE7F3',
    pillText: '#9D174D',
    privacyPath: '/privacyPolicy',
    banPath: '/userban',
  },
  beautician: {
    role: 'beautician',
    appName: 'GetReady Beautician',
    packageName: 'com.beauticianapp',
    audience: 'certified beauty professionals and salon partners managing service appointments, schedules, and payouts across India',
    extraDataNote:
      'Partner KYC/identity verification documents, skill certifications, live service availability, bank/payout details, and appointment history.',
    primary: '#059669',
    primaryDark: '#064E3B',
    tintBg: '#ECFDF5',
    tintBorder: '#A7F3D0',
    pillBg: '#DCFCE7',
    pillText: '#166534',
    privacyPath: '/beautician/privacyPolicy',
    banPath: '/beautician/userban',
  },
};

function renderPrivacyHtml(profile) {
  return `<!DOCTYPE html>
<html lang="en">
<head>
  <meta charset="UTF-8" />
  <meta name="viewport" content="width=device-width, initial-scale=1.0" />
  <title>${profile.appName} - Privacy Policy</title>
  <style>
    * { box-sizing: border-box; }
    body {
      margin: 0;
      font-family: -apple-system, BlinkMacSystemFont, "Segoe UI", Roboto, Helvetica, Arial, sans-serif;
      background: #F8FAFC;
      color: #1E293B;
      line-height: 1.65;
    }
    .hero {
      background: linear-gradient(135deg, ${profile.primaryDark} 0%, ${profile.primary} 100%);
      color: #FFFFFF;
      padding: 56px 20px 88px;
      text-align: center;
    }
    .pill {
      display: inline-block;
      padding: 5px 14px;
      border-radius: 999px;
      background: rgba(255, 255, 255, 0.16);
      font-size: 12px;
      font-weight: 700;
      letter-spacing: 0.8px;
      text-transform: uppercase;
      margin-bottom: 14px;
    }
    .hero h1 {
      margin: 0 0 8px;
      font-size: 32px;
      font-weight: 800;
    }
    .hero p {
      margin: 0 0 16px;
      font-size: 15px;
      color: rgba(255, 255, 255, 0.9);
    }
    .app-id {
      display: inline-block;
      padding: 7px 16px;
      border-radius: 999px;
      background: rgba(0, 0, 0, 0.22);
      font-size: 13px;
      font-weight: 600;
    }
    .container {
      max-width: 860px;
      margin: -48px auto 48px;
      padding: 0 16px;
    }
    .card {
      background: #FFFFFF;
      border-radius: 18px;
      padding: 32px;
      box-shadow: 0 10px 30px rgba(15, 23, 42, 0.08);
      border: 1px solid #E2E8F0;
    }
    .updated {
      display: inline-block;
      padding: 6px 14px;
      border-radius: 8px;
      background: ${profile.tintBg};
      border: 1px solid ${profile.tintBorder};
      color: ${profile.primaryDark};
      font-size: 13px;
      font-weight: 600;
      margin-bottom: 20px;
    }
    h2 {
      margin: 26px 0 10px;
      font-size: 18px;
      font-weight: 800;
      color: #0F172A;
      border-bottom: 1px solid #E2E8F0;
      padding-bottom: 8px;
    }
    p, li {
      font-size: 14.5px;
      color: #475569;
    }
    ul {
      padding-left: 20px;
      margin: 8px 0 14px;
    }
    a {
      color: ${profile.primary};
      font-weight: 600;
      text-decoration: none;
    }
    a:hover { text-decoration: underline; }
    .footer {
      text-align: center;
      margin-top: 28px;
      font-size: 12.5px;
      color: #64748B;
    }
  </style>
</head>
<body>
  <header class="hero">
    <div class="pill">Official Policy</div>
    <h1>${profile.appName}</h1>
    <p>Privacy Policy &amp; Data Safety Information</p>
    <div class="app-id">Application ID: ${profile.packageName}</div>
  </header>

  <main class="container">
    <div class="card">
      <div class="updated">Last Updated: 18 December 2026</div>
      <p>
        ${profile.appName} (Package Name: <strong>${profile.packageName}</strong>) is committed to protecting your
        personal data and privacy. This Privacy Policy describes how we collect, use, store, and protect your
        information when you use our mobile application and online services.
      </p>

      <h2>1. ABOUT US &amp; THE APPLICATION</h2>
      <p>
        ${profile.appName} ("we", "our", or "us") operates under the GetReady platform
        (<a href="https://getready.medimarg.in" target="_blank" rel="noopener">getready.medimarg.in</a>)
        for ${profile.audience}.
      </p>

      <h2>2. INFORMATION WE COLLECT</h2>
      <ul>
        <li><strong>Account &amp; Identity Data:</strong> Full name, registered mobile number (for OTP authentication), and optional email address.</li>
        <li><strong>Application-Specific Data:</strong> ${profile.extraDataNote}</li>
        <li><strong>Device &amp; Notification Tokens:</strong> Firebase Cloud Messaging (FCM) device token for real-time booking alerts and status updates.</li>
        <li><strong>Technical Diagnostics:</strong> App version, crash/error logs, and API request identifiers used solely for reliability and security.</li>
      </ul>

      <h2>3. HOW WE USE YOUR INFORMATION</h2>
      <ul>
        <li>Verify your identity securely via SMS OTP (Android SMS Retriever API without requesting broad SMS permissions).</li>
        <li>Create, manage, and fulfill service bookings, schedules, invoices, and wallet transactions.</li>
        <li>Send essential service updates, booking confirmations, and partner/customer notifications.</li>
        <li>Prevent fraud, enforce platform safety, and comply with legal obligations.</li>
      </ul>

      <h2>4. THIRD-PARTY SERVICES</h2>
      <p>We only share necessary data with trusted infrastructure providers:</p>
      <ul>
        <li><strong>MSG91:</strong> For delivering transactional SMS OTP verification messages.</li>
        <li><strong>Razorpay:</strong> For secure PCI-compliant payment processing (we do not store raw card/UPI PIN details).</li>
        <li><strong>Google Maps / Location Services:</strong> For address search and service location selection.</li>
        <li><strong>Firebase Cloud Messaging:</strong> For push notifications.</li>
      </ul>

      <h2>5. DATA RETENTION, ACCOUNT BAN &amp; DELETION</h2>
      <p>
        We retain your account data only as long as your account is active or as required by applicable tax and
        regulatory laws. You may request immediate account deactivation, sign-in blocking, and session revocation at
        any time using our Google Play Compliance portal:
      </p>
      <p>
        <a href="${profile.banPath}">Open ${profile.appName} Account Ban &amp; Deletion Portal &rarr;</a>
      </p>

      <h2>6. CONTACT &amp; GRIEVANCE SUPPORT</h2>
      <p>
        If you have questions about this Privacy Policy or your personal data, please contact us at
        <a href="mailto:support@satyakabir.org">support@satyakabir.org</a>.
      </p>
    </div>

    <div class="footer">
      ${profile.appName} (${profile.packageName}) &bull; Privacy Policy &bull; Google Play Compliant
    </div>
  </main>
</body>
</html>`;
}

function renderUserBanHtml(profile) {
  return `<!DOCTYPE html>
<html lang="en">
<head>
  <meta charset="UTF-8" />
  <meta name="viewport" content="width=device-width, initial-scale=1.0" />
  <title>${profile.appName} - User Ban &amp; Deletion</title>
  <style>
    * { box-sizing: border-box; }
    body {
      margin: 0;
      min-height: 100vh;
      display: flex;
      align-items: center;
      justify-content: center;
      padding: 24px 16px;
      font-family: -apple-system, BlinkMacSystemFont, "Segoe UI", Roboto, Helvetica, Arial, sans-serif;
      background: linear-gradient(160deg, ${profile.tintBg} 0%, #FFFFFF 55%, #F8FAFC 100%);
      color: #1E293B;
    }
    .card {
      width: 100%;
      max-width: 470px;
      background: #FFFFFF;
      border-radius: 20px;
      padding: 32px 28px;
      box-shadow: 0 18px 45px rgba(15, 23, 42, 0.08);
      border: 1px solid #E2E8F0;
    }
    .top-pill-wrap { text-align: center; margin-bottom: 12px; }
    .top-pill {
      display: inline-block;
      padding: 5px 14px;
      border-radius: 999px;
      background: ${profile.pillBg};
      color: ${profile.pillText};
      font-size: 11px;
      font-weight: 800;
      letter-spacing: 0.7px;
      text-transform: uppercase;
    }
    h1 {
      margin: 0 0 8px;
      text-align: center;
      font-size: 24px;
      font-weight: 800;
      color: #0F172A;
    }
    .subtitle {
      margin: 0 0 20px;
      text-align: center;
      font-size: 13.5px;
      color: #64748B;
      line-height: 1.5;
    }
    .notice {
      background: #F8FAFC;
      border-left: 4px solid ${profile.primary};
      border-radius: 8px;
      padding: 12px 14px;
      font-size: 12.5px;
      color: #334155;
      line-height: 1.5;
      margin-bottom: 20px;
    }
    .field { margin-bottom: 16px; }
    label {
      display: block;
      font-size: 13px;
      font-weight: 700;
      color: #334155;
      margin-bottom: 6px;
    }
    .phone-wrap {
      display: flex;
      align-items: center;
      border: 1px solid #CBD5E1;
      border-radius: 10px;
      background: #FFFFFF;
      overflow: hidden;
    }
    .prefix {
      padding: 11px 12px;
      font-size: 14px;
      font-weight: 600;
      color: #475569;
      background: #F8FAFC;
      border-right: 1px solid #E2E8F0;
    }
    input {
      width: 100%;
      border: 1px solid #CBD5E1;
      border-radius: 10px;
      padding: 11px 12px;
      font-size: 14px;
      color: #0F172A;
      outline: none;
    }
    .phone-wrap input {
      border: none;
      border-radius: 0;
    }
    input:focus, .phone-wrap:focus-within {
      border-color: ${profile.primary};
    }
    .btn {
      width: 100%;
      height: 46px;
      border: none;
      border-radius: 10px;
      background: #DC2626;
      color: #FFFFFF;
      font-size: 15px;
      font-weight: 700;
      cursor: pointer;
      margin-top: 6px;
    }
    .btn:hover { background: #B91C1C; }
    .btn:disabled { opacity: 0.65; cursor: not-allowed; }
    .status {
      margin-top: 14px;
      padding: 11px 12px;
      border-radius: 10px;
      font-size: 13px;
      display: none;
    }
    .status.ok {
      display: block;
      background: #DCFCE7;
      color: #166534;
      border: 1px solid #86EFAC;
    }
    .status.err {
      display: block;
      background: #FEE2E2;
      color: #991B1B;
      border: 1px solid #FCA5A5;
    }
    .footer {
      margin-top: 20px;
      text-align: center;
      font-size: 11.5px;
      color: #94A3B8;
    }
    .footer a {
      color: ${profile.primary};
      text-decoration: none;
      font-weight: 600;
    }
  </style>
</head>
<body>
  <div class="card">
    <div class="top-pill-wrap"><span class="top-pill">Google Play Compliance</span></div>
    <h1>User Ban &amp; Deletion</h1>
    <p class="subtitle">
      Search and deactivate <strong>${profile.appName}</strong> (${profile.packageName}) accounts, revoke active
      sessions, and restrict app access.
    </p>

    <div class="notice">
      <strong>Play Store Data Safety:</strong> Per Google Play policy, submitting this request disables the account,
      blocks sign-in, and terminates all active sessions across web and mobile.
    </div>

    <form id="banForm">
      <div class="field">
        <label for="phone">Registered Mobile Number</label>
        <div class="phone-wrap">
          <span class="prefix">+91</span>
          <input id="phone" name="phone" type="tel" inputmode="numeric" maxlength="14" placeholder="9876543210" />
        </div>
      </div>

      <div class="field">
        <label for="email">Registered Email Address</label>
        <input id="email" name="email" type="email" placeholder="user@example.com" />
      </div>

      <button type="submit" id="submitBtn" class="btn">&#128683; User Ban</button>
      <div id="statusBox" class="status"></div>
    </form>

    <div class="footer">
      ${profile.appName} &bull; Account Management &bull;
      <a href="${profile.privacyPath}">Privacy Policy</a>
    </div>
  </div>

  <script>
    const form = document.getElementById('banForm');
    const btn = document.getElementById('submitBtn');
    const statusBox = document.getElementById('statusBox');

    form.addEventListener('submit', async (e) => {
      e.preventDefault();
      const phone = document.getElementById('phone').value.trim();
      const email = document.getElementById('email').value.trim();

      statusBox.className = 'status';
      statusBox.textContent = '';

      if (!phone && !email) {
        statusBox.className = 'status err';
        statusBox.textContent = 'Please enter a registered mobile number or email address.';
        return;
      }

      btn.disabled = true;
      btn.textContent = 'Processing...';

      try {
        const res = await fetch('/api/v1/public/user-ban', {
          method: 'POST',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify({
            phone: phone || undefined,
            email: email || undefined,
            role: '${profile.role}',
          }),
        });
        const data = await res.json().catch(() => ({}));
        if (!res.ok || data.success === false) {
          throw new Error(data?.error?.message || data?.message || 'Unable to process request.');
        }
        statusBox.className = 'status ok';
        statusBox.textContent = data?.message || 'Account deactivated, sign-in blocked, and all active sessions revoked.';
        form.reset();
      } catch (err) {
        statusBox.className = 'status err';
        statusBox.textContent = err.message || 'Request failed. Please try again.';
      } finally {
        btn.disabled = false;
        btn.innerHTML = '&#128683; User Ban';
      }
    });
  </script>
</body>
</html>`;
}

export function createComplianceRouter() {
  const router = Router();

  const sendHtml = (html) => (_req, res) => {
    res.setHeader('Content-Type', 'text/html; charset=utf-8');
    res.send(html);
  };

  // Customer App (com.getreadyApp) URLs
  router.get(['/privacyPolicy', '/privacyPolicy/customer', '/getready/privacyPolicy'], sendHtml(renderPrivacyHtml(APP_PROFILES.customer)));
  router.get(['/userban', '/userban/customer', '/getready/userban'], sendHtml(renderUserBanHtml(APP_PROFILES.customer)));

  // Beautician App (com.beauticianapp) URLs
  router.get(['/beautician/privacyPolicy', '/privacyPolicy/beautician'], sendHtml(renderPrivacyHtml(APP_PROFILES.beautician)));
  router.get(['/beautician/userban', '/userban/beautician'], sendHtml(renderUserBanHtml(APP_PROFILES.beautician)));

  // Public Play Store Account Ban & Deletion API
  router.post('/api/v1/public/user-ban', express.json({ limit: '16kb' }), async (req, res) => {
    try {
      const { phone, email, role, reason } = req.body || {};
      if (!phone && !email) {
        return res.status(400).json({
          success: false,
          message: 'Please provide a registered mobile number or email address.',
        });
      }

      const normalizedRole = role === 'beautician' ? 'beautician' : 'customer';
      const userRes = await fetch(`${config.services.user}/users/internal/ban-account`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ phone, email, role: normalizedRole, reason }),
        signal: AbortSignal.timeout(8000),
      });
      const userJson = await userRes.json().catch(() => ({}));

      if (!userRes.ok || userJson?.success === false) {
        return res.status(userRes.status || 400).json({
          success: false,
          message: userJson?.error?.message || userJson?.message || 'Account not found.',
        });
      }

      const userId = userJson?.data?.userId;
      if (userId) {
        await fetch(`${config.services.auth}/auth/internal/revoke-user-tokens`, {
          method: 'POST',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify({ userId }),
          signal: AbortSignal.timeout(5000),
        }).catch((err) => {
          logger.warn({ err: err?.message, userId }, 'Token revocation call failed after user ban');
        });
      }

      return res.status(200).json({
        success: true,
        data: userJson?.data,
        message: 'Account deactivated, sign-in blocked, and all active sessions revoked.',
      });
    } catch (err) {
      logger.error({ err: err?.message }, 'Public user-ban endpoint failed');
      return res.status(502).json({
        success: false,
        message: 'Service temporarily unavailable. Please try again.',
      });
    }
  });

  return router;
}

export default createComplianceRouter;
