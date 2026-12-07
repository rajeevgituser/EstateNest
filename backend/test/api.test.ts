import { describe, expect, it } from "vitest";
import request from "supertest";
import app from "../src/app.js";

describe("EstateNest API", () => {
  it("reports the API service status", async () => {
    const response = await request(app).get("/api/health");
    expect(response.status).toBe(200);
    expect(response.body).toMatchObject({
      ok: true,
      service: "EstateNest API",
    });
  });

  it("rejects malformed registration before accessing persistence", async () => {
    const response = await request(app)
      .post("/api/auth/register")
      .send({ name: "A", email: "not-an-email", password: "short" });
    expect(response.status).toBe(400);
    expect(response.body.error).toBe("Request validation failed.");
    expect(response.body.details).toEqual(
      expect.arrayContaining([
        expect.objectContaining({ path: "name" }),
        expect.objectContaining({ path: "email" }),
        expect.objectContaining({ path: "password" }),
      ]),
    );
  });

  it("requires authentication before private favorite access", async () => {
    const response = await request(app).get("/api/favorites");
    expect(response.status).toBe(401);
    expect(response.body.error).toBe("Sign in to continue.");
  });

  it("requires authentication to revoke an account session", async () => {
    const response = await request(app).post("/api/auth/logout");
    expect(response.status).toBe(401);
    expect(response.body.error).toBe("Sign in to continue.");
  });

  it("returns a safe 400 response for malformed JSON", async () => {
    const response = await request(app)
      .post("/api/auth/login")
      .set("Content-Type", "application/json")
      .send('{"email":');
    expect(response.status).toBe(400);
    expect(response.body).toEqual({ error: "Malformed JSON request body." });
    expect(response.text).not.toContain("stack");
  });

  it("rejects oversized JSON with 413 instead of a generic server error", async () => {
    const response = await request(app)
      .post("/api/auth/login")
      .set("Content-Type", "application/json")
      .send(`${" ".repeat(1024 * 1024)}{}`);
    expect(response.status).toBe(413);
    expect(response.body).toEqual({ error: "Request body is too large." });
  });

  it("rate limits repeated password-recovery requests", async () => {
    const responses = [];
    for (let attempt = 0; attempt < 6; attempt++) {
      responses.push(await request(app).post("/api/auth/forgot-password").send({ email: "invalid-email" }));
    }
    expect(responses.slice(0, 5).every((response) => response.status === 400)).toBe(true);
    expect(responses[5]?.status).toBe(429);
  });
});
