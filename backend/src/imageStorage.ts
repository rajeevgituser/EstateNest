import { randomUUID } from "node:crypto";
import { mkdir, readFile, unlink, writeFile } from "node:fs/promises";
import { dirname, resolve, sep } from "node:path";
import { fileURLToPath } from "node:url";

export type SupportedImageMime = "image/jpeg" | "image/png" | "image/webp";

export interface ImageStorage {
  put(bytes: Buffer, mimeType: SupportedImageMime): Promise<string>;
  get(key: string): Promise<Buffer>;
  delete(key: string): Promise<void>;
}

const extensionForMime: Record<SupportedImageMime, string> = {
  "image/jpeg": ".jpg",
  "image/png": ".png",
  "image/webp": ".webp",
};
const defaultStorageRoot = resolve(dirname(fileURLToPath(import.meta.url)), "../storage/property-images");
const storageRoot = resolve(process.env.PROPERTY_IMAGE_STORAGE_DIR ?? defaultStorageRoot);

function safePath(key: string) {
  if (!/^[a-f\d-]{36}\.(jpg|png|webp)$/i.test(key)) throw new Error("Invalid image storage key.");
  const path = resolve(storageRoot, key);
  if (!path.startsWith(`${storageRoot}${sep}`)) throw new Error("Invalid image storage path.");
  return path;
}

export class LocalImageStorage implements ImageStorage {
  async put(bytes: Buffer, mimeType: SupportedImageMime) {
    const key = `${randomUUID()}${extensionForMime[mimeType]}`;
    const path = safePath(key);
    await mkdir(dirname(path), { recursive: true });
    await writeFile(path, bytes, { flag: "wx", mode: 0o600 });
    return key;
  }

  async get(key: string) {
    return readFile(safePath(key));
  }

  async delete(key: string) {
    try { await unlink(safePath(key)); }
    catch (error) {
      if (!(error instanceof Error) || !("code" in error) || error.code !== "ENOENT") throw error;
    }
  }
}

// APIs depend on this boundary, so a cloud adapter can replace local storage
// without changing property routes. No cloud adapter is configured here.
let imageStorage: ImageStorage = new LocalImageStorage();
export function getImageStorage() { return imageStorage; }
export function setImageStorageForTests(storage: ImageStorage | undefined) {
  imageStorage = storage ?? new LocalImageStorage();
}

export function validateImageStorageConfiguration() {
  const provider = process.env.PROPERTY_IMAGE_STORAGE_PROVIDER ?? "local";
  if (provider !== "local") throw new Error(`Unsupported PROPERTY_IMAGE_STORAGE_PROVIDER: ${provider}`);
}
