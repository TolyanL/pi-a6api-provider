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
import { prepareImageInput } from "./image-input.ts";
import { extractChatImageRef } from "./image-parse.ts";
import { saveImage } from "./image-store.ts";

const IMAGE_TIMEOUT_MS = 300_000;
const MAX_PROMPT_LENGTH = 10_000;
const AVAILABLE_ENDPOINTS = ["image-generation", "openai"];

export interface ImageEditOptions extends ImageOptions {
	images: string[];
	mask?: string;
}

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

function normalizePrompt(prompt: string): string {
	const trimmed = prompt.trim();
	if (!trimmed) throw new Error("Image prompt cannot be empty.");
	if (trimmed.length > MAX_PROMPT_LENGTH) throw new Error(`Image prompt cannot exceed ${MAX_PROMPT_LENGTH} characters.`);
	return trimmed;
}

type ModelChoice =
	| { selected: CatalogModel }
	| { content: Array<{ type: "text"; text: string }>; details: { availableModels: string[] } };

function selectImageModel(requested: string | undefined): ModelChoice {
	const models = availableModels();
	if (!requested && models.length > 1) {
		return {
			content: [{ type: "text", text: modelList() }],
			details: { availableModels: models.map((model) => model.id) },
		};
	}
	const selected = requested ? models.find((model) => model.id === requested) : models[0];
	if (!selected) {
		const listed = modelList();
		throw new Error(requested ? `Unknown or unavailable A6API image model "${requested}".\n${listed}` : listed);
	}
	return { selected };
}

function chatImageConfig(options: ImageOptions): Record<string, string> | undefined {
	const config: Record<string, string> = {};
	if (options.aspect_ratio?.trim()) config.aspect_ratio = options.aspect_ratio.trim();
	if (options.image_size?.trim()) config.image_size = options.image_size.trim();
	return Object.keys(config).length > 0 ? config : undefined;
}

function chatContent(prompt: string, imageUrls: readonly string[]): unknown {
	if (imageUrls.length === 0) return prompt;
	return [
		{ type: "text", text: prompt },
		...imageUrls.map((url) => ({ type: "image_url", image_url: { url } })),
	];
}

async function requestViaChat(
	model: string,
	prompt: string,
	options: ImageOptions,
	baseUrl: string,
	headers: Record<string, string>,
	signal: AbortSignal | undefined,
	imageUrls: readonly string[] = [],
	timeoutMessage = "A6API image generation timed out after 5 minutes.",
) {
	const body: Record<string, unknown> = {
		model,
		messages: [{ role: "user", content: chatContent(prompt, imageUrls) }],
	};
	const config = chatImageConfig(options);
	if (config) body.google = { image_config: config };

	const payload = await requestImagePayload(
		`${baseUrl}/chat/completions`,
		headers,
		body,
		signal,
		IMAGE_TIMEOUT_MS,
		timeoutMessage,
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

function imagesBody(model: string, prompt: string, options: ImageOptions): Record<string, unknown> {
	return {
		model,
		prompt,
		n: 1,
		response_format: "b64_json",
		...(options.size?.trim() ? { size: options.size.trim() } : {}),
		...(options.quality?.trim() ? { quality: options.quality.trim() } : {}),
	};
}

async function parseImagesPayload(payload: unknown, signal: AbortSignal | undefined): Promise<GeneratedImage> {
	const result = asRecord(asArray(asRecord(payload)?.data)[0]);
	const revisedPrompt = asString(result?.revised_prompt);
	const image = asString(result?.b64_json);
	if (image) return imageFromBase64(image, asString(result?.mime_type), "images", revisedPrompt);
	const imageUrl = asString(result?.url);
	if (imageUrl) return downloadImage(imageUrl, "images", revisedPrompt, signal);
	throw new Error("A6API returned no image data or download URL.");
}

async function generateViaImages(
	model: string,
	prompt: string,
	options: ImageOptions,
	baseUrl: string,
	headers: Record<string, string>,
	signal: AbortSignal | undefined,
) {
	const payload = await requestImagePayload(
		`${baseUrl}/images/generations`,
		headers,
		imagesBody(model, prompt, options),
		signal,
		IMAGE_TIMEOUT_MS,
		"A6API image generation timed out after 5 minutes.",
	);
	return parseImagesPayload(payload, signal);
}

async function editViaImages(
	model: string,
	prompt: string,
	options: ImageEditOptions,
	imageUrls: readonly string[],
	mask: string | undefined,
	baseUrl: string,
	headers: Record<string, string>,
	signal: AbortSignal | undefined,
) {
	const body = {
		...imagesBody(model, prompt, options),
		...(imageUrls.length === 1 ? { image: imageUrls[0] } : { images: [...imageUrls] }),
		...(mask ? { mask } : {}),
	};
	const payload = await requestImagePayload(
		`${baseUrl}/images/edits`,
		headers,
		body,
		signal,
		IMAGE_TIMEOUT_MS,
		"A6API image editing timed out after 5 minutes.",
	);
	return parseImagesPayload(payload, signal);
}

/** Write the file, then return it both inline and as a saved path. */
function finishImage(model: string, image: GeneratedImage, verb = "Generated") {
	let path: string | undefined;
	let saveError: string | undefined;
	try {
		path = saveImage(model, image.bytes, image.mimeType);
	} catch (error) {
		saveError = error instanceof Error ? error.message : String(error);
		console.warn(`[a6api] could not save the ${verb.toLowerCase()} image: ${saveError}`);
	}
	const described = image.revisedPrompt ? ` Revised prompt: ${image.revisedPrompt}` : "";
	const saved = path ? ` Saved to ${path}.` : ` Not saved to disk: ${saveError}`;
	return {
		content: [
			{ type: "text" as const, text: `${verb} image with ${model}.${saved}${described}` },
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

async function imageAuth(ctx: ExtensionToolContext): Promise<{ apiKey: string; baseUrl: string; headers: Record<string, string> }> {
	const auth = await ctx.modelRegistry.getProviderAuth("a6api");
	const apiKey = auth?.auth.apiKey;
	if (!apiKey) throw new Error("A6API API key is missing. Sign in with /login or set A6API_API_KEY.");
	const baseUrl = (auth.auth.baseUrl ?? resolveBaseUrl(loadConfig())).replace(/\/+$/, "");
	return { apiKey, baseUrl, headers: buildImageHeaders(auth.auth.headers, apiKey) };
}

export async function generateImage(
	model: string,
	prompt: string,
	options: ImageOptions,
	signal: AbortSignal | undefined,
	ctx: ExtensionToolContext,
) {
	const trimmed = normalizePrompt(prompt);
	if (signal?.aborted) throw new Error("Image generation was cancelled.");

	const { apiKey, baseUrl, headers } = await imageAuth(ctx);
	const image = usesChatEndpoint(getCatalogModel(model))
		? await requestViaChat(model, trimmed, options, baseUrl, headers, signal)
		: await generateViaImages(model, trimmed, options, baseUrl, headers, signal);
	return finishImage(model, image);
}

export async function editImage(
	model: string,
	prompt: string,
	options: ImageEditOptions,
	signal: AbortSignal | undefined,
	ctx: ExtensionToolContext,
) {
	const trimmed = normalizePrompt(prompt);
	if (!options.images || options.images.length === 0) throw new Error("At least one source image is required.");
	const chat = usesChatEndpoint(getCatalogModel(model));
	if (chat && options.mask?.trim()) {
		throw new Error("Mask editing is only supported by A6API Images models; choose an image-generation model or omit mask.");
	}
	if (signal?.aborted) throw new Error("Image editing was cancelled.");

	const imageUrls = await Promise.all(options.images.map((image) => prepareImageInput(image, "image")));
	const mask = options.mask?.trim() ? await prepareImageInput(options.mask, "mask") : undefined;

	const { apiKey, baseUrl, headers } = await imageAuth(ctx);
	const image = chat
		? await requestViaChat(
				model,
				trimmed,
				options,
				baseUrl,
				headers,
				signal,
				imageUrls,
				"A6API image editing timed out after 5 minutes.",
			)
		: await editViaImages(model, trimmed, options, imageUrls, mask, baseUrl, headers, signal);
	return finishImage(model, image, "Edited");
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
				const prompt = normalizePrompt(params.prompt);
				const choice = selectImageModel(params.model);
				if (!("selected" in choice)) return choice;
				return generateImage(choice.selected.id, prompt, params, signal, ctx);
			},
		}),
	);

	pi.registerTool(
		defineTool({
			name: "a6api_edit_image",
			label: "Edit image",
			description:
				"Edit one or more existing images with an A6API image model. Source images may be local file paths, https URLs, or image data URLs. Uses the A6API Images edits endpoint for image-generation models and chat completions for chat-only Gemini image models. Use an exact model ID from the A6API image catalog.",
			promptSnippet: "Edit an image with an A6API image model",
			parameters: Type.Object({
				prompt: Type.String({ description: "Instructions describing how to edit the source image or images." }),
				images: Type.Array(Type.String(), {
					minItems: 1,
					description: "Source images to edit: local file paths, https URLs, or base64 image data URLs.",
				}),
				model: Type.Optional(Type.String({ description: "Exact A6API image model ID. Omit when only one image model is available." })),
				mask: Type.Optional(
					Type.String({
						description: "Optional inpainting mask as a local file path, https URL, or data URL (Images models only).",
					}),
				),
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
				const prompt = normalizePrompt(params.prompt);
				if ((params.images ?? []).length === 0) throw new Error("At least one source image is required.");
				const choice = selectImageModel(params.model);
				if (!("selected" in choice)) return choice;
				return editImage(choice.selected.id, prompt, params, signal, ctx);
			},
		}),
	);
}
