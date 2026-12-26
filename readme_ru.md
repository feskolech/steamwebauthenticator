# SteamGuard Web

Open-source веб-реализация Steam Desktop Authenticator (SDA) с поддержкой мультипользовательского режима и нескольких Steam-аккаунтов на пользователя.

English version: `README.md`

- Backend: Fastify + TypeScript (REST API + WebSocket-уведомления)
- Frontend: React + Vite + Tailwind + PWA
- БД: MySQL 8 в Docker с шифрованием секретов и сессий
- Общая инфраструктура: Redis для rate limiting в Docker-развертываниях
- Бот: Aiogram (единый Telegram-бот для всех пользователей)
- Лицензия: MIT

## Скриншоты

Данные на скриншотах выдуманные.

**Входящие: обмены, входы и лоты маркета в одном списке**

![Входящие: обмены, входы и лоты маркета в одном списке](docs/screenshots/ru/inbox.png)

**Вход по QR на другом устройстве**

![Вход по QR на другом устройстве](docs/screenshots/ru/qr.png)

**Аккаунт: состояние сессии, автоподтверждение, код**

![Аккаунт: состояние сессии, автоподтверждение, код](docs/screenshots/ru/account.png)

**Журнал**

![Журнал](docs/screenshots/ru/activity.png)

**На телефоне**

<p>
  <img src="docs/screenshots/ru/mobile-inbox.png" width="260" alt="На телефоне: inbox">
  <img src="docs/screenshots/ru/mobile-request.png" width="260" alt="На телефоне: request">
  <img src="docs/screenshots/ru/mobile-codes.png" width="260" alt="На телефоне: codes">
</p>

## Быстрая установка

Нужны [Docker](https://docs.docker.com/get-docker/) и [Git](https://git-scm.com/downloads). Установщик задаст несколько вопросов, сам создаст все секреты, запустит сайт и закроет регистрацию для посторонних.

**Linux или macOS**

```bash
git clone https://github.com/feskolech/steamwebauthenticator.git
cd steamwebauthenticator
./install.sh
```

На Linux скрипт предложит установить Docker, если его нет.

**Windows** (сначала запустите Docker Desktop)

```powershell
git clone https://github.com/feskolech/steamwebauthenticator.git
cd steamwebauthenticator
powershell -ExecutionPolicy Bypass -File install.ps1
```

Скрипт спросит, где открывать сайт:

1. **Только на этом компьютере** - `http://localhost:3100`, больше ничего настраивать не нужно.
2. **На своём домене** - сертификаты HTTPS получаются и продлеваются сами (Caddy). Домен должен указывать на сервер, порты 80 и 443 должны быть открыты.
3. **За своим nginx или другим прокси** - пример ниже.

**Обновление:** запустите тот же скрипт ещё раз. Настройки и аккаунты сохранятся.

**Резервная копия:** храните копию `.env` вместе с дампом базы. Без `ENCRYPTION_KEY` из `.env` сохранённые аккаунты не расшифровать.

```bash
docker compose exec -T mysql sh -c 'MYSQL_PWD=$MYSQL_ROOT_PASSWORD mysqldump -uroot --single-transaction $MYSQL_DATABASE' > backup.sql
```

## Ручная установка

```bash
git clone https://github.com/feskolech/steamwebauthenticator.git
cd steamwebauthenticator
cp .env.example .env
```

Перед запуском отредактируй `.env`:
- установи `NODE_ENV=production`
- задай `APP_URL` как публичный HTTPS origin, например `https://steam.example.com`
- задай `API_URL` как API path на том же origin, например `https://steam.example.com/api`
- замени `ADMIN_EMAIL` и `ADMIN_PASSWORD`
- сгенерируй сильные `JWT_SECRET`, `COOKIE_SECRET` и `ENCRYPTION_KEY`
- задай пароли MySQL
- при необходимости задай Telegram bot и Turnstile keys
- если frontend/API отдаются с одного reverse-proxy origin, оставь `VITE_API_URL` и `VITE_WS_URL` пустыми
- если Turnstile включен, задай `VITE_TURNSTILE_SITE_KEY` тем же значением, что и `TURNSTILE_SITE_KEY`

Сгенерировать сильные secrets:

```bash
openssl rand -hex 32
openssl rand -hex 32
openssl rand -hex 32
```

Запустить production containers:

```bash
make deploy
```

Или напрямую через Docker Compose:

```bash
docker compose up -d --build
```

Production containers по умолчанию слушают только localhost:
- Frontend: `127.0.0.1:3100`
- Backend API + WebSocket: `127.0.0.1:3101`

Поставь внешний Nginx/Caddy/Traefik reverse proxy перед этими портами:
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

Рекомендуемая форма production `.env` за reverse proxy:

```env
NODE_ENV=production
APP_URL=https://steam.example.com
API_URL=https://steam.example.com/api
VITE_API_URL=
VITE_WS_URL=
FORCE_HTTPS=true
```

Явные frontend URL нужны только если браузер реально ходит на отдельный API/WS origin:

```env
VITE_API_URL=https://api.steam.example.com
VITE_WS_URL=wss://api.steam.example.com/ws
```

## Локальная разработка

```bash
cp .env.example .env
make dev
```

Открыть:
- Frontend: `http://localhost:3000`
- Backend API: `http://localhost:3001`
- OpenAPI: `http://localhost:3001/api-docs/openapi.json` (включен по умолчанию в dev/test)

## Почему такой стек

- **Fastify**: меньшие накладные расходы и лучшая производительность для polling/real-time сценариев.
- **TypeScript**: более безопасный рефакторинг и общие API-контракты.
- **MySQL 8 + Docker internal network**: надежная реляционная модель, простой деплой на VPS, изоляция БД от внешнего мира.
- **Redis-backed rate limiting**: общий throttling между инстансами backend и после перезапусков, с fallback на память вне Redis-конфигураций.
- **React + Vite + Tailwind**: быстрый DX, отзывчивый UI, простое тематизирование.
- **Vite PWA plugin**: installable app и поддержка service worker.
- **Aiogram**: зрелый асинхронный Telegram framework для команд и deep-link flow.

## Ключевые возможности

- Импорт/экспорт `.maFile` с AES-256-GCM шифрованием в БД.
- Мультипользовательский режим + неограниченное число Steam-аккаунтов на пользователя.
- Генерация Steam-кодов из `shared_secret`.
- Очередь trade/login confirmations с ручным confirm/reject.
- Auto-confirm с настройкой задержки на аккаунт.
- Папки и теги для аккаунтов с фильтрацией на странице аккаунтов.
- Telegram OAuth-подобный логин через deep-link в бота.
- Привязка Telegram-аккаунта через `/add=<code>`.
- Telegram-бот с меню на кнопках (`/menu`): коды обновляются сами, входящие с подтверждением и отклонением, вход по QR по фото или ссылке, настройки аккаунтов, уведомления по темам, отключённые аккаунты и тихие часы. Карточки запросов обновляются сами, где бы запрос ни решили.
- Логин через Passkey/WebAuthn, включая usernameless passkey login, если устройство поддерживает discoverable credentials.
- Поддержка TOTP-приложений-аутентификаторов.
- Recovery codes для аварийного восстановления доступа.
- JWT cookie sessions, CSRF protection, Helmet, rate limiting, опциональный Turnstile.
- Политики регистрации: open, disabled, domain allowlist, invite-only.
- Admin panel с настройками регистрации, invite-кодами, удалением пользователей и аудитом событий.
- Webhook-уведомления для login/trade/session-expired событий с generic и Discord target.
- i18n EN/RU + light/dark theme.
- OpenAPI JSON по `/api-docs/openapi.json`, если `OPENAPI_ENABLED=true`.

## Админ по умолчанию

- Email: `admin@admin.com`
- Пароль: `admin123`

Переопределяется через `.env`: `ADMIN_EMAIL`, `ADMIN_PASSWORD`

Важно:
- Пароль администратора по умолчанию предназначен только для локального bootstrap.
- В production запуск блокируется, если `ADMIN_PASSWORD=admin123`.
- В production запуск также блокируется, если `JWT_SECRET`, `COOKIE_SECRET` или `ENCRYPTION_KEY` все еще используют placeholder-значения вроде `change_me...`, короче 32 символов или повторяют одно и то же значение.

## Архитектура

- Монолитный API-first backend (`/api/...`) + WS (`/ws`) на порту `3001`.
- Frontend SPA на порту `3000`.
- Frontend server (Vite/Nginx) проксирует `/api` и `/ws` в backend.
- MySQL и Redis изолированы во внутренней Docker-сети и не торчат наружу.
- Опциональный reverse proxy сервис (`nginx`) в compose profile `proxy`.

## Структура проекта

```text
.
├── backend/                 # Fastify API (TypeScript)
├── frontend/                # React + Vite + Tailwind + PWA
├── bot/                     # Aiogram Telegram bot
├── docker/
│   ├── mysql/init.sql       # Bootstrap схемы
│   └── nginx/nginx.conf     # Пример reverse proxy
├── docker-compose.yml
├── docker-compose.dev.yml
├── install.sh / install.ps1  # Установщики
├── Makefile
├── .env.example
├── README.md
└── readme_ru.md
```

## Make targets

- `make dev` - Docker dev stack с hot reload.
- `make build` - собрать production images.
- `make up` - запустить production stack в фоне.
- `make deploy` - alias для `make up`.
- `make down` - остановить и удалить контейнеры.
- `make lint` - backend + frontend lint.
- `make test` - backend Jest + frontend Cypress (через docker service).
- `make logs` - смотреть логи контейнеров.

## Переменные окружения

Смотри `.env.example`.

Основные переменные:
- `DB_*` - параметры MySQL и bootstrap пользователя.
- `JWT_SECRET`, `COOKIE_SECRET`, `ENCRYPTION_KEY` - security secrets.
- `APP_URL`, `API_URL` - browser/backend origins.
- `VITE_API_URL`, `VITE_WS_URL` - опциональные build-time origins для frontend API/WebSocket. Для same-origin reverse proxy deploy оставляй пустыми.
- `RATE_LIMIT_REDIS_URL`, `RATE_LIMIT_REDIS_PREFIX` - backend для общего rate limiting; Docker Compose по умолчанию использует внутренний Redis и prefix на основе `NODE_ENV`.
- `FORCE_HTTPS` - включает HTTP->HTTPS redirect в production (`true` по умолчанию, можно отключить для специальных сценариев).
- `OPENAPI_ENABLED` - управляет `/api-docs/openapi.json`; по умолчанию включен в dev/test и должен быть выключен в production, если не нужен явно.
- `TELEGRAM_BOT_TOKEN`, `TELEGRAM_BOT_USERNAME` - настройки бота.
- `BOT_API_SECRET` - общий секрет для внутреннего bot API (заголовок `x-bot-api-secret`). Генерация: `openssl rand -hex 32`. Если пустой, backend использует устаревшую проверку `x-telegram-bot-token` и пишет предупреждение.
- `APP_TIMEZONE` - часовой пояс для тихих часов и времени в Telegram, по умолчанию `Europe/Moscow`.
- `STEAM_POLL_INTERVAL_SEC` - интервал auto-confirm polling.
- `FRONTEND_PORT`, `BACKEND_PORT` - локальные порты, по умолчанию `3100` и `3101`.
- `COMPOSE_PROFILES=https` вместе с `DOMAIN` - встроенный прокси Caddy с автоматическим HTTPS.
- `TURNSTILE_ENABLED`, `TURNSTILE_SITE_KEY`, `TURNSTILE_SECRET_KEY` - опциональная защита регистрации через Cloudflare Turnstile.
- `VITE_TURNSTILE_SITE_KEY` - публичный site key для frontend registration flow. Должен совпадать с `TURNSTILE_SITE_KEY`.

Перед production deploy сгенерируй сильные секреты, например:

```bash
openssl rand -hex 32
openssl rand -hex 32
openssl rand -hex 32
```

И помести их в `.env` так:

```env
JWT_SECRET=<первое сгенерированное значение>
COOKIE_SECRET=<второе сгенерированное значение>
ENCRYPTION_KEY=<третье сгенерированное значение>
```

Важные operator notes:
- Если `TELEGRAM_BOT_TOKEN` пустой или начинается с `change_me`, bot service остается в отключенном idle-режиме.
- Если включаешь `OPENAPI_ENABLED` в production, лучше закрыть доступ через admin auth, VPN или IP allowlist.
- `APP_URL` должен в точности совпадать с browser-facing origin, используемым для WebAuthn/passkey. Если reverse proxy отдает другой hostname или scheme, passkey login/registration сломается.

## Модель безопасности

- **MA encryption**: AES-256-GCM на пользователя.
- **Key derivation**: пользовательский ключ строится из bcrypt password hash + глобального `ENCRYPTION_KEY`.
- **Auth**: JWT в HTTP-only cookie.
- **2FA**: Telegram, passkeys, TOTP-приложение.
- **Break-glass recovery**: одноразовые recovery codes можно сгенерировать в Settings; использование recovery code сбрасывает настроенный 2FA и удаляет зарегистрированные passkeys у пользователя.
- **Sensitive actions**: повторное подтверждение пароля требуется перед `.maFile` export, показом recovery code Steam, переподключением аккаунта, ручным обновлением Steam session, входом по QR, удалением аккаунта и регенерацией recovery codes. Одного подтверждения хватает на 10 минут.
- **CSRF**: double-submit защита для mutating endpoints.
- **Brute-force/DoS**: `rate-limiter-flexible` на auth/write путях.
- **Shared throttling**: в Docker deployment используется Redis-backed rate limiting с in-memory insurance fallback; текущие Compose defaults не сохраняют limiter state после перезапуска Redis.
- **Anti-bot registration**: signed registration challenge, honeypot, отдельный registration rate limiter и опциональный invisible Cloudflare Turnstile.
- **Hardening**: `helmet`, CORS с credentials.
- **WebSocket auth**: только cookie/bearer, query-string auth отключен.
- **API caching**: `/api/*` ответы отдаются с `Cache-Control: no-store`.
- **DB isolation**: MySQL только во внутренней Docker-сети (`db_internal`).

## Политики регистрации

Admin panel поддерживает следующие режимы регистрации:

- `open` - обычная саморегистрация.
- `disabled` - регистрация полностью отключена.
- `domain_allowlist` - регистрироваться могут только email из списка разрешенных доменов.
- `invite_only` - регистрация требует валидный invite code.

Для invite-only также есть управление invite-кодами в админке.

## Telegram flows

### Привязка Telegram-аккаунта
1. В Settings нажми `Generate /add code`.
2. Отправь `/add=<code>` боту в течение 15 минут.
3. Бот привяжет `telegram_user_id` к твоему веб-пользователю.

### Вход через Telegram
1. На странице логина нажми `Login via Telegram`.
2. Открой бота вручную через кнопку или команду `/start login_<code>`.
3. Подтверди вход в боте.
4. Вернись на веб-страницу; она автоматически допуллит результат и создаст сессию.

Frontend и backend нужно деплоить вместе при изменениях Telegram login polling, потому что flow теперь требует `x-telegram-poll-token` header вместо legacy query-string token.

### Подтверждение Steam QR-входа
1. Другой человек открывает QR-вход Steam на своём устройстве и отправляет QR-изображение или ссылку `https://s.team/q/...`.
2. Нажми на сайте **Вход по QR**, используй камеру, скриншот или ссылку, выбери аккаунт и повторно введи пароль SteamGuard Web; либо отправь изображение привязанному Telegram-боту или используй `/qr <ссылка>`.
3. Выбери в Telegram один из своих Steam-аккаунтов. Аккаунт одобрит QR один раз, а запрос истечёт через две минуты.

Сам QR, mobile token и секреты `.maFile` не покидают сервер. Веб-поток требует повторного подтверждения пароля; Telegram показывает только аккаунты владельца привязанного Telegram-пользователя.

## Методы аутентификации

### Passkeys
- Passkeys можно зарегистрировать из Settings.
- Логин поддерживает как email-first passkey flow, так и usernameless passkey login.
- Usernameless passkey login зависит от discoverable credentials, поддерживаемых authenticator/platform.

### TOTP
- Настройка TOTP запускается в Settings.
- Приложение показывает QR-код и secret для ручного ввода.
- После подтверждения первого кода TOTP можно выбрать как основной 2FA method.

### Recovery codes
- Recovery codes генерируются из Settings после повторного подтверждения пароля.
- Коды показываются только один раз.
- Использование recovery code логинит пользователя и очищает настроенный 2FA/passkeys, чтобы безопасно восстановить доступ.

## Организация аккаунтов

- Аккаунты можно группировать по папкам.
- У аккаунтов может быть несколько тегов.
- Страница аккаунтов поддерживает фильтрацию по папке и тегу.
- Страница деталей аккаунта позволяет назначать папку/теги для конкретного аккаунта.

## Аудит в админке

В admin panel есть audit view с фильтрами по категории и пользователю.

Основные категории:
- `steam`
- `auth`
- `security`

Примеры отслеживаемых событий:
- изменения registration policy
- создание/удаление invite-кодов
- создание/тест/удаление webhook-ов
- включение TOTP
- регенерация/использование recovery codes
- удаление пользователя администратором
- Steam confirmations и session events

## Webhook-уведомления

Настройки webhook-ов доступны в пользовательском Settings.

Поддерживаемые target types:
- `generic` - JSON POST webhook
- `discord` - Discord embed webhook

Поддерживаемые события:
- `trade`
- `login`
- `steam_session_expired`

Примечания:
- Ошибки доставки webhook записываются в БД и не ломают встроенные уведомления сайта.
- Из Settings можно отправить test delivery.

Форма generic webhook payload:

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

## Заметки по Steam confirmations

Переподключение входит в Steam как обычный клиент на ПК: с паролем и кодом гуарда, который подставляется сам. Такая сессия работает с кодами, обменами, маркетом и запросами на вход и обновляется сама, пока действует её токен. Одобрять вход по QR она не умеет: это могут только сессии из мобильного приложения или `.maFile`.

Сервер никогда не входит в Steam как мобильное приложение и никогда не входит сам: после таких входов из дата-центра Steam временно ограничил настоящий аккаунт. Любой новый вход с сервера всё равно может показаться Steam подозрительным, поэтому переподключайте аккаунт, только когда сессия сломана, и не повторяйте неудачные попытки.

Steam mobile confirmations требуют валидных session tokens (`steamLoginSecure`, `sessionid`, optional `oauthToken`).
Их можно задать/обновить на странице деталей аккаунта (`/accounts/:id`) или они импортируются, если есть в `.maFile` session payload.

В queue view показываются только активные `pending` confirmations.

## Bot API integration

Внутренние bot endpoints находятся под `/api/telegram/bot/*` и защищены заголовком:

- `x-bot-api-secret: $BOT_API_SECRET`

Бот обращается к backend напрямую по Docker-сети (`http://backend:3001`). Запросы с `X-Forwarded-For` (т.е. через прокси) получают 404. Дополнительно закройте путь в host nginx:

```nginx
location /api/telegram/bot/ { return 404; }
```

## Дополнительные заметки по деплою

- Установи Docker + Docker Compose перед запуском `make deploy`.
- Настрой `APP_URL` и `API_URL` так, чтобы они совпадали с реальным внешним HTTPS origin.
- Production Compose stack биндингует frontend/backend на localhost host ports `3100` и `3101`.
- Если нужна anti-bot registration, задай Cloudflare Turnstile keys в `.env`.

Опциональный bundled Nginx proxy:

```bash
docker compose --profile proxy up -d
```

## Тестирование

- Backend unit/API tests: Jest (`backend/tests/*`).
- Frontend unit tests: Vitest (`frontend/src/**/*.test.ts*`).
- E2E smoke: Cypress (`frontend/cypress/e2e/smoke.cy.ts`).

Для локальных запусков Cypress могут понадобиться системные зависимости (`Xvfb`). `make test` использует `cypress/included` Docker image, чтобы не требовать настройки хоста.

## Лицензия

MIT (`LICENSE`).
