const MAIN_HEALTH =
  "https://cloudhub-discord-bridge.itzjay4kyt.workers.dev/health";

async function check(env) {
  try {
    const opts = { headers: { "User-Agent": "cloudhub-watchdog" } };
    const res = env.MAIN
      ? await env.MAIN.fetch(MAIN_HEALTH, opts)
      : await fetch(MAIN_HEALTH, opts);
    if (res.ok) return { ok: true, status: res.status };
    const body = (await res.text()).slice(0, 500);
    if (env.ALERT_WEBHOOK_URL) {
      await fetch(env.ALERT_WEBHOOK_URL, {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          content: `🚨 **Watchdog** — main Worker /health returned **${res.status}**\n\`\`\`${body}\`\`\``,
          allowed_mentions: { parse: [] },
        }),
      });
    }
    return { ok: false, status: res.status, body };
  } catch (e) {
    if (env.ALERT_WEBHOOK_URL) {
      await fetch(env.ALERT_WEBHOOK_URL, {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          content: `🚨 **Watchdog** — could not reach main Worker /health\n\`\`\`${String(e).slice(0, 500)}\`\`\``,
          allowed_mentions: { parse: [] },
        }),
      });
    }
    return { ok: false, error: String(e) };
  }
}

export default {
  async scheduled(_event, env, _ctx) {
    await check(env);
  },
  async fetch(_request, env) {
    return Response.json(await check(env));
  },
};
