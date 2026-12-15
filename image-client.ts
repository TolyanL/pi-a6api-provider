import { asRecord, asString } from "./json.ts";

export interface ImageOptions {
	size?: string;
	quality?: string;
	aspect_ratio?: string;
	image_size?: string;
}

const DOWNLOAD_REQUEST_TIMEOUT_MS = 30_000;
const DOWNLOAD_CHUNK_BYTES = 16 * 1024;
const DOWNLOAD_CONCURRENCY = 6;
const MAX_IMAGE_BYTES = 20 * 1024 * 1024;
const MAX_RESPONSE_BYTES = 24 * 1024 * 1024;
const MAX_ERROR_BYTES = 1024 * 1024;
const SUPPORTED_MIME_TYPES = new Set(["image/png", "image/jpeg", "image/webp", "image/gif"]);

function combinedSignal(signal: AbortSignal | undefined, timeoutMs: number): { signal: AbortSignal; timeout: AbortSignal } {
	const timeout = AbortSignal.timeout(timeoutMs);
	return { signal: signal ? AbortSignal.any([signal, timeout]) : timeout, timeout };
}

export function buildImageHeaders(headers: Record<string, string | null> | undefined, apiKey: string): Record<string, string> {
	const result: Record<string, string> = {};
	for (const [name, value] of Object.entries(headers ?? {})) {
		if (value !== null) result[name] = value;
	}
	const headerNamed = (target: string): string | undefined => Object.keys(result).find((name) => name.toLowerCase() === target);
	const authHeader = headerNamed("authorization");
	if (authHeader) result[authHeader] = `Bearer ${apiKey}`;
	else result.Authorization = `Bearer ${apiKey}`;
	const contentTypeHeader = headerNamed("content-type");
	if (contentTypeHeader) result[contentTypeHeader] = "application/json";
	else result["Content-Type"] = "application/json";
	result.Accept = "application/json";
	return result;
}

function imageError(payload: unknown, status: number, raw: string): string {
	const root = asRecord(payload);
	const error = asRecord(root?.error);
	const detail = asString(error?.message) ?? asString(root?.message) ?? raw.trim().slice(0, 400);
	const code = asString(error?.code);
	return `A6API image generation failed (HTTP ${status})${code ? ` ${code}` : ""}${detail ? `: ${detail}` : ""}`;
}

export function imageMimeType(value: string | undefined): string | undefined {
	const mime = value?.split(";")[0]?.trim().toLowerCase();
	if (mime === "image/jpg") return "image/jpeg";
	return mime && SUPPORTED_MIME_TYPES.has(mime) ? mime : undefined;
}

function sniffImageMime(bytes: Uint8Array): string | undefined {
	if (bytes.length >= 8 && bytes[0] === 0x89 && bytes[1] === 0x50 && bytes[2] === 0x4e && bytes[3] === 0x47) return "image/png";
	if (bytes.length >= 3 && bytes[0] === 0xff && bytes[1] === 0xd8 && bytes[2] === 0xff) return "image/jpeg";
	if (bytes.length >= 6 && bytes[0] === 0x47 && bytes[1] === 0x49 && bytes[2] === 0x46) return "image/gif";
	if (
		bytes.length >= 12 &&
		bytes[0] === 0x52 &&
		bytes[1] === 0x49 &&
		bytes[2] === 0x46 &&
		bytes[3] === 0x46 &&
		bytes[8] === 0x57 &&
		bytes[9] === 0x45 &&
		bytes[10] === 0x42 &&
		bytes[11] === 0x50
	) {
		return "image/webp";
	}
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

export async function requestImagePayload(
	url: string,
	headers: Record<string, string>,
	body: unknown,
	signal: AbortSignal | undefined,
	timeoutMs: number,
	timeoutMessage: string,
): Promise<unknown> {
	const timeout = combinedSignal(signal, timeoutMs);
	let response: Response;
	try {
		response = await fetch(url, {
			method: "POST",
			headers,
			body: JSON.stringify(body),
			signal: timeout.signal,
		});
	} catch (error) {
		if (signal?.aborted) throw new Error("Image generation was cancelled.");
		if (timeout.timeout.aborted) throw new Error(timeoutMessage);
		throw error;
	}
	if (!response.ok) throw await responseError(response);
	return responseJson(response);
}

export function inlineImage(
	model: string,
	data: string,
	mimeType: string,
	revisedPrompt: string | undefined,
	extra: Record<string, unknown> = {},
) {
	return {
		content: [
			{ type: "text" as const, text: `Generated image with ${model}.${revisedPrompt ? ` Revised prompt: ${revisedPrompt}` : ""}` },
			{ type: "image" as const, data, mimeType },
		],
		details: { model, mimeType, revisedPrompt, ...extra },
	};
}

function decodeImageData(data: string, mimeHint?: string): { bytes: Uint8Array; mimeType: string } {
	const normalized = data.replace(/\s+/g, "");
	if (normalized.length > Math.ceil(MAX_IMAGE_BYTES / 3) * 4 || !/^[A-Za-z0-9+/]+={0,2}$/.test(normalized)) {
		throw new Error("A6API returned invalid or oversized base64 image data.");
	}
	const bytes = Buffer.from(normalized, "base64");
	if (bytes.length === 0 || bytes.length > MAX_IMAGE_BYTES || bytes.toString("base64") !== normalized) {
		throw new Error("A6API returned invalid or oversized base64 image data.");
	}
	const mimeType = sniffImageMime(bytes) ?? imageMimeType(mimeHint);
	if (!mimeType) throw new Error("A6API returned an unsupported image format.");
	return { bytes, mimeType };
}

export function inlineImageFromData(
	model: string,
	data: string,
	mimeHint: string | undefined,
	revisedPrompt: string | undefined,
	extra: Record<string, unknown> = {},
) {
	const { mimeType } = decodeImageData(data, mimeHint);
	return inlineImage(model, data.replace(/\s+/g, ""), mimeType, revisedPrompt, extra);
}

async function fetchImageRange(url: URL, range: string, signal: AbortSignal | undefined): Promise<{ response: Response; bytes: Uint8Array }> {
	const timeout = combinedSignal(signal, DOWNLOAD_REQUEST_TIMEOUT_MS);
	try {
		const response = await fetch(url, {
			headers: { Accept: "image/*", Range: range },
			signal: timeout.signal,
		});
		if (!response.ok) throw new Error(`A6API image download failed (HTTP ${response.status}).`);
		const bytes = await readBody(response, MAX_IMAGE_BYTES);
		return { response, bytes };
	} catch (error) {
		if (signal?.aborted) throw new Error("Image download was cancelled.");
		if (timeout.timeout.aborted) throw new Error("A6API image download timed out.");
		if (error instanceof Error && error.message.includes("byte limit")) throw new Error("A6API image download exceeds the 20 MiB limit.");
		throw error;
	}
}

function contentRange(value: string | null): [number, number, number] | undefined {
	const match = value?.match(/^bytes (\d+)-(\d+)\/(\d+)$/i);
	if (!match) return undefined;
	return [Number(match[1]), Number(match[2]), Number(match[3])];
}

export async function downloadImage(
	urlText: string,
	model: string,
	revisedPrompt: string | undefined,
	signal: AbortSignal | undefined,
	extra: Record<string, unknown> = {},
) {
	let url: URL;
	try {
		url = new URL(urlText);
	} catch {
		throw new Error("A6API returned an invalid image URL.");
	}
	if (url.protocol !== "https:" && url.protocol !== "http:") {
		throw new Error(`A6API returned an unsupported image URL scheme: ${url.protocol}`);
	}
	const first = await fetchImageRange(url, `bytes=0-${DOWNLOAD_CHUNK_BYTES - 1}`, signal);
	const totalRange = contentRange(first.response.headers.get("content-range"));
	let bytes = first.bytes;
	if (first.response.status === 206) {
		if (!totalRange || totalRange[0] !== 0) throw new Error("A6API image download returned an invalid range response.");
		const total = totalRange[2];
		if (total > MAX_IMAGE_BYTES) throw new Error("A6API image download exceeds the 20 MiB limit.");
		if (total <= 0 || bytes.length !== totalRange[1] + 1) throw new Error("A6API image download returned an incomplete chunk.");
		if (bytes.length < total) {
			const ranges: Array<[number, number]> = [];
			for (let offset = bytes.length; offset < total; offset += DOWNLOAD_CHUNK_BYTES) {
				ranges.push([offset, Math.min(total, offset + DOWNLOAD_CHUNK_BYTES) - 1]);
			}
			const chunks: Uint8Array[] = new Array(ranges.length);
			let next = 0;
			const worker = async () => {
				while (next < ranges.length) {
					const index = next++;
					const [from, to] = ranges[index];
					const chunk = await fetchImageRange(url, `bytes=${from}-${to}`, signal);
					const header = contentRange(chunk.response.headers.get("content-range"));
					if (!header || header[0] !== from || header[1] !== to || header[2] !== total) {
						throw new Error("A6API image download returned an unexpected range.");
					}
					if (chunk.bytes.length !== to - from + 1) throw new Error("A6API image download returned an incomplete chunk.");
					chunks[index] = chunk.bytes;
				}
			};
			await Promise.all(Array.from({ length: Math.min(DOWNLOAD_CONCURRENCY, ranges.length) }, worker));
			const merged = new Uint8Array(total);
			merged.set(bytes, 0);
			let offset = bytes.length;
			for (const chunk of chunks) {
				merged.set(chunk, offset);
				offset += chunk.length;
			}
			bytes = merged;
		}
	}
	if (bytes.length === 0 || bytes.length > MAX_IMAGE_BYTES) throw new Error("A6API image download returned an invalid image.");
	const mimeType = sniffImageMime(bytes) ?? imageMimeType(first.response.headers.get("content-type") ?? undefined);
	if (!mimeType) throw new Error("A6API image download returned an unsupported image format.");
	return inlineImage(model, Buffer.from(bytes).toString("base64"), mimeType, revisedPrompt, { sourceUrl: urlText, ...extra });
}
