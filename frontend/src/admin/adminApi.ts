import { z } from "zod";
import { listingSchema, ListingApiError, type ManagedListing } from "../advertiser/advertiserApi";

const API = (import.meta.env.VITE_API_URL ?? "http://localhost:4000/api").replace(/\/$/, "");
export type ModerationStatus = "pending_review" | "published" | "rejected" | "archived";
export type ModeratedListing = ManagedListing & {
  advertiserProfile?: { displayName?: string; advertiserType?: string; businessDescription?: string } | null;
  moderationHistory?: { action: "approved" | "rejected" | "archived"; reason?: string; reviewedAt: string }[];
};

async function call<T>(path: string, token: string, schema: z.ZodType<T>, init?: RequestInit): Promise<T> {
  let response: Response;
  try {
    response = await fetch(`${API}${path}`, {
      ...init,
      headers: { Authorization: `Bearer ${token}`, ...(init?.body ? { "Content-Type": "application/json" } : {}), ...init?.headers },
    });
  } catch {
    throw new ListingApiError("We couldn't reach EstateNest. Check your connection and try again.");
  }
  const body: unknown = await response.json().catch(() => null);
  if (!response.ok) {
    const message = body && typeof body === "object" && "error" in body && typeof body.error === "string" ? body.error : "EstateNest couldn't complete that request.";
    throw new ListingApiError(message, response.status);
  }
  const parsed = schema.safeParse(body);
  if (!parsed.success) throw new ListingApiError("EstateNest returned an unexpected moderation response.");
  return parsed.data;
}

const moderatedListingSchema = listingSchema.extend({
  advertiserProfile: z.object({ displayName: z.string().optional(), advertiserType: z.enum(["individual", "agent", "builder", "agency"]).optional(), businessDescription: z.string().optional() }).nullable().optional(),
  moderationHistory: z.array(z.object({ action: z.enum(["approved", "rejected", "archived"]), reason: z.string().optional(), reviewedAt: z.string() })).optional(),
});
export async function getModerationQueue(token: string, status: ModerationStatus) {
  return call(`/admin/properties?status=${status}`, token, z.object({ items: z.array(moderatedListingSchema) }));
}
export async function getModeratedListing(token: string, id: string) {
  return call(`/admin/properties/${encodeURIComponent(id)}`, token, z.object({ property: moderatedListingSchema }));
}
export async function approveListing(token: string, id: string) {
  return call(`/admin/properties/${encodeURIComponent(id)}/approve`, token, z.object({ property: moderatedListingSchema }), { method: "POST", body: JSON.stringify({}) });
}
export async function rejectListing(token: string, id: string, reason: string) {
  return call(`/admin/properties/${encodeURIComponent(id)}/reject`, token, z.object({ property: moderatedListingSchema }), { method: "POST", body: JSON.stringify({ reason }) });
}
export async function archiveListing(token: string, id: string, reason: string) {
  return call(`/admin/properties/${encodeURIComponent(id)}/archive`, token, z.object({ property: moderatedListingSchema }), { method: "POST", body: JSON.stringify({ reason }) });
}
export async function getAdminStats(token: string) {
  return call("/admin/stats", token, z.object({ users: z.number(), advertisers: z.number(), properties: z.record(z.string(), z.number()) }));
}
export const adminUserSchema = z.object({ _id: z.string(), name: z.string(), email: z.string(), role: z.enum(["user", "advertiser", "admin"]), verifiedAt: z.string().nullable().optional(), createdAt: z.string() });
export const adminAuditSchema = z.object({ propertyId: z.string(), title: z.string(), status: z.string(), reviewer: z.string(), action: z.enum(["approved", "rejected", "archived"]), reason: z.string().optional(), reviewedAt: z.string() });
export async function getAdminUsers(token: string, page = 1) {
  return call(`/admin/users?page=${page}&limit=25`, token, z.object({ items: z.array(adminUserSchema), page: z.number(), limit: z.number(), total: z.number(), pages: z.number() }));
}
export async function getAdminAudit(token: string) {
  return call("/admin/audit", token, z.object({ items: z.array(adminAuditSchema) }));
}
