import type { LimitWindow, UsageSnapshot } from "./usage.js";
import { DEFAULT_USAGE_DISPLAY_CONFIG, type UsageDisplayConfig } from "./config.js";

type ColorName = "success" | "warning" | "error";

type Colorize = (color: ColorName, text: string) => string;

function pct(value?: number): string {
  if (value === undefined || !Number.isFinite(value)) return "?%";
  const clamped = Math.min(100, Math.max(0, value));
  return `${Math.round(clamped)}%`;
}

function displayPercent(window: LimitWindow | undefined, mode: UsageDisplayConfig["percentMode"]): string {
  if (!window) return "?%";
  return mode === "used" ? pct(window.usedPercent) : pct(window.leftPercent);
}

function remainingSeconds(window?: LimitWindow): number | undefined {
  if (!window) return undefined;
  if (window.resetAt !== undefined) {
    return Math.max(0, Math.round(window.resetAt - Date.now() / 1000));
  }
  return undefined;
}

function formatHoursMinutes(totalSeconds?: number): string {
  if (totalSeconds === undefined) return "?";
  const h = Math.floor(totalSeconds / 3600);
  const m = Math.floor((totalSeconds % 3600) / 60);
  const parts = [];
  if (h > 0) parts.push(`${h}h`);
  if (m > 0) parts.push(`${m}m`);
  return parts.length > 0 ? parts.join("") : "a few seconds";
}

function formatDaysHours(totalSeconds?: number): string {
  if (totalSeconds === undefined) return "?";
  const days = Math.floor(totalSeconds / 86400);
  if (days >= 1) {
    const hours = Math.floor((totalSeconds % 86400) / 3600);
    return hours > 0 ? `${days}d${hours}h` : `${days}d`;
  }
  return formatHoursMinutes(totalSeconds);
}

function colorForLeftPercent(leftPercent?: number): ColorName {
  if (leftPercent === undefined || !Number.isFinite(leftPercent)) return "warning";
  if (leftPercent >= 70) return "success";
  if (leftPercent >= 30) return "warning";
  return "error";
}

function colorForUsedPercent(usedPercent?: number): ColorName {
  if (usedPercent === undefined || !Number.isFinite(usedPercent)) return "warning";
  if (usedPercent >= 70) return "error";
  if (usedPercent >= 30) return "warning";
  return "success";
}

function colorForResetTime(remaining?: number, maxSeconds?: number): ColorName {
  if (remaining === undefined || maxSeconds === undefined || maxSeconds <= 0) return "warning";
  const ratio = Math.max(0, Math.min(1, remaining / maxSeconds));
  if (ratio >= 0.6) return "error";
  if (ratio >= 0.25) return "warning";
  return "success";
}

function maybeColor(text: string, color: ColorName, colorize?: Colorize): string {
  return colorize ? colorize(color, text) : text;
}

export function formatUsageStatusline(
  snapshot: UsageSnapshot,
  colorize?: Colorize,
  config: UsageDisplayConfig = DEFAULT_USAGE_DISPLAY_CONFIG,
): string {
  const { fiveHour: primary, monthly: secondary } = snapshot;

  const pLeft = displayPercent(primary, config.percentMode);
  const sLeft = displayPercent(secondary, config.percentMode);

  const pResetSeconds = remainingSeconds(primary);
  const sResetSeconds = remainingSeconds(secondary);

  const pReset = formatHoursMinutes(pResetSeconds);
  const sReset = formatDaysHours(sResetSeconds);

  const pPercentColor = config.percentMode === "used"
    ? colorForUsedPercent(primary?.usedPercent)
    : colorForLeftPercent(primary?.leftPercent);
  const sPercentColor = config.percentMode === "used"
    ? colorForUsedPercent(secondary?.usedPercent)
    : colorForLeftPercent(secondary?.leftPercent);

  const pLeftText = maybeColor(pLeft, pPercentColor, colorize);
  const sLeftText = maybeColor(sLeft, sPercentColor, colorize);
  const pctWord = config.percentMode === "used" ? "used" : "left";
  const pResetText = maybeColor(pReset, colorForResetTime(pResetSeconds, 5 * 3600), colorize);
  const sResetText = maybeColor(sReset, colorForResetTime(sResetSeconds, 30 * 24 * 3600), colorize);

  if (config.format === "compact") {
    const windows: string[] = [];
    if (config.show5h) windows.push(`5h:${pLeftText} ↺ ${pResetText}`);
    if (config.showMonthly) windows.push(`Monthly:${sLeftText} ↺ ${sResetText}`);
    return ["U", ...windows].join(" ");
  }

  const windows: string[] = [];
  if (config.show5h) windows.push(`5h:${pLeftText} ${pctWord} resets in ${pResetText}`);
  if (config.showMonthly) windows.push(`Monthly:${sLeftText} ${pctWord} resets in ${sResetText}`);
  return `Usage${windows.length > 0 ? ` ${windows.join(", ")}` : ""}`;
}
