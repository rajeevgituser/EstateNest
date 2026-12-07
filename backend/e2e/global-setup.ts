import "dotenv/config";
import { spawn, type ChildProcess } from "node:child_process";
import { mkdir, readFile, rm, writeFile } from "node:fs/promises";
import { randomUUID } from "node:crypto";
import { resolve } from "node:path";
import mongoose from "mongoose";
import { AuthSession, Property, User } from "../src/models.js";

const fixturePath = resolve(".playwright", "fixture.json");
const imageStoragePath = resolve(".playwright", "property-images");
const frontendDirectory = resolve("../frontend");
const frontendUrl = "http://127.0.0.1:5175/";
const apiHealthUrl = "http://127.0.0.1:4001/api/health";

function startProcess(
  label: string,
  args: string[],
  cwd: string,
  env: NodeJS.ProcessEnv,
) {
  const child = spawn(process.execPath, args, {
    cwd,
    env: { ...process.env, ...env },
    stdio: ["ignore", "pipe", "pipe"],
    windowsHide: true,
  });
  let recentOutput = "";
  for (const stream of [child.stdout, child.stderr]) {
    stream?.on("data", (chunk: Buffer) => {
      recentOutput = `${recentOutput}${chunk.toString("utf8")}`.slice(-4000);
    });
  }
  return { label, child, getRecentOutput: () => recentOutput };
}

async function waitForUrl(
  processInfo: ReturnType<typeof startProcess>,
  url: string,
) {
  const deadline = Date.now() + 60_000;
  while (Date.now() < deadline) {
    if (processInfo.child.exitCode !== null)
      throw new Error(
        `${processInfo.label} exited before becoming ready. ${processInfo.getRecentOutput()}`,
      );
    try {
      const response = await fetch(url, { signal: AbortSignal.timeout(1500) });
      if (response.ok) return;
    } catch {
      // Keep polling until the service responds or the startup deadline expires.
    }
    await new Promise((resolveDelay) => setTimeout(resolveDelay, 250));
  }
  throw new Error(
    `${processInfo.label} did not become ready at ${url}. ${processInfo.getRecentOutput()}`,
  );
}

async function stopProcess(processInfo: ReturnType<typeof startProcess>) {
  const child: ChildProcess = processInfo.child;
  if (child.exitCode !== null || child.signalCode !== null) return;
  const exited = new Promise<void>((resolveExit, rejectExit) => {
    child.once("exit", () => resolveExit());
    child.once("error", rejectExit);
  });
  if (!child.kill("SIGTERM"))
    throw new Error(`${processInfo.label} could not be asked to shut down.`);
  let timer: NodeJS.Timeout | undefined;
  try {
    await Promise.race([
      exited,
      new Promise<never>((_, rejectTimeout) => {
        timer = setTimeout(
          () => rejectTimeout(new Error(`${processInfo.label} did not shut down.`)),
          10_000,
        );
      }),
    ]);
  } finally {
    if (timer) clearTimeout(timer);
  }
}

export default async function globalSetup() {
  const uri = process.env.MONGODB_TEST_URI;
  const database = process.env.MONGODB_TEST_DB_NAME;
  if (!uri || !database || !/_test$/i.test(database)) {
    throw new Error(
      "Refusing browser test setup without a dedicated *_test MongoDB database.",
    );
  }

  await mongoose.connect(uri, {
    dbName: database,
    serverSelectionTimeoutMS: 7000,
  });
  let createdIds: mongoose.Types.ObjectId[] = [];
  let backend: ReturnType<typeof startProcess> | undefined;
  let frontend: ReturnType<typeof startProcess> | undefined;
  try {
    await rm(imageStoragePath, { recursive: true, force: true });
    try {
      const staleFixture = JSON.parse(await readFile(fixturePath, "utf8")) as {
        propertyIds?: string[];
        userIds?: string[];
      };
      const stalePropertyIds = staleFixture.propertyIds ?? [];
      const staleUserIds = staleFixture.userIds ?? [];
      if (
        !stalePropertyIds.length ||
        !stalePropertyIds.every((id) => /^[a-f\d]{24}$/i.test(id)) ||
        !staleUserIds.every((id) => /^[a-f\d]{24}$/i.test(id))
      )
        throw new Error("Refusing to clean an invalid prior E2E fixture.");
      await Property.deleteMany({ _id: stalePropertyIds });
      if (staleUserIds.length) {
        await AuthSession.deleteMany({ user: { $in: staleUserIds } });
        await User.deleteMany({ _id: staleUserIds });
      }
      await rm(fixturePath, { force: true });
    } catch (error) {
      if (!(error instanceof Error) || !("code" in error) || error.code !== "ENOENT")
        throw error;
    }

    const runId = randomUUID();
    const city = `E2E-${runId}`;
    const owner = new mongoose.Types.ObjectId();
    const records = await Property.create([
      {
        owner,
        title: `EstateNest E2E low ${runId}`,
        description: "Published property record created for browser verification.",
        transactionType: "buy",
        propertyType: "Apartment",
        city,
        locality: "E2E Central",
        price: 1_500_000,
        area: 850,
        bedrooms: 2,
        bathrooms: 1,
        furnishing: "furnished",
        status: "published",
        featured: true,
      },
      {
        owner,
        title: `EstateNest E2E high ${runId}`,
        description: "Second published property record for sorting verification.",
        transactionType: "buy",
        propertyType: "Apartment",
        city,
        locality: "E2E Heights",
        price: 2_500_000,
        area: 1200,
        bedrooms: 3,
        bathrooms: 2,
        status: "published",
        featured: true,
      },
    ]);
    createdIds = records.map((record) => record._id);

    await mkdir(resolve(".playwright"), { recursive: true });
    await writeFile(
      fixturePath,
      JSON.stringify({
        city,
        propertyIds: records.map((record) => record.id),
        userIds: [],
        detailId: records[0]!.id,
        detailTitle: records[0]!.title,
      }),
      { flag: "wx" },
    );
  } catch (error) {
    if (createdIds.length) await Property.deleteMany({ _id: createdIds });
    throw error;
  } finally {
    await mongoose.disconnect();
  }

  try {
    const apiUri = new URL(uri);
    apiUri.pathname = `/${database}`;
    backend = startProcess("EstateNest API", ["dist/server.js"], resolve("."), {
      MONGODB_URI: apiUri.toString(),
      PORT: "4001",
      FRONTEND_URL: new URL(frontendUrl).origin,
      AUTH_RATE_LIMIT: "100",
      PROPERTY_IMAGE_STORAGE_PROVIDER: "local",
      PROPERTY_IMAGE_STORAGE_DIR: imageStoragePath,
    });
    await waitForUrl(backend, apiHealthUrl);

    frontend = startProcess(
      "EstateNest frontend",
      ["node_modules/vite/bin/vite.js", "--host", "127.0.0.1", "--port", "5175", "--strictPort"],
      frontendDirectory,
      { VITE_API_URL: "http://127.0.0.1:4001/api" },
    );
    await waitForUrl(frontend, frontendUrl);
  } catch (error) {
    const shutdownErrors: unknown[] = [];
    for (const child of [frontend, backend]) {
      if (!child) continue;
      try {
        await stopProcess(child);
      } catch (shutdownError) {
        shutdownErrors.push(shutdownError);
      }
    }
    await rm(imageStoragePath, { recursive: true, force: true });
    if (shutdownErrors.length)
      throw new AggregateError(
        [error, ...shutdownErrors],
        "E2E setup failed and one or more owned servers did not shut down.",
      );
    throw error;
  }

  return async () => {
    const failures: unknown[] = [];
    for (const child of [frontend, backend]) {
      if (!child) continue;
      try {
        await stopProcess(child);
      } catch (error) {
        failures.push(error);
      }
    }
    if (failures.length)
      throw new AggregateError(failures, "E2E web servers did not shut down cleanly.");
  };
}
