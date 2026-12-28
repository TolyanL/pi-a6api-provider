# pi-a6api-provider

[![License: MIT](https://img.shields.io/badge/license-MIT-blue.svg)](LICENSE)
[![Pi extension](https://img.shields.io/badge/pi-extension-blueviolet.svg)](https://pi.dev)

An [A6API](https://a6api.vip) provider and model browser for [Pi](https://pi.dev). A6API is an OpenAI-compatible model gateway — a new-api fork that fans out to OpenAI, Anthropic, Google, DeepSeek, Moonshot, Zhipu, Qwen, xAI, and others.

The extension adds provider support, image generation and editing, and model browsing:

1. **Provider `a6api`** with a catalog discovered from the gateway, so its models appear in `/model`, `Ctrl+P` and `/models` like a built-in provider, with real prices in `/session` and the account balance in the footer.
2. **Provider `a6api-free`** for the free-token offer: active free models (currently `gpt-6.2-sol`) with a zero price, discovered from the public offer endpoint and served with your free key.
3. **Image generation and editing**: `a6api_generate_image` calls A6API's OpenAI Images endpoint or chat completions for Gemini image models (such as `nano-banana-3`), and `a6api_edit_image` edits existing images through the Images edits endpoint or chat completions. Both return images directly to Pi and save them to disk.
4. **Model info**: `/a6api` opens a searchable model browser — price per million tokens, cache prices, long-context tiers, context/output limits, thinking levels, vendor, gateway groups, and per-call prices for image/video models.

## Features

- **Provider `a6api`** — models come from `GET /v1/models` and are registered like built-ins, so every model picker in Pi works unchanged.
- **Provider `a6api-free`** — free-token models come from the public `GET /api/free-token/public` (active offers, daily limits, reset countdown) and are registered with `$0` cost, so the footer and cost accounting never bill you for them. The daily check-in stays manual: run `/a6api free` for the status and the offer page link.
- **Free-key diagnostics** — the gateway's free-token errors are recognized and explained (check-in required, daily limit used up, model no longer free, offer disabled); they never trigger an edge failover, and the footer marks the state (`A6F free · 100/day 400k · check in`).
- **Real prices** — the gateway's ratios are converted to USD per million tokens (input, output, cache read/write, long-context tiers), and Pi's own cost accounting uses those numbers.
- **Balance in the footer** — the footer shows `A6 $<balance>`, read from `GET /v1/user/balance` with the relay key and refreshed at session start, on model switch, and after each `a6api` turn.
- **Model browser** — `/a6api` with fuzzy filtering, sort order by name / cheapest / largest context, and a detail pane that names the source of every limit.
- **Context estimates** — windows and output limits come from Pi's own vendor catalogs (or a sibling model), then the gateway's long-context floor, then a small family table.
- **Thinking levels** — `reasoning_effort` per model, with the level map taken from Pi's catalog: `xhigh`/`max` where the upstream has them, the right wire format per family (OpenAI, zai, deepseek, …), and none at all for models the catalog cannot describe.
- **Offline-safe catalog** — the raw payload is snapshotted to `~/.pi/agent/a6api-catalog.json`; on a failed refresh the newer of that snapshot and Pi's persisted catalog is used.
- **Per-model overrides** — `a6api.json` can fix a context window, an output limit, prices, capability flags, or hide a model entirely.
- **Edge failover** — the gateway publishes its edges in `GET /api/status` (`api_info`); after three unreachable requests in a row the provider moves to the next edge, remembers it, and returns to the primary once it answers again.

## Requirements

- [Pi](https://pi.dev) with extension support; interactive TUI mode for the browser.
- An A6API API key: `/login` → *A6API API key*, or `A6API_API_KEY` / `A6API_KEY` in the environment.
- Network access on the first launch — afterwards the snapshot works offline.

No build step and no runtime dependencies: Pi loads the TypeScript entry point directly. `@earendil-works/pi-ai`, `pi-coding-agent`, and `pi-tui` are declared as peer dependencies provided by the host.

## Installation

```sh
pi install git:github.com/TolyanL/pi-a6api-provider
```

Pin a tag or commit:

```sh
pi install git:github.com/TolyanL/pi-a6api-provider@v1.0.0
```

Try it for a single invocation without touching your settings:

```sh
pi -e git:github.com/TolyanL/pi-a6api-provider
```

From a local clone:

```sh
git clone https://github.com/TolyanL/pi-a6api-provider
pi install ./pi-a6api-provider
```

Restart Pi, or run `/reload`, after changing the extension. The package is npm-shaped (`keywords: ["pi-package"]`), so `pi install npm:pi-a6api-provider` works the same way if you publish it.

During development the extension can also be discovered from `~/.pi/agent/extensions/pi-a6api-provider` (a symlink to a clone) or loaded with `pi --extension ~/.pi/agent/extensions/pi-a6api-provider`. Load it **once**: Pi rejects duplicate tool names, so combining discovery with an explicit `--extension` for the same path fails.

## Usage

Connect the API key once (stored in `~/.pi/agent/auth.json`, never in git):

```text
/login
# → A6API API key
```

Alternatively set `A6API_API_KEY` (or `A6API_KEY`) in the environment. Then pick a model:

```text
/model
# → a6api/gpt-5.2, a6api/claude-sonnet-5, …
```

The catalog snapshot is built by the first session (a background refresh at session start) or by `/a6api refresh`; until then the provider lists no models, exactly like `pi-anymodel-provider` before its first refresh.

## Commands

| Command | Effect |
| --- | --- |
| `/a6api` | Model browser: filter, sort, details; enter switches the session model |
| `/a6api list [filter]` | Plain table (id, in/out price, context, flags), scrollable overlay |
| `/a6api <model>` | Details for one model, e.g. `/a6api claude-sonnet-5` |
| `/a6api refresh` | Reload `GET /v1/models` and `GET /api/pricing`, plus the free offer |
| `/a6api free` | Free-token status: offer state, limits, reset countdown, active models, check-in link |
| `/a6api free refresh` | Reload `GET /api/free-token/public` and re-register the `a6api-free` provider |
| `/a6api endpoint` | List the gateway edges, the active one, and the primary |
| `/a6api endpoint <n\|url>` | Pin an edge by number or URL and refresh the catalog |
| `/a6api endpoint reset` | Drop a remembered failover and go back to the primary |

Picker keys: `↑↓` move, `⏎` use model, `esc` close, typing filters, `tab` cycles sort (name / cheapest / largest context), `ctrl+r` refreshes.

Image models are available through `a6api_generate_image` and `a6api_edit_image`; video and embedding models remain browse-only. Both tools select the only available model automatically, or list available image model IDs and per-call prices when you have multiple. Choose an exact ID to generate or edit. Optional `size` and `quality` parameters are passed to OpenAI Images models; Gemini image models accept `aspect_ratio` (for example `16:9`) and `image_size` (`1K`, `2K`, `4K`, or model-dependent `8K`) through `google.image_config`. The tools request `b64_json` responses and download URL responses (including ranged downloads for slow hosts) so Pi can display images inline, and use the normal A6API key (`/login`, `A6API_API_KEY`, or `A6API_KEY`).

`a6api_edit_image` takes one or more source `images` as local file paths, `https` URLs, or base64 image data URLs. Image-generation models send them as JSON to `/v1/images/edits` (with optional `mask` for inpainting where the model supports it); chat-only Gemini models send text and image blocks to chat completions. Local files are read and encoded as data URLs, so keep each under 20 MiB and use PNG, JPEG, WebP, or GIF. Editing follows the same model selection and output rules as generation.

A6API rejects oversized chat requests with HTTP 413, so the provider tells Pi to resize images to at most 512 KiB of base64 (2000×2000, JPEG quality 80) before they enter conversation history. Generated and edited tool results are normalized this way automatically; a session that already contains a larger image needs compaction or a fresh session.

Every generated or edited image is also written to disk, `~/Pictures` by default, as `<YYYYMMDD-HHMMSS>-<model>.png` (the extension follows the real image format). Point it elsewhere with `imageDir` in `a6api.json` (`~` is expanded) or the `PI_A6API_IMAGE_DIR` environment variable, which wins over the config. A failed write never loses the image: it is still returned inline and the result says where it could not be saved.

For example, ask Pi to create a cinematic image of a red fox in a snowy pine forest, or to edit that saved image into a watercolor version. With more than one image model, run `a6api_generate_image` or `a6api_edit_image` with your chosen model ID from the available-model list. For Gemini image models, `nano-banana-3` accepts `aspect_ratio: "16:9"` and `image_size: "2K"`. Image generation and editing make paid API requests; the tools submit once and never retry automatically.

For the paid provider the footer status shows the account balance (`A6 $2.56`), read from `GET /v1/user/balance` with the relay key; it starts as `A6 $…` until the first answer arrives. The free provider keeps `A6F free · 100/day 400k`, with `· check in` or `· limit reached` after the matching free-key error. Pi's own cost accounting still uses the catalog prices, so the session cost is A6API's price, not the upstream vendor's list price.

## Configuration

Optional `~/.pi/agent/a6api.json`, re-read on every refresh:

```json
{
  "baseUrl": "https://a6api666.top/v1",
  "imageDir": "~/Pictures",
  "hidden": ["some-model"],
  "models": {
    "gpt-5.2": {
      "contextWindow": 400000,
      "maxTokens": 128000,
      "reasoning": true,
      "vision": true,
      "thinkingLevels": { "minimal": null, "low": "low", "high": "high", "max": "max" }
    }
  }
}
```

| Key | Meaning |
| --- | --- |
| `baseUrl` | Primary endpoint, e.g. a mirror gateway (`https://a6api666.top/v1`); the default |
| `failover` | Rotate to the next edge when requests cannot reach the gateway. Default: `true` |
| `failoverAfter` | Unreachable answers in a row before rotating. Default: `3` |
| `imageDir` | Where `a6api_generate_image` and `a6api_edit_image` save files; `~` is expanded. Default: `~/Pictures` |
| `hidden` | Ids that are never registered with Pi |
| `models.<id>.name` | Display name |
| `models.<id>.contextWindow` | Context window, overrides the estimate |
| `models.<id>.maxTokens` | Output limit, clamped to the context window |
| `models.<id>.reasoning` / `.vision` | Capability flags |
| `models.<id>.thinkingLevels` | Levels pi offers, replacing the catalog's. A string is the `reasoning_effort` value sent, `null` hides the level, a missing level keeps the default. `off` accepts only `null` |
| `models.<id>.cost` | USD per 1M tokens override (`input`, `output`, `cacheRead`, `cacheWrite`) |
| `models.<id>.compat` | Extra `openai-completions` compatibility flags |
| `models.<id>.hidden` | Hide just this model |

`A6API_CATALOG_TTL_MS` controls snapshot freshness (default one hour), `A6API_FREE_TTL_MS` the free offer snapshot (default 30 minutes), `A6API_PRICING_URL` points at a different pricing endpoint, `A6API_DEBUG=1` logs refresh and failover decisions to stderr, `PI_A6API_IMAGE_DIR` overrides `imageDir` for the image directory (used by the tests), and `PI_A6API_CONFIG` relocates the config file.

## Free tokens

A6API gives every account a system-generated free key that can call the current free models — today `gpt-6.2-sol`, 100 requests, 10M tokens and 300 attempts per day, resetting at 00:00 Beijing time (UTC+8). The free model unlocks after a daily check-in on [a6api.cc/#/free-token](https://a6api.cc/#/free-token).

The extension splits this into two parts:

- **Public offer data** (`GET /api/free-token/public`) needs no login. The free provider refreshes it (TTL 30 minutes, `A6API_FREE_TTL_MS` overrides), keeps the snapshot in `~/.pi/agent/a6api-free.json` for offline starts, and publishes the active free models as `a6api-free/<id>` at `$0`. When the offer changes, the next refresh re-registers the provider with the new model list; a disabled or empty offer publishes no free models.
- **Check-in and the account counters** need the website session, so they stay **manual**: open the offer page once a day and press "check in". `/a6api free` prints the limits, the reset countdown, the active models and the check-in link. There is no cookie storage and no automated check-in.

Use the free key with the free provider:

```text
/login
# → A6API Free API key
```

or set `A6API_FREE_KEY` (or `A6API_FREE_TOKEN`). An ordinary A6API key still bills these models normally — the free key is a separate key and cannot be used for anything else.

When a free-key request is rejected, the error code is recognized and explained instead of looking like a network failure:

| Code | Meaning | What the extension does |
| --- | --- | --- |
| `1433 free_token_checkin_required` | Today's check-in is missing | Reminds you with the offer page link; the footer says `check in` |
| `1426 free_token_daily_limit_reached` | Daily request/token limit used up | Reports the reset countdown; the footer says `limit reached` |
| `1430 free_token_model_not_free` | Model left the free offer | Refreshes the free model list |
| `1427 free_token_disabled` | Offer is not available for this account | Explains the state |

None of these rotate the gateway edge, and a successful free request clears the footer mark. Free keys only support text chat endpoints (`/v1/chat/completions`, `/v1/responses`, …), not image/video or account endpoints.

## Gateway edges and failover

A6API serves one gateway from several edges. They are not in the documentation — it names only the site — but the site's "API 地址 / 线路" block reads them from the public `GET /api/status`:

```json
{"data": {"api_info": [
  {"route": "CDN全球节点", "url": "https://a6api666.top", "description": "路线自动选择"},
  {"route": "CF 线路",     "url": "https://cf.a6api.net",  "description": "CF 优选线路"},
  {"route": "图片/视频",   "url": "https://media.a6api.net", "description": "推荐图片/视频优先使用直链"}
]}}
```

The catalog refresh fetches that list together with the models and pricing and stores it in the snapshot, so the edges are known even offline. `media.a6api.net` is skipped: it is the image/video edge, meant for direct media links, so chat requests never go there — `MEDIA_BASE_URL` in `endpoints.ts` names it, and the filter matches both its host and the `图片/视频` route label. `cf.a6api.net` is built in as a fallback for a fresh install whose primary is already dead. Every URL is normalized to a base ending in `/v1`.

Failover keeps a counter of **unreachable** answers — transport failures, dropped streams, 5xx — as reported by Pi's own `isRetryableAssistantError` plus a filter that removes answers proving the edge is alive: `401`/`403`, `429`, quota, billing and context-overflow errors never rotate the endpoint. When the counter reaches `failoverAfter` (3 by default), the provider walks the edge list:

1. The next edge is activated: the state file is written and the provider is re-registered, so the live session model points at the new host (the config-only `registerProvider(id, { baseUrl })` shortcut would drop a native provider, so the provider is rebuilt instead).
2. A real catalog refresh from that host decides whether the switch worked. A host that resolves but serves nothing is skipped.
3. If no edge answers, the provider returns to the one it started from and reports it.

The choice is stored in `~/.pi/agent/a6api-endpoint.json` (`{ baseUrl, primary, since, reason, manual? }`), which is separate from `a6api.json` so a machine switch never rewrites your config. The file is written first and the provider re-registration is best-effort: a switch can land after pi replaced the extension runtime (`/reload`, session switch), where pi kills the process for any call on the old object. In that case the decision is kept and applied on the next start, and the status line says so. A remembered switch wins over `baseUrl` until either `/a6api endpoint reset` clears it, or `baseUrl` in the config changes, which retires the stale state. At startup the primary is probed once (a plain `GET /api/status`, 5 s timeout): if it answers, the provider returns to it, otherwise it keeps the working edge. An edge pinned by hand (`/a6api endpoint <n|url>`) is exempt — it is the user's choice, so the probe leaves it alone and only a reset moves it. While a switch is active the footer status carries the host, e.g. `A6 $2.56 · cf.a6api.net`.

## Where the numbers come from

The data flow mirrors `pi-anymodel-provider`: **one** `fetchCatalogPayload()` per refresh returns the raw payload, `writeSnapshotPayload()` stores it verbatim in `~/.pi/agent/a6api-catalog.json`, `parseCatalog()` turns it into models, and `loadCatalogFromDisk()` restores it before the provider registers.

Refreshing is launch-driven: every Pi start performs a **forced** refresh (`force: true` bypasses the TTL), with up to three attempts and 600 ms backoff. `A6API_CATALOG_TTL_MS` (default 1h) only gates Pi's own mid-session refresh triggers, such as opening `/model`; set it to `0` to refetch on those too. `/a6api refresh` and `ctrl+r` in the browser always force a fetch.

When a refresh fails, Pi keeps whatever the provider published last and the extension returns the **newer of two caches** instead of an empty list: the raw snapshot (`a6api-catalog.json`) and Pi's own persisted catalog (`models-store.json`, handed to the provider as `context.stored`). Returning `[]` is never an option — Pi persists whatever `fetchModels` returns, so an empty answer would wipe the offline catalog. An empty or partial gateway reply is treated the same way as an error.

The payload itself has two halves, because A6API publishes less than AnyModel in one place:

- `models` — `GET /v1/models` (needs the key): what this token may call, with the endpoint types the gateway exposes per model;
- `pricing` — `GET /api/pricing` (public): ratios, groups, vendors, long-context tiers, per-call prices.
- `balance` — `GET /v1/user/balance` (relay key): available balance, refreshed with a 15 s minimum interval and after every paid turn.

Both are fetched together and stored as one payload `{ models, pricing }`, then joined here; a model listed by only one of them still appears, with the missing half marked as unknown.

### Pricing ratios

The gateway publishes **ratios**, not money. Its own model page converts them as `usd_per_million = ratio * 2 * group_ratio` (ratio `0.5` → `$1/M`), which is what this extension applies, together with `completion_ratio` for output, `cache_ratio`/`create_cache_ratio` for cache reads/writes, and the multipliers in `long_context_pricing` mapped onto Pi's cost tiers. Prices are the public `default`-group prices; a token in a special group can pay less.

### Context windows and output limits

**These are not published by the gateway.** They are resolved, in order, from:

1. `models.<id>.contextWindow`/`maxTokens` in the config file,
2. **Pi's own built-in catalog for the model's vendor** — the data Pi uses for native providers, matched by id (`claude-sonnet-5` → `anthropic`, `gpt-5.4` → `openai`, `qwen3.8-max` → Alibaba's Qwen plan catalog, `mimo-*` → `xiaomi`, …). Aggregator catalogs (opencode, github-copilot, openrouter) are never consulted, because they list foreign models with their own limits,
3. the closest sibling in that vendor catalog when the exact id is newer than the catalog (`gpt-5.6` → `gpt-5.6-sol`, `gemini-3-pro-preview` → the Gemini 3 generation),
4. `long_context_pricing.threshold` from the gateway as a floor — the gateway charging a long-context tier proves the model accepts that much,
5. a small family table for models no source knows (`longcat-*`, `step-*`, `hy*`, `claude-mythos-5`, …).

So the values are not uniform: on the current catalog `claude-opus-4-8` is 1M, `gpt-5.4` is 272k, `gpt-5.2` is 400k, `grok-4.7` is 500k, `gemini-*` is 1M, `kimi-k3` is 1M, `longcat`/`step`/`hy` are 131k. The info command shows the source in the detail pane (`pi catalog · anthropic`, `pi catalog sibling · openai`, `gateway long-context tier`, `family table`, `a6api.json`) and marks the weak sources with `~` in the table. Override any model in `a6api.json` when the estimate is wrong for the upstream you route to.

### Reasoning levels and request shape

**The gateway publishes no reasoning information at all** — `GET /v1/models` lists ids, `/api/pricing` carries ratios, and the dashboard endpoints that might describe capabilities need a web login. The levels therefore come from pi's own built-in catalog, the same data that supplies the context windows, but matched **strictly**: the same id, or the same id with a date stamp or variant suffix trimmed (`deepseek-v4.1-flash-1017` → `deepseek-v4.1-flash`). A sibling model's levels are never reused, because a neighbouring model's effort range says nothing about this one.

The match is tried against every catalog, not only the owning vendor's: the host a model is listed under is still the same model. On the current gateway catalog 81 of 128 chat models get levels this way; the rest keep the plain `reasoning` flag, thinking still streams as `reasoning_content`, and no `reasoning_effort` is sent for them.

A model with levels gets three things together: the level map (`thinkingLevels`), the wire format `thinkingFormat`, and `supportsReasoningEffort: true`. All three come from the catalog entry that supplied the levels — a `zai` model must go out as zai thinking, not as a bare OpenAI effort. Without levels the effort field stays off: the gateway forwards it to whatever upstream the route picks, and an upstream that does not know the field rejects the request.

One value is deliberately dropped: a catalog's `off` string (`"none"`, `"off"`) belongs to that host's contract, so it is not forwarded — with no value pi sends nothing and the upstream keeps its own default. `null` is kept as-is, since it means the model cannot turn thinking off wherever it runs.

`/a6api` shows what pi offers per model in the detail pane, with the catalog provider:

```
deepseek-v4.1-flash — DeepSeek V4.1 Flash
  context   200k (pi catalog · deepseek) · output 65k
  thinking  off, low, high, xhigh, max (pi catalog · huggingface)
```

Override any model in `a6api.json` when the upstream disagrees with pi's data. Naming levels there is what enables reasoning effort on the wire, and the override replaces the catalog's levels rather than merging with them.

```json
{ "models": { "gpt-5.2": { "thinkingLevels": { "low": "low", "high": "high", "max": "max" } } } }
```

Requests are sent with `max_tokens` (not `max_completion_tokens`), which every upstream behind the gateway accepts.

## Limitations

- The first start after installation has no catalog until the refresh completes; offline without a snapshot, the provider lists no models.
- Context windows and output limits are estimates — the gateway does not publish them, so the resolution chain above can be wrong for a newer or rarer model.
- Thinking levels are inherited from pi's catalog, so they describe the upstream model, not the route: the gateway may serve a request from a provider that clamps or ignores `reasoning_effort`, and the extension cannot see which one answered.
- Prices are `default`-group prices; a special-group token pays less, and the extension cannot see the group.
- Image, video, and embedding models cannot be selected as the session model; image models are callable through `a6api_generate_image` and `a6api_edit_image`.
- The daily free-token check-in is manual: without a website session the extension cannot check in for you, and it cannot read your own per-account usage counters — it shows the public offer limits and reacts to the gateway's free-key errors.
- The browser is TUI-only; `/a6api list` and `/a6api <model>` still work as plain text elsewhere.

## Layout

| File | Role |
| --- | --- |
| `index.ts` | Provider registration, catalog refresh, status, `/a6api` command |
| `catalog.ts` | Join of both payloads, model definitions, snapshot |
| `pricing.ts` | `GET /api/pricing` parsing and ratio → USD conversion |
| `estimate.ts` | Family table for context/output limits, and the pi-catalog lookup for limits and thinking levels |
| `config.ts` | `~/.pi/agent/a6api.json` and the effective endpoint |
| `endpoints.ts` | `api_info` edges, failover state, unreachable classification |
| `free.ts` | `GET /api/free-token/public` parsing, free offer snapshot, `a6api-free` model definitions |
| `image.ts` | `a6api_generate_image` and `a6api_edit_image` tools, model selection, and image request routing |
| `image-input.ts` | Edit source and mask validation; local files become data URLs |
| `image-store.ts` | Image directory resolution and saving generated/edited files |
| `image-client.ts` | Image HTTP requests, response validation, and ranged downloads |
| `image-parse.ts` | Chat-completion image extraction |
| `info.ts` | Summary, table, and detail text |
| `picker.ts` | TUI model browser |
| `text-view.ts` | Scrollable overlay for long command output |

## Development

```sh
npm test    # node tests/a6api.test.mjs
```

The harness loads the extension through Pi's own `jiti`, uses fixture payloads and a stubbed fetch instead of the network, and sandboxes the agent dir in `/tmp`. Image-tool checks read `tests/fixtures/image-generation.json` and cover the Images generation and edits endpoints, file/URL/data-URL edit inputs and masks, Gemini chat-completion responses, ranged downloads, and saving into a temp `PI_A6API_IMAGE_DIR`; they never call an image model and never write into the real `~/Pictures`. It covers ratio math, tiers, per-call models, the `/v1/models` + `/api/pricing` + `/api/status` join, config overrides, model definitions, snapshot round-trip, the free offer payload and snapshot, the zero-priced `a6api-free` provider and its refresh, free-key error diagnostics, the provider refresh (against a stubbed `fetch`), edge parsing and rotation, the three-strike failover end to end (success resets it, `401`/`429` never rotate, a dead candidate is skipped, an exhausted rotation restores the previous edge), the command handlers, and the picker/text view input handling.

## License

[MIT](LICENSE) © TolyanL
