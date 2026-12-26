# SteamGuard Web

Open-source web implementation of Steam Desktop Authenticator (SDA) with multi-user and multi-account support.

Russian version: `readme_ru.md`

- Backend: Fastify + TypeScript (REST API + WebSocket notifications)
- Frontend: React + Vite + Tailwind + PWA
- DB: MySQL 8 in Docker with encrypted secrets/session data
- Shared infra: Redis for rate limiting in Docker deployments
- Bot: Aiogram (single Telegram bot for all users)
- License: MIT

## Screenshots

The data is made up.

**Inbox: trades, sign-ins and market listings in one list**

![Inbox: trades, sign-ins and market listings in one list](docs/screenshots/en/inbox.png)

**QR sign-in on another device**

![QR sign-in on another device](docs/screenshots/en/qr.png)

**Account: session health, auto-approval, code**

![Account: session health, auto-approval, code](docs/screenshots/en/account.png)

**Activity log**

![Activity log](docs/screenshots/en/activity.png)

**On a phone**

<p>
  <img src="docs/screenshots/en/mobile-inbox.png" width="260" alt="On a phone: inbox">
  <img src="docs/screenshots/en/mobile-request.png" width="260" alt="On a phone: request">
  <img src="docs/screenshots/en/mobile-codes.png" width="260" alt="On a phone: codes">
</p>

## Quick install

You need [Docker](https://docs.docker.com/get-docker/) and [Git](https://git-scm.com/downloads). The installer asks a few questions, creates all secrets, starts everything and closes public registration.

**Linux or macOS**

```bash
git clone https://github.com/feskolech/steamwebauthenticator.git
cd steamwebauthenticator
./install.sh
```

On Linux the script offers to install Docker if it is missing.

**Windows** (start Docker Desktop first)

```powershell
git clone https://github.com/feskolech/steamwebauthenticator.git
cd steamwebauthenticator
powershell -ExecutionPolicy Bypass -File install.ps1
```

It asks where the site should open:

1. **Only on this computer** - `http://localhost:3100`, nothing else to set up.
2. **On your own domain** - HTTPS certificates are obtained and renewed automatically (Caddy). The domain must point to the server, and ports 80 and 443 must be open.
3. **Behind your own nginx or another proxy** - see the example below.

**Update:** run the same script again. Settings and accounts are kept.

**Backup:** keep a copy of `.env` together with a database dump. Without `ENCRYPTION_KEY` from `.env` the stored accounts cannot be decrypted.

```bash
docker compose exec -T mysql sh -c 'MYSQL_PWD=$MYSQL_ROOT_PASSWORD mysqldump -uroot --single-transaction $MYSQL_DATABASE' > backup.sql
```

## Manual install

```bash
git clone https://github.com/feskolech/steamwebauthenticator.git
cd steamwebauthenticator
cp .env.example .env
```

Edit `.env` before starting:
- set `NODE_ENV=production`
- set `APP_URL` to your public HTTPS origin, for example `https://steam.example.com`
- set `API_URL` to the same origin API path, for example `https://steam.example.com/api`
- replace `ADMIN_EMAIL` and `ADMIN_PASSWORD`
- generate strong `JWT_SECRET`, `COOKIE_SECRET`, and `ENCRYPTION_KEY`
- set MySQL passwords
- optionally set Telegram bot and Turnstile keys
- when serving frontend/API from the same reverse-proxy origin, leave `VITE_API_URL` and `VITE_WS_URL` empty
- if Turnstile is enabled, set `VITE_TURNSTILE_SITE_KEY` to the same value as `TURNSTILE_SITE_KEY`

Generate strong secrets:

```bash
openssl rand -hex 32
openssl rand -hex 32
openssl rand -hex 32
```

Start production containers:

```bash
make deploy
```

Or use Docker Compose directly:

```bash
docker compose up -d --build
```

Production containers bind to localhost by default:
- Frontend: `127.0.0.1:3100`
- Backend API + WebSocket: `127.0.0.1:3101`

Put your external Nginx/Caddy/Traefik reverse proxy in front of these ports:
- `/` -> `http://127.0.0.1:3100`
- `/api` -> `http://127.0.0.1:3101`
- `/ws` -> `http://127.0.0.1:3101`

```nginx
server {
  listen 443 ssl;
  server_name steam.example.com;
  # ssl_certificate and ssl_certificate_key go here

  proxy_http_version 1.1;
  proxy_set_header Host $host;
  proxy_set_header X-Forwarded-For $proxy_add_x_forwarded_for;
  proxy_set_header X-Forwarded-Proto https;

  location /api/telegram/bot/ { return 404; }
  location /api/ { proxy_pass http://127.0.0.1:3101; }
  location /ws {
    proxy_pass http://127.0.0.1:3101;
    proxy_http_version 1.1;
    proxy_set_header Host $host;
    proxy_set_header X-Forwarded-For $proxy_add_x_forwarded_for;
    proxy_set_header X-Forwarded-Proto https;
    proxy_set_header Upgrade $http_upgrade;
    proxy_set_header Connection "upgrade";
  }
  location / { proxy_pass http://127.0.0.1:3100; }
}
```

Recommended production `.env` shape behind a reverse proxy:

```env
NODE_ENV=production
APP_URL=https://steam.example.com
API_URL=https://steam.example.com/api
VITE_API_URL=
VITE_WS_URL=
FORCE_HTTPS=true
```

Use explicit frontend URLs only when the browser really talks to a separate API/WS origin:

```env
VITE_API_URL=https://api.steam.example.com
VITE_WS_URL=wss://api.steam.example.com/ws
```

## Local development

```bash
cp .env.example .env
make dev
```

Open:
- Frontend: `http://localhost:3000`
- Backend API: `http://localhost:3001`
- OpenAPI: `http://localhost:3001/api-docs/openapi.json` (enabled by default in dev/test)

## Why this stack

- **Fastify**: lower overhead and better throughput for polling/real-time workloads.
- **TypeScript**: safer refactoring and shared API contracts.
- **MySQL 8 + Docker internal network**: relational consistency, easy VPS deploy, DB isolated from public access.
- **Redis-backed rate limiting**: shared throttling across backend instances and restarts, with in-memory fallback outside Redis setups.
- **React + Vite + Tailwind**: fast DX, responsive UI, simple theming.
- **Vite PWA plugin**: installable app + service worker support.
- **Aiogram bot**: mature async Telegram framework for command and deep-link flows.

## Key features

- `.maFile` import/export with AES-256-GCM encryption in DB.
- Multi-user + unlimited Steam accounts per user.
- Steam code generation from `shared_secret`.
- Trade/login confirmations queue with manual confirm/reject.
- Auto-confirm toggles with per-account delay.
- Account folders and tags with filtering in the accounts view.
- Telegram OAuth-like login via bot deep-link.
- Telegram account linking with `/add=<code>`.
- Telegram bot with an inline menu (`/menu`): self-refreshing codes, inbox with approve/reject, QR sign-in from a photo or link, account settings, per-topic notifications, muted accounts and quiet hours. Request cards update themselves when a request is handled anywhere.
- Passkey/WebAuthn login, including usernameless passkey login when the device supports discoverable credentials.
- TOTP authenticator app support.
- Recovery codes for break-glass account recovery.
- JWT cookie sessions, CSRF protection, Helmet, rate limiting, optional Turnstile.
- Registration policies: open, disabled, domain allowlist, invite-only.
- Admin panel with registration controls, invite codes, user deletion, and audit trail.
- Webhook notifications for login/trade/session-expired events with generic and Discord targets.
- i18n EN/RU + light/dark theme.
- OpenAPI JSON at `/api-docs/openapi.json` when `OPENAPI_ENABLED=true`.

## Default admin

- Email: `admin@admin.com`
- Password: `admin123`

Override with `.env`: `ADMIN_EMAIL`, `ADMIN_PASSWORD`

Important:
- The default admin password is for local bootstrap only.
- Production startup is blocked if `ADMIN_PASSWORD=admin123`.
- Production startup is also blocked if `JWT_SECRET`, `COOKIE_SECRET`, or `ENCRYPTION_KEY` still use placeholder-style values such as `change_me...`, are shorter than 32 characters, or reuse the same secret value.

## Architecture

- Monolith API-first backend (`/api/...`) + WS (`/ws`) on port `3001`.
- Frontend SPA on port `3000`.
- Frontend server (Vite/Nginx) proxies `/api` and `/ws` to backend.
- MySQL and Redis are isolated in internal Docker network and not exposed externally.
- Optional reverse proxy service (`nginx`) in compose profile `proxy`.

## Project structure

```text
.
├── backend/                 # Fastify API (TypeScript)
├── frontend/                # React + Vite + Tailwind + PWA
├── bot/                     # Aiogram Telegram bot
├── docker/
│   ├── mysql/init.sql       # Schema bootstrap
│   └── nginx/nginx.conf     # Reverse proxy example
├── docker-compose.yml
├── docker-compose.dev.yml
├── install.sh / install.ps1  # Installers
├── Makefile
├── .env.example
├── README.md
└── readme_ru.md
```

## Make targets

- `make dev` - Docker dev stack with hot reload.
- `make build` - build production images.
- `make up` - run production stack detached.
- `make deploy` - alias for `make up`.
- `make down` - stop and remove containers.
- `make lint` - backend + frontend lint.
- `make test` - backend Jest + frontend Cypress (via docker service).
- `make logs` - follow container logs.

## Environment variables

See `.env.example`.

Core variables:
- `DB_*` MySQL connection and bootstrap user credentials.
- `JWT_SECRET`, `COOKIE_SECRET`, `ENCRYPTION_KEY` security secrets.
- `APP_URL`, `API_URL` browser/backend origins.
- `VITE_API_URL`, `VITE_WS_URL` optional frontend build-time API/WebSocket origins. Leave empty for same-origin reverse proxy deploys.
- `RATE_LIMIT_REDIS_URL`, `RATE_LIMIT_REDIS_PREFIX` shared rate limiting backend; Docker Compose defaults to internal Redis and a `NODE_ENV`-based prefix.
- `FORCE_HTTPS` enables HTTP->HTTPS redirects in production (`true` by default, can be disabled for special deployments).
- `OPENAPI_ENABLED` controls `/api-docs/openapi.json`; enabled by default in dev/test and should stay off in production unless explicitly needed.
- `TELEGRAM_BOT_TOKEN`, `TELEGRAM_BOT_USERNAME` bot settings.
- `BOT_API_SECRET` shared secret for the internal bot API (`x-bot-api-secret` header). Generate with `openssl rand -hex 32`. If empty, the backend falls back to the legacy `x-telegram-bot-token` check and logs a warning.
- `APP_TIMEZONE` - time zone for quiet hours and times in Telegram, `Europe/Moscow` by default.
- `STEAM_POLL_INTERVAL_SEC` auto-confirm polling interval.
- `FRONTEND_PORT`, `BACKEND_PORT` - local ports, `3100` and `3101` by default.
- `COMPOSE_PROFILES=https` with `DOMAIN` - built-in Caddy proxy with automatic HTTPS.
- `TURNSTILE_ENABLED`, `TURNSTILE_SITE_KEY`, `TURNSTILE_SECRET_KEY` optional Cloudflare Turnstile backend protection.
- `VITE_TURNSTILE_SITE_KEY` frontend public site key for invisible Turnstile registration flow. It must equal `TURNSTILE_SITE_KEY`.

Generate strong secrets before production deploy, for example:

```bash
openssl rand -hex 32
openssl rand -hex 32
openssl rand -hex 32
```

Then place the generated values into `.env` as:

```env
JWT_SECRET=<first generated value>
COOKIE_SECRET=<second generated value>
ENCRYPTION_KEY=<third generated value>
```

Important operator notes:
- If `TELEGRAM_BOT_TOKEN` is empty or starts with `change_me`, bot service stays in disabled idle mode.
- If you enable `OPENAPI_ENABLED` in production, prefer exposing it only behind admin auth, VPN, or IP allowlisting.
- `APP_URL` must exactly match the browser-facing origin used for WebAuthn/passkeys. If your reverse proxy exposes another hostname or scheme, passkey login/registration will fail.

## Security model

- **MA encryption**: AES-256-GCM per user.
- **Key derivation**: per-user key derived from bcrypt password hash + global `ENCRYPTION_KEY`.
- **Auth**: JWT in HTTP-only cookie.
- **2FA**: Telegram, passkeys, TOTP authenticator app.
- **Break-glass recovery**: one-time recovery codes can be generated from settings; using one resets configured 2FA and removes registered passkeys for that user.
- **Sensitive actions**: password re-confirmation required before `.maFile` export, recovery code reveal, reconnecting an account, manual Steam session updates, QR sign-in, account deletion, and recovery code regeneration. One confirmation lasts 10 minutes.
- **CSRF**: double-submit protection for mutating endpoints.
- **Brute-force/DoS**: `rate-limiter-flexible` in auth/write paths.
- **Shared throttling**: Docker deployments use Redis-backed rate limits with in-memory insurance fallback if Redis is temporarily unavailable; current Compose defaults do not persist limiter state across Redis restarts.
- **Anti-bot registration**: signed registration challenge, honeypot, dedicated registration rate limiter and optional invisible Cloudflare Turnstile.
- **Hardening**: `helmet`, CORS with credentials.
- **WebSocket auth**: cookie/bearer only, query-string auth disabled.
- **API caching**: `/api/*` responses are served with `Cache-Control: no-store`.
- **DB isolation**: MySQL only on internal Docker network (`db_internal`).

## Registration policies

The admin panel supports these registration modes:

- `open` - normal self-registration.
- `disabled` - registration blocked for everyone.
- `domain_allowlist` - only email domains from the configured allowlist can register.
- `invite_only` - registration requires a valid invite code.

Invite-only mode also includes invite code management in the admin panel.

## Telegram flows

### Link Telegram account
1. In Settings click `Generate /add code`.
2. Send `/add=<code>` to the bot within 15 minutes.
3. The bot binds `telegram_user_id` to your web user.

### Login via Telegram
1. On login page click `Login via Telegram`.
2. Open the bot manually using the provided button or `/start login_<code>` command.
3. Confirm the login in the bot.
4. Return to the web page; it polls and creates the session automatically.

Deploy frontend and backend together when changing Telegram login polling, because the flow now requires the `x-telegram-poll-token` header instead of the legacy query-string token.

### Approve a Steam QR login
1. A person opens a Steam QR login on their device and sends you the QR image or `https://s.team/q/...` link.
2. Press **QR sign-in** on the site, use the camera, a screenshot or the link, choose the account and re-enter your SteamGuard Web password; or send the image to the linked Telegram bot / use `/qr <link>`.
3. Select one of your own Steam accounts in Telegram. The account approves the QR once and the request expires after two minutes.

The QR itself, mobile token, and `.maFile` secrets never leave the server. The web flow requires sensitive-action password confirmation; Telegram only offers accounts owned by the linked Telegram user.

## Authentication methods

### Passkeys
- Passkeys can be registered from Settings.
- Login supports both email-first passkey flow and usernameless passkey login.
- Usernameless passkey login depends on discoverable credentials supported by the authenticator/platform.

### TOTP
- TOTP setup is started in Settings.
- The app shows a QR code and manual secret.
- After verifying the first code, TOTP can be selected as the primary 2FA method.

### Recovery codes
- Recovery codes are generated from Settings after password re-authentication.
- Codes are shown only once.
- Using a recovery code signs the user in and clears configured 2FA/passkeys so the user can recover access safely.

## Account organization

- Accounts can be grouped into folders.
- Accounts can have multiple tags.
- The accounts page supports filtering by folder and tag.
- Account details page supports assigning folder/tags per account.

## Admin audit trail

The admin panel includes an audit view with filters by category and actor.

Main categories:
- `steam`
- `auth`
- `security`

Examples of tracked events:
- registration policy changes
- invite creation/deletion
- webhook creation/testing/deletion
- TOTP enablement
- recovery code regeneration/use
- admin user deletion
- Steam confirmations and session events

## Webhook notifications

Webhook settings are available in the user Settings page.

Supported targets:
- `generic` - JSON POST webhook
- `discord` - Discord embed webhook

Supported events:
- `trade`
- `login`
- `steam_session_expired`

Notes:
- Webhook delivery failures are recorded in DB and do not break the in-app notification flow.
- Test delivery is available from Settings.

Generic webhook payload shape:

```json
{
  "event": "trade",
  "occurredAt": "2026-03-22T12:00:00.000Z",
  "payload": {
    "accountId": 1,
    "accountAlias": "Main",
    "headline": "New trade offer",
    "summary": "..."
  }
}
```

## Steam confirmations notes

Reconnecting an account signs in to Steam as the desktop client, with the password and a generated guard code. Such a session handles codes, trades, market listings and sign-in requests, and refreshes itself for as long as its token is valid. It cannot approve QR sign-ins: only sessions imported from the mobile app or a `.maFile` can.

The server never signs in as the mobile app and never signs in on its own: Steam temporarily restricted a real account after such sign-ins from a data center. Any new sign-in from a server can still look suspicious to Steam, so reconnect only when a session is broken, and do not repeat failed attempts.

Steam mobile confirmations require valid session tokens (`steamLoginSecure`, `sessionid`, optional `oauthToken`).
You can set/update them in account detail page (`/accounts/:id`) or they are imported if present in `.maFile` session payload.

Only active `pending` confirmations are shown in the queue view.

## Bot API integration

Internal bot endpoints are under `/api/telegram/bot/*` and protected by header:

- `x-bot-api-secret: $BOT_API_SECRET`

The bot calls the backend directly on the Docker network (`http://backend:3001`). Requests carrying `X-Forwarded-For` (i.e. coming through a proxy) get 404. Block the path in the host nginx as well:

```nginx
location /api/telegram/bot/ { return 404; }
```

## Additional deployment notes

- Install Docker + Docker Compose before running `make deploy`.
- Configure `APP_URL` and `API_URL` to match your real external HTTPS origin.
- The production Compose stack binds frontend/backend to localhost host ports `3100` and `3101`.
- If you want anti-bot registration, configure Cloudflare Turnstile keys in `.env`.

Optional bundled Nginx proxy:

```bash
docker compose --profile proxy up -d
```

## Testing

- Backend unit/API tests: Jest (`backend/tests/*`).
- Frontend unit tests: Vitest (`frontend/src/**/*.test.ts*`).
- E2E smoke: Cypress (`frontend/cypress/e2e/smoke.cy.ts`).

For local host runs Cypress may require system dependencies (`Xvfb`). `make test` uses `cypress/included` Docker image to avoid host setup issues.

## License

MIT (`LICENSE`).
