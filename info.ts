/**
 * Text rendering for the A6API commands: summary, model table, model details.
 *
 * Plain strings only, so the same report works in the TUI overlay, in
 * `notify()` for RPC/print modes, and in the tests.
 */

import { PROVIDER_NAME, chatModels, type CatalogModel, type ModelKind } from "./catalog.ts";
import type { ModelThinkingLevel, ThinkingLevelMap } from "@earendil-works/pi-ai";
import type { PricingCost, PricingEntry } from "./pricing.ts";
import { activeFreeModels, type FreeLimits, type FreeModel, type FreePublic } from "./free.ts";

// ─── Formatting ──────────────────────────────────────────────────────

/** USD with just enough digits to stay meaningful for cheap models. */
export function formatUsd(value: number): string {
	if (!Number.isFinite(value) || value === 0) return "$0";
	if (value >= 1) return `$${value.toFixed(2)}`;
	if (value >= 0.01) return `$${value.toFixed(3).replace(/0+$/, "").replace(/\.$/, "")}`;
	if (value >= 0.0001) return `$${value.toFixed(4).replace(/0+$/, "").replace(/\.$/, "")}`;
	return `$${value.toExponential(1)}`;
}

export function formatTokens(tokens: number): string {
	if (!Number.isFinite(tokens) || tokens <= 0) return "0";
	if (tokens >= 1_000_000) {
		const millions = tokens / 1_000_000;
		return `${millions >= 10 ? Math.round(millions) : Number(millions.toFixed(1))}M`;
	}
	if (tokens >= 1_000) {
		const thousands = tokens / 1_000;
		return `${thousands >= 10 ? Math.round(thousands) : Number(thousands.toFixed(1))}k`;
	}
	return String(tokens);
}

export function formatAge(ms: number | undefined): string {
	if (ms === undefined) return "never";
	const seconds = Math.round(ms / 1000);
	if (seconds < 90) return `${seconds}s ago`;
	const minutes = Math.round(seconds / 60);
	if (minutes < 90) return `${minutes}m ago`;
	const hours = Math.round(minutes / 60);
	if (hours < 48) return `${hours}h ago`;
	return `${Math.round(hours / 24)}d ago`;
}

/** Countdown as `6h 28m` / `45m` / `<1m`. */
export function formatDuration(seconds: number): string {
	if (!Number.isFinite(seconds) || seconds <= 0) return "0m";
	const total = Math.floor(seconds);
	const hours = Math.floor(total / 3600);
	const minutes = Math.floor((total % 3600) / 60);
	if (hours > 0) return `${hours}h ${minutes}m`;
	if (minutes > 0) return `${minutes}m`;
	return "<1m";
}

const KIND_LABELS: Record<ModelKind, string> = {
	chat: "chat",
	image: "image",
	video: "video",
	embedding: "embedding",
};

export function kindLabel(kind: ModelKind): string {
	return KIND_LABELS[kind];
}

/** Price pair shown in the table: in/out per 1M, or per call for generators. */
export function pricePair(entry: CatalogModel): string {
	if (entry.free) return "free";
	// A model the gateway published no price for must not read as free.
	if (!entry.pricing) return "—";
	if (entry.pricing.quota === "calls") {
		const perCall = entry.pricing.perCallUsd;
		return perCall === undefined ? "—" : `${formatUsd(perCall)}/call`;
	}
	return `${formatUsd(entry.cost.input)} / ${formatUsd(entry.cost.output)}`;
}

/**
 * Context windows only describe chat models; generators have no request limit.
 * `~` marks a value that is not authoritative: a family-table estimate or a
 * floor inferred from the gateway's long-context pricing.
 */
function limitsLabel(entry: CatalogModel): string {
	if (entry.kind !== "chat") return "—";
	const context = formatTokens(entry.contextWindow);
	return entry.limits === "pricing" || entry.limits === "estimate" ? `${context}~` : context;
}

/** Short label for the limit source in the detail pane. */
function limitsSource(entry: CatalogModel): string {
	const from = entry.limitsFrom ? ` · ${entry.limitsFrom}` : "";
	switch (entry.limits) {
		case "config":
			return "a6api.json";
		case "catalog":
			return `pi catalog${from}`;
		case "pricing":
			return "gateway long-context tier";
		default:
			return entry.limitsFrom ? `pi catalog sibling${from}` : "family table";
	}
}

/** Levels pi can offer for this model, in pi's own order. */
const LEVEL_ORDER: readonly ModelThinkingLevel[] = ["off", "minimal", "low", "medium", "high", "xhigh", "max"];

/**
 * Levels pi will actually offer, mirroring `getSupportedThinkingLevels`: `null`
 * hides a level, and `xhigh`/`max` are opt-in — they need a mapped value, so a
 * level the catalog never mentions does not appear. The tests compare this with
 * pi's own function, so the two cannot drift apart silently.
 */
export function offeredLevels(levels: ThinkingLevelMap): ModelThinkingLevel[] {
	return LEVEL_ORDER.filter((level) => {
		const mapped = levels[level];
		if (mapped === null) return false;
		if (level === "xhigh" || level === "max") return mapped !== undefined;
		return true;
	});
}

/**
 * One line describing which levels pi offers and where they came from.
 * The list is what the picker shows, not the raw map: a level the model does
 * not map is not offered, so listing it would promise something pi hides.
 */
export function levelsLabel(entry: CatalogModel): string | undefined {
	if (entry.kind !== "chat" || !entry.reasoning) return undefined;
	const levels = entry.thinkingLevels;
	if (!levels) return "not published: no pi catalog entry, model stays without levels";
	const source =
		entry.levels === "config" ? "a6api.json" : `pi catalog${entry.levelsFrom ? ` · ${entry.levelsFrom}` : ""}`;
	const offered = offeredLevels(levels).map((level) => {
		const value = levels[level];
		return typeof value === "string" && value !== level ? `${level}→${value}` : level;
	});
	return `${offered.join(", ")} (${source})`;
}

function flagsLabel(entry: CatalogModel): string {
	const flags: string[] = [];
	if (entry.kind === "chat") {
		if (entry.reasoning) flags.push("R");
		if (entry.vision) flags.push("V");
	}
	if (entry.hidden) flags.push("hidden");
	if (entry.free) flags.push("free");
	return flags.join(" ");
}

/** Multipliers are ratios: trim the float noise the gateway's arithmetic leaves. */
function formatScale(value: number): string {
	return String(Number(value.toFixed(3)));
}

// ─── Table ───────────────────────────────────────────────────────────

/** Match a model by id, display name, or vendor, case-insensitively. */
export function matches(model: CatalogModel, filter: string): boolean {
	const needle = filter.trim().toLowerCase();
	if (needle.length === 0) return true;
	return (
		model.id.toLowerCase().includes(needle) ||
		model.name.toLowerCase().includes(needle) ||
		(model.vendor ?? "").toLowerCase().includes(needle) ||
		model.kind.includes(needle)
	);
}

export function filterModels(models: readonly CatalogModel[], filter: string): CatalogModel[] {
	return models.filter((model) => matches(model, filter));
}

function padRight(text: string, width: number): string {
	return text.length >= width ? text : text + " ".repeat(width - text.length);
}

function padLeft(text: string, width: number): string {
	return text.length >= width ? text : " ".repeat(width - text.length) + text;
}

/** Fixed-width table: id, in/out price, context, flags. */
export function tableLines(models: readonly CatalogModel[], filter = ""): string[] {
	const rows = filterModels(models, filter);
	if (rows.length === 0) return ["No models matched."];

	const idWidth = Math.min(38, Math.max(...rows.map((model) => model.id.length), 4));
	const priceWidth = Math.max(...rows.map((model) => pricePair(model).length), 9);
	const lines = [
		`${padRight("model", idWidth)}  ${padRight("in / out ($/1M)", priceWidth)}  ${padLeft("ctx", 6)}  flags`,
	];
	for (const model of rows) {
		const price = padRight(pricePair(model), priceWidth);
		lines.push(`${padRight(model.id, idWidth)}  ${price}  ${padLeft(limitsLabel(model), 6)}  ${flagsLabel(model)}`);
	}
	lines.push("", "R = reasoning, V = image input, ~ = estimated context window");
	return lines;
}

// ─── Details ─────────────────────────────────────────────────────────

function tierLines(cost: PricingCost): string[] {
	return cost.tiers.map(
		(tier) =>
			`  > ${formatTokens(tier.inputTokensAbove)} in: ${formatUsd(tier.input)} / ${formatUsd(tier.output)} per 1M`,
	);
}

function groupsLabel(entry: PricingEntry | undefined): string {
	if (!entry || entry.groups.length === 0) return "—";
	// `default` decides the public price, so it leads; the rest stay in gateway order.
	const ordered = [...entry.groups].sort((a, b) => (a === "default" ? -1 : b === "default" ? 1 : 0));
	const shown = ordered.slice(0, 3).join(", ");
	const extra = entry.groups.length > 3 ? `, +${entry.groups.length - 3}` : "";
	return `${entry.groups.length} · ${shown}${extra}`;
}

/** Detail block for one model. */
export function describeLines(model: CatalogModel): string[] {
	const row = (label: string, value: string): string => `  ${padRight(label, 10)}${value}`;
	const lines = [`${model.id} — ${model.name}`];
	lines.push(row("kind", `${kindLabel(model.kind)}${model.endpoints.length > 0 ? ` · ${model.endpoints.join(", ")}` : ""}`));
	if (model.vendor) lines.push(row("vendor", model.vendor));

	const perCall = model.pricing?.perCallUsd;
	if (model.free) {
		lines.push(row("price", "free (free token offer, $0)"));
	} else if (perCall !== undefined) {
		lines.push(row("price", `${formatUsd(perCall)} per call`));
	} else if (model.pricing) {
		lines.push(row("price", `${formatUsd(model.cost.input)} in / ${formatUsd(model.cost.output)} out per 1M`));
		if (model.cost.cacheRead > 0 || model.cost.cacheWrite > 0) {
			lines.push(
				row("cache", `read ${formatUsd(model.cost.cacheRead)} / write ${formatUsd(model.cost.cacheWrite)} per 1M`),
			);
		}
	} else {
		lines.push(row("price", "not published"));
	}

	const specs = model.pricing?.videoSpecs;
	if (specs) {
		lines.push(row("specs", Object.entries(specs).map(([spec, scale]) => `${spec} ×${formatScale(scale)}`).join(" · ")));
	}

	if (model.kind === "chat") {
		lines.push(
			row(
				"context",
				`${formatTokens(model.contextWindow)} (${limitsSource(model)}) · output ${formatTokens(model.maxTokens)}`,
			),
		);
		const levels = levelsLabel(model);
		if (levels) lines.push(row("thinking", levels));
		const tiers = tierLines(model.cost);
		if (tiers.length > 0) lines.push(row("long ctx", tiers[0]?.trim() ?? ""));
	}
	lines.push(row("groups", groupsLabel(model.pricing)));
	const flags = flagsLabel(model);
	if (flags) lines.push(row("flags", flags));
	if (!model.pricing && !model.free) lines.push(row("note", "no pricing entry: cost accounting stays at zero"));
	return lines;
}

// ─── Summary ─────────────────────────────────────────────────────────

export interface SummaryMeta {
	baseUrl: string;
	version?: string;
	groupRatio: number;
	fetchedAt?: number;
	now?: number;
}

export function summaryLines(catalog: readonly CatalogModel[], meta: SummaryMeta): string[] {
	const chat = chatModels(catalog).length;
	const count = (kind: ModelKind): number => catalog.filter((model) => model.kind === kind).length;
	const age = meta.fetchedAt === undefined ? undefined : (meta.now ?? Date.now()) - meta.fetchedAt;
	return [
		`${PROVIDER_NAME} · ${meta.baseUrl}`,
		`  models      ${catalog.length} · chat ${chat} · image ${count("image")} · video ${count("video")} · embedding ${count("embedding")}`,
		`  pricing     ${meta.version ? `v ${meta.version.slice(0, 12)}` : "unknown"} · default group ×${meta.groupRatio}`,
		`  snapshot    ${formatAge(age)} (GET /v1/models + GET /api/pricing)`,
	];
}

// ─── Free tokens ─────────────────────────────────────────────────────

function pad2(value: number): string {
	return String(value).padStart(2, "0");
}

/** Timestamp as Beijing wall time (UTC+8), the offer's reset timezone. */
function formatBeijing(seconds: number): string {
	const date = new Date((seconds + 8 * 3600) * 1000);
	return `${date.getUTCFullYear()}-${pad2(date.getUTCMonth() + 1)}-${pad2(date.getUTCDate())} ${pad2(date.getUTCHours())}:${pad2(date.getUTCMinutes())}`;
}

function freeLimitsLabel(limits: FreeLimits | undefined): string | undefined {
	if (!limits) return undefined;
	const parts: string[] = [];
	if (limits.dailyRequestLimit !== undefined) parts.push(`${limits.dailyRequestLimit} req/day`);
	if (limits.dailyTokenLimit !== undefined) parts.push(`${formatTokens(limits.dailyTokenLimit)} tok/day`);
	if (limits.dailyAttemptLimit !== undefined) parts.push(`${limits.dailyAttemptLimit} attempts/day`);
	if (parts.length === 0) return undefined;
	return `${parts.join(" · ")}${limits.timezone ? ` (${limits.timezone})` : ""}`;
}

function freeModelLabel(model: FreeModel): string {
	const details: string[] = [];
	if (model.dailyRequestLimit !== undefined && model.dailyRequestLimit > 0) {
		details.push(`${model.dailyRequestLimit} req/day`);
	}
	if (model.dailyTokenLimit !== undefined && model.dailyTokenLimit > 0) {
		details.push(`${formatTokens(model.dailyTokenLimit)} tok/day`);
	}
	if (model.budgetRemainingPercent !== undefined && model.hasBudget !== false) {
		details.push(`${Math.round(model.budgetRemainingPercent)}% budget left`);
	}
	if (model.endsAt !== undefined && model.endsAt > 0) {
		details.push(`ends ${formatBeijing(model.endsAt)} UTC+8`);
	}
	return [model.id, ...details].join(" · ");
}

export interface FreeSummaryMeta {
	baseUrl: string;
	fetchedAt?: number;
	now?: number;
}

/** Status block for `/a6api free`: offer state, limits, reset, models. */
export function freeSummaryLines(payload: FreePublic | undefined, meta: FreeSummaryMeta): string[] {
	const now = meta.now ?? Date.now();
	const row = (label: string, value: string): string => `  ${padRight(label, 12)}${value}`;
	const lines = [`A6API Free · ${meta.baseUrl}`];
	const age = meta.fetchedAt === undefined ? undefined : Math.max(0, now - meta.fetchedAt);
	if (!payload) {
		lines.push(row("offer", "never fetched (GET /api/free-token/public)"));
		lines.push(row("refresh", "/a6api free refresh"));
	} else {
		lines.push(
			row("offer", `${payload.enabled ? "enabled" : "disabled"} · snapshot ${formatAge(age)} (GET /api/free-token/public)`),
		);
	}
	lines.push(
		row("check-in", "manual: https://a6api.cc/#/free-token (daily check-in unlocks today's free models)"),
	);
	if (payload?.limits) {
		const limits = freeLimitsLabel(payload.limits);
		if (limits) lines.push(row("limits", limits));
		if (payload.limits.resetInSeconds !== undefined) {
			const elapsed = meta.fetchedAt === undefined ? 0 : (now - meta.fetchedAt) / 1000;
			const remaining = Math.max(0, payload.limits.resetInSeconds - elapsed);
			lines.push(row("resets", `${formatDuration(remaining)} (00:00 Beijing time)`));
		}
	}
	if (payload) {
		const active = activeFreeModels(payload);
		if (active.length === 0) lines.push(row("models", "none active"));
		for (const [index, model] of active.entries()) {
			lines.push(row(index === 0 ? "models" : "", freeModelLabel(model)));
		}
		const upcoming = payload.models.filter((model) => model.status !== "active");
		for (const model of upcoming) {
			lines.push(row("upcoming", `${model.id} · ${model.status}`));
		}
	}
	lines.push(row("key", "A6API_FREE_KEY, or /login → A6API Free API key"));
	lines.push(row("note", "the free key calls only the active free models; ordinary keys stay billed"));
	return lines;
}
