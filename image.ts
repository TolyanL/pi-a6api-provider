import { Type } from "typebox";
import { defineTool, type ExtensionAPI, type ExtensionToolContext } from "@earendil-works/pi-coding-agent";
import { getCatalog } from "./catalog.ts";
import { loadConfig, resolveBaseUrl } from "./config.ts";
import { asArray, asRecord, asString } from "./json.ts";
import { pricePair } from "./info.ts";

const IMAGE_TIMEOUT_MS = 300_000;
const DOWNLOAD_TIMEOUT_MS = 60_000;
const MAX_PROMPT_LENGTH = 10_000;
const MAX_IMAGE_BYTES = 20 * 1024 * 1024;
const MAX_RESPONSE_BYTES = 24 * 1024 * 1024;
const MAX_ERROR_BYTES = 1024 * 1024;
const SUPPORTED_MIME_TYPES = new Set(["image/png", "image/jpeg", "image/webp", "image/gif"]);

function availableModels() {
	return getCatalog().filter(
		(model) => model.kind === "image" && model.gatewayAvailable && model.endpoints.includes("image-generation") && !model.hidden,
	);
}

function modelList(): string {
	const models = availableModels();
	if (models.length === 0) return "No image models are available in the A6API catalog. Refresh it with /a6api refresh.";
	return ["Available A6API image models:", ...models.map((model) => `- ${model.id} · ${pricePair(model)}`)].join("\n");
}

function imageError(payload: unknown, status: number, raw: string): string {
	const root = asRecord(payload);
	const error = asRecord(root?.error);
	const detail = asString(error?.message) ?? asString(root?.message) ?? raw.trim().slice(0, 400);
	const code = asString(error?.code);
	return `A6API image generation failed (HTTP ${status})${code ? ` ${code}` : ""}${detail ? `: ${detail}` : ""}`;
}

function imageMimeType(value: string | undefined): string | undefined {
	const mime = value?.split(";")[0]?.trim().toLowerCase();
	if (mime === "image/jpg") return "image/jpeg";
	return mime && SUPPORTED_MIME_TYPES.has(mime) ? mime : undefined;
}

function sniffImageMime(bytes: Uint8Array): string | undefined {
	if (bytes.length >= 8 && bytes[0] === 0x89 && bytes[1] === 0x50 && bytes[2] === 0x4e && bytes[3] === 0x47) return "image/png";
	if (bytes.length >= 3 && bytes[0] === 0xff && bytes[1] === 0xd8 && bytes[2] === 0xff) return "image/jpeg";
	if (bytes.length >= 6 && bytes[0] === 0x47 && bytes[1] === 0x49 && bytes[2] === 0x46) return "image/gif";
	if (bytes.length >= 12 && bytes[0] === 0x52 && bytes[1] === 0x49 && bytes[2] === 0x46 && bytes[3] === 0x46 && bytes[8] === 0x57 && bytes[9] === 0x45 && bytes[10] === 0x42 && bytes[11] === 0x50) return "image/webp";
	return undefined;
}

async function readBody(response: Response, maxBytes: number): Promise<Uint8Array> {
	const declaredLength = Number(response.headers.get("content-length"));
	if (Number.isFinite(declaredLength) && declaredLength > maxBytes) {
		throw new Error(`Response exceeds the ${maxBytes} byte limit.`);
	}
	if (!response.body) return new Uint8Array(0);
	const reader = response.body.getReader();
	const chunks: Uint8Array[] = [];
	let size = 0;
	try {
		while (true) {
			const { done, value } = await reader.read();
			if (done) break;
			size += value.length;
			if (size > maxBytes) {
				await reader.cancel();
				throw new Error(`Response exceeds the ${maxBytes} byte limit.`);
			}
			chunks.push(value);
		}
	} finally {
		reader.releaseLock();
	}
	const body = new Uint8Array(size);
	let offset = 0;
	for (const chunk of chunks) {
		body.set(chunk, offset);
		offset += chunk.length;
	}
	return body;
}

async function responseJson(response: Response): Promise<unknown> {
	let body: Uint8Array;
	try {
		body = await readBody(response, MAX_RESPONSE_BYTES);
	} catch (error) {
		if (error instanceof Error && error.message.includes("byte limit")) throw new Error("A6API image response exceeds the 24 MiB limit.");
		throw error;
	}
	try {
		return JSON.parse(new TextDecoder().decode(body)) as unknown;
	} catch {
		throw new Error(`A6API returned invalid JSON (HTTP ${response.status}).`);
	}
}

async function responseError(response: Response): Promise<Error> {
	let raw = "";
	try {
		raw = new TextDecoder().decode(await readBody(response, MAX_ERROR_BYTES));
	} catch {
		// The status line still explains the failure when the body is unreadable.
	}
	let payload: unknown;
	try {
		payload = JSON.parse(raw) as unknown;
	} catch {
		payload = undefined;
	}
	return new Error(imageError(payload, response.status, raw));
}

function combinedSignal(signal: AbortSignal | undefined, timeoutMs: number): { signal: AbortSignal; timeout: AbortSignal } {
	const timeout = AbortSignal.timeout(timeoutMs);
	return { signal: signal ? AbortSignal.any([signal, timeout]) : timeout, timeout };
}

function inlineImage(model: string, data: string, mimeType: string, revisedPrompt: string | undefined, extra: Record<string, unknown> = {}) {
	return {
		content: [
			{ type: "text" as const, text: `Generated image with ${model}.${revisedPrompt ? ` Revised prompt: ${revisedPrompt}` : ""}` },
			{ type: "image" as const, data, mimeType },
		],
		details: { model, mimeType, revisedPrompt, ...extra },
	};
}

async function downloadImage(urlText: string, model: string, revisedPrompt: string | undefined, signal: AbortSignal | undefined) {
	let url: URL;
	try {
		url = new URL(urlText);
	} catch {
		throw new Error("A6API returned an invalid image URL.");
	}
	if (url.protocol !== "https:" && url.protocol !== "http:") {
		throw new Error(`A6API returned an unsupported image URL scheme: ${url.protocol}`);
	}
	const timeout = combinedSignal(signal, DOWNLOAD_TIMEOUT_MS);
	let response: Response;
	let bytes: Uint8Array;
	try {
		response = await fetch(url, { headers: { Accept: "image/*" }, signal: timeout.signal });
		if (!response.ok) throw new Error(`A6API image download failed (HTTP ${response.status}).`);
		bytes = await readBody(response, MAX_IMAGE_BYTES);
	} catch (error) {
		if (signal?.aborted) throw new Error("Image download was cancelled.");
		if (timeout.timeout.aborted) throw new Error("A6API image download timed out after 60 seconds.");
		if (error instanceof Error && error.message.includes("byte limit")) throw new Error("A6API image download exceeds the 20 MiB limit.");
		throw error;
	}
	const mimeType = imageMimeType(response.headers.get("content-type") ?? undefined) ?? sniffImageMime(bytes);
	if (!mimeType) throw new Error("A6API image download returned an unsupported image format.");
	return inlineImage(model, Buffer.from(bytes).toString("base64"), mimeType, revisedPrompt, { sourceUrl: urlText });
}

async function generateImage(
	model: string,
	prompt: string,
	options: { size?: string; quality?: string },
	signal: AbortSignal | undefined,
	ctx: ExtensionToolContext,
) {
	if (signal?.aborted) throw new Error("Image generation was cancelled.");
	const auth = await ctx.modelRegistry.getProviderAuth("a6api");
	const apiKey = auth?.auth.apiKey;
	if (!apiKey) throw new Error("A6API API key is missing. Sign in with /login or set A6API_API_KEY.");

	const baseUrl = auth.auth.baseUrl ?? resolveBaseUrl(loadConfig());
	const timeout = combinedSignal(signal, IMAGE_TIMEOUT_MS);
	const body = {
		model,
		prompt,
		n: 1,
		response_format: "b64_json",
		...(options.size ? { size: options.size } : {}),
		...(options.quality ? { quality: options.quality } : {}),
	};
	const headers: Record<string, string> = {};
	for (const [name, value] of Object.entries(auth.auth.headers ?? {})) {
		if (value !== null) headers[name] = value;
	}
	const headerNamed = (target: string): string | undefined => Object.keys(headers).find((name) => name.toLowerCase() === target);
	const authHeader = headerNamed("authorization");
	if (authHeader) headers[authHeader] = `Bearer ${apiKey}`;
	else headers.Authorization = `Bearer ${apiKey}`;
	const contentTypeHeader = headerNamed("content-type");
	if (contentTypeHeader) headers[contentTypeHeader] = "application/json";
	else headers["Content-Type"] = "application/json";
	headers.Accept = "application/json";

	let response: Response;
	try {
		response = await fetch(`${baseUrl.replace(/\/+$/, "")}/images/generations`, {
			method: "POST",
			headers,
			body: JSON.stringify(body),
			signal: timeout.signal,
		});
	} catch (error) {
		if (signal?.aborted) throw new Error("Image generation was cancelled.");
		if (timeout.timeout.aborted) throw new Error("A6API image generation timed out after 5 minutes.");
		throw error;
	}

	if (!response.ok) throw await responseError(response);
	const payload = await responseJson(response);
	const result = asRecord(asArray(asRecord(payload)?.data)[0]);
	const revisedPrompt = asString(result?.revised_prompt);

	const image = asString(result?.b64_json);
	if (image) {
		if (image.length > Math.ceil(MAX_IMAGE_BYTES / 3) * 4 || !/^[A-Za-z0-9+/]+={0,2}$/.test(image)) {
			throw new Error("A6API returned invalid or oversized base64 image data.");
		}
		const bytes = Buffer.from(image, "base64");
		if (bytes.length === 0 || bytes.length > MAX_IMAGE_BYTES || bytes.toString("base64") !== image) {
			throw new Error("A6API returned invalid or oversized base64 image data.");
		}
		const mimeType = imageMimeType(asString(result?.mime_type)) ?? sniffImageMime(bytes);
		if (!mimeType) throw new Error("A6API returned an unsupported image format.");
		return inlineImage(model, image, mimeType, revisedPrompt);
	}

	const imageUrl = asString(result?.url);
	if (imageUrl) return downloadImage(imageUrl, model, revisedPrompt, signal);
	throw new Error("A6API returned no image data or download URL.");
}

export function registerImageTool(pi: ExtensionAPI): void {
	pi.registerTool(
		defineTool({
			name: "generate_image",
			label: "Generate image",
			description: "Generate one image with an A6API image model. Use an exact model ID from the A6API image catalog.",
			promptSnippet: "Generate an image with an A6API image model",
			parameters: Type.Object({
				prompt: Type.String({ description: "Detailed description of the image to generate." }),
				model: Type.Optional(Type.String({ description: "Exact A6API image model ID. Omit when only one image model is available." })),
				size: Type.Optional(Type.String({ description: "Optional model-specific size, for example 1024x1024." })),
				quality: Type.Optional(Type.String({ description: "Optional model-specific quality, for example standard or hd." })),
			}),
			async execute(_toolCallId, params, signal, _onUpdate, ctx) {
				const prompt = params.prompt.trim();
				if (!prompt) throw new Error("Image prompt cannot be empty.");
				if (prompt.length > MAX_PROMPT_LENGTH) throw new Error(`Image prompt cannot exceed ${MAX_PROMPT_LENGTH} characters.`);

				const models = availableModels();
				if (!params.model && models.length > 1) {
					return { content: [{ type: "text", text: modelList() }], details: { availableModels: models.map((model) => model.id) } };
				}
				const selected = params.model ? models.find((model) => model.id === params.model) : models[0];
				if (!selected) {
					const listed = modelList();
					throw new Error(params.model ? `Unknown or unavailable A6API image model "${params.model}".\n${listed}` : listed);
				}

				return generateImage(selected.id, prompt, params, signal, ctx);
			},
		}),
	);
}
