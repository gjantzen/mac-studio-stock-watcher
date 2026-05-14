/**
 * Mac Studio Refurb Watcher
 *
 * Polls Apple's refurbished Mac Studio page on a cron schedule.
 * If the page returns 200 (i.e. doesn't redirect away because of empty inventory),
 * sends a push notification via Pushover and arms a cooldown so we don't spam.
 *
 * When inventory disappears again, the cooldown is cleared so the next restock
 * triggers a fresh notification.
 */

export interface Env {
  // KV namespace for tracking notification state
  MAC_STUDIO_WATCHER_KV: KVNamespace;

  // Pushover credentials (set via `wrangler secret put`)
  // Get these from https://pushover.net after creating an account + application:
  //   PUSHOVER_USER_KEY  — your user key (shown on the Pushover dashboard)
  //   PUSHOVER_APP_TOKEN — your application's API token
  PUSHOVER_USER_KEY: string;
  PUSHOVER_APP_TOKEN: string;

  // Optional: tighten the match (e.g. require specific spec strings in the HTML)
  // Set as a comma-separated list via wrangler.toml vars, or leave unset.
  REQUIRED_KEYWORDS?: string;
}

const WATCH_URL = 'https://www.apple.com/shop/refurbished/mac/mac-studio';
const STATE_KEY = 'mac-studio-notified';
const COOLDOWN_SECONDS = 60 * 5; // 5min — prevents spam if page flaps in/out

export default {
  async scheduled(_event: ScheduledEvent, env: Env, ctx: ExecutionContext): Promise<void> {
    ctx.waitUntil(checkInventory(env));
  },

  // Manual trigger for testing: visit the Worker URL in a browser
  async fetch(_req: Request, env: Env): Promise<Response> {
    const result = await checkInventory(env);
    return new Response(JSON.stringify(result, null, 2), {
      headers: { 'content-type': 'application/json' },
    });
  },
};

interface CheckResult {
  checkedAt: string;
  inStock: boolean;
  finalUrl: string;
  status: number;
  matchedKeywords?: string[];
  notified: boolean;
  reason?: string;
}

async function checkInventory(env: Env): Promise<CheckResult> {
  const checkedAt = new Date().toISOString();

  // Follow redirects so we can inspect the final URL.
  // If Apple redirects us away from /mac-studio, there's no inventory.
  const res = await fetch(WATCH_URL, {
    headers: {
      // Pretend to be a real browser; some endpoints return different content to bots
      'user-agent':
        'Mozilla/5.0 (Macintosh; Intel Mac OS X 10_15_7) AppleWebKit/605.1.15 (KHTML, like Gecko) Version/17.0 Safari/605.1.15',
      accept: 'text/html,application/xhtml+xml,application/xml;q=0.9,image/webp,*/*;q=0.8',
      'accept-language': 'en-US,en;q=0.5',
    },
    cf: {
      // Don't let Cloudflare cache this — we want a fresh check every time.
      // cacheEverything: true is required for cacheTtl: 0 to override upstream
      // s-maxage on the 301 (Apple sends s-maxage=120 on the empty-inventory redirect).
      cacheTtl: 0,
      cacheEverything: true,
    },
  });

  const finalUrl = res.url;
  const urlIndicatesStock = finalUrl.includes('mac-studio');

  // Optional: also require specific spec keywords (e.g. "M2 Max", "64GB")
  let matchedKeywords: string[] = [];
  let keywordCheckPassed = true;

  if (urlIndicatesStock && env.REQUIRED_KEYWORDS) {
    const keywords = env.REQUIRED_KEYWORDS.split(',')
      .map((k) => k.trim())
      .filter(Boolean);
    if (keywords.length > 0) {
      const html = await res.text();
      matchedKeywords = keywords.filter((k) => html.toLowerCase().includes(k.toLowerCase()));
      keywordCheckPassed = matchedKeywords.length === keywords.length;
    }
  }

  const inStock = urlIndicatesStock && keywordCheckPassed;
  const alreadyNotified = await env.MAC_STUDIO_WATCHER_KV.get(STATE_KEY);

  console.log(JSON.stringify({
    checkedAt,
    finalUrl,
    status: res.status,
    redirected: res.redirected,
    cfCacheStatus: res.headers.get('cf-cache-status'),
    age: res.headers.get('age'),
    inStock,
    alreadyNotified: !!alreadyNotified,
  }));

  // Stock present, haven't notified yet → send push
  if (inStock && !alreadyNotified) {
    await sendPush(env, buildMessage(matchedKeywords));
    await env.MAC_STUDIO_WATCHER_KV.put(STATE_KEY, checkedAt, { expirationTtl: COOLDOWN_SECONDS });
    return {
      checkedAt,
      inStock: true,
      finalUrl,
      status: res.status,
      matchedKeywords: matchedKeywords.length > 0 ? matchedKeywords : undefined,
      notified: true,
    };
  }

  // Stock gone, clear the cooldown so the next restock re-triggers
  if (!inStock && alreadyNotified) {
    await env.MAC_STUDIO_WATCHER_KV.delete(STATE_KEY);
    return {
      checkedAt,
      inStock: false,
      finalUrl,
      status: res.status,
      notified: false,
      reason: 'inventory cleared — cooldown reset',
    };
  }

  return {
    checkedAt,
    inStock,
    finalUrl,
    status: res.status,
    matchedKeywords: matchedKeywords.length > 0 ? matchedKeywords : undefined,
    notified: false,
    reason: inStock ? 'already notified (in cooldown)' : 'no inventory',
  };
}

function buildMessage(matchedKeywords: string[]): string {
  if (matchedKeywords.length > 0) {
    return `Mac Studio in stock at Apple Refurb. Matched: ${matchedKeywords.join(', ')}`;
  }
  return 'Mac Studio is in stock at Apple Refurb. Go go go.';
}

async function sendPush(env: Env, message: string): Promise<void> {
  const form = new URLSearchParams({
    token: env.PUSHOVER_APP_TOKEN,
    user: env.PUSHOVER_USER_KEY,
    title: '🚨 Mac Studio Restock',
    message,
    url: WATCH_URL,
    url_title: 'Open Apple Refurb Store',
    priority: '1', // High priority: bypasses quiet hours, plays alert sound
    sound: 'persistent', // Loud, repeating sound on iOS
  });

  const res = await fetch('https://api.pushover.net/1/messages.json', {
    method: 'POST',
    headers: { 'Content-Type': 'application/x-www-form-urlencoded' },
    body: form.toString(),
  });

  if (!res.ok) {
    const errorText = await res.text();
    console.error('Pushover failed:', res.status, errorText);
    throw new Error(`Pushover responded ${res.status}: ${errorText}`);
  }
}
