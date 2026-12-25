import assert from "node:assert/strict";
import { mkdtemp, readFile, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { setImmediate as settle } from "node:timers/promises";
import { test } from "node:test";
import { fileURLToPath } from "node:url";
import { stripVTControlCharacters } from "node:util";
import { DefaultResourceLoader, initTheme, SettingsManager } from "@earendil-works/pi-coding-agent";

const cwd = fileURLToPath(new URL("../", import.meta.url));
const now = Date.parse("2026-01-01T00:00:00Z");
const fixture = {
  balance: "0",
  total_used: "0.1",
  token_pass: {
    granted: "5",
    remaining: "4.5",
    resets_at: "2026-01-31T00:00:00.000Z",
    window: {
      limit: "1",
      used: "0.25",
      started_at: "2026-01-01T00:00:00.000Z",
      resets_at: "2026-01-01T01:30:00.000Z",
    },
  },
};

async function setup(t, { provider = "vercel-ai-gateway", settings = {}, poll = false } = {}) {
  const agentDir = await mkdtemp(join(tmpdir(), "pi-tp-usage-"));
  const settingsPath = join(agentDir, "settings.json");
  const previousAgentDir = process.env.PI_CODING_AGENT_DIR;
  process.env.PI_CODING_AGENT_DIR = agentDir;
  t.after(async () => {
    if (previousAgentDir === undefined) delete process.env.PI_CODING_AGENT_DIR;
    else process.env.PI_CODING_AGENT_DIR = previousAgentDir;
    await rm(agentDir, { recursive: true, force: true });
  });
  await writeFile(settingsPath, JSON.stringify(settings));
  t.mock.timers.enable({ apis: poll ? ["Date", "setInterval"] : ["Date"], now });

  const loader = new DefaultResourceLoader({ cwd, agentDir, settingsManager: SettingsManager.inMemory(), additionalExtensionPaths: [cwd], noExtensions: true, noContextFiles: true });
  await loader.reload();
  const { errors, extensions: [extension] } = loader.getExtensions();
  assert.deepEqual(errors, []);
  assert.deepEqual([...extension.commands.keys()], ["usage"]);
  assert.equal(extension.handlers.has("before_provider_request"), false);
  const usage = extension.commands.get("usage");
  const requests = [];
  const authCalls = [];
  let auth = { source: "stored credential", auth: { apiKey: "fixture-token" } };
  let response = () => Response.json(fixture);
  t.mock.method(globalThis, "fetch", async (url, { headers }) => {
    assert.equal(url, "https://ai-gateway.vercel.sh/v1/credits");
    assert.equal(headers.authorization, `Bearer ${auth?.auth.apiKey}`);
    assert.equal(headers.accept, "application/json");
    requests.push(url);
    return response();
  });

  const notifications = [];
  let footer;
  const ctx = {
    mode: "tui",
    hasUI: true,
    model: { provider },
    modelRegistry: { getProviderAuth: async (id) => { authCalls.push(id); return auth; } },
    ui: {
      setStatus: (_key, value) => { footer = value === undefined ? undefined : stripVTControlCharacters(value); },
      notify: (message, level) => notifications.push({ message: stripVTControlCharacters(message), level }),
    },
  };
  const emit = async (name) => {
    for (const handler of extension.handlers.get(name) ?? []) await handler({}, ctx);
  };
  return {
    ctx, emit, requests, authCalls, notifications,
    footer: () => footer,
    setAuth: (value) => { auth = value; },
    setResponse: (makeResponse) => { response = makeResponse; },
    settings: async () => JSON.parse(await readFile(settingsPath, "utf8")),
    run: (args) => usage.handler(args, ctx),
    completions: usage.getArgumentCompletions,
  };
}

test("shows default footer on Vercel AI Gateway only, with manual usage available on any model", async (t) => {
  const h = await setup(t, { provider: "openai" });
  await h.emit("session_start");
  await h.emit("turn_end");
  assert.deepEqual(h.authCalls, []);
  assert.equal(h.footer(), undefined);

  await h.run("refresh");
  assert.deepEqual(h.authCalls, ["vercel-ai-gateway"]);
  assert.equal(h.footer(), undefined);
  assert.deepEqual(h.notifications.pop(), { message: "Usage 5h:75% left resets in 1h30m, Monthly:90% left resets in 30d", level: "info" });

  h.ctx.model = { provider: "vercel-ai-gateway" };
  await h.emit("model_select");
  await settle();
  assert.equal(h.footer(), "Usage 5h:75% left resets in 1h30m, Monthly:90% left resets in 30d");
  assert.equal(h.requests.length, 1);
  await h.emit("turn_end");
  await settle();
  assert.equal(h.requests.length, 2);

  h.ctx.model = { provider: "openai" };
  await h.emit("model_select");
  assert.equal(h.footer(), undefined);
  await h.emit("turn_end");
  await settle();
  assert.equal(h.requests.length, 2);
});

test("starts the turn refresh after the turn without waiting for the usage request", async (t) => {
  const h = await setup(t);
  await h.emit("session_start");
  assert.equal(h.requests.length, 1);
  let release;
  h.setResponse(() => new Promise((resolve) => { release = resolve; }));
  let emitted = false;
  h.emit("turn_end").then(() => { emitted = true; });
  await settle();
  assert.equal(h.requests.length, 2);
  assert.equal(emitted, true);
  release(Response.json(fixture));
  await settle();
});

test("retains settings defaults, quick commands, selectors, and unrelated settings", async (t) => {
  const h = await setup(t, { settings: { piOpenaiTweaks: { show5h: false }, piTpUsage: { existing: true } } });
  await h.emit("session_start");
  assert.deepEqual(h.completions("monthly").map(({ value }) => value), ["monthly", "monthly on", "monthly off"]);
  assert.equal(h.completions("unmatched"), null);

  h.ctx.ui.select = async (title, choices) => {
    assert.equal(title, "Usage format");
    assert.deepEqual(choices, ["default", "compact"]);
    return "compact";
  };
  await h.run("format");
  await h.run("percent used");
  assert.equal(h.footer(), "U 5h:25% ↺ 1h30m Monthly:10% ↺ 30d");
  await h.run("monthly off");
  assert.equal(h.footer(), "U 5h:25% ↺ 1h30m");
  assert.deepEqual(await h.settings(), {
    piOpenaiTweaks: { show5h: false },
    piTpUsage: { existing: true, format: "compact", percentMode: "used", showMonthly: false },
  });
  assert.equal(h.requests.length, 1);
  await h.run("refresh");
  assert.equal(h.requests.length, 2);
});

test("renders the settings rows and saves changes including the poll interval", async (t) => {
  initTheme("dark");
  const h = await setup(t);
  await h.emit("session_start");
  h.ctx.ui.custom = (factory) => new Promise((done) => {
    const component = factory({ requestRender() {} }, undefined, undefined, done);
    const menu = stripVTControlCharacters(component.render(80).join("\n"));
    assert.match(menu, /Format\s+default/);
    assert.match(menu, /Show 5h\s+on/);
    assert.match(menu, /Show monthly\s+on/);
    assert.match(menu, /Percent mode\s+remaining/);
    assert.match(menu, /Update mode\s+turn/);
    assert.match(menu, /Poll interval \(min\)\s+1/);
    component.handleInput("\r");
    component.handleInput("\x1b[A");
    component.handleInput("\r");
    component.handleInput("\x1b[C");
    component.handleInput("\x7f");
    component.handleInput("5");
    component.handleInput("\r");
    component.handleInput("\x1b");
  });
  await h.run("");
  assert.deepEqual(await h.settings(), { piTpUsage: { format: "compact", pollIntervalMinutes: 5 } });
  assert.equal(h.footer(), "U 5h:75% ↺ 1h30m Monthly:90% ↺ 30d");
});

test("polls without turns and stops on provider switch or shutdown", async (t) => {
  const h = await setup(t, { poll: true });
  await h.emit("session_start");
  await h.run("update poll");
  await h.emit("turn_end");
  await settle();
  assert.equal(h.requests.length, 1);
  t.mock.timers.tick(60_000);
  await settle();
  assert.equal(h.requests.length, 2);
  h.ctx.model = { provider: "openai" };
  await h.emit("model_select");
  t.mock.timers.tick(60_000);
  await settle();
  assert.equal(h.requests.length, 2);
  assert.equal(h.footer(), undefined);
  h.ctx.model = { provider: "vercel-ai-gateway" };
  await h.emit("model_select");
  await settle();
  assert.equal(h.requests.length, 3);
  await h.emit("session_shutdown");
  t.mock.timers.tick(60_000);
  await settle();
  assert.equal(h.requests.length, 3);
});

test("uses the saved poll interval and reschedules when it changes", async (t) => {
  const h = await setup(t, { poll: true, settings: { piTpUsage: { updateMode: "poll", pollIntervalMinutes: 5 } } });
  await h.emit("session_start");
  t.mock.timers.tick(4 * 60_000);
  await settle();
  assert.equal(h.requests.length, 1);
  t.mock.timers.tick(60_000);
  await settle();
  assert.equal(h.requests.length, 2);

  await h.run("interval 2");
  t.mock.timers.tick(60_000);
  await settle();
  assert.equal(h.requests.length, 2);
  await h.run("interval 0");
  assert.match(h.notifications.at(-1).message, /Poll interval must be a whole number/);
  assert.deepEqual(await h.settings(), { piTpUsage: { updateMode: "poll", pollIntervalMinutes: 2 } });
  t.mock.timers.tick(60_000);
  await settle();
  assert.equal(h.requests.length, 3);
});

for (const [label, retryAfter] of [
  ["delay in seconds", "150"],
  ["HTTP date", new Date(now + 210_000).toUTCString()],
]) {
  test(`skips automatic polls until Retry-After expires (${label})`, async (t) => {
    const h = await setup(t, { poll: true, settings: { piTpUsage: { updateMode: "poll" } } });
    await h.emit("session_start");
    h.setResponse(() => new Response(null, { status: 429, headers: { "Retry-After": retryAfter } }));
    t.mock.timers.tick(60_000);
    await settle();
    assert.equal(h.requests.length, 2);
    assert.equal(h.footer(), "Usage 5h:75% left resets in 1h30m, Monthly:90% left resets in 30d");

    h.setResponse(() => Response.json(fixture));
    await h.run("refresh");
    assert.equal(h.requests.length, 3);
    assert.equal(h.notifications.at(-1).level, "info");

    for (const provider of ["openai", "vercel-ai-gateway"]) {
      h.ctx.model = { provider };
      await h.emit("model_select");
      await settle();
    }
    for (let i = 0; i < 2; i++) {
      t.mock.timers.tick(60_000);
      await settle();
    }
    assert.equal(h.requests.length, 3);
    t.mock.timers.tick(60_000);
    await settle();
    assert.equal(h.requests.length, 4);
    assert.match(h.footer(), /^Usage 5h:75% left/);
  });
}

test("keeps the configured cadence when a 429 has no usable Retry-After", async (t) => {
  const h = await setup(t, { poll: true, settings: { piTpUsage: { updateMode: "poll" } } });
  await h.emit("session_start");
  for (const retryAfter of [undefined, "unknown"]) {
    const headers = retryAfter === undefined ? {} : { "Retry-After": retryAfter };
    h.setResponse(() => new Response(null, { status: 429, headers }));
    t.mock.timers.tick(60_000);
    await settle();
  }
  h.setResponse(() => Response.json(fixture));
  t.mock.timers.tick(60_000);
  await settle();
  assert.equal(h.requests.length, 4);
});

test("hides usage without credentials and reports manual usage failures", async (t) => {
  const h = await setup(t);
  h.setAuth(undefined);
  await h.emit("session_start");
  assert.equal(h.requests.length, 0);
  assert.equal(h.footer(), undefined);
  assert.deepEqual(h.notifications, []);
  await h.run("refresh");
  assert.match(h.notifications.at(-1).message, /Vercel AI Gateway API key/);
  assert.equal(h.requests.length, 0);

  h.setAuth({ source: "AI_GATEWAY_API_KEY", auth: { apiKey: "fixture-token" } });
  h.setResponse(() => new Response(null, { status: 429 }));
  await h.run("refresh");
  assert.deepEqual(h.notifications.at(-1), { message: "Usage unavailable: Vercel AI Gateway usage request failed (HTTP 429)", level: "error" });
});

test("keeps zero utilization and shows unknown resets or missing windows", async (t) => {
  const h = await setup(t, { settings: { piTpUsage: { show5h: true, percentMode: "used" } } });
  h.setResponse(() => Response.json({ token_pass: { granted: "5", remaining: "5", resets_at: null, window: null } }));
  await h.emit("session_start");
  assert.equal(h.footer(), "Usage 5h:?% used resets in ?, Monthly:0% used resets in ?");

  h.setResponse(() => Response.json({
    token_pass: {
      granted: "5",
      remaining: "5",
      resets_at: "2026-01-31T00:00:00.000Z",
      window: { limit: "1", used: "0", resets_at: null },
    },
  }));
  await h.run("refresh");
  assert.equal(h.footer(), "Usage 5h:0% used resets in ?, Monthly:0% used resets in 30d");
});

test("reports teams without an active Token Pass and clamps percentages", async (t) => {
  const h = await setup(t);
  h.setResponse(() => Response.json({ token_pass: null }));
  await h.emit("session_start");
  assert.deepEqual(h.notifications, [{ message: "Usage unavailable: No active Token Pass on this Vercel team", level: "error" }]);
  assert.equal(h.footer(), undefined);

  h.setResponse(() => Response.json({
    token_pass: {
      granted: "5",
      remaining: "5.5",
      resets_at: "2026-01-31T00:00:00.000Z",
      window: { limit: "1", used: "1.5", resets_at: "2026-01-01T01:30:00.000Z" },
    },
  }));
  await h.run("refresh");
  assert.equal(h.footer(), "Usage 5h:0% left resets in 1h30m, Monthly:100% left resets in 30d");

  h.setResponse(() => Response.json({
    token_pass: {
      granted: "5",
      remaining: null,
      resets_at: "2026-01-31T00:00:00.000Z",
      window: { limit: "1", used: "0.25", resets_at: "2026-01-01T01:30:00.000Z" },
    },
  }));
  await h.run("refresh");
  assert.equal(h.footer(), "Usage 5h:75% left resets in 1h30m, Monthly:?% left resets in 30d");

  h.setResponse(() => Response.json({
    token_pass: {
      remaining: "4.5",
      resets_at: "2026-01-31T00:00:00.000Z",
      window: { limit: "1", used: "0.25", resets_at: "2026-01-01T01:30:00.000Z" },
    },
  }));
  await h.run("refresh");
  assert.equal(h.footer(), "Usage 5h:75% left resets in 1h30m, Monthly:?% left resets in 30d");
});
