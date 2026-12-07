import "dotenv/config";
import { readFile, rm } from "node:fs/promises";
import { resolve } from "node:path";
import mongoose from "mongoose";
import { AuthSession, Property, User } from "../src/models.js";

const fixturePath = resolve(".playwright", "fixture.json");
const imageStoragePath = resolve(".playwright", "property-images");

export default async function globalTeardown() {
  let fixture: { propertyIds?: string[]; userIds?: string[] };
  try {
    fixture = JSON.parse(await readFile(fixturePath, "utf8")) as {
      propertyIds?: string[];
      userIds?: string[];
    };
  } catch (error) {
    if (error instanceof Error && "code" in error && error.code === "ENOENT") {
      await rm(imageStoragePath, { recursive: true, force: true });
      return;
    }
    throw error;
  }

  const uri = process.env.MONGODB_TEST_URI;
  const database = process.env.MONGODB_TEST_DB_NAME;
  if (!uri || !database || !/_test$/i.test(database))
    throw new Error("Refusing to clean E2E records without a dedicated *_test database.");

  const ids = fixture.propertyIds ?? [];
  const userIds = fixture.userIds ?? [];
  if (
    !ids.length ||
    !ids.every((id) => /^[a-f\d]{24}$/i.test(id)) ||
    !userIds.every((id) => /^[a-f\d]{24}$/i.test(id))
  )
    throw new Error("Refusing E2E cleanup because fixture identifiers are invalid.");

  await mongoose.connect(uri, {
    dbName: database,
    serverSelectionTimeoutMS: 7000,
  });
  try {
    if (ids.length) await Property.deleteMany({ _id: { $in: ids } });
    if (userIds.length) await AuthSession.deleteMany({ user: { $in: userIds } });
    if (userIds.length) await User.deleteMany({ _id: { $in: userIds } });
  } finally {
    await mongoose.disconnect();
    await rm(fixturePath, { force: true });
    await rm(imageStoragePath, { recursive: true, force: true });
  }
}
