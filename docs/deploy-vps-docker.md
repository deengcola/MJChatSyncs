# Deploy on a VPS with Docker and connect a WhatsApp number

End state: the CRM runs at `https://crm.yourdomain.com` on your VPS, and your WhatsApp
Business number sends and receives messages through it.

> **Moving a number from the WhatsApp Business app is one-way for that phone.**
> Once registered on the Cloud API, the number stops working in the app, and chats
> in the app are not carried over. Export any chats you want to keep first
> (chat → ⋮ → More → Export chat).

## 1. Supabase

1. Create a project at supabase.com. Note the **Project URL**, **anon key** and
   **service_role key** (Project Settings → API).
2. Apply the schema from your machine:
   ```bash
   npx supabase login
   npx supabase link --project-ref <your-project-ref>
   npx supabase db push
   ```
   Or paste each file from `supabase/migrations/` in numeric order into the SQL Editor.
3. Authentication → URL Configuration: set **Site URL** to `https://crm.yourdomain.com`.

## 2. VPS

Requirements: Ubuntu 22.04+ with 2 GB+ RAM. With Caddy, ports 80/443 open and a DNS
**A record** for `crm.yourdomain.com` pointing at the VPS IP. With a Cloudflare Tunnel,
neither is needed; the tunnel creates the DNS record.

```bash
curl -fsSL https://get.docker.com | sh
git clone https://github.com/<you>/MJChatSyncs.git /opt/mjchatsyncs
cd /opt/mjchatsyncs
cp .env.production.example .env
chmod 600 .env
```

Fill in `.env`. Generate each secret with `openssl rand -hex 32` (`ENCRYPTION_KEY`,
`AUTOMATION_CRON_SECRET`). `META_APP_SECRET` comes from step 3. Then:

Then pick how HTTPS reaches the app:

- **Caddy (server has nothing on ports 80/443):**
  ```bash
  docker compose --profile caddy up -d --build
  ```
  Caddy gets the HTTPS certificate automatically.
- **Existing reverse proxy or Cloudflare Tunnel (ports 80/443 already in use):**
  ```bash
  docker compose up -d --build
  ```
  The app listens on `127.0.0.1:${APP_PORT}` (default 3100) only. For a Cloudflare Tunnel,
  add an ingress rule above the catch-all and restart `cloudflared`:
  ```yaml
  - hostname: crm.yourdomain.com
    service: http://localhost:3100
  ```

Follow the logs with `docker compose logs -f app` (Ctrl+C to stop). Open `https://crm.yourdomain.com`
and sign up; the first account is your admin.

Update later with `git pull && docker compose up -d --build` (add `--profile caddy` if you use it).

## 3. Meta app

1. developers.facebook.com → My Apps → **Create App** → use case **Other** → type
   **Business** → attach your Business portfolio.
2. Add product **WhatsApp** → Set up.
3. App settings → Basic → copy **App Secret** into `.env` as `META_APP_SECRET`, then
   `docker compose up -d`.
4. **Permanent token:** business.facebook.com → Settings → Users → System users → Add
   (Admin) → Assign assets: the app and the WhatsApp account (full control) → Generate
   token → expiry **Never** → scopes `whatsapp_business_messaging`,
   `whatsapp_business_management`. Store it somewhere safe.

## 4. Move the number off the Business app

1. WhatsApp Business app → Settings → Account → **Delete my account**. Wait a few minutes.
2. WhatsApp Manager (business.facebook.com/wa/manage) → Phone numbers → **Add phone
   number** → display name → verify via SMS or voice call.
3. Copy the **Phone Number ID** and **WhatsApp Business Account ID** (WhatsApp → API Setup).
4. Register the number for the Cloud API. Choose your own 6-digit PIN; it becomes the
   number's two-step verification PIN.
   ```bash
   curl -X POST "https://graph.facebook.com/v21.0/<PHONE_NUMBER_ID>/register" \
     -H "Authorization: Bearer <TOKEN>" -H "Content-Type: application/json" \
     -d '{"messaging_product":"whatsapp","pin":"<6-digit PIN>"}'
   ```
5. Subscribe the app to your WhatsApp account so webhooks are delivered:
   ```bash
   curl -X POST "https://graph.facebook.com/v21.0/<WABA_ID>/subscribed_apps" \
     -H "Authorization: Bearer <TOKEN>"
   ```

## 5. Connect the CRM

1. CRM → Settings → WhatsApp: enter the Phone Number ID, WABA ID and token, and choose a
   long random **Verify Token**. Save.
2. Meta app → WhatsApp → Configuration → Webhook → Edit:
   - Callback URL: `https://crm.yourdomain.com/api/whatsapp/webhook`
   - Verify token: the same value → **Verify and save**
   - Webhook fields: subscribe to **messages**.
3. Switch the app to **Live** (top of the app dashboard). This needs a privacy-policy URL;
   `https://crm.yourdomain.com/privacy` works.
4. WhatsApp Manager → add a **payment method**, or conversations beyond the free tier fail.

## 6. Test

- Message the number from another phone; it should appear in the Inbox within seconds.
- Reply from the Inbox. Free-form replies only work within 24 hours of the customer's
  last message; otherwise send an approved template.
- If nothing arrives, run `docker compose logs app | grep -i webhook`. A 401 means
  `META_APP_SECRET` is wrong; no log lines means the webhook URL or subscription (4.5,
  5.2) is wrong.
