import { z } from "zod";

const API = (import.meta.env.VITE_API_URL ?? "http://localhost:4000/api").replace(/\/$/, "");

export const listingSchema = z.object({
  _id: z.string(), title: z.string(), description: z.string(), transactionType: z.enum(["buy", "rent", "lease"]),
  propertyType: z.string(), city: z.string(), locality: z.string(), pinCode: z.string().optional(),
  price: z.number(), area: z.number(), areaUnit: z.enum(["sqft", "sqm"]).optional(), bedrooms: z.number().optional(),
  bathrooms: z.number().optional(), furnishing: z.enum(["unfurnished", "semi-furnished", "furnished"]).optional(),
  amenities: z.array(z.string()).optional(), possessionStatus: z.enum(["ready_to_move", "under_construction"]).optional(),
  images: z.array(z.object({ _id: z.string(), url: z.string(), alt: z.string().optional(), order: z.number(), isPrimary: z.boolean(), mimeType: z.string().optional(), size: z.number().optional() })).optional(),
  moderationHistory: z.array(z.object({ action: z.enum(["approved", "rejected", "archived"]), reason: z.string().optional(), reviewedAt: z.string().or(z.date()) })).optional(),
  advertiserProfile: z.object({ displayName: z.string().optional(), advertiserType: z.enum(["individual", "agent", "builder", "agency"]).optional(), businessDescription: z.string().optional() }).nullable().optional(),
  status: z.enum(["draft", "pending_review", "published", "rejected", "suspended", "archived"]),
  createdAt: z.string().optional(), updatedAt: z.string().optional(),
});
export type ManagedListing = z.infer<typeof listingSchema>;
export type ListingInput = Omit<ManagedListing, "_id" | "status" | "createdAt" | "updatedAt">;
export type AdvertiserProfile = {
  displayName: string;
  advertiserType: "individual" | "agent" | "builder" | "agency";
  contactNumber: string;
  businessDescription?: string;
  businessAddress?: string;
};

export class ListingApiError extends Error {
  readonly status?: number;
  constructor(message: string, status?: number) { super(message); this.name = "ListingApiError"; this.status = status; }
}

async function request<T>(path: string, accessToken: string, schema: z.ZodType<T>, init?: RequestInit): Promise<T> {
  let response: Response;
  try {
    response = await fetch(`${API}${path}`, {
      ...init,
      headers: { Authorization: `Bearer ${accessToken}`, ...(init?.body ? { "Content-Type": "application/json" } : {}), ...init?.headers },
    });
  } catch {
    throw new ListingApiError("We couldn't reach EstateNest. Check your connection and try again.");
  }
  const body: unknown = await response.json().catch(() => null);
  if (!response.ok) {
    const message = body && typeof body === "object" && "error" in body && typeof body.error === "string"
      ? body.error : "EstateNest couldn't complete that request. Please try again.";
    throw new ListingApiError(message, response.status);
  }
  const parsed = schema.safeParse(body);
  if (!parsed.success) throw new ListingApiError("EstateNest returned an unexpected listing response.");
  return parsed.data;
}

const onboardingResponse = z.object({
  user: z.object({ id: z.string(), name: z.string(), email: z.string().email(), role: z.enum(["advertiser", "admin"]), emailVerified: z.boolean() }),
  accessToken: z.string().min(1),
});
export async function enableAdvertiser(accessToken: string) {
  return request("/advertiser/onboard", accessToken, onboardingResponse, { method: "POST" });
}
export async function getMyListings(accessToken: string) {
  return request("/advertiser/listings", accessToken, z.object({ items: z.array(listingSchema) }));
}
export async function getMyListing(accessToken: string, id: string) {
  return request(`/advertiser/listings/${encodeURIComponent(id)}`, accessToken, z.object({ property: listingSchema }));
}
export async function createListing(accessToken: string, values: ListingInput) {
  return request("/properties", accessToken, z.object({ property: listingSchema }), { method: "POST", body: JSON.stringify(values) });
}
export async function updateListing(accessToken: string, id: string, values: ListingInput) {
  return request(`/properties/${encodeURIComponent(id)}`, accessToken, z.object({ property: listingSchema }), { method: "PATCH", body: JSON.stringify(values) });
}
export async function submitListing(accessToken: string, id: string) {
  return request(`/properties/${encodeURIComponent(id)}/submit`, accessToken, z.object({ property: listingSchema }), { method: "PATCH" });
}
export async function archiveListing(accessToken: string, id: string) {
  return request(`/properties/${encodeURIComponent(id)}/archive`, accessToken, z.object({ property: listingSchema }), { method: "PATCH" });
}
const profileSchema = z.object({
  displayName: z.string(), advertiserType: z.enum(["individual", "agent", "builder", "agency"]), contactNumber: z.string(),
  businessDescription: z.string().optional(), businessAddress: z.string().optional(),
});
export async function getAdvertiserProfile(accessToken: string) {
  return request("/advertiser/profile", accessToken, z.object({ profile: profileSchema.nullable() }));
}
export async function saveAdvertiserProfile(accessToken: string, profile: AdvertiserProfile) {
  return request("/advertiser/profile", accessToken, z.object({ profile: profileSchema }), { method: "PUT", body: JSON.stringify(profile) });
}
export async function uploadListingImages(accessToken: string, id: string, files: File[], onProgress: (percent: number) => void) {
  const form = new FormData();
  files.forEach((file) => form.append("images", file));
  const responseBody = await new Promise<unknown>((resolve, reject) => {
    const xhr = new XMLHttpRequest();
    xhr.open("POST", `${API}/properties/${encodeURIComponent(id)}/images`);
    xhr.setRequestHeader("Authorization", `Bearer ${accessToken}`);
    xhr.upload.onprogress = (event) => { if (event.lengthComputable) onProgress(Math.round(event.loaded / event.total * 100)); };
    xhr.onerror = () => reject(new ListingApiError("We couldn't reach EstateNest. Check your connection and try again."));
    xhr.onload = () => {
      const body: unknown = (() => { try { return JSON.parse(xhr.responseText); } catch { return null; } })();
      if (xhr.status < 200 || xhr.status >= 300) {
        const message = body && typeof body === "object" && "error" in body && typeof body.error === "string" ? body.error : "EstateNest couldn't upload those images.";
        reject(new ListingApiError(message, xhr.status));
        return;
      }
      resolve(body);
    };
    xhr.send(form);
  });
  const parsed = z.object({ property: listingSchema }).safeParse(responseBody);
  if (!parsed.success) throw new ListingApiError("EstateNest returned an unexpected upload response.");
  return parsed.data;
}
export async function updateListingImageOrder(accessToken: string, id: string, imageIds: string[], primaryImageId: string) {
  return request(`/properties/${encodeURIComponent(id)}/images/order`, accessToken, z.object({ property: listingSchema }), {
    method: "PATCH", body: JSON.stringify({ imageIds, primaryImageId }),
  });
}
export async function removeListingImage(accessToken: string, propertyId: string, imageId: string) {
  return request(`/properties/${encodeURIComponent(propertyId)}/images/${encodeURIComponent(imageId)}`, accessToken, z.object({ property: listingSchema }), { method: "DELETE" });
}
export async function getPrivateListingImage(accessToken: string, propertyId: string, imageId: string) {
  const response = await fetch(`${API}/properties/${encodeURIComponent(propertyId)}/images/${encodeURIComponent(imageId)}/content`, {
    headers: { Authorization: `Bearer ${accessToken}` },
  }).catch(() => { throw new ListingApiError("We couldn't load this image."); });
  if (!response.ok) throw new ListingApiError("We couldn't load this image.", response.status);
  return response.blob();
}
export function publicImageUrl(url: string) {
  if (/^https?:\/\//i.test(url)) return url;
  return `${new URL(API).origin}${url}`;
}
