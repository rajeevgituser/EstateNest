import "dotenv/config";
import { createHash, randomBytes, randomUUID } from "node:crypto";
import bcrypt from "bcryptjs";
import jwt from "jsonwebtoken";
import mongoose from "mongoose";
import request from "supertest";
import { access, rm } from "node:fs/promises";
import { resolve } from "node:path";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { AuthSession, Favorite, Inquiry, Property, User } from "../src/models.js";
import { setEmailTestSink } from "../src/email.js";

// Keep the integration flow under the production limiter semantics while
// avoiding a test-suite-wide loopback-IP bucket across many independent cases.
process.env.AUTH_RATE_LIMIT = "100";
const testDatabase = process.env.MONGODB_TEST_DB_NAME;
const testUri = process.env.MONGODB_TEST_URI;
const runId = randomUUID();
const testStoragePath = resolve(".playwright", `integration-images-${runId}`);
process.env.PROPERTY_IMAGE_STORAGE_DIR = testStoragePath;
process.env.PROPERTY_IMAGE_STORAGE_PROVIDER = "local";
const { default: app } = await import("../src/app.js");
const city = `AuditCity-${runId}`;
const email = `audit-${runId}@example.invalid`;
const password = ` Audit-${randomUUID()}-password `;
const propertyIds: mongoose.Types.ObjectId[] = [];
const userIds: mongoose.Types.ObjectId[] = [];
const inquiryIds: mongoose.Types.ObjectId[] = [];
let userId = "";
let token = "";
let secondUserToken = "";
const emailMessages: { to: string; text: string }[] = [];
function tokenFromLastEmail() {
  const match = emailMessages.at(-1)?.text.match(/[?&]token=([^\s]+)/);
  if (!match) throw new Error("The test email sink did not receive a token link.");
  return decodeURIComponent(match[1]);
}

describe("MongoDB-backed API integration", () => {
  beforeAll(async () => {
    if (!testUri)
      throw new Error("Set MONGODB_TEST_URI to a dedicated test MongoDB URI.");
    if (!testDatabase || !/_test$/i.test(testDatabase))
      throw new Error(
        "Set MONGODB_TEST_DB_NAME to a database name ending in _test.",
      );
    await mongoose.connect(testUri, {
      dbName: testDatabase,
      serverSelectionTimeoutMS: 7000,
    });
    setEmailTestSink(async (message) => { emailMessages.push({ to: message.to, text: message.text }); });
  }, 10000);

  afterAll(async () => {
    if (mongoose.connection.readyState === 1) {
      if (inquiryIds.length)
        await Inquiry.deleteMany({ _id: { $in: inquiryIds } });
      if (userIds.length || propertyIds.length) {
        await Favorite.deleteMany({
          user: { $in: userIds },
          property: { $in: propertyIds },
        });
      }
      if (propertyIds.length)
        await Property.deleteMany({ _id: { $in: propertyIds } });
      if (userIds.length) await User.deleteMany({ _id: { $in: userIds } });
      if (userIds.length) await AuthSession.deleteMany({ user: { $in: userIds } });
      await mongoose.disconnect();
    }
    setEmailTestSink(undefined);
    await rm(testStoragePath, { recursive: true, force: true });
  });

  it("persists auth, search, favorites, inquiries, ownership, and publication rules", async () => {
    const registration = await request(app)
      .post("/api/auth/register")
      .send({ name: "Audit User", email: ` ${email.toUpperCase()} `, password });
    expect(registration.status).toBe(201);
    expect(registration.body.verificationRequired).toBe(true);
    expect(registration.body.emailDelivery).toBe("sent");
    userId = registration.body.user.id;
    userIds.push(new mongoose.Types.ObjectId(userId));

    const storedUser = await User.findById(userId).select("+passwordHash");
    expect(storedUser?.passwordHash).not.toBe(password);
    expect(storedUser?.passwordHash).toMatch(/^\$2[aby]\$/);
    expect(await bcrypt.compare(password, storedUser!.passwordHash)).toBe(true);
    expect(storedUser?.verifiedAt).toBeUndefined();
    const pendingLogin = await request(app).post("/api/auth/login").send({ email: ` ${email.toUpperCase()} `, password });
    expect(pendingLogin.status).toBe(401);
    expect(pendingLogin.body.error).toBe("Email or password is incorrect.");
    expect(pendingLogin.headers["set-cookie"]).toBeUndefined();
    const verificationToken = tokenFromLastEmail();
    expect((await request(app).post("/api/auth/verify-email").send({ token: verificationToken })).status).toBe(200);
    expect((await request(app).post("/api/auth/verify-email").send({ token: verificationToken })).status).toBe(400);

    const duplicate = await request(app)
      .post("/api/auth/register")
      .send({ name: "Audit User", email: ` ${email.toUpperCase()} `, password });
    expect(duplicate.status).toBe(409);

    const login = await request(app)
      .post("/api/auth/login")
      .send({ email, password });
    expect(login.status).toBe(200);
    expect(login.body.accessToken).toEqual(expect.any(String));
    token = login.body.accessToken;
    expect(
      (
        await request(app)
          .post("/api/auth/login")
          .send({ email, password: "wrong-password" })
      ).status,
    ).toBe(401);

    const expiredToken = jwt.sign({ role: "user" }, process.env.JWT_SECRET!, {
      subject: userId,
      expiresIn: -1,
    });
    expect(
      (
        await request(app)
          .get("/api/favorites")
          .set("Authorization", `Bearer ${expiredToken}`)
      ).status,
    ).toBe(401);
    const wrongAlgorithmToken = jwt.sign(
      { role: "user" },
      process.env.JWT_SECRET!,
      { subject: userId, expiresIn: "1m", algorithm: "HS512" },
    );
    expect(
      (
        await request(app)
          .get("/api/favorites")
          .set("Authorization", `Bearer ${wrongAlgorithmToken}`)
      ).status,
    ).toBe(401);

    const secondEmail = `audit-second-${runId}@example.invalid`;
    const secondPassword = `Second-${randomUUID()}-password`;
    const secondRegistration = await request(app)
      .post("/api/auth/register")
      .send({
        name: "Second Audit User",
        email: secondEmail,
        password: secondPassword,
      });
    expect(secondRegistration.status).toBe(201);
    userIds.push(new mongoose.Types.ObjectId(secondRegistration.body.user.id));
    const secondToken = tokenFromLastEmail();
    expect((await request(app).post("/api/auth/verify-email").send({ token: secondToken })).status).toBe(200);
    const secondLogin = await request(app).post("/api/auth/login").send({ email: secondEmail, password: secondPassword });
    expect(secondLogin.status).toBe(200);
    secondUserToken = secondLogin.body.accessToken;

    const seed = await Property.create([
      {
        owner: userId,
        title: `Audit apartment low ${runId}`,
        description: "Integration test listing for the low price range.",
        transactionType: "buy",
        propertyType: "Apartment",
        city,
        locality: "AuditWest",
        pinCode: "560001",
        price: 5_000_000,
        area: 850,
        bedrooms: 2,
        furnishing: "furnished",
        amenities: ["garden"],
        status: "published",
      },
      {
        owner: userId,
        title: `Audit apartment high ${runId}`,
        description: "Integration test listing for the high price range.",
        transactionType: "buy",
        propertyType: "Apartment",
        city,
        locality: "AuditEast",
        price: 10_000_000,
        area: 1200,
        bedrooms: 3,
        amenities: ["lift"],
        status: "published",
      },
      {
        owner: userId,
        title: `Audit rental ${runId}`,
        description: "Integration test rental listing.",
        transactionType: "rent",
        propertyType: "Apartment",
        city,
        locality: "AuditWest",
        price: 40_000,
        area: 850,
        bedrooms: 2,
        status: "published",
      },
      {
        owner: userId,
        title: `Audit draft ${runId}`,
        description:
          "This unpublished integration listing must remain private.",
        transactionType: "buy",
        propertyType: "Apartment",
        city,
        locality: "AuditWest",
        price: 100,
        area: 600,
        status: "draft",
      },
    ]);
    propertyIds.push(...seed.map((property) => property._id));

    const defaultSearch = await request(app).get(
      `/api/properties?city=${encodeURIComponent(city)}`,
    );
    expect(defaultSearch.status).toBe(200);
    expect(defaultSearch.body.total).toBe(3);
    expect(
      defaultSearch.body.items.every((item) => item.status === "published"),
    ).toBe(true);

    const propertyIndexes = await Property.collection.indexes();
    expect(
      propertyIndexes.some(
        (index) =>
          index.key.status === 1 &&
          index.key.transactionType === 1 &&
          index.key.city === 1 &&
          index.key.price === 1,
      ),
    ).toBe(true);
    const favoriteIndexes = await Favorite.collection.indexes();
    expect(
      favoriteIndexes.some(
        (index) =>
          index.unique === true &&
          index.key.user === 1 &&
          index.key.property === 1,
      ),
    ).toBe(true);

    const buy = await request(app).get(
      `/api/properties?city=${encodeURIComponent(city)}&type=buy&category=Apartment`,
    );
    expect(buy.body.total).toBe(2);

    const priceRange = await request(app).get(
      `/api/properties?city=${encodeURIComponent(city)}&minPrice=4000000&maxPrice=6000000`,
    );
    expect(priceRange.body.total).toBe(1);
    expect(priceRange.body.items[0].price).toBe(5_000_000);

    const pinCode = await request(app).get(
      `/api/properties?city=${encodeURIComponent(city)}&pinCode=560001`,
    );
    expect(pinCode.body.total).toBe(1);
    const furnishing = await request(app).get(
      `/api/properties?city=${encodeURIComponent(city)}&furnishing=furnished`,
    );
    expect(furnishing.body.total).toBe(1);
    const amenity = await request(app).get(
      `/api/properties?city=${encodeURIComponent(city)}&amenities=garden`,
    );
    expect(amenity.body.total).toBe(1);

    const locality = await request(app).get(
      `/api/properties?city=${encodeURIComponent(city)}&locality=AuditWest`,
    );
    expect(locality.body.total).toBe(2);

    const sorted = await request(app).get(
      `/api/properties?city=${encodeURIComponent(city)}&sort=price_asc`,
    );
    expect(
      sorted.body.items.map((item: { price: number }) => item.price),
    ).toEqual([40_000, 5_000_000, 10_000_000]);

    const firstPage = await request(app).get(
      `/api/properties?city=${encodeURIComponent(city)}&sort=price_asc&page=1&limit=1`,
    );
    const secondPage = await request(app).get(
      `/api/properties?city=${encodeURIComponent(city)}&sort=price_asc&page=2&limit=1`,
    );
    expect(firstPage.body.total).toBe(3);
    expect(firstPage.body.items).toHaveLength(1);
    expect(secondPage.body.items).toHaveLength(1);
    expect(firstPage.body.items[0]._id).not.toBe(secondPage.body.items[0]._id);

    expect((await request(app).get("/api/properties?limit=51")).status).toBe(
      400,
    );
    expect((await request(app).get("/api/properties?pinCode=abc")).status).toBe(
      400,
    );
    expect(
      (
        await request(app).get(
          `/api/properties?city=${encodeURIComponent(city)}&minPrice=9&maxPrice=1`,
        )
      ).status,
    ).toBe(400);
    expect(
      (
        await request(app).get(
          `/api/properties?city=${encodeURIComponent(city)}-missing`,
        )
      ).body.total,
    ).toBe(0);

    const unpublished = await request(app).get(
      `/api/properties/${seed[3]._id.toString()}`,
    );
    expect(unpublished.status).toBe(404);

    const favorite = await request(app)
      .put(`/api/favorites/${seed[0]._id.toString()}`)
      .set("Authorization", `Bearer ${token}`);
    expect(favorite.status).toBe(204);
    const favorites = await request(app)
      .get("/api/favorites")
      .set("Authorization", `Bearer ${token}`);
    expect(favorites.body.items).toHaveLength(1);
    const otherUserFavorites = await request(app)
      .get("/api/favorites")
      .set("Authorization", `Bearer ${secondUserToken}`);
    expect(otherUserFavorites.body.items).toHaveLength(0);

    const rejectedInquiry = await request(app)
      .post("/api/inquiries")
      .send({
        propertyId: seed[0]._id.toString(),
        name: "Audit Visitor",
        email: `visitor-${runId}@example.invalid`,
        phone: "+91 9876543210",
        consent: false,
      });
    expect(rejectedInquiry.status).toBe(400);

    const inquiryResponse = await request(app)
      .post("/api/inquiries")
      .send({
        propertyId: seed[0]._id.toString(),
        name: "Audit Visitor",
        email: `visitor-${runId}@example.invalid`,
        phone: "+91 9876543210",
        message: "Please share more details.",
        consent: true,
      });
    expect(inquiryResponse.status).toBe(201);
    const savedInquiry = await Inquiry.findById(
      inquiryResponse.body.inquiry.id,
    );
    expect(savedInquiry?.status).toBe("new");
    inquiryIds.push(savedInquiry!._id);

    const ownerLeads = await request(app)
      .get("/api/inquiries/mine")
      .set("Authorization", `Bearer ${token}`);
    expect(ownerLeads.body.items).toHaveLength(1);

    const ownerUpdate = await request(app)
      .patch(`/api/inquiries/${savedInquiry!._id.toString()}`)
      .set("Authorization", `Bearer ${token}`)
      .send({ status: "contacted" });
    expect(ownerUpdate.status).toBe(200);
    expect((await Inquiry.findById(savedInquiry!._id))?.status).toBe(
      "contacted",
    );

    const otherOwnerUpdate = await request(app)
      .patch(`/api/inquiries/${savedInquiry!._id.toString()}`)
      .set("Authorization", `Bearer ${secondUserToken}`)
      .send({ status: "closed" });
    expect(otherOwnerUpdate.status).toBe(404);

    const currentAccount = await request(app)
      .get("/api/auth/me")
      .set("Authorization", `Bearer ${token}`);
    expect(currentAccount.status).toBe(200);
    expect(currentAccount.body.user.email).toBe(email);

    const logout = await request(app)
      .post("/api/auth/logout")
      .set("Authorization", `Bearer ${token}`);
    expect(logout.status).toBe(204);

    const revokedAccount = await request(app)
      .get("/api/auth/me")
      .set("Authorization", `Bearer ${token}`);
    expect(revokedAccount.status).toBe(401);

    const renewedLogin = await request(app)
      .post("/api/auth/login")
      .send({ email, password });
    expect(renewedLogin.status).toBe(200);
    const renewedAccount = await request(app)
      .get("/api/auth/me")
      .set("Authorization", `Bearer ${renewedLogin.body.accessToken}`);
    expect(renewedAccount.status).toBe(200);
  }, 30000);

  it("onboards verified users and enforces owned draft listing management", async () => {
    const firstEmail = `advertiser-${runId}@example.invalid`;
    const firstPassword = `Advertiser-${randomUUID()}-password`;
    const registration = await request(app).post("/api/auth/register").send({ name: "Draft Owner", email: firstEmail, password: firstPassword });
    expect(registration.status).toBe(201);
    const firstId = registration.body.user.id as string;
    userIds.push(new mongoose.Types.ObjectId(firstId));

    const unauthenticated = await request(app).post("/api/advertiser/onboard");
    expect(unauthenticated.status).toBe(401);
    const unverifiedSessionId = new mongoose.Types.ObjectId();
    await AuthSession.create({ _id: unverifiedSessionId, user: firstId, refreshTokenHash: createHash("sha256").update(randomBytes(32)).digest("hex"), csrfTokenHash: "test-csrf-hash", expiresAt: new Date(Date.now() + 60_000) });
    const unverifiedToken = jwt.sign({ role: "user", ver: 0, sid: unverifiedSessionId.toString() }, process.env.JWT_SECRET!, { subject: firstId, expiresIn: "5m", algorithm: "HS256" });
    expect((await request(app).post("/api/advertiser/onboard").set("Authorization", `Bearer ${unverifiedToken}`)).status).toBe(403);
    await AuthSession.deleteOne({ _id: unverifiedSessionId });

    const verifyToken = tokenFromLastEmail();
    expect((await request(app).post("/api/auth/verify-email").send({ token: verifyToken })).status).toBe(200);
    const login = await request(app).post("/api/auth/login").send({ email: firstEmail, password: firstPassword });
    expect(login.status).toBe(200);
    const basicToken = login.body.accessToken as string;
    const propertyInput = { title: "A calm home near the lake", description: "A well-kept home with thoughtful light, practical storage and a quiet neighbourhood nearby.", transactionType: "buy", propertyType: "Apartment", city: `OwnerCity-${runId}`, locality: "Lake district", price: 8_500_000, area: 1100, areaUnit: "sqft", bedrooms: 2, bathrooms: 2, amenities: ["garden"] };
    expect((await request(app).post("/api/properties").set("Authorization", `Bearer ${basicToken}`).send(propertyInput)).status).toBe(403);
    const enabled = await request(app).post("/api/advertiser/onboard").set("Authorization", `Bearer ${basicToken}`);
    expect(enabled.status).toBe(200);
    expect(enabled.body.user.role).toBe("advertiser");
    const advertiserToken = enabled.body.accessToken as string;
    expect((await request(app).get("/api/auth/me").set("Authorization", `Bearer ${advertiserToken}`)).body.user.role).toBe("advertiser");
    expect((await request(app).get("/api/advertiser/listings").set("Authorization", `Bearer ${advertiserToken}`)).body.items).toHaveLength(0);

    const created = await request(app).post("/api/properties").set("Authorization", `Bearer ${advertiserToken}`).send(propertyInput);
    expect(created.status).toBe(201);
    expect(created.body.property.status).toBe("draft");
    expect(created.body.property.owner).toBe(firstId);
    const listingId = created.body.property._id as string;
    propertyIds.push(new mongoose.Types.ObjectId(listingId));
    expect((await request(app).get(`/api/advertiser/listings/${listingId}`).set("Authorization", `Bearer ${advertiserToken}`)).body.property.title).toBe(propertyInput.title);

    const profile = await request(app).put("/api/advertiser/profile").set("Authorization", `Bearer ${advertiserToken}`).send({ displayName: "Lake Homes", advertiserType: "agent", contactNumber: "+91 9876543210", businessDescription: "Local property specialists", businessAddress: "Private office address" });
    expect(profile.status).toBe(200);
    expect((await request(app).get("/api/advertiser/profile").set("Authorization", `Bearer ${advertiserToken}`)).body.profile.businessAddress).toBe("Private office address");
    const png = Buffer.from("iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAIAAACQd1PeAAAADUlEQVR4nGP4z8AAAAMBAQDJ/pLvAAAAAElFTkSuQmCC", "base64");
    const upload = await request(app).post(`/api/properties/${listingId}/images`).set("Authorization", `Bearer ${advertiserToken}`).attach("images", png, { filename: "content-detected.jpg", contentType: "image/jpeg" }).attach("images", png, { filename: "second.png", contentType: "image/png" });
    expect(upload.status).toBe(201);
    expect(upload.body.property.images).toHaveLength(2);
    expect(upload.body.property.images.map((image: { isPrimary: boolean }) => image.isPrimary)).toEqual([true, false]);
    expect(upload.body.property.images[0]).not.toHaveProperty("storageKey");
    const imageIds = upload.body.property.images.map((image: { _id: string }) => image._id);
    expect((await request(app).get(`/api/properties/${listingId}/images/${imageIds[0]}/content`)).status).toBe(404);
    const privateImage = await request(app).get(`/api/properties/${listingId}/images/${imageIds[0]}/content`).set("Authorization", `Bearer ${advertiserToken}`);
    expect(privateImage.status).toBe(200);
    expect(privateImage.headers["content-type"]).toContain("image/png");
    expect(privateImage.body).toEqual(png);
    const ordered = await request(app).patch(`/api/properties/${listingId}/images/order`).set("Authorization", `Bearer ${advertiserToken}`).send({ imageIds: [imageIds[1], imageIds[0]], primaryImageId: imageIds[1] });
    expect(ordered.status).toBe(200);
    expect(ordered.body.property.images.map((image: { isPrimary: boolean }) => image.isPrimary)).toEqual([true, false]);
    const unsupported = await request(app).post(`/api/properties/${listingId}/images`).set("Authorization", `Bearer ${advertiserToken}`).attach("images", Buffer.from("not an image"), { filename: "bad.png", contentType: "image/png" });
    expect(unsupported.status).toBe(400);
    const oversized = await request(app).post(`/api/properties/${listingId}/images`).set("Authorization", `Bearer ${advertiserToken}`).attach("images", Buffer.alloc(8 * 1024 * 1024 + 1), { filename: "large.png", contentType: "image/png" });
    expect(oversized.status).toBe(413);
    const imageRecordBeforeRemoval = await Property.findById(listingId).select("+images.storageKey");
    const removedImageKey = imageRecordBeforeRemoval?.images.find((image) => image._id.toString() === imageIds[1])?.storageKey;
    expect(removedImageKey).toBeTruthy();
    const removed = await request(app).delete(`/api/properties/${listingId}/images/${imageIds[1]}`).set("Authorization", `Bearer ${advertiserToken}`);
    expect(removed.status).toBe(200);
    expect(removed.body.property.images).toHaveLength(1);
    expect(removed.body.property.images[0].isPrimary).toBe(true);
    await expect(access(resolve(testStoragePath, removedImageKey!))).rejects.toMatchObject({ code: "ENOENT" });

    const updated = await request(app).patch(`/api/properties/${listingId}`).set("Authorization", `Bearer ${advertiserToken}`).send({ ...propertyInput, title: "A calm updated home near the lake", price: 9_000_000 });
    expect(updated.status).toBe(200);
    expect(updated.body.property.price).toBe(9_000_000);
    const injected = await request(app).patch(`/api/properties/${listingId}`).set("Authorization", `Bearer ${advertiserToken}`).send({ ...propertyInput, status: "published" });
    expect(injected.status).toBe(400);
    const invalid = await request(app).patch(`/api/properties/${listingId}`).set("Authorization", `Bearer ${advertiserToken}`).send({ ...propertyInput, price: -5 });
    expect(invalid.status).toBe(400);

    const secondEmail = `advertiser-other-${runId}@example.invalid`;
    const secondPassword = `Second-${randomUUID()}-password`;
    const secondRegistration = await request(app).post("/api/auth/register").send({ name: "Other Owner", email: secondEmail, password: secondPassword });
    expect(secondRegistration.status).toBe(201);
    userIds.push(new mongoose.Types.ObjectId(secondRegistration.body.user.id));
    expect((await request(app).post("/api/auth/verify-email").send({ token: tokenFromLastEmail() })).status).toBe(200);
    const secondLogin = await request(app).post("/api/auth/login").send({ email: secondEmail, password: secondPassword });
    const secondEnabled = await request(app).post("/api/advertiser/onboard").set("Authorization", `Bearer ${secondLogin.body.accessToken}`);
    expect(secondEnabled.status).toBe(200);
    const otherToken = secondEnabled.body.accessToken as string;
    expect((await request(app).get(`/api/advertiser/listings/${listingId}`).set("Authorization", `Bearer ${otherToken}`)).status).toBe(404);
    expect((await request(app).patch(`/api/properties/${listingId}`).set("Authorization", `Bearer ${otherToken}`).send(propertyInput)).status).toBe(404);
    expect((await request(app).get(`/api/properties/${listingId}/images/${imageIds[0]}/content`).set("Authorization", `Bearer ${otherToken}`)).status).toBe(404);
    expect((await request(app).patch(`/api/properties/${listingId}/images/order`).set("Authorization", `Bearer ${otherToken}`).send({ imageIds, primaryImageId: imageIds[0] })).status).toBe(404);

    const publicSearch = await request(app).get(`/api/properties?city=${encodeURIComponent(propertyInput.city)}`);
    expect(publicSearch.status).toBe(200);
    expect(publicSearch.body.items).toHaveLength(0);
    expect((await request(app).get(`/api/properties/${listingId}`)).status).toBe(404);
    const archiveDraft = await request(app).post("/api/properties").set("Authorization", `Bearer ${advertiserToken}`).send({ ...propertyInput, title: `Archive cleanup ${runId}` });
    expect(archiveDraft.status).toBe(201);
    const archiveId = archiveDraft.body.property._id as string;
    propertyIds.push(new mongoose.Types.ObjectId(archiveId));
    const archiveUpload = await request(app).post(`/api/properties/${archiveId}/images`).set("Authorization", `Bearer ${advertiserToken}`).attach("images", png, { filename: "archive.png", contentType: "image/png" });
    expect(archiveUpload.status).toBe(201);
    const archiveRecord = await Property.findById(archiveId).select("+images.storageKey");
    const archivedFilePath = resolve(testStoragePath, archiveRecord!.images[0]!.storageKey!);
    const archived = await request(app).patch(`/api/properties/${archiveId}/archive`).set("Authorization", `Bearer ${advertiserToken}`);
    expect(archived.status).toBe(200);
    expect(archived.body.property.status).toBe("archived");
    expect(archived.body.property.images).toHaveLength(0);
    await expect(access(archivedFilePath)).rejects.toMatchObject({ code: "ENOENT" });
    const published = await Property.create({ owner: firstId, title: `Published privacy fixture ${runId}`, description: "Public fixture", transactionType: "buy", propertyType: "Apartment", city: propertyInput.city, locality: propertyInput.locality, price: propertyInput.price, area: propertyInput.area, status: "published" });
    propertyIds.push(published._id);
    const publicDetail = await request(app).get(`/api/properties/${published.id}`);
    expect(publicDetail.status).toBe(200);
    expect(publicDetail.body.property.advertiserProfile).toMatchObject({ displayName: "Lake Homes", advertiserType: "agent", businessDescription: "Local property specialists" });
    expect(publicDetail.body.property.advertiserProfile).not.toHaveProperty("contactNumber");
    expect(publicDetail.body.property.advertiserProfile).not.toHaveProperty("businessAddress");
    expect(publicDetail.body.property).not.toHaveProperty("owner");
    const submitted = await request(app).patch(`/api/properties/${listingId}/submit`).set("Authorization", `Bearer ${advertiserToken}`);
    expect(submitted.status).toBe(200);
    expect(submitted.body.property.status).toBe("pending_review");
    expect((await request(app).patch(`/api/properties/${listingId}`).set("Authorization", `Bearer ${advertiserToken}`).send(propertyInput)).status).toBe(404);
    expect((await request(app).get(`/api/properties/${listingId}`)).status).toBe(404);
  }, 30000);

  it("restricts moderation to admins, records decisions, and preserves safe status transitions", async () => {
    async function account(role: "user" | "advertiser" | "admin", label: string) {
      const user = await User.create({ name: label, email: `${label.toLowerCase()}-${runId}@example.invalid`, passwordHash: await bcrypt.hash(randomUUID(), 4), role, verifiedAt: new Date() });
      userIds.push(user._id);
      const session = await AuthSession.create({ user: user._id, refreshTokenHash: createHash("sha256").update(randomBytes(32)).digest("hex"), csrfTokenHash: createHash("sha256").update(randomUUID()).digest("hex"), expiresAt: new Date(Date.now() + 60_000) });
      const access = jwt.sign({ role, ver: user.tokenVersion, sid: session.id }, process.env.JWT_SECRET!, { subject: user.id, expiresIn: "5m", algorithm: "HS256" });
      return { id: user.id, token: access };
    }
    const admin = await account("admin", "Moderation Admin");
    const owner = await account("advertiser", "Moderation Owner");
    const ordinary = await account("user", "Moderation User");
    const moderationCity = `Moderation-${runId}`;
    const [pendingApproval, pendingRejection, pendingArchive, draft, archived] = await Property.create([
      { owner: owner.id, title: "Pending home awaiting approval", description: "Submitted listing for the approval transition integration check.", transactionType: "buy", propertyType: "Apartment", city: moderationCity, locality: "Approval district", price: 5_000_000, area: 900, status: "pending_review" },
      { owner: owner.id, title: "Pending home awaiting rejection", description: "Submitted listing for the rejection and correction integration check.", transactionType: "buy", propertyType: "Apartment", city: moderationCity, locality: "Rejection district", price: 6_000_000, area: 950, status: "pending_review" },
      { owner: owner.id, title: "Pending home to archive", description: "Submitted listing for archive visibility integration check.", transactionType: "buy", propertyType: "Apartment", city: moderationCity, locality: "Archive district", price: 7_000_000, area: 1000, status: "pending_review" },
      { owner: owner.id, title: "Draft never published", description: "Draft property must not become visible through administrative status shortcuts.", transactionType: "buy", propertyType: "Apartment", city: moderationCity, locality: "Draft district", price: 3_000_000, area: 700, status: "draft" },
      { owner: owner.id, title: "Archived home hidden publicly", description: "Archived property is never part of public search or detail responses.", transactionType: "buy", propertyType: "Apartment", city: moderationCity, locality: "Hidden district", price: 2_000_000, area: 650, status: "archived" },
    ]);
    propertyIds.push(pendingApproval._id, pendingRejection._id, pendingArchive._id, draft._id, archived._id);
    const adminAuth = { Authorization: `Bearer ${admin.token}` };
    const ownerAuth = { Authorization: `Bearer ${owner.token}` };
    const ordinaryAuth = { Authorization: `Bearer ${ordinary.token}` };

    expect((await request(app).get("/api/admin/properties")).status).toBe(401);
    expect((await request(app).get("/api/admin/properties").set(ordinaryAuth)).status).toBe(403);
    expect((await request(app).get("/api/admin/properties").set(ownerAuth)).status).toBe(403);
    expect((await request(app).get("/api/admin/properties?status=unknown").set(adminAuth)).status).toBe(400);
    const queue = await request(app).get("/api/admin/properties?status=pending_review").set(adminAuth);
    expect(queue.status).toBe(200);
    expect(queue.body.items.some((item: { _id: string }) => item._id === pendingApproval.id)).toBe(true);
    expect(queue.body.items.some((item: { _id: string }) => item._id === draft.id)).toBe(false);
    expect((await request(app).get("/api/admin/stats").set(ownerAuth)).status).toBe(403);
    const stats = await request(app).get("/api/admin/stats").set(adminAuth);
    expect(stats.status).toBe(200);
    expect(stats.body.properties.pending_review).toBeGreaterThanOrEqual(2);
    const users = await request(app).get("/api/admin/users?limit=10").set(adminAuth);
    expect(users.status).toBe(200);
    expect(users.body.items.every((item: { passwordHash?: string; passwordResetTokenHash?: string }) => !item.passwordHash && !item.passwordResetTokenHash)).toBe(true);
    expect((await request(app).get(`/api/admin/properties/${pendingApproval.id}`).set(ownerAuth)).status).toBe(403);
    expect((await request(app).post(`/api/admin/properties/${pendingApproval.id}/approve`).set(ownerAuth).send({})).status).toBe(403);
    expect((await request(app).post(`/api/admin/properties/${pendingApproval.id}/approve`).set(ordinaryAuth).send({})).status).toBe(403);
    expect((await request(app).post(`/api/admin/properties/${pendingRejection.id}/reject`).set(adminAuth).send({})).status).toBe(400);

    const approved = await request(app).post(`/api/admin/properties/${pendingApproval.id}/approve`).set(adminAuth).send({});
    expect(approved.status).toBe(200);
    expect(approved.body.property.status).toBe("published");
    const approvedStored = await Property.findById(pendingApproval.id);
    expect(approvedStored?.moderationHistory).toHaveLength(1);
    expect(approvedStored?.moderationHistory[0]?.reviewer.toString()).toBe(admin.id);
    expect(approvedStored?.moderationHistory[0]?.action).toBe("approved");
    expect(approvedStored?.moderationHistory[0]?.reviewedAt).toBeInstanceOf(Date);
    expect((await request(app).get("/api/admin/audit").set(adminAuth)).body.items.some((item: { propertyId: string }) => item.propertyId === pendingApproval.id)).toBe(true);
    expect((await request(app).get(`/api/properties/${pendingApproval.id}`)).status).toBe(200);
    expect((await request(app).get(`/api/properties?city=${encodeURIComponent(moderationCity)}`)).body.items.map((item: { _id: string }) => item._id)).toContain(pendingApproval.id);
    expect((await request(app).post(`/api/admin/properties/${pendingApproval.id}/approve`).set(adminAuth).send({})).status).toBe(409);
    expect((await request(app).post(`/api/admin/properties/${draft.id}/approve`).set(adminAuth).send({})).status).toBe(409);

    const reason = "Please correct the stated floor area before resubmitting.";
    const rejected = await request(app).post(`/api/admin/properties/${pendingRejection.id}/reject`).set(adminAuth).send({ reason });
    expect(rejected.status).toBe(200);
    expect(rejected.body.property.status).toBe("rejected");
    expect(rejected.body.property.moderationHistory.at(-1)).toMatchObject({ action: "rejected", reason });
    expect((await request(app).get(`/api/properties/${pendingRejection.id}`)).status).toBe(404);
    expect((await request(app).post(`/api/admin/properties/${pendingApproval.id}/reject`).set(adminAuth).send({ reason })).status).toBe(409);
    const advertiserLists = await request(app).get("/api/advertiser/listings").set(ownerAuth);
    const ownerRejected = advertiserLists.body.items.find((item: { _id: string }) => item._id === pendingRejection.id);
    expect(ownerRejected.moderationHistory.at(-1)).toMatchObject({ action: "rejected", reason });
    expect((await request(app).get(`/api/admin/properties/${pendingRejection.id}`).set(adminAuth)).body.property.moderationHistory.at(-1).reason).toBe(reason);

    const correction = await request(app).patch(`/api/properties/${pendingRejection.id}`).set(ownerAuth).send({ title: "Corrected home returned for review", description: "Updated listing information addressing the administrator's request for clearer floor area details.", transactionType: "buy", propertyType: "Apartment", city: moderationCity, locality: "Rejection district", price: 6_000_000, area: 990 });
    expect(correction.status).toBe(200);
    expect(correction.body.property.status).toBe("draft");
    const correctedOwnerView = await request(app).get(`/api/advertiser/listings/${pendingRejection.id}`).set(ownerAuth);
    expect(correctedOwnerView.body.property.moderationHistory).toHaveLength(1);
    const resubmitted = await request(app).patch(`/api/properties/${pendingRejection.id}/submit`).set(ownerAuth);
    expect(resubmitted.status).toBe(200);
    expect(resubmitted.body.property.status).toBe("pending_review");
    expect((await request(app).get(`/api/properties/${pendingRejection.id}`)).status).toBe(404);
    const secondDecision = await request(app).post(`/api/admin/properties/${pendingRejection.id}/approve`).set(adminAuth).send({});
    expect(secondDecision.status).toBe(200);
    expect(secondDecision.body.property.moderationHistory).toHaveLength(2);
    expect((await request(app).get(`/api/properties/${pendingRejection.id}`)).status).toBe(200);

    expect((await request(app).post(`/api/admin/properties/${pendingApproval.id}/archive`).set(ownerAuth).send({ reason })).status).toBe(403);
    expect((await request(app).post(`/api/admin/properties/${pendingApproval.id}/archive`).set(adminAuth).send({ reason: "short" })).status).toBe(400);
    const archivedByAdmin = await request(app).post(`/api/admin/properties/${pendingApproval.id}/archive`).set(adminAuth).send({ reason: "The advertiser asked to remove this outdated property listing." });
    expect(archivedByAdmin.status).toBe(200);
    expect(archivedByAdmin.body.property.status).toBe("archived");
    expect(archivedByAdmin.body.property.moderationHistory.at(-1).action).toBe("archived");
    expect((await request(app).get(`/api/properties/${pendingApproval.id}`)).status).toBe(404);

    const archivedResult = await request(app).post(`/api/admin/properties/${pendingArchive.id}/reject`).set(adminAuth).send({ reason });
    expect(archivedResult.status).toBe(200);
    expect((await request(app).patch(`/api/properties/${pendingArchive.id}/archive`).set(ownerAuth)).status).toBe(200);
    expect((await request(app).get(`/api/admin/properties?status=archived`).set(adminAuth)).body.items.some((item: { _id: string }) => item._id === pendingArchive.id || item._id === archived.id)).toBe(true);
    expect((await request(app).get(`/api/properties/${pendingArchive.id}`)).status).toBe(404);
    expect((await request(app).get(`/api/properties/${archived.id}`)).status).toBe(404);
    const publicItems = (await request(app).get(`/api/properties?city=${encodeURIComponent(moderationCity)}`)).body.items as { _id: string }[];
    expect(publicItems.some((item) => item._id === pendingRejection.id)).toBe(true);
    expect(publicItems.some((item) => item._id === pendingArchive.id)).toBe(false);
    expect(publicItems.some((item) => item._id === pendingApproval.id)).toBe(false);
    expect(publicItems.some((item) => item._id === draft.id)).toBe(false);
  }, 30000);

  it("rotates durable sessions, isolates devices, detects replay, and revokes sessions after recovery", async () => {
    const accountEmail = `session-${runId}@example.invalid`;
    const accountPassword = `Session-${randomUUID()}-password`;
    const registration = await request(app).post("/api/auth/register").send({ name: "Session User", email: accountEmail, password: accountPassword });
    expect(registration.status).toBe(201);
    const accountId = registration.body.user.id as string;
    userIds.push(new mongoose.Types.ObjectId(accountId));
    const verifyToken = tokenFromLastEmail();

    const expiredEmail = `expired-verification-${runId}@example.invalid`;
    const expiredRegistration = await request(app).post("/api/auth/register").send({ name: "Expired Verify", email: expiredEmail, password: accountPassword });
    userIds.push(new mongoose.Types.ObjectId(expiredRegistration.body.user.id));
    const expiredVerificationToken = tokenFromLastEmail();
    await User.updateOne({ _id: expiredRegistration.body.user.id }, { $set: { verificationExpiresAt: new Date(Date.now() - 1000) } });
    expect((await request(app).post("/api/auth/verify-email").send({ token: expiredVerificationToken })).status).toBe(400);
    expect((await request(app).post("/api/auth/verify-email").send({ token: verifyToken })).status).toBe(200);

    const pendingAdvertiser = await request(app).post("/api/auth/register").send({ name: "Pending Advertiser", email: `pending-advertiser-${runId}@example.invalid`, password: accountPassword });
    const pendingAdvertiserId = pendingAdvertiser.body.user.id as string;
    userIds.push(new mongoose.Types.ObjectId(pendingAdvertiserId));
    await User.updateOne({ _id: pendingAdvertiserId }, { $set: { role: "advertiser" } });
    const rawFixtureRefresh = randomUUID();
    const pendingSession = await AuthSession.create({ user: pendingAdvertiserId, refreshTokenHash: createHash("sha256").update(rawFixtureRefresh).digest("hex"), csrfTokenHash: createHash("sha256").update(randomUUID()).digest("hex"), expiresAt: new Date(Date.now() + 60_000) });
    const pendingAccess = jwt.sign({ role: "advertiser", ver: 0, sid: pendingSession.id }, process.env.JWT_SECRET!, { subject: pendingAdvertiserId, expiresIn: "1m", algorithm: "HS256" });
    const pendingPublish = await request(app).patch(`/api/properties/${new mongoose.Types.ObjectId().toString()}/submit`).set("Authorization", `Bearer ${pendingAccess}`);
    expect(pendingPublish.status).toBe(403);
    expect(pendingPublish.body.error).toContain("Verify your email");

    const loginA = await request(app).post("/api/auth/login").send({ email: accountEmail, password: accountPassword });
    const loginB = await request(app).post("/api/auth/login").send({ email: accountEmail, password: accountPassword });
    const loginC = await request(app).post("/api/auth/login").send({ email: accountEmail, password: accountPassword });
    expect(loginA.status).toBe(200);
    expect(loginB.status).toBe(200);
    const cookieValue = (response: typeof loginA) => {
      const setCookie = response.headers["set-cookie"] as string[];
      const refresh = setCookie.find((item) => item.startsWith("estatenest_refresh="));
      if (!refresh) throw new Error("Login did not set the refresh cookie.");
      return refresh.split(";")[0];
    };
    const csrfA = loginA.body.csrfToken as string;
    const oldCookie = cookieValue(loginA);
    expect(loginA.headers["set-cookie"].join(";")).toContain("HttpOnly");
    expect(await AuthSession.countDocuments({ user: accountId, revokedAt: null })).toBe(3);
    const refreshSecret = oldCookie.slice("estatenest_refresh=".length);
    const savedRefresh = await AuthSession.findOne({ user: accountId, refreshTokenHash: createHash("sha256").update(refreshSecret).digest("hex") }).select("+refreshTokenHash");
    expect(savedRefresh?.refreshTokenHash).toBe(createHash("sha256").update(refreshSecret).digest("hex"));
    expect(savedRefresh?.refreshTokenHash).not.toBe(refreshSecret);

    const rotated = await request(app).post("/api/auth/refresh").set("Origin", "http://localhost:5173").set("Cookie", oldCookie).set("X-CSRF-Token", csrfA);
    expect(rotated.status).toBe(200);
    const concurrentDuplicate = await request(app).post("/api/auth/refresh").set("Origin", "http://localhost:5173").set("Cookie", oldCookie).set("X-CSRF-Token", csrfA);
    expect(concurrentDuplicate.status).toBe(409);
    const latestCookie = cookieValue(rotated);
    const followupRotation = await request(app).post("/api/auth/refresh").set("Origin", "http://localhost:5173").set("Cookie", latestCookie).set("X-CSRF-Token", csrfA);
    expect(followupRotation.status).toBe(200);

    const logoutA = await request(app).post("/api/auth/logout").set("Authorization", `Bearer ${loginA.body.accessToken}`);
    expect(logoutA.status).toBe(204);
    expect((await request(app).get("/api/auth/me").set("Authorization", `Bearer ${loginA.body.accessToken}`)).status).toBe(401);
    expect((await request(app).get("/api/auth/me").set("Authorization", `Bearer ${loginB.body.accessToken}`)).status).toBe(200);

    const loginCCookie = cookieValue(loginC);
    const csrfC = loginC.body.csrfToken as string;
    const rotatedC = await request(app).post("/api/auth/refresh").set("Origin", "http://localhost:5173").set("Cookie", loginCCookie).set("X-CSRF-Token", csrfC);
    expect(rotatedC.status).toBe(200);
    const oldHash = createHash("sha256").update(loginCCookie.slice("estatenest_refresh=".length)).digest("hex");
    await AuthSession.updateOne({ user: accountId, "rotatedTokenHashes.hash": oldHash }, { $set: { "rotatedTokenHashes.$.rotatedAt": new Date(Date.now() - 30_000) } });
    const reused = await request(app).post("/api/auth/refresh").set("Origin", "http://localhost:5173").set("Cookie", loginCCookie).set("X-CSRF-Token", csrfC);
    expect(reused.status).toBe(401);
    expect((await request(app).get("/api/auth/me").set("Authorization", `Bearer ${loginC.body.accessToken}`)).status).toBe(401);

    const loginBCookie = cookieValue(loginB);
    const loginBHash = createHash("sha256").update(loginBCookie.slice("estatenest_refresh=".length)).digest("hex");
    await AuthSession.updateOne({ user: accountId, refreshTokenHash: loginBHash }, { $set: { expiresAt: new Date(Date.now() - 1000) } });
    const expiredRefresh = await request(app).post("/api/auth/refresh").set("Origin", "http://localhost:5173").set("Cookie", loginBCookie).set("X-CSRF-Token", loginB.body.csrfToken);
    expect(expiredRefresh.status).toBe(401);

    const forgotKnown = await request(app).post("/api/auth/forgot-password").send({ email: accountEmail });
    const forgotUnknown = await request(app).post("/api/auth/forgot-password").send({ email: `absent-${runId}@example.invalid` });
    expect(forgotKnown.status).toBe(202);
    expect(forgotUnknown.status).toBe(202);
    expect(forgotKnown.body.message).toBe(forgotUnknown.body.message);
    const resetToken = tokenFromLastEmail();
    const storedReset = await User.findById(accountId).select("+passwordResetTokenHash");
    expect(storedReset?.passwordResetTokenHash).not.toBe(resetToken);
    expect(storedReset?.passwordResetTokenHash).toHaveLength(64);
    const reset = await request(app).post("/api/auth/reset-password").send({ token: resetToken, password: `Reset-${randomUUID()}-password` });
    expect(reset.status).toBe(200);
    expect((await request(app).get("/api/auth/me").set("Authorization", `Bearer ${loginB.body.accessToken}`)).status).toBe(401);
    expect((await request(app).post("/api/auth/reset-password").send({ token: resetToken, password: `Another-${randomUUID()}-password` })).status).toBe(400);

    const expiredResetToken = randomUUID() + randomUUID();
    await User.updateOne({ _id: accountId }, { $set: { passwordResetTokenHash: createHash("sha256").update(expiredResetToken).digest("hex"), passwordResetExpiresAt: new Date(Date.now() - 1000) } });
    expect((await request(app).post("/api/auth/reset-password").send({ token: expiredResetToken, password: `Reset-${randomUUID()}-password` })).status).toBe(400);
  }, 30000);
});
