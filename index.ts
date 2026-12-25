import { debuglog } from "node:util";
import type { ExtensionAPI, ExtensionContext } from "@earendil-works/pi-coding-agent";
import { Input, type SettingItem } from "@earendil-works/pi-tui";
import { DEFAULT_USAGE_DISPLAY_CONFIG, isPollIntervalMinutes, loadDisplayConfig, MAX_POLL_INTERVAL_MINUTES, MS_PER_MINUTE, saveDisplayConfig, type UsageDisplayConfig } from "./src/config.js";
import { formatUsageStatusline } from "./src/format.js";
import { openSettingsMenu } from "./src/settings-menu.js";
import { VERCEL_PROVIDER, createUsageReader, USAGE_AUTH_REQUIRED, UsageRateLimitError } from "./src/usage.js";

const STATUS_KEY = "pi-tp-usage";
const debug = debuglog(STATUS_KEY);
const colors = { success: "\u001b[38;5;114m", warning: "\u001b[38;5;214m", error: "\u001b[38;5;203m" };

const completions = [
  ["refresh", "Bypass local cache"],
  ["format", "Open format selector"],
  ["5h", "Open 5h selector"],
  ["monthly", "Open monthly selector"],
  ["format default", "Verbose status format"],
  ["format compact", "Short status format"],
  ["5h on", "Show 5h window"],
  ["5h off", "Hide 5h window"],
  ["monthly on", "Show monthly window"],
  ["monthly off", "Hide monthly window"],
  ["percent remaining", "Show % remaining"],
  ["percent used", "Show % used"],
  ["update turn", "Update on each turn"],
  ["update poll", "Update by polling"],
  ["interval", "Set poll interval in minutes"],
].map(([value, description]) => ({ value, label: value, description }));

const selectorTitles = new Map([
  ["format", "Usage format"],
  ["5h", "Show 5h"],
  ["monthly", "Show monthly"],
]);

function settingsItems(display: UsageDisplayConfig): SettingItem[] {
  return [
    { id: "format", label: "Format", description: "Statusline format", currentValue: display.format, values: ["default", "compact"] },
    { id: "5h", label: "Show 5h", description: "Show/hide 5h usage window", currentValue: display.show5h ? "on" : "off", values: ["on", "off"] },
    { id: "monthly", label: "Show monthly", description: "Show/hide monthly usage window", currentValue: display.showMonthly ? "on" : "off", values: ["on", "off"] },
    { id: "percent", label: "Percent mode", description: "Show percentage used vs remaining", currentValue: display.percentMode, values: ["remaining", "used"] },
    { id: "update", label: "Update mode", description: "Refresh on turn or polling interval", currentValue: display.updateMode, values: ["turn", "poll"] },
    {
      id: "interval", label: "Poll interval (min)", description: "Minutes between automatic refreshes in poll mode",
      currentValue: String(display.pollIntervalMinutes),
      submenu: (currentValue, done) => {
        const input = new Input({ prompt: "Poll interval (min): " });
        input.setValue(currentValue);
        input.focused = true;
        input.onSubmit = (value) => done(String(Number(value)));
        input.onEscape = () => done();
        return input;
      },
    },
  ];
}

function displayConfigPatch(id: string, value: string | undefined): Partial<UsageDisplayConfig> | undefined {
  if (id === "format" && (value === "default" || value === "compact")) return { format: value };
  if (id === "5h" && (value === "on" || value === "off")) return { show5h: value === "on" };
  if (id === "monthly" && (value === "on" || value === "off")) return { showMonthly: value === "on" };
  if (id === "percent" && (value === "remaining" || value === "used")) return { percentMode: value };
  if (id === "update" && (value === "turn" || value === "poll")) return { updateMode: value };
  if (id === "interval") {
    const minutes = Number(value);
    if (!isPollIntervalMinutes(minutes)) throw new Error(`Poll interval must be a whole number from 1 to ${MAX_POLL_INTERVAL_MINUTES} minutes`);
    return { pollIntervalMinutes: minutes };
  }
  return undefined;
}

function showsUsage(ctx: ExtensionContext): boolean {
  return ctx.model?.provider === VERCEL_PROVIDER;
}

function notifyUnavailable(ctx: ExtensionContext, error: unknown): void {
  ctx.ui.notify(`Usage unavailable: ${error instanceof Error ? error.message : String(error)}`, "error");
}

export default function piTpUsageExtension(pi: ExtensionAPI): void {
  const readUsage = createUsageReader();
  let display = DEFAULT_USAGE_DISPLAY_CONFIG;
  let pollTimer: NodeJS.Timeout | undefined;
  let pollRetryAt = 0;
  let currentCtx: ExtensionContext | undefined;

  async function refreshStatus(ctx: ExtensionContext, noCache = false, manual = false): Promise<string | undefined> {
    if (!showsUsage(ctx)) {
      ctx.ui.setStatus(STATUS_KEY, undefined);
      if (!manual) return;
    }

    const polling = display.updateMode === "poll";
    if (polling && !manual && Date.now() < pollRetryAt) return;

    const snapshot = await readUsage(ctx.modelRegistry, noCache).catch((error: unknown) => {
      if (polling && error instanceof UsageRateLimitError && error.retryAt !== undefined) {
        pollRetryAt = Math.max(pollRetryAt, error.retryAt);
      }
      throw error;
    });
    if (!snapshot) {
      ctx.ui.setStatus(STATUS_KEY, undefined);
      if (manual) throw new Error(USAGE_AUTH_REQUIRED);
      return;
    }

    const line = formatUsageStatusline(snapshot, (color, text) => `${colors[color]}${text}\u001b[0m`, display);
    if (currentCtx && showsUsage(ctx)) ctx.ui.setStatus(STATUS_KEY, `\u001b[0m\u001b[37m${line}`);
    return line;
  }

  async function refreshAutomatically(ctx: ExtensionContext, noCache = false): Promise<void> {
    try {
      await refreshStatus(ctx, noCache);
    } catch (error) {
      debug("Background usage refresh failed: %s", error);
    }
  }

  function stopPolling(): void {
    clearInterval(pollTimer);
    pollTimer = undefined;
  }

  function syncPolling(): void {
    stopPolling();
    const ctx = currentCtx;
    if (display.updateMode !== "poll" || !ctx || !showsUsage(ctx)) return;
    pollTimer = setInterval(() => void refreshAutomatically(ctx, true), display.pollIntervalMinutes * MS_PER_MINUTE);
  }

  async function applySetting(id: string, value: string | undefined): Promise<void> {
    const patch = displayConfigPatch(id, value);
    if (!patch) return;
    display = await saveDisplayConfig(patch);
    if (patch.updateMode !== undefined || patch.pollIntervalMinutes !== undefined) syncPolling();
  }

  pi.registerCommand("usage", {
    description: "Show Vercel Token Pass usage status",
    getArgumentCompletions: (prefix) => {
      const matches = completions.filter((item) => item.value.startsWith(prefix));
      return matches.length > 0 ? matches : null;
    },
    handler: async (args, ctx) => {
      try {
        const [id = "", value] = args.trim().split(/\s+/);
        if (!id && ctx.mode === "tui") {
          await openSettingsMenu(ctx, settingsItems(display), async (itemId, newValue) => {
            await applySetting(itemId, newValue);
            try {
              await refreshStatus(ctx, false, true);
            } catch (error) {
              // A failed fetch must not roll back a saved menu selection.
              notifyUnavailable(ctx, error);
            }
          });
          await refreshStatus(ctx, false, true);
          return;
        }

        const title = selectorTitles.get(id);
        const values = title && !value && ctx.hasUI ? settingsItems(display).find((item) => item.id === id)?.values : undefined;
        const choice = title && values ? await ctx.ui.select(title, values) : value;
        await applySetting(id, choice);
        const line = await refreshStatus(ctx, id === "refresh", true);
        if (line !== undefined) ctx.ui.notify(line, "info");
      } catch (error) {
        notifyUnavailable(ctx, error);
      }
    },
  });

  pi.on("session_start", async (_event, ctx) => {
    currentCtx = ctx;
    try {
      display = await loadDisplayConfig();
      syncPolling();
      await refreshStatus(ctx);
    } catch (error) {
      notifyUnavailable(ctx, error);
    }
  });

  pi.on("model_select", (_event, ctx) => {
    currentCtx = ctx;
    syncPolling();
    void refreshAutomatically(ctx);
  });

  pi.on("turn_end", (_event, ctx) => {
    if (display.updateMode === "turn") void refreshAutomatically(ctx, true);
  });

  pi.on("session_shutdown", () => {
    currentCtx = undefined;
    stopPolling();
  });
}
