import type { ExtensionContext } from "@earendil-works/pi-coding-agent";
import { isObject } from "./settings-store.js";

export const VERCEL_PROVIDER = "vercel-ai-gateway";
export const USAGE_AUTH_REQUIRED = "Token Pass usage requires a Vercel AI Gateway API key. Add one in Pi or set AI_GATEWAY_API_KEY.";
const USAGE_ENDPOINT = "https://ai-gateway.vercel.sh/v1/credits";
const CACHE_TTL_MS = 60_000;

export class UsageRateLimitError extends Error {
  constructor(readonly retryAt: number | undefined) {
    super("Vercel AI Gateway usage request failed (HTTP 429)");
  }
}

function parseRetryAfter(header: string | null): number | undefined {
  if (!header) return undefined;
  const retryAt = /^\d+$/.test(header) ? Date.now() + Number(header) * 1_000 : Date.parse(header);
  return Number.isFinite(retryAt) ? retryAt : undefined;
}

export interface LimitWindow {
  usedPercent?: number;
  leftPercent?: number;
  resetAt?: number;
}

export interface UsageSnapshot {
  fiveHour?: LimitWindow;
  monthly?: LimitWindow;
}

function parseAmount(value: unknown): number | undefined {
  if (typeof value === "number" && Number.isFinite(value)) return value;
  if (typeof value !== "string" || value.trim() === "") return undefined;
  const amount = Number(value);
  return Number.isFinite(amount) ? amount : undefined;
}

function parseResetAt(value: unknown): number | undefined {
  if (typeof value !== "string") return undefined;
  const milliseconds = Date.parse(value);
  return Number.isFinite(milliseconds) ? milliseconds / 1_000 : undefined;
}

function normalizeWindow(used: unknown, total: unknown, resetsAt: unknown): LimitWindow | undefined {
  const resetAt = parseResetAt(resetsAt);
  const usedAmount = parseAmount(used);
  const totalAmount = parseAmount(total);
  const percentages = usedAmount !== undefined && totalAmount !== undefined && totalAmount > 0
    ? (() => {
        const usedPercent = Math.max(0, Math.min(100, (usedAmount / totalAmount) * 100));
        return { usedPercent, leftPercent: 100 - usedPercent };
      })()
    : undefined;
  if (!percentages && resetAt === undefined) return undefined;
  return { ...percentages, resetAt };
}

async function fetchUsage(apiKey: string): Promise<UsageSnapshot> {
  const response = await fetch(USAGE_ENDPOINT, {
    headers: {
      authorization: `Bearer ${apiKey}`,
      accept: "application/json",
    },
    signal: AbortSignal.timeout(15_000),
  });
  if (response.status === 429) throw new UsageRateLimitError(parseRetryAfter(response.headers.get("retry-after")));
  if (!response.ok) throw new Error(`Vercel AI Gateway usage request failed (HTTP ${response.status})`);

  const payload: unknown = await response.json();
  if (!isObject(payload) || !("token_pass" in payload)) throw new Error("Invalid Vercel AI Gateway usage response");
  if (payload.token_pass === null) throw new Error("No active Token Pass on this Vercel team");
  if (!isObject(payload.token_pass)) throw new Error("Invalid Vercel AI Gateway usage response");

  const tokenPass = payload.token_pass;
  // Live responses include the monthly allowance as granted; the docs sample field list omits it.
  const granted = parseAmount(tokenPass.granted);
  const remaining = parseAmount(tokenPass.remaining);
  const monthly = normalizeWindow(
    granted !== undefined && remaining !== undefined ? granted - remaining : undefined,
    granted,
    tokenPass.resets_at,
  );
  const fiveHour = isObject(tokenPass.window)
    ? normalizeWindow(tokenPass.window.used, tokenPass.window.limit, tokenPass.window.resets_at)
    : undefined;
  return { fiveHour, monthly };
}

export function createUsageReader() {
  let cache: { apiKey: string; expiresAt: number; snapshot: UsageSnapshot } | undefined;

  return async (registry: ExtensionContext["modelRegistry"], noCache: boolean): Promise<UsageSnapshot | undefined> => {
    // Resolve through Pi so it owns credential storage and environment lookup.
    const auth = await registry.getProviderAuth(VERCEL_PROVIDER);
    const apiKey = auth?.auth.apiKey;
    if (!apiKey) {
      cache = undefined;
      return undefined;
    }
    if (!noCache && cache?.apiKey === apiKey && cache.expiresAt > Date.now()) return cache.snapshot;

    const snapshot = await fetchUsage(apiKey);
    cache = { apiKey, expiresAt: Date.now() + CACHE_TTL_MS, snapshot };
    return snapshot;
  };
}
