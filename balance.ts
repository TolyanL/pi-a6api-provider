/**
 * Account balance from `GET /v1/user/balance` on the active gateway edge.
 *
 * The endpoint is authenticated with the relay API key (`Authorization: Bearer
 * sk-...`) and returns the balance in the site's display currency. The footer
 * shows it instead of the model's per-million prices.
 */

import { DEFAULT_BASE_URL, loadConfig, resolveBaseUrl } from "./config.ts";
import { asBoolean, asNumber, asRecord } from "./json.ts";

const FETCH_TIMEOUT_MS = 10_000;

export interface AccountBalance {
	/** Available balance in the site's display currency. */
	amount: number;
	unlimited: boolean;
}

export function balanceUrl(baseUrl = resolveBaseUrl(loadConfig())): string {
	let root: string;
	try {
		root = new URL(baseUrl).toString();
	} catch {
		root = DEFAULT_BASE_URL;
	}
	const trimmed = root.replace(/\/+$/, "");
	return `${trimmed.endsWith("/v1") ? trimmed : `${trimmed}/v1`}/user/balance`;
}

/** Parse the balance payload; accepts the bare object and the `{ data }` envelope. */
export function parseBalance(raw: unknown): AccountBalance | undefined {
	const root = asRecord(raw);
	const data = asRecord(root?.data) ?? root;
	if (!data) return undefined;
	const amount = asNumber(data.balance ?? data.total_available ?? data.total_balance);
	if (amount === undefined) return undefined;
	return { amount, unlimited: asBoolean(data.unlimited_quota) ?? false };
}

export async function fetchBalance(apiKey: string, baseUrl: string, signal?: AbortSignal): Promise<AccountBalance> {
	const timeout = AbortSignal.timeout(FETCH_TIMEOUT_MS);
	const response = await fetch(balanceUrl(baseUrl), {
		headers: { Authorization: `Bearer ${apiKey}`, Accept: "application/json" },
		signal: signal ? AbortSignal.any([signal, timeout]) : timeout,
	});
	if (!response.ok) {
		const detail = await response.text().catch(() => "");
		throw new Error(`GET /v1/user/balance → HTTP ${response.status}${detail ? `: ${detail.slice(0, 200)}` : ""}`);
	}
	const parsed = parseBalance(await response.json());
	if (!parsed) throw new Error("GET /v1/user/balance returned no balance");
	return parsed;
}

// ─── In-memory state ─────────────────────────────────────────────────

let balance: AccountBalance | undefined;
let fetchedAt: number | undefined;

export function setBalance(next: AccountBalance | undefined, at?: number): void {
	balance = next;
	if (at !== undefined) fetchedAt = at;
}

export function getBalance(): AccountBalance | undefined {
	return balance;
}

export function balanceAgeMs(now = Date.now()): number | undefined {
	return fetchedAt === undefined ? undefined : Math.max(0, now - fetchedAt);
}
