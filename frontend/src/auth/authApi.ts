import { z } from "zod";

const API = (import.meta.env.VITE_API_URL ?? "http://localhost:4000/api").replace(/\/$/, "");

const userSchema = z.object({
  id: z.string(),
  name: z.string(),
  email: z.string().email(),
  role: z.enum(["user", "advertiser", "admin"]),
  emailVerified: z.boolean().optional(),
});
const authResponseSchema = z.object({
  user: userSchema,
  accessToken: z.string().min(1),
  csrfToken: z.string().min(1),
  accessTokenExpiresIn: z.number().positive(),
});
const registrationSchema = z.object({
  user: userSchema,
  verificationRequired: z.literal(true),
  emailDelivery: z.enum(["sent", "unavailable"]),
});

export type AuthResponse = z.infer<typeof authResponseSchema>;
export type RegistrationResponse = z.infer<typeof registrationSchema>;

export class AuthApiError extends Error {
  readonly status?: number;
  constructor(message: string, status?: number) {
    super(message);
    this.name = "AuthApiError";
    this.status = status;
  }
}

async function parseResponse(response: Response): Promise<unknown> {
  const body: unknown = await response.json().catch(() => null);
  if (!response.ok) {
    const message = body && typeof body === "object" && "error" in body && typeof body.error === "string"
      ? body.error
      : "We couldn't complete that request. Please try again.";
    throw new AuthApiError(message, response.status);
  }
  return body;
}

export async function registerWithEmail(values: { name: string; email: string; password: string }) {
  let response: Response;
  try {
    response = await fetch(`${API}/auth/register`, {
      method: "POST", headers: { "Content-Type": "application/json" },
      body: JSON.stringify(values),
    });
  } catch {
    throw new AuthApiError("We couldn't reach EstateNest. Check your connection and try again.");
  }
  const parsed = registrationSchema.safeParse(await parseResponse(response));
  if (!parsed.success) throw new AuthApiError("EstateNest returned an unexpected registration response.");
  return parsed.data;
}

async function signIn(action: "login", values: { email: string; password: string }) {
  let response: Response;
  try {
    response = await fetch(`${API}/auth/${action}`, {
      method: "POST", headers: { "Content-Type": "application/json" },
      credentials: "include", body: JSON.stringify(values),
    });
  } catch {
    throw new AuthApiError("We couldn't reach EstateNest. Check your connection and try again.");
  }
  const parsed = authResponseSchema.safeParse(await parseResponse(response));
  if (!parsed.success) throw new AuthApiError("EstateNest returned an unexpected sign-in response.");
  return parsed.data;
}

export const loginWithEmail = (values: { email: string; password: string }) => signIn("login", values);

async function requestCsrfToken() {
  const response = await fetch(`${API}/auth/csrf`, { credentials: "include" });
  const body = await parseResponse(response);
  const parsed = z.object({ csrfToken: z.string().min(1).nullable() }).safeParse(body);
  if (!parsed.success) throw new AuthApiError("EstateNest could not verify this session.");
  return parsed.data.csrfToken;
}

let restorePending: Promise<AuthResponse | null> | null = null;
export function restoreSession(): Promise<AuthResponse | null> {
  if (!restorePending) {
    restorePending = performRestore().finally(() => { restorePending = null; });
  }
  return restorePending;
}

async function performRestore(): Promise<AuthResponse | null> {
  try {
    const csrfToken = await requestCsrfToken();
    if (!csrfToken) return null;
    let response = await fetch(`${API}/auth/refresh`, {
      method: "POST", credentials: "include",
      headers: { "X-CSRF-Token": csrfToken },
    });
    if (response.status === 409) {
      const retryCsrf = await requestCsrfToken();
      if (!retryCsrf) return null;
      response = await fetch(`${API}/auth/refresh`, {
        method: "POST", credentials: "include",
        headers: { "X-CSRF-Token": retryCsrf },
      });
    }
    const parsed = authResponseSchema.safeParse(await parseResponse(response));
    if (!parsed.success) throw new AuthApiError("EstateNest returned an unexpected session response.");
    return { ...parsed.data, csrfToken };
  } catch (error) {
    if (error instanceof AuthApiError) throw error;
    throw new AuthApiError("We couldn't restore your EstateNest session. Please sign in again.");
  }
}

export async function logoutWithToken(accessToken: string) {
  let response: Response;
  try {
    response = await fetch(`${API}/auth/logout`, {
      method: "POST", headers: { Authorization: `Bearer ${accessToken}` },
      credentials: "include",
    });
  } catch {
    throw new AuthApiError("We couldn't reach EstateNest, so your session could not be revoked.");
  }
  if (!response.ok) throw new AuthApiError(
    response.status === 401 ? "Your session has expired. Sign in again." : "EstateNest couldn't revoke your session. Please try again.",
    response.status,
  );
}

const currentUserSchema = z.object({ user: userSchema.extend({ id: z.string().optional(), _id: z.string().optional() }) });
export async function getCurrentUser(accessToken: string, signal?: AbortSignal) {
  const response = await fetch(`${API}/auth/me`, {
    headers: { Authorization: `Bearer ${accessToken}` }, credentials: "include", signal,
  }).catch(() => { throw new AuthApiError("We couldn't reach EstateNest. Check your connection and try again."); });
  const body = await parseResponse(response);
  const parsed = currentUserSchema.safeParse(body);
  const id = parsed.success ? parsed.data.user.id ?? parsed.data.user._id : null;
  if (!parsed.success || !id) throw new AuthApiError("EstateNest returned an unexpected account response.");
  return { ...parsed.data.user, id };
}

export async function accountAction(action: "verify-email" | "resend-verification" | "forgot-password" | "reset-password", values: Record<string, string>) {
  const response = await fetch(`${API}/auth/${action}`, {
    method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify(values),
  }).catch(() => { throw new AuthApiError("We couldn't reach EstateNest. Check your connection and try again."); });
  return parseResponse(response);
}
