# Mac Studio Refurb Watcher

Cloudflare Worker that polls Apple's refurbished Mac Studio page every minute and sends a push notification to your phone the moment inventory appears.

## How it works

Apple's refurb store redirects `/shop/refurbished/mac/mac-studio` away to the parent `/mac` listing when there's no inventory. So:

- **In stock** → final URL contains `mac-studio` → push notification sent
- **Out of stock** → redirected away → no notification

After sending, a 6-hour cooldown prevents duplicates. If inventory disappears before the cooldown expires, the cooldown is cleared so the next restock triggers a fresh alert.

Optional: filter by spec keywords (e.g. `M2 Max,64GB`) to only get alerts for specific configurations.

## Setup

### 1. Set up Pushover (5 min)

1. Download the [Pushover iOS app](https://pushover.net/clients/ios) or [Android app](https://pushover.net/clients/android)
2. Create an account inside the app
3. After signing in to [pushover.net](https://pushover.net) on desktop, copy your **User Key** from the dashboard
4. Go to [pushover.net/apps/build](https://pushover.net/apps/build) and create a new application called "Mac Studio Watcher" (or whatever). Copy the resulting **API Token**

Pushover is $4.99 one-time per platform after a 30-day free trial. 10,000 messages/month free for sending.

### 2. Install dependencies

```bash
pnpm install   # or npm install
```

### 3. Log in to Cloudflare

```bash
npx wrangler login
```

### 4. Create the KV namespace

```bash
npx wrangler kv:namespace create WATCHER_KV
```

Copy the returned `id` into `wrangler.toml` (replace `REPLACE_WITH_KV_ID`).

### 5. Set Pushover secrets

```bash
npx wrangler secret put PUSHOVER_USER_KEY
# paste your user key

npx wrangler secret put PUSHOVER_APP_TOKEN
# paste your application's API token
```

### 6. (Optional) Add spec filters

Edit `wrangler.toml` and uncomment the `REQUIRED_KEYWORDS` line:

```toml
[vars]
REQUIRED_KEYWORDS = "M2 Max,64GB"
```

The Worker will only notify if **all** comma-separated keywords appear in the page HTML.

### 7. Deploy

```bash
pnpm deploy
```

## Testing

Visit your Worker URL in a browser to manually trigger a check:

```
https://mac-studio-watcher.<your-subdomain>.workers.dev
```

You'll get JSON back showing what was checked, whether stock was detected, and whether a notification was sent.

To force a test notification, you can temporarily change `WATCH_URL` to a URL you know will return 200 with `mac-studio` in it (or just edit `urlIndicatesStock` to `true` for a single deploy).

## Notification settings

The Worker sends with `priority: 1` (high) and `sound: 'persistent'` — this bypasses iOS quiet hours and plays a loud alert. If you'd prefer something gentler, change these in `src/index.ts`:

- `priority: '0'` — normal priority, respects Do Not Disturb
- `priority: '-1'` — quiet, no sound or vibration
- Other sounds: `pushover`, `bike`, `bugle`, `cashregister`, `classical`, `cosmic`, `falling`, `gamelan`, `incoming`, `intermission`, `magic`, `mechanical`, `pianobar`, `siren`, `spacealarm`, `tugboat`, `alien`, `climb`, `persistent`, `echo`, `updown`, `vibrate`, `none`

## Tail logs

```bash
pnpm tail
```

## Adjusting cadence

Default is every minute (`* * * * *`). To reduce frequency, edit `wrangler.toml`:

- `*/2 * * * *` — every 2 minutes
- `*/5 * * * *` — every 5 minutes

## Monitoring other models

Change `WATCH_URL` in `src/index.ts` and the substring check accordingly. The same redirect-based detection works for any Apple refurb category page.

Examples:

- `https://www.apple.com/shop/refurbished/mac/mac-mini` → check `mac-mini`
- `https://www.apple.com/shop/refurbished/mac/macbook-air` → check `macbook-air`

## Cost

- Cloudflare Workers: free tier covers this easily
- Cloudflare KV: free tier covers this easily
- Pushover: $4.99 one-time after the 30-day free trial
- **Total: ~$5 once, then free**
