import { Type } from "typebox";
import { defineTool, type ExtensionAPI, type ExtensionToolContext } from "@earendil-works/pi-coding-agent";
import { getCatalog, getCatalogModel, type CatalogModel } from "./catalog.ts";
import { loadConfig, resolveBaseUrl } from "./config.ts";
import { asArray, asRecord, asString } from "./json.ts";
import { pricePair } from "./info.ts";
import {
	buildImageHeaders,
	downloadImage,
	imageFromBase64,
	requestImagePayload,
	type GeneratedImage,
	type ImageOptions,
} from "./image-client.ts";
import { extractChatImageRef } from "./image-parse.ts";
import { saveImage } from "./image-store.ts";

const IMAGE_TIMEOUT_MS = 300_000;
const MAX_PROMPT_LENGTH = 10_000;
const AVAILABLE_ENDPOINTS = ["image-generation", "openai"];

function availableModels(): CatalogModel[] {
	return getCatalog().filter(
		(model) =>
			model.kind === "image" &&
			model.gatewayAvailable &&
			!model.hidden &&
			model.endpoints.some((endpoint) => AVAILABLE_ENDPOINTS.includes(endpoint)),
	);
}

function modelList(): string {
	const models = availableModels();
	if (models.length === 0) return "No image models are available in the A6API catalog. Refresh it with /a6api refresh.";
	return ["Available A6API image models:", ...models.map((model) => `- ${model.id} · ${pricePair(model)}`)].join("\n");
}

function usesChatEndpoint(model: CatalogModel | undefined): boolean {
	return model !== undefined && !model.endpoints.includes("image-generation") && model.endpoints.includes("openai");
}

function chatImageConfig(options: ImageOptions): Record<string, string> | undefined {
	const config: Record<string, string> = {};
	if (options.aspect_ratio?.trim()) config.aspect_ratio = options.aspect_ratio.trim();
	if (options.image_size?.trim()) config.image_size = options.image_size.trim();
	return Object.keys(config).length > 0 ? config : undefined;
}

async function generateViaChat(
	model: string,
	prompt: string,
	options: ImageOptions,
	baseUrl: string,
	headers: Record<string, string>,
	signal: AbortSignal | undefined,
) {
	const body: Record<string, unknown> = {
		model,
		messages: [{ role: "user", content: prompt }],
	};
	const config = chatImageConfig(options);
	if (config) body.google = { image_config: config };

	const payload = await requestImagePayload(
		`${baseUrl}/chat/completions`,
		headers,
		body,
		signal,
		IMAGE_TIMEOUT_MS,
		"A6API image generation timed out after 5 minutes.",
	);
	const ref = extractChatImageRef(payload);
	if (!ref) {
		const choice = asRecord(asArray(asRecord(payload)?.choices)[0]);
		const message = asRecord(choice?.message);
		const text = asString(message?.content) ?? asString(message?.refusal);
		throw new Error(`A6API returned no image in the chat response for ${model}${text ? `: ${text.slice(0, 400)}` : "."}`);
	}
	if (ref.kind === "url") return downloadImage(ref.url, "chat", undefined, signal);
	return imageFromBase64(ref.data, ref.mimeType, "chat");
}

async function generateViaImages(
	model: string,
	prompt: string,
	options: ImageOptions,
	baseUrl: string,
	headers: Record<string, string>,
	signal: AbortSignal | undefined,
) {
	const body = {
		model,
		prompt,
		n: 1,
		response_format: "b64_json",
		...(options.size?.trim() ? { size: options.size.trim() } : {}),
		...(options.quality?.trim() ? { quality: options.quality.trim() } : {}),
	};
	const payload = await requestImagePayload(
		`${baseUrl}/images/generations`,
		headers,
		body,
		signal,
		IMAGE_TIMEOUT_MS,
		"A6API image generation timed out after 5 minutes.",
	);
	const result = asRecord(asArray(asRecord(payload)?.data)[0]);
	const revisedPrompt = asString(result?.revised_prompt);
	const image = asString(result?.b64_json);
	if (image) return imageFromBase64(image, asString(result?.mime_type), "images", revisedPrompt);
	const imageUrl = asString(result?.url);
	if (imageUrl) return downloadImage(imageUrl, "images", revisedPrompt, signal);
	throw new Error("A6API returned no image data or download URL.");
}

/** Write the file, then return it both inline and as a saved path. */
function finishImage(model: string, image: GeneratedImage) {
	let path: string | undefined;
	let saveError: string | undefined;
	try {
		path = saveImage(model, image.bytes, image.mimeType);
	} catch (error) {
		saveError = error instanceof Error ? error.message : String(error);
		console.warn(`[a6api] could not save the generated image: ${saveError}`);
	}
	const described = image.revisedPrompt ? ` Revised prompt: ${image.revisedPrompt}` : "";
	const saved = path ? ` Saved to ${path}.` : ` Not saved to disk: ${saveError}`;
	return {
		content: [
			{ type: "text" as const, text: `Generated image with ${model}.${saved}${described}` },
			{ type: "image" as const, data: Buffer.from(image.bytes).toString("base64"), mimeType: image.mimeType },
		],
		details: {
			model,
			mimeType: image.mimeType,
			route: image.route,
			revisedPrompt: image.revisedPrompt,
			sourceUrl: image.sourceUrl,
			path,
			bytes: image.bytes.length,
			saveError,
		},
	};
}

export async function generateImage(
	model: string,
	prompt: string,
	options: ImageOptions,
	signal: AbortSignal | undefined,
	ctx: ExtensionToolContext,
) {
	const trimmed = prompt.trim();
	if (!trimmed) throw new Error("Image prompt cannot be empty.");
	if (trimmed.length > MAX_PROMPT_LENGTH) throw new Error(`Image prompt cannot exceed ${MAX_PROMPT_LENGTH} characters.`);
	if (signal?.aborted) throw new Error("Image generation was cancelled.");

	const auth = await ctx.modelRegistry.getProviderAuth("a6api");
	const apiKey = auth?.auth.apiKey;
	if (!apiKey) throw new Error("A6API API key is missing. Sign in with /login or set A6API_API_KEY.");
	const baseUrl = (auth.auth.baseUrl ?? resolveBaseUrl(loadConfig())).replace(/\/+$/, "");
	const headers = buildImageHeaders(auth.auth.headers, apiKey);

	const image = usesChatEndpoint(getCatalogModel(model))
		? await generateViaChat(model, trimmed, options, baseUrl, headers, signal)
		: await generateViaImages(model, trimmed, options, baseUrl, headers, signal);
	return finishImage(model, image);
}

export function registerImageTool(pi: ExtensionAPI): void {
	pi.registerTool(
		defineTool({
			name: "a6api_generate_image",
			label: "Generate image",
			description:
				"Generate one image with an A6API image model. Uses the A6API Images endpoint for image-generation models and chat completions for Gemini image models such as nano-banana-3. Use an exact model ID from the A6API image catalog.",
			promptSnippet: "Generate an image with an A6API image model",
			parameters: Type.Object({
				prompt: Type.String({ description: "Detailed description of the image to generate." }),
				model: Type.Optional(Type.String({ description: "Exact A6API image model ID. Omit when only one image model is available." })),
				size: Type.Optional(Type.String({ description: "Optional size for OpenAI Images models, for example 1024x1024." })),
				quality: Type.Optional(Type.String({ description: "Optional quality for OpenAI Images models, for example standard or hd." })),
				aspect_ratio: Type.Optional(
					Type.String({ description: "Optional aspect ratio for Gemini image models, for example 1:1 or 16:9." }),
				),
				image_size: Type.Optional(
					Type.String({ description: "Optional resolution for Gemini image models: 1K, 2K, 4K, or 8K (model-dependent)." }),
				),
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
