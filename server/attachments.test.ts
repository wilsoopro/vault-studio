import fs from "node:fs";
import { describe, expect, it } from "vitest";
import { MAX_IMAGES, parseImages, saveImages, withImageNotes } from "./attachments.js";

const PNG_1PX = "iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mNkYAAAAAYAAjCB0C8AAAAASUVORK5CYII=";

describe("chat image attachments", () => {
  it("accepts no images, refuses bad types, data and too many", () => {
    expect(parseImages(undefined)).toEqual([]);
    expect(parseImages([{ mediaType: "image/png", data: PNG_1PX }])).toHaveLength(1);
    expect(parseImages([{ mediaType: "text/html", data: PNG_1PX }])).toHaveProperty("error");
    expect(parseImages([{ mediaType: "image/png", data: "not base64!" }])).toHaveProperty("error");
    expect(parseImages(Array.from({ length: MAX_IMAGES + 1 }, () => ({ mediaType: "image/png", data: PNG_1PX })))).toHaveProperty("error");
  });

  it("saves the file and notes its path in the message", () => {
    const [file] = saveImages("test-session", [{ mediaType: "image/png", data: PNG_1PX }]);
    try {
      expect(fs.existsSync(file!)).toBe(true);
      expect(file!.endsWith(".png")).toBe(true);
      const text = withImageNotes("what is this?", [file!]);
      expect(text).toContain("what is this?");
      expect(text).toContain(`[Attached image: ${file}]`);
      expect(withImageNotes("hi", [])).toBe("hi");
    } finally {
      fs.rmSync(file!, { force: true });
    }
  });
});
