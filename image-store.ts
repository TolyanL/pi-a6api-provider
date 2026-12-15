import { existsSync, mkdirSync, writeFileSync } from "node:fs";
import { homedir } from "node:os";
import { join } from "node:path";
import { loadConfig, type A6ApiConfig } from "./config.ts";

const EXTENSIONS: Record<string, string> = {
	"image/png": "png",
	"image/jpeg": "jpg",
	"image/webp": "webp",
	"image/gif": "gif",
};

/** `~` and `~/x` are resolved against the home directory; other paths stay as given. */
export function expandHome(path: string): string {
	if (path === "~") return homedir();
	if (path.startsWith("~/")) return join(homedir(), path.slice(2));
	return path;
}

/**
 * Directory for generated images: `PI_A6API_IMAGE_DIR`, then `imageDir` from
 * `a6api.json`, then `~/Pictures`.
 */
export function resolveImageDir(config: A6ApiConfig = loadConfig()): string {
	const fromEnv = process.env.PI_A6API_IMAGE_DIR?.trim();
	const fromConfig = config.imageDir?.trim();
	const chosen = fromEnv || fromConfig;
	return chosen ? expandHome(chosen) : join(homedir(), "Pictures");
}

/** `20261215-143012` in local time, so files sort chronologically. */
function stamp(now: Date): string {
	const pad = (value: number): string => String(value).padStart(2, "0");
	return [
		`${now.getFullYear()}${pad(now.getMonth() + 1)}${pad(now.getDate())}`,
		`${pad(now.getHours())}${pad(now.getMinutes())}${pad(now.getSeconds())}`,
	].join("-");
}

function safeName(model: string): string {
	return model.replace(/[^A-Za-z0-9._-]+/g, "-").replace(/^-+|-+$/g, "") || "image";
}

/** Write the image and return its absolute path; an existing name gets a counter. */
export function saveImage(
	model: string,
	bytes: Uint8Array,
	mimeType: string,
	now: Date = new Date(),
): string {
	const dir = resolveImageDir();
	mkdirSync(dir, { recursive: true });
	const extension = EXTENSIONS[mimeType] ?? "png";
	const base = `${stamp(now)}-${safeName(model)}`;
	let path = join(dir, `${base}.${extension}`);
	for (let index = 2; existsSync(path); index += 1) path = join(dir, `${base}-${index}.${extension}`);
	writeFileSync(path, bytes, { mode: 0o644 });
	return path;
}
