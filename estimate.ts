/**
 * Context windows, output limits, reasoning, and vision hints for gateway models.
 *
 * The gateway publishes no limits at all: `GET /v1/models` lists ids, and the
 * pricing payload has ratios only. pi needs a context window and an output
 * limit per chat model, so the extension resolves them in this order:
 *
 *   1. `~/.pi/agent/a6api.json` entry for the model (handled by the catalog),
 *   2. pi's own built-in catalog for the model's *vendor* — the same data pi
 *      uses for native providers, e.g. `anthropic/claude-sonnet-5`,
 *   3. the closest sibling in that vendor catalog (`gpt-5.6` → `gpt-5.6-sol`),
 *   4. the family table below,
 *   5. a conservative default.
 *
 * Only the vendor that owns the model id is consulted for limits: aggregator
 * catalogs (opencode, github-copilot, …) list foreign models with their own
 * limits, which are not a safe source for what the gateway routes to.
 *
 * Thinking levels work differently. The gateway never publishes them, so they
 * come from the same built-in catalog — but only from a *strict* match (same id,
 * date stamp or suffix trimmed) in any catalog, never from a sibling: a
 * neighbouring model's levels say nothing about this one.
 */

import { getBuiltinModels, getBuiltinProviders } from "@earendil-works/pi-ai/providers/all";
import type { OpenAICompletionsCompat, ThinkingLevelMap } from "@earendil-works/pi-ai";

export interface Limits {
	contextWindow: number;
	maxTokens: number;
}

/**
 * Thinking levels as the upstream vendor publishes them.
 *
 * The gateway itself says nothing about reasoning: `GET /v1/models` lists ids
 * only and `GET /api/pricing` carries ratios. pi's built-in catalog does record
 * the level map per model, so it is the only free source of truth — the same
 * source that already supplies context windows.
 */
export interface ThinkingProfile {
	/** Whether the upstream model reasons at all. */
	reasoning: boolean;
	/** pi level → provider value; undefined when the catalog records no levels. */
	levels?: ThinkingLevelMap;
	/** The catalog's wire-format hints for that same model, e.g. `thinkingFormat: "zai"`. */
	format?: OpenAICompletionsCompat;
	/** pi catalog provider the levels were read from, e.g. `anthropic`. */
	source: string;
}

/** Where a resolved limit came from, so the info command can label it. */
export interface ResolvedLimits {
	limits: Limits;
	/** True when the vendor catalog lists this exact model id. */
	exact: boolean;
	/** pi catalog provider the limits came from, e.g. `anthropic`. */
	source?: string;
	/** Thinking levels of the same model, when a catalog describes them. */
	thinking?: ThinkingProfile;
}

/** Model-id families and the pi catalog providers that own them. */
const VENDOR_PROVIDERS: { pattern: RegExp; providers: string[] }[] = [
	{ pattern: /^claude/, providers: ["anthropic"] },
	{ pattern: /^(gpt|o\d|codex)/, providers: ["openai", "azure", "openai-codex"] },
	{ pattern: /^gemini/, providers: ["google", "google-vertex"] },
	{ pattern: /^deepseek/, providers: ["deepseek"] },
	{ pattern: /^(kimi|moonshot)/, providers: ["moonshotai", "moonshotai-cn", "kimi-coding"] },
	{ pattern: /^glm/, providers: ["zai", "zai-coding-cn"] },
	{ pattern: /^qwen/, providers: ["qwen-token-plan", "qwen-token-plan-cn", "qwen-token-plan-individual"] },
	{ pattern: /^minimax/, providers: ["minimax", "minimax-cn"] },
	{ pattern: /^grok/, providers: ["xai"] },
	{
		pattern: /^mimo/,
		providers: ["xiaomi", "xiaomi-token-plan", "xiaomi-token-plan-cn", "xiaomi-token-plan-ams", "xiaomi-token-plan-sgp"],
	},
	{ pattern: /^(muse|llama)/, providers: ["meta"] },
];

/** Vendor suffixes that do not change the underlying model. */
const VARIANT_SUFFIXES = [
	"preview",
	"latest",
	"exp",
	"experimental",
	"reasoning",
	"non-reasoning",
	"build-fast",
	"chat-latest",
	"vision-exp",
	"extra-low",
	"high",
	"medium",
	"low",
	"chat",
];

function normalize(id: string): string {
	return id
		.toLowerCase()
		.replace(/[._]/g, "-")
		.replace(/-+/g, "-")
		// Vendored ids carry their host as a path: `deepseek-ai/DeepSeek-V4.1-Flash`.
		.replace(/^[a-z0-9-]+\//, "");
}

/** Drop date stamps and variant suffixes: `deepseek-v4.1-flash-1017` → `deepseek-v4-1-flash`. */
function trimmed(id: string): string {
	let key = normalize(id);
	for (;;) {
		const before = key;
		key = key.replace(/-\d{4}$/, "");
		const suffix = VARIANT_SUFFIXES.find((value) => key.endsWith(`-${value}`));
		if (suffix) key = key.slice(0, -(suffix.length + 1));
		if (key === before) return key;
	}
}

function segments(id: string): string[] {
	return normalize(id).split("-").filter((part) => part.length > 0);
}

/** Longest shared leading run of segments; the vendor name alone does not count. */
function sharedPrefix(a: string[], b: string[]): number {
	let index = 0;
	while (index < a.length && index < b.length && a[index] === b[index]) index += 1;
	return index;
}

interface CatalogEntry extends Limits {
	reasoning: boolean;
	levels?: ThinkingLevelMap;
	format?: OpenAICompletionsCompat;
}

interface VendorCatalog {
	provider: string;
	byId: Map<string, CatalogEntry>;
}

let vendorCatalogs: VendorCatalog[] | undefined;

/** Lazily index pi's built-in catalog by provider; ~1k models, built once per process. */
function catalogs(): VendorCatalog[] {
	if (vendorCatalogs) return vendorCatalogs;
	const built: VendorCatalog[] = [];
	try {
		for (const provider of getBuiltinProviders()) {
			const byId = new Map<string, CatalogEntry>();
			for (const model of getBuiltinModels(provider)) {
				if (model.type !== undefined && model.type !== "chat") continue;
				byId.set(normalize(model.id), {
					contextWindow: model.contextWindow,
					maxTokens: Math.min(model.maxTokens ?? model.contextWindow, model.contextWindow),
					reasoning: model.reasoning,
					levels: model.thinkingLevelMap,
					format: thinkingFormatOf(model),
				});
			}
			built.push({ provider, byId });
		}
	} catch {
		// A broken or partial catalog must not break model registration.
		vendorCatalogs = [];
		return vendorCatalogs;
	}
	vendorCatalogs = built;
	return vendorCatalogs;
}

function providersFor(id: string): string[] | undefined {
	const lower = id.toLowerCase();
	const family = VENDOR_PROVIDERS.find((entry) => entry.pattern.test(lower));
	return family?.providers;
}

/**
 * Strict catalog lookup: the same model id, optionally with a date stamp or a
 * variant suffix trimmed. No sibling extrapolation — levels of a neighbouring
 * model say nothing reliable about this one.
 *
 * `order` is tried twice: every provider for the normalized id first, then for
 * the trimmed one, so an exact hit late in the list beats a fuzzy hit early.
 */
function strictMatch(
	id: string,
	order: readonly string[],
	pick: (entry: CatalogEntry) => boolean,
): { entry: CatalogEntry; source: string } | undefined {
	const key = normalize(id);
	const looseKey = trimmed(id);
	for (const provider of order) {
		const entry = catalogs().find((catalog) => catalog.provider === provider)?.byId.get(key);
		if (entry && pick(entry)) return { entry, source: provider };
	}
	if (looseKey === key) return undefined;
	for (const provider of order) {
		const entry = catalogs().find((catalog) => catalog.provider === provider)?.byId.get(looseKey);
		if (entry && pick(entry)) return { entry, source: provider };
	}
	return undefined;
}

/** Vendor catalog first, then every other catalog — a host still names the same model. */
function thinkingProviders(id: string): string[] {
	const vendor = providersFor(id) ?? [];
	const all = catalogs().map((catalog) => catalog.provider);
	return [...vendor, ...all.filter((provider) => !vendor.includes(provider))];
}

/**
 * Limits from pi's built-in catalog for the vendor that owns `id`.
 * Exact ids win; otherwise the closest sibling in the same vendor catalog.
 */
export function vendorCatalogLimits(id: string): ResolvedLimits | undefined {
	const providers = providersFor(id);
	if (!providers) return undefined;
	const key = normalize(id);
	const looseKey = trimmed(id);
	const idSegments = segments(id);

	// Exact and suffix-trimmed matches first: the same model, whatever its alias.
	for (const provider of providers) {
		const catalog = catalogs().find((entry) => entry.provider === provider);
		if (!catalog) continue;
		const exact = catalog.byId.get(key);
		if (exact) return { ...resolved(exact, provider, true), thinking: thinkingFor(id) };
		const loose = catalog.byId.get(looseKey);
		if (loose) return { ...resolved(loose, provider, false), thinking: thinkingFor(id) };
	}

	// No alias: take the sibling sharing the longest run of id segments, e.g.
	// `gpt-5.6` → `gpt-5.6-sol`, `claude-mythos-5` → the Claude 5 generation.
	// Closest sibling wins: longest shared prefix, then the shortest catalog id
	// (the more specific model), then the earlier provider in the vendor list.
	let best: { entry: CatalogEntry; source: string; shared: number; length: number } | undefined;
	for (const provider of providers) {
		const catalog = catalogs().find((entry) => entry.provider === provider);
		if (!catalog) continue;
		for (const [catalogId, entry] of catalog.byId) {
			const shared = sharedPrefix(idSegments, segments(catalogId));
			// One segment is just the vendor or family name: too weak to extrapolate.
			if (shared < 2) continue;
			const length = catalogId.length;
			if (!best || shared > best.shared || (shared === best.shared && length < best.length)) {
				best = { entry, source: provider, shared, length };
			}
		}
	}
	// Levels are not extrapolated from a sibling: only limits are.
	return best ? { ...resolved(best.entry, best.source, false), thinking: thinkingFor(id) } : undefined;
}

function resolved(entry: CatalogEntry, source: string, exact: boolean): ResolvedLimits {
	const limits: Limits = { contextWindow: entry.contextWindow, maxTokens: entry.maxTokens };
	return { limits, exact, source };
}

/**
 * Wire-format hints worth carrying over, and nothing else.
 *
 * The catalog entry belongs to a native host, so its `maxTokensField`, caching,
 * routing and header flags describe that host's API, not the gateway's. Only the
 * two fields that decide how a thinking level is encoded are portable.
 */
function thinkingFormatOf(model: { compat?: OpenAICompletionsCompat }): OpenAICompletionsCompat | undefined {
	const compat = model.compat;
	if (!compat) return undefined;
	const format: OpenAICompletionsCompat = {};
	if (compat.thinkingFormat !== undefined) format.thinkingFormat = compat.thinkingFormat;
	if (compat.supportsThinkingTokenBudget === true) format.supportsThinkingTokenBudget = true;
	return Object.keys(format).length > 0 ? format : undefined;
}

/**
 * Thinking levels for `id`, from the strict catalog match that has them.
 * A host catalog may describe the model without levels; keep looking, then fall
 * back to its bare `reasoning` flag.
 */
export function vendorCatalogThinking(id: string): ThinkingProfile | undefined {
	const order = thinkingProviders(id);
	const withLevels = strictMatch(id, order, (entry) => entry.levels !== undefined);
	if (withLevels) {
		return {
			reasoning: withLevels.entry.reasoning,
			levels: portableLevels(withLevels.entry.levels),
			format: withLevels.entry.format,
			source: withLevels.source,
		};
	}
	const bare = strictMatch(id, order, (entry) => entry.reasoning);
	return bare ? { reasoning: bare.entry.reasoning, source: bare.source } : undefined;
}

/**
 * Level values that survive a change of host.
 *
 * A catalog entry belongs to one host, and its `off` string is that host's
 * private value (`"none"` for OpenAI, `"off"` for Ant Ling). The gateway routes
 * to whatever upstream it likes, so a mapped `off` is dropped rather than
 * forwarded: with no value pi sends nothing, and the upstream keeps its own
 * default. `null` stays as it is — that is the host saying thinking cannot be
 * disabled, which holds for the model wherever it runs.
 */
function portableLevels(levels: ThinkingLevelMap | undefined): ThinkingLevelMap | undefined {
	if (!levels) return undefined;
	const portable: ThinkingLevelMap = { ...levels };
	if (typeof portable.off === "string") delete portable.off;
	return portable;
}

/** Memoised per id: the model list is rebuilt on every catalog refresh. */
const thinkingCache = new Map<string, ThinkingProfile | undefined>();

function thinkingFor(id: string): ThinkingProfile | undefined {
	if (thinkingCache.has(id)) return thinkingCache.get(id);
	const profile = vendorCatalogThinking(id);
	thinkingCache.set(id, profile);
	return profile;
}

const FAMILIES: { pattern: RegExp; limits: Limits }[] = [
	{ pattern: /^claude-/, limits: { contextWindow: 200_000, maxTokens: 64_000 } },
	{ pattern: /^gemini-/, limits: { contextWindow: 1_048_576, maxTokens: 65_536 } },
	{ pattern: /^gpt-[56](?:[.-]|$)/, limits: { contextWindow: 400_000, maxTokens: 128_000 } },
	{ pattern: /^gpt-4\.1/, limits: { contextWindow: 1_047_576, maxTokens: 32_768 } },
	{ pattern: /^gpt-4o/, limits: { contextWindow: 128_000, maxTokens: 16_384 } },
	{ pattern: /^deepseek-v4/i, limits: { contextWindow: 200_000, maxTokens: 65_536 } },
	{ pattern: /^deepseek-/, limits: { contextWindow: 131_072, maxTokens: 32_768 } },
	{ pattern: /^grok-/, limits: { contextWindow: 256_000, maxTokens: 32_768 } },
	{ pattern: /^kimi-/, limits: { contextWindow: 256_000, maxTokens: 32_768 } },
	{ pattern: /^moonshot/, limits: { contextWindow: 262_144, maxTokens: 32_768 } },
	{ pattern: /^qwen/, limits: { contextWindow: 262_144, maxTokens: 32_768 } },
	{ pattern: /^glm-/, limits: { contextWindow: 200_000, maxTokens: 128_000 } },
	{ pattern: /^minimax-/, limits: { contextWindow: 204_800, maxTokens: 32_768 } },
	{ pattern: /^mimo-/, limits: { contextWindow: 262_144, maxTokens: 32_768 } },
	{ pattern: /^muse-/, limits: { contextWindow: 262_144, maxTokens: 32_768 } },
	{ pattern: /^longcat/i, limits: { contextWindow: 131_072, maxTokens: 32_768 } },
	{ pattern: /^step-/, limits: { contextWindow: 131_072, maxTokens: 32_768 } },
	{ pattern: /^hy\d/i, limits: { contextWindow: 131_072, maxTokens: 32_768 } },
];

/** Used when neither the catalog nor a family matches: safe for any upstream. */
export const DEFAULT_LIMITS: Limits = { contextWindow: 131_072, maxTokens: 32_768 };

/** Family-table estimate for a model id: the first matching family wins. */
export function estimateLimits(id: string): Limits {
	for (const family of FAMILIES) {
		if (family.pattern.test(id)) return { ...family.limits };
	}
	return { ...DEFAULT_LIMITS };
}

/** Families the gateway proxies for models that cannot think: everything else can. */
const NON_REASONING = [
	/^gpt-4o/,
	/^gpt-4-turbo/,
	/-non-reasoning$/,
	/-chat-latest$/,
	/embedding/i,
	/^codex-auto-review$/,
];

/** Whether a model is expected to emit reasoning while answering. */
export function looksReasoning(id: string): boolean {
	return !NON_REASONING.some((pattern) => pattern.test(id));
}

/** Families that accept image input through the gateway's OpenAI endpoint. */
const VISION = [
	/^claude-/,
	/^gemini-/,
	/^gpt-[456]/,
	/^gpt-4o/,
	/^grok-/,
	/-vision/i,
	/omni/i,
	/^qwen.*-vl/i,
	/^mimo-v/i,
];

export function looksVision(id: string): boolean {
	return VISION.some((pattern) => pattern.test(id));
}
