#!/usr/bin/env bash
# Step-by-step installer for Linux and macOS. Run it again later to update.
set -euo pipefail
cd "$(dirname "$0")"

LANG_CHOICE=en
say() { if [ "$LANG_CHOICE" = ru ]; then printf '%s\n' "$1"; else printf '%s\n' "$2"; fi; }
fail() { printf '\n' >&2; say "Ошибка: $1" "Error: $2" >&2; exit 1; }

# ask <variable> <ru question> <en question> [default]
ask() {
  local answer=''
  if [ "$LANG_CHOICE" = ru ]; then printf '%s' "$2"; else printf '%s' "$3"; fi
  if [ -n "${4:-}" ]; then printf ' [%s]' "$4"; fi
  printf ': '
  IFS= read -r answer || fail "ввод закончился, установка не завершена" "input ended, installation is not finished"
  printf -v "$1" '%s' "${answer:-${4:-}}"
}
ask_hidden() {
  local answer=''
  if [ "$LANG_CHOICE" = ru ]; then printf '%s: ' "$2"; else printf '%s: ' "$3"; fi
  IFS= read -rs answer || fail "ввод закончился, установка не завершена" "input ended, installation is not finished"
  printf '\n'
  printf -v "$1" '%s' "$answer"
}
# Enter means yes.
confirm() {
  local answer=''
  ask answer "$1 (Y/n)" "$2 (Y/n)"
  case "$answer" in [nNнН]*) return 1 ;; *) return 0 ;; esac
}
random_hex() { od -An -N"$1" -tx1 /dev/urandom | tr -d ' \n'; }
port_busy() { (exec 3<>"/dev/tcp/127.0.0.1/$1") 2>/dev/null; }
env_value() { sed -n "s/^$1=//p" .env | tail -n 1 | sed "s/^'\(.*\)'\$/\1/"; }

# Everything runs inside a function: bash reads it whole, so `git pull` may safely replace this file.
main() {
local lang_number='' mode='' admin_email='' admin_password='' repeated='' bot_token='' bot_username=''
printf '\nSteamGuard Web\n\n1) Русский\n2) English\n'
ask lang_number "Language / Язык" "Language / Язык" 1
if [ "$lang_number" = 1 ]; then LANG_CHOICE=ru; fi
printf '\n'

# ---------- Docker ----------
if ! command -v docker >/dev/null 2>&1; then
  if [ "$(uname -s)" != Linux ]; then
    fail "сначала установите и запустите Docker Desktop: https://docs.docker.com/get-docker/ Затем запустите этот скрипт снова." \
         "install and start Docker Desktop first: https://docs.docker.com/get-docker/ Then run this script again."
  fi
  confirm "Docker не найден. Установить его официальным скриптом get.docker.com?" "Docker is not installed. Install it with the official get.docker.com script?" ||
    fail "без Docker установка невозможна" "Docker is required"
  command -v curl >/dev/null 2>&1 || fail "нужна программа curl. Установите её и запустите скрипт снова." "curl is required. Install it and run this script again."
  docker_script=$(mktemp)
  curl -fsSL https://get.docker.com -o "$docker_script"
  if [ "$(id -u)" = 0 ]; then sh "$docker_script"; else sudo sh "$docker_script"; fi
  rm -f "$docker_script"
fi
DOCKER=(docker)
if ! docker info >/dev/null 2>&1; then
  if [ "$(uname -s)" = Linux ] && [ "$(id -u)" != 0 ] && command -v sudo >/dev/null 2>&1 && sudo docker info >/dev/null 2>&1; then
    DOCKER=(sudo docker)
  else
    fail "Docker установлен, но не запущен. Запустите его и попробуйте снова." "Docker is installed but not running. Start it and try again."
  fi
fi
"${DOCKER[@]}" compose version >/dev/null 2>&1 ||
  fail "нужен Docker Compose версии 2: https://docs.docker.com/compose/install/" "Docker Compose v2 is required: https://docs.docker.com/compose/install/"

start_containers() {
  say "Собираю и запускаю. В первый раз это занимает несколько минут." "Building and starting. The first run takes a few minutes."
  if ! "${DOCKER[@]}" compose up -d --build --wait --wait-timeout 300; then
    "${DOCKER[@]}" compose ps || true
    fail "запуск не удался. Причина обычно видна здесь: ${DOCKER[*]} compose logs --tail=50 backend" \
         "startup failed. The reason is usually here: ${DOCKER[*]} compose logs --tail=50 backend"
  fi
}

# ---------- Already installed: update, never touch the secrets ----------
if [ -f .env ]; then
  say "SteamGuard Web уже настроен (найден файл .env). Настройки и аккаунты сохранятся." "SteamGuard Web is already set up (.env exists). Settings and accounts will be kept."
  confirm "Обновить и перезапустить?" "Update and restart?" || exit 0
  if command -v git >/dev/null 2>&1 && [ -d .git ]; then
    git pull --ff-only ||
      say "Новую версию скачать не удалось, запускаю текущую." "Could not download a new version, starting the current one."
  fi
  start_containers
  say "Готово: $(env_value APP_URL)" "Done: $(env_value APP_URL)"
  exit 0
fi

# A database without its .env cannot be decrypted, so never start a fresh setup on top of one.
project=${COMPOSE_PROJECT_NAME:-$(basename "$PWD" | tr '[:upper:]' '[:lower:]' | tr -cd 'a-z0-9_-')}
if "${DOCKER[@]}" volume ls -q | grep -qx "${project}_mysql_data"; then
  fail "найдена база прошлой установки (${project}_mysql_data), но файла .env к ней нет. Верните старый .env в эту папку: без него аккаунты не расшифровать." \
       "found a database from an earlier installation (${project}_mysql_data) without its .env file. Put the old .env back into this folder: accounts cannot be decrypted without it."
fi

# ---------- Where it runs ----------
say "Где будет открываться сайт?" "Where will the site be opened?"
say "1) Только на этом компьютере (проще всего)" "1) Only on this computer (easiest)"
say "2) В интернете, на своём домене. HTTPS настроится сам" "2) On the internet, on my own domain. HTTPS is set up automatically"
say "3) В интернете, а nginx или другой прокси у меня уже есть" "3) On the internet, and I already run nginx or another proxy"
while :; do
  ask mode "Номер" "Number" 1
  case "$mode" in 1 | 2 | 3) break ;; *) say "Введите 1, 2 или 3." "Enter 1, 2 or 3." ;; esac
done

site_port=3100
while port_busy "$site_port"; do site_port=$((site_port + 2)); done
api_port=$((site_port + 1))
while port_busy "$api_port"; do api_port=$((api_port + 1)); done

domain='' profiles='' force_https=true
if [ "$mode" = 1 ]; then
  app_url="http://localhost:$site_port"
  force_https=false
else
  while :; do
    ask domain "Домен, например steam.example.com" "Domain, for example steam.example.com"
    domain=$(printf '%s' "$domain" | tr '[:upper:]' '[:lower:]' | sed -E 's#^https?://##; s#/.*$##')
    if [[ $domain =~ ^([a-z0-9]([a-z0-9-]*[a-z0-9])?\.)+[a-z][a-z0-9-]*[a-z0-9]$ ]]; then break; fi
    say "Это не похоже на домен. Нужно имя вида steam.example.com, без https:// и без IP." "That does not look like a domain. Use a name like steam.example.com, not an IP address."
  done
  app_url="https://$domain"
  if [ "$mode" = 2 ]; then
    profiles=https
    for port in 80 443; do
      if port_busy "$port"; then
        fail "порт $port уже занят другой программой. Остановите её или выберите вариант 3." "port $port is used by another program. Stop it or choose option 3."
      fi
    done
    say "Домен должен указывать на этот сервер, а порты 80 и 443 должны быть открыты. Иначе HTTPS не заработает." \
        "The domain must point to this server, and ports 80 and 443 must be open. Otherwise HTTPS will not work."
  fi
fi

# ---------- Administrator ----------
printf '\n'
while :; do
  ask admin_email "Ваша почта, она же логин на сайте" "Your email, used to sign in to the site"
  if [[ $admin_email =~ ^[A-Za-z0-9._%+-]+@([A-Za-z0-9-]+\.)+[A-Za-z]{2,}$ ]]; then break; fi
  say "Проверьте адрес почты." "Check the email address."
done
generated=false
while :; do
  ask_hidden admin_password "Пароль для сайта, от 10 символов (не видно при вводе). Enter — придумать за вас" "Site password, at least 10 characters (hidden). Press Enter to generate one"
  if [ -z "$admin_password" ]; then
    admin_password=$(random_hex 10)
    generated=true
    break
  fi
  if [ "${#admin_password}" -lt 10 ]; then
    say "Слишком короткий: нужно хотя бы 10 символов." "Too short: use at least 10 characters."
  elif [[ $admin_password == *[\'\\]* ]]; then
    say "Символы ' и \\ использовать нельзя." "The characters ' and \\ are not allowed."
  else
    ask_hidden repeated "Повторите пароль" "Repeat the password"
    if [ "$repeated" = "$admin_password" ]; then break; fi
    say "Пароли не совпали." "The passwords do not match."
  fi
done

# ---------- Telegram ----------
printf '\n'
say "Telegram-бот присылает запросы и коды. Токен даёт @BotFather (команда /newbot)." "The Telegram bot sends requests and codes. Get a token from @BotFather (/newbot)."
while :; do
  ask bot_token "Токен бота. Enter — без бота, можно добавить позже" "Bot token. Press Enter to skip, you can add it later"
  if [ -z "$bot_token" ]; then break; fi
  if [[ ! $bot_token =~ ^[0-9]+:[A-Za-z0-9_-]{30,}$ ]]; then
    say "Токен выглядит как 123456789:ABC... Скопируйте его целиком." "A token looks like 123456789:ABC... Copy all of it."
    continue
  fi
  # The token goes through stdin, so it never shows up in the process list.
  reply=$(printf 'url = "https://api.telegram.org/bot%s/getMe"\n' "$bot_token" | curl -s --max-time 10 --config - 2>/dev/null || true)
  bot_username=$(printf '%s' "$reply" | sed -n 's/.*"username":"\([^"]*\)".*/\1/p')
  if [ -n "$bot_username" ]; then
    say "Бот найден: @$bot_username" "Bot found: @$bot_username"
    break
  fi
  case "$reply" in
    *'"ok":false'*) say "Telegram не принял этот токен." "Telegram rejected this token." ;;
    *)
      ask bot_username "Telegram сейчас недоступен. Введите имя бота без @" "Telegram is unreachable. Enter the bot username without @"
      break
      ;;
  esac
done

# ---------- Write .env ----------
env_tmp=$(umask 077 && mktemp .env.new.XXXXXX)
trap 'rm -f "$env_tmp"' EXIT
cat >"$env_tmp" <<ENV
# Created by install.sh. Keep a copy in a safe place: without ENCRYPTION_KEY the stored accounts cannot be decrypted.
NODE_ENV=production
APP_URL=$app_url
API_URL=$app_url/api
VITE_API_URL=
VITE_WS_URL=
FORCE_HTTPS=$force_https

JWT_SECRET=$(random_hex 32)
COOKIE_SECRET=$(random_hex 32)
ENCRYPTION_KEY=$(random_hex 32)
BOT_API_SECRET=$(random_hex 32)

DB_HOST=mysql
DB_PORT=3306
DB_NAME=steamguard
DB_USER=steamguard
DB_PASSWORD=$(random_hex 16)
DB_ROOT_PASSWORD=$(random_hex 16)

ADMIN_EMAIL=$admin_email
ADMIN_PASSWORD='$admin_password'

TELEGRAM_BOT_TOKEN=$bot_token
TELEGRAM_BOT_USERNAME=$bot_username

STEAM_POLL_INTERVAL_SEC=5
TURNSTILE_ENABLED=false
TURNSTILE_SITE_KEY=
TURNSTILE_SECRET_KEY=
VITE_TURNSTILE_SITE_KEY=

FRONTEND_PORT=$site_port
BACKEND_PORT=$api_port
COMPOSE_PROFILES=$profiles
DOMAIN=$domain
ENV
mv "$env_tmp" .env
trap - EXIT

# ---------- Start ----------
printf '\n'
start_containers
# A new site is open for registration by default; only its owner should have an account.
# shellcheck disable=SC2016 # the variables belong to the container
if ! echo "UPDATE global_settings SET registration_enabled = FALSE, registration_mode = 'disabled' WHERE id = 1;" |
  "${DOCKER[@]}" compose exec -T mysql sh -c 'MYSQL_PWD=$MYSQL_PASSWORD exec mysql -u$MYSQL_USER $MYSQL_DATABASE'; then
  say "ВНИМАНИЕ: регистрацию закрыть не удалось. Закройте её на сайте в разделе «Админ»." "WARNING: could not close registration. Close it on the site in Admin."
fi

printf '\n'
say "Готово!" "Done!"
if [ "$mode" = 3 ]; then
  say "Настройте прокси для https://$domain (пример — в readme_ru.md):" "Point your proxy for https://$domain here (example in README.md):"
  printf '  /api/telegram/bot/  -> 404\n  /api/ and /ws       -> http://127.0.0.1:%s\n  /                   -> http://127.0.0.1:%s\n' "$api_port" "$site_port"
fi
say "Сайт:   $app_url" "Site:     $app_url"
say "Логин:  $admin_email" "Login:    $admin_email"
if [ "$generated" = true ]; then
  say "Пароль: $admin_password  (запишите его)" "Password: $admin_password  (write it down)"
fi
say "Регистрация закрыта. Пригласить других можно в разделе «Админ»." "Registration is closed. You can invite others in Admin."
say "Сохраните копию файла .env в надёжном месте: без него аккаунты не восстановить." "Keep a copy of the .env file in a safe place: accounts cannot be restored without it."
say "Обновить позже: запустите этот скрипт ещё раз." "To update later, run this script again."
}

main "$@"
exit
