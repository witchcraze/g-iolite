import { readdirSync, readFileSync } from "node:fs";
import path from "node:path";

export interface StaticFile {
  readonly body: Buffer;
  readonly contentType: string;
  readonly cacheControl: string;
}

/** Files by URL path, such as "/index.html". */
export type StaticFiles = ReadonlyMap<string, StaticFile>;

const CONTENT_TYPES: Readonly<Record<string, string>> = {
  ".css": "text/css; charset=utf-8",
  ".html": "text/html; charset=utf-8",
  ".ico": "image/x-icon",
  ".js": "text/javascript; charset=utf-8",
  ".json": "application/json; charset=utf-8",
  ".map": "application/json; charset=utf-8",
  ".mp3": "audio/mpeg",
  ".ogg": "audio/ogg",
  ".png": "image/png",
  ".svg": "image/svg+xml",
  ".webp": "image/webp",
  ".woff2": "font/woff2",
};

/**
 * Reads the built client into memory. Requests are then looked up in the map
 * and never become file paths, so no request can reach a file outside `dir`.
 * A new build needs a server restart.
 */
export function loadStaticFiles(dir: string): StaticFiles {
  const files = new Map<string, StaticFile>();
  for (const entry of readdirSync(dir, { recursive: true, withFileTypes: true })) {
    if (!entry.isFile()) {
      continue;
    }
    const file = path.join(entry.parentPath, entry.name);
    const urlPath = encodeURI(`/${path.relative(dir, file).split(path.sep).join("/")}`);
    files.set(urlPath, {
      body: readFileSync(file),
      contentType: CONTENT_TYPES[path.extname(file).toLowerCase()] ?? "application/octet-stream",
      // Vite puts a hash of the content in the names under assets/; the other
      // names stay the same between builds.
      cacheControl: urlPath.startsWith("/assets/")
        ? "public, max-age=31536000, immutable"
        : "no-cache",
    });
  }
  if (!files.has("/index.html")) {
    throw new Error(`no index.html in ${dir}`);
  }
  return files;
}
