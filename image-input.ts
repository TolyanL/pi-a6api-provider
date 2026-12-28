import { readFile } from "node:fs/promises";
import { MAX_IMAGE_BYTES, imageMimeType, sniffImageMime } from "./image-client.ts";
import { expandHome } from "./image-store.ts";

const DATA_URL = /^data:([^;,]+);base64,([A-Za-z0-9+/=\s]+)$/i;

function isHttpUrl(value: string): boolean {
	try {
		const url = new URL(value);
		return url.protocol === "http:" || url.protocol === "https:";
	} catch {
		return false;
	}
}

function dataUrl(value: string, role: string): string {
	const match = value.match(DATA_URL);
	if (!match) throw new Error(`The ${role} data URL must be base64-encoded image data.`);
	const mimeType = imageMimeType(match[1]);
	if (!mimeType) throw new Error(`The ${role} data URL uses an unsupported image type: ${match[1]}.`);
	const data = match[2].replace(/\s+/g, "");
	if (data.length > Math.ceil(MAX_IMAGE_BYTES / 3) * 4 || !/^[A-Za-z0-9+/]+={0,2}$/.test(data)) {
		throw new Error(`The ${role} data URL is invalid or exceeds the 20 MiB limit.`);
	}
	const bytes = Buffer.from(data, "base64");
	if (bytes.length === 0 || bytes.length > MAX_IMAGE_BYTES) {
		throw new Error(`The ${role} data URL is invalid or exceeds the 20 MiB limit.`);
	}
	return `data:${mimeType};base64,${data}`;
}

/**
 * Turn a tool input into a URL the gateway accepts: http(s) URLs pass through,
 * data URLs are validated, and local paths are read into a data URL.
 */
export async function prepareImageInput(raw: string, role = "image"): Promise<string> {
	const trimmed = raw.trim();
	if (!trimmed) throw new Error(`The ${role} cannot be empty.`);
	if (/^data:/i.test(trimmed)) return dataUrl(trimmed, role);
	if (isHttpUrl(trimmed)) return trimmed;

	const path = expandHome(trimmed);
	let bytes: Uint8Array;
	try {
		bytes = await readFile(path);
	} catch (error) {
		const reason = error instanceof Error ? error.message : String(error);
		throw new Error(`Could not read the ${role} file "${trimmed}": ${reason}`);
	}
	if (bytes.length === 0) throw new Error(`The ${role} file "${trimmed}" is empty.`);
	if (bytes.length > MAX_IMAGE_BYTES) throw new Error(`The ${role} file "${trimmed}" exceeds the 20 MiB limit.`);
	const mimeType = sniffImageMime(bytes);
	if (!mimeType) throw new Error(`The ${role} file "${trimmed}" is not a supported PNG, JPEG, WebP, or GIF image.`);
	return `data:${mimeType};base64,${Buffer.from(bytes).toString("base64")}`;
}
