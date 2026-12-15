import { asArray, asRecord, asString } from "./json.ts";

export type ImageRef =
	| { kind: "data"; data: string; mimeType?: string }
	| { kind: "url"; url: string };

function refFromString(value: string): ImageRef | undefined {
	const data = value.match(/data:(image\/[a-zA-Z0-9.+-]+);base64,([A-Za-z0-9+/=]+)/);
	if (data) return { kind: "data", data: data[2], mimeType: data[1] };
	const markdown = value.match(/!\[[^\]]*\]\(([^)\s]+)\)/);
	if (markdown) return refFromString(markdown[1]);
	const html = value.match(/<img\b[^>]*\bsrc=["']([^"']+)["']/i);
	if (html) return refFromString(html[1]);
	const trimmed = value.trim();
	if (/^https?:\/\/\S+$/i.test(trimmed)) return { kind: "url", url: trimmed };
	return undefined;
}

function refFromValue(value: unknown, depth = 0): ImageRef | undefined {
	if (depth > 8) return undefined;
	if (typeof value === "string") return refFromString(value);
	if (Array.isArray(value)) {
		for (const item of value) {
			const ref = refFromValue(item, depth + 1);
			if (ref) return ref;
		}
		return undefined;
	}
	const object = asRecord(value);
	if (!object) return undefined;

	const b64 = asString(object.b64_json);
	if (b64) return { kind: "data", data: b64, mimeType: asString(object.mime_type) ?? asString(object.mimeType) };
	const source = asRecord(object.source);
	if (source) {
		const data = asString(source.data);
		if (data) return { kind: "data", data, mimeType: asString(source.media_type) ?? asString(source.mime_type) };
	}
	for (const key of ["images", "content", "image_url", "imageUrl", "url", "text", "data"]) {
		if (!(key in object)) continue;
		const child = object[key];
		if (key === "image_url") {
			const url = asString(child) ?? asString(asRecord(child)?.url);
			if (url) {
				const ref = refFromString(url);
				if (ref) return ref;
			}
			continue;
		}
		if (key === "url" && typeof child === "string") {
			const ref = refFromString(child);
			if (ref) return ref;
			continue;
		}
		if (key === "data") {
			const mimeType = asString(object.mime_type) ?? asString(object.mimeType);
			const data = asString(child);
			if (mimeType && data) return { kind: "data", data, mimeType };
		}
		const ref = refFromValue(child, depth + 1);
		if (ref) return ref;
	}
	return undefined;
}

export function extractChatImageRef(payload: unknown): ImageRef | undefined {
	const choice = asRecord(asArray(asRecord(payload)?.choices)[0]);
	return refFromValue(choice?.message ?? choice?.delta);
}
