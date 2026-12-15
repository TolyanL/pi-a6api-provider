/**
 * Free token offer: a public snapshot of the current free models and their
 * daily limits, plus a separate `a6api-free` provider that serves them with
 * the system free key.
 *
 * The offer is public (`GET /api/free-token/public`): active model ids, the
 * daily request/token/attempt limits and the reset window are readable without
 * a login. Check-in and the account's own counters need the web session, so
 * this extension keeps the check-in manual (see README) and only reacts to the
 * gateway's free-token errors on a request.
 */

import { mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { dirname, join } from "node:path";
import type { Model } from "@earendil-works/pi-ai";
import { getAgentDir } from "@earendil-works/pi-coding-agent";
import {
	type CatalogModel,
	getCatalogModel,
	parseCatalog,
	toModel,
} from "./catalog.ts";
import { DEFAULT_BASE_URL, loadConfig, resolveBaseUrl } from "./config.ts";
import { asArray, asBoolean, asNumber, asRecord, asString } from "./json.ts";
import { zeroCost } from "./pricing.ts";

export const FREE_PROVIDER_ID = "a6api-free";
export const FREE_PROVIDER_NAME = "A6API Free";
export const FREE_ENV_VARS = ["A6API_FREE_KEY", "A6API_FREE_TOKEN"] as const;

const FETCH_TIMEOUT_MS = 20_000;
const DEFAULT_TTL_MS = 30 * 60 * 1000;
const SNAPSHOT_VERSION = 1;

export interface FreeLimits {
	dailyRequestLimit?: number;
	dailyTokenLimit?: number;
	dailyAttemptLimit?: number;
	minAccountAgeDays?: number;
	resetInSeconds?: number;
	timezone?: string;
}

export interface FreeModel {
	id: string;
	title?: string;
	description?: string;
	/** e.g. `active`, `upcoming`; a missing value is treated as active. */
	status: string;
	startsAt?: number;
	endsAt?: number;
	/** Per-model override; `0` means the global limit applies. */
	dailyRequestLimit?: number;
	dailyTokenLimit?: number;
	hasBudget?: boolean;
	budgetRemainingPercent?: number;
	usedRequests?: number;
	usedTokens?: number;
}

export interface FreePublic {
	enabled: boolean;
	limits?: FreeLimits;
	models: FreeModel[];
}

/** Parse `GET /api/free-token/public`. Accepts the envelope and the bare body, and
 * both the gateway's snake_case payload and the normalized camelCase snapshot. */
export function parseFreePublic(raw: unknown): FreePublic | undefined {
	const root = asRecord(raw);
	const data = asRecord(root?.data) ?? root;
	if (!data) return undefined;
	const limitsRaw = asRecord(data.limits);
	const limits: FreeLimits = {};
	if (limitsRaw) {
		const dailyRequestLimit = asNumber(limitsRaw.daily_request_limit ?? limitsRaw.dailyRequestLimit);
		const dailyTokenLimit = asNumber(limitsRaw.daily_token_limit ?? limitsRaw.dailyTokenLimit);
		const dailyAttemptLimit = asNumber(limitsRaw.daily_attempt_limit ?? limitsRaw.dailyAttemptLimit);
		const minAccountAgeDays = asNumber(limitsRaw.min_account_age_days ?? limitsRaw.minAccountAgeDays);
		const resetInSeconds = asNumber(limitsRaw.reset_in_seconds ?? limitsRaw.resetInSeconds);
		const timezone = asString(limitsRaw.timezone);
		if (dailyRequestLimit !== undefined) limits.dailyRequestLimit = dailyRequestLimit;
		if (dailyTokenLimit !== undefined) limits.dailyTokenLimit = dailyTokenLimit;
		if (dailyAttemptLimit !== undefined) limits.dailyAttemptLimit = dailyAttemptLimit;
		if (minAccountAgeDays !== undefined) limits.minAccountAgeDays = minAccountAgeDays;
		if (resetInSeconds !== undefined) limits.resetInSeconds = resetInSeconds;
		if (timezone !== undefined) limits.timezone = timezone;
	}
	const models: FreeModel[] = [];
	const seen = new Set<string>();
	for (const entry of asArray(data.models)) {
		const rawModel = asRecord(entry);
		const id = asString(rawModel?.model_name) ?? asString(rawModel?.id);
		if (!id || seen.has(id)) continue;
		seen.add(id);
		const model: FreeModel = { id, status: asString(rawModel?.status) ?? "active" };
		const title = asString(rawModel?.title);
		const description = asString(rawModel?.description);
		const startsAt = asNumber(rawModel?.starts_at ?? rawModel?.startsAt);
		const endsAt = asNumber(rawModel?.ends_at ?? rawModel?.endsAt);
		const dailyRequestLimit = asNumber(rawModel?.daily_request_limit ?? rawModel?.dailyRequestLimit);
		const dailyTokenLimit = asNumber(rawModel?.daily_token_limit ?? rawModel?.dailyTokenLimit);
		const hasBudget = asBoolean(rawModel?.has_budget ?? rawModel?.hasBudget);
		const budgetRemainingPercent = asNumber(rawModel?.budget_remaining_percent ?? rawModel?.budgetRemainingPercent);
		const usedRequests = asNumber(rawModel?.used_requests ?? rawModel?.usedRequests);
		const usedTokens = asNumber(rawModel?.used_tokens ?? rawModel?.usedTokens);
		if (title !== undefined) model.title = title;
		if (description !== undefined) model.description = description;
		if (startsAt !== undefined) model.startsAt = startsAt;
		if (endsAt !== undefined) model.endsAt = endsAt;
		if (dailyRequestLimit !== undefined) model.dailyRequestLimit = dailyRequestLimit;
		if (dailyTokenLimit !== undefined) model.dailyTokenLimit = dailyTokenLimit;
		if (hasBudget !== undefined) model.hasBudget = hasBudget;
		if (budgetRemainingPercent !== undefined) model.budgetRemainingPercent = budgetRemainingPercent;
		if (usedRequests !== undefined) model.usedRequests = usedRequests;
		if (usedTokens !== undefined) model.usedTokens = usedTokens;
		models.push(model);
	}
	return {
		enabled: asBoolean(data.enabled) ?? false,
		...(Object.keys(limits).length > 0 ? { limits } : {}),
		models,
	};
}

/** Models the free key can call right now. */
export function activeFreeModels(payload: FreePublic | undefined): FreeModel[] {
	if (!payload?.enabled) return [];
	return payload.models.filter((model) => model.status === "active");
}

/** Public offer endpoint on the active gateway edge. */
export function freePublicUrl(baseUrl = resolveBaseUrl(loadConfig())): string {
	try {
		return new URL("/api/free-token/public", baseUrl).toString();
	} catch {
		return new URL("/api/free-token/public", DEFAULT_BASE_URL).toString();
	}
}

function combinedSignal(signal?: AbortSignal): AbortSignal {
	const timeout = AbortSignal.timeout(FETCH_TIMEOUT_MS);
	return signal ? AbortSignal.any([signal, timeout]) : timeout;
}

/** Fetch the raw public offer payload. */
export async function fetchFreePublic(signal?: AbortSignal): Promise<unknown> {
	const response = await fetch(freePublicUrl(), {
		headers: { Accept: "application/json" },
		signal: combinedSignal(signal),
	});
	if (!response.ok) {
		const detail = await response.text().catch(() => "");
		throw new Error(
			`GET /api/free-token/public → HTTP ${response.status}${detail ? `: ${detail.slice(0, 200)}` : ""}`,
		);
	}
	return (await response.json()) as unknown;
}

// ─── In-memory state ─────────────────────────────────────────────────

let payload: FreePublic | undefined;
let fetchedAt: number | undefined;
let writes = 0;

export function setFreePublic(next: FreePublic | undefined, at?: number): void {
	payload = next;
	if (at !== undefined) fetchedAt = at;
}

export function getFreePublic(): FreePublic | undefined {
	return payload;
}

export function freeAgeMs(now = Date.now()): number | undefined {
	return fetchedAt === undefined ? undefined : Math.max(0, now - fetchedAt);
}

export function freeWriteCount(): number {
	return writes;
}

/** How long the free snapshot is fresh. `A6API_FREE_TTL_MS` overrides it. */
export function freeTtlMs(): number {
	const raw = process.env.A6API_FREE_TTL_MS;
	if (raw !== undefined) {
		const parsed = Number.parseInt(raw, 10);
		if (Number.isFinite(parsed) && parsed >= 0) return parsed;
	}
	return DEFAULT_TTL_MS;
}

/**
 * Catalog entries for the active free models: the main catalog entry when the
 * id is known (limits, vendor, groups), a synthesized estimate otherwise, with
 * the price zeroed and the free flag set.
 */
export function freeModelEntries(): CatalogModel[] {
	const active = activeFreeModels(payload);
	if (active.length === 0) return [];
	const ids = active.map((model) => model.id);
	const synthesized = new Map<string, CatalogModel>();
	const unknown = ids.filter((id) => !getCatalogModel(id));
	if (unknown.length > 0) {
		const parsed = parseCatalog(
			{ models: { data: unknown.map((id) => ({ id })) }, pricing: null },
			{ config: loadConfig() },
		);
		for (const model of parsed.models) synthesized.set(model.id, model);
	}
	const entries: CatalogModel[] = [];
	for (const id of ids) {
		const base = getCatalogModel(id) ?? synthesized.get(id);
		if (!base || base.kind !== "chat") continue;
		entries.push({
			...base,
			cost: zeroCost(),
			pricing: base.pricing ? { ...base.pricing, cost: zeroCost() } : undefined,
			free: true,
		});
	}
	return entries;
}

export function freeModelEntry(id: string): CatalogModel | undefined {
	return freeModelEntries().find((model) => model.id === id);
}

/** Model definitions for the `a6api-free` provider. */
export function freeProviderModels(baseUrl = resolveBaseUrl(loadConfig())): Model<"openai-completions">[] {
	return freeModelEntries()
		.filter((entry) => !entry.hidden)
		.map((entry) => toModel(entry, baseUrl, FREE_PROVIDER_ID));
}

// ─── Local snapshot ──────────────────────────────────────────────────

export function freeSnapshotPath(): string {
	return join(getAgentDir(), "a6api-free.json");
}

/** Load the stored offer snapshot. Returns the number of parsed models. */
export function loadFreeFromDisk(): number {
	try {
		const root = asRecord(JSON.parse(readFileSync(freeSnapshotPath(), "utf8")) as unknown);
		if (!root || root.version !== SNAPSHOT_VERSION || !root.payload) return 0;
		const parsed = parseFreePublic(root.payload);
		if (!parsed) return 0;
		payload = parsed;
		fetchedAt = asNumber(root.fetchedAt);
		return parsed.models.length;
	} catch {
		return 0;
	}
}

export function writeFreeSnapshot(next: FreePublic): void {
	const at = Date.now();
	try {
		const file = freeSnapshotPath();
		mkdirSync(dirname(file), { recursive: true });
		writeFileSync(
			file,
			JSON.stringify({ version: SNAPSHOT_VERSION, provider: FREE_PROVIDER_ID, fetchedAt: at, payload: next }),
			"utf8",
		);
		payload = next;
		fetchedAt = at;
		writes += 1;
	} catch (error) {
		console.warn(
			`[a6api] could not write free snapshot: ${error instanceof Error ? error.message : String(error)}`,
		);
	}
}
