import { useEffect, useState, type ChangeEvent, type FormEvent, type ReactNode } from "react";
import { Link, Navigate, useNavigate, useParams } from "react-router-dom";
import { ArrowDown, ArrowLeft, ArrowRight, ArrowUp, Eye, FilePlus2, ImagePlus, Pencil, Send, Trash2 } from "lucide-react";
import { useAuth } from "../auth/AuthContext";
import {
  archiveListing, createListing, enableAdvertiser, getAdvertiserProfile, getMyListing, getMyListings,
  getPrivateListingImage, ListingApiError, listingSchema, removeListingImage, saveAdvertiserProfile,
  submitListing, updateListing, updateListingImageOrder, uploadListingImages,
  type AdvertiserProfile, type ListingInput, type ManagedListing,
} from "./advertiserApi";

function AdvertiserRequired({ children }: { children: ReactNode }) {
  const { session, ready } = useAuth();
  if (!ready) return <main className="simple-page"><p role="status">Restoring your EstateNest session…</p></main>;
  if (!session) return <Navigate to="/login" replace />;
  if (session.user.role !== "advertiser" && session.user.role !== "admin") return <Navigate to="/advertiser/onboarding" replace />;
  return <>{children}</>;
}

export function AdvertiserOnboardingPage() {
  const { session, acceptSession, ready } = useAuth();
  const navigate = useNavigate();
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState("");
  if (!ready) return <main className="simple-page"><p role="status">Restoring your EstateNest session…</p></main>;
  if (!session) return <Navigate to="/login" replace state={{ from: { pathname: "/advertiser/onboarding" } }} />;
  if (session.user.role === "advertiser" || session.user.role === "admin") return <Navigate to="/advertiser" replace />;
  async function startOnboarding() {
    if (!session) return;
    setBusy(true); setError("");
    try {
      const result = await enableAdvertiser(session.accessToken);
      acceptSession({ user: result.user, accessToken: result.accessToken });
      navigate("/advertiser", { replace: true });
    } catch (reason) { setError(reason instanceof Error ? reason.message : "We couldn't enable advertiser access."); }
    finally { setBusy(false); }
  }
  return <><main className="simple-page advertiser-onboarding"><span className="section-kicker">FOR OWNERS & AGENTS</span><h1>Share a place worth calling home.</h1><p>Enable advertiser tools to save property drafts, preview them privately, and submit finished listings for EstateNest review.</p>
    {session.user.emailVerified ? <><ul><li>Create and edit your own unpublished drafts.</li><li>Submit drafts for review when you are ready.</li><li>Listings become public only after approval.</li></ul>{error && <p role="alert" className="advertiser-error">{error}</p>}<button className="search-button" disabled={busy} onClick={() => void startOnboarding()}>{busy ? "Setting up…" : "Enable advertiser access"} <ArrowRight size={16}/></button></> : <div className="advertiser-notice"><p>Verify your email before enabling listing submission.</p><Link className="search-button" to={`/verify-email?email=${encodeURIComponent(session.user.email)}`}>Open verification instructions <ArrowRight size={16}/></Link></div>}
    <Link className="advertiser-back" to="/account"><ArrowLeft size={14}/> Back to account</Link></main><AdvertiserFooter/></>;
}

export function AdvertiserDashboardPage() { return <AdvertiserRequired><AdvertiserDashboard/></AdvertiserRequired>; }
function AdvertiserDashboard() {
  const { session, clearSession } = useAuth();
  const [items, setItems] = useState<ManagedListing[]>([]);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState("");
  const [success, setSuccess] = useState("");
  const [actionId, setActionId] = useState("");
  const accessToken = session?.accessToken ?? "";
  useEffect(() => {
    let active = true;
    getMyListings(accessToken).then((result) => { if (active) setItems(result.items); }).catch((reason: unknown) => {
      if (reason instanceof ListingApiError && reason.status === 401) clearSession();
      else if (active) setError(reason instanceof Error ? reason.message : "We couldn't load your listings.");
    }).finally(() => { if (active) setLoading(false); });
    return () => { active = false; };
  }, [accessToken, clearSession]);
  async function submitForReview(id: string) {
    setActionId(id); setError(""); setSuccess("");
    try { const result = await submitListing(accessToken, id); setItems((current) => current.map((item) => item._id === id ? result.property : item)); setSuccess("Your listing was sent for review."); }
    catch (reason) { setError(reason instanceof Error ? reason.message : "This listing could not be submitted."); }
    finally { setActionId(""); }
  }
  async function archive(id: string) {
    if (!window.confirm("Archive this draft and remove its uploaded images?")) return;
    setActionId(id); setError(""); setSuccess("");
    try { const result = await archiveListing(accessToken, id); setItems((current) => current.map((item) => item._id === id ? result.property : item)); setSuccess("The listing was archived."); }
    catch (reason) { setError(reason instanceof Error ? reason.message : "This listing could not be archived."); }
    finally { setActionId(""); }
  }
  return <><main className="advertiser-page"><div className="advertiser-heading"><div><span className="section-kicker">YOUR LISTINGS</span><h1>Advertiser dashboard</h1><p>Draft privately, then send a finished property for EstateNest review.</p></div><Link className="search-button" to="/advertiser/listings/new"><FilePlus2 size={16}/> New listing</Link></div>
    {error && <p className="advertiser-error" role="alert">{error}</p>}{success && <p className="advertiser-success" role="status">{success}</p>}
    <p className="profile-link-row"><Link to="/advertiser/profile">Edit advertiser profile <ArrowRight size={14}/></Link></p>
    {loading ? <p role="status" className="advertiser-state">Loading your listings…</p> : items.length === 0 ? <section className="advertiser-empty"><FilePlus2 size={26}/><h2>Your listings will appear here.</h2><p>Create a draft to get started. It stays private until it is reviewed and approved.</p><Link className="search-button" to="/advertiser/listings/new">Create your first draft <ArrowRight size={15}/></Link></section> : <div className="managed-listings">{items.map((item) => { const lastDecision = item.moderationHistory?.at(-1); return <article className="managed-listing" key={item._id}><PrivateListingCover accessToken={accessToken} item={item}/><div className="managed-listing-copy"><span className={`listing-status status-${item.status}`}>{statusLabel(item.status)}</span><h2>{item.title}</h2><p>{item.locality}, {item.city} · ₹{new Intl.NumberFormat("en-IN").format(item.price)}</p>{item.status === "rejected" && lastDecision?.action === "rejected" && <div className="moderation-feedback"><strong>Changes requested</strong><p>{lastDecision.reason}</p><span>Edit the listing, then submit it for review again.</span></div>}</div><div className="managed-listing-actions"><Link to={`/advertiser/listings/${item._id}/preview`}><Eye size={15}/> Preview</Link>{(item.status === "draft" || item.status === "rejected") && <><Link to={`/advertiser/listings/${item._id}/edit`}><Pencil size={15}/>{item.status === "rejected" ? "Edit & resubmit" : "Edit draft"}</Link><button disabled={actionId === item._id} onClick={() => void submitForReview(item._id)}><Send size={15}/>{actionId === item._id ? "Submitting…" : "Submit for review"}</button><button disabled={actionId === item._id} onClick={() => void archive(item._id)}><Trash2 size={15}/> Archive</button></>}</div></article>; })}</div>}
    <p className="review-note">Submitting a listing sends it to review; it does not publish it automatically.</p></main><AdvertiserFooter/></>;
}

function statusLabel(status: ManagedListing["status"]) {
  return ({ draft: "Draft", pending_review: "In review", published: "Published", rejected: "Changes requested", suspended: "Paused", archived: "Archived" })[status];
}

export function AdvertiserProfilePage() { return <AdvertiserRequired><AdvertiserProfileForm/></AdvertiserRequired>; }
function AdvertiserProfileForm() {
  const { session } = useAuth();
  const [profile, setProfile] = useState<AdvertiserProfile>({ displayName: "", advertiserType: "individual", contactNumber: "" });
  const [loading, setLoading] = useState(true); const [saving, setSaving] = useState(false); const [error, setError] = useState(""); const [saved, setSaved] = useState(false);
  useEffect(() => {
    let active = true; if (!session) return;
    getAdvertiserProfile(session.accessToken).then(({ profile: result }) => { if (active && result) setProfile(result); }).catch((reason: unknown) => { if (active) setError(reason instanceof Error ? reason.message : "We couldn't load your profile."); }).finally(() => { if (active) setLoading(false); });
    return () => { active = false; };
  }, [session]);
  function change<K extends keyof AdvertiserProfile>(key: K, value: AdvertiserProfile[K]) { setProfile((current) => ({ ...current, [key]: value })); setSaved(false); }
  async function save(event: FormEvent<HTMLFormElement>) {
    event.preventDefault(); if (!session) return;
    setSaving(true); setError(""); setSaved(false);
    try {
      const submitted = { ...profile, displayName: profile.displayName.trim(), contactNumber: profile.contactNumber.trim(), businessDescription: profile.businessDescription?.trim() || undefined, businessAddress: profile.businessAddress?.trim() || undefined };
      const result = await saveAdvertiserProfile(session.accessToken, submitted);
      setProfile(result.profile); setSaved(true);
    } catch (reason) { setError(reason instanceof Error ? reason.message : "We couldn't save your profile."); }
    finally { setSaving(false); }
  }
  if (loading) return <main className="advertiser-page"><p role="status">Loading advertiser profile…</p></main>;
  return <><main className="advertiser-page"><Link className="advertiser-back" to="/advertiser"><ArrowLeft size={14}/> Dashboard</Link><div className="advertiser-heading"><div><span className="section-kicker">PUBLIC & PRIVATE DETAILS</span><h1>Advertiser profile</h1><p>Display name, type, and description may appear on published listings. Your contact number and address stay private.</p></div></div>{error && <p className="advertiser-error" role="alert">{error}</p>}{saved && <p className="advertiser-success" role="status">Your advertiser profile was saved.</p>}
    <form className="listing-form profile-form" onSubmit={(event) => void save(event)}><label>Public display name<input required minLength={2} maxLength={120} value={profile.displayName} onChange={(event) => change("displayName", event.target.value)}/></label><label>Advertiser type<select value={profile.advertiserType} onChange={(event) => change("advertiserType", event.target.value as AdvertiserProfile["advertiserType"])}><option value="individual">Individual</option><option value="agent">Agent</option><option value="builder">Builder</option><option value="agency">Agency</option></select></label><label>Contact number <span className="field-hint">Private; used for account management</span><input required type="tel" pattern="\+?[0-9 ()-]{7,20}" maxLength={20} value={profile.contactNumber} onChange={(event) => change("contactNumber", event.target.value)}/></label><label>Business description <span className="field-hint">Public on published listing details</span><textarea rows={4} maxLength={1500} value={profile.businessDescription ?? ""} onChange={(event) => change("businessDescription", event.target.value)}/></label><label>Business address <span className="field-hint">Private</span><textarea rows={3} maxLength={300} value={profile.businessAddress ?? ""} onChange={(event) => change("businessAddress", event.target.value)}/></label><button className="search-button" disabled={saving}>{saving ? "Saving profile…" : "Save advertiser profile"} <ArrowRight size={15}/></button></form>
  </main><AdvertiserFooter/></>;
}

const blankListing: ListingInput = { title: "", description: "", transactionType: "buy", propertyType: "Apartment", city: "", locality: "", price: 0, area: 0, areaUnit: "sqft", amenities: [] };
export function ListingEditorPage({ edit = false }: { edit?: boolean }) { return <AdvertiserRequired><ListingEditor edit={edit}/></AdvertiserRequired>; }
function ListingEditor({ edit }: { edit: boolean }) {
  const { id = "" } = useParams(); const { session } = useAuth(); const navigate = useNavigate();
  const [values, setValues] = useState<ListingInput>(blankListing); const [loading, setLoading] = useState(edit); const [busy, setBusy] = useState(false); const [error, setError] = useState("");
  useEffect(() => {
    if (!edit || !session) return;
    getMyListing(session.accessToken, id).then(({ property }) => {
      if (property.status !== "draft" && property.status !== "rejected") { setError("Only drafts or listings with requested changes can be edited."); return; }
      setValues({ title: property.title, description: property.description, transactionType: property.transactionType, propertyType: property.propertyType, city: property.city, locality: property.locality, pinCode: property.pinCode, price: property.price, area: property.area, areaUnit: property.areaUnit, bedrooms: property.bedrooms, bathrooms: property.bathrooms, furnishing: property.furnishing, amenities: property.amenities, possessionStatus: property.possessionStatus });
    }).catch((reason: unknown) => setError(reason instanceof Error ? reason.message : "We couldn't load this draft.")).finally(() => setLoading(false));
  }, [edit, id, session]);
  function setField<K extends keyof ListingInput>(key: K, value: ListingInput[K]) { setValues((current) => ({ ...current, [key]: value })); }
  async function save(event: FormEvent<HTMLFormElement>) {
    event.preventDefault(); if (!session) return;
    setError("");
    const payload: ListingInput = { ...values, title: values.title.trim(), description: values.description.trim(), city: values.city.trim(), locality: values.locality.trim(), propertyType: values.propertyType.trim(), ...(values.pinCode ? { pinCode: values.pinCode.trim() } : {}) };
    const checked = listingSchema.pick({ title: true, description: true, transactionType: true, propertyType: true, city: true, locality: true, price: true, area: true, areaUnit: true, bedrooms: true, bathrooms: true, furnishing: true, amenities: true, possessionStatus: true }).safeParse({ ...payload, _id: "validation", status: "draft" });
    if (!checked.success) { setError("Check the required fields and numeric values, then try again."); return; }
    setBusy(true);
    try { const result = edit ? await updateListing(session.accessToken, id, payload) : await createListing(session.accessToken, payload); navigate(`/advertiser/listings/${result.property._id}/preview`, { replace: true }); }
    catch (reason) { const details = reason instanceof ListingApiError && reason.status === 400 ? "Please check the listing fields; the server rejected one or more values." : ""; setError(reason instanceof Error ? `${reason.message}${details ? ` ${details}` : ""}` : "We couldn't save this draft."); }
    finally { setBusy(false); }
  }
  if (loading) return <main className="advertiser-page"><p role="status">Loading your draft…</p></main>;
  if (edit && error && !values.title) return <main className="advertiser-page"><p role="alert" className="advertiser-error">{error}</p><Link to="/advertiser">Back to dashboard</Link></main>;
  return <><main className="advertiser-page"><Link className="advertiser-back" to="/advertiser"><ArrowLeft size={14}/> Dashboard</Link><div className="advertiser-heading editor-heading"><div><span className="section-kicker">PRIVATE DRAFT</span><h1>{edit ? "Edit your draft" : "Create a property draft"}</h1><p>Save the draft first, then add photos. It remains private until approved.</p></div></div>{error && <p role="alert" className="advertiser-error">{error}</p>}
    <form className="listing-form" onSubmit={(event) => void save(event)}>
      <label>Listing title<input required minLength={8} maxLength={160} value={values.title} onChange={(event) => setField("title", event.target.value)} placeholder="A welcoming home near the park"/></label>
      <label>Property description<textarea required minLength={30} maxLength={5000} rows={5} value={values.description} onChange={(event) => setField("description", event.target.value)} placeholder="Describe the home and what makes it special."/></label>
      <div className="listing-form-grid"><label>Listing type<select value={values.transactionType} onChange={(event) => setField("transactionType", event.target.value as ListingInput["transactionType"])}><option value="buy">For sale</option><option value="rent">For rent</option><option value="lease">For lease</option></select></label><label>Property category<input required minLength={2} maxLength={60} value={values.propertyType} onChange={(event) => setField("propertyType", event.target.value)} placeholder="Apartment"/></label>
      <label>City<input required minLength={2} maxLength={100} value={values.city} onChange={(event) => setField("city", event.target.value)}/></label><label>Neighbourhood<input required minLength={2} maxLength={100} value={values.locality} onChange={(event) => setField("locality", event.target.value)}/></label>
      <label>Price (₹)<input required type="number" min="1" max="1000000000000" step="1" value={values.price || ""} onChange={(event) => setField("price", Number(event.target.value))}/></label><label>Area<input required type="number" min="1" max="10000000" step="0.1" value={values.area || ""} onChange={(event) => setField("area", Number(event.target.value))}/></label>
      <label>Area unit<select value={values.areaUnit ?? "sqft"} onChange={(event) => setField("areaUnit", event.target.value as "sqft" | "sqm")}><option value="sqft">Square feet</option><option value="sqm">Square metres</option></select></label><label>PIN code <span className="field-hint">Optional</span><input inputMode="numeric" pattern="[0-9]{6}" maxLength={6} value={values.pinCode ?? ""} onChange={(event) => setField("pinCode", event.target.value || undefined)}/></label>
      <label>Bedrooms <span className="field-hint">Optional</span><input type="number" min="0" max="20" step="1" value={values.bedrooms ?? ""} onChange={(event) => setField("bedrooms", event.target.value ? Number(event.target.value) : undefined)}/></label><label>Bathrooms <span className="field-hint">Optional</span><input type="number" min="0" max="20" step="1" value={values.bathrooms ?? ""} onChange={(event) => setField("bathrooms", event.target.value ? Number(event.target.value) : undefined)}/></label>
      <label>Furnishing <span className="field-hint">Optional</span><select value={values.furnishing ?? ""} onChange={(event) => setField("furnishing", event.target.value ? event.target.value as NonNullable<ListingInput["furnishing"]> : undefined)}><option value="">Not specified</option><option value="unfurnished">Unfurnished</option><option value="semi-furnished">Semi-furnished</option><option value="furnished">Furnished</option></select></label><label>Possession status <span className="field-hint">Optional</span><select value={values.possessionStatus ?? ""} onChange={(event) => setField("possessionStatus", event.target.value ? event.target.value as NonNullable<ListingInput["possessionStatus"]> : undefined)}><option value="">Not specified</option><option value="ready_to_move">Ready to move</option><option value="under_construction">Under construction</option></select></label><label>Amenities <span className="field-hint">Optional, comma separated</span><input value={values.amenities?.join(", ") ?? ""} onChange={(event) => setField("amenities", event.target.value.split(",").map((value) => value.trim()).filter(Boolean).slice(0, 30))}/></label></div>
      <div className="listing-form-actions"><button className="search-button" disabled={busy}>{busy ? "Saving draft…" : "Save draft and preview"} <ArrowRight size={15}/></button><Link to="/advertiser">Return to dashboard</Link></div>
    </form>
    {edit && <ListingImageManager accessToken={session?.accessToken ?? ""} propertyId={id}/>}
  </main><AdvertiserFooter/></>;
}

function ListingImageManager({ accessToken, propertyId }: { accessToken: string; propertyId: string }) {
  const [images, setImages] = useState<NonNullable<ManagedListing["images"]>>([]);
  const [progress, setProgress] = useState<number | null>(null); const [busy, setBusy] = useState(false); const [error, setError] = useState(""); const [success, setSuccess] = useState("");
  useEffect(() => { let active = true; getMyListing(accessToken, propertyId).then(({ property }) => { if (active) setImages(property.images ?? []); }).catch((reason: unknown) => { if (active) setError(reason instanceof Error ? reason.message : "We couldn't load images."); }); return () => { active = false; }; }, [accessToken, propertyId]);
  async function upload(event: ChangeEvent<HTMLInputElement>) {
    const files = Array.from(event.target.files ?? []); event.target.value = ""; if (!files.length) return;
    const accepted = new Set(["image/jpeg", "image/png", "image/webp"]);
    if (files.length > 8 || images.length + files.length > 20) { setError("Choose up to 8 images at a time and no more than 20 per listing."); return; }
    if (files.some((file) => !accepted.has(file.type) || file.size > 8 * 1024 * 1024)) { setError("Select JPEG, PNG, or WebP images no larger than 8 MiB each."); return; }
    setBusy(true); setError(""); setSuccess(""); setProgress(0);
    try { const result = await uploadListingImages(accessToken, propertyId, files, setProgress); setImages(result.property.images ?? []); setSuccess("Images uploaded and saved to this draft."); }
    catch (reason) { setError(reason instanceof Error ? reason.message : "We couldn't upload those images."); }
    finally { setBusy(false); setProgress(null); }
  }
  async function setArrangement(next: typeof images) {
    const primary = next.find((image) => image.isPrimary) ?? next[0]; if (!primary) return;
    setBusy(true); setError(""); setSuccess("");
    try { const result = await updateListingImageOrder(accessToken, propertyId, next.map((image) => image._id), primary._id); setImages(result.property.images ?? []); setSuccess("Image order saved."); }
    catch (reason) { setError(reason instanceof Error ? reason.message : "We couldn't update image order."); }
    finally { setBusy(false); }
  }
  async function remove(imageId: string) {
    setBusy(true); setError(""); setSuccess("");
    try { const result = await removeListingImage(accessToken, propertyId, imageId); setImages(result.property.images ?? []); setSuccess("Image removed from the draft."); }
    catch (reason) { setError(reason instanceof Error ? reason.message : "We couldn't remove this image."); }
    finally { setBusy(false); }
  }
  function move(imageId: string, delta: number) {
    const sorted = [...images].sort((a, b) => a.order - b.order); const from = sorted.findIndex((image) => image._id === imageId); const to = from + delta;
    if (to < 0 || to >= sorted.length) return;
    [sorted[from], sorted[to]] = [sorted[to]!, sorted[from]!];
    void setArrangement(sorted.map((image, order) => ({ ...image, order })));
  }
  function makePrimary(imageId: string) { void setArrangement(images.map((image) => ({ ...image, isPrimary: image._id === imageId }))); }
  return <section className="image-manager"><div className="image-manager-heading"><div><span className="section-kicker">PROPERTY PHOTOS</span><h2>Images</h2><p>JPEG, PNG, or WebP · up to 8 MiB each · 20 per listing</p></div><label className={`image-upload-button ${busy ? "disabled" : ""}`}><ImagePlus size={16}/> Choose images<input type="file" accept="image/jpeg,image/png,image/webp" multiple disabled={busy || images.length >= 20} onChange={(event) => void upload(event)}/></label></div>
    {progress !== null && <div className="upload-progress" role="status"><span>Uploading images… {progress}%</span><progress max="100" value={progress}/></div>}{error && <p className="advertiser-error" role="alert">{error}</p>}{success && <p className="advertiser-success" role="status">{success}</p>}
    {images.length ? <PrivateImageGallery accessToken={accessToken} propertyId={propertyId} images={images} editable busy={busy} onMove={move} onPrimary={makePrimary} onRemove={(imageId) => void remove(imageId)}/> : <div className="image-empty"><ImagePlus size={22}/><span>No photos uploaded. Choose images to add them to this draft.</span></div>}
  </section>;
}

function usePrivateImageSources(accessToken: string, propertyId: string, images: NonNullable<ManagedListing["images"]>) {
  const [sources, setSources] = useState<Record<string, string>>({});
  const signature = images.map((image) => image._id).join("|");
  useEffect(() => {
    let active = true; const urls: string[] = [];
    void Promise.all(images.map(async (image) => {
      try { const blob = await getPrivateListingImage(accessToken, propertyId, image._id); const url = URL.createObjectURL(blob); urls.push(url); return [image._id, url] as const; }
      catch { return [image._id, ""] as const; }
    })).then((entries) => { if (active) setSources(Object.fromEntries(entries)); });
    return () => { active = false; urls.forEach((url) => URL.revokeObjectURL(url)); };
  // IDs capture the image set while URL changes are managed by revoking old object URLs.
  // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [accessToken, propertyId, signature]);
  return sources;
}

function PrivateImageGallery({ accessToken, item, propertyId, images: suppliedImages, editable = false, busy = false, onMove, onPrimary, onRemove }: {
  accessToken: string; item?: ManagedListing; propertyId?: string; images?: NonNullable<ManagedListing["images"]>;
  editable?: boolean; busy?: boolean; onMove?: (id: string, delta: number) => void; onPrimary?: (id: string) => void; onRemove?: (id: string) => void;
}) {
  const images = suppliedImages ?? item?.images ?? []; const listingId = propertyId ?? item?._id ?? "";
  const ordered = [...images].sort((a, b) => a.order - b.order); const sources = usePrivateImageSources(accessToken, listingId, ordered);
  if (!ordered.length) return editable ? null : <div className="preview-no-images">No property photos have been added yet.</div>;
  return <div className={editable ? "image-manager-grid" : "preview-image-gallery"}>{ordered.map((image, index) => <figure className={image.isPrimary ? "managed-image primary-image" : "managed-image"} key={image._id}>{sources[image._id] ? <img src={sources[image._id]} alt={image.alt ?? `Property image ${index + 1}`}/> : <div className="image-loading" role="status">Loading image…</div>}{image.isPrimary && <figcaption className="cover-badge">Cover image</figcaption>}{editable && <div className="managed-image-actions"><button type="button" aria-label={`Move image ${index + 1} up`} disabled={busy || index === 0} onClick={() => onMove?.(image._id, -1)}><ArrowUp size={14}/></button><button type="button" aria-label={`Move image ${index + 1} down`} disabled={busy || index === ordered.length - 1} onClick={() => onMove?.(image._id, 1)}><ArrowDown size={14}/></button><button type="button" disabled={busy || image.isPrimary} onClick={() => onPrimary?.(image._id)}>{image.isPrimary ? "Cover" : "Make cover"}</button><button type="button" aria-label={`Remove image ${index + 1}`} disabled={busy} onClick={() => onRemove?.(image._id)}><Trash2 size={14}/></button></div>}</figure>)}</div>;
}

function PrivateListingCover({ accessToken, item }: { accessToken: string; item: ManagedListing }) {
  const [source, setSource] = useState("");
  const cover = item.images?.find((image) => image.isPrimary) ?? item.images?.[0];
  const coverImageId = cover?._id;
  useEffect(() => {
    if (!coverImageId) return;
    let active = true; let objectUrl = "";
    void getPrivateListingImage(accessToken, item._id, coverImageId).then((blob) => { objectUrl = URL.createObjectURL(blob); if (active) setSource(objectUrl); else URL.revokeObjectURL(objectUrl); }).catch(() => setSource(""));
    return () => { active = false; if (objectUrl) URL.revokeObjectURL(objectUrl); };
  }, [accessToken, item._id, coverImageId]);
  return <div className="managed-cover">{coverImageId && source ? <img src={source} alt=""/> : <ImagePlus size={18}/>}</div>;
}

export function ListingPreviewPage() { return <AdvertiserRequired><ListingPreview/></AdvertiserRequired>; }
function ListingPreview() {
  const { id = "" } = useParams(); const { session } = useAuth();
  const [item, setItem] = useState<ManagedListing | null>(null); const [loading, setLoading] = useState(true); const [error, setError] = useState("");
  useEffect(() => { let active = true; if (!session) return; getMyListing(session.accessToken, id).then(({ property }) => { if (active) setItem(property); }).catch((reason: unknown) => { if (active) setError(reason instanceof Error ? reason.message : "We couldn't load this preview."); }).finally(() => { if (active) setLoading(false); }); return () => { active = false; }; }, [id, session]);
  if (loading) return <main className="advertiser-page"><p role="status">Loading saved listing…</p></main>;
  if (error || !item) return <main className="advertiser-page"><p role="alert" className="advertiser-error">{error || "Listing not found."}</p><Link to="/advertiser">Back to dashboard</Link></main>;
  return <><main className="advertiser-page preview-page"><Link className="advertiser-back" to="/advertiser"><ArrowLeft size={14}/> Dashboard</Link><div className="preview-banner"><span className={`listing-status status-${item.status}`}>Private preview · {statusLabel(item.status)}</span><p>This preview is visible only to you. Public listing pages show approved listings only.</p></div><article className="listing-preview"><span className="section-kicker">{item.transactionType.toUpperCase()} · {item.propertyType}</span><h1>{item.title}</h1><p className="preview-location">{item.locality}, {item.city}{item.pinCode ? ` · ${item.pinCode}` : ""}</p><strong className="preview-price">₹{new Intl.NumberFormat("en-IN").format(item.price)}</strong><div className="preview-facts"><span>{new Intl.NumberFormat("en-IN").format(item.area)} {item.areaUnit ?? "sqft"}</span>{item.bedrooms !== undefined && <span>{item.bedrooms} bedrooms</span>}{item.bathrooms !== undefined && <span>{item.bathrooms} bathrooms</span>}{item.furnishing && <span>{item.furnishing}</span>}{item.possessionStatus && <span>{item.possessionStatus === "ready_to_move" ? "Ready to move" : "Under construction"}</span>}</div><PrivateImageGallery accessToken={session?.accessToken ?? ""} item={item}/><h2>About this property</h2><p className="preview-description">{item.description}</p>{Boolean(item.amenities?.length) && <><h2>Amenities</h2><p>{item.amenities?.join(" · ")}</p></>}</article>{item.status === "draft" && <Link className="search-button" to={`/advertiser/listings/${item._id}/edit`}><Pencil size={15}/> Edit draft</Link>}</main><AdvertiserFooter/></>;
}

function AdvertiserFooter() { return <footer className="footer advertiser-footer"><div className="footer-bottom"><span>EstateNest · Your listing workspace</span><Link to="/search">Explore published homes</Link></div></footer>; }
