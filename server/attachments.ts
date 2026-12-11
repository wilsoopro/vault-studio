/**
 * server/attachments.ts — images pasted into a chat message.
 *
 * The browser sends each image as base64 with the message. They are saved
 * under the OS temp folder (one folder per session, never the data home,
 * which CLI runs are denied) and the message text gains one
 * "[Attached image: <path>]" line per image. A CLI that can read files
 * (Claude Code) is then given read access to that folder (--add-dir) and
 * opens the image with its own Read tool.
 */
import crypto from "node:crypto";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";

export const MAX_IMAGES = 4;
export const MAX_IMAGE_BYTES = 1.4 * 1024 * 1024;
const EXT: Record<string, string> = {
  "image/png": "png",
  "image/jpeg": "jpg",
  "image/gif": "gif",
  "image/webp": "webp",
};

/** Root folder holding every session's attachments. */
export function attachmentsRoot(): string {
  return path.join(os.tmpdir(), "vault-studio-attachments");
}

export interface IncomingImage {
  mediaType: string;
  data: string;
}

/** Validate the request's `images` field. Returns the images or an error text. */
export function parseImages(raw: unknown): IncomingImage[] | { error: string } {
  if (raw === undefined || raw === null) return [];
  if (!Array.isArray(raw)) return { error: "images must be a list" };
  if (raw.length > MAX_IMAGES) return { error: `at most ${MAX_IMAGES} images per message` };
  const out: IncomingImage[] = [];
  for (const item of raw) {
    if (typeof item !== "object" || item === null) return { error: "invalid image" };
    const { mediaType, data } = item as Record<string, unknown>;
    if (typeof mediaType !== "string" || !EXT[mediaType]) return { error: "only PNG, JPEG, GIF and WebP images are supported" };
    if (typeof data !== "string" || !/^[A-Za-z0-9+/=]+$/.test(data)) return { error: "invalid image data" };
    if (Math.floor((data.length * 3) / 4) > MAX_IMAGE_BYTES) return { error: "an image is larger than 1.4 MB after resizing" };
    out.push({ mediaType, data });
  }
  return out;
}

/** Save images for a session; returns the absolute file paths. */
export function saveImages(session: string, images: IncomingImage[]): string[] {
  if (images.length === 0) return [];
  const dir = path.join(attachmentsRoot(), session.replace(/[^A-Za-z0-9_-]/g, "_"));
  fs.mkdirSync(dir, { recursive: true });
  return images.map((img) => {
    const file = path.join(dir, `${Date.now()}-${crypto.randomBytes(4).toString("hex")}.${EXT[img.mediaType]}`);
    fs.writeFileSync(file, Buffer.from(img.data, "base64"));
    return file;
  });
}

/** The message text with one line per attached image. */
export function withImageNotes(content: string, files: string[]): string {
  if (files.length === 0) return content;
  const notes = files.map((f) => `[Attached image: ${f}]`).join("\n");
  const ask = files.length === 1 ? "Open the attached image with your Read tool and use it to answer." : "Open the attached images with your Read tool and use them to answer.";
  return `${content.trim() ? `${content.trim()}\n\n` : ""}${notes}\n${ask}`;
}
