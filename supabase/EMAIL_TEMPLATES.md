# Fix 360+ sign-in emails (add the code) and keep them out of spam

## Why it happened
- New contractors and clients get Supabase's **Confirm signup** email the first time they ask for a code. That template is still the default one: a link to supabase.co and no code (checked in Resend: the email sent to a contractor at 18:51 UTC today had no code).
- The **Magic link** template does have the code, but your project's code length is **8 digits**, while the invite email said "6-digit".
- Spam: the domain is 1 day old, the emails link to a different domain (supabase.co), and there may be no DMARC record.

## Step 1. Code length (2 min)
Supabase dashboard > project 360+ > Authentication > Sign In / Providers > Email.
Set **Email OTP Length** to `6`. Leave **Email OTP Expiration** at `3600`. Save.

## Step 2. Email templates (5 min)
Supabase dashboard > Authentication > Emails > Templates. For each template below, paste the subject and replace the whole body, then Save. These have no link on purpose: a code-only email is less likely to be flagged and works on any device.

### Confirm signup
Subject: `Your 360+ sign-in code`
```html
<div style="font-family:Arial,sans-serif;font-size:15px;line-height:1.5;color:#222">
<p>Hello,</p>
<p>Your 360+ sign-in code is:</p>
<p style="font-size:28px;font-weight:bold;letter-spacing:4px">{{ .Token }}</p>
<p>Type this code on the 360+ sign-in page to finish signing in. It works once and expires in 1 hour.</p>
<p>If you didn't ask for this, you can ignore this email.</p>
<p>Gohit 360</p>
</div>
```

### Magic link
Subject: `Your 360+ sign-in code`
Body: the same as Confirm signup above.

### Invite user
Subject: `Your 360+ sign-in code`
Body: the same as Confirm signup above. (The website accepts invite codes too.)

## Step 3. DNS in Cloudflare (zone saltechapps.com, 3 min)
SPF, DKIM and the Return-Path (send.mail) are already verified in Resend and line up with mail.saltechapps.com. The missing piece is usually DMARC.

1. Cloudflare > saltechapps.com > DNS > Records. Search for `_dmarc`.
2. If there is **no** `_dmarc` record, add:
   - Type: `TXT`
   - Name: `_dmarc`
   - Content: `v=DMARC1; p=none; rua=mailto:oasn@saltechapps.com; fo=1`
   - TTL: Auto
3. If a `_dmarc` record already exists, leave it; it covers mail.saltechapps.com too.
4. Make sure there is exactly one SPF (TXT starting `v=spf1`) on `send.mail` and none conflicting. Don't add a second one.

After a few weeks of clean sending you can tighten DMARC to `p=quarantine`.

## Step 4. Reply-to address (1 min, optional but helps)
Supabase dashboard > Edge Functions > Secrets. Add `EMAIL_REPLY_TO` = a mailbox someone reads (for example your work address). Invite emails will then have a real reply address.

## Step 5. Test
1. Invite a test vendor to a project using a Gmail or Yahoo address you own.
2. You should get the invite email, then on the site press "Email me a sign-in code" and get a 6-digit code.
3. If either lands in spam, mark it **Not spam**. Early "not spam" marks build the domain's reputation.
