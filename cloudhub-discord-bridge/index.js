// Cloudflare Worker: Discord reply bridge + ReAnime guard + AI check-in.
// Cron: every minute.
//
// Debug:
//   /?run=1&forward=0|1&key=DEBUG_KEY   -> poll Discord replies
//   /?guard=1&key=DEBUG_KEY             -> run the deterministic guard now
//   /?ai=1&key=DEBUG_KEY                -> run the AI check-in now

const DISCORD_API = "https://discord.com/api/v10";
const OPENHANDS_API = "https://app.all-hands.dev";
const MANAGER_ID = "1160c9e5b0fa4e7daa05e954ef7b72dd";
const INVESTIGATOR_ID = "8647e6c51a364025bda7f0a7e4777555";
const TARGETS = [
  {
    id: "f9a06c3c45114d6aba75da5168376877",
    title: "ReAnime Streaming Backend",
    lane: "streaming",
  },
  {
    id: "dcafec5183c1463ba19b12b78f43c51f",
    title: "ReAnime extraction and SvelteKit rebuild harness",
    lane: "extraction",
  },
];
const GUARD_INTERVAL_MS = 5 * 60 * 1000;
const AI_INTERVAL_MS = 15 * 60 * 1000;
const INVESTIGATOR_INTERVAL_MS = 45 * 60 * 1000;
const STUCK_MINUTES = 20;
const ALERT_COOLDOWN_MS = 30 * 60 * 1000;
const COMPLETION_WORDS = [
  "finished",
  "done",
  "completed",
  "all set",
  "shipped",
  "ready to launch",
  "production ready",
];
const GUILD_ID = "1556075201970831463";
const CHANNEL_DEFS = [
  { key: "manager", name: "🧠・manager", topic: "🧠 Manager reports and questions" },
  { key: "decisions", name: "📝・decisions", topic: "📝 Questions that need your approval · buttons" },
  { key: "checks", name: "🛡️・checks", topic: "🛡️ Pinned 5-minute guard card" },
  { key: "alerts", name: "🚨・alerts", topic: "🚨 Errors, finishes, urgent alerts" },
  { key: "deploys", name: "📦・deploys", topic: "📦 Vercel deployments and deploy-cap notes" },
  { key: "cost", name: "💰・cost", topic: "💰 Tokens, cost, Supabase quota" },
  { key: "tasks", name: "📋・tasks", topic: "📋 Task board queue" },
  { key: "github", name: "🐙・github", topic: "🐙 Commits, PRs, CI" },
  { key: "daily", name: "☀️・daily", topic: "☀️ Daily morning brief" },
  { key: "system", name: "🔧・system", topic: "🔧 Worker health, uptime, state snapshots" },
  { key: "audit", name: "🗂️・audit", topic: "🗂️ Commands and decisions log" },
  { key: "launch", name: "🚀・launch", topic: "🚀 Launch checklist and go/no-go" },
  { key: "tests", name: "🧪・tests", topic: "🧪 Smoke and visual test results" },
  { key: "investigator", name: "🛰️・investigator", topic: "🛰️ v1 vs v2 parity findings" },
];
const CHAT_CHOICES = [
  { name: "Streaming", value: "streaming" },
  { name: "Extraction", value: "extraction" },
];
const COMMANDS = [
  { name: "status", description: "Show CloudHub status", type: 1 },
  {
    name: "sleep",
    description: "Set sleep mode for the manager",
    type: 1,
    options: [
      {
        type: 3,
        name: "state",
        description: "true = asleep, false = awake",
        required: true,
        choices: [
          { name: "true", value: "true" },
          { name: "false", value: "false" },
        ],
      },
    ],
  },
  {
    name: "nudge",
    description: "Send a nudge to a chat",
    type: 1,
    options: [
      { type: 3, name: "chat", description: "Which chat", required: true, choices: CHAT_CHOICES },
      { type: 3, name: "message", description: "What to say", required: true },
    ],
  },
  {
    name: "pause",
    description: "Pause a chat's sandbox",
    type: 1,
    options: [{ type: 3, name: "chat", description: "Which chat", required: true, choices: CHAT_CHOICES }],
  },
  {
    name: "resume",
    description: "Resume a chat's sandbox",
    type: 1,
    options: [{ type: 3, name: "chat", description: "Which chat", required: true, choices: CHAT_CHOICES }],
  },
  {
    name: "ask",
    description: "Send a message to the manager",
    type: 1,
    options: [{ type: 3, name: "message", description: "What to say", required: true }],
  },
  { name: "quota", description: "Show quota and deploy links", type: 1 },
  { name: "deploy", description: "Show the latest Vercel deployment", type: 1 },
  { name: "cost", description: "Show token and cost usage", type: 1 },
  { name: "github", description: "Show GitHub and CI status", type: 1 },
  { name: "tasks", description: "Show the task board", type: 1 },
  {
    name: "task",
    description: "Add or update a task",
    type: 1,
    options: [
      {
        type: 3,
        name: "action",
        description: "add, start, or done",
        required: true,
        choices: [
          { name: "add", value: "add" },
          { name: "start", value: "start" },
          { name: "done", value: "done" },
        ],
      },
      {
        type: 3,
        name: "title",
        description: "Task title or id",
        required: true,
        max_length: 6000,
      },
      {
        type: 3,
        name: "priority",
        description: "P0, P1, or P2",
        required: false,
        choices: [
          { name: "P0", value: "P0" },
          { name: "P1", value: "P1" },
          { name: "P2", value: "P2" },
        ],
      },
      {
        type: 3,
        name: "lane",
        description: "streaming, extraction, or auto",
        required: false,
        choices: [
          { name: "Streaming", value: "streaming" },
          { name: "Extraction", value: "extraction" },
          { name: "Auto", value: "auto" },
        ],
      },
    ],
  },
  {
    name: "task-show",
    description: "Show the full task text",
    type: 1,
    options: [
      { type: 3, name: "id", description: "Task id or title", required: true },
    ],
  },
  {
    name: "answer",
    description: "Answer a manager escalation",
    type: 1,
    options: [
      {
        type: 3,
        name: "id",
        description: "Escalation ID",
        required: true,
        max_length: 16,
      },
      {
        type: 3,
        name: "text",
        description: "Your answer",
        required: true,
        max_length: 4000,
      },
    ],
  },
  { name: "launch", description: "Show the launch checklist", type: 1 },
  {
    name: "launch-item",
    description: "Add or update a launch checklist item",
    type: 1,
    options: [
      {
        type: 3,
        name: "action",
        description: "add, done, or undo",
        required: true,
        choices: [
          { name: "add", value: "add" },
          { name: "done", value: "done" },
          { name: "undo", value: "undo" },
        ],
      },
      { type: 3, name: "title", description: "Item id or label", required: true },
    ],
  },
  { name: "flags", description: "Show feature flags", type: 1 },
  {
    name: "flag",
    description: "Turn a feature flag on or off",
    type: 1,
    options: [
      {
        type: 3,
        name: "action",
        description: "on or off",
        required: true,
        choices: [
          { name: "on", value: "on" },
          { name: "off", value: "off" },
        ],
      },
      { type: 3, name: "name", description: "Flag name", required: true },
    ],
  },
];
const GUARD_COMPONENTS = [
  {
    type: 1,
    components: [
      { type: 2, style: 2, label: "📊 Status", custom_id: "status" },
      { type: 2, style: 1, label: "👉 Nudge Streaming", custom_id: "nudge:streaming" },
      { type: 2, style: 1, label: "👉 Nudge Extraction", custom_id: "nudge:extraction" },
      { type: 2, style: 2, label: "⏸️ Pause Streaming", custom_id: "pause:streaming" },
      { type: 2, style: 3, label: "▶️ Resume Extraction", custom_id: "resume:extraction" },
    ],
  },
];

function nowIso() {
  return new Date().toISOString();
}

const ET_TZ = "America/New_York";

function etParts(date = new Date()) {
  const fmt = new Intl.DateTimeFormat("en-US", {
    timeZone: ET_TZ,
    year: "numeric",
    month: "2-digit",
    day: "2-digit",
    hour: "2-digit",
    minute: "2-digit",
    hour12: false,
    timeZoneName: "short",
  });
  const parts = Object.fromEntries(
    fmt.formatToParts(date).map((p) => [p.type, p.value]),
  );
  let hour = Number(parts.hour);
  if (hour === 24) hour = 0;
  const hour12 = hour % 12 || 12;
  const ampm = hour < 12 ? "AM" : "PM";
  return {
    date: `${parts.year}-${parts.month}-${parts.day}`,
    time: `${hour12}:${parts.minute} ${ampm}`,
    label: parts.timeZoneName || "ET",
    hour,
    minute: Number(parts.minute),
  };
}

function etTime(date = new Date()) {
  const p = etParts(date);
  return `${p.time} ${p.label}`;
}

function etDate(date = new Date()) {
  return etParts(date).date;
}

function etHour(date = new Date()) {
  return etParts(date).hour;
}

function etDateTime(value) {
  const d = value ? new Date(value) : new Date();
  if (Number.isNaN(d.getTime())) return "unknown";
  const p = etParts(d);
  return `${p.date} ${p.time} ${p.label}`;
}

function parseTs(value) {
  if (!value) return null;
  const t = Date.parse(value);
  return Number.isNaN(t) ? null : t;
}

function ageText(ts) {
  if (!ts) return "unknown";
  const sec = Math.max(0, (Date.now() - ts) / 1000);
  return sec < 120 ? `${Math.round(sec)}s ago` : `${Math.round(sec / 60)}m ago`;
}

async function fetchWithRetry(url, options = {}, retries = 1) {
  const method = (options.method || "GET").toUpperCase();
  let res = await fetch(url, options);
  for (let i = 0; i < retries; i++) {
    const retryable =
      res.status === 429 || (method === "GET" && res.status >= 500);
    if (!retryable) break;
    let waitMs = 1000;
    const ra = res.headers.get("Retry-After") || res.headers.get("retry-after");
    if (ra) {
      const n = Number(ra);
      if (!Number.isNaN(n)) waitMs = Math.min(5000, Math.max(500, n * 1000));
    } else if (res.status === 429) {
      try {
        const data = await res.clone().json();
        if (data && data.retry_after) {
          waitMs = Math.min(5000, Math.max(500, Number(data.retry_after) * 1000));
        }
      } catch {}
    }
    await new Promise((r) => setTimeout(r, waitMs));
    res = await fetch(url, options);
  }
  return res;
}

function statusEmoji(status, sandbox) {
  if (status === "error" || status === "failed" || sandbox === "ERROR") return "🔴";
  if (sandbox === "PAUSED" || status === "paused") return "🟡";
  if (status === "running") return "🟢";
  if (status === "finished" || status === "idle" || status === null) return "⚪";
  return "⚫";
}

function deployEmoji(state) {
  const s = String(state || "").toUpperCase();
  if (s === "READY") return "✅";
  if (s === "ERROR") return "❌";
  if (s === "BUILDING" || s === "INITIALIZING") return "⏳";
  if (s === "QUEUED") return "🕒";
  if (s === "CANCELED") return "⚪";
  return "🚀";
}

function fmtTokens(n) {
  const v = Number(n || 0);
  if (v >= 1e9) return `${(v / 1e9).toFixed(2)}B`;
  if (v >= 1e6) return `${(v / 1e6).toFixed(1)}M`;
  if (v >= 1e3) return `${(v / 1e3).toFixed(1)}k`;
  return String(v);
}

function fmtBytes(n) {
  const v = Number(n || 0);
  if (v >= 1024 * 1024 * 1024) return `${(v / (1024 * 1024 * 1024)).toFixed(1)} GB`;
  if (v >= 1024 * 1024) return `${(v / (1024 * 1024)).toFixed(0)} MB`;
  if (v >= 1024) return `${(v / 1024).toFixed(0)} KB`;
  return `${v} B`;
}

function contextPct(info) {
  const u = (info && info.metrics && info.metrics.accumulated_token_usage) || {};
  if (!u.context_window) return null;
  return Math.round(((u.per_turn_token || 0) / u.context_window) * 100);
}

async function getVercelDeployCount(env) {
  if (!env.VERCEL_TOKEN) return null;
  const projectId = env.VERCEL_PROJECT_ID || "prj_uqV4Oe4Of47gG4vKKQVSnuM7S479";
  const start = new Date();
  start.setUTCHours(0, 0, 0, 0);
  const since = start.getTime();
  const res = await fetch(
    `https://api.vercel.com/v6/deployments?projectId=${projectId}&limit=100&since=${since}`,
    { headers: { Authorization: `Bearer ${env.VERCEL_TOKEN}` } },
  );
  if (!res.ok) return null;
  const data = await res.json();
  const deployments = (data.deployments || []).filter(
    (d) => new Date(d.createdAt).getTime() >= since,
  );
  return { count: deployments.length, limit: 100, latest: deployments[0] || null };
}

async function kvGet(env, key, fallback = null) {
  const value = await env.STATE.get(key, { type: "json" });
  return value === null || value === undefined ? fallback : value;
}

async function kvPut(env, key, value) {
  await env.STATE.put(key, JSON.stringify(value));
}

async function getTasks(env) {
  return (await kvGet(env, "tasks", [])) || [];
}

async function saveTasks(env, tasks) {
  await kvPut(env, "tasks", tasks);
}

async function addTask(
  env,
  title,
  { notify = true, source = "user", priority = "P1", lane = "auto" } = {},
) {
  const tasks = await getTasks(env);
  const task = {
    id: crypto.randomUUID().slice(0, 8),
    title: String(title).slice(0, 6000),
    status: "backlog",
    source,
    priority,
    lane,
    updated_at: nowIso(),
  };
  tasks.push(task);
  await saveTasks(env, tasks);
  if (notify) {
    const preview =
      task.title.length > 500 ? `${task.title.slice(0, 500)}…` : task.title;
    await sendManager(
      env,
      `📋 **New task added** \`${task.id}\`: ${preview}\nReview and assign it to the right chat when ready. Full text: GET /tasks (id ${task.id}).`,
    );
  }
  return task;
}

async function updateTask(env, needle, status) {
  const tasks = await getTasks(env);
  const task = tasks.find(
    (t) =>
      t.id === needle ||
      t.title.toLowerCase().includes(String(needle).toLowerCase()),
  );
  if (!task) return null;
  task.status = status;
  task.updated_at = nowIso();
  await saveTasks(env, tasks);
  return task;
}

async function formatTasks(env) {
  const tasks = await getTasks(env);
  if (!tasks.length) return "📋 **Task board** — empty.";
  const groups = {
    in_progress: "🟡 In progress",
    backlog: "⚪ Backlog",
    done: "✅ Done",
  };
  const lines = ["📋 **Task board**", ""];
  const rank = { P0: 0, P1: 1, P2: 2 };
  for (const key of ["in_progress", "backlog", "done"]) {
    const items = tasks
      .filter((t) => t.status === key)
      .sort((a, b) => (rank[a.priority] ?? 1) - (rank[b.priority] ?? 1));
    if (!items.length) continue;
    lines.push(`**${groups[key]}**`);
    for (const t of items.slice(0, 10)) {
      const who = t.source === "user" ? "👤 " : "";
      const pIcon =
        t.priority === "P0" ? "🔴" : t.priority === "P1" ? "🟡" : "⚪";
      const lIcon =
        t.lane === "streaming" ? "🎬" : t.lane === "extraction" ? "🧪" : "🤖";
      const preview =
        t.title.length > 160 ? `${t.title.slice(0, 160)}…` : t.title;
      lines.push(`↳ \`${t.id}\` ${pIcon} ${lIcon} ${who}${preview}`);
    }
    lines.push("");
  }
  return lines.join("\n").trim();
}

const DEFAULT_LAUNCH = [
  { id: "core-pages", label: "Core pages load", done: false },
  { id: "auth", label: "Auth/accounts", done: false },
  { id: "profiles", label: "Profiles + pfps", done: false },
  { id: "streaming", label: "Streaming (Anivexa)", done: false },
  { id: "comments", label: "Comments", done: false },
  { id: "lists", label: "Lists/watchlist + AniList import", done: false },
  { id: "history", label: "Watch history + episode progress", done: false },
  { id: "credits", label: "Credits/shards/XP/level/rank", done: false },
  { id: "leaderboard", label: "Leaderboard", done: false },
  { id: "admin", label: "Admin/mod panel", done: false },
  { id: "settings", label: "Settings wired", done: false },
  { id: "news", label: "News", done: false },
  { id: "community", label: "Community compose + votes", done: false },
  { id: "mobile", label: "Mobile 390/768/1440", done: false },
  { id: "quota", label: "Supabase quota under 70%", done: false },
  { id: "backup", label: "Backup + restore drill", done: false },
  { id: "flags", label: "Feature flags hide unfinished features", done: false },
];
const DEFAULT_FLAGS = {
  rebrand: false,
  data_migration: false,
  anilist_import: true,
  comments: true,
  community: true,
  news: true,
  admin_panel: true,
  optimization: false,
};

async function getLaunch(env) {
  let items = await kvGet(env, "launch_checklist", null);
  if (!items) {
    items = DEFAULT_LAUNCH;
    await kvPut(env, "launch_checklist", items);
  }
  return items;
}

async function saveLaunch(env, items) {
  await kvPut(env, "launch_checklist", items);
}

async function getFlags(env) {
  let flags = await kvGet(env, "feature_flags", null);
  if (!flags) {
    flags = DEFAULT_FLAGS;
    await kvPut(env, "feature_flags", flags);
  }
  return flags;
}

async function saveFlags(env, flags) {
  await kvPut(env, "feature_flags", flags);
}

async function formatLaunch(env) {
  const items = await getLaunch(env);
  const done = items.filter((i) => i.done).length;
  const lines = [
    `🚀 **Launch checklist** — ${done}/${items.length} done`,
    "",
  ];
  for (const i of items) {
    lines.push(`${i.done ? "✅" : "⬜"} ${i.label} \`${i.id}\``);
  }
  return lines.join("\n");
}

async function formatFlags(env) {
  const flags = await getFlags(env);
  const lines = ["🚩 **Feature flags**", ""];
  for (const [k, v] of Object.entries(flags)) {
    lines.push(`${v ? "🟢" : "🔴"} \`${k}\``);
  }
  return lines.join("\n");
}

async function oh(env, method, path, body) {
  const res = await fetchWithRetry(`${OPENHANDS_API}${path}`, {
    method,
    headers: {
      Authorization: `Bearer ${env.OPENHANDS_API_KEY}`,
      "Content-Type": "application/json",
      Accept: "application/json",
    },
    body: body === undefined ? undefined : JSON.stringify(body),
  });
  const text = await res.text();
  if (!res.ok) throw new Error(`OpenHands ${res.status}: ${text.slice(0, 300)}`);
  return text ? JSON.parse(text) : null;
}

async function discordGet(env, path) {
  const res = await fetchWithRetry(`${DISCORD_API}${path}`, {
    headers: { Authorization: `Bot ${env.DISCORD_BOT_TOKEN}` },
  });
  const text = await res.text();
  if (!res.ok) throw new Error(`Discord ${res.status}: ${text.slice(0, 300)}`);
  return text ? JSON.parse(text) : null;
}

async function sendDiscord(env, text, components = null, channelId = null) {
  if (env.DRY_RUN) {
    console.log("[DRY RUN] Discord:\n" + text);
    return true;
  }
  const payload = {
    content: text.slice(0, 1900),
    allowed_mentions: { parse: [] },
  };
  if (components) payload.components = components;

  // Prefer the bot: buttons on bot messages deliver interactions to this app.
  const targetChannel =
    channelId ||
    (await env.STATE.get("checks_channel_id")) ||
    (await env.STATE.get("guard_channel_id")) ||
    env.CHANNEL_ID;
  if (env.DISCORD_BOT_TOKEN && targetChannel) {
    const res = await fetchWithRetry(`${DISCORD_API}/channels/${targetChannel}/messages`, {
      method: "POST",
      headers: {
        Authorization: `Bot ${env.DISCORD_BOT_TOKEN}`,
        "Content-Type": "application/json",
      },
      body: JSON.stringify(payload),
    });
    if (res.ok) return true;
    console.log(`Discord bot message ${res.status}: ${(await res.text()).slice(0, 200)}`);
  }

  if (!env.DISCORD_MANAGER_WEBHOOK_URL) {
    console.log("No DISCORD_MANAGER_WEBHOOK_URL");
    return false;
  }
  // Fallback: text only. Buttons on a non-application webhook may not work.
  const res = await fetchWithRetry(env.DISCORD_MANAGER_WEBHOOK_URL, {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify({
      content: payload.content,
      allowed_mentions: payload.allowed_mentions,
    }),
  });
  if (!res.ok) {
    console.log(`Discord webhook ${res.status}: ${(await res.text()).slice(0, 200)}`);
    return false;
  }
  return true;
}

async function sendOrEditGuardCard(env, text, components = null) {
  if (env.DRY_RUN) {
    console.log("[DRY RUN] Guard card:\n" + text);
    return;
  }
  const channelId =
    (await env.STATE.get("checks_channel_id")) ||
    (await env.STATE.get("guard_channel_id")) ||
    env.CHANNEL_ID;
  const messageId = await env.STATE.get("guard_card_message_id");
  const payload = {
    content: text.slice(0, 1900),
    allowed_mentions: { parse: [] },
  };
  if (components) payload.components = components;

  if (messageId) {
    const res = await fetchWithRetry(
      `${DISCORD_API}/channels/${channelId}/messages/${messageId}`,
      {
        method: "PATCH",
        headers: {
          Authorization: `Bot ${env.DISCORD_BOT_TOKEN}`,
          "Content-Type": "application/json",
        },
        body: JSON.stringify(payload),
      },
    );
    if (res.ok) return;
    console.log(`guard card edit ${res.status}: ${(await res.text()).slice(0, 200)}`);
  }

  const res = await fetchWithRetry(`${DISCORD_API}/channels/${channelId}/messages`, {
    method: "POST",
    headers: {
      Authorization: `Bot ${env.DISCORD_BOT_TOKEN}`,
      "Content-Type": "application/json",
    },
    body: JSON.stringify(payload),
  });
  if (!res.ok) {
    console.log(`guard card create ${res.status}: ${(await res.text()).slice(0, 200)}`);
    return;
  }
  const msg = await res.json();
  await env.STATE.put("guard_card_message_id", msg.id);
  try {
    await fetchWithRetry(`${DISCORD_API}/channels/${channelId}/pins/${msg.id}`, {
      method: "PUT",
      headers: { Authorization: `Bot ${env.DISCORD_BOT_TOKEN}` },
    });
  } catch (e) {
    console.log("guard card pin failed:", e);
  }
}

async function sendAlertDiscord(env, text, components = null) {
  const alertChannel =
    (await env.STATE.get("alerts_channel_id")) ||
    (await env.STATE.get("alert_channel_id"));
  let prefix = "";
  if (
    text.startsWith("🚨") ||
    text.includes("Site down") ||
    text.includes("deploy cap")
  ) {
    const roleId = await env.STATE.get("alert_role_id");
    if (roleId) prefix = `<@&${roleId}> `;
  }
  return sendDiscord(env, prefix + text, components, alertChannel || undefined);
}

async function channelIdFor(env, key) {
  if (!key || key === "manager") return env.CHANNEL_ID;
  const map = {
    checks: "checks_channel_id",
    alerts: "alerts_channel_id",
    decisions: "decisions_channel_id",
    deploys: "deploys_channel_id",
    cost: "cost_channel_id",
    tasks: "tasks_channel_id",
    github: "github_channel_id",
    daily: "daily_channel_id",
    system: "system_channel_id",
    audit: "audit_channel_id",
    launch: "launch_channel_id",
    tests: "tests_channel_id",
    investigator: "investigator_channel_id",
  };
  const kvKey = map[key];
  if (!kvKey) return env.CHANNEL_ID;
  return (await env.STATE.get(kvKey)) || env.CHANNEL_ID;
}

async function sendToChannel(env, key, text, components = null) {
  const channelId = await channelIdFor(env, key);
  return sendDiscord(env, text, components, channelId);
}

async function sendLong(env, key, text) {
  const chunks = text.match(/[\s\S]{1,1800}/g) || [];
  for (const chunk of chunks) {
    await sendToChannel(env, key, chunk);
  }
  return chunks.length;
}

async function audit(env, text) {
  try {
    await sendToChannel(env, "audit", `🗂️ [${etTime()}] ${text}`);
  } catch (e) {
    console.log("audit failed:", e);
  }
}

async function sendConversation(env, id, text) {
  if (env.DRY_RUN) {
    console.log(`[DRY RUN] ${id}:\n` + text);
    return;
  }
  await oh(env, "POST", `/api/v1/app-conversations/${id}/send-message`, {
    role: "user",
    content: [{ type: "text", text }],
    run: true,
  });
}

async function ensureSandboxAwake(env, id) {
  try {
    const data = await oh(env, "GET", `/api/v1/app-conversations?ids=${id}`);
    const items = Array.isArray(data) ? data : data.items || [];
    const info = items[0] || {};
    if (String(info.sandbox_status || "").toUpperCase() === "PAUSED") {
      const sandboxId = info.sandbox_id || id;
      await oh(env, "POST", `/api/v1/sandboxes/${sandboxId}/resume`, {});
      await new Promise((r) => setTimeout(r, 2000));
    }
  } catch (e) {
    console.error("sandbox wake:", e);
  }
}

async function sendManager(env, text) {
  await sendConversation(env, MANAGER_ID, text);
}

async function managerIsRunning(env) {
  const data = await oh(env, "GET", `/api/v1/app-conversations?ids=${MANAGER_ID}`);
  const items = Array.isArray(data) ? data : data.items || [];
  const info = items[0] || {};
  return (
    info.execution_status === "running" &&
    String(info.sandbox_status || "").toUpperCase() !== "PAUSED"
  );
}

async function ensureManagerSandbox(env) {
  await ensureSandboxAwake(env, MANAGER_ID);
}

async function targetInfos(env) {
  const query = TARGETS.map((t) => `ids=${t.id}`).join("&");
  const data = await oh(env, "GET", `/api/v1/app-conversations?${query}`);
  const items = Array.isArray(data) ? data : data.items || [];
  return new Map(items.map((i) => [i.id, i]));
}

async function recentEvents(env, id, limit = 20) {
  const data = await oh(
    env,
    "GET",
    `/api/v1/conversation/${id}/events/search?limit=${limit}&sort_order=TIMESTAMP_DESC`,
  );
  return data.items || [];
}

function eventText(e) {
  if (!e || e.kind !== "MessageEvent") return "";
  const parts = [];
  for (const c of (e.llm_message || {}).content || []) {
    if (c && c.type === "text") parts.push(c.text || "");
  }
  return parts.join("\n").trim();
}

function latestAssistant(events) {
  return (
    events.find(
      (e) => e.kind === "MessageEvent" && e.source === "agent" && eventText(e),
    ) || null
  );
}

function hasUserAfter(events, ts) {
  if (!ts) return false;
  return events.some(
    (e) =>
      e.kind === "MessageEvent" &&
      e.source === "user" &&
      (parseTs(e.timestamp) || 0) > ts,
  );
}

async function pollReplies(env, channelId, lastKey, label) {
  if (!channelId) return;
  const lastId = await env.STATE.get(lastKey);
  const params = new URLSearchParams({ limit: "50" });
  if (lastId) params.set("after", lastId);
  const messages = await discordGet(
    env,
    `/channels/${channelId}/messages?${params.toString()}`,
  );
  if (!Array.isArray(messages) || messages.length === 0) return;
  const newest = messages[0];
  if (!lastId) {
    await env.STATE.put(lastKey, newest.id);
    return;
  }
  const toForward = messages
    .filter((m) => m.author && m.author.id === env.USER_ID && !m.author.bot)
    .sort((a, b) => String(a.timestamp).localeCompare(String(b.timestamp)));
  for (const m of toForward) {
    const ref =
      m.referenced_message && m.referenced_message.content
        ? `[${String(m.referenced_message.content).slice(0, 500)}]`
        : `[the ${label} channel]`;
    await sendManager(
      env,
      `User replied in #${label} to ${ref} saying: ${m.content}`,
    );
  }
  const newestUser = toForward.length ? toForward[toForward.length - 1] : null;
  await env.STATE.put(lastKey, newestUser ? newestUser.id : newest.id);
}

async function handleDiscordReplies(env) {
  if (!env.DISCORD_BOT_TOKEN || !env.USER_ID) return;
  await pollReplies(env, env.CHANNEL_ID, "last_message_id", "manager");
  const decisions = await env.STATE.get("decisions_channel_id");
  if (decisions) {
    await pollReplies(env, decisions, "last_decisions_message_id", "decisions");
  }
}

async function repliesDebug(env) {
  const managerId = env.CHANNEL_ID;
  const decisionsId = await env.STATE.get("decisions_channel_id");
  const lastManager = await env.STATE.get("last_message_id");
  const lastDecisions = await env.STATE.get("last_decisions_message_id");
  const managerMsgs =
    (await discordGet(env, `/channels/${managerId}/messages?limit=10`)) || [];
  const decisionsMsgs = decisionsId
    ? (await discordGet(env, `/channels/${decisionsId}/messages?limit=10`)) || []
    : [];
  const slim = (m) => ({
    id: m.id,
    author: m.author && m.author.username,
    author_id: m.author && m.author.id,
    bot: m.author && m.author.bot,
    content: String(m.content || "").slice(0, 240),
    timestamp: m.timestamp,
    referenced: String(
      (m.referenced_message && m.referenced_message.content) || "",
    ).slice(0, 120),
  });
  return Response.json({
    user_id: env.USER_ID,
    manager: {
      channel_id: managerId,
      last_message_id: lastManager,
      messages: managerMsgs.map(slim),
    },
    decisions: {
      channel_id: decisionsId,
      last_decisions_message_id: lastDecisions,
      messages: decisionsMsgs.map(slim),
    },
  });
}

async function runGuard(env, force = false) {
  if (!force) {
    const last = await env.STATE.get("last_guard_at");
    if (last && Date.now() - Date.parse(last) < GUARD_INTERVAL_MS) return;
  }
  const lock = await env.STATE.get("guard_lock");
  if (!force && lock && Date.now() - Date.parse(lock) < 2 * 60 * 1000) return;
  await env.STATE.put("guard_lock", nowIso());
  await env.STATE.put("last_guard_at", nowIso());

  const state = await kvGet(env, "guard_state", { targets: {} });
  state.targets = state.targets || {};
  const infos = await targetInfos(env);
  const managerLines = [];
  const alerts = [];

  for (const target of TARGETS) {
    const info = infos.get(target.id) || {};
    const status = info.execution_status ?? null;
    const sandbox = info.sandbox_status ?? "unknown";
    const events = await recentEvents(env, target.id);
    const latest = events[0] || null;
    const latestTs = latest ? parseTs(latest.timestamp) : null;
    const assistant = latestAssistant(events);
    const assistantId = assistant ? assistant.id : null;
    const assistantText = assistant ? eventText(assistant) : "";
    const prev = state.targets[target.id] || {};
    let prevFinished = prev.last_finished_event_id || null;
    const prevStatus = prev.last_status ?? null;
    const notes = [];

    if (
      prevFinished &&
      prev.last_finished_at &&
      hasUserAfter(events, parseTs(prev.last_finished_at))
    ) {
      prevFinished = null;
      prev.last_finished_event_id = null;
    }

    const doneWaiting = !!(
      assistantId &&
      assistantId === prevFinished &&
      (status === "finished" || status === "idle" || status === null)
    );

    const actionCounts = {};
    for (const ev of events.slice(0, 20)) {
      if (ev.kind !== "ActionEvent") continue;
      const a = ev.action || {};
      const sig = `${a.kind || "action"}:${a.command || a.tool_name || JSON.stringify(a).slice(0, 100)}`;
      actionCounts[sig] = (actionCounts[sig] || 0) + 1;
    }
    const loop = Object.entries(actionCounts).find(([, n]) => n >= 5);

    let reason = null;
    if (status === "error" || status === "failed") {
      reason = `execution_status=${status}`;
    } else if (sandbox === "PAUSED" && prevStatus === "RUNNING") {
      reason = "sandbox paused unexpectedly (was RUNNING)";
    } else if (
      status === "running" &&
      latestTs &&
      (Date.now() - latestTs) / 60000 > STUCK_MINUTES
    ) {
      reason = `running but no new events for ${Math.round(
        (Date.now() - latestTs) / 60000,
      )} minutes`;
    }

    if (!reason) {
      for (const ev of events.slice(0, 10)) {
        if (ev.kind === "AgentErrorEvent" || ev.kind === "ConversationErrorEvent") {
          if (ev.id !== prev.last_error_event_id) {
            reason = `new ${ev.kind} event`;
            prev.last_error_event_id = ev.id;
            break;
          }
        }
      }
    }

    if (!reason && loop) {
      reason = `possible loop: repeated action ${loop[0].slice(0, 80)} x${loop[1]}`;
    }

    if (
      status === "error" &&
      (!prev.last_auto_heal_at ||
        Date.now() - Date.parse(prev.last_auto_heal_at) > 30 * 60 * 1000)
    ) {
      try {
        await sendTarget(
          env,
          target.lane,
          "MANAGER: Your last run ended in error. Inspect the failure, fix it, and continue. Do not stop.",
        );
        prev.last_auto_heal_at = nowIso();
        notes.push("auto-heal nudge sent");
      } catch (e) {
        console.log("auto-heal failed:", e);
      }
    }

    if (assistantId && assistantId !== prevFinished) {
      const low = assistantText.toLowerCase();
      const phraseHit = COMPLETION_WORDS.some((w) => low.includes(w));
      const statusHit =
        (status === "finished" || status === "idle") &&
        (prevStatus === "running" ||
          prevStatus === "starting" ||
          prevStatus === null);
      if (phraseHit || statusHit) {
        alerts.push(
          `✅ **WATCHER FINISHED** — ${target.title}\n` +
            `🆔 \`${target.id}\`\n` +
            `📌 Status: ${status} · Sandbox: ${sandbox}\n` +
            `🕒 ${etTime()}\n` +
            `📝 Last message: ${assistantText.replace(/\n/g, " ").slice(0, 500)}\n` +
            `👉 Verify whether this is actually done; if yes, tell the user. If not, nudge the chat to continue.`,
        );
        notes.push("FINISHED signal");
        prev.last_finished_event_id = assistantId;
        prev.last_finished_at = nowIso();
        prevFinished = assistantId;
      }
    }

    if (reason) {
      const lastAlert = prev.last_alert_at ? Date.parse(prev.last_alert_at) : 0;
      if (!lastAlert || Date.now() - lastAlert > ALERT_COOLDOWN_MS) {
        alerts.push(
          `🚨 **WATCHER ALERT** — ${target.title}\n` +
            `🆔 \`${target.id}\`\n` +
            `📌 Status: ${status} · Sandbox: ${sandbox}\n` +
            `🕒 ${etTime()}\n` +
            `🧩 Reason: ${reason}\n` +
            `📝 Last event: ${(eventText(latest) || "").replace(/\n/g, " ").slice(0, 400)}\n` +
            `👉 Decide whether to nudge the chat, resume it, or escalate to the user.`,
        );
        notes.push(`ALERT: ${reason}`);
        prev.last_alert_at = nowIso();
      }
    }

    if (doneWaiting) notes.push("done — waiting for user");

    const icon = statusEmoji(status, sandbox);
    const shortTitle =
      target.lane === "streaming" ? "🎬 Streaming Backend" : "🧪 Extraction";

    if (doneWaiting) {
      managerLines.push(
        `${icon} **${shortTitle}** — still done, waiting for you. No action needed.`,
      );
    } else if (notes.includes("FINISHED signal")) {
      if (target.lane === "streaming") {
        managerLines.push(
          `✅ **${shortTitle}** completed the task. Can you check the report and tell me what to send it next?`,
        );
      } else {
        managerLines.push(
          `✅ **${shortTitle}** says it's done. I think we should verify the launch must-haves. What do you think?`,
        );
      }
    } else if (reason) {
      let suggestion = "I think we should inspect it before nudging.";
      const low = reason.toLowerCase();
      if (low.includes("error")) {
        suggestion = "I think we should pause and inspect it before nudging.";
      } else if (low.includes("paused")) {
        suggestion = "I think we should resume it or find out why it was paused.";
      } else if (low.includes("no new events")) {
        suggestion = "I think we should nudge it or inspect the last tool call.";
      } else if (low.includes("loop")) {
        suggestion = "I think we should stop the loop, ask it to report what it has, and move on.";
      }
      managerLines.push(
        `⚠️ **${shortTitle}** — ${reason}. ${suggestion} What do you want me to do?`,
      );
    } else {
      managerLines.push(
        `${icon} **${shortTitle}** — ${status}/${sandbox} · last event ${ageText(latestTs)}.`,
      );
    }

    prev.last_status = status;
    prev.last_event_id = latest ? latest.id : null;
    prev.last_checked_at = nowIso();
    state.targets[target.id] = prev;
  }

  await kvPut(env, "guard_state", state);

  const mdata = await oh(env, "GET", `/api/v1/app-conversations?ids=${MANAGER_ID}`);
  const mi = (Array.isArray(mdata) ? mdata : mdata.items || [])[0] || {};
  const contextRows = [{ label: "🧠 Manager", pct: contextPct(mi) }];
  for (const target of TARGETS) {
    const info = infos.get(target.id) || {};
    contextRows.push({
      label: target.lane === "streaming" ? "🎬 Streaming" : "🧪 Extraction",
      pct: contextPct(info),
    });
  }
  const contextLine = contextRows
    .map((r) => `${r.label} ${r.pct ?? "?"}%`)
    .join(" · ");
  const highContext = contextRows.filter((r) => r.pct != null && r.pct >= 70);
  if (highContext.length) {
    const today = new Date().toISOString().slice(0, 10);
    const last = await env.STATE.get("last_context_alert_date");
    if (last !== today) {
      alerts.push(
        `🧠 **Context warning** — ${highContext
          .map((r) => `${r.label} ${r.pct}%`)
          .join(", ")}. Consider compaction or a handoff.`,
      );
      await env.STATE.put("last_context_alert_date", today);
    }
  }

  const deployCount = await getVercelDeployCount(env);
  if (deployCount && deployCount.count >= 90) {
    const today = new Date().toISOString().slice(0, 10);
    const lastDeployAlert = await env.STATE.get("last_deploy_alert_date");
    if (lastDeployAlert !== today) {
      alerts.push(
        `🚀 **Vercel deploy cap** — ${deployCount.count}/100 deployments today. Batch changes; live verification may be throttled.`,
      );
      await env.STATE.put("last_deploy_alert_date", today);
    }
  }

  const checkText =
    `🛡️ **ReAnime Check** · ${etTime()}\n\n` +
    managerLines.join("\n\n") +
    (deployCount
      ? `\n\n📦 **Deploys today:** ${deployCount.count}/${deployCount.limit}${deployCount.count >= 90 ? " ⚠️" : ""}`
      : "") +
    `\n\n🧠 **Context:** ${contextLine}` +
    (alerts.length
      ? `\n📣 ${alerts.length} alert(s) sent to the manager.`
      : "\n✨ No alerts.");
  await sendOrEditGuardCard(env, checkText, GUARD_COMPONENTS);

  for (const alert of alerts) {
    await sendAlertDiscord(env, alert, GUARD_COMPONENTS);
    await sendManager(env, alert);
  }
  await env.STATE.delete("guard_lock");
}

function normalizeFinding(raw) {
  const f = raw && typeof raw === "object" ? raw : {};
  const page = String(f.page || "").slice(0, 200);
  const viewport = String(f.viewport || "").slice(0, 40);
  const state = String(f.state || "").slice(0, 80);
  const title = String(f.title || "").trim().slice(0, 300);
  const evidence = Array.isArray(f.evidence)
    ? f.evidence.map((x) => String(x).slice(0, 500)).slice(0, 10)
    : f.evidence
      ? [String(f.evidence).slice(0, 500)]
      : [];
  return {
    finding_key: String(f.finding_key || `${page}|${viewport}|${state}|${title}`).trim().slice(0, 300),
    run_id: String(f.run_id || "").slice(0, 80),
    page,
    viewport,
    state,
    theme: String(f.theme || "").slice(0, 40),
    severity: ["P0", "P1", "P2"].includes(f.severity) ? f.severity : "P2",
    lane: ["streaming", "extraction", "manager"].includes(f.lane) ? f.lane : "extraction",
    classification: String(f.classification || "unknown").slice(0, 40),
    title,
    expected_v1: String(f.expected_v1 || "").slice(0, 1200),
    actual_v2: String(f.actual_v2 || "").slice(0, 1200),
    evidence,
    repro: String(f.repro || "").slice(0, 1200),
    suggested_fix: String(f.suggested_fix || "").slice(0, 1200),
  };
}

function formatFinding(f) {
  return [
    `🔎 **${f.severity} · ${f.lane}** — ${f.title}`,
    `📄 ${f.page || "?"} · ${f.viewport || "?"} · ${f.state || "?"}${f.theme ? ` · ${f.theme}` : ""}`,
    `🧬 ${f.classification}${f.run_id ? ` · run ${f.run_id}` : ""}`,
    f.expected_v1 ? `✅ v1: ${f.expected_v1}` : "",
    f.actual_v2 ? `❌ v2: ${f.actual_v2}` : "",
    f.repro ? `🔁 ${f.repro}` : "",
    f.evidence?.length ? `📸 ${f.evidence.slice(0, 3).map((x) => `• ${x}`).join("\n")}` : "",
    f.suggested_fix ? `🛠️ ${f.suggested_fix}` : "",
    `🆔 ${f.finding_key}`,
  ]
    .filter(Boolean)
    .join("\n")
    .slice(0, 1800);
}

async function listFindings(env, status = "open", limit = 100) {
  const list = await env.STATE.list({ prefix: "finding:" });
  const out = [];
  for (const k of list.keys || []) {
    const f = await kvGet(env, k.name, null);
    if (f && (!status || f.status === status)) out.push(f);
  }
  out.sort((a, b) => String(b.created_at || "").localeCompare(String(a.created_at || "")));
  return out.slice(0, limit);
}

async function handleFindingsPost(request, env) {
  const body = await request.json();
  const arr = Array.isArray(body.findings) ? body.findings : [body];
  if (!arr.length) return Response.json({ ok: false, error: "no findings" }, { status: 400 });
  if (arr.length > 50) {
    return Response.json({ ok: false, error: "max 50 findings per batch" }, { status: 400 });
  }
  const stored = [];
  for (const raw of arr) {
    const f = normalizeFinding(raw);
    if (!f.finding_key || !f.title) continue;
    const key = `finding:${f.finding_key}`;
    const existing = await kvGet(env, key, null);
    if (existing) {
      existing.last_seen_at = nowIso();
      existing.count = (existing.count || 1) + 1;
      existing.severity = f.severity;
      existing.lane = f.lane;
      if (existing.status === "done") existing.status = "open";
      await kvPut(env, key, existing);
      stored.push(existing.finding_key);
    } else {
      const rec = { ...f, status: "open", created_at: nowIso(), last_seen_at: nowIso(), count: 1 };
      await kvPut(env, key, rec);
      stored.push(rec.finding_key);
      await sendToChannel(env, "investigator", formatFinding(rec));
    }
  }
  return Response.json({ ok: true, stored });
}

async function handleFindingsGet(env, status) {
  const findings = await listFindings(env, status || "open", 100);
  return Response.json({ ok: true, count: findings.length, findings });
}

async function handleFindingsAck(request, env) {
  const body = await request.json();
  const keys = Array.isArray(body.keys) ? body.keys : body.finding_key ? [body.finding_key] : [];
  const status = ["open", "ack", "done"].includes(body.status) ? body.status : "ack";
  let updated = 0;
  for (const key of keys) {
    const kvKey = `finding:${String(key).slice(0, 300)}`;
    const f = await kvGet(env, kvKey, null);
    if (!f) continue;
    f.status = status;
    f.updated_at = nowIso();
    if (body.task_id) f.task_id = String(body.task_id).slice(0, 80);
    await kvPut(env, kvKey, f);
    updated++;
  }
  return Response.json({ ok: true, updated });
}

async function maybeRunInvestigatorCheck(env, force = false) {
  if (!force) {
    const last = await env.STATE.get("last_investigator_check_at");
    if (last && Date.now() - Date.parse(last) < INVESTIGATOR_INTERVAL_MS) return;
  }
  try {
    const data = await oh(env, "GET", `/api/v1/app-conversations?ids=${INVESTIGATOR_ID}`);
    const info = (Array.isArray(data) ? data : data.items || [])[0] || {};
    const sandbox = String(info.sandbox_status || "").toUpperCase();
    if (sandbox === "PAUSED") {
      await ensureSandboxAwake(env, INVESTIGATOR_ID);
    } else if (info.execution_status === "running") {
      return;
    }
    await sendConversation(
      env,
      INVESTIGATOR_ID,
      "Investigator batch — compare v1 https://reanime.cz vs v2 https://ch.4kun.top.\n\n" +
        "Pages: /home, /, /search, /schedule, /community, /anime/:slug, /watch, /leaderboard, /settings, /profile, /notifications.\n" +
        "Viewports: 390, 768, 1440.\n" +
        "States: logged-out, logged-in, empty, populated, loading, error; dark and xmas.\n" +
        "Classify each finding: parity-bug, regression, intentional, improvement, unknown.\n" +
        "Write the report to investigation/reports/YYYY-MM-DD-HHMM.md.\n" +
        "POST structured findings to /findings with X-Investigator-Key (batch up to 50).\n" +
        "Read-only: no code changes, no v1 writes, test account only + cleanup, no Vercel.\n" +
        "If there are no new findings, say so.",
    );
    await env.STATE.put("last_investigator_check_at", nowIso());
  } catch (e) {
    console.error("investigator check:", e);
  }
}

async function maybeRunAiCheck(env, force = false) {
  if (!force) {
    const last = await env.STATE.get("last_ai_check_at");
    if (last && Date.now() - Date.parse(last) < AI_INTERVAL_MS) return;
  }
  if (await managerIsRunning(env)) return;
  await ensureManagerSandbox(env);
  const asleep = (await env.STATE.get("user_sleep")) === "1";
  const sleepLine = asleep
    ? " USER IS ASLEEP (explicit /sleep): keep both worker chats alive and working; only use silent /escalate for important help; no Discord unless a critical/test-ready milestone. Do not infer sleep from time."
    : " User is awake; normal reporting.";
  const base =
    "Scheduled AI check. FIRST read /workspace/project/STANDING_ORDER.md, /workspace/project/manager_state.json, /workspace/project/context_brief.md, and /workspace/project/OVERNIGHT_QUEUE.md. Then: (1) GET /tasks; pick the highest-priority backlog item (P0 > P1 > P2, user tasks first, respect lane); push the next item to extraction and mark it in_progress with POST /tasks {\"action\":\"start\",\"title\":\"<id>\"}; when extraction finishes, mark it done with {\"action\":\"done\",\"title\":\"<id>\"} and push the next — extraction must never idle overnight. Also GET /findings with X-Manager-Key; triage open findings: dedupe by finding_key, create tasks with source investigator/lane/priority, then POST /findings/ack. (2) inspect streaming and report only on streaming/test-ready; (3) you have unlimited co-overseer access: POST /escalate with silent:true for important help/questions while the user is asleep; continue reversible work while waiting; (4) hard-save the queue/specs to OVERNIGHT_QUEUE.md, manager_state.json, context_brief.md, STANDING_ORDER.md. Use 12-hour AM/PM ET. At 8:00 AM ET, send the daily brief to ☀️・daily: overnight progress, queue, blockers, and today's plan; do not skip. Do not create new conversations or sandboxes. Internal AI check: no Discord post unless a user-facing streaming report or real test milestone.";
  await sendManager(env, base + sleepLine);
  await env.STATE.put("last_ai_check_at", nowIso());
}

async function maybeUptimeCheck(env, force = false) {
  if (!force) {
    const last = await env.STATE.get("last_uptime_check_at");
    if (last && Date.now() - Date.parse(last) < 5 * 60 * 1000) return;
  }
  await env.STATE.put("last_uptime_check_at", nowIso());

  let ok = false;
  let status = 0;
  let err = null;
  try {
    let res = await fetch("https://ch.4kun.top", {
      method: "HEAD",
      redirect: "follow",
    });
    if (res.status === 405) {
      res = await fetch("https://ch.4kun.top", {
        method: "GET",
        redirect: "follow",
      });
    }
    status = res.status;
    ok = status < 500;
  } catch (e) {
    err = String(e);
  }

  const wasDown = (await env.STATE.get("site_down")) === "1";
  if (!ok) {
    if (!wasDown) {
      const text = `🚨 **Site down** — ch.4kun.top ${err ? `error: ${err}` : `returned ${status}`}.\n🕒 ${etTime()}`;
      await sendAlertDiscord(env, text, GUARD_COMPONENTS);
      await sendToChannel(env, "system", text, GUARD_COMPONENTS);
      await sendManager(env, text);
      await env.STATE.put("site_down", "1");
    }
  } else if (wasDown) {
    const text = `✅ **Site back up** — ch.4kun.top returned ${status}.\n🕒 ${etTime()}`;
    await sendAlertDiscord(env, text, GUARD_COMPONENTS);
    await sendToChannel(env, "system", text, GUARD_COMPONENTS);
    await sendManager(env, text);
    await env.STATE.put("site_down", "0");
  }
}

async function maybeUptimeRobotCheck(env, force = false) {
  if (!env.UTR_API_KEY) return;
  if (!force) {
    const last = await env.STATE.get("last_utr_check_at");
    if (last && Date.now() - Date.parse(last) < 5 * 60 * 1000) return;
  }
  await env.STATE.put("last_utr_check_at", nowIso());

  const body = new URLSearchParams({
    api_key: env.UTR_API_KEY,
    format: "json",
  });
  const res = await fetch("https://api.uptimerobot.com/v2/getMonitors", {
    method: "POST",
    headers: { "Content-Type": "application/x-www-form-urlencoded" },
    body: body.toString(),
  });
  if (!res.ok) return;
  const data = await res.json();
  if (data.stat !== "ok") return;

  const monitors = data.monitors || [];
  const prev = (await kvGet(env, "utr_status", {})) || {};
  const next = {};
  const alerts = [];
  for (const m of monitors) {
    const id = String(m.id);
    const status = Number(m.status);
    next[id] = status;
    const old = prev[id];
    if (old === undefined) continue;
    if ((status === 8 || status === 9) && old === 2) {
      alerts.push(
        `🚨 **UptimeRobot** — ${m.friendly_name} is **DOWN**\n🔗 ${m.url || ""}\n🕒 ${etTime()}`,
      );
    } else if (status === 2 && (old === 8 || old === 9)) {
      alerts.push(
        `✅ **UptimeRobot** — ${m.friendly_name} is back **UP**\n🔗 ${m.url || ""}\n🕒 ${etTime()}`,
      );
    }
  }
  await kvPut(env, "utr_status", next);
  for (const alert of alerts) {
    if (alert.startsWith("🚨")) {
      await sendAlertDiscord(env, alert, GUARD_COMPONENTS);
    } else {
      await sendToChannel(env, "alerts", alert, GUARD_COMPONENTS);
    }
    await sendToChannel(env, "system", alert, GUARD_COMPONENTS);
    await sendManager(env, alert);
  }
}

const SMOKE_URLS = [
  { name: "Home", url: "https://ch.4kun.top/" },
  { name: "Home page", url: "https://ch.4kun.top/home" },
  { name: "Leaderboard", url: "https://ch.4kun.top/leaderboard" },
  { name: "Health API", url: "https://ch.4kun.top/api/v1/health" },
];

async function maybeSmokeTest(env, force = false) {
  if (!force) {
    const last = await env.STATE.get("last_smoke_at");
    if (last && Date.now() - Date.parse(last) < 15 * 60 * 1000) return;
  }
  await env.STATE.put("last_smoke_at", nowIso());
  const lines = [`🧪 **Smoke test** · ${etTime()}`, ""];
  let failed = 0;
  for (const s of SMOKE_URLS) {
    try {
      const res = await fetchWithRetry(s.url, {
        headers: { "User-Agent": "cloudhub-smoke" },
      });
      const ok = res.status < 400;
      lines.push(`${ok ? "✅" : "❌"} ${s.name} — ${res.status}`);
      if (!ok) failed++;
    } catch (e) {
      lines.push(`❌ ${s.name} — ${String(e).slice(0, 120)}`);
      failed++;
    }
  }
  lines.push("", failed ? `🚨 ${failed} failure(s)` : "✨ All green");
  await sendToChannel(env, "tests", lines.join("\n"));
  if (failed) {
    await sendAlertDiscord(
      env,
      `🚨 **Smoke test failed** — ${failed} check(s) failed. See 🧪・tests.`,
      GUARD_COMPONENTS,
    );
    await sendManager(env, `🚨 Smoke test failed: ${failed} check(s). See 🧪・tests.`);
  }
}

async function maybeDailyDigest(env, force = false) {
  const now = new Date();
  if (!force && etHour(now) < 8) return;
  const today = etDate(now);
  const last = await env.STATE.get("last_digest_date");
  if (!force && last === today) return;

  const status = await formatStatus(env);
  const deploy = await getVercelDeployCount(env);
  const tasks = await getTasks(env);
  const counts = tasks.reduce((acc, t) => {
    acc[t.status] = (acc[t.status] || 0) + 1;
    return acc;
  }, {});
  const rank = (p) => (p === "P0" ? 0 : p === "P1" ? 1 : 2);
  const inProgress = tasks
    .filter((t) => t.status === "in_progress")
    .slice(0, 6)
    .map((t) => `• ${t.id} ${String(t.title || "").slice(0, 90)}`)
    .join("\n");
  const nextUp = tasks
    .filter((t) => t.status === "backlog")
    .sort((a, b) => rank(a.priority) - rank(b.priority))
    .slice(0, 6)
    .map((t) => `• ${t.id} ${t.priority || "P?"} ${String(t.title || "").slice(0, 90)}`)
    .join("\n");
  const openFindings = await listFindings(env, "open", 100);
  const topFindings = openFindings.slice(0, 5);
  const findingLines = topFindings
    .map((f) => `• ${f.severity} ${f.lane} — ${f.title} (${f.finding_key})`)
    .join("\n");
  const lines = [
    `☀️ **Good morning — CloudHub daily brief** · ${today}`,
    "",
    status,
    "",
    deploy
      ? `📦 **Deploys today:** ${deploy.count}/${deploy.limit}${deploy.count >= 90 ? " ⚠️" : ""}`
      : "📦 **Deploys:** Vercel token not configured.",
    `📋 **Tasks:** ${counts.backlog || 0} backlog · ${counts.in_progress || 0} in progress · ${counts.done || 0} done`,
    `🔎 **Findings:** ${openFindings.length} open`,
    inProgress ? `🔥 **In progress:**\n${inProgress}` : "",
    nextUp ? `⏭️ **Next up:**\n${nextUp}` : "",
  ].filter(Boolean);
  const first = await sendToChannel(env, "daily", lines.join("\n"));
  const github = await formatGithub(env).catch(() => "🐙 **GitHub** — unavailable");
  const quota = await formatQuota(env).catch(() => "💳 **Quota** — unavailable");
  const second = await sendToChannel(
    env,
    "daily",
    `${github}\n\n${quota}\n\n${findingLines ? `🔎 **Open findings (top ${topFindings.length}):**\n${findingLines}\n\n` : ""}📨 Detailed per-conversation error/fix/push report follows from the manager.`,
  );
  if (first && second) await env.STATE.put("last_digest_date", today);
}

function hexToBytes(hex) {
  const clean = String(hex || "").trim();
  if (!/^[0-9a-fA-F]+$/.test(clean) || clean.length % 2 !== 0) {
    throw new Error("Invalid hex");
  }
  const out = new Uint8Array(clean.length / 2);
  for (let i = 0; i < out.length; i++) {
    out[i] = parseInt(clean.slice(i * 2, i * 2 + 2), 16);
  }
  return out;
}

async function verifyDiscord(body, sig, ts, env) {
  try {
    const key = await crypto.subtle.importKey(
      "raw",
      hexToBytes(env.DISCORD_PUBLIC_KEY),
      { name: "NODE-ED25519", namedCurve: "NODE-ED25519" },
      false,
      ["verify"],
    );
    return await crypto.subtle.verify(
      "NODE-ED25519",
      key,
      hexToBytes(sig),
      new TextEncoder().encode(ts + body),
    );
  } catch (e) {
    console.log("signature verify error:", e);
    return false;
  }
}

function optionValue(interaction, name) {
  const opts = (interaction.data && interaction.data.options) || [];
  const found = opts.find((o) => o.name === name);
  return found ? found.value : null;
}

function targetFor(chat) {
  return TARGETS.find((t) => t.lane === chat) || null;
}

async function sendTarget(env, chat, text) {
  const target = targetFor(chat);
  if (!target) throw new Error(`Unknown chat: ${chat}`);
  await oh(env, "POST", `/api/v1/app-conversations/${target.id}/send-message`, {
    role: "user",
    content: [{ type: "text", text }],
    run: true,
  });
}

async function sandboxAction(env, chat, action) {
  const target = targetFor(chat);
  if (!target) throw new Error(`Unknown chat: ${chat}`);
  const data = await oh(env, "GET", `/api/v1/app-conversations?ids=${target.id}`);
  const info = (Array.isArray(data) ? data : data.items || [])[0] || {};
  if (!info.sandbox_id) throw new Error(`No sandbox for ${chat}`);
  await oh(env, "POST", `/api/v1/sandboxes/${info.sandbox_id}/${action}`, {});
}

async function patchOriginal(env, appId, token, text) {
  const res = await fetchWithRetry(
    `https://discord.com/api/v10/webhooks/${appId}/${token}/messages/@original`,
    {
      method: "PATCH",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ content: String(text).slice(0, 1900) }),
    },
  );
  if (!res.ok) {
    console.log(`patch original ${res.status}: ${(await res.text()).slice(0, 200)}`);
  }
}

async function formatStatus(env) {
  const infos = await targetInfos(env);
  const lines = [
    `📊 **CloudHub Status** · ${etTime()}`,
    "",
  ];
  for (const t of TARGETS) {
    const info = infos.get(t.id) || {};
    const events = await recentEvents(env, t.id, 5);
    const a = latestAssistant(events);
    const snippet = a
      ? eventText(a).replace(/\n/g, " ").slice(0, 120)
      : "no recent assistant message";
    const icon = statusEmoji(info.execution_status ?? null, info.sandbox_status ?? "unknown");
    const name = t.lane === "streaming" ? "🎬 **Streaming Backend**" : "🧪 **Extraction**";
    lines.push(
      `${icon} ${name}`,
      `↳ ${info.execution_status ?? "unknown"} · ${info.sandbox_status ?? "unknown"} · last event ${ageText(parseTs(events[0]?.timestamp))}`,
      `↳ ${snippet}`,
      "",
    );
  }
  const mdata = await oh(env, "GET", `/api/v1/app-conversations?ids=${MANAGER_ID}`);
  const mi = (Array.isArray(mdata) ? mdata : mdata.items || [])[0] || {};
  const mevents = await recentEvents(env, MANAGER_ID, 5);
  const ma = latestAssistant(mevents);
  const msnippet = ma
    ? eventText(ma).replace(/\n/g, " ").slice(0, 120)
    : "no recent manager message";
  const micon = statusEmoji(mi.execution_status ?? null, mi.sandbox_status ?? "unknown");
  lines.push(
    `${micon} **🧠 Manager**`,
    `↳ ${mi.execution_status ?? "unknown"} · last: ${msnippet}`,
    "",
  );
  try {
    const idata = await oh(env, "GET", `/api/v1/app-conversations?ids=${INVESTIGATOR_ID}`);
    const ii = (Array.isArray(idata) ? idata : idata.items || [])[0] || {};
    const ievents = await recentEvents(env, INVESTIGATOR_ID, 5);
    const ia = latestAssistant(ievents);
    const isnippet = ia
      ? eventText(ia).replace(/\n/g, " ").slice(0, 120)
      : "no recent investigator message";
    const iicon = statusEmoji(ii.execution_status ?? null, ii.sandbox_status ?? "unknown");
    const openFindings = await listFindings(env, "open", 100);
    lines.push(
      `${iicon} **🔎 Investigator**`,
      `↳ ${ii.execution_status ?? "unknown"} · ${ii.sandbox_status ?? "unknown"} · last event ${ageText(parseTs(ievents[0]?.timestamp))}`,
      `↳ ${isnippet}`,
      `↳ Open findings: ${openFindings.length}`,
      "",
    );
  } catch (e) {
    lines.push(`🔎 **Investigator** — unavailable (${String(e).slice(0, 80)})`, "");
  }
  const lastGuard = await env.STATE.get("last_guard_at");
  lines.push(
    `🛡️ **Guard** · last check ${lastGuard ? etTime(new Date(lastGuard)) : "unknown"}`,
  );
  return lines.join("\n");
}

async function formatDeploy(env) {
  if (!env.VERCEL_TOKEN) return "⚠️ **Vercel** — token not configured.";
  const projectId = env.VERCEL_PROJECT_ID || "prj_uqV4Oe4Of47gG4vKKQVSnuM7S479";
  const res = await fetch(
    `https://api.vercel.com/v6/deployments?projectId=${projectId}&limit=3`,
    { headers: { Authorization: `Bearer ${env.VERCEL_TOKEN}` } },
  );
  if (!res.ok) throw new Error(`Vercel ${res.status}`);
  const data = await res.json();
  const d = (data.deployments || [])[0];
  if (!d) return "🚀 **Vercel** — no deployments found.";
  const icon = deployEmoji(d.state);
  const url = d.url
    ? d.url.startsWith("http")
      ? d.url
      : `https://${d.url}`
    : "no url";
  return [
    `🚀 **Vercel** — ${icon} ${d.state}`,
    `🔗 ${url}`,
    `🕒 ${etDateTime(d.createdAt)}`,
  ].join("\n");
}

async function formatCost(env) {
  const ids = [MANAGER_ID, INVESTIGATOR_ID, ...TARGETS.map((t) => t.id)];
  const query = ids.map((id) => `ids=${id}`).join("&");
  const data = await oh(env, "GET", `/api/v1/app-conversations?${query}`);
  const items = Array.isArray(data) ? data : data.items || [];
  const rows = [
    { id: MANAGER_ID, title: "🧠 Manager" },
    { id: INVESTIGATOR_ID, title: "🔎 Investigator" },
    ...TARGETS.map((t) => ({
      id: t.id,
      title: t.lane === "streaming" ? "🎬 Streaming" : "🧪 Extraction",
    })),
  ];
  const lines = ["💰 **Tokens & Cost**", ""];
  let totalCost = 0;
  for (const row of rows) {
    const info = items.find((i) => i.id === row.id) || {};
    const m = info.metrics || {};
    const u = m.accumulated_token_usage || {};
    totalCost += Number(m.accumulated_cost || 0);
    const ctx = u.context_window
      ? ` · context ${fmtTokens(u.per_turn_token || 0)}/${fmtTokens(u.context_window)}`
      : "";
    lines.push(
      `**${row.title}** — ${fmtTokens(u.prompt_tokens || 0)} prompt · ${fmtTokens(u.completion_tokens || 0)} completion${ctx}`,
    );
  }
  lines.push("", `💵 Accumulated cost: $${totalCost.toFixed(2)}`);
  return lines.join("\n");
}

async function formatGithub(env) {
  const headers = {
    Accept: "application/vnd.github+json",
    "User-Agent": "cloudhub-worker",
  };
  if (env.GITHUB_TOKEN) headers.Authorization = `Bearer ${env.GITHUB_TOKEN}`;
  const base = "https://api.github.com/repos/officialjay4k/ReAnime";
  const [repoRes, commitsRes, pullsRes, runsRes] = await Promise.all([
    fetch(base, { headers }),
    fetch(`${base}/commits?per_page=1`, { headers }),
    fetch(`${base}/pulls?state=open&per_page=5`, { headers }),
    fetch(`${base}/actions/runs?per_page=3`, { headers }),
  ]);
  const repo = repoRes.ok ? await repoRes.json() : {};
  const commits = commitsRes.ok ? await commitsRes.json() : [];
  const pulls = pullsRes.ok ? await pullsRes.json() : [];
  const runsData = runsRes.ok ? await runsRes.json() : {};
  const runs = runsData.workflow_runs || [];
  const c = commits[0];
  const lines = [
    "🐙 **GitHub — officialjay4k/ReAnime**",
    `🌿 **${repo.default_branch || "main"}** · latest: ${
      c
        ? `${c.sha.slice(0, 7)} ${String(c.commit?.message || "").split("\n")[0].slice(0, 80)}`
        : "unknown"
    }`,
    `🔀 **Open PRs:** ${pulls.length}`,
  ];
  if (c && c.commit && c.commit.author && c.commit.author.date) {
    lines.push(`🕒 ${etDateTime(c.commit.author.date)}`);
  }
  if (runs[0]) {
    const r = runs[0];
    const icon =
      r.conclusion === "success"
        ? "✅"
        : r.conclusion === "failure"
          ? "❌"
          : r.status === "in_progress"
            ? "⏳"
            : "⚪";
    lines.push(`⚙️ **Latest CI:** ${icon} ${r.conclusion || r.status} · ${r.name || "workflow"}`);
  }
  lines.push(`🔗 ${repo.html_url || "https://github.com/officialjay4k/ReAnime"}`);
  return lines.join("\n");
}

async function formatQuota(env) {
  const lines = ["💳 **Quota & Deploy**", ""];
  if (env.SUPABASE_V2_PROJECT_REF) {
    lines.push(
      "🗄️ **Supabase v2**",
      `🔗 https://supabase.com/dashboard/project/${env.SUPABASE_V2_PROJECT_REF}/settings/billing/usage`,
      "",
    );
  } else {
    lines.push("⚠️ **Supabase v2** — project ref not configured.", "");
  }
  const audit = await kvGet(env, "supabase_audit", null);
  if (audit) {
    const dbPct = audit.db_bytes
      ? Math.round((audit.db_bytes / (500 * 1024 * 1024)) * 100)
      : null;
    const stPct = audit.storage_bytes
      ? Math.round((audit.storage_bytes / (1024 * 1024 * 1024)) * 100)
      : null;
    lines.push(
      `🗄️ **DB:** ${audit.db_pretty || fmtBytes(audit.db_bytes)} / 500 MB${dbPct != null ? ` (${dbPct}%)` : ""}${dbPct != null && dbPct >= 70 ? " ⚠️" : ""}`,
      `🖼️ **Storage:** ${audit.storage_pretty || fmtBytes(audit.storage_bytes)} / 1 GB${stPct != null ? ` (${stPct}%)` : ""}${stPct != null && stPct >= 70 ? " ⚠️" : ""}`,
      `🕒 Measured: ${etDateTime(audit.measured_at)}`,
      "",
    );
    if (audit.egress_gb != null || audit.mau != null) {
      lines.push(
        `📡 Egress: ${audit.egress_gb ?? "?"} GB · 👥 MAU: ${audit.mau ?? "?"}`,
        "",
      );
    }
  }
  const deployCount = await getVercelDeployCount(env);
  if (deployCount) {
    lines.push(
      `📦 **Deploys today:** ${deployCount.count}/${deployCount.limit}${deployCount.count >= 90 ? " ⚠️" : ""}`,
      "",
    );
  }
  try {
    lines.push(await formatDeploy(env));
  } catch (e) {
    lines.push(`❌ **Vercel** — ${e}`);
  }
  return lines.join("\n");
}

async function registerCommands(env) {
  const me = await discordGet(env, "/applications/@me");
  const appId = me.id;
  const res = await fetch(
    `https://discord.com/api/v10/applications/${appId}/guilds/${GUILD_ID}/commands`,
    {
      method: "PUT",
      headers: {
        Authorization: `Bot ${env.DISCORD_BOT_TOKEN}`,
        "Content-Type": "application/json",
      },
      body: JSON.stringify(COMMANDS),
    },
  );
  if (!res.ok) {
    throw new Error(`Register ${res.status}: ${(await res.text()).slice(0, 300)}`);
  }
  return Response.json({ ok: true, count: COMMANDS.length, appId, guildId: GUILD_ID });
}

async function handleInteraction(env, interaction) {
  const appId = interaction.application_id;
  const token = interaction.token;
  try {
    let content = "";
    const actor = interaction.member?.user?.username || "user";
    if (interaction.type === 2) {
      await audit(env, `Command \`/${interaction.data.name}\` by ${actor}`);
    } else if (interaction.type === 3) {
      await audit(env, `Button \`${interaction.data.custom_id}\` by ${actor}`);
    }
    if (interaction.type === 2) {
      const name = interaction.data.name;
      if (name === "status") {
        content = await formatStatus(env);
      } else if (name === "sleep") {
        const uid = interaction.member?.user?.id || interaction.user?.id;
        if (uid !== env.USER_ID) {
          content = "❌ Only the owner can set sleep mode.";
        } else {
          const state = optionValue(interaction, "state") === "true";
          await env.STATE.put("user_sleep", state ? "1" : "0");
          if (state) {
            await env.STATE.put("user_sleep_since", nowIso());
            await sendManager(
              env,
              "🌙 USER ASLEEP — sleep mode set via /sleep.\n" +
                "- Verify autonomous mode.\n" +
                "- Keep both worker chats alive and working unless there is truly nothing else to do.\n" +
                "- Keep pushing the next extraction task; do not let either chat idle.\n" +
                "- You can message the overseer anytime for important help/questions: POST /escalate with silent:true (unlimited; no Discord post). Continue reversible work while waiting.\n" +
                "- Do not wake the user for non-critical items. Only /notify for a critical or test-ready milestone.\n" +
                "- Update manager_state.json and context_brief.md with sleep_mode.",
            );
            content = "🌙 Sleep mode ON — manager notified.";
          } else {
            await env.STATE.delete("user_sleep_since");
            await sendManager(
              env,
              "☀️ USER AWAKE — sleep mode off. Normal reporting resumes. You can /notify streaming/test-ready milestones as usual.",
            );
            content = "☀️ Sleep mode OFF — manager notified.";
          }
        }
      } else if (name === "nudge") {
        const chat = optionValue(interaction, "chat");
        const message = optionValue(interaction, "message");
        await sendTarget(env, chat, `USER: ${message}`);
        content = `✅ Sent to **${chat}**: ${message}`;
      } else if (name === "pause" || name === "resume") {
        const chat = optionValue(interaction, "chat");
        await sandboxAction(env, chat, name);
        content = `${name === "pause" ? "⏸️ Paused" : "▶️ Resumed"} **${chat}**.`;
      } else if (name === "ask") {
        const message = optionValue(interaction, "message");
        await sendManager(env, `USER: ${message}`);
        content = `📨 Sent to the manager: ${message}`;
      } else if (name === "quota") {
        content = await formatQuota(env);
      } else if (name === "deploy") {
        content = await formatDeploy(env);
      } else if (name === "cost") {
        content = await formatCost(env);
      } else if (name === "github") {
        content = await formatGithub(env);
      } else if (name === "tasks") {
        const text = await formatTasks(env);
        if (text.length <= 1800) {
          content = text;
        } else {
          const n = await sendLong(env, "tasks", text);
          content = `📋 Task board posted in #tasks (${n} parts).`;
        }
      } else if (name === "task") {
        const action = optionValue(interaction, "action");
        const title = optionValue(interaction, "title");
        if (action === "add") {
          const task = await addTask(env, title, {
            notify: true,
            source: "user",
            priority: optionValue(interaction, "priority") || "P1",
            lane: optionValue(interaction, "lane") || "auto",
          });
          const preview =
            task.title.length > 180 ? `${task.title.slice(0, 180)}…` : task.title;
          content = `✅ Added \`${task.id}\` (${task.priority} · ${task.lane}): ${preview}\nUse /task-show id:${task.id} for the full text.`;
        } else if (action === "start" || action === "done") {
          const task = await updateTask(
            env,
            title,
            action === "start" ? "in_progress" : "done",
          );
          content = task
            ? `${action === "start" ? "🟡 Started" : "✅ Done"}: \`${task.id}\` ${task.title}`
            : `❌ Task not found: ${title}`;
        } else {
          content = "❓ Unknown task action.";
        }
      } else if (name === "task-show") {
        const needle = optionValue(interaction, "id");
        const tasks = await getTasks(env);
        const task = tasks.find(
          (t) =>
            t.id === needle ||
            t.title.toLowerCase().includes(String(needle).toLowerCase()),
        );
        if (!task) {
          content = `❌ Task not found: ${needle}`;
        } else {
          const text = `📋 **${task.id}** · ${task.status} · ${task.priority || "P1"} · ${task.lane || "auto"}\n\n${task.title}`;
          if (text.length <= 1800) {
            content = text;
          } else {
            const n = await sendLong(env, "tasks", text);
            content = `📋 Task \`${task.id}\` posted in #tasks (${n} parts).`;
          }
        }
      } else if (name === "answer") {
        const id = optionValue(interaction, "id");
        const text = optionValue(interaction, "text");
        const result = await answerEscalation(env, id, text, "user");
        content = result.ok
          ? `✅ Answered escalation \`${id}\`.`
          : `❌ ${result.error}`;
      } else if (name === "launch") {
        const text = await formatLaunch(env);
        if (text.length <= 1800) {
          content = text;
        } else {
          const n = await sendLong(env, "launch", text);
          content = `🚀 Launch checklist posted in #launch (${n} parts).`;
        }
      } else if (name === "launch-item") {
        const action = optionValue(interaction, "action");
        const title = optionValue(interaction, "title");
        const items = await getLaunch(env);
        if (action === "add") {
          const id = crypto.randomUUID().slice(0, 8);
          items.push({ id, label: title, done: false });
          await saveLaunch(env, items);
          content = `✅ Added launch item \`${id}\`: ${title}`;
        } else {
          const item = items.find(
            (i) =>
              i.id === title ||
              i.label.toLowerCase().includes(String(title).toLowerCase()),
          );
          if (!item) {
            content = `❌ Launch item not found: ${title}`;
          } else {
            item.done = action === "done";
            await saveLaunch(env, items);
            content = `${item.done ? "✅ Done" : "⬜ Reopened"}: ${item.label}`;
          }
        }
      } else if (name === "flags") {
        content = await formatFlags(env);
      } else if (name === "flag") {
        const action = optionValue(interaction, "action");
        const flagName = optionValue(interaction, "name");
        const flags = await getFlags(env);
        if (!(flagName in flags)) {
          content = `❌ Unknown flag: ${flagName}`;
        } else {
          flags[flagName] = action === "on";
          await saveFlags(env, flags);
          content = `${flags[flagName] ? "🟢 On" : "🔴 Off"}: \`${flagName}\``;
        }
      } else {
        content = "❓ Unknown command.";
      }
    } else if (interaction.type === 3) {
      const id = interaction.data.custom_id || "";
      if (id === "status") {
        content = await formatStatus(env);
      } else if (id.startsWith("nudge:")) {
        const chat = id.split(":")[1];
        await sendTarget(env, chat, "MANAGER: Continue with your current task and report status.");
        content = `✅ Nudged **${chat}**.`;
      } else if (id.startsWith("pause:")) {
        const chat = id.split(":")[1];
        await sandboxAction(env, chat, "pause");
        content = `⏸️ Paused **${chat}**.`;
      } else if (id.startsWith("resume:")) {
        const chat = id.split(":")[1];
        await sandboxAction(env, chat, "resume");
        content = `▶️ Resumed **${chat}**.`;
      } else if (id.startsWith("q:")) {
        const [, qid, choice] = id.split(":");
        const q = await kvGet(env, `question:${qid}`, null);
        const label =
          choice === "approve"
            ? "Approve"
            : choice === "deny"
              ? "Deny"
              : "Ask later";
        await sendManager(env, `🗳️ User pressed **${label}** on: ${q?.text || qid}`);
        content = `✅ Recorded: ${label}.`;
      } else {
        content = "❓ Unknown button.";
      }
    }
    await patchOriginal(env, appId, token, content);
  } catch (e) {
    await patchOriginal(env, appId, token, `❌ **Error** — ${String(e).slice(0, 500)}`);
  }
}

async function handleDiscordInteraction(request, env, ctx) {
  const body = await request.text();
  const sig = request.headers.get("X-Signature-Ed25519");
  const ts = request.headers.get("X-Signature-Timestamp");
  if (!sig || !ts || !(await verifyDiscord(body, sig, ts, env))) {
    return new Response("invalid request signature", { status: 401 });
  }
  let interaction;
  try {
    interaction = JSON.parse(body);
  } catch {
    return new Response("bad request", { status: 400 });
  }
  if (interaction.type === 1) return Response.json({ type: 1 });
  if (interaction.type === 2 || interaction.type === 3) {
    ctx.waitUntil(handleInteraction(env, interaction));
    return Response.json({ type: 5 });
  }
  return Response.json({ type: 4, data: { content: "Unsupported interaction." } });
}

async function setupApplication(env) {
  const res = await fetch(`${DISCORD_API}/applications/@me`, {
    method: "PATCH",
    headers: {
      Authorization: `Bot ${env.DISCORD_BOT_TOKEN}`,
      "Content-Type": "application/json",
    },
    body: JSON.stringify({
      interactions_endpoint_url:
        "https://cloudhub-discord-bridge.itzjay4kyt.workers.dev/discord",
    }),
  });
  if (!res.ok) {
    throw new Error(`Setup ${res.status}: ${(await res.text()).slice(0, 300)}`);
  }
  return Response.json({ ok: true, application: await res.json() });
}

async function listAllChannels(env) {
  const res = await fetch(`${DISCORD_API}/guilds/${GUILD_ID}/channels`, {
    headers: { Authorization: `Bot ${env.DISCORD_BOT_TOKEN}` },
  });
  if (!res.ok) {
    throw new Error(`Channels ${res.status}: ${(await res.text()).slice(0, 300)}`);
  }
  return await res.json();
}

async function listGuildChannels(env) {
  const channels = await listAllChannels(env);
  return channels
    .filter((c) => c.type === 0)
    .map((c) => ({ id: c.id, name: c.name, position: c.position }))
    .sort((a, b) => a.position - b.position);
}

async function ensureCategory(env, name) {
  const channels = await listAllChannels(env);
  const existing = channels.find((c) => c.type === 4 && c.name === name);
  if (existing) return existing;
  const res = await fetch(`${DISCORD_API}/guilds/${GUILD_ID}/channels`, {
    method: "POST",
    headers: {
      Authorization: `Bot ${env.DISCORD_BOT_TOKEN}`,
      "Content-Type": "application/json",
    },
    body: JSON.stringify({ name, type: 4 }),
  });
  if (!res.ok) {
    throw new Error(`Create category ${name} ${res.status}: ${(await res.text()).slice(0, 300)}`);
  }
  return await res.json();
}

async function ensureChannel(env, name, parentId = null) {
  const channels = await listAllChannels(env);
  const existing = channels.find((c) => c.type === 0 && c.name === name);
  if (existing) {
    if (parentId && existing.parent_id !== parentId) {
      return await renameChannel(env, existing.id, existing.name, existing.topic, parentId);
    }
    return existing;
  }
  const body = { name, type: 0 };
  if (parentId) body.parent_id = parentId;
  const res = await fetch(`${DISCORD_API}/guilds/${GUILD_ID}/channels`, {
    method: "POST",
    headers: {
      Authorization: `Bot ${env.DISCORD_BOT_TOKEN}`,
      "Content-Type": "application/json",
    },
    body: JSON.stringify(body),
  });
  if (!res.ok) {
    throw new Error(`Create ${name} ${res.status}: ${(await res.text()).slice(0, 300)}`);
  }
  return await res.json();
}

async function renameChannel(env, channelId, name, topic = null, parentId = null) {
  const body = { name };
  if (topic) body.topic = topic;
  if (parentId) body.parent_id = parentId;
  const res = await fetch(`${DISCORD_API}/channels/${channelId}`, {
    method: "PATCH",
    headers: {
      Authorization: `Bot ${env.DISCORD_BOT_TOKEN}`,
      "Content-Type": "application/json",
    },
    body: JSON.stringify(body),
  });
  if (!res.ok) {
    throw new Error(`Rename ${channelId} ${res.status}: ${(await res.text()).slice(0, 300)}`);
  }
  return await res.json();
}

async function setupChannels(env) {
  const category = await ensureCategory(env, "☁️ CloudHub");
  const manager = await renameChannel(
    env,
    env.CHANNEL_ID,
    "🧠・manager",
    "🧠 Manager reports and questions",
    category.id,
  );
  const guardId = await env.STATE.get("guard_channel_id");
  const checks = guardId
    ? await renameChannel(
        env,
        guardId,
        "🛡️・checks",
        "🛡️ Pinned 5-minute guard card",
        category.id,
      )
    : await ensureChannel(env, "🛡️・checks", category.id);
  const alertId = await env.STATE.get("alert_channel_id");
  const alerts = alertId
    ? await renameChannel(
        env,
        alertId,
        "🚨・alerts",
        "🚨 Errors, finishes, urgent alerts",
        category.id,
      )
    : await ensureChannel(env, "🚨・alerts", category.id);
  const created = { manager, checks, alerts };
  for (const def of CHANNEL_DEFS) {
    if (created[def.key]) continue;
    created[def.key] = await ensureChannel(env, def.name, category.id);
  }
  const kv = {
    manager: "manager_channel_id",
    checks: "checks_channel_id",
    alerts: "alerts_channel_id",
    decisions: "decisions_channel_id",
    deploys: "deploys_channel_id",
    cost: "cost_channel_id",
    tasks: "tasks_channel_id",
    github: "github_channel_id",
    daily: "daily_channel_id",
    system: "system_channel_id",
    audit: "audit_channel_id",
    launch: "launch_channel_id",
    tests: "tests_channel_id",
    investigator: "investigator_channel_id",
  };
  for (const [key, kvKey] of Object.entries(kv)) {
    const ch = created[key];
    if (ch) await env.STATE.put(kvKey, ch.id);
  }
  await env.STATE.put("guard_channel_id", created.checks.id);
  await env.STATE.put("alert_channel_id", created.alerts.id);

  const alertRole = await ensureAlertRole(env);
  const general = (await listAllChannels(env)).find(
    (c) => c.type === 0 && c.name === "general",
  );
  if (general) {
    await renameChannel(env, general.id, "💬・general", "💬 General chat");
  }

  return Response.json({
    ok: true,
    category: { id: category.id, name: category.name },
    alert_role: alertRole ? { id: alertRole.id, name: alertRole.name } : null,
    channels: Object.fromEntries(
      Object.entries(created).map(([k, v]) => [k, { id: v.id, name: v.name }]),
    ),
  });
}

async function ensureAlertRole(env) {
  try {
    const roles = await discordGet(env, `/guilds/${GUILD_ID}/roles`);
    let role = roles.find((r) => r.name === "🚨 CloudHub Alerts");
    if (!role) {
      const res = await fetch(`${DISCORD_API}/guilds/${GUILD_ID}/roles`, {
        method: "POST",
        headers: {
          Authorization: `Bot ${env.DISCORD_BOT_TOKEN}`,
          "Content-Type": "application/json",
        },
        body: JSON.stringify({
          name: "🚨 CloudHub Alerts",
          color: 0xe74c3c,
          mentionable: true,
        }),
      });
      if (!res.ok) {
        throw new Error(`Role ${res.status}: ${(await res.text()).slice(0, 300)}`);
      }
      role = await res.json();
    }
    await env.STATE.put("alert_role_id", role.id);
    try {
      await fetch(
        `${DISCORD_API}/guilds/${GUILD_ID}/members/${env.USER_ID}/roles/${role.id}`,
        {
          method: "PUT",
          headers: { Authorization: `Bot ${env.DISCORD_BOT_TOKEN}` },
        },
      );
    } catch (e) {
      console.log("alert role assign failed:", e);
    }
    return role;
  } catch (e) {
    console.log("ensureAlertRole failed:", e);
    return null;
  }
}

async function handleUptimeAlert(request, env) {
  const form = await request.formData();
  const monitor = String(form.get("monitorFriendlyName") || "monitor");
  const url = String(form.get("monitorURL") || "");
  const type = String(form.get("alertType") || "");
  const details = String(form.get("alertDetails") || "");
  const duration = String(form.get("alertDuration") || "");
  const up = type === "2";
  const text = up
    ? `✅ **UptimeRobot** — ${monitor} is back **UP**\n🔗 ${url}\n🕒 ${etTime()}`
    : `🚨 **UptimeRobot** — ${monitor} is **DOWN**\n🔗 ${url}\n🧩 ${details}\n⏱️ ${duration}\n🕒 ${etTime()}`;
  if (up) {
    await sendToChannel(env, "alerts", text, GUARD_COMPONENTS);
  } else {
    await sendAlertDiscord(env, text, GUARD_COMPONENTS);
  }
  await sendToChannel(env, "system", text, GUARD_COMPONENTS);
  if (!up) await sendManager(env, text);
  return new Response("ok");
}

async function getWatchdogWebhook(env) {
  const alertsId = await channelIdFor(env, "alerts");
  const res = await fetchWithRetry(
    `${DISCORD_API}/channels/${alertsId}/webhooks`,
    { headers: { Authorization: `Bot ${env.DISCORD_BOT_TOKEN}` } },
  );
  if (!res.ok) {
    throw new Error(`Webhooks ${res.status}: ${(await res.text()).slice(0, 300)}`);
  }
  const hooks = await res.json();
  let hook = hooks.find((h) => h.name === "CloudHub Watchdog");
  if (!hook) {
    const create = await fetchWithRetry(
      `${DISCORD_API}/channels/${alertsId}/webhooks`,
      {
        method: "POST",
        headers: {
          Authorization: `Bot ${env.DISCORD_BOT_TOKEN}`,
          "Content-Type": "application/json",
        },
        body: JSON.stringify({ name: "CloudHub Watchdog" }),
      },
    );
    if (!create.ok) {
      throw new Error(
        `Create webhook ${create.status}: ${(await create.text()).slice(0, 300)}`,
      );
    }
    hook = await create.json();
  }
  return Response.json({
    ok: true,
    url: hook.url,
    id: hook.id,
    channel_id: alertsId,
  });
}

async function addTestsChannel(env) {
  const categoryId = "1583863911806009425";
  const res = await fetchWithRetry(
    `${DISCORD_API}/guilds/${GUILD_ID}/channels`,
    {
      method: "POST",
      headers: {
        Authorization: `Bot ${env.DISCORD_BOT_TOKEN}`,
        "Content-Type": "application/json",
      },
      body: JSON.stringify({
        name: "🧪・tests",
        type: 0,
        parent_id: categoryId,
        topic: "🧪 Smoke and visual test results",
      }),
    },
  );
  if (!res.ok) {
    throw new Error(`Create tests ${res.status}: ${(await res.text()).slice(0, 300)}`);
  }
  const ch = await res.json();
  await env.STATE.put("tests_channel_id", ch.id);
  await env.STATE.put("launch_channel_id", "1583877435093688320");
  return Response.json({ ok: true, tests: { id: ch.id, name: ch.name } });
}

async function prettyChannels(env) {
  return setupChannels(env);
}

async function handleNotify(request, env) {
  const body = await request.json();
  const text = String(body.text || "").slice(0, 1800);
  if (!text) return new Response("text required", { status: 400 });
  const channel = String(body.channel || "manager");
  const buttons = body.buttons === true;
  let id = null;
  let components = null;
  if (buttons) {
    id = crypto.randomUUID().slice(0, 8);
    await kvPut(env, `question:${id}`, { text, created_at: nowIso() });
    components = [
      {
        type: 1,
        components: [
          { type: 2, style: 3, label: "✅ Approve", custom_id: `q:${id}:approve` },
          { type: 2, style: 4, label: "❌ Deny", custom_id: `q:${id}:deny` },
          { type: 2, style: 2, label: "⏳ Ask later", custom_id: `q:${id}:later` },
        ],
      },
    ];
  }
  await sendToChannel(env, channel, text, components);
  return Response.json({ ok: true, channel, question_id: id });
}

async function handleState(request, env) {
  if (request.method === "GET") {
    return Response.json({
      ok: true,
      manager_state: await kvGet(env, "manager_state", null),
      context_brief: await env.STATE.get("context_brief"),
    });
  }
  const body = await request.json();
  if (body.manager_state !== undefined) {
    await kvPut(env, "manager_state", body.manager_state);
  }
  if (body.context_brief !== undefined) {
    await env.STATE.put("context_brief", String(body.context_brief));
  }
  return Response.json({ ok: true });
}

async function createEscalation(request, env) {
  const body = await request.json();
  const question = String(body.question || "").trim();
  if (!question) {
    return new Response("question required", { status: 400 });
  }
  const urgency = ["blocked", "soon", "fyi"].includes(body.urgency)
    ? body.urgency
    : "soon";
  const context = String(body.context || "").slice(0, 4000);
  const silent = body.silent === true;

  const id = crypto.randomUUID().slice(0, 8);
  const esc = {
    id,
    question: question.slice(0, 4000),
    context,
    urgency,
    silent,
    status: "open",
    created_at: nowIso(),
    answer: null,
  };
  await kvPut(env, `escalation:${id}`, esc);

  if (!silent) {
    const text =
      `🛰️ **Manager escalation** \`${id}\` · ${urgency}\n` +
      `❓ **Question:** ${esc.question}\n` +
      (context ? `🧩 **Context:** ${context}\n` : "") +
      `👉 Answer with \`/answer id:${id} text:<...>\` or reply in #decisions.`;
    let prefix = "";
    if (urgency === "blocked") {
      const roleId = await env.STATE.get("alert_role_id");
      if (roleId) prefix = `<@&${roleId}> `;
    }
    await sendToChannel(env, "decisions", (prefix + text).slice(0, 1800));
  }
  return Response.json({ ok: true, id, silent, escalation: esc });
}

async function answerEscalation(env, id, answer, source = "overseer") {
  const cleanId = String(id || "").trim();
  const text = String(answer || "").trim();
  if (!cleanId || !text) {
    return { ok: false, error: "id and answer required" };
  }
  const key = `escalation:${cleanId}`;
  const esc = await kvGet(env, key, null);
  if (!esc) {
    return { ok: false, error: "escalation not found" };
  }
  if (esc.status === "answered") {
    return { ok: false, error: "already answered", escalation: esc };
  }
  esc.status = "answered";
  esc.answer = text.slice(0, 4000);
  esc.answered_at = nowIso();
  esc.answered_by = source;
  await kvPut(env, key, esc);

  await sendManager(
    env,
    `📨 **Overseer answer** to escalation \`${cleanId}\` (${source}):\n${esc.answer}\n\n❓ ${esc.question}`.slice(
      0,
      1800,
    ),
  );
  await sendToChannel(
    env,
    "decisions",
    `✅ **Escalation answered** \`${cleanId}\` by ${source}.\n${esc.answer.slice(0, 1500)}`,
  );
  return { ok: true, escalation: esc };
}

async function getEscalation(env, id) {
  if (id) {
    const esc = await kvGet(env, `escalation:${id}`, null);
    if (!esc) {
      return new Response("not found", { status: 404 });
    }
    return Response.json({ ok: true, escalation: esc });
  }
  const list = await env.STATE.list({ prefix: "escalation:" });
  const out = [];
  for (const k of list.keys || []) {
    const esc = await kvGet(env, k.name, null);
    if (esc && esc.status === "open") out.push(esc);
  }
  return Response.json({ ok: true, escalations: out });
}

async function handleSupabaseAudit(request, env) {
  const body = await request.json();
  const audit = {
    db_bytes: Number(body.db_bytes) || 0,
    db_pretty: String(body.db_pretty || ""),
    storage_bytes: Number(body.storage_bytes) || 0,
    storage_pretty: String(body.storage_pretty || ""),
    objects: Number(body.objects) || 0,
    egress_gb: body.egress_gb == null ? null : Number(body.egress_gb),
    mau: body.mau == null ? null : Number(body.mau),
    measured_at: nowIso(),
    source: String(body.source || "manager"),
  };
  await kvPut(env, "supabase_audit", audit);
  await sendToChannel(
    env,
    "cost",
    `🗄️ **Supabase audit** — DB ${audit.db_pretty || fmtBytes(audit.db_bytes)} · Storage ${audit.storage_pretty || fmtBytes(audit.storage_bytes)} · ${audit.objects} objects\n` +
      `📡 Egress: ${audit.egress_gb ?? "?"} GB · 👥 MAU: ${audit.mau ?? "?"}`,
  );
  return Response.json({ ok: true, audit });
}

async function handleTasks(request, env) {
  if (request.method === "GET") {
    return Response.json({ ok: true, tasks: await getTasks(env) });
  }
  const body = await request.json();
  const action = body.action;
  const title = body.title;
  if (action === "add") {
    if (!title) return new Response("title required", { status: 400 });
    const task = await addTask(env, title, {
      notify: body.notify !== false,
      source: "manager",
      priority: body.priority || "P1",
      lane: body.lane || "auto",
    });
    return Response.json({ ok: true, task, tasks: await getTasks(env) });
  }
  if (action === "start" || action === "done") {
    if (!title) return new Response("title required", { status: 400 });
    const task = await updateTask(
      env,
      title,
      action === "start" ? "in_progress" : "done",
    );
    if (!task) return new Response("task not found", { status: 404 });
    return Response.json({ ok: true, task, tasks: await getTasks(env) });
  }
  return new Response("unknown action", { status: 400 });
}

export default {
  async scheduled(_event, env, _ctx) {
    try {
      await env.STATE.put("last_heartbeat", nowIso());
    } catch (e) {
      console.error("heartbeat:", e);
    }
    try {
      await handleDiscordReplies(env);
    } catch (e) {
      console.error("discord replies:", e);
    }
    try {
      await runGuard(env);
    } catch (e) {
      console.error("guard:", e);
    }
    try {
      await maybeRunAiCheck(env);
    } catch (e) {
      console.error("ai check:", e);
    }
    try {
      await maybeRunInvestigatorCheck(env);
    } catch (e) {
      console.error("investigator check:", e);
    }
    try {
      await maybeUptimeCheck(env);
    } catch (e) {
      console.error("uptime:", e);
    }
    try {
      await maybeUptimeRobotCheck(env);
    } catch (e) {
      console.error("uptimerobot:", e);
    }
    try {
      await maybeSmokeTest(env);
    } catch (e) {
      console.error("smoke:", e);
    }
    try {
      await maybeDailyDigest(env);
    } catch (e) {
      console.error("digest:", e);
    }
  },

  async fetch(request, env, ctx) {
    const url = new URL(request.url);
    if (url.pathname === "/health") {
      const hb = await env.STATE.get("last_heartbeat");
      const age = hb ? (Date.now() - Date.parse(hb)) / 1000 : null;
      const ok = age !== null && age < 600;
      return Response.json(
        {
          ok,
          heartbeat: hb,
          heartbeat_et: hb ? etDateTime(hb) : null,
          age_seconds: age,
        },
        { status: ok ? 200 : 500 },
      );
    }
    if (url.pathname === "/time") {
      const p = etParts();
      return Response.json({
        tz: ET_TZ,
        time: etTime(),
        date: etDate(),
        hour12: p.hour % 12 || 12,
        ampm: p.hour < 12 ? "AM" : "PM",
      });
    }
    if (url.pathname === "/flags") {
      return Response.json(await getFlags(env));
    }
    if (url.pathname === "/discord" && request.method === "POST") {
      return handleDiscordInteraction(request, env, ctx);
    }
    if (url.pathname === "/register") {
      if (!env.DEBUG_KEY || url.searchParams.get("key") !== env.DEBUG_KEY) {
        return new Response("forbidden", { status: 403 });
      }
      try {
        return await registerCommands(env);
      } catch (e) {
        return new Response(String(e), { status: 500 });
      }
    }
    if (url.pathname === "/setup") {
      if (!env.DEBUG_KEY || url.searchParams.get("key") !== env.DEBUG_KEY) {
        return new Response("forbidden", { status: 403 });
      }
      try {
        return await setupApplication(env);
      } catch (e) {
        return new Response(String(e), { status: 500 });
      }
    }
    if (url.pathname === "/channels") {
      if (!env.DEBUG_KEY || url.searchParams.get("key") !== env.DEBUG_KEY) {
        return new Response("forbidden", { status: 403 });
      }
      try {
        return Response.json(await listGuildChannels(env));
      } catch (e) {
        return new Response(String(e), { status: 500 });
      }
    }
    if (url.pathname === "/replies-debug") {
      if (!env.DEBUG_KEY || url.searchParams.get("key") !== env.DEBUG_KEY) {
        return new Response("forbidden", { status: 403 });
      }
      try {
        return await repliesDebug(env);
      } catch (e) {
        return new Response(String(e), { status: 500 });
      }
    }

    if (url.pathname === "/setup-channels") {
      if (!env.DEBUG_KEY || url.searchParams.get("key") !== env.DEBUG_KEY) {
        return new Response("forbidden", { status: 403 });
      }
      try {
        return await setupChannels(env);
      } catch (e) {
        return new Response(String(e), { status: 500 });
      }
    }
    if (url.pathname === "/pretty-channels") {
      if (!env.DEBUG_KEY || url.searchParams.get("key") !== env.DEBUG_KEY) {
        return new Response("forbidden", { status: 403 });
      }
      try {
        return await prettyChannels(env);
      } catch (e) {
        return new Response(String(e), { status: 500 });
      }
    }

    if (url.pathname === "/watchdog-webhook") {
      if (!env.DEBUG_KEY || url.searchParams.get("key") !== env.DEBUG_KEY) {
        return new Response("forbidden", { status: 403 });
      }
      try {
        return await getWatchdogWebhook(env);
      } catch (e) {
        return new Response(String(e), { status: 500 });
      }
    }

    if (url.pathname === "/add-tests") {
      if (!env.DEBUG_KEY || url.searchParams.get("key") !== env.DEBUG_KEY) {
        return new Response("forbidden", { status: 403 });
      }
      try {
        return await addTestsChannel(env);
      } catch (e) {
        return new Response(String(e), { status: 500 });
      }
    }

    if (url.pathname === "/uptime-alert" && request.method === "POST") {
      if (
        !env.UPTIME_WEBHOOK_KEY ||
        url.searchParams.get("key") !== env.UPTIME_WEBHOOK_KEY
      ) {
        return new Response("forbidden", { status: 403 });
      }
      return handleUptimeAlert(request, env);
    }

    const workerKey =
      request.headers.get("X-Worker-Key") || url.searchParams.get("key");
    const isWorker = !!(env.WORKER_KEY && workerKey === env.WORKER_KEY);
    if (url.pathname === "/notify" && request.method === "POST") {
      if (!isWorker) return new Response("forbidden", { status: 403 });
      return handleNotify(request, env);
    }
    if (url.pathname === "/state") {
      if (!isWorker) return new Response("forbidden", { status: 403 });
      return handleState(request, env);
    }
    if (url.pathname === "/tasks") {
      if (!isWorker) return new Response("forbidden", { status: 403 });
      return handleTasks(request, env);
    }

    const managerKey =
      request.headers.get("X-Manager-Key") || url.searchParams.get("key");
    const isManager = !!(env.MANAGER_KEY && managerKey === env.MANAGER_KEY);
    if (url.pathname === "/escalate" && request.method === "POST") {
      if (!isManager) return new Response("forbidden", { status: 403 });
      return createEscalation(request, env);
    }
    if (url.pathname === "/escalate" && request.method === "GET") {
      if (!isManager) return new Response("forbidden", { status: 403 });
      return getEscalation(env, url.searchParams.get("id"));
    }
    if (url.pathname === "/escalate/answer" && request.method === "POST") {
      const overseerKey =
        request.headers.get("X-Overseer-Key") || url.searchParams.get("key");
      if (!env.OVERSEER_KEY || overseerKey !== env.OVERSEER_KEY) {
        return new Response("forbidden", { status: 403 });
      }
      const body = await request.json();
      const result = await answerEscalation(
        env,
        body.id,
        body.answer,
        body.source || "overseer",
      );
      return Response.json(result, { status: result.ok ? 200 : 400 });
    }
    if (url.pathname === "/supabase-audit" && request.method === "POST") {
      if (!isManager) return new Response("forbidden", { status: 403 });
      return handleSupabaseAudit(request, env);
    }
    const investigatorKey =
      request.headers.get("X-Investigator-Key") || url.searchParams.get("key");
    const isInvestigator = !!(
      env.INVESTIGATOR_KEY && investigatorKey === env.INVESTIGATOR_KEY
    );
    if (url.pathname === "/findings" && request.method === "POST") {
      if (!isInvestigator) return new Response("forbidden", { status: 403 });
      return handleFindingsPost(request, env);
    }
    if (url.pathname === "/findings" && request.method === "GET") {
      if (!isManager) return new Response("forbidden", { status: 403 });
      return handleFindingsGet(env, url.searchParams.get("status"));
    }
    if (url.pathname === "/findings/ack" && request.method === "POST") {
      if (!isManager) return new Response("forbidden", { status: 403 });
      return handleFindingsAck(request, env);
    }

    const debugAction =
      url.searchParams.get("run") === "1" ||
      url.searchParams.get("guard") === "1" ||
      url.searchParams.get("ai") === "1" ||
      url.searchParams.get("investigator") === "1" ||
      url.searchParams.get("quota") === "1" ||
      url.searchParams.get("deploy") === "1" ||
      url.searchParams.get("cost") === "1" ||
      url.searchParams.get("github") === "1" ||
      url.searchParams.get("tasks") === "1" ||
      url.searchParams.get("digest") === "1" ||
      url.searchParams.get("uptime") === "1" ||
      url.searchParams.get("utr") === "1" ||
      url.searchParams.get("smoke") === "1" ||
      url.searchParams.get("launch") === "1" ||
      url.searchParams.get("flags") === "1" ||
      url.searchParams.get("time") === "1";
    if (
      debugAction &&
      env.DEBUG_KEY &&
      url.searchParams.get("key") !== env.DEBUG_KEY
    ) {
      return new Response("forbidden", { status: 403 });
    }
    if (url.searchParams.get("run") === "1") {
      await handleDiscordReplies(env);
      return Response.json({ ok: true });
    }
    if (url.searchParams.get("guard") === "1") {
      await runGuard(env, true);
      return Response.json({ ok: true });
    }
    if (url.searchParams.get("ai") === "1") {
      await maybeRunAiCheck(env, true);
      return Response.json({ ok: true });
    }
    if (url.searchParams.get("investigator") === "1") {
      await maybeRunInvestigatorCheck(env, true);
      return Response.json({ ok: true });
    }
    if (url.searchParams.get("quota") === "1") {
      return new Response(await formatQuota(env));
    }
    if (url.searchParams.get("deploy") === "1") {
      return new Response(await formatDeploy(env));
    }
    if (url.searchParams.get("cost") === "1") {
      return new Response(await formatCost(env));
    }
    if (url.searchParams.get("github") === "1") {
      return new Response(await formatGithub(env));
    }
    if (url.searchParams.get("tasks") === "1") {
      return new Response(await formatTasks(env));
    }
    if (url.searchParams.get("digest") === "1") {
      await maybeDailyDigest(env, true);
      return Response.json({ ok: true });
    }
    if (url.searchParams.get("uptime") === "1") {
      await maybeUptimeCheck(env, true);
      return Response.json({ ok: true });
    }
    if (url.searchParams.get("utr") === "1") {
      await maybeUptimeRobotCheck(env, true);
      return Response.json({ ok: true });
    }
    if (url.searchParams.get("smoke") === "1") {
      await maybeSmokeTest(env, true);
      return Response.json({ ok: true });
    }
    if (url.searchParams.get("launch") === "1") {
      return new Response(await formatLaunch(env));
    }
    if (url.searchParams.get("flags") === "1") {
      return new Response(await formatFlags(env));
    }
    if (url.searchParams.get("time") === "1") {
      const p = etParts();
      return Response.json({
        tz: ET_TZ,
        time: etTime(),
        date: etDate(),
        hour12: p.hour % 12 || 12,
        ampm: p.hour < 12 ? "AM" : "PM",
      });
    }
    return new Response("cloudhub-discord-bridge ok");
  },
};
