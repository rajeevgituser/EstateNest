import "dotenv/config";
import mongoose from "mongoose";
import app from "./app.js";
import { validateEmailConfiguration } from "./email.js";
import { validateImageStorageConfiguration } from "./imageStorage.js";

const port = Number(process.env.PORT ?? 4000);
const mongoUri = process.env.MONGODB_URI;

async function start() {
  if (!mongoUri)
    throw new Error(
      "MONGODB_URI is required. Copy .env.example to .env and configure MongoDB.",
    );
  if (!process.env.JWT_SECRET || process.env.JWT_SECRET.length < 32)
    throw new Error("JWT_SECRET must contain at least 32 characters.");
  validateEmailConfiguration();
  validateImageStorageConfiguration();
  await mongoose.connect(mongoUri);
  const server = app.listen(port, () =>
    console.info(`EstateNest API listening on port ${port}`),
  );
  const shutdown = async () => {
    server.close();
    await mongoose.disconnect();
    process.exit(0);
  };
  process.on("SIGINT", () => {
    void shutdown();
  });
  process.on("SIGTERM", () => {
    void shutdown();
  });
}

void start().catch((error: unknown) => {
  console.error(
    "Failed to start EstateNest API:",
    error instanceof Error ? error.name : "Unknown error",
  );
  process.exit(1);
});
