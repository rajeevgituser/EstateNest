import express, {
  type NextFunction,
  type Request,
  type Response,
} from "express";
import helmet from "helmet";
import cors from "cors";
import bcrypt from "bcryptjs";
import jwt from "jsonwebtoken";
import { rateLimit } from "express-rate-limit";
import { z } from "zod";
import { createHash, createHmac, randomBytes, timingSafeEqual } from "node:crypto";
import type { SortOrder } from "mongoose";
import mongoose from "mongoose";
import multer from "multer";
import { AuthSession, Favorite, Inquiry, Property, User } from "./models.js";
import { deliverAccountEmail, emailDeliveryConfigured } from "./email.js";
import { getImageStorage } from "./imageStorage.js";
import { detectSupportedImage } from "./imageValidation.js";

type AuthRequest = Request & { userId?: string; role?: string; sessionId?: string };
const app = express();
const allowedOrigin = process.env.FRONTEND_URL ?? "http://localhost:5173";
const ACCESS_TTL_SECONDS = 15 * 60;
const REFRESH_TTL_MS = 30 * 24 * 60 * 60_000;
const EMAIL_TOKEN_TTL_MS = 24 * 60 * 60_000;
const RESET_TOKEN_TTL_MS = 30 * 60_000;
const CONCURRENT_REFRESH_GRACE_MS = 8_000;
const REFRESH_COOKIE = process.env.NODE_ENV === "production" ? "__Secure-estatenest_refresh" : "estatenest_refresh";
const cookieSecure = process.env.NODE_ENV === "production";
const authRateLimit = Number(process.env.AUTH_RATE_LIMIT ?? 30);
app.use(express.json({ limit: "1mb" }));
app.use(helmet());
app.use(cors({ origin: allowedOrigin, credentials: true }));
app.use(
  "/api/auth",
  rateLimit({
    windowMs: 15 * 60_000,
    limit: Number.isSafeInteger(authRateLimit) && authRateLimit > 0 ? authRateLimit : 30,
    standardHeaders: "draft-8",
    legacyHeaders: false,
  }),
);

const MAX_IMAGE_BYTES = 8 * 1024 * 1024;
const MAX_IMAGES_PER_LISTING = 20;
const MAX_IMAGES_PER_UPLOAD = 8;
const imageUpload = multer({
  storage: multer.memoryStorage(),
  limits: { fileSize: MAX_IMAGE_BYTES, files: MAX_IMAGES_PER_UPLOAD, fields: 2, parts: MAX_IMAGES_PER_UPLOAD + 2 },
});
function receiveImages(req: Request, res: Response, next: NextFunction) {
  imageUpload.array("images", MAX_IMAGES_PER_UPLOAD)(req, res, (error: unknown) => {
    if (error instanceof multer.MulterError) {
      const tooLarge = error.code === "LIMIT_FILE_SIZE";
      return res.status(tooLarge ? 413 : 400).json({ error: tooLarge ? "Each image must be 8 MiB or smaller." : "Upload up to 8 images per request." });
    }
    if (error) return next(error);
    return next();
  });
}
function optionalAuthenticate(req: Request, res: Response, next: NextFunction) {
  if (!req.headers.authorization) return next();
  void authenticate(req as AuthRequest, res, next).catch(next);
}
function requireAdvertiser(req: Request, res: Response, next: NextFunction) {
  if (!advertiserRole((req as AuthRequest).role)) return res.status(403).json({ error: "Advertiser access is required." });
  return next();
}
function requireVerified(req: Request, res: Response, next: NextFunction) {
  void User.findById((req as AuthRequest).userId).select("verifiedAt")
    .then((user) => user?.verifiedAt ? next() : res.status(403).json({ error: "Verify your email before managing advertiser content." }))
    .catch(next);
}
function requireAdmin(req: Request, res: Response, next: NextFunction) {
  if ((req as AuthRequest).role !== "admin") return res.status(403).json({ error: "Administrator access is required." });
  return next();
}
function requireOwnedDraft(req: Request, res: Response, next: NextFunction) {
  void (async () => {
    const id = objectId.parse(req.params.id);
    const listing = await Property.findOne({ _id: id, owner: (req as AuthRequest).userId, status: { $in: ["draft", "rejected"] } }).select("+images.storageKey");
    if (!listing) return res.status(404).json({ error: "Editable listing not found." });
    res.locals.ownedDraft = listing;
    return next();
  })().catch(next);
}
app.use(
  "/api/inquiries",
  rateLimit({
    windowMs: 60 * 60_000,
    limit: 8,
    standardHeaders: "draft-8",
    legacyHeaders: false,
  }),
);

function digest(value: string) {
  return createHash("sha256").update(value).digest("hex");
}
function randomToken() {
  return randomBytes(32).toString("base64url");
}
function accessToken(userId: string, role: string, tokenVersion: number, sessionId: string) {
  const secret = process.env.JWT_SECRET;
  if (!secret || secret.length < 32)
    throw new Error(
      "JWT_SECRET must be configured with at least 32 characters",
    );
  return jwt.sign(
    { role, ver: tokenVersion, sid: sessionId },
    secret,
    { subject: userId, expiresIn: ACCESS_TTL_SECONDS, algorithm: "HS256" },
  );
}
function cookie(req: Request, name: string) {
  const value = req.headers.cookie?.split(";").map((part) => part.trim()).find((part) => part.startsWith(`${name}=`))?.slice(name.length + 1);
  if (!value) return undefined;
  try { return decodeURIComponent(value); } catch { return undefined; }
}
function setSessionCookies(res: Response, refreshToken: string, maxAge = REFRESH_TTL_MS) {
  res.cookie(REFRESH_COOKIE, refreshToken, { httpOnly: true, secure: cookieSecure, sameSite: "strict", path: "/api/auth", maxAge });
}
function clearSessionCookies(res: Response) {
  res.clearCookie(REFRESH_COOKIE, { httpOnly: true, secure: cookieSecure, sameSite: "strict", path: "/api/auth" });
}
function secureEqual(left: string, right: string) {
  const a = Buffer.from(left);
  const b = Buffer.from(right);
  return a.length === b.length && timingSafeEqual(a, b);
}
function csrfForSession(sessionId: string) {
  const secret = process.env.JWT_SECRET;
  if (!secret || secret.length < 32) throw new Error("JWT_SECRET must be configured with at least 32 characters");
  return createHmac("sha256", secret).update(`refresh-csrf:${sessionId}`).digest("base64url");
}
async function createSession(user: { id: string; role: string; tokenVersion: number }, res: Response) {
  const refresh = randomToken();
  const sessionId = new mongoose.Types.ObjectId();
  const csrfToken = csrfForSession(sessionId.toString());
  const session = await AuthSession.create({
    _id: sessionId,
    user: user.id,
    refreshTokenHash: digest(refresh),
    csrfTokenHash: digest(csrfToken),
    expiresAt: new Date(Date.now() + REFRESH_TTL_MS),
  });
  setSessionCookies(res, refresh);
  return { accessToken: accessToken(user.id, user.role, user.tokenVersion, session.id), csrfToken, session };
}
function csrfValid(req: Request, sessionId: string, expectedHash?: string) {
  const header = req.header("x-csrf-token");
  if (req.header("origin") !== allowedOrigin) return false;
  const expected = csrfForSession(sessionId);
  return Boolean(header && expectedHash && secureEqual(header, expected) && secureEqual(digest(expected), expectedHash));
}
async function authenticate(
  req: AuthRequest,
  res: Response,
  next: NextFunction,
) {
  const token = req.headers.authorization?.replace(/^Bearer\s+/i, "");
  if (!token) return res.status(401).json({ error: "Sign in to continue." });
  let payload: jwt.JwtPayload;
  try {
    payload = jwt.verify(token, process.env.JWT_SECRET ?? "", {
      algorithms: ["HS256"],
    }) as jwt.JwtPayload;
    if (
      !payload.sub ||
      typeof payload.role !== "string" ||
      !Number.isSafeInteger(payload.ver) ||
      typeof payload.sid !== "string"
    )
      throw new Error("Invalid token");
  } catch {
    return res
      .status(401)
      .json({ error: "Your session has expired. Please sign in again." });
  }
  const [user, session] = await Promise.all([
    User.findById(payload.sub).select("tokenVersion role"),
    AuthSession.findOne({ _id: payload.sid, user: payload.sub, revokedAt: null, expiresAt: { $gt: new Date() } }).select("_id"),
  ]);
  if (!user || !session || user.tokenVersion !== payload.ver || user.role !== payload.role)
    return res
      .status(401)
      .json({ error: "Your session has expired. Please sign in again." });
  req.userId = payload.sub;
  req.role = payload.role as string;
  req.sessionId = payload.sid;
  next();
}
function handler(fn: (req: AuthRequest, res: Response) => Promise<unknown>) {
  return (req: Request, res: Response, next: NextFunction) => {
    void fn(req as AuthRequest, res).catch(next);
  };
}
const objectId = z.string().regex(/^[a-f\d]{24}$/i);
const escapeRegex = (value: string) =>
  value.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");

const propertyInputSchema = z.object({
  title: z.string().trim().min(8).max(160),
  description: z.string().trim().min(30).max(5000),
  transactionType: z.enum(["buy", "rent", "lease"]),
  propertyType: z.string().trim().min(2).max(60),
  city: z.string().trim().min(2).max(100),
  locality: z.string().trim().min(2).max(100),
  pinCode: z.string().regex(/^\d{6}$/).optional(),
  price: z.number().finite().min(1).max(1_000_000_000_000),
  area: z.number().finite().min(1).max(10_000_000),
  areaUnit: z.enum(["sqft", "sqm"]).optional(),
  bedrooms: z.number().int().min(0).max(20).optional(),
  bathrooms: z.number().int().min(0).max(20).optional(),
  furnishing: z.enum(["unfurnished", "semi-furnished", "furnished"]).optional(),
  amenities: z.array(z.string().trim().min(1).max(60)).max(30).optional(),
  possessionStatus: z.enum(["ready_to_move", "under_construction"]).optional(),
}).strict();

const advertiserRole = (role: string | undefined) => role === "advertiser" || role === "admin";

app.get("/api/health", (_req, res) =>
  res.json({ ok: true, service: "EstateNest API" }),
);
app.get("/api/sitemap.xml", handler(async (_req, res) => {
  const publicSiteUrl = process.env.PUBLIC_SITE_URL;
  if (!publicSiteUrl) return res.status(503).type("text/plain").send("PUBLIC_SITE_URL is not configured.");
  const base = new URL(publicSiteUrl);
  if (process.env.NODE_ENV === "production" && base.protocol !== "https:")
    return res.status(503).type("text/plain").send("A secure PUBLIC_SITE_URL is required in production.");
  const properties = await Property.find({ status: "published" }).select("_id updatedAt").sort({ updatedAt: -1 }).limit(50000).lean();
  const urls = properties.map((property) => `<url><loc>${base.origin}/property/${property._id}</loc><lastmod>${property.updatedAt.toISOString()}</lastmod></url>`).join("");
  return res.status(200).type("application/xml").send(`<?xml version="1.0" encoding="UTF-8"?><urlset xmlns="http://www.sitemaps.org/schemas/sitemap/0.9"><url><loc>${base.origin}/</loc></url><url><loc>${base.origin}/search</loc></url>${urls}</urlset>`);
}));

const authDataSchema = z.object({
  name: z.string().trim().min(2).max(100),
  email: z.string().trim().email().max(254),
  password: z.string().min(10).max(128),
});
function accountView(user: { id: string; name: string; email: string; role: string; verifiedAt?: Date | null }) {
  return { id: user.id, name: user.name, email: user.email, role: user.role, emailVerified: Boolean(user.verifiedAt) };
}
function propertyView(value: unknown, includeModeration = false): Record<string, unknown> {
  const document = value as { toObject?: () => Record<string, unknown> };
  const plain = typeof document?.toObject === "function" ? document.toObject() : value as Record<string, unknown>;
  const images = Array.isArray(plain.images) ? plain.images.map((image) => {
    const visibleImage = { ...(image as Record<string, unknown>) };
    delete visibleImage.storageKey;
    return visibleImage;
  }) : [];
  const visible: Record<string, unknown> = { ...plain, images };
  if (includeModeration && Array.isArray(plain.moderationHistory)) {
    visible.moderationHistory = plain.moderationHistory.map((entry) => {
      const decision = entry as Record<string, unknown>;
      return { action: decision.action, reason: decision.reason, reviewedAt: decision.reviewedAt };
    });
  } else {
    delete visible.moderationHistory;
  }
  if (plain.owner && typeof plain.owner === "object" && "advertiserProfile" in plain.owner) {
    const owner = plain.owner as { advertiserProfile?: unknown };
    visible.advertiserProfile = owner.advertiserProfile ?? null;
    delete visible.owner;
  }
  return visible;
}
const advertiserProfileInput = z.object({
  displayName: z.string().trim().min(2).max(120),
  advertiserType: z.enum(["individual", "agent", "builder", "agency"]),
  contactNumber: z.string().trim().regex(/^\+?[0-9 ()-]{7,20}$/),
  businessDescription: z.string().trim().max(1500).optional(),
  businessAddress: z.string().trim().max(300).optional(),
}).strict();
function imageContentPath(propertyId: string, imageId: string) {
  return `/api/properties/${propertyId}/images/${imageId}/content`;
}
function frontendLink(path: string, token: string) {
  return `${(process.env.FRONTEND_URL ?? "http://localhost:5173").replace(/\/$/, "")}${path}?token=${encodeURIComponent(token)}`;
}
async function sendVerification(user: { email: string; name: string }, token: string) {
  return deliverAccountEmail({
    to: user.email,
    subject: "Verify your EstateNest email",
    text: `Hello ${user.name}, verify your email using this link: ${frontendLink("/verify-email", token)}`,
    html: `<p>Hello ${user.name},</p><p><a href="${frontendLink("/verify-email", token)}">Verify your email</a></p>`,
  });
}
async function sendPasswordReset(user: { email: string; name: string }, token: string) {
  return deliverAccountEmail({
    to: user.email,
    subject: "Reset your EstateNest password",
    text: `Hello ${user.name}, reset your password using this link: ${frontendLink("/reset-password", token)}`,
    html: `<p>Hello ${user.name},</p><p><a href="${frontendLink("/reset-password", token)}">Reset your password</a></p>`,
  });
}
app.post(
  "/api/auth/register",
  handler(async (req, res) => {
    const data = authDataSchema.parse(req.body);
    const email = data.email.toLowerCase();
    if (await User.exists({ email }))
      return res.status(409).json({ error: "Unable to create an account with those details." });
    const verificationToken = randomToken();
    const user = await User.create({
      name: data.name,
      email,
      passwordHash: await bcrypt.hash(data.password, 12),
      verificationTokenHash: digest(verificationToken),
      verificationExpiresAt: new Date(Date.now() + EMAIL_TOKEN_TTL_MS),
      verificationLastSentAt: new Date(),
    });
    let delivered = false;
    try { delivered = await sendVerification(user, verificationToken); }
    catch (error) { console.error("Account email delivery failed", { kind: "verification", error: error instanceof Error ? error.name : "UnknownError" }); }
    return res.status(201).json({
      user: accountView(user),
      verificationRequired: true,
      emailDelivery: delivered ? "sent" : "unavailable",
    });
  }),
);
app.post(
  "/api/auth/login",
  handler(async (req, res) => {
    const data = z.object({ email: z.string().trim().email().max(254), password: z.string().min(1).max(128) }).parse(req.body);
    const user = await User.findOne({ email: data.email.toLowerCase() }).select("+passwordHash");
    const valid = user ? await bcrypt.compare(data.password, user.passwordHash) : await bcrypt.compare(data.password, "$2b$12$C6UzMDM.H6dfI/f/IKcEe.OU0C1j2kA6m6lfO4kA6tXEn5c2S7si");
    if (!user || !valid || !user.verifiedAt)
      return res.status(401).json({ error: "Email or password is incorrect." });
    const issued = await createSession(user, res);
    return res.json({ user: accountView(user), accessToken: issued.accessToken, csrfToken: issued.csrfToken, accessTokenExpiresIn: ACCESS_TTL_SECONDS });
  }),
);
app.get(
  "/api/auth/csrf",
  handler(async (req, res) => {
    if (req.header("origin") !== allowedOrigin) return res.status(403).json({ error: "Your request could not be verified." });
    const raw = cookie(req, REFRESH_COOKIE);
    if (!raw) return res.json({ csrfToken: null });
    const session = await AuthSession.findOne({ refreshTokenHash: digest(raw), revokedAt: null, expiresAt: { $gt: new Date() } }).select("_id user");
    if (!session) return res.json({ csrfToken: null });
    return res.json({ csrfToken: csrfForSession(session.id) });
  }),
);
app.post(
  "/api/auth/refresh",
  handler(async (req, res) => {
    const raw = cookie(req, REFRESH_COOKIE);
    if (!raw) return res.status(401).json({ error: "Your session has expired. Please sign in again." });
    const oldHash = digest(raw);
    const candidate = await AuthSession.findOne({ refreshTokenHash: oldHash, revokedAt: null, expiresAt: { $gt: new Date() } }).select("+refreshTokenHash +csrfTokenHash +rotatedTokenHashes");
    if (!candidate) {
      const previous = await AuthSession.findOne({ "rotatedTokenHashes.hash": oldHash, revokedAt: null }).select("+rotatedTokenHashes");
      const rotation = previous?.rotatedTokenHashes.find((item) => item.hash === oldHash);
      if (previous && rotation && Date.now() - rotation.rotatedAt.getTime() <= CONCURRENT_REFRESH_GRACE_MS) {
        return res.status(409).json({ error: "A session refresh is already completing. Please retry." });
      }
      if (previous && rotation) {
        await AuthSession.updateOne({ _id: previous._id, revokedAt: null }, { $set: { revokedAt: new Date() } });
        console.warn("Refresh-token reuse detected; the affected session was revoked.");
      }
      return res.status(401).json({ error: "Your session has expired or was revoked. Please sign in again." });
    }
    if (!csrfValid(req, candidate.id, candidate.csrfTokenHash)) return res.status(403).json({ error: "Your request could not be verified." });
    const replacement = randomToken();
    const now = new Date();
    const updated = await AuthSession.findOneAndUpdate(
      { _id: candidate._id, refreshTokenHash: oldHash, revokedAt: null, expiresAt: { $gt: now } },
      { $set: { refreshTokenHash: digest(replacement) }, $push: { rotatedTokenHashes: { hash: oldHash, rotatedAt: now } } },
      { returnDocument: "after" },
    ).select("user expiresAt");
    if (!updated) return res.status(409).json({ error: "A session refresh is already completing. Please retry." });
    const user = await User.findOne({ _id: updated.user, tokenVersion: { $gte: 0 }, verifiedAt: { $exists: true } }).select("name email role tokenVersion verifiedAt");
    if (!user || !user.verifiedAt) {
      await AuthSession.updateOne({ _id: updated._id }, { $set: { revokedAt: new Date() } });
      clearSessionCookies(res);
      return res.status(401).json({ error: "Your session has expired. Please sign in again." });
    }
    setSessionCookies(res, replacement, Math.max(0, updated.expiresAt.getTime() - now.getTime()));
    return res.json({ user: accountView(user), accessToken: accessToken(user.id, user.role, user.tokenVersion, updated.id), csrfToken: csrfForSession(updated.id), accessTokenExpiresIn: ACCESS_TTL_SECONDS });
  }),
);
app.post(
  "/api/auth/logout",
  authenticate,
  handler(async (req, res) => {
    await AuthSession.updateOne({ _id: req.sessionId, user: req.userId, revokedAt: null }, { $set: { revokedAt: new Date() } });
    clearSessionCookies(res);
    return res.status(204).end();
  }),
);
app.get(
  "/api/auth/me",
  authenticate,
  handler(async (req, res) => {
    const user = await User.findById(req.userId).select("name email role verifiedAt");
    return user ? res.json({ user: accountView(user) }) : res.status(404).json({ error: "Account not found." });
  }),
);
app.post(
  "/api/advertiser/onboard",
  authenticate,
  handler(async (req, res) => {
    const current = await User.findById(req.userId).select("name email role verifiedAt tokenVersion");
    if (!current) return res.status(401).json({ error: "Your account could not be verified. Sign in again." });
    if (!current.verifiedAt)
      return res.status(403).json({ error: "Verify your email before enabling advertiser listing access." });
    if (current.role === "user") {
      const transitioned = await User.findOneAndUpdate(
        { _id: current._id, role: "user", verifiedAt: { $exists: true } },
        { $set: { role: "advertiser" } },
        { returnDocument: "after" },
      ).select("name email role verifiedAt tokenVersion");
      if (!transitioned)
        return res.status(409).json({ error: "Your account changed while onboarding. Refresh and try again." });
      return res.json({ user: accountView(transitioned), accessToken: accessToken(transitioned.id, transitioned.role, transitioned.tokenVersion, req.sessionId!) });
    }
    if (!advertiserRole(current.role))
      return res.status(403).json({ error: "This account cannot enable advertiser access." });
    return res.json({ user: accountView(current), accessToken: accessToken(current.id, current.role, current.tokenVersion, req.sessionId!) });
  }),
);
app.get(
  "/api/advertiser/profile",
  authenticate,
  requireAdvertiser,
  handler(async (req, res) => {
    const user = await User.findById(req.userId).select("advertiserProfile").lean();
    return user ? res.json({ profile: user.advertiserProfile ?? null }) : res.status(404).json({ error: "Account not found." });
  }),
);
app.put(
  "/api/advertiser/profile",
  authenticate,
  requireAdvertiser,
  requireVerified,
  handler(async (req, res) => {
    const data = advertiserProfileInput.parse(req.body);
    const user = await User.findByIdAndUpdate(req.userId, { $set: { advertiserProfile: data } }, { returnDocument: "after", runValidators: true }).select("advertiserProfile").lean();
    return user ? res.json({ profile: user.advertiserProfile }) : res.status(404).json({ error: "Account not found." });
  }),
);
app.post(
  "/api/auth/verify-email",
  handler(async (req, res) => {
    const token = z.string().min(32).max(200).parse(req.body.token);
    const user = await User.findOneAndUpdate(
      { verificationTokenHash: digest(token), verificationExpiresAt: { $gt: new Date() }, verifiedAt: { $exists: false } },
      { $set: { verifiedAt: new Date() }, $unset: { verificationTokenHash: 1, verificationExpiresAt: 1, verificationLastSentAt: 1 } },
      { returnDocument: "after" },
    );
    if (!user) return res.status(400).json({ error: "This verification link is invalid or has expired. Request a new one." });
    return res.json({ message: "Your email is verified. You can now sign in." });
  }),
);
const resendLimiter = rateLimit({ windowMs: 60 * 60_000, limit: 4, standardHeaders: "draft-8", legacyHeaders: false });
app.post(
  "/api/auth/resend-verification",
  resendLimiter,
  handler(async (req, res) => {
    const email = z.string().trim().email().max(254).parse(req.body.email).toLowerCase();
    const user = await User.findOne({ email, verifiedAt: { $exists: false } });
    if (user) {
      const token = randomToken();
      user.verificationTokenHash = digest(token);
      user.verificationExpiresAt = new Date(Date.now() + EMAIL_TOKEN_TTL_MS);
      user.verificationLastSentAt = new Date();
      await user.save();
      try { await sendVerification(user, token); }
      catch (error) { console.error("Account email delivery failed", { kind: "verification", error: error instanceof Error ? error.name : "UnknownError" }); }
    }
    return res.status(202).json({ message: "If an unverified account exists, verification instructions can be sent when email delivery is available.", emailDeliveryConfigured: emailDeliveryConfigured() });
  }),
);
const recoveryLimiter = rateLimit({ windowMs: 60 * 60_000, limit: 5, standardHeaders: "draft-8", legacyHeaders: false });
app.post(
  "/api/auth/forgot-password",
  recoveryLimiter,
  handler(async (req, res) => {
    const email = z.string().trim().email().max(254).parse(req.body.email).toLowerCase();
    const user = await User.findOne({ email });
    if (user) {
      const token = randomToken();
      user.passwordResetTokenHash = digest(token);
      user.passwordResetExpiresAt = new Date(Date.now() + RESET_TOKEN_TTL_MS);
      await user.save();
      try { await sendPasswordReset(user, token); }
      catch (error) { console.error("Account email delivery failed", { kind: "password-reset", error: error instanceof Error ? error.name : "UnknownError" }); }
    }
    return res.status(202).json({ message: "If an account exists for that email, recovery instructions can be sent when email delivery is available.", emailDeliveryConfigured: emailDeliveryConfigured() });
  }),
);
app.post(
  "/api/auth/reset-password",
  recoveryLimiter,
  handler(async (req, res) => {
    const data = z.object({ token: z.string().min(32).max(200), password: z.string().min(10).max(128) }).parse(req.body);
    const user = await User.findOneAndUpdate(
      { passwordResetTokenHash: digest(data.token), passwordResetExpiresAt: { $gt: new Date() } },
      { $set: { passwordHash: await bcrypt.hash(data.password, 12) }, $unset: { passwordResetTokenHash: 1, passwordResetExpiresAt: 1 }, $inc: { tokenVersion: 1 } },
      { returnDocument: "after" },
    ).select("_id");
    if (!user) return res.status(400).json({ error: "This password reset link is invalid or has expired." });
    await AuthSession.updateMany({ user: user._id, revokedAt: null }, { $set: { revokedAt: new Date() } });
    console.info("Password reset completed; active account sessions were revoked.");
    return res.json({ message: "Your password has been updated. Sign in with your new password." });
  }),
);

const searchSchema = z.object({
  q: z.string().trim().max(100).optional(),
  type: z.enum(["buy", "rent", "lease"]).optional(),
  city: z.string().trim().max(100).optional(),
  locality: z.string().trim().max(100).optional(),
  pinCode: z
    .string()
    .regex(/^\d{6}$/)
    .optional(),
  category: z.string().trim().max(60).optional(),
  minPrice: z.coerce.number().min(0).optional(),
  maxPrice: z.coerce.number().min(0).optional(),
  bedrooms: z.coerce.number().int().min(0).max(20).optional(),
  bathrooms: z.coerce.number().int().min(0).max(20).optional(),
  minArea: z.coerce.number().min(1).optional(),
  maxArea: z.coerce.number().min(1).optional(),
  furnishing: z.enum(["unfurnished", "semi-furnished", "furnished"]).optional(),
  possessionStatus: z.enum(["ready_to_move", "under_construction"]).optional(),
  amenities: z.string().max(500).optional(),
  sort: z.enum(["newest", "price_asc", "price_desc"]).default("newest"),
  page: z.coerce.number().int().min(1).max(10000).default(1),
  limit: z.coerce.number().int().min(1).max(50).default(12),
  featured: z.enum(["true", "false"]).optional(),
});
app.get(
  "/api/properties",
  handler(async (req, res) => {
    const query = searchSchema.parse(req.query);
    const filter: Record<string, unknown> = { status: "published" };
    if (query.type) filter.transactionType = query.type;
    if (query.q) {
      const term = { $regex: escapeRegex(query.q), $options: "i" };
      filter.$or = [{ title: term }, { description: term }, { city: term }, { locality: term }, { pinCode: term }];
    }
    if (query.city)
      filter.city = { $regex: escapeRegex(query.city), $options: "i" };
    if (query.locality)
      filter.locality = { $regex: escapeRegex(query.locality), $options: "i" };
    if (query.pinCode) filter.pinCode = query.pinCode;
    if (query.category)
      filter.propertyType = {
        $regex: escapeRegex(query.category),
        $options: "i",
      };
    if (query.bedrooms !== undefined) filter.bedrooms = query.bedrooms;
    if (query.bathrooms !== undefined) filter.bathrooms = query.bathrooms;
    if (query.furnishing) filter.furnishing = query.furnishing;
    if (query.possessionStatus) filter.possessionStatus = query.possessionStatus;
    if (query.amenities)
      filter.amenities = {
        $all: query.amenities
          .split(",")
          .map((item) => item.trim())
          .filter(Boolean),
      };
    if (query.featured === "true") filter.featured = true;
    if (query.minPrice !== undefined || query.maxPrice !== undefined)
      filter.price = {
        ...(query.minPrice !== undefined ? { $gte: query.minPrice } : {}),
        ...(query.maxPrice !== undefined ? { $lte: query.maxPrice } : {}),
      };
    if (
      query.minPrice !== undefined &&
      query.maxPrice !== undefined &&
      query.minPrice > query.maxPrice
    )
      return res
        .status(400)
        .json({ error: "Minimum price must not exceed maximum price." });
    if (query.minArea !== undefined || query.maxArea !== undefined) {
      if (query.minArea !== undefined && query.maxArea !== undefined && query.minArea > query.maxArea)
        return res.status(400).json({ error: "Minimum area must not exceed maximum area." });
      filter.area = { ...(query.minArea !== undefined ? { $gte: query.minArea } : {}), ...(query.maxArea !== undefined ? { $lte: query.maxArea } : {}) };
    }
    const sort: Record<string, SortOrder> =
      query.sort === "price_asc"
        ? { price: 1 }
        : query.sort === "price_desc"
          ? { price: -1 }
          : { createdAt: -1 };
    const [items, total] = await Promise.all([
      Property.find(filter)
        .sort(sort)
        .skip((query.page - 1) * query.limit)
        .limit(query.limit)
        .select("-owner")
        .lean(),
      Property.countDocuments(filter),
    ]);
    return res.json({
      items: items.map((item) => propertyView(item)),
      total,
      page: query.page,
      limit: query.limit,
      pages: Math.ceil(total / query.limit),
    });
  }),
);
app.get(
  "/api/properties/:id",
  handler(async (req, res) => {
    const id = objectId.parse(req.params.id);
    const item = await Property.findOne({ _id: id, status: "published" })
      .populate("owner", "advertiserProfile.displayName advertiserProfile.advertiserType advertiserProfile.businessDescription")
      .lean();
    return item
      ? res.json({ property: propertyView(item) })
      : res.status(404).json({ error: "Property not found." });
  }),
);
app.get(
  "/api/advertiser/listings",
  authenticate,
  handler(async (req, res) => {
    if (!advertiserRole(req.role)) return res.status(403).json({ error: "Advertiser access is required." });
    const items = await Property.find({ owner: req.userId }).sort({ updatedAt: -1 }).lean();
    return res.json({ items: items.map((item) => propertyView(item, true)) });
  }),
);
app.get(
  "/api/advertiser/listings/:id",
  authenticate,
  handler(async (req, res) => {
    if (!advertiserRole(req.role)) return res.status(403).json({ error: "Advertiser access is required." });
    const id = objectId.parse(req.params.id);
    const property = await Property.findOne({ _id: id, owner: req.userId }).lean();
    return property ? res.json({ property: propertyView(property, true) }) : res.status(404).json({ error: "Listing not found." });
  }),
);
const moderationStatuses = ["pending_review", "published", "rejected", "archived"] as const;
const publicAdvertiserProjection = "advertiserProfile.displayName advertiserProfile.advertiserType advertiserProfile.businessDescription";
app.get(
  "/api/admin/properties",
  authenticate,
  requireAdmin,
  handler(async (req, res) => {
    const status = z.enum(moderationStatuses).default("pending_review").parse(req.query.status);
    const items = await Property.find({ status })
      .sort({ updatedAt: -1 })
      .populate("owner", publicAdvertiserProjection)
      .lean();
    return res.json({ items: items.map((item) => propertyView(item, true)) });
  }),
);
app.get(
  "/api/admin/properties/:id",
  authenticate,
  requireAdmin,
  handler(async (req, res) => {
    const id = objectId.parse(req.params.id);
    const property = await Property.findById(id).populate("owner", publicAdvertiserProjection).lean();
    return property ? res.json({ property: propertyView(property, true) }) : res.status(404).json({ error: "Property not found." });
  }),
);
app.post(
  "/api/admin/properties/:id/approve",
  authenticate,
  requireAdmin,
  handler(async (req, res) => {
    z.object({}).strict().parse(req.body ?? {});
    const id = objectId.parse(req.params.id);
    const reviewedAt = new Date();
    const property = await Property.findOneAndUpdate(
      { _id: id, status: "pending_review" },
      { $set: { status: "published" }, $push: { moderationHistory: { reviewer: req.userId, action: "approved", reviewedAt } } },
      { returnDocument: "after", runValidators: true },
    ).populate("owner", publicAdvertiserProjection);
    if (property) return res.json({ property: propertyView(property, true) });
    return (await Property.exists({ _id: id }))
      ? res.status(409).json({ error: "Only a pending submission can be approved." })
      : res.status(404).json({ error: "Property not found." });
  }),
);
app.post(
  "/api/admin/properties/:id/reject",
  authenticate,
  requireAdmin,
  handler(async (req, res) => {
    const { reason } = z.object({ reason: z.string().trim().min(10).max(1000) }).strict().parse(req.body);
    const id = objectId.parse(req.params.id);
    const reviewedAt = new Date();
    const property = await Property.findOneAndUpdate(
      { _id: id, status: "pending_review" },
      { $set: { status: "rejected" }, $push: { moderationHistory: { reviewer: req.userId, action: "rejected", reason, reviewedAt } } },
      { returnDocument: "after", runValidators: true },
    ).populate("owner", publicAdvertiserProjection);
    if (property) return res.json({ property: propertyView(property, true) });
    return (await Property.exists({ _id: id }))
      ? res.status(409).json({ error: "Only a pending submission can be rejected." })
      : res.status(404).json({ error: "Property not found." });
  }),
);
app.post(
  "/api/admin/properties/:id/archive",
  authenticate,
  requireAdmin,
  handler(async (req, res) => {
    const { reason } = z.object({ reason: z.string().trim().min(10).max(1000) }).strict().parse(req.body);
    const id = objectId.parse(req.params.id);
    const reviewedAt = new Date();
    const property = await Property.findOneAndUpdate(
      { _id: id, status: "published" },
      { $set: { status: "archived" }, $push: { moderationHistory: { reviewer: req.userId, action: "archived", reason, reviewedAt } } },
      { returnDocument: "after", runValidators: true },
    ).populate("owner", publicAdvertiserProjection);
    if (property) return res.json({ property: propertyView(property, true) });
    return (await Property.exists({ _id: id }))
      ? res.status(409).json({ error: "Only a published listing can be archived by an administrator." })
      : res.status(404).json({ error: "Property not found." });
  }),
);
app.get(
  "/api/admin/stats",
  authenticate,
  requireAdmin,
  handler(async (_req, res) => {
    const [users, advertisers, statuses] = await Promise.all([
      User.countDocuments(),
      User.countDocuments({ role: "advertiser" }),
      Property.aggregate([{ $group: { _id: "$status", count: { $sum: 1 } } }]),
    ]);
    return res.json({ users, advertisers, properties: Object.fromEntries(statuses.map((row: { _id: string; count: number }) => [row._id, row.count])) });
  }),
);
app.get(
  "/api/admin/users",
  authenticate,
  requireAdmin,
  handler(async (req, res) => {
    const page = z.coerce.number().int().min(1).default(1).parse(req.query.page);
    const limit = z.coerce.number().int().min(1).max(100).default(25).parse(req.query.limit);
    const [items, total] = await Promise.all([
      User.find().select("name email role verifiedAt createdAt").sort({ createdAt: -1 }).skip((page - 1) * limit).limit(limit).lean(),
      User.countDocuments(),
    ]);
    return res.json({ items, page, limit, total, pages: Math.ceil(total / limit) });
  }),
);
app.get(
  "/api/admin/audit",
  authenticate,
  requireAdmin,
  handler(async (_req, res) => {
    const items = await Property.find({ "moderationHistory.0": { $exists: true } })
      .select("title status owner moderationHistory")
      .sort({ updatedAt: -1 })
      .limit(100)
      .lean();
    return res.json({ items: items.flatMap((property) => property.moderationHistory.map((entry) => ({ propertyId: property._id, title: property.title, status: property.status, reviewer: entry.reviewer, action: entry.action, reason: entry.reason, reviewedAt: entry.reviewedAt }))) });
  }),
);
app.post(
  "/api/properties",
  authenticate,
  handler(async (req, res) => {
    if (!advertiserRole(req.role))
      return res
        .status(403)
        .json({ error: "Advertiser access is required to create property listings." });
    const account = await User.findById(req.userId).select("verifiedAt");
    if (!account?.verifiedAt) return res.status(403).json({ error: "Verify your email before creating a property listing." });
    const data = propertyInputSchema.parse(req.body);
    const property = await Property.create({
      ...data,
      owner: req.userId,
      status: "draft",
    });
    return res.status(201).json({ property: propertyView(property) });
  }),
);
app.patch(
  "/api/properties/:id",
  authenticate,
  handler(async (req, res) => {
    if (!advertiserRole(req.role)) return res.status(403).json({ error: "Advertiser access is required." });
    const account = await User.findById(req.userId).select("verifiedAt");
    if (!account?.verifiedAt) return res.status(403).json({ error: "Verify your email before editing a property listing." });
    const id = objectId.parse(req.params.id);
    const data = propertyInputSchema.parse(req.body);
    const property = await Property.findOneAndUpdate(
      { _id: id, owner: req.userId, status: { $in: ["draft", "rejected"] } },
      { $set: { ...data, status: "draft" } },
      { returnDocument: "after", runValidators: true },
    );
    return property ? res.json({ property: propertyView(property) }) : res.status(404).json({ error: "Editable listing not found." });
  }),
);
const imageUploadLimiter = rateLimit({ windowMs: 15 * 60_000, limit: 30, standardHeaders: "draft-8", legacyHeaders: false });
app.post(
  "/api/properties/:id/images",
  authenticate,
  requireAdvertiser,
  requireVerified,
  requireOwnedDraft,
  imageUploadLimiter,
  receiveImages,
  handler(async (req, res) => {
    const id = objectId.parse(req.params.id);
    const files = (req.files ?? []) as Express.Multer.File[];
    if (files.length === 0) return res.status(400).json({ error: "Choose one or more JPEG, PNG, or WebP images." });
    const property = await Property.findOne({ _id: id, owner: req.userId, status: { $in: ["draft", "rejected"] } }).select("+images.storageKey");
    if (!property) return res.status(404).json({ error: "Editable listing not found." });
    if (property.images.length + files.length > MAX_IMAGES_PER_LISTING)
      return res.status(400).json({ error: `A listing can have at most ${MAX_IMAGES_PER_LISTING} images.` });
    const detected = files.map((file) => detectSupportedImage(file.buffer));
    if (detected.some((image) => image === null))
      return res.status(400).json({ error: "Unsupported or invalid image data. Use JPEG, PNG, or WebP files." });
    const storage = getImageStorage();
    const storedKeys: string[] = [];
    try {
      const highestOrder = property.images.reduce((current, image) => Math.max(current, image.order), -1);
      for (const [index, file] of files.entries()) {
        const type = detected[index]!;
        const storageKey = await storage.put(file.buffer, type.mimeType);
        storedKeys.push(storageKey);
        const imageId = new mongoose.Types.ObjectId();
        const isFirstImage = property.images.length === 0 && index === 0;
        property.images.push({
          _id: imageId,
          url: imageContentPath(id, imageId.toString()),
          alt: `Property image ${property.images.length + 1}`,
          order: highestOrder + index + 1,
          isPrimary: isFirstImage,
          storageKey,
          mimeType: type.mimeType,
          size: file.size,
        });
      }
      if (property.images.length > 0 && !property.images.some((image) => image.isPrimary))
        property.images[0]!.isPrimary = true;
      property.status = "draft";
      await property.save();
    } catch (error) {
      await Promise.allSettled(storedKeys.map((key) => storage.delete(key)));
      throw error;
    }
    return res.status(201).json({ property: propertyView(property) });
  }),
);
app.patch(
  "/api/properties/:id/images/order",
  authenticate,
  requireAdvertiser,
  requireVerified,
  requireOwnedDraft,
  handler(async (req, res) => {
    const id = objectId.parse(req.params.id);
    const data = z.object({ imageIds: z.array(objectId).min(1).max(MAX_IMAGES_PER_LISTING), primaryImageId: objectId }).strict().parse(req.body);
    const property = await Property.findOne({ _id: id, owner: req.userId, status: { $in: ["draft", "rejected"] } }).select("+images.storageKey");
    if (!property) return res.status(404).json({ error: "Editable listing not found." });
    const currentIds = property.images.map((image) => image._id.toString());
    if (new Set(data.imageIds).size !== data.imageIds.length || currentIds.length !== data.imageIds.length || currentIds.some((imageId) => !data.imageIds.includes(imageId)) || !data.imageIds.includes(data.primaryImageId))
      return res.status(400).json({ error: "Image order must include each listing image exactly once and select one as the cover." });
    const byId = new Map(property.images.map((image) => [image._id.toString(), image]));
    property.images.splice(0, property.images.length, ...data.imageIds.map((imageId, order) => {
      const image = byId.get(imageId)!;
      image.order = order;
      image.isPrimary = imageId === data.primaryImageId;
      return image;
    }));
    property.status = "draft";
    await property.save();
    return res.json({ property: propertyView(property) });
  }),
);
app.delete(
  "/api/properties/:id/images/:imageId",
  authenticate,
  requireAdvertiser,
  requireVerified,
  requireOwnedDraft,
  handler(async (req, res) => {
    const id = objectId.parse(req.params.id);
    const imageId = objectId.parse(req.params.imageId);
    const property = await Property.findOne({ _id: id, owner: req.userId, status: { $in: ["draft", "rejected"] } }).select("+images.storageKey");
    if (!property) return res.status(404).json({ error: "Editable listing not found." });
    const removed = property.images.id(imageId);
    if (!removed) return res.status(404).json({ error: "Listing image not found." });
    const storageKey = removed.storageKey;
    property.images.pull(imageId);
    if (!property.images.some((image) => image.isPrimary) && property.images.length > 0) {
      property.images[0]!.isPrimary = true;
    }
    property.images.forEach((image, order) => { image.order = order; });
    property.status = "draft";
    await property.save();
    if (storageKey) await getImageStorage().delete(storageKey);
    return res.json({ property: propertyView(property) });
  }),
);
app.get(
  "/api/properties/:id/images/:imageId/content",
  optionalAuthenticate,
  handler(async (req, res) => {
    const id = objectId.parse(req.params.id);
    const imageId = objectId.parse(req.params.imageId);
    const property = await Property.findById(id).select("+images.storageKey");
    const image = property?.images.id(imageId);
    if (!property || !image) return res.status(404).json({ error: "Image not found." });
    if (property.status !== "published") {
      const auth = req as AuthRequest;
      if (auth.role !== "admin" && (auth.userId !== property.owner.toString() || !advertiserRole(auth.role)))
        return res.status(404).json({ error: "Image not found." });
    }
    if (!image.storageKey || !image.mimeType) return res.status(404).json({ error: "Image not found." });
    let bytes: Buffer;
    try { bytes = await getImageStorage().get(image.storageKey); }
    catch (error) {
      if (error instanceof Error && "code" in error && error.code === "ENOENT") return res.status(404).json({ error: "Image not found." });
      throw error;
    }
    res.set("X-Content-Type-Options", "nosniff").set("Cache-Control", property.status === "published" ? "public, max-age=86400" : "private, no-store");
    return res.type(image.mimeType).send(bytes);
  }),
);
app.patch(
  "/api/properties/:id/archive",
  authenticate,
  requireAdvertiser,
  requireVerified,
  handler(async (req, res) => {
    const id = objectId.parse(req.params.id);
    const property = await Property.findOne({ _id: id, owner: req.userId, status: { $in: ["draft", "rejected"] } }).select("+images.storageKey");
    if (!property) return res.status(404).json({ error: "Only your draft or rejected listings can be archived." });
    const keys = property.images.map((image) => image.storageKey).filter((key): key is string => Boolean(key));
    property.status = "archived";
    property.images.splice(0, property.images.length);
    await property.save();
    const cleanup = await Promise.allSettled(keys.map((key) => getImageStorage().delete(key)));
    if (cleanup.some((result) => result.status === "rejected")) console.error("Archived listing image cleanup failed.");
    return res.json({ property: propertyView(property) });
  }),
);
app.patch(
  "/api/properties/:id/submit",
  authenticate,
  handler(async (req, res) => {
    if (!advertiserRole(req.role)) return res.status(403).json({ error: "Advertiser access is required." });
    const account = await User.findById(req.userId).select("verifiedAt");
    if (!account?.verifiedAt)
      return res.status(403).json({ error: "Verify your email before submitting a property for publication." });
    const id = objectId.parse(req.params.id);
    const property = await Property.findOneAndUpdate(
      { _id: id, owner: req.userId, status: { $in: ["draft", "rejected"] } },
      { status: "pending_review" },
      { returnDocument: "after" },
    );
    return property
      ? res.json({ property: propertyView(property) })
      : res.status(404).json({ error: "Draft property not found." });
  }),
);

const inquirySchema = z.object({
  name: z.string().trim().min(2).max(100),
  email: z.string().email().max(254),
  phone: z
    .string()
    .trim()
    .regex(/^\+?[0-9 ()-]{7,20}$/),
  message: z.string().trim().max(2000).optional(),
  consent: z.literal(true),
});
app.post(
  "/api/inquiries",
  handler(async (req, res) => {
    const data = inquirySchema.parse(req.body);
    const propertyId = objectId.parse(req.body.propertyId);
    const property = await Property.findOne({
      _id: propertyId,
      status: "published",
    }).select("_id");
    if (!property)
      return res.status(404).json({ error: "Property not found." });
    const inquiry = await Inquiry.create({ ...data, property: property._id });
    return res
      .status(201)
      .json({ inquiry: { id: inquiry.id, createdAt: inquiry.createdAt } });
  }),
);
app.get(
  "/api/inquiries/mine",
  authenticate,
  handler(async (req, res) => {
    const owned = await Property.find({ owner: req.userId }).select("_id");
    const inquiries = await Inquiry.find({
      property: { $in: owned.map((item) => item._id) },
    })
      .populate("property", "title city locality")
      .sort({ createdAt: -1 })
      .lean();
    return res.json({ items: inquiries });
  }),
);
app.patch(
  "/api/inquiries/:id",
  authenticate,
  handler(async (req, res) => {
    const id = objectId.parse(req.params.id);
    const status = z
      .enum(["new", "contacted", "closed"])
      .parse(req.body.status);
    const owned = await Property.find({ owner: req.userId }).select("_id");
    const inquiry = await Inquiry.findOneAndUpdate(
      { _id: id, property: { $in: owned.map((item) => item._id) } },
      { status },
      { returnDocument: "after" },
    );
    return inquiry
      ? res.json({ inquiry })
      : res.status(404).json({ error: "Inquiry not found." });
  }),
);
app.get(
  "/api/favorites",
  authenticate,
  handler(async (req, res) => {
    const items = await Favorite.find({ user: req.userId })
      .populate({ path: "property", match: { status: "published" } })
      .lean();
    return res.json({ items: items.filter((item) => item.property) });
  }),
);
app.put(
  "/api/favorites/:propertyId",
  authenticate,
  handler(async (req, res) => {
    const propertyId = objectId.parse(req.params.propertyId);
    if (!(await Property.exists({ _id: propertyId, status: "published" })))
      return res.status(404).json({ error: "Property not found." });
    await Favorite.updateOne(
      { user: req.userId, property: propertyId },
      { $setOnInsert: { user: req.userId, property: propertyId } },
      { upsert: true },
    );
    return res.status(204).end();
  }),
);
app.delete(
  "/api/favorites/:propertyId",
  authenticate,
  handler(async (req, res) => {
    const propertyId = objectId.parse(req.params.propertyId);
    await Favorite.deleteOne({ user: req.userId, property: propertyId });
    return res.status(204).end();
  }),
);

app.use((error: unknown, _req: Request, res: Response, _next: NextFunction) => {
  if (
    error &&
    typeof error === "object" &&
    "type" in error &&
    error.type === "entity.parse.failed"
  )
    return res.status(400).json({ error: "Malformed JSON request body." });
  if (
    error &&
    typeof error === "object" &&
    "type" in error &&
    error.type === "entity.too.large"
  )
    return res.status(413).json({ error: "Request body is too large." });
  if (error instanceof z.ZodError)
    return res.status(400).json({
      error: "Request validation failed.",
      details: error.issues.map((issue) => ({
        path: issue.path.join("."),
        message: issue.message,
      })),
    });
  if (
    error &&
    typeof error === "object" &&
    "code" in error &&
    error.code === 11000
  )
    return res.status(409).json({ error: "That record already exists." });
  console.error(
    "API request failed:",
    error instanceof Error ? error.name : "Unknown error",
  );
  return res
    .status(500)
    .json({ error: "An unexpected server error occurred." });
});

export default app;
