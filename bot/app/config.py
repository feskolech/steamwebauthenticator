import os

BOT_TOKEN = os.getenv('TELEGRAM_BOT_TOKEN', '')
BOT_API_SECRET = os.getenv('BOT_API_SECRET', '')
BACKEND_URL = os.getenv('BACKEND_INTERNAL_URL', 'http://backend:3001')
BOT_ENABLED = bool(BOT_TOKEN) and not BOT_TOKEN.startswith('change_me')
