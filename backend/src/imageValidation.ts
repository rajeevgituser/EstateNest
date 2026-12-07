import type { SupportedImageMime } from "./imageStorage.js";

export type DetectedImage = { mimeType: SupportedImageMime; extension: "jpg" | "png" | "webp" };

export function detectSupportedImage(bytes: Buffer): DetectedImage | null {
  if (bytes.length >= 12 && bytes[0] === 0xff && bytes[1] === 0xd8 && bytes[2] === 0xff && bytes.at(-2) === 0xff && bytes.at(-1) === 0xd9)
    return { mimeType: "image/jpeg", extension: "jpg" };

  const pngSignature = Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]);
  if (bytes.length >= 45 && bytes.subarray(0, 8).equals(pngSignature) && bytes.subarray(-12, -8).equals(Buffer.from([0, 0, 0, 0])) && bytes.toString("ascii", bytes.length - 8, bytes.length - 4) === "IEND")
    return { mimeType: "image/png", extension: "png" };

  if (bytes.length >= 20 && bytes.toString("ascii", 0, 4) === "RIFF" && bytes.toString("ascii", 8, 12) === "WEBP" && bytes.readUInt32LE(4) + 8 === bytes.length)
    return { mimeType: "image/webp", extension: "webp" };

  return null;
}
