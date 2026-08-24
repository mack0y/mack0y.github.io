# M&E Fresh Eggs — Landing Site

Farm-fresh eggs & Virginia Food Inc. favorites, delivered within Cordova, Cebu.

- **Live prices** pulled from Supabase (`price_settings`, 30s refresh)
- **Chat assistant** (English; understands Bisaya/Tagalog) → orders land in the owner's Telegram
- **Cordova-only delivery** — small charge, FREE on bulk

## Run locally
```bash
python3 -m http.server 8080          # static page
cd server && npm i && node chat-relay.js   # chat relay on :8125
```
Relay env vars (see `server/.env.example`): `ME_OR_KEY`, `ME_TG_TOKEN`, `ME_TG_CHAT`.
