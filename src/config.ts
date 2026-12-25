import { isObject, readSettings, updateSettings } from "./settings-store.js";

const SETTINGS_KEY = "piTpUsage";
export const MS_PER_MINUTE = 60_000;
// Node schedules setInterval delays above 2^31 - 1 ms as 1 ms.
export const MAX_POLL_INTERVAL_MINUTES = Math.floor(2_147_483_647 / MS_PER_MINUTE);

export interface UsageDisplayConfig {
  format: "default" | "compact";
  show5h: boolean;
  showMonthly: boolean;
  percentMode: "remaining" | "used";
  updateMode: "turn" | "poll";
  pollIntervalMinutes: number;
}

export function isPollIntervalMinutes(value: unknown): value is number {
  return typeof value === "number" && Number.isInteger(value) && value >= 1 && value <= MAX_POLL_INTERVAL_MINUTES;
}

function parseDisplayConfig(raw: Record<string, unknown>): UsageDisplayConfig {
  return {
    format: raw.format === "compact" ? "compact" : "default",
    show5h: raw.show5h !== false,
    showMonthly: raw.showMonthly !== false,
    percentMode: raw.percentMode === "used" ? "used" : "remaining",
    updateMode: raw.updateMode === "poll" ? "poll" : "turn",
    pollIntervalMinutes: isPollIntervalMinutes(raw.pollIntervalMinutes) ? raw.pollIntervalMinutes : 1,
  };
}

export const DEFAULT_USAGE_DISPLAY_CONFIG = parseDisplayConfig({});

function displaySettings(settings: Record<string, unknown>): Record<string, unknown> {
  const raw = settings[SETTINGS_KEY];
  if (raw === undefined) return {};
  if (!isObject(raw)) throw new Error(`${SETTINGS_KEY} must contain a JSON object`);
  return raw;
}

export async function loadDisplayConfig(): Promise<UsageDisplayConfig> {
  return parseDisplayConfig(displaySettings(await readSettings()));
}

export async function saveDisplayConfig(patch: Partial<UsageDisplayConfig>): Promise<UsageDisplayConfig> {
  return updateSettings((settings) => {
    const next = { ...displaySettings(settings), ...patch };
    settings[SETTINGS_KEY] = next;
    return parseDisplayConfig(next);
  });
}
