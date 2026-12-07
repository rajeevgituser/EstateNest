import mongoose, { Schema, type InferSchemaType } from "mongoose";

const advertiserProfileSchema = new Schema(
  {
    displayName: { type: String, trim: true, minlength: 2, maxlength: 120 },
    advertiserType: { type: String, enum: ["individual", "agent", "builder", "agency"] },
    contactNumber: { type: String, trim: true, maxlength: 20 },
    businessDescription: { type: String, trim: true, maxlength: 1500 },
    businessAddress: { type: String, trim: true, maxlength: 300 },
  },
  { _id: false },
);

const userSchema = new Schema(
  {
    name: { type: String, required: true, trim: true, maxlength: 100 },
    email: {
      type: String,
      required: true,
      unique: true,
      lowercase: true,
      trim: true,
    },
    passwordHash: { type: String, required: true, select: false },
    tokenVersion: { type: Number, required: true, default: 0, min: 0 },
    role: {
      type: String,
      enum: ["user", "advertiser", "admin"],
      default: "user",
    },
    advertiserProfile: { type: advertiserProfileSchema, default: undefined },
    verifiedAt: { type: Date },
    verificationTokenHash: { type: String, select: false },
    verificationExpiresAt: { type: Date, select: false },
    verificationLastSentAt: { type: Date, select: false },
    passwordResetTokenHash: { type: String, select: false },
    passwordResetExpiresAt: { type: Date, select: false },
  },
  { timestamps: true },
);
userSchema.index({ verificationTokenHash: 1 }, { unique: true, sparse: true });
userSchema.index({ passwordResetTokenHash: 1 }, { unique: true, sparse: true });

const propertySchema = new Schema(
  {
    owner: {
      type: Schema.Types.ObjectId,
      ref: "User",
      required: true,
      index: true,
    },
    title: { type: String, required: true, trim: true, maxlength: 160 },
    description: { type: String, required: true, maxlength: 5000 },
    transactionType: {
      type: String,
      enum: ["buy", "rent", "lease"],
      required: true,
    },
    propertyType: { type: String, required: true, trim: true, maxlength: 60 },
    city: { type: String, required: true, trim: true, index: true },
    locality: { type: String, required: true, trim: true, index: true },
    pinCode: { type: String, trim: true },
    price: { type: Number, required: true, min: 0 },
    area: { type: Number, required: true, min: 1 },
    areaUnit: { type: String, enum: ["sqft", "sqm"], default: "sqft" },
    bedrooms: { type: Number, min: 0 },
    bathrooms: { type: Number, min: 0 },
    furnishing: {
      type: String,
      enum: ["unfurnished", "semi-furnished", "furnished"],
    },
    amenities: [{ type: String, trim: true, maxlength: 60 }],
    possessionStatus: { type: String, enum: ["ready_to_move", "under_construction"] },
    images: [
      {
        url: { type: String, required: true },
        alt: { type: String, maxlength: 160 },
        order: { type: Number, default: 0 },
        isPrimary: { type: Boolean, default: false },
        storageKey: { type: String, select: false },
        mimeType: { type: String, enum: ["image/jpeg", "image/png", "image/webp"] },
        size: { type: Number, min: 1, max: 8 * 1024 * 1024 },
      },
    ],
    status: {
      type: String,
      enum: [
        "draft",
        "pending_review",
        "published",
        "rejected",
        "suspended",
        "archived",
      ],
      default: "draft",
      index: true,
    },
    moderationHistory: [
      {
        reviewer: { type: Schema.Types.ObjectId, ref: "User", required: true },
        action: { type: String, enum: ["approved", "rejected", "archived"], required: true },
        reason: { type: String, trim: true, maxlength: 1000 },
        reviewedAt: { type: Date, required: true },
      },
    ],
    featured: { type: Boolean, default: false },
  },
  { timestamps: true },
);
propertySchema.index({
  status: 1,
  transactionType: 1,
  city: 1,
  price: 1,
  createdAt: -1,
});
propertySchema.index({
  title: "text",
  description: "text",
  locality: "text",
  city: "text",
});

const inquirySchema = new Schema(
  {
    property: {
      type: Schema.Types.ObjectId,
      ref: "Property",
      required: true,
      index: true,
    },
    visitor: { type: Schema.Types.ObjectId, ref: "User" },
    name: { type: String, required: true, trim: true, maxlength: 100 },
    email: { type: String, required: true, lowercase: true, trim: true },
    phone: { type: String, required: true, trim: true, maxlength: 20 },
    message: { type: String, trim: true, maxlength: 2000 },
    consent: {
      type: Boolean,
      required: true,
      validate: (value: boolean) => value === true,
    },
    status: {
      type: String,
      enum: ["new", "contacted", "closed"],
      default: "new",
    },
  },
  { timestamps: true },
);

const favoriteSchema = new Schema(
  {
    user: { type: Schema.Types.ObjectId, ref: "User", required: true },
    property: { type: Schema.Types.ObjectId, ref: "Property", required: true },
  },
  { timestamps: true },
);
favoriteSchema.index({ user: 1, property: 1 }, { unique: true });

const authSessionSchema = new Schema(
  {
    user: { type: Schema.Types.ObjectId, ref: "User", required: true, index: true },
    refreshTokenHash: { type: String, required: true, unique: true, select: false },
    rotatedTokenHashes: {
      type: [{ hash: { type: String, required: true }, rotatedAt: { type: Date, required: true } }],
      default: [],
      select: false,
    },
    csrfTokenHash: { type: String, required: true, select: false },
    expiresAt: { type: Date, required: true, index: { expires: 0 } },
    revokedAt: { type: Date, default: null, index: true },
  },
  { timestamps: true },
);
authSessionSchema.index({ user: 1, revokedAt: 1 });
authSessionSchema.index({ "rotatedTokenHashes.hash": 1 });

export const User = mongoose.model("User", userSchema);
export const Property = mongoose.model("Property", propertySchema);
export const Inquiry = mongoose.model("Inquiry", inquirySchema);
export const Favorite = mongoose.model("Favorite", favoriteSchema);
export const AuthSession = mongoose.model("AuthSession", authSessionSchema);
export type PropertyRecord = InferSchemaType<typeof propertySchema>;
