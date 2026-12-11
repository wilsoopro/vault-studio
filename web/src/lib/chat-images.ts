/**
 * Pasted / dropped chat images: shrink to at most 1568 px on the long side
 * (what Claude reads at full detail) and keep each one under the server's
 * 1.4 MB limit, as base64 without the data: prefix.
 */
export interface ChatImage {
  mediaType: string;
  data: string;
  /** Object URL for the thumbnail; revoke when removed. */
  preview: string;
}

export const MAX_CHAT_IMAGES = 4;
const MAX_SIDE = 1568;
const MAX_BYTES = 1.3 * 1024 * 1024;

function toBase64(dataUrl: string): { mediaType: string; data: string } {
  const comma = dataUrl.indexOf(",");
  const mediaType = dataUrl.slice(5, dataUrl.indexOf(";"));
  return { mediaType, data: dataUrl.slice(comma + 1) };
}

function loadImage(file: Blob): Promise<HTMLImageElement> {
  return new Promise((resolve, reject) => {
    const url = URL.createObjectURL(file);
    const img = new Image();
    img.onload = () => {
      URL.revokeObjectURL(url);
      resolve(img);
    };
    img.onerror = () => {
      URL.revokeObjectURL(url);
      reject(new Error("could not read the image"));
    };
    img.src = url;
  });
}

export async function prepareChatImage(file: Blob): Promise<ChatImage> {
  if (!file.type.startsWith("image/")) throw new Error("only images can be attached");
  const img = await loadImage(file);
  const scale = Math.min(1, MAX_SIDE / Math.max(img.naturalWidth, img.naturalHeight));
  const w = Math.max(1, Math.round(img.naturalWidth * scale));
  const h = Math.max(1, Math.round(img.naturalHeight * scale));
  const canvas = document.createElement("canvas");
  canvas.width = w;
  canvas.height = h;
  const ctx = canvas.getContext("2d");
  if (!ctx) throw new Error("could not process the image");
  ctx.drawImage(img, 0, 0, w, h);
  let out = toBase64(canvas.toDataURL("image/png"));
  for (const q of [0.9, 0.8, 0.65, 0.5]) {
    if ((out.data.length * 3) / 4 <= MAX_BYTES) break;
    // Too big as PNG: JPEG on a white background (no transparency in JPEG).
    ctx.globalCompositeOperation = "destination-over";
    ctx.fillStyle = "#fff";
    ctx.fillRect(0, 0, w, h);
    out = toBase64(canvas.toDataURL("image/jpeg", q));
  }
  if ((out.data.length * 3) / 4 > MAX_BYTES) throw new Error("the image is too large even after shrinking");
  return { ...out, preview: URL.createObjectURL(file) };
}

/** Image files from a paste or drop event. */
export function imageFilesFrom(data: DataTransfer | null): File[] {
  if (!data) return [];
  const files: File[] = [];
  for (const item of Array.from(data.items ?? [])) {
    if (item.kind === "file" && item.type.startsWith("image/")) {
      const f = item.getAsFile();
      if (f) files.push(f);
    }
  }
  if (files.length === 0) for (const f of Array.from(data.files ?? [])) if (f.type.startsWith("image/")) files.push(f);
  return files;
}
