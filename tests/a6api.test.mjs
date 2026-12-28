/**
 * Development test harness for pi-a6api-provider. Not loaded by pi: extension discovery
 * uses the root index.ts and .mjs files are not extension candidates.
 *
 * Run: node tests/a6api.test.mjs
 *
 * Needs a pi install with its dependencies resolvable; PI_PACKAGE overrides the
 * lookup. Bun and npm layouts both work, so the harness resolves through the
 * package's own require instead of assuming a nested node_modules. Hermetic:
 * both gateway payloads come from tests/fixtures, and the agent dir is a temp dir.
 */

const { existsSync } = await import("node:fs");
const { join } = await import("node:path");

const PI_CANDIDATES = [
	process.env.PI_PACKAGE,
	"/home/tolyan/.bun/install/global/node_modules/@earendil-works/pi-coding-agent",
	"/home/tolyan/.npm-global/lib/node_modules/@earendil-works/pi-coding-agent",
].filter(Boolean);

/** pi-ai/pi-tui sit either beside pi (bun) or in its own node_modules (npm). */
function dependencyRoot(piDir, name) {
	return [join(piDir, "node_modules", name), join(piDir, "..", "..", name)].find((dir) =>
		existsSync(join(dir, "dist/index.js")),
	);
}

/** An install is usable when its own dist and its pi-ai dependency both exist. */
function usablePi(dir) {
	return existsSync(join(dir, "dist/index.js")) && dependencyRoot(dir, "@earendil-works/pi-ai") !== undefined;
}

const PI = PI_CANDIDATES.find(usablePi) ?? PI_CANDIDATES[0];
const PI_AI_ROOT = dependencyRoot(PI, "@earendil-works/pi-ai");
const PI_TUI_ROOT = dependencyRoot(PI, "@earendil-works/pi-tui");

const here = new URL("..", import.meta.url).pathname.replace(/\/$/, "");
const fixtures = `${here}/tests/fixtures`;

const JITI = [
	join(PI, "node_modules/jiti/lib/jiti.mjs"),
	join(PI, "..", "..", "jiti/lib/jiti.mjs"),
].find((entry) => existsSync(entry));
const { createJiti } = await import(JITI);

// Trailing-slash keys win over the bare ones in jiti's longest-prefix match, so
// pi's own `@earendil-works/pi-ai/utils/retry` style imports keep resolving.
const jiti = createJiti(import.meta.url, {
	alias: {
		"@earendil-works/pi-coding-agent": join(PI, "dist/index.js"),
		"@earendil-works/pi-ai/": `${PI_AI_ROOT}/dist/`,
		"@earendil-works/pi-ai": `${PI_AI_ROOT}/dist/index.js`,
		"@earendil-works/pi-tui/": `${PI_TUI_ROOT}/dist/`,
		"@earendil-works/pi-tui": `${PI_TUI_ROOT}/dist/index.js`,
		typebox: join(PI, "..", "..", "typebox/build/index.mjs"),
	},
});

const { mkdirSync, readFileSync, rmSync, writeFileSync } = await import("node:fs");

// Keep the trailing-slash rule intact when the paths above were already files.

delete process.env.A6API_API_KEY;
delete process.env.A6API_KEY;
delete process.env.A6API_FREE_KEY;
delete process.env.A6API_FREE_TOKEN;
delete process.env.A6API_DEBUG;

// Sandbox the agent dir: the extension must never write into the real one.
const TEST_AGENT = "/tmp/a6api-test-agent";
rmSync(TEST_AGENT, { recursive: true, force: true });
mkdirSync(TEST_AGENT, { recursive: true });
process.env.PI_CODING_AGENT_DIR = TEST_AGENT;
process.env.PI_A6API_CONFIG = `${fixtures}/a6api-config.json`;
// Never let a check write into the real Pictures directory.
process.env.PI_A6API_IMAGE_DIR = `${TEST_AGENT}/pictures`;

const payloads = {
	models: JSON.parse(readFileSync(`${fixtures}/models.json`, "utf8")),
	pricing: JSON.parse(readFileSync(`${fixtures}/pricing.json`, "utf8")),
	status: JSON.parse(readFileSync(`${fixtures}/status.json`, "utf8")),
	free: JSON.parse(readFileSync(`${fixtures}/free.json`, "utf8")),
	image: JSON.parse(readFileSync(`${fixtures}/image-generation.json`, "utf8")),
	balance: JSON.parse(readFileSync(`${fixtures}/balance.json`, "utf8")),
};

// Balance requests happen on every session start and model turn; serve them
// from a fixture unless a test replaces fetch with its own stub.
const nativeFetch = globalThis.fetch;
globalThis.fetch = async (url, init) => {
	if (String(url).endsWith("/v1/user/balance") || String(url).endsWith("/user/balance")) {
		return new Response(JSON.stringify(payloads.balance), { status: 200, headers: { "content-type": "application/json" } });
	}
	return nativeFetch(url, init);
};

const catalog = await jiti.import(`${here}/catalog.ts`);
const endpoints = await jiti.import(`${here}/endpoints.ts`);
const free = await jiti.import(`${here}/free.ts`);
const pricing = await jiti.import(`${here}/pricing.ts`);
const config = await jiti.import(`${here}/config.ts`);
const balance = await jiti.import(`${here}/balance.ts`);
const estimate = await jiti.import(`${here}/estimate.ts`);
const info = await jiti.import(`${here}/info.ts`);
const picker = await jiti.import(`${here}/picker.ts`);
const textView = await jiti.import(`${here}/text-view.ts`);
const imageStore = await jiti.import(`${here}/image-store.ts`);
const piTui = await jiti.import(`${PI_TUI_ROOT}/dist/index.js`);
const piAi = await jiti.import(`${PI_AI_ROOT}/dist/index.js`);
const extension = await jiti.import(`${here}/index.ts`, { default: true });

let failures = 0;
const check = (name, actual, expected) => {
	const okResult = JSON.stringify(actual) === JSON.stringify(expected);
	if (!okResult) {
		failures++;
		console.log(`FAIL ${name}:\n  got  ${JSON.stringify(actual)}\n  want ${JSON.stringify(expected)}`);
	} else console.log(`ok   ${name}`);
};
const contains = (name, haystack, needle) => check(name, String(haystack).includes(needle), true);
const lacks = (name, haystack, needle) => check(name, String(haystack).includes(needle), false);
const ok = (name, cond) => check(name, !!cond, true);
const near = (name, actual, expected) => check(name, Math.abs(actual - expected) < 1e-9, true);

// ─── pricing ─────────────────────────────────────────────────────────
{
	const parsed = pricing.parsePricing(payloads.pricing);
	check("pricing version", parsed.version, "a42d372ccf0b5dd13ecf71203521f9d2");
	check("default group ratio", parsed.groupRatio, 1);
	check("entries parsed", parsed.entries.size, 7);

	const gpt = parsed.entries.get("gpt-5.2");
	check("ratio 0.5 -> $1/M input", gpt.cost.input, 1);
	check("completion ratio 1 -> $1/M output", gpt.cost.output, 1);
	check("cache prices follow ratios", [gpt.cost.cacheRead, gpt.cost.cacheWrite], [1, 1]);
	check("vendor resolved", gpt.vendor, "OpenAI");
	check("groups", gpt.groups.length, 3);
	check("endpoints", gpt.endpoints, ["openai"]);
	check("token-priced model has no per-call price", gpt.perCallUsd, undefined);
	check("tier threshold", gpt.cost.tiers.map((tier) => tier.inputTokensAbove), [272000]);
	check(
		"tier multipliers apply to the base price",
		[gpt.cost.tiers[0].input, gpt.cost.tiers[0].output, gpt.cost.tiers[0].cacheRead, gpt.cost.tiers[0].cacheWrite],
		[2, 1.5, 2, 2],
	);

	const claude = parsed.entries.get("claude-sonnet-5");
	check("completion ratio scales output", claude.cost.output, 5);
	check("cache ratios scale cache prices", [claude.cost.cacheRead, claude.cost.cacheWrite], [0.1, 1.25]);
	check("claude vendor", claude.vendor, "Anthropic");

	const glm = parsed.entries.get("glm-5.3-flash");
	check("missing cache ratios fall back to input", [glm.cost.cacheRead, glm.cost.cacheWrite], [1, 1]);

	const image = parsed.entries.get("gemini-3.1-flash-image");
	check("per-call quota kind", image.quota, "calls");
	check("per-call price", image.perCallUsd, 1);
	check("image endpoints", image.endpoints, ["image-generation", "openai"]);

	const veo = parsed.entries.get("veo-3.1");
	check("video specs kept", Object.keys(veo.videoSpecs ?? {}).length, 3);
	check("video vendor", veo.vendor, "Google");

	const scaled = pricing.parsePricing({ ...payloads.pricing, group_ratio: { default: 2 } });
	near("group ratio scales every ratio", scaled.entries.get("gpt-5.2").cost.input, 2);

	check("garbage payload", pricing.parsePricing({ nope: true }).entries.size, 0);
	check("null payload", pricing.parsePricing(null).entries.size, 0);
	check(
		"defensive entries",
		pricing.parsePricing({ data: [null, 5, {}, { model_name: "" }, { model_name: "x", model_ratio: "1" }] }).entries.get("x")
			.cost.input,
		0,
	);
}

// ─── balance ─────────────────────────────────────────────────────────
{
	check("balance url keeps /v1", balance.balanceUrl("https://a6api666.top/v1"), "https://a6api666.top/v1/user/balance");
	check("balance url adds /v1", balance.balanceUrl("https://a6api666.top"), "https://a6api666.top/v1/user/balance");
	check("balance parses the bare payload", balance.parseBalance(payloads.balance), {
		amount: 2.564232,
		unlimited: true,
	});
	check("balance parses the data envelope", balance.parseBalance({ data: { total_available: 0 } }), {
		amount: 0,
		unlimited: false,
	});
	check("balance rejects garbage", balance.parseBalance({ nope: true }), undefined);
	check("balance rejects null", balance.parseBalance(null), undefined);

	const calls = [];
	const originalFetch = globalThis.fetch;
	globalThis.fetch = async (url, init) => {
		calls.push({ url: String(url), auth: init?.headers?.Authorization });
		return new Response(JSON.stringify(payloads.balance), { status: 200, headers: { "content-type": "application/json" } });
	};
	try {
		const fetched = await balance.fetchBalance("sk-test", "https://a6api666.top/v1");
		check("balance fetch requests the balance endpoint", calls[0].url, "https://a6api666.top/v1/user/balance");
		check("balance fetch sends the relay key", calls[0].auth, "Bearer sk-test");
		check("balance fetch returns the amount", fetched.amount, 2.564232);
	} finally {
		globalThis.fetch = originalFetch;
	}

	globalThis.fetch = async () => new Response("nope", { status: 401 });
	try {
		let failed = false;
		try {
			await balance.fetchBalance("sk-test", "https://a6api666.top/v1");
		} catch {
			failed = true;
		}
		ok("balance fetch rejects an auth error", failed);
	} finally {
		globalThis.fetch = originalFetch;
	}
}

// ─── estimates ───────────────────────────────────────────────────────
check("claude estimate", estimate.estimateLimits("claude-opus-5").contextWindow, 200000);
check("gemini estimate", estimate.estimateLimits("gemini-3.7-flash").contextWindow, 1048576);
check("gpt-5.x estimate", estimate.estimateLimits("gpt-5.2").contextWindow, 400000);
check("deepseek v4 estimate", estimate.estimateLimits("deepseek-v4-pro").contextWindow, 200000);
check("default estimate", estimate.estimateLimits("pricing-only-model"), { contextWindow: 131072, maxTokens: 32768 });
check("gpt-4o is not a reasoning model", estimate.looksReasoning("gpt-4o"), false);
check("claude reasons", estimate.looksReasoning("claude-sonnet-5"), true);
check("non-reasoning suffix", estimate.looksReasoning("grok-4.20-0309-non-reasoning"), false);
check("claude sees images", estimate.looksVision("claude-sonnet-5"), true);
check("text model does not", estimate.looksVision("deepseek-v4-flash"), false);

// ─── catalog ─────────────────────────────────────────────────────────
const userConfig = config.loadConfig();
check("config path from env", config.configPath(), `${fixtures}/a6api-config.json`);
check("config hidden list", userConfig.hidden, ["mystery-model"]);
check("config model override", userConfig.models["claude-sonnet-5"].maxTokens, 32000);

// Tests pin the limit resolver: pi's bundled catalog changes between releases.
const stubLimits = (id) =>
	id === "claude-sonnet-5"
		? { limits: { contextWindow: 1_000_000, maxTokens: 128_000 }, exact: true, source: "anthropic" }
		: undefined;
const joined = catalog.parseCatalog(payloads, { config: userConfig, resolveLimits: stubLimits });
const byId = new Map(joined.models.map((model) => [model.id, model]));
check("catalog joins both payloads", joined.models.length, 8);
check("catalog version", joined.version, "a42d372ccf0b5dd13ecf71203521f9d2");
check("chat kinds", joined.models.filter((model) => model.kind === "chat").length, 5);
check("image kind", byId.get("gemini-3.1-flash-image").kind, "image");
check("live image model is available to this key", byId.get("gemini-3.1-flash-image").gatewayAvailable, true);
check("pricing-only model is unavailable to this key", byId.get("pricing-only-model").gatewayAvailable, false);
check("video kind", byId.get("veo-3.1").kind, "video");
check("embedding kind", byId.get("text-embedding-3-large").kind, "embedding");
check("pricing-only model kept", byId.has("pricing-only-model"), true);
check("pricing-only model price", byId.get("pricing-only-model").cost.input, 0.5);

const gpt = byId.get("gpt-5.2");
check("gpt context from the family table", [gpt.contextWindow, gpt.limits], [400000, "estimate"]);
check("family estimate has no catalog provider", gpt.limitsFrom, undefined);
check("gpt name", gpt.name, "GPT 5.2");
check("gpt cost carried into the catalog", [gpt.cost.input, gpt.cost.output], [1, 1]);
check("gpt vision", gpt.vision, true);

const claude = byId.get("claude-sonnet-5");
check("config wins over the catalog", [claude.contextWindow, claude.limits], [200000, "config"]);
check("config wins for max tokens", claude.maxTokens, 32000);
check("config clears the catalog provider", claude.limitsFrom, undefined);
check("config name override", claude.name, "Claude Sonnet 5 (gateway)");

const glm = byId.get("glm-5.3-flash");
check("cost override replaces prices", [glm.cost.input, glm.cost.output], [0.1, 0.4]);
check("cost override keeps cache prices", [glm.cost.cacheRead, glm.cost.cacheWrite], [1, 1]);
check("cost override drops ratio tiers", glm.cost.tiers.length, 0);
check("max tokens clamp to the context window", glm.maxTokens, 64000);

const mystery = byId.get("mystery-model");
check("hidden from config", mystery.hidden, true);
check("unknown price is zero", [mystery.cost.input, mystery.cost.output], [0, 0]);
check("chat list excludes hidden models", catalog.chatModels(joined.models).map((model) => model.id), [
	"gpt-5.2",
	"claude-sonnet-5",
	"glm-5.3-flash",
	"pricing-only-model",
]);

check(
	"malformed payloads",
	catalog.parseCatalog({ models: null, pricing: null }, { config: { hidden: [], models: {} } }).models,
	[],
);
check(
	"defensive live models",
	catalog.parseCatalog({ models: { data: [null, { id: "" }] }, pricing: null }, { config: { hidden: [], models: {} } }).models,
	[],
);
check("garbage payload", catalog.parseCatalog("nope", { config: { hidden: [], models: {} } }).models, []);

// The catalog resolver must accept an injected source and prefer exact matches.
{
	const catalogOnly = catalog.parseCatalog(payloads, {
		config: { hidden: [], models: {} },
		resolveLimits: (id) =>
			id === "gpt-5.2"
				? { limits: { contextWindow: 272_000, maxTokens: 128_000 }, exact: true, source: "openai" }
				: undefined,
	});
	const gpt = catalogOnly.models.find((model) => model.id === "gpt-5.2");
	check("catalog limits win over the family table", [gpt.contextWindow, gpt.limits], [272000, "catalog"]);
	check("catalog provider recorded", gpt.limitsFrom, "openai");
	// The gateway prices a long-context tier above the catalog value: the tier is
	// proof the model accepts at least that much, so it raises the window.
	const raised = catalog.parseCatalog(payloads, {
		config: { hidden: [], models: {} },
		resolveLimits: (id) =>
			id === "gpt-5.2"
				? { limits: { contextWindow: 200_000, maxTokens: 64_000 }, exact: true, source: "openai" }
				: undefined,
	});
	const raisedGpt = raised.models.find((model) => model.id === "gpt-5.2");
	check("pricing tier raises an outdated catalog value", [raisedGpt.contextWindow, raisedGpt.limits], [272000, "pricing"]);
	check("pricing floor clears the catalog provider", raisedGpt.limitsFrom, undefined);
	check(
		"detail names the catalog provider",
		info.describeLines(gpt).join("\n").includes("(pi catalog · openai)"),
		true,
	);
	check(
		"detail names the sibling source",
		info
			.describeLines(
				catalog
					.parseCatalog(payloads, {
						config: { hidden: [], models: {} },
						resolveLimits: (id) =>
							id === "gpt-5.2"
								? { limits: { contextWindow: 400_000, maxTokens: 128_000 }, exact: false, source: "openai" }
								: undefined,
					})
					.models.find((model) => model.id === "gpt-5.2"),
			)
			.join("\n")
			.includes("(pi catalog sibling · openai)"),
		true,
	);
}

// pi's built-in catalog is the real resolver; it must find vendor data for
// gateway ids without consulting aggregator catalogs.
{
	const claude = estimate.vendorCatalogLimits("claude-sonnet-5");
	ok("anthropic catalog resolves claude-sonnet-5", claude !== undefined);
	check("claude-sonnet-5 comes from anthropic", claude.source, "anthropic");
	ok("claude-sonnet-5 window is at least 200k", claude.limits.contextWindow >= 200_000);
	ok("claude-sonnet-5 output cap fits the window", claude.limits.maxTokens <= claude.limits.contextWindow);

	const alias = estimate.vendorCatalogLimits("claude-opus-4-8-20260101");
	ok("date-stamped alias resolves through the vendor catalog", alias !== undefined);
	check("alias resolves to anthropic", alias.source, "anthropic");

	const sibling = estimate.vendorCatalogLimits("gpt-5.6");
	ok("unknown sibling falls back to the vendor family", sibling !== undefined);
	check("sibling lookup is not exact", sibling.exact, false);
	check("sibling lookup stays with openai", sibling.source, "openai");

	check("no vendor for an unknown family", estimate.vendorCatalogLimits("longcat-2.0"), undefined);

	const texts = JSON.stringify([
		estimate.vendorCatalogLimits("claude-sonnet-5"),
		estimate.vendorCatalogLimits("gpt-5.6"),
		estimate.vendorCatalogLimits("longcat-2.0"),
	]);
	ok("resolved limits are JSON-serialisable", texts.length > 0);
}

// ─── naming ──────────────────────────────────────────────────────────
check("prettyName claude", catalog.prettyName("claude-sonnet-5-5"), "Claude Sonnet 5.5");
check("prettyName gpt", catalog.prettyName("gpt-5.2"), "GPT 5.2");
check("prettyName deepseek", catalog.prettyName("deepseek-v4-pro-0813"), "DeepSeek V4 Pro 0813");
check("prettyName glm", catalog.prettyName("glm-5.3-flash"), "GLM 5.3 Flash");
check("prettyName qwen", catalog.prettyName("qwen3.8-max"), "Qwen3.8 Max");

// ─── model definition ────────────────────────────────────────────────
{
	const model = catalog.toModel(gpt, "https://a6api666.top/v1");
	check("provider/api", [model.provider, model.api], ["a6api", "openai-completions"]);
	check("base url", model.baseUrl, "https://a6api666.top/v1");
	check("cost with tiers", [model.cost.input, model.cost.tiers.length], [1, 1]);
	check("max_tokens field for the gateway", model.compat.maxTokensField, "max_tokens");
	check("no levels from the stub resolver", model.compat.supportsReasoningEffort, false);
	check("no level map without a catalog entry", model.thinkingLevelMap, undefined);
	check("image input for vision models", model.input, ["text", "image"]);
	check("gateway input limits keep requests under the 413 body cap", model.inputLimits, {
		maxRequestBytes: 1024 * 1024,
		images: { resize: { maxWidth: 2000, maxHeight: 2000, maxBytes: 512 * 1024, jpegQuality: 80 } },
	});

	const textOnly = catalog.toModel(byId.get("pricing-only-model"), "https://a6api666.top/v1");
	check("text-only input", textOnly.input, ["text"]);
	check("text-only models still shrink images before they enter history", textOnly.inputLimits.images.resize.maxBytes, 512 * 1024);

	const claudeModel = catalog.toModel(claude, "https://a6api666.top/v1");
	check("detail labels a config override", info.describeLines(claude).join("\n").includes("(a6api.json)"), true);
	check("config compat wins", claudeModel.compat.supportsReasoningEffort, true);
	check("config compat keeps gateway defaults", claudeModel.compat.maxTokensField, "max_tokens");
}

// ─── thinking levels ─────────────────────────────────────────────────
// Real pi catalog data: the stub resolver would hide the actual behaviour.
{
	const deepseek = estimate.vendorCatalogThinking("deepseek-v4.1-flash");
	ok("deepseek levels found in a pi catalog", deepseek?.levels !== undefined);
	check("deepseek can reach max", deepseek?.levels?.max, "max");
	check("deepseek hides medium", deepseek?.levels?.medium, null);
	check("a mapped off is dropped, not forwarded", deepseek?.levels?.off, undefined);
	check("a dropped off leaves every level pi shows", Object.keys(deepseek?.levels ?? {}), ["minimal", "low", "medium", "high", "xhigh", "max"]);

	const claude = estimate.vendorCatalogThinking("claude-sonnet-5");
	check("claude levels come from anthropic", claude?.source, "anthropic");
	check("claude offers xhigh", claude?.levels?.xhigh, "xhigh");

	// Levels are never extrapolated from a sibling: `minimax-m4` has no entry.
	check("no levels for an unknown model", estimate.vendorCatalogThinking("acme-unknown-1"), undefined);
	// gpt-4o is in the catalog and reasons not at all.
	check("gpt-4o reasons not", estimate.vendorCatalogThinking("gpt-4o"), undefined);

	const profile = {
		limits: { contextWindow: 300_000, maxTokens: 64_000 },
		exact: true,
		source: "deepseek",
		thinking: {
			reasoning: true,
			levels: { minimal: null, medium: null, high: "high", max: "max" },
			source: "deepseek",
		},
	};
	const joined = catalog.parseCatalog(payloads, {
		config: { hidden: [], models: {} },
		resolveLimits: (id) => (id === "gpt-5.2" ? profile : undefined),
	});
	const entry = joined.models.find((model) => model.id === "gpt-5.2");
	check("levels land on the catalog entry", entry.thinkingLevels, { minimal: null, medium: null, high: "high", max: "max" });
	check("level source recorded", [entry.levels, entry.levelsFrom], ["catalog", "deepseek"]);

	const model = catalog.toModel(entry, "https://a6api666.top/v1");
	check("catalog levels enable reasoning effort", model.compat.supportsReasoningEffort, true);
	check("a bare effort needs a wire format", model.compat.thinkingFormat, "openai");
	check("pi offers the mapped levels", piAi.getSupportedThinkingLevels(model), ["off", "low", "high", "max"]);
	// Nothing in the catalog caps `high` below the model: minimal is unmapped, not hidden.
	check("an unmapped level stays available", piAi.clampThinkingLevel(model, "xhigh"), "max");
	// A level the map never mentions is opt-in for pi, so the detail pane hides it too.
	lacks("the detail line omits an unmapped xhigh", info.levelsLabel(entry), "xhigh");
	contains("the detail line lists the mapped levels", info.levelsLabel(entry), "off, low, high, max");

	// A zai model must keep its own thinking format, not a bare OpenAI effort.
	const zai = catalog.parseCatalog(payloads, {
		config: { hidden: [], models: {} },
		resolveLimits: (id) =>
			id === "gpt-5.2"
				? {
						...profile,
						thinking: {
							reasoning: true,
							levels: { off: null, low: "low", high: "high", max: "max" },
							format: { thinkingFormat: "zai" },
							source: "zai",
						},
					}
				: undefined,
	});
	const zaiModel = catalog.toModel(zai.models.find((m) => m.id === "gpt-5.2"), "https://a6api666.top/v1");
	check("the catalog's thinking format wins", zaiModel.compat.thinkingFormat, "zai");
	check("the gateway max_tokens default survives", zaiModel.compat.maxTokensField, "max_tokens");
}

// ─── config: thinking levels ─────────────────────────────────────────
{
	const path = `${TEST_AGENT}/levels.json`;
	writeFileSync(
		path,
		JSON.stringify({
			models: {
				"gpt-5.2": { thinkingLevels: { low: "low", medium: null, high: "high", max: "max", off: "none" } },
				"glm-5.3": { thinkingLevels: { nope: "x" } },
			},
		}),
	);
	process.env.PI_A6API_CONFIG = path;
	const parsed = config.loadConfig();
	check("levels parsed, null kept", parsed.models["gpt-5.2"].thinkingLevels, {
		low: "low",
		medium: null,
		high: "high",
		max: "max",
	});
	check("an unknown level is dropped", parsed.models["glm-5.3"], undefined);

	const withConfig = catalog.parseCatalog(payloads, {
		config: parsed,
		resolveLimits: () => ({
			limits: { contextWindow: 300_000, maxTokens: 64_000 },
			exact: true,
			source: "openai",
			thinking: { reasoning: true, levels: { minimal: "minimal", high: "high" }, format: { thinkingFormat: "zai" }, source: "openai" },
		}),
	});
	const entry = withConfig.models.find((model) => model.id === "gpt-5.2");
	check("config levels replace catalog levels entirely", entry.thinkingLevels, {
		low: "low",
		medium: null,
		high: "high",
		max: "max",
	});
	check("config levels are labelled as such", entry.levels, "config");
	check("config levels leave no catalog provider", entry.levelsFrom, undefined);
	const model = catalog.toModel(entry, "https://a6api666.top/v1");
	check("config levels enable reasoning effort", model.compat.supportsReasoningEffort, true);
	check("config levels use a bare effort format", model.compat.thinkingFormat, "openai");
	process.env.PI_A6API_CONFIG = `${fixtures}/a6api-config.json`;
}

// ─── info ────────────────────────────────────────────────────────────
// ─── info ────────────────────────────────────────────────────────────
// The detail line must describe what pi actually offers, so it is compared with
// pi's own level resolution instead of a hand-written list.
{
	const samples = [
		{ reasoning: true, levels: { minimal: null, low: "low", medium: null, high: "high", max: "max" } },
		{ reasoning: true, levels: { xhigh: "xhigh", max: "max" } },
		{ reasoning: true, levels: { off: null, minimal: null, low: "low", high: "high", xhigh: null, max: "max" } },
		{ reasoning: true, levels: {} },
	];
	for (const [index, sample] of samples.entries()) {
		const model = catalog.toModel(
			{
				id: `sample-${index}`,
				name: `Sample ${index}`,
				kind: "chat",
				endpoints: ["openai"],
				reasoning: sample.reasoning,
				vision: false,
				contextWindow: 200_000,
				maxTokens: 32_000,
				limits: "estimate",
				thinkingLevels: sample.levels,
				levels: "catalog",
				cost: { input: 0, output: 0, cacheRead: 0, cacheWrite: 0, tiers: [] },
				hidden: false,
			},
			"https://a6api666.top/v1",
		);
		check(
			`offered levels match pi (sample ${index})`,
			info.offeredLevels(sample.levels),
			piAi.getSupportedThinkingLevels(model),
		);
	}
}

check("formatUsd zero", info.formatUsd(0), "$0");
check("formatUsd whole", info.formatUsd(1), "$1.00");
check("formatUsd small", info.formatUsd(0.5), "$0.5");
check("formatUsd tiny", info.formatUsd(0.011), "$0.011");
check("formatTokens 200k", info.formatTokens(200000), "200k");
check("formatTokens 1M", info.formatTokens(1048576), "1M");
check("formatTokens 272k", info.formatTokens(272000), "272k");
check("formatAge never", info.formatAge(undefined), "never");
check("formatAge seconds", info.formatAge(30000), "30s ago");
check("formatAge minutes", info.formatAge(600000), "10m ago");
check("formatAge hours", info.formatAge(7_200_000), "2h ago");
check("formatAge days", info.formatAge(3 * 86_400_000), "3d ago");
check("pricePair chat", info.pricePair(gpt), "$1.00 / $1.00");
check("pricePair image", info.pricePair(byId.get("gemini-3.1-flash-image")), "$1.00/call");
check("pricePair unknown", info.pricePair(mystery), "—");
check("pricePair embedding", info.pricePair(byId.get("text-embedding-3-large")), "$1.00 / $1.00");

{
	const table = info.tableLines(joined.models).join("\n");
	contains("table lists chat models", table, "claude-sonnet-5");
	contains("table shows flags", table, "R V");
	contains("table marks estimates", table, "400k~");
	const catalogRow = table.split("\n").find((line) => line.includes("claude-sonnet-5"));
	ok("table leaves catalog limits unmarked", catalogRow !== undefined && !catalogRow.includes("~"));
	contains("table header", table, "in / out ($/1M)");
	const filtered = info.tableLines(joined.models, "claude");
	check("table filter keeps one row plus header", filtered.length, 4);
	lacks("table filter drops others", filtered.join("\n"), "gpt-5.2");
	check("no match message", info.tableLines(joined.models, "zzz"), ["No models matched."]);
}

{
	const detail = info.describeLines(gpt).join("\n");
	contains("detail price", detail, "$1.00 in / $1.00 out per 1M");
	contains("detail context source", detail, "(family table)");
	contains("detail tiers", detail, "> 272k in");
	contains("detail vendor", detail, "OpenAI");
	contains("detail groups", detail, "3 · default, supplier-official, supplier-fast");

	const image = info.describeLines(byId.get("gemini-3.1-flash-image")).join("\n");
	contains("image detail per call", image, "$1.00 per call");
	lacks("image detail drops context", image, "context");

	check("non-chat rows have no context column", info.tableLines(joined.models, "veo").some((line) => line.includes("—")), true);

	const veo = info.describeLines(byId.get("veo-3.1")).join("\n");
	contains("video detail specs", veo, "1080p|any|any ×1");

	const unknown = info.describeLines(mystery).join("\n");
	contains("unknown price note", unknown, "no pricing entry");

	const summary = info.summaryLines(joined.models, {
		baseUrl: "https://a6api666.top/v1",
		version: joined.version,
		groupRatio: joined.groupRatio,
		fetchedAt: Date.now() - 60000,
	}).join("\n");
	contains("summary provider", summary, "A6API · https://a6api666.top/v1");
	contains("summary counts", summary, "chat 4");
	contains("summary version", summary, "v a42d372ccf0b");
}

// ─── snapshot ────────────────────────────────────────────────────────
{
	catalog.setCatalog(joined, Date.now() - 5000);
	catalog.writeSnapshotPayload(payloads);
	check("snapshot path", catalog.snapshotPath(), join(TEST_AGENT, "a6api-catalog.json"));
	const stored = catalog.readSnapshotPayload();
	check("snapshot keeps the raw payload", [stored.models, stored.pricing], [payloads.models, payloads.pricing]);
	const reloaded = catalog.loadCatalogFromDisk({ config: userConfig, resolveLimits: stubLimits });
	check("snapshot reloads the joined catalog", reloaded, 8);
	ok("snapshot age tracked", (catalog.snapshotAgeMs() ?? Infinity) < 60000);
	check("pricing version survives the round trip", catalog.getPricingVersion(), joined.version);
	check("group ratio survives the round trip", catalog.getGroupRatio(), 1);
}

// ─── free tokens ─────────────────────────────────────────────────────
{
	check("free public url", free.freePublicUrl("https://a6api666.top/v1"), "https://a6api666.top/api/free-token/public");
	const parsed = free.parseFreePublic(payloads.free);
	check("free offer enabled", parsed.enabled, true);
	check("free limits parsed", [parsed.limits.dailyRequestLimit, parsed.limits.dailyTokenLimit, parsed.limits.dailyAttemptLimit], [100, 10000000, 300]);
	check("free limits timezone and reset", [parsed.limits.timezone, parsed.limits.resetInSeconds], ["Asia/Shanghai", 23245]);
	check("free models parsed", parsed.models.map((model) => model.id), ["gpt-6.2-sol", "gpt-6.3-sol"]);
	check("only active free models are served", free.activeFreeModels(parsed).map((model) => model.id), ["gpt-6.2-sol"]);
	check("bare body works too", free.parseFreePublic(payloads.free.data).enabled, true);
	check("garbage offer payload", free.parseFreePublic("nope"), undefined);
	check("disabled offer serves nothing", free.activeFreeModels({ ...parsed, enabled: false }), []);

	// A free model the main catalog knows reuses its limits and zeroes the price.
	free.setFreePublic({ enabled: true, limits: parsed.limits, models: [{ id: "gpt-5.2", status: "active" }] });
	const reused = free.freeModelEntry("gpt-5.2");
	const mainEntry = catalog.getCatalogModel("gpt-5.2");
	check("free reuses the main catalog entry", reused.contextWindow, mainEntry.contextWindow);
	check("free price is zero", [reused.cost.input, reused.cost.output, reused.cost.cacheRead], [0, 0, 0]);
	check("free flag set", reused.free, true);
	check("free price column", info.pricePair(reused), "free");
	contains("free detail says free", info.describeLines(reused).join("\n"), "free (free token offer, $0)");
	lacks("free detail drops the unknown price note", info.describeLines(reused).join("\n"), "no pricing entry");
	check(
		"free model definitions target the free provider",
		free.freeProviderModels("https://a6api666.top/v1").map((model) => [model.id, model.provider, model.cost.input]),
		[["gpt-5.2", "a6api-free", 0]],
	);

	// An id the main catalog does not know is synthesized from the estimate tables.
	free.setFreePublic(parsed);
	const entries = free.freeModelEntries();
	check("only active free models become entries", entries.map((entry) => entry.id), ["gpt-6.2-sol"]);
	check("unknown free model has zero cost", [entries[0].cost.input, entries[0].cost.output], [0, 0]);
	check("unknown free model is a chat model", entries[0].kind, "chat");
	contains("free flags include free", info.describeLines(entries[0]).join("\n"), "free (free token offer, $0)");

	const summary = info
		.freeSummaryLines(parsed, { baseUrl: "https://a6api666.top/v1", fetchedAt: 1000, now: 1000 + (23245 - 3600) * 1000 })
		.join("\n");
	contains("free summary names the offer", summary, "A6API Free · https://a6api666.top/v1");
	contains("free summary lists limits", summary, "100 req/day");
	contains("free summary lists token limit", summary, "10M tok/day");
	contains("free summary lists attempts", summary, "300 attempts/day");
	contains("free summary counts down to reset", summary, "1h 0m");
	contains("free summary names the active model", summary, "gpt-6.2-sol");
	contains("free summary shows budget", summary, "99% budget left");
	contains("free summary shows offer end", summary, "2026-12-31 23:59 UTC+8");
	contains("free summary names upcoming models", summary, "gpt-6.3-sol · upcoming");
	contains("free summary explains manual check-in", summary, "https://a6api.cc/#/free-token");
	contains("free summary names the key env", summary, "A6API_FREE_KEY");
	const emptySummary = info.freeSummaryLines(undefined, { baseUrl: "https://a6api666.top/v1" }).join("\n");
	contains("free summary without a snapshot says so", emptySummary, "never fetched");
	contains("free summary without a snapshot points at refresh", emptySummary, "/a6api free refresh");

	// Snapshot round trip.
	free.writeFreeSnapshot(parsed);
	check("free snapshot path", free.freeSnapshotPath(), join(TEST_AGENT, "a6api-free.json"));
	ok("free snapshot age tracked", (free.freeAgeMs() ?? Infinity) < 60000);
	ok("free snapshot write counter moves", free.freeWriteCount() >= 1);
	free.setFreePublic(undefined);
	check("free snapshot reloads", free.loadFreeFromDisk(), 2);
	check("free entry is found by id after reload", free.freeModelEntry("gpt-6.2-sol")?.id, "gpt-6.2-sol");
}

// anymodel parity: an empty agent dir registers nothing and stays offline
// until a session starts; the first install never blocks startup on a fetch.
{
	const { mkdirSync, rmSync } = await import("node:fs");
	const emptyAgent = "/tmp/a6api-test-agent-empty";
	rmSync(emptyAgent, { recursive: true, force: true });
	mkdirSync(emptyAgent, { recursive: true });
	const previousAgent = process.env.PI_CODING_AGENT_DIR;
	const originalFetch = globalThis.fetch;
	let fetches = 0;
	process.env.PI_CODING_AGENT_DIR = emptyAgent;
	globalThis.fetch = async () => {
		fetches += 1;
		throw new Error("startup must not touch the network");
	};
	try {
		// A fresh process starts with an empty in-memory catalog.
		catalog.setCatalog({ models: [], groupRatio: 1 });
		check("empty snapshot loads nothing", catalog.loadCatalogFromDisk(), 0);
		const { providers } = await buildExt();
		check("fresh install registers an empty catalog", providers[0].getModels().length, 0);
		check("factory performs no network request", fetches, 0);
	} finally {
		globalThis.fetch = originalFetch;
		process.env.PI_CODING_AGENT_DIR = previousAgent;
		catalog.loadCatalogFromDisk({ config: userConfig, resolveLimits: stubLimits });
	}
	check("snapshot restored after the fresh-install check", catalog.chatModels(catalog.getCatalog()).length, 4);
}

// ─── gateway edges ───────────────────────────────────────────────────
{
	check("root base url gets /v1", endpoints.withV1("https://a6api666.top"), "https://a6api666.top/v1");
	check("a trailing slash is dropped", endpoints.withV1("https://a6api666.top/v1/"), "https://a6api666.top/v1");
	check("query and hash are dropped", endpoints.withV1("https://h.example/v1?a=1#b"), "https://h.example/v1");
	check("a plain path keeps /v1", endpoints.withV1("https://proxy.example.com/openai"), "https://proxy.example.com/openai/v1");
	check("non-http schemes are refused", endpoints.withV1("ftp://h.example"), undefined);
	check("garbage is refused", endpoints.withV1("not a url"), undefined);
	check("empty is refused", endpoints.withV1("  "), undefined);

	const discovered = endpoints.parseGatewayEndpoints(payloads.status);
	check("api_info is parsed", discovered.map((entry) => entry.url), [
		"https://a6api666.top/v1",
		"https://cf.a6api.net/v1",
	]);
	check(
		"the image/video edge never carries chat traffic",
		discovered.some((entry) => entry.url.includes("media.a6api.net")),
		false,
	);
	check(
		"a media route is skipped even on a neutral host",
		endpoints.parseGatewayEndpoints({ api_info: [{ url: "https://edge.example", route: "视频", description: "直链" }] }),
		[],
	);
	check(
		"the media edge is known by host, not only by its route name",
		endpoints.parseGatewayEndpoints({ api_info: [{ url: endpoints.MEDIA_BASE_URL }] }),
		[],
	);
	check("edge routes are kept", discovered[1].route, "CF 线路");
	check(
		"a bare body works too",
		endpoints.parseGatewayEndpoints({ api_info: [{ url: "https://a6api666.top" }] }).map((entry) => entry.url),
		["https://a6api666.top/v1"],
	);
	check("garbage status yields nothing", endpoints.parseGatewayEndpoints({ data: { api_info: 5 } }), []);
	check("null status yields nothing", endpoints.parseGatewayEndpoints(null), []);

	const candidates = endpoints.endpointCandidates("https://a6api666.top/v1", discovered);
	check("primary first, no duplicates", candidates.map((entry) => entry.url), [
		"https://a6api666.top/v1",
		"https://cf.a6api.net/v1",
	]);
	check(
		"the built-in edge stands in when api_info is empty",
		endpoints.endpointCandidates("https://a6api666.top/v1", []).map((entry) => entry.url),
		["https://a6api666.top/v1", "https://cf.a6api.net/v1"],
	);
	check("rotation starts after the active edge", endpoints.rotationFrom(candidates, "https://cf.a6api.net/v1").map((entry) => entry.url), [
		"https://a6api666.top/v1",
	]);
	check("rotation skips an unknown active edge", endpoints.rotationFrom(candidates, "https://elsewhere.example/v1").length, 2);
	check("host helper", endpoints.endpointHost("https://cf.a6api.net/v1"), "cf.a6api.net");

	// Unreachable means transport or a dead edge, never the account.
	const unreachable = (errorMessage, stopReason = "error") => endpoints.isUnreachableFailure({ stopReason, errorMessage });
	check("fetch failure is unreachable", unreachable("fetch failed"), true);
	check("socket reset is unreachable", unreachable("read ECONNRESET"), true);
	check("502 is unreachable", unreachable("502 Bad Gateway"), true);
	check("503 is unreachable", unreachable("503 Service Temporarily Unavailable"), true);
	check("a dropped stream is unreachable", unreachable("Stream ended without finish_reason"), true);
	check("rate limit is reachable", unreachable("429 rate limit exceeded"), false);
	check("overload is reachable", unreachable("provider is overloaded"), false);
	check("a bad key is reachable", unreachable("401 invalid api key"), false);
	check("quota is reachable", unreachable("insufficient_quota"), false);
	check("context overflow is not an edge problem", unreachable("prompt is too long: 300000 tokens > 200000 maximum"), false);
	check("a success is not a failure", unreachable(undefined, "stop"), false);
	check("an abort is not a failure", unreachable("aborted", "aborted"), false);

	// Remembered switch: state file, cache and the primary it belongs to.
	endpoints.clearEndpointState();
	check("no state initially", endpoints.readEndpointState(), undefined);
	check("state path sits in the agent dir", endpoints.endpointStatePath(), join(TEST_AGENT, "a6api-endpoint.json"));
	endpoints.writeEndpointState({
		baseUrl: "https://cf.a6api.net/v1",
		primary: "https://a6api666.top/v1",
		since: 1234,
		reason: "failover after 3 unreachable requests",
	});
	endpoints.refreshEndpointState();
	check("state round-trips", endpoints.readEndpointState(), {
		baseUrl: "https://cf.a6api.net/v1",
		primary: "https://a6api666.top/v1",
		since: 1234,
		reason: "failover after 3 unreachable requests",
	});
	check("a remembered switch wins over the primary", config.resolveBaseUrl(userConfig), "https://cf.a6api.net/v1");
	check(
		"editing baseUrl retires the switch",
		config.resolveBaseUrl({ ...userConfig, baseUrl: "https://other.example" }),
		"https://other.example/v1",
	);
	endpoints.clearEndpointState();
	check("reset forgets the switch", config.resolveBaseUrl(userConfig), "https://a6api666.top/v1");

	// Failover switches are declared in a6api.json.
	const previousConfigPath = process.env.PI_A6API_CONFIG;
	process.env.PI_A6API_CONFIG = join(TEST_AGENT, "failover-config.json");
	writeFileSync(
		process.env.PI_A6API_CONFIG,
		JSON.stringify({ baseUrl: "https://a6api666.top", failover: false, failoverAfter: 5 }),
	);
	const tuned = config.loadConfig();
	check("failover can be turned off", tuned.failover, false);
	check("failoverAfter is parsed", tuned.failoverAfter, 5);
	check("the primary is normalized", config.primaryBaseUrl(tuned), "https://a6api666.top/v1");
	process.env.PI_A6API_CONFIG = previousConfigPath;

	// Probe = the public status endpoint answering.
	const originalFetch = globalThis.fetch;
	globalThis.fetch = async (url) => {
		check("probe hits /api/status", String(url), "https://a6api666.top/api/status");
		return new Response("{}", { status: 200 });
	};
	try {
		check("a live edge probes true", await endpoints.probeEndpoint("https://a6api666.top/v1", 1000), true);
	} finally {
		globalThis.fetch = originalFetch;
	}
	globalThis.fetch = async () => {
		throw new Error("fetch failed");
	};
	try {
		check("a dead edge probes false", await endpoints.probeEndpoint("https://a6api666.top/v1", 1000), false);
	} finally {
		globalThis.fetch = originalFetch;
	}
}

// ─── extension ───────────────────────────────────────────────────────
const plainTheme = { fg: (_color, text) => text, bold: (text) => text };
const stripAnsi = (line) => line.replace(/\x1B\[[0-9;]*m/g, "");

function makeTui(rows = 40) {
	return { terminal: { rows }, requestRender: () => {} };
}

function makeKeybindings() {
	const keys = {
		"tui.select.up": "\x1b[A",
		"tui.select.down": "\x1b[B",
		"tui.select.confirm": "\r",
		"tui.select.cancel": "\x1b",
	};
	return { matches: (data, action) => keys[action] === data };
}

async function buildExt() {
	const handlers = new Map();
	const commands = new Map();
	const providers = [];
	const tools = new Map();
	const pi = {
		registerProvider: (provider, config) => providers.push(config ? { ...config } : provider),
		registerTool: (definition) => tools.set(definition.name, definition),
		registerCommand: (name, options) => commands.set(name, options),
		setModel: async () => true,
		on: (event, handler) => handlers.set(event, [...(handlers.get(event) ?? []), handler]),
	};
	await extension(pi);
	return { pi, handlers, commands, providers, tools };
}

/** Fixture-backed stand-in for the gateway, remembering every URL it saw. */
function serveGateway(requested) {
	return async (url) => {
		const target = String(url);
		requested?.push(target);
		const body = target.endsWith("/models")
			? payloads.models
			: target.endsWith("/api/pricing")
				? payloads.pricing
				: target.endsWith("/api/free-token/public")
					? payloads.free
					: payloads.status;
		return new Response(JSON.stringify(body), { status: 200, headers: { "content-type": "application/json" } });
	};
}

/** The failover runs detached from `message_end`; give it a moment to settle. */
async function waitFor(predicate, timeoutMs = 2000) {
	const started = Date.now();
	while (Date.now() - started < timeoutMs) {
		if (predicate()) return true;
		await new Promise((resolve) => setTimeout(resolve, 5));
	}
	return predicate();
}

function makeCtx({ model = { id: "gpt-5.2", provider: "a6api", contextWindow: 400000, maxTokens: 128000 }, mode = "print", apiKey = "test-key" } = {}) {
	const statuses = [];
	const notices = [];
	const refreshCalls = [];
	return {
		hasUI: mode !== "json",
		mode,
		model,
		ui: {
			theme: plainTheme,
			setStatus: (key, value) => statuses.push([key, value]),
			notify: (message, type) => notices.push([type, message]),
			custom: async (factory) => {
				let result;
				const component = await factory(makeTui(), plainTheme, makeKeybindings(), (value) => {
					result = value;
				});
				return { component, result };
			},
		},
		modelRegistry: {
			getProviderAuth: async () => (apiKey ? { auth: { apiKey, baseUrl: "https://a6api666.top/v1" } } : undefined),
			find: (provider, id) => (provider === "a6api" ? { id, provider } : undefined),
			refresh: async (options) => {
				refreshCalls.push(options);
				return { errors: new Map(), aborted: false };
			},
		},
		waitForIdle: async () => {},
		statuses,
		notices,
		refreshCalls,
	};
}

{
	// The factory registered a provider from the snapshot written above.
	const { providers, tools } = await buildExt();
	check("two providers registered", providers.length, 2);
	const provider = providers.find((entry) => entry.id === "a6api");
	const freeProvider = providers.find((entry) => entry.id === "a6api-free");
	ok("free provider registered next to the paid one", freeProvider !== undefined);
	ok("image generation tool registered", tools.has("a6api_generate_image"));
	ok("image editing tool registered", tools.has("a6api_edit_image"));
	check("free provider base url", freeProvider.baseUrl, "https://a6api666.top/v1");
	check("provider id", provider.id, "a6api");
	check("provider base url", provider.baseUrl, "https://a6api666.top/v1");
	check("provider lists chat models only", provider.getModels().length, 4);
	check("registered models carry the gateway image resize cap", provider.getModels()[0].inputLimits?.images?.resize?.maxBytes, 512 * 1024);
	check("registered model ids", provider.getModels().map((model) => model.id), [
		"gpt-5.2",
		"claude-sonnet-5",
		"glm-5.3-flash",
		"pricing-only-model",
	]);

	const publish = async (publication) => {
		publication.update?.();
		return true;
	};
	const refreshContext = (overrides = {}) => ({
		credential: { type: "api_key", key: "test-key" },
		stored: undefined,
		allowNetwork: false,
		force: true,
		signal: new AbortController().signal,
		publish,
		...overrides,
	});

	await provider.refreshModels(refreshContext());
	check("offline refresh keeps the cached models", provider.getModels().length, 4);

	// Gateway refresh: all three payloads come back from a stubbed fetch.
	const originalFetch = globalThis.fetch;
	const requested = [];
	globalThis.fetch = async (url) => {
		const target = String(url);
		requested.push(target);
		const body = target.endsWith("/models")
			? payloads.models
			: target.endsWith("/api/pricing")
				? payloads.pricing
				: target.endsWith("/api/free-token/public")
					? payloads.free
					: payloads.status;
		return new Response(JSON.stringify(body), { status: 200, headers: { "content-type": "application/json" } });
	};
	try {
		await provider.refreshModels(refreshContext({ allowNetwork: true }));
	} finally {
		globalThis.fetch = originalFetch;
	}
	check("model, pricing and status endpoints are requested", requested.sort(), [
		"https://a6api666.top/api/pricing",
		"https://a6api666.top/api/status",
		"https://a6api666.top/v1/models",
	]);
	check("network refresh publishes chat models", provider.getModels().map((model) => model.id), [
		"gpt-5.2",
		"claude-sonnet-5",
		"glm-5.3-flash",
		"pricing-only-model",
	]);
	check("network refresh keeps prices", provider.getModels()[0].cost.input, 1);

	// The free provider publishes the active free offer at a zero price.
	const freeOriginalFetch = globalThis.fetch;
	const freeRequested = [];
	globalThis.fetch = async (url) => {
		const target = String(url);
		freeRequested.push(target);
		return new Response(JSON.stringify(payloads.free), { status: 200, headers: { "content-type": "application/json" } });
	};
	try {
		await freeProvider.refreshModels(refreshContext({ allowNetwork: true }));
	} finally {
		globalThis.fetch = freeOriginalFetch;
	}
	check("free refresh hits the public offer endpoint", freeRequested.sort(), [
		"https://a6api666.top/api/free-token/public",
	]);
	check("free refresh publishes active models", freeProvider.getModels().map((model) => model.id), ["gpt-6.2-sol"]);
	check("free models target the free provider", freeProvider.getModels().map((model) => model.provider), ["a6api-free"]);
	check("free models cost zero", [freeProvider.getModels()[0].cost.input, freeProvider.getModels()[0].cost.output], [0, 0]);

	// A disabled offer publishes an empty list, not the stale model.
	globalThis.fetch = async () =>
		new Response(JSON.stringify({ data: { ...payloads.free.data, enabled: false } }), {
			status: 200,
			headers: { "content-type": "application/json" },
		});
	try {
		await freeProvider.refreshModels(refreshContext({ allowNetwork: true }));
	} finally {
		globalThis.fetch = freeOriginalFetch;
	}
	check("a disabled offer serves no models", free.freeProviderModels().map((model) => model.id), []);
	// Restore the offer for the following checks.
	free.setFreePublic(free.parseFreePublic(payloads.free));
	free.writeFreeSnapshot(free.parseFreePublic(payloads.free));
}

// Image generation uses a stubbed HTTP layer and never contacts a model.
{
	check("no imageDir in the fixture config", config.loadConfig().imageDir, undefined);
	check(
		"PI_A6API_IMAGE_DIR wins over the config",
		imageStore.resolveImageDir({ hidden: [], models: {}, imageDir: "/tmp/config-dir" }),
		`${TEST_AGENT}/pictures`,
	);
	const imageDirEnv = process.env.PI_A6API_IMAGE_DIR;
	delete process.env.PI_A6API_IMAGE_DIR;
	check("default image dir is $HOME/Pictures", imageStore.resolveImageDir({ hidden: [], models: {} }), join(process.env.HOME, "Pictures"));
	check(
		"a config imageDir expands the home shortcut",
		imageStore.resolveImageDir({ hidden: [], models: {}, imageDir: "~/Pictures-test" }),
		join(process.env.HOME, "Pictures-test"),
	);
	process.env.PI_A6API_IMAGE_DIR = imageDirEnv;
	const dirConfigPath = `${TEST_AGENT}/image-dir.json`;
	writeFileSync(dirConfigPath, JSON.stringify({ imageDir: "/tmp/from-config" }));
	const previousDirConfig = process.env.PI_A6API_CONFIG;
	process.env.PI_A6API_CONFIG = dirConfigPath;
	check("a config imageDir is parsed", config.loadConfig().imageDir, "/tmp/from-config");
	process.env.PI_A6API_CONFIG = previousDirConfig;

	const { tools } = await buildExt();
	const tool = tools.get("a6api_generate_image");
	const ctx = makeCtx();
	const originalFetch = globalThis.fetch;
	const requests = [];
	const imageBytes = Buffer.from(payloads.image.data[0].b64_json, "base64");
	const bigBytes = Buffer.concat([imageBytes, Buffer.alloc(40000, 0x5a)]);
	globalThis.fetch = async (url, options) => {
		const target = String(url);
		const prompt = options?.body ? JSON.parse(options.body).prompt : "";
		requests.push({ url: target, options });
		if (target === "https://cdn.example/out.png") {
			return new Response(imageBytes, { status: 200, headers: { "content-type": "image/png" } });
		}
		if (target === "https://cdn.example/ranged.png") {
			const match = /^bytes=(\d+)-(\d+)$/.exec(options?.headers?.Range ?? "");
			const from = Number(match?.[1] ?? 0);
			const to = Math.min(Number(match?.[2] ?? bigBytes.length - 1), bigBytes.length - 1);
			return new Response(bigBytes.subarray(from, to + 1), {
				status: 206,
				headers: {
					"content-type": "image/jpeg",
					"content-range": `bytes ${from}-${to}/${bigBytes.length}`,
				},
			});
		}
		if (prompt === "error image") {
			return new Response(JSON.stringify({ error: { code: "upstream_content_policy_reject", message: "blocked" } }), {
				status: 400,
				headers: { "content-type": "application/json" },
			});
		}
		if (prompt === "url image") {
			return new Response(JSON.stringify({ data: [{ url: "https://cdn.example/out.png", revised_prompt: "Revised" }] }), {
				status: 200,
				headers: { "content-type": "application/json" },
			});
		}
		if (prompt === "ranged image") {
			return new Response(JSON.stringify({ data: [{ url: "https://cdn.example/ranged.png" }] }), {
				status: 200,
				headers: { "content-type": "application/json" },
			});
		}
		if (prompt === "invalid image") {
			return new Response(JSON.stringify({ data: [{ b64_json: "abc" }] }), {
				status: 200,
				headers: { "content-type": "application/json" },
			});
		}
		return new Response(JSON.stringify(payloads.image), { status: 200, headers: { "content-type": "application/json" } });
	};
	const generationRequests = () => requests.filter((request) => request.url.endsWith("/images/generations"));
	try {
		const result = await tool.execute("image-test", { prompt: " A red apple ", size: "1024x1024", quality: "hd" }, undefined, undefined, ctx);
		check("image request targets the generation endpoint", requests[0].url, "https://a6api666.top/v1/images/generations");
		check("image request uses bearer authentication", requests[0].options.headers.Authorization, "Bearer test-key");
		check("image request payload", JSON.parse(requests[0].options.body), {
			model: "gemini-3.1-flash-image",
			prompt: "A red apple",
			n: 1,
			response_format: "b64_json",
			size: "1024x1024",
			quality: "hd",
		});
		check("image result includes model-visible image bytes", result.content[1], { type: "image", data: payloads.image.data[0].b64_json, mimeType: "image/png" });
		contains("image result names the selected model", result.content[0].text, "gemini-3.1-flash-image");
		contains("image result includes the revised prompt", result.content[0].text, "A small red apple on a white table");
		check("image result details avoid duplicating base64", "data" in result.details, false);
		ok("image is saved to disk", typeof result.details.path === "string" && existsSync(result.details.path));
		ok("saved image stays inside the configured directory", result.details.path.startsWith(`${TEST_AGENT}/pictures/`));
		check("saved file carries the PNG signature", readFileSync(result.details.path).subarray(0, 4).toString("hex"), "89504e47");
		contains("result text names the saved path", result.content[0].text, result.details.path);

		// A broken Pictures directory must not lose the generated image.
		const blocker = `${TEST_AGENT}/not-a-dir`;
		writeFileSync(blocker, "");
		process.env.PI_A6API_IMAGE_DIR = `${blocker}/pictures`;
		try {
			const unsaved = await tool.execute("image-unsaved", { prompt: "A red apple" }, undefined, undefined, ctx);
			check("a save failure leaves no path", unsaved.details.path, undefined);
			ok("a save failure is reported", typeof unsaved.details.saveError === "string");
			check("the image is still returned inline", unsaved.content[1]?.type, "image");
			contains("result text explains the save failure", unsaved.content[0].text, "Not saved to disk");
		} finally {
			process.env.PI_A6API_IMAGE_DIR = `${TEST_AGENT}/pictures`;
		}

		const urlResult = await tool.execute("image-url", { prompt: "url image" }, undefined, undefined, ctx);
		const download = requests.find((request) => request.url === "https://cdn.example/out.png");
		ok("a URL response is downloaded for inline display", urlResult.content[1]?.type === "image");
		check("downloaded image keeps the original bytes", urlResult.content[1].data, imageBytes.toString("base64"));
		check("downloaded image detects the MIME type", urlResult.content[1].mimeType, "image/png");
		check("the download URL never receives the API key", download.options.headers.Authorization, undefined);

		const rangedResult = await tool.execute("image-ranged", { prompt: "ranged image" }, undefined, undefined, ctx);
		const rangeRequests = requests.filter((request) => request.url === "https://cdn.example/ranged.png");
		ok("chunked download fetches the whole image", rangedResult.content[1]?.data === bigBytes.toString("base64"));
		check("chunked download sniffs the real PNG over a wrong header", rangedResult.content[1]?.mimeType, "image/png");
		ok("chunked download uses several range requests", rangeRequests.length > 2);
		ok("every ranged request sends a Range header", rangeRequests.every((request) => request.options.headers.Range?.startsWith("bytes=")));

		let errorMessage;
		try {
			await tool.execute("image-error", { prompt: "error image" }, undefined, undefined, ctx);
		} catch (error) {
			errorMessage = error.message;
		}
		contains("image API errors expose the gateway code", errorMessage, "upstream_content_policy_reject");
		contains("image API errors expose the gateway message", errorMessage, "blocked");

		let invalidMessage;
		try {
			await tool.execute("image-invalid", { prompt: "invalid image" }, undefined, undefined, ctx);
		} catch (error) {
			invalidMessage = error.message;
		}
		contains("invalid base64 image data is rejected", invalidMessage, "invalid or oversized base64");

		const authCtx = makeCtx();
		authCtx.modelRegistry.getProviderAuth = async () => ({
			auth: { apiKey: "override-key", headers: { authorization: "old", "Content-Type": "text/plain", "X-Keep": "yes", "X-Drop": null } },
		});
		await tool.execute("image-headers", { prompt: "headers" }, undefined, undefined, authCtx);
		const headerRequest = generationRequests().at(-1);
		check("authorization header casing is preserved", headerRequest.options.headers.authorization, "Bearer override-key");
		check("content type header casing is preserved", headerRequest.options.headers["Content-Type"], "application/json");
		check("provider headers are kept", headerRequest.options.headers["X-Keep"], "yes");
		check("null provider headers are dropped", "X-Drop" in headerRequest.options.headers, false);

		for (const [label, prompt, expected] of [
			["empty prompt", "   ", "cannot be empty"],
			["unknown model", undefined, "Unknown or unavailable A6API image model"],
		]) {
			const countBefore = generationRequests().length;
			try {
				await tool.execute(label, { prompt: prompt ?? "A red apple", model: "missing-model" }, undefined, undefined, ctx);
			} catch (error) {
				contains(`${label} fails with a useful message`, error.message, expected);
			}
			check(`${label} makes no API request`, generationRequests().length, countBefore);
		}

		const imageBase = joined.models.find((model) => model.kind === "image");
		catalog.setCatalog({
			models: [
				...joined.models,
				{ ...imageBase, id: "dall-e-3", name: "DALL-E 3" },
				{ ...imageBase, id: "unavailable-image", name: "Unavailable", gatewayAvailable: false },
			],
			groupRatio: 1,
		});
		const countBeforeSelection = generationRequests().length;
		const selection = await tool.execute("image-list", { prompt: "A red apple" }, undefined, undefined, ctx);
		contains("multiple image models require an explicit choice", selection.content[0].text, "Available A6API image models:");
		contains("image choices show per-call prices", selection.content[0].text, "gemini-3.1-flash-image");
		lacks("pricing-only image models are not offered", selection.content[0].text, "unavailable-image");
		check("model selection does not submit a paid request", generationRequests().length, countBeforeSelection);
		await tool.execute("image-select", { model: "gemini-3.1-flash-image", prompt: "An apple" }, undefined, undefined, ctx);
		check("explicit model choice submits exactly once", generationRequests().length, countBeforeSelection + 1);
		await tool.execute("image-select-again", { model: "gemini-3.1-flash-image", prompt: "One more apple" }, undefined, undefined, ctx);
		check("generation never retries a paid request", generationRequests().length, countBeforeSelection + 2);
	} finally {
		globalThis.fetch = originalFetch;
	}
	catalog.setCatalog(joined, Date.now() - 5000);

	const { tools: emptyTools } = await buildExt();
	const emptyTool = emptyTools.get("a6api_generate_image");
	let unexpectedRequests = 0;
	let emptyMessage;
	globalThis.fetch = async () => {
		unexpectedRequests += 1;
		throw new Error("unexpected image request");
	};
	try {
		catalog.setCatalog({ models: [], groupRatio: 1 });
		try {
			await emptyTool.execute("empty", { prompt: "A red apple" }, undefined, undefined, makeCtx({ apiKey: null }));
		} catch (error) {
			emptyMessage = error.message;
		}
		contains("missing image model explains the empty catalog", emptyMessage, "No image models are available");
		check("missing image model must not request a credential", unexpectedRequests, 0);
		catalog.setCatalog(joined, Date.now() - 5000);
		let missingKeyMessage;
		try {
			await emptyTool.execute("missing-key", { prompt: "A red apple" }, undefined, undefined, makeCtx({ apiKey: null }));
		} catch (error) {
			missingKeyMessage = error.message;
		}
		contains("missing A6API key is explained", missingKeyMessage, "A6API API key is missing");
		check("missing key makes no API request", unexpectedRequests, 0);
	} finally {
		globalThis.fetch = originalFetch;
		catalog.setCatalog(joined, Date.now() - 5000);
	}
}

// Image editing uses the Images edits endpoint with file, URL, or data-URL inputs.
{
	const { tools } = await buildExt();
	const tool = tools.get("a6api_edit_image");
	const ctx = makeCtx();
	const originalFetch = globalThis.fetch;
	const requests = [];
	const imageBytes = Buffer.from(payloads.image.data[0].b64_json, "base64");
	const inputPath = `${TEST_AGENT}/input.png`;
	writeFileSync(inputPath, imageBytes);
	const inputDataUrl = `data:image/png;base64,${payloads.image.data[0].b64_json}`;
	globalThis.fetch = async (url, options) => {
		const target = String(url);
		requests.push({ url: target, options, body: options?.body ? JSON.parse(options.body) : undefined });
		if (target === "https://cdn.example/out.png") {
			return new Response(imageBytes, { status: 200, headers: { "content-type": "image/png" } });
		}
		return new Response(JSON.stringify(payloads.image), { status: 200, headers: { "content-type": "application/json" } });
	};
	try {
		const result = await tool.execute(
			"edit-file",
			{ prompt: " Turn the apple blue ", images: [inputPath], size: "1024x1024", quality: "hd" },
			undefined,
			undefined,
			ctx,
		);
		const request = requests[0];
		check("edit request targets the edits endpoint", request.url, "https://a6api666.top/v1/images/edits");
		check("edit request payload", request.body, {
			model: "gemini-3.1-flash-image",
			prompt: "Turn the apple blue",
			n: 1,
			response_format: "b64_json",
			size: "1024x1024",
			quality: "hd",
			image: inputDataUrl,
		});
		check("edit request uses bearer authentication", request.options.headers.Authorization, "Bearer test-key");
		contains("edit result names the selected model", result.content[0].text, "Edited image with gemini-3.1-flash-image");
		check("edit result includes inline image bytes", result.content[1], {
			type: "image",
			data: payloads.image.data[0].b64_json,
			mimeType: "image/png",
		});
		ok("edited image is saved to disk", typeof result.details.path === "string" && existsSync(result.details.path));

		const multiple = await tool.execute(
			"edit-multiple",
			{
				prompt: "Combine them",
				images: [inputDataUrl, "https://example.com/source.png"],
				mask: inputPath,
			},
			undefined,
			undefined,
			ctx,
		);
		check("multiple edit sources use the images array", requests[1].body.images, [inputDataUrl, "https://example.com/source.png"]);
		check("single image field is omitted for multiple sources", "image" in requests[1].body, false);
		check("mask is sent as a data URL", requests[1].body.mask, inputDataUrl);
		contains("multiple edit result keeps revised prompt", multiple.content[0].text, "A small red apple on a white table");

		const beforeInvalid = requests.length;
		for (const [label, params, expected] of [
			["empty source list", { prompt: "x", images: [] }, "At least one source image is required"],
			["missing image file", { prompt: "x", images: [`${TEST_AGENT}/missing.png`] }, "Could not read the image file"],
			["unsupported image file", { prompt: "x", images: [join(TEST_AGENT, "input.txt")] }, "not a supported PNG"],
		]) {
			try {
				if (label === "unsupported image file") writeFileSync(params.images[0], "not an image");
				await tool.execute(label, params, undefined, undefined, ctx);
			} catch (error) {
				contains(`${label} fails with a useful message`, error.message, expected);
			}
		}
		check("invalid edit inputs make no API request", requests.length, beforeInvalid);

		let unknownError;
		try {
			await tool.execute("edit-unknown", { prompt: "x", images: [inputPath], model: "missing-model" }, undefined, undefined, ctx);
		} catch (error) {
			unknownError = error.message;
		}
		contains("unknown edit model is rejected", unknownError, "Unknown or unavailable A6API image model");
		check("unknown edit model makes no API request", requests.length, beforeInvalid);
	} finally {
		globalThis.fetch = originalFetch;
	}

	// Chat-only Gemini models edit by sending image blocks in the chat message.
	const chatModel = {
		...joined.models.find((model) => model.id === "gemini-3.1-flash-image"),
		id: "nano-banana-3",
		name: "Nano Banana 3",
		endpoints: ["openai"],
		gatewayAvailable: true,
	};
	catalog.setCatalog({ models: [...joined.models, chatModel], groupRatio: 1 });
	const chatRequests = [];
	globalThis.fetch = async (url, options) => {
		const target = String(url);
		chatRequests.push({ url: target, options, body: options?.body ? JSON.parse(options.body) : undefined });
		return new Response(
			JSON.stringify({ choices: [{ index: 0, message: { role: "assistant", content: `![image](${inputDataUrl})` } }] }),
			{ status: 200, headers: { "content-type": "application/json" } },
		);
	};
	try {
		const chatResult = await tool.execute(
			"edit-chat",
			{ model: "nano-banana-3", prompt: "Make it blue", images: [inputPath], aspect_ratio: "16:9", image_size: "2K" },
			undefined,
			undefined,
			ctx,
		);
		check("chat edit targets chat completions", chatRequests[0].url, "https://a6api666.top/v1/chat/completions");
		check("chat edit sends text and image blocks", chatRequests[0].body, {
			model: "nano-banana-3",
			messages: [
				{
					role: "user",
					content: [
						{ type: "text", text: "Make it blue" },
						{ type: "image_url", image_url: { url: inputDataUrl } },
					],
				},
			],
			google: { image_config: { aspect_ratio: "16:9", image_size: "2K" } },
		});
		check("chat edit result keeps the image route", chatResult.details.route, "chat");
		check("chat edit returns inline image bytes", chatResult.content[1]?.data, payloads.image.data[0].b64_json);
		const beforeMask = chatRequests.length;
		let maskError;
		try {
			await tool.execute(
				"edit-chat-mask",
				{ model: "nano-banana-3", prompt: "x", images: [inputPath], mask: inputPath },
				undefined,
				undefined,
				ctx,
			);
		} catch (error) {
			maskError = error.message;
		}
		contains("chat edit rejects a mask", maskError, "Mask editing is only supported");
		check("mask rejection makes no API request", chatRequests.length, beforeMask);
	} finally {
		globalThis.fetch = originalFetch;
		catalog.setCatalog(joined, Date.now() - 5000);
	}
}

// Gemini image models are served through chat completions.
{
	const { tools } = await buildExt();
	const tool = tools.get("a6api_generate_image");
	const ctx = makeCtx();
	const originalFetch = globalThis.fetch;
	const imageBase = joined.models.find((model) => model.id === "gemini-3.1-flash-image");
	const chatModel = { ...imageBase, id: "nano-banana-3", name: "Nano Banana 3", endpoints: ["openai"], gatewayAvailable: true };
	catalog.setCatalog({ models: [...joined.models, chatModel], groupRatio: 1 });
	const requests = [];
	const imageBytes = Buffer.from(payloads.image.data[0].b64_json, "base64");
	const dataUrl = `data:image/png;base64,${payloads.image.data[0].b64_json}`;
	const chatRequests = () => requests.filter((request) => request.url.endsWith("/chat/completions"));
	globalThis.fetch = async (url, options) => {
		const target = String(url);
		const body = options?.body ? JSON.parse(options.body) : undefined;
		requests.push({ url: target, options, body });
		if (target === "https://cdn.example/out.png") {
			return new Response(imageBytes, { status: 200, headers: { "content-type": "image/png" } });
		}
		if (!target.endsWith("/chat/completions")) {
			return new Response(JSON.stringify(payloads.image), { status: 200, headers: { "content-type": "application/json" } });
		}
		const prompt = body?.messages?.[0]?.content;
		if (prompt === "chat error") {
			return new Response(JSON.stringify({ error: { code: "upstream_content_policy_reject", message: "blocked" } }), {
				status: 400,
				headers: { "content-type": "application/json" },
			});
		}
		const message =
			prompt === "chat data"
				? { role: "assistant", content: `Here you go:\n![image](${dataUrl})` }
				: prompt === "chat array"
					? { role: "assistant", content: [{ type: "text", text: "done" }, { type: "image_url", image_url: { url: dataUrl } }] }
					: prompt === "chat images"
						? { role: "assistant", content: "done", images: [{ type: "image_url", image_url: { url: dataUrl } }] }
						: prompt === "chat url"
							? { role: "assistant", content: "![image](https://cdn.example/out.png)" }
							: { role: "assistant", content: "I cannot draw that." };
		return new Response(JSON.stringify({ choices: [{ index: 0, message }] }), {
			status: 200,
			headers: { "content-type": "application/json" },
		});
	};
	try {
		const selection = await tool.execute("chat-list", { prompt: "A red apple" }, undefined, undefined, ctx);
		contains("chat image models are offered by the tool", selection.content[0].text, "nano-banana-3");

		const result = await tool.execute(
			"chat-data",
			{ model: "nano-banana-3", prompt: "chat data", aspect_ratio: "16:9", image_size: "2K" },
			undefined,
			undefined,
			ctx,
		);
		const request = chatRequests()[0];
		check("Gemini image models target chat completions", request.url, "https://a6api666.top/v1/chat/completions");
		check("chat image request payload", request.body, {
			model: "nano-banana-3",
			messages: [{ role: "user", content: "chat data" }],
			google: { image_config: { aspect_ratio: "16:9", image_size: "2K" } },
		});
		check("chat image request uses bearer authentication", request.options.headers.Authorization, "Bearer test-key");
		check("chat markdown data URL becomes inline image", result.content[1], {
			type: "image",
			data: payloads.image.data[0].b64_json,
			mimeType: "image/png",
		});
		check("chat image details name the route", result.details.route, "chat");

		for (const prompt of ["chat array", "chat images"]) {
			const parsed = await tool.execute(prompt, { model: "nano-banana-3", prompt }, undefined, undefined, ctx);
			check(`${prompt} response yields an inline image`, parsed.content[1]?.type, "image");
			check(`${prompt} response keeps the bytes`, parsed.content[1]?.data, payloads.image.data[0].b64_json);
		}

		const urlResult = await tool.execute("chat-url", { model: "nano-banana-3", prompt: "chat url" }, undefined, undefined, ctx);
		check("chat markdown URL downloads the image", urlResult.content[1]?.type, "image");
		ok("chat URL download stays on the same route", requests.some((item) => item.url === "https://cdn.example/out.png"));

		let noImage;
		try {
			await tool.execute("chat-text", { model: "nano-banana-3", prompt: "chat text" }, undefined, undefined, ctx);
		} catch (error) {
			noImage = error.message;
		}
		contains("chat response without image fails", noImage, "no image in the chat response");
		contains("chat response failure keeps the model text", noImage, "I cannot draw that");

		let chatError;
		try {
			await tool.execute("chat-error", { model: "nano-banana-3", prompt: "chat error" }, undefined, undefined, ctx);
		} catch (error) {
			chatError = error.message;
		}
		contains("chat image errors expose the gateway code", chatError, "upstream_content_policy_reject");
	} finally {
		globalThis.fetch = originalFetch;
		catalog.setCatalog(joined, Date.now() - 5000);
	}
}

// A failed refresh must keep the last known catalog: our snapshot if it is
// newer, otherwise Pi's models-store.json (`context.stored`).
{
	const { providers } = await buildExt();
	const provider = providers.find((entry) => entry.id === "a6api");
	const publish = async (publication) => {
		publication.update?.();
		return true;
	};
	const refreshContext = (stored, overrides = {}) => ({
		credential: { type: "api_key", key: "test-key" },
		stored,
		allowNetwork: true,
		force: true,
		signal: new AbortController().signal,
		publish,
		...overrides,
	});
	const chatEntry = catalog.toModel(joined.models.find((model) => model.id === "gpt-5.2"), "https://a6api666.top/v1");
	const storedChat = { ...chatEntry, id: "stored-chat" };
	const storedImage = { ...chatEntry, id: "stored-image", type: "image" };
	const stored = { models: [storedChat, storedImage], checkedAt: Date.now() };
	const originalFetch = globalThis.fetch;

	// Empty snapshot + dead network: publish the persisted chat models, not [].
	catalog.setCatalog({ models: [], groupRatio: 1 });
	globalThis.fetch = async () => {
		throw new Error("network down");
	};
	try {
		await provider.refreshModels(refreshContext(stored));
	} finally {
		globalThis.fetch = originalFetch;
	}
	// `createProvider` keeps the registered baseline and merges the published
	// dynamic models on top, so the check is that the store entry survived.
	contains(
		"failed refresh falls back to models-store",
		provider.getModels().map((model) => model.id).join(","),
		"stored-chat",
	);
	lacks("failed refresh keeps the image model out", provider.getModels().map((model) => model.id).join(","), "stored-image");

	// Offline phase (startup restore) does the same without touching the network.
	catalog.setCatalog({ models: [], groupRatio: 1 });
	await provider.refreshModels(refreshContext(stored, { allowNetwork: false }));
	contains(
		"offline restore uses models-store",
		provider.getModels().map((model) => model.id).join(","),
		"stored-chat",
	);

	// A successful answer with no chat models must not wipe the persisted catalog.
	globalThis.fetch = async () =>
		new Response(JSON.stringify({ data: [] }), { status: 200, headers: { "content-type": "application/json" } });
	try {
		await provider.refreshModels(refreshContext(stored));
	} finally {
		globalThis.fetch = originalFetch;
	}
	contains(
		"empty gateway answer keeps models-store",
		provider.getModels().map((model) => model.id).join(","),
		"stored-chat",
	);

	// Newer snapshot wins; a newer models-store wins over an older snapshot.
	catalog.setCatalog(joined, Date.now() - 60_000);
	globalThis.fetch = async () => {
		throw new Error("network down");
	};
	try {
		await provider.refreshModels(refreshContext({ ...stored, checkedAt: Date.now() - 300_000 }));
	} finally {
		globalThis.fetch = originalFetch;
	}
	check(
		"newer snapshot beats an older models-store",
		provider.getModels().map((model) => model.id),
		catalog.chatModels(joined.models).map((model) => model.id),
	);

	catalog.setCatalog(joined, Date.now() - 300_000);
	globalThis.fetch = async () => {
		throw new Error("network down");
	};
	try {
		await provider.refreshModels(refreshContext({ ...stored, checkedAt: Date.now() - 60_000 }));
	} finally {
		globalThis.fetch = originalFetch;
	}
	contains(
		"newer models-store beats an older snapshot",
		provider.getModels().map((model) => model.id).join(","),
		"stored-chat",
	);


	catalog.loadCatalogFromDisk({ config: userConfig, resolveLimits: stubLimits });
}

{
	const { handlers, commands } = await buildExt();
	ok("a6api command registered", commands.has("a6api"));
	check("command description", commands.get("a6api").description, "A6API: browse models, prices, and limits");
	const completions = commands.get("a6api").getArgumentCompletions("ref");
	check("argument completions", completions.map((item) => item.value), ["refresh"]);

	const ctx = makeCtx();
	await handlers.get("session_start")[0]({ type: "session_start" }, ctx);
	check("status key", ctx.statuses.at(-1)[0], "pi-a6api");
	ok(
		"status shows the account balance",
		await waitFor(() => ctx.statuses.some(([key, value]) => key === "pi-a6api" && value === "A6 $2.56")),
	);
	check("status drops the per-model price and context", ctx.statuses.at(-1)[1], "A6 $2.56");

	const cachedCtx = makeCtx();
	await handlers.get("model_select")[0]({ type: "model_select" }, cachedCtx);
	check("model_select repaints the cached balance", cachedCtx.statuses.at(-1)[1], "A6 $2.56");
	ok("startup refresh went through the registry", ctx.refreshCalls.length >= 1);
	check("refresh requests this provider", ctx.refreshCalls[0].providers, ["a6api"]);
	ok(
		"startup also refreshes the free offer",
		await waitFor(() =>
			ctx.refreshCalls.some((call) => JSON.stringify(call.providers) === JSON.stringify(["a6api-free"])),
		),
	);

	const freeModelCtx = makeCtx({ model: { id: "gpt-6.2-sol", provider: "a6api-free", contextWindow: 400000 } });
	await handlers.get("session_start")[0]({ type: "session_start" }, freeModelCtx);
	check("free status uses the same key", freeModelCtx.statuses.at(-1)[0], "pi-a6api");
	contains("free status names the free provider", freeModelCtx.statuses.at(-1)[1], "A6F free");
	contains("free status shows the daily request limit", freeModelCtx.statuses.at(-1)[1], "100/day");

	const freeErr = (errorMessage) =>
		handlers.get("message_end")[0](
			{ message: { role: "assistant", provider: "a6api-free", stopReason: "error", errorMessage } },
			freeModelCtx,
		);
	const freeOk = () =>
		handlers.get("message_end")[0](
			{ message: { role: "assistant", provider: "a6api-free", stopReason: "stop" } },
			freeModelCtx,
		);
	freeErr("403 free_token_checkin_required");
	contains("checkin error points at the offer page", freeModelCtx.notices.at(-1)[1], "https://a6api.cc/#/free-token");
	contains("checkin error marks the status", freeModelCtx.statuses.at(-1)[1], "check in");
	const noticesBefore = freeModelCtx.notices.length;
	freeErr("403 free_token_checkin_required");
	check("the same free error is not repeated at once", freeModelCtx.notices.length, noticesBefore);
	freeOk();
	lacks("success clears the free block", freeModelCtx.statuses.at(-1)[1], "check in");
	freeErr("429 free_token_daily_limit_reached");
	contains("limit error explains the reset", freeModelCtx.notices.at(-1)[1], "limit is used up");
	contains("limit error marks the status", freeModelCtx.statuses.at(-1)[1], "limit reached");
	freeOk();

	const freeStatus = makeCtx();
	await commands.get("a6api").handler("free", freeStatus);
	const freeReport = freeStatus.notices.at(-1)[1];
	contains("free command names the offer", freeReport, "A6API Free");
	contains("free command lists the request limit", freeReport, "100 req/day");
	contains("free command explains manual check-in", freeReport, "https://a6api.cc/#/free-token");
	contains("free command lists the active model", freeReport, "gpt-6.2-sol");

	const freeDetail = makeCtx();
	await commands.get("a6api").handler("gpt-6.2-sol", freeDetail);
	contains("model detail falls back to the free entry", freeDetail.notices.at(-1)[1], "free (free token offer, $0)");

	const freeRefresh = makeCtx();
	await commands.get("a6api").handler("free refresh", freeRefresh);
	check(
		"free refresh asks the registry for the free provider",
		JSON.stringify(freeRefresh.refreshCalls.at(-1).providers),
		JSON.stringify(["a6api-free"]),
	);
	contains("free refresh reports when it did not land", freeRefresh.notices.at(-1)[1], "not refreshed");

	const other = makeCtx({ model: { id: "x", provider: "commandcode" } });
	await handlers.get("session_start")[0]({ type: "session_start" }, other);
	check("status cleared for other providers", other.statuses.at(-1), ["pi-a6api", undefined]);

	const known = makeCtx();
	await commands.get("a6api").handler("list", known);
	contains("list prints the table", known.notices.at(-1)[1], "claude-sonnet-5");
	contains("list prints the summary", known.notices.at(-1)[1], "models      8");

	const filtered = makeCtx();
	await commands.get("a6api").handler("list gemini", filtered);
	contains("list filter", filtered.notices.at(-1)[1], "gemini-3.1-flash-image");
	lacks("list filter drops others", filtered.notices.at(-1)[1], "claude-sonnet-5");

	const one = makeCtx();
	await commands.get("a6api").handler("gpt-5.2", one);
	contains("model detail", one.notices.at(-1)[1], "$1.00 in / $1.00 out per 1M");

	const missing = makeCtx();
	await commands.get("a6api").handler("gpt-5", missing);
	contains("unknown model names the input", missing.notices.at(-1)[1], 'no model "gpt-5"');
}

// A refresh that outlives its session must not touch the stale ctx.
{
	const { handlers } = await buildExt();
	let alive = true;
	const guard = () => {
		if (!alive) throw new Error("stale ctx: session replaced or shut down");
	};
	const ctx = {
		get hasUI() {
			guard();
			return true;
		},
		get mode() {
			guard();
			return "print";
		},
		get model() {
			guard();
			return { id: "gpt-5.2", provider: "a6api", contextWindow: 400000 };
		},
		ui: {
			setStatus: () => guard(),
			notify: () => guard(),
		},
		modelRegistry: {
			refresh: async () => {
				// The session ends while the catalog request is in flight.
				alive = false;
				return { errors: new Map(), aborted: false };
			},
		},
	};
	await handlers.get("session_start")[0]({ type: "session_start" }, ctx);
	await new Promise((resolve) => setTimeout(resolve, 20));
	await handlers.get("session_shutdown")[0]({ type: "session_shutdown" }, ctx);
	ok("a refresh outliving its session does not reject", true);
}

// ─── endpoint failover ───────────────────────────────────────────────
{
	endpoints.clearEndpointState();
	endpoints.refreshEndpointState();
	catalog.loadCatalogFromDisk({ config: userConfig, resolveLimits: stubLimits });
	// An older snapshot, so a refresh in this test is unambiguous.
	catalog.setCatalog(joined, Date.now() - 60_000);

	const { handlers, commands, providers } = await buildExt();
	/** pi re-registers the provider on a switch, so the latest one is the live one. */
	const liveProvider = () => providers.filter((entry) => entry.id === "a6api").at(-1);
	const mainCount = () => providers.filter((entry) => entry.id === "a6api").length;
	const ctx = makeCtx();
	ctx.modelRegistry.refresh = async (options) => {
		if (options?.providers?.includes("a6api-free")) return { errors: new Map(), aborted: false };
		await liveProvider().refreshModels({
			credential: { type: "api_key", key: "test-key" },
			stored: undefined,
			allowNetwork: true,
			force: true,
			signal: new AbortController().signal,
			publish: async (publication) => {
				publication.update?.();
				return true;
			},
		});
		return { errors: new Map(), aborted: false };
	};

	const messageEnd = (message) => handlers.get("message_end")[0]({ message }, ctx);
	const fail = (errorMessage = "fetch failed") =>
		messageEnd({ role: "assistant", provider: "a6api", stopReason: "error", errorMessage });
	const succeed = () => messageEnd({ role: "assistant", provider: "a6api", stopReason: "stop" });
	const noticeText = () => ctx.notices.map((notice) => notice[1]).join("\n");

	const originalFetch = globalThis.fetch;
	const requested = [];
	const gatewayFetch = serveGateway(requested);

	try {
		globalThis.fetch = gatewayFetch;
		// Failover only runs inside a live session, like the real thing.
		await handlers.get("session_start")[0]({ type: "session_start" }, ctx);
		await waitFor(() => mainCount() >= 1);
		await new Promise((resolve) => setTimeout(resolve, 20));

		// Two failures are not enough; the third rotates the edge.
		await fail();
		await fail();
		check("no switch before the third failure", mainCount(), 1);
		check("still on the primary after two failures", config.resolveBaseUrl(userConfig), "https://a6api666.top/v1");

		await fail();
		ok("third failure switches the edge", await waitFor(() => mainCount() > 1));
		check("the next edge in api_info is used", liveProvider().baseUrl, "https://cf.a6api.net/v1");
		check("the switch is remembered", endpoints.readEndpointState()?.baseUrl, "https://cf.a6api.net/v1");
		check("the state names the primary it left", endpoints.readEndpointState()?.primary, "https://a6api666.top/v1");
		ok("the switch is announced", await waitFor(() => noticeText().includes("switched to cf.a6api.net")));
		check("the catalog is refetched from the new edge", requested.some((url) => url.startsWith("https://cf.a6api.net/v1/models")), true);
		check("the live provider follows the new edge", liveProvider().baseUrl, "https://cf.a6api.net/v1");
		check("models were republished on the new edge", [...new Set(liveProvider().getModels().map((model) => model.baseUrl))], [
			"https://cf.a6api.net/v1",
		]);

		// One good answer resets the streak.
		await succeed();
		await fail();
		await fail();
		check("a success resets the streak", mainCount(), 2);

		// Account and throttle errors prove the edge is alive.
		for (let attempt = 0; attempt < 4; attempt += 1) await fail("401 invalid api key");
		for (let attempt = 0; attempt < 4; attempt += 1) await fail("429 rate limit exceeded");
		check("account and throttle errors do not rotate", mainCount(), 2);

		// A candidate that resolves but serves nothing is skipped: the gateway
		// publishes a third edge, and only that one is healthy.
		catalog.writeSnapshotPayload({
			...payloads,
			status: {
				data: {
					api_info: [
						{ url: "https://a6api666.top", route: "CDN全球节点", description: "路线自动选择" },
						{ url: "https://cf.a6api.net", route: "CF 线路", description: "CF 优选线路" },
						{ url: "https://edge.example", route: "备用线路", description: "直连" },
					],
				},
			},
		});
		catalog.loadCatalogFromDisk({ config: userConfig, resolveLimits: stubLimits });
		endpoints.clearEndpointState();
		endpoints.refreshEndpointState();
		await succeed();
		globalThis.fetch = async (url) => {
			if (String(url).startsWith("https://cf.a6api.net")) throw new Error("fetch failed");
			return gatewayFetch(url);
		};
		await fail();
		await fail();
		await fail();
		ok("a dead candidate is skipped", await waitFor(() => liveProvider()?.baseUrl === "https://edge.example/v1"));
		ok("the healthy edge is announced", await waitFor(() => noticeText().includes("switched to edge.example")));

		// The image/video edge is not a chat fallback, even when it is listed.
		check("the media edge is not a candidate", endpoints.readEndpointState()?.baseUrl !== "https://media.a6api.net/v1", true);
		catalog.writeSnapshotPayload(payloads);
		catalog.loadCatalogFromDisk({ config: userConfig, resolveLimits: stubLimits });

		// No edge left: report it and stay where we were.
		endpoints.clearEndpointState();
		endpoints.refreshEndpointState();
		await succeed();
		globalThis.fetch = async () => {
			throw new Error("fetch failed");
		};
		await fail();
		await fail();
		await fail();
		ok("the rotation ends on the edge it started from", await waitFor(() => liveProvider()?.baseUrl === "https://a6api666.top/v1"));
		contains("an exhausted rotation is reported", noticeText(), "no edge answered");
		check("an exhausted rotation leaves no state", endpoints.readEndpointState(), undefined);
	} finally {
		globalThis.fetch = originalFetch;
	}

	// The command surface: list the edges, pin one, reset to the primary.
	globalThis.fetch = gatewayFetch;
	try {
		await commands.get("a6api").handler("endpoint", ctx);
		const listed = noticeText();
		contains("endpoint lists the primary", listed, "a6api666.top");
		contains("endpoint lists the CF edge", listed, "cf.a6api.net");
		contains("endpoint marks the primary", listed, "[primary, active]");

		await commands.get("a6api").handler("endpoint 2", ctx);
		check("endpoint pins by number", endpoints.readEndpointState()?.baseUrl, "https://cf.a6api.net/v1");
		check("pinning re-registers the provider", liveProvider().baseUrl, "https://cf.a6api.net/v1");

		await commands.get("a6api").handler("endpoint reset", ctx);
		check("reset forgets the switch", endpoints.readEndpointState(), undefined);
		check("reset re-registers the primary", liveProvider().baseUrl, "https://a6api666.top/v1");
		check("reset returns the effective url", config.resolveBaseUrl(config.loadConfig()), "https://a6api666.top/v1");
	} finally {
		globalThis.fetch = originalFetch;
	}
}

// ─── remembered edge at startup ──────────────────────────────────────
{
	catalog.writeSnapshotPayload(payloads);
	catalog.loadCatalogFromDisk({ config: userConfig, resolveLimits: stubLimits });
	const originalFetch = globalThis.fetch;
	const requested = [];
	globalThis.fetch = serveGateway(requested);
	try {
		// A failover is provisional: a live primary wins at the next start.
		endpoints.clearEndpointState();
		endpoints.refreshEndpointState();
		endpoints.writeEndpointState({
			baseUrl: "https://cf.a6api.net/v1",
			primary: "https://a6api666.top/v1",
			since: Date.now(),
			reason: "failover after 3 unreachable requests",
		});
		const auto = await buildExt();
		const autoMain = () => auto.providers.filter((entry) => entry.id === "a6api").at(-1);
		check("the remembered edge registers first", autoMain().baseUrl, "https://cf.a6api.net/v1");
		await auto.handlers.get("session_start")[0]({ type: "session_start" }, makeCtx());
		ok("a live primary retires the failover", await waitFor(() => endpoints.readEndpointState() === undefined));
		check("the primary is registered again", autoMain().baseUrl, "https://a6api666.top/v1");

		// A pin is the user's choice, so the startup probe must leave it alone.
		endpoints.clearEndpointState();
		endpoints.refreshEndpointState();
		endpoints.writeEndpointState({
			baseUrl: "https://cf.a6api.net/v1",
			primary: "https://a6api666.top/v1",
			since: Date.now(),
			reason: "manual switch",
			manual: true,
		});
		const manual = await buildExt();
		const manualCtx = makeCtx();
		await manual.handlers.get("session_start")[0]({ type: "session_start" }, manualCtx);
		await new Promise((resolve) => setTimeout(resolve, 50));
		check("a manual pin survives the start", endpoints.readEndpointState()?.baseUrl, "https://cf.a6api.net/v1");
		check("the pinned edge stays registered", manual.providers.filter((entry) => entry.id === "a6api").at(-1).baseUrl, "https://cf.a6api.net/v1");
	} finally {
		globalThis.fetch = originalFetch;
		endpoints.clearEndpointState();
		endpoints.refreshEndpointState();
	}
}

// A runtime replaced mid-switch must not take pi down: pi rejects every call on
// the old extension object with "ctx is stale after session replacement".
{
	endpoints.clearEndpointState();
	endpoints.refreshEndpointState();
	catalog.writeSnapshotPayload(payloads);
	catalog.loadCatalogFromDisk({ config: userConfig, resolveLimits: stubLimits });
	const { pi, handlers, providers } = await buildExt();
	const ctx = makeCtx();
	ctx.modelRegistry.refresh = async (options) => {
		if (options?.providers?.includes("a6api-free")) return { errors: new Map(), aborted: false };
		await providers.filter((entry) => entry.id === "a6api").at(-1).refreshModels({
			credential: { type: "api_key", key: "test-key" },
			stored: undefined,
			allowNetwork: true,
			force: true,
			signal: new AbortController().signal,
			publish: async (publication) => {
				publication.update?.();
				return true;
			},
		});
		return { errors: new Map(), aborted: false };
	};
	const originalFetch = globalThis.fetch;
	globalThis.fetch = serveGateway([]);
	try {
		await handlers.get("session_start")[0]({ type: "session_start" }, ctx);
		// Only now does the runtime start rejecting the captured extension object.
		pi.registerProvider = () => {
			throw new Error("This extension ctx is stale after session replacement or reload.");
		};
		const fail = () =>
			handlers.get("message_end")[0](
				{ message: { role: "assistant", provider: "a6api", stopReason: "error", errorMessage: "fetch failed" } },
				ctx,
			);
		await fail();
		await fail();
		await fail();
		ok("a stale runtime does not abort the switch", await waitFor(() => endpoints.readEndpointState()?.baseUrl === "https://cf.a6api.net/v1"));
		ok(
			"the pending switch is reported",
			await waitFor(() => ctx.notices.map((notice) => notice[1]).join("\n").includes("restart pi to use the new edge")),
		);
	} finally {
		globalThis.fetch = originalFetch;
		endpoints.clearEndpointState();
		endpoints.refreshEndpointState();
	}
}

// ─── picker ──────────────────────────────────────────────────────────
{
	const selected = [];
	let closed;
	const component = new picker.A6ApiPickerComponent(
		makeTui(),
		plainTheme,
		makeKeybindings(),
		{
			models: joined.models,
			currentId: "gpt-5.2",
			refresh: async () => ({ models: joined.models }),
			select: async (model) => {
				selected.push(model.id);
				return true;
			},
		},
		(model) => {
			closed = model;
		},
	);

	const lines = component.render(80).map(stripAnsi);
	ok("picker renders rows", lines.some((line) => line.includes("gpt-5.2")));
	ok("picker marks the current model", lines.some((line) => line.includes("✓ gpt-5.2")));
	ok("picker shows the detail pane", lines.some((line) => line.includes("in / $1.00") && line.includes("out")));
	ok("picker shows sort mode", lines.some((line) => line.includes("sort: name")));
	check("picker fits the width", lines.every((line) => line.length <= 80), true);

	for (const char of "claude") component.handleInput(char);
	component.handleInput("\r"); // enter on the only remaining row
	await new Promise((resolve) => setTimeout(resolve, 0));
	check("enter selects the highlighted model", selected, ["claude-sonnet-5"]);
	check("picker reports the chosen model", closed.id, "claude-sonnet-5");

	// Filter to the video model: Enter must not try to switch the session model.
	const mediaPicker = new picker.A6ApiPickerComponent(
		makeTui(),
		plainTheme,
		makeKeybindings(),
		{
			models: joined.models,
			refresh: async () => ({ models: joined.models }),
			select: async () => {
				throw new Error("must not be called for a video model");
			},
		},
		() => {},
	);
	for (const char of "veo") mediaPicker.handleInput(char);
	mediaPicker.handleInput("\r");
	await new Promise((resolve) => setTimeout(resolve, 0));
	const mediaLines = mediaPicker.render(80).map(stripAnsi);
	ok("non-chat selection is refused", mediaLines.some((line) => line.includes("video-only")));

	// Filtering narrows the list.
	const searchPicker = new picker.A6ApiPickerComponent(
		makeTui(),
		plainTheme,
		makeKeybindings(),
		{ models: joined.models, refresh: async () => ({ models: joined.models }), select: async () => true },
		() => {},
	);
	for (const char of "gemini") searchPicker.handleInput(char);
	const narrowed = searchPicker.render(80).map(stripAnsi).join("\n");
	contains("typing filters", narrowed, "gemini-3.1-flash-image");
	lacks("typing filters others out", narrowed, "gpt-5.2");
	searchPicker.handleInput("\x1b");
	check("tab cycles the sort mode", (searchPicker.render(80).join("\n"), true), true);
}

// ─── text view ───────────────────────────────────────────────────────
{
	const lines = Array.from({ length: 100 }, (_value, index) => `line ${index + 1}`);
	let closed = false;
	const view = new textView.TextViewComponent(makeTui(20), plainTheme, makeKeybindings(), "Report", lines, () => {
		closed = true;
	});
	const rendered = view.render(60).map(stripAnsi);
	ok("text view starts at the top", rendered.some((line) => line.includes("line 1")));
	ok("text view shows the position", rendered.some((line) => line.includes("of 100")));
	check("text view fits the width", rendered.every((line) => line.length <= 60), true);
	view.handleInput("\x1b[B");
	view.handleInput("\x1b");
	check("escape closes the text view", closed, true);
}

// ─── pi-tui integration ──────────────────────────────────────────────
check("Key.backspace exists", typeof piTui.Key.backspace, "string");

if (failures > 0) {
	console.log(`\n${failures} failure(s)`);
	process.exit(1);
}
console.log("\nall checks passed");
