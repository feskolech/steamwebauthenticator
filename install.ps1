# Step-by-step installer for Windows with Docker Desktop. Run it again later to update.
# Start: powershell -ExecutionPolicy Bypass -File install.ps1
$ErrorActionPreference = 'Stop'
Set-Location $PSScriptRoot
[Console]::OutputEncoding = [Text.Encoding]::UTF8

$script:Ru = $false
function T([string]$ruText, [string]$enText) { if ($script:Ru) { $ruText } else { $enText } }
function Say([string]$ruText, [string]$enText) { Write-Host (T $ruText $enText) }
function Fail([string]$ruText, [string]$enText) {
    Write-Host ''
    Write-Host (T "Ошибка: $ruText" "Error: $enText") -ForegroundColor Red
    exit 1
}
function Ask([string]$ruText, [string]$enText, [string]$default = '') {
    $prompt = T $ruText $enText
    if ($default) { $prompt += " [$default]" }
    $answer = Read-Host $prompt
    if ($answer) { $answer.Trim() } else { $default }
}
function Ask-Hidden([string]$ruText, [string]$enText) {
    $secure = Read-Host (T $ruText $enText) -AsSecureString
    [Net.NetworkCredential]::new('', $secure).Password
}
function Confirm-Yes([string]$ruText, [string]$enText) {
    (Ask "$ruText (Y/n)" "$enText (Y/n)") -notmatch '^[nNнН]'
}
function New-Hex([int]$bytes) {
    $buffer = New-Object byte[] $bytes
    $random = [Security.Cryptography.RandomNumberGenerator]::Create()
    $random.GetBytes($buffer)
    $random.Dispose()
    -join ($buffer | ForEach-Object { $_.ToString('x2') })
}
function Test-PortBusy([int]$port) {
    $client = New-Object Net.Sockets.TcpClient
    try { $client.Connect('127.0.0.1', $port); $true } catch { $false } finally { $client.Dispose() }
}
# Native programs write progress to stderr; Windows PowerShell must not treat that as a failure.
function Invoke-Quiet([scriptblock]$command) {
    $previous = $ErrorActionPreference
    $ErrorActionPreference = 'Continue'
    try { & $command 2>&1 | Out-Null; $LASTEXITCODE -eq 0 } catch { $false } finally { $ErrorActionPreference = $previous }
}
function Start-Containers {
    Say 'Собираю и запускаю. В первый раз это занимает несколько минут.' 'Building and starting. The first run takes a few minutes.'
    $ErrorActionPreference = 'Continue'
    docker compose up -d --build --wait --wait-timeout 300
    if ($LASTEXITCODE -ne 0) {
        docker compose ps
        Fail 'запуск не удался. Причина обычно видна здесь: docker compose logs --tail=50 backend' 'startup failed. The reason is usually here: docker compose logs --tail=50 backend'
    }
}

function Main {
    Write-Host "`nSteamGuard Web`n`n1) Русский`n2) English"
    $script:Ru = (Ask 'Language / Язык' 'Language / Язык' '1') -eq '1'
    Write-Host ''

    # ---------- Docker ----------
    if (-not (Get-Command docker -ErrorAction SilentlyContinue)) {
        Fail 'сначала установите Docker Desktop: https://docs.docker.com/desktop/setup/install/windows-install/ Запустите его и повторите.' `
            'install Docker Desktop first: https://docs.docker.com/desktop/setup/install/windows-install/ Start it and try again.'
    }
    if (-not (Invoke-Quiet { docker info })) {
        Fail 'Docker Desktop не запущен. Откройте его, дождитесь запуска и повторите.' 'Docker Desktop is not running. Open it, wait until it starts and try again.'
    }
    if (-not (Invoke-Quiet { docker compose version })) {
        Fail 'нужен Docker Compose версии 2. Обновите Docker Desktop.' 'Docker Compose v2 is required. Update Docker Desktop.'
    }

    # ---------- Already installed: update, never touch the secrets ----------
    if (Test-Path .env) {
        Say 'SteamGuard Web уже настроен (найден файл .env). Настройки и аккаунты сохранятся.' 'SteamGuard Web is already set up (.env exists). Settings and accounts will be kept.'
        if (-not (Confirm-Yes 'Обновить и перезапустить?' 'Update and restart?')) { return }
        if ((Get-Command git -ErrorAction SilentlyContinue) -and (Test-Path .git)) {
            if (-not (Invoke-Quiet { git pull --ff-only })) {
                Say 'Новую версию скачать не удалось, запускаю текущую.' 'Could not download a new version, starting the current one.'
            }
        }
        Start-Containers
        $url = (Get-Content .env | Where-Object { $_ -like 'APP_URL=*' } | Select-Object -Last 1) -replace '^APP_URL=', ''
        Say "Готово: $url" "Done: $url"
        return
    }

    # A database without its .env cannot be decrypted, so never start a fresh setup on top of one.
    $project = $env:COMPOSE_PROJECT_NAME
    if (-not $project) { $project = (Split-Path -Leaf $PSScriptRoot).ToLowerInvariant() -replace '[^a-z0-9_-]', '' }
    if (@(docker volume ls -q) -contains "${project}_mysql_data") {
        Fail "найдена база прошлой установки (${project}_mysql_data), но файла .env к ней нет. Верните старый .env в эту папку: без него аккаунты не расшифровать." `
            "found a database from an earlier installation (${project}_mysql_data) without its .env file. Put the old .env back into this folder: accounts cannot be decrypted without it."
    }

    # ---------- Where it runs ----------
    Say 'Где будет открываться сайт?' 'Where will the site be opened?'
    Say '1) Только на этом компьютере (проще всего)' '1) Only on this computer (easiest)'
    Say '2) В интернете, на своём домене. HTTPS настроится сам' '2) On the internet, on my own domain. HTTPS is set up automatically'
    Say '3) В интернете, а nginx или другой прокси у меня уже есть' '3) On the internet, and I already run nginx or another proxy'
    do {
        $mode = Ask 'Номер (1, 2 или 3)' 'Number (1, 2 or 3)' '1'
    } until ($mode -in '1', '2', '3')

    $sitePort = 3100
    while (Test-PortBusy $sitePort) { $sitePort += 2 }
    $apiPort = $sitePort + 1
    while (Test-PortBusy $apiPort) { $apiPort++ }

    $domain = ''
    $profiles = ''
    $forceHttps = 'true'
    if ($mode -eq '1') {
        $appUrl = "http://localhost:$sitePort"
        $forceHttps = 'false'
    }
    else {
        while ($true) {
            $domain = (Ask 'Домен, например steam.example.com' 'Domain, for example steam.example.com').ToLowerInvariant() -replace '^https?://', '' -replace '/.*$', ''
            if ($domain -match '^([a-z0-9]([a-z0-9-]*[a-z0-9])?\.)+[a-z][a-z0-9-]*[a-z0-9]$') { break }
            Say 'Это не похоже на домен. Нужно имя вида steam.example.com, без https:// и без IP.' 'That does not look like a domain. Use a name like steam.example.com, not an IP address.'
        }
        $appUrl = "https://$domain"
        if ($mode -eq '2') {
            $profiles = 'https'
            foreach ($port in 80, 443) {
                if (Test-PortBusy $port) {
                    Fail "порт $port уже занят другой программой. Остановите её или выберите вариант 3." "port $port is used by another program. Stop it or choose option 3."
                }
            }
            Say 'Домен должен указывать на этот компьютер, а порты 80 и 443 должны быть открыты. Иначе HTTPS не заработает.' 'The domain must point to this computer, and ports 80 and 443 must be open. Otherwise HTTPS will not work.'
        }
    }

    # ---------- Administrator ----------
    Write-Host ''
    while ($true) {
        $email = Ask 'Ваша почта, она же логин на сайте' 'Your email, used to sign in to the site'
        if ($email -match '^[A-Za-z0-9._%+-]+@([A-Za-z0-9-]+\.)+[A-Za-z]{2,}$') { break }
        Say 'Проверьте адрес почты.' 'Check the email address.'
    }
    $generated = $false
    while ($true) {
        $password = Ask-Hidden 'Пароль для сайта, от 10 символов (не видно при вводе). Enter - придумать за вас' 'Site password, at least 10 characters (hidden). Press Enter to generate one'
        if (-not $password) {
            $password = New-Hex 10
            $generated = $true
            break
        }
        if ($password.Length -lt 10) {
            Say 'Слишком короткий: нужно хотя бы 10 символов.' 'Too short: use at least 10 characters.'
        }
        elseif ($password -match "['\\]") {
            Say "Символы ' и \ использовать нельзя." "The characters ' and \ are not allowed."
        }
        elseif ((Ask-Hidden 'Повторите пароль' 'Repeat the password') -ceq $password) { break }
        else { Say 'Пароли не совпали.' 'The passwords do not match.' }
    }

    # ---------- Telegram ----------
    Write-Host ''
    Say 'Telegram-бот присылает запросы и коды. Токен даёт @BotFather (команда /newbot).' 'The Telegram bot sends requests and codes. Get a token from @BotFather (/newbot).'
    $botUsername = ''
    while ($true) {
        $botToken = Ask 'Токен бота. Enter - без бота, можно добавить позже' 'Bot token. Press Enter to skip, you can add it later'
        if (-not $botToken) { break }
        if ($botToken -notmatch '^[0-9]+:[A-Za-z0-9_-]{30,}$') {
            Say 'Токен выглядит как 123456789:ABC... Скопируйте его целиком.' 'A token looks like 123456789:ABC... Copy all of it.'
            continue
        }
        try {
            [Net.ServicePointManager]::SecurityProtocol = [Net.ServicePointManager]::SecurityProtocol -bor [Net.SecurityProtocolType]::Tls12
            $botUsername = (Invoke-RestMethod "https://api.telegram.org/bot$botToken/getMe" -TimeoutSec 10).result.username
            Say "Бот найден: @$botUsername" "Bot found: @$botUsername"
            break
        }
        catch {
            if ($_.Exception.Response) {
                Say 'Telegram не принял этот токен.' 'Telegram rejected this token.'
                continue
            }
            $botUsername = Ask 'Telegram сейчас недоступен. Введите имя бота без @' 'Telegram is unreachable. Enter the bot username without @'
            break
        }
    }

    # ---------- Write .env ----------
    $lines = @(
        '# Created by install.ps1. Keep a copy in a safe place: without ENCRYPTION_KEY the stored accounts cannot be decrypted.',
        'NODE_ENV=production',
        "APP_URL=$appUrl",
        "API_URL=$appUrl/api",
        'VITE_API_URL=',
        'VITE_WS_URL=',
        "FORCE_HTTPS=$forceHttps",
        '',
        "JWT_SECRET=$(New-Hex 32)",
        "COOKIE_SECRET=$(New-Hex 32)",
        "ENCRYPTION_KEY=$(New-Hex 32)",
        "BOT_API_SECRET=$(New-Hex 32)",
        '',
        'DB_HOST=mysql',
        'DB_PORT=3306',
        'DB_NAME=steamguard',
        'DB_USER=steamguard',
        "DB_PASSWORD=$(New-Hex 16)",
        "DB_ROOT_PASSWORD=$(New-Hex 16)",
        '',
        "ADMIN_EMAIL=$email",
        "ADMIN_PASSWORD='$password'",
        '',
        "TELEGRAM_BOT_TOKEN=$botToken",
        "TELEGRAM_BOT_USERNAME=$botUsername",
        '',
        'STEAM_POLL_INTERVAL_SEC=5',
        'TURNSTILE_ENABLED=false',
        'TURNSTILE_SITE_KEY=',
        'TURNSTILE_SECRET_KEY=',
        'VITE_TURNSTILE_SITE_KEY=',
        '',
        "FRONTEND_PORT=$sitePort",
        "BACKEND_PORT=$apiPort",
        "COMPOSE_PROFILES=$profiles",
        "DOMAIN=$domain",
        ''
    )
    # Without a byte order mark: Docker would read it as part of the first line.
    [IO.File]::WriteAllText((Join-Path $PSScriptRoot '.env'), ($lines -join "`n"), (New-Object Text.UTF8Encoding $false))

    # ---------- Start ----------
    Write-Host ''
    Start-Containers
    # A new site is open for registration by default; only its owner should have an account.
    $ErrorActionPreference = 'Continue'
    "UPDATE global_settings SET registration_enabled = FALSE, registration_mode = 'disabled' WHERE id = 1;" |
        docker compose exec -T mysql sh -c 'MYSQL_PWD=$MYSQL_PASSWORD exec mysql -u$MYSQL_USER $MYSQL_DATABASE'
    if ($LASTEXITCODE -ne 0) {
        Say 'ВНИМАНИЕ: регистрацию закрыть не удалось. Закройте её на сайте в разделе «Админ».' 'WARNING: could not close registration. Close it on the site in Admin.'
    }

    Write-Host ''
    Say 'Готово!' 'Done!'
    if ($mode -eq '3') {
        Say "Настройте прокси для https://$domain (пример - в readme_ru.md):" "Point your proxy for https://$domain here (example in README.md):"
        Write-Host "  /api/telegram/bot/  -> 404`n  /api/ and /ws       -> http://127.0.0.1:$apiPort`n  /                   -> http://127.0.0.1:$sitePort"
    }
    Say "Сайт:   $appUrl" "Site:     $appUrl"
    Say "Логин:  $email" "Login:    $email"
    if ($generated) { Say "Пароль: $password  (запишите его)" "Password: $password  (write it down)" }
    Say 'Регистрация закрыта. Пригласить других можно в разделе «Админ».' 'Registration is closed. You can invite others in Admin.'
    Say 'Сохраните копию файла .env в надёжном месте: без него аккаунты не восстановить.' 'Keep a copy of the .env file in a safe place: accounts cannot be restored without it.'
    Say 'Обновить позже: запустите этот скрипт ещё раз.' 'To update later, run this script again.'
}

Main
