export function nextRetry(attempts, delivery) {
  const backoff = Math.min(3600, 60 * 2 ** Math.min(attempts - 1, 6));
  const delay = Math.max(backoff, delivery.retryAfterSeconds || 0);
  return new Date(Date.now() + delay * 1000).toISOString();
}

export async function sendTelegram(env, text) {
  if (!env.TELEGRAM_BOT_TOKEN || !env.TELEGRAM_CHAT_ID) {
    return { ok: false, error: "telegram_not_configured" };
  }
  try {
    const response = await fetch(
      `https://api.telegram.org/bot${env.TELEGRAM_BOT_TOKEN}/sendMessage`,
      {
        method: "POST",
        headers: { "content-type": "application/json" },
        body: JSON.stringify({
          chat_id: env.TELEGRAM_CHAT_ID,
          text,
          disable_web_page_preview: true,
        }),
        signal: AbortSignal.timeout(10000),
      },
    );
    const body = await response.json().catch(() => null);
    if (response.ok && body?.ok === true) return { ok: true };
    const retryAfter = body?.parameters?.retry_after;
    return {
      ok: false,
      error: `telegram_error_${response.status}`,
      retryAfterSeconds:
        Number.isSafeInteger(retryAfter) && retryAfter > 0
          ? Math.min(retryAfter, 86400)
          : 0,
    };
  } catch {
    return { ok: false, error: "telegram_network_error" };
  }
}
