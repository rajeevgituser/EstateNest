import { useEffect, useState } from "react";
import { Link, Navigate } from "react-router-dom";
import { Check, Eye, X } from "lucide-react";
import { useAuth } from "../auth/AuthContext";
import { getPrivateListingImage } from "../advertiser/advertiserApi";
import { approveListing, archiveListing, getAdminStats, getModeratedListing, getModerationQueue, rejectListing, type ModeratedListing, type ModerationStatus } from "./adminApi";
import "./admin.css";

const tabs: { status: ModerationStatus; label: string }[] = [
  { status: "pending_review", label: "Pending review" },
  { status: "published", label: "Published" },
  { status: "rejected", label: "Rejected" },
  { status: "archived", label: "Archived" },
];

export function AdminModerationPage() {
  const { session, ready } = useAuth();
  const [status, setStatus] = useState<ModerationStatus>("pending_review");
  const [items, setItems] = useState<ModeratedListing[]>([]);
  const [selectedId, setSelectedId] = useState("");
  const [selected, setSelected] = useState<ModeratedListing | null>(null);
  const [loading, setLoading] = useState(true);
  const [detailLoading, setDetailLoading] = useState(false);
  const [busy, setBusy] = useState(false);
  const [reason, setReason] = useState("");
  const [error, setError] = useState("");
  const [success, setSuccess] = useState("");
  const [stats, setStats] = useState<{ users: number; advertisers: number; properties: Record<string, number> } | null>(null);
  const token = session?.accessToken ?? "";

  useEffect(() => { if (token) void getAdminStats(token).then(setStats).catch(() => setStats(null)); }, [token]);

  useEffect(() => {
    let active = true;
    getModerationQueue(token, status).then(({ items: result }) => {
      if (!active) return;
      setItems(result); setSelectedId(result[0]?._id ?? ""); setDetailLoading(Boolean(result[0]));
    }).catch((cause: unknown) => {
      if (active) setError(cause instanceof Error ? cause.message : "We couldn't load the moderation queue.");
    }).finally(() => { if (active) setLoading(false); });
    return () => { active = false; };
  }, [token, status]);

  useEffect(() => {
    if (!selectedId || !token) return;
    let active = true;
    getModeratedListing(token, selectedId).then(({ property }) => { if (active) setSelected(property); })
      .catch((cause: unknown) => { if (active) setError(cause instanceof Error ? cause.message : "We couldn't load this listing."); })
      .finally(() => { if (active) setDetailLoading(false); });
    return () => { active = false; };
  }, [selectedId, token]);

  if (!ready) return <main className="simple-page"><p role="status">Restoring your EstateNest session…</p></main>;
  if (!session) return <Navigate to="/login" replace state={{ from: { pathname: "/admin/moderation" } }} />;
  if (session.user.role !== "admin") return <Navigate to="/" replace />;

  async function reloadQueue() {
    const result = await getModerationQueue(token, status);
    setItems(result.items); setSelectedId(result.items[0]?._id ?? "");
  }
  async function decide(decision: "approve" | "reject" | "archive") {
    if (!selected) return;
    setBusy(true); setError(""); setSuccess("");
    try {
      if (decision === "approve") await approveListing(token, selected._id);
      else if (decision === "reject") await rejectListing(token, selected._id, reason);
      else await archiveListing(token, selected._id, reason);
      setSuccess(decision === "approve" ? "Listing approved and published." : decision === "reject" ? "Listing rejected. The advertiser can see your reason." : "Listing archived and removed from public search.");
      setReason("");
      await reloadQueue();
    } catch (cause) { setError(cause instanceof Error ? cause.message : "The moderation decision could not be saved."); }
    finally { setBusy(false); }
  }

  return <main className="admin-page">
    <div className="admin-heading"><div><span className="section-kicker">ESTATENEST ADMIN</span><h1>Listing moderation</h1><p>Review submissions before they become visible in public search.</p>{stats && <p className="admin-stats" aria-label="Platform statistics">{stats.users} users · {stats.advertisers} advertisers · {stats.properties.pending_review ?? 0} awaiting review · {stats.properties.published ?? 0} published</p>}</div><div className="admin-links"><Link to="/admin/operations">Users & audit</Link><Link to="/">Back to marketplace</Link></div></div>
    <div className="admin-tabs" role="tablist" aria-label="Listing status">{tabs.map((tab) => <button key={tab.status} role="tab" aria-selected={status === tab.status} className={status === tab.status ? "active" : ""} onClick={() => { setLoading(true); setError(""); setSuccess(""); setSelectedId(""); setStatus(tab.status); }}>{tab.label}</button>)}</div>
    {error && <p className="advertiser-error" role="alert">{error}</p>}{success && <p className="advertiser-success" role="status">{success}</p>}
    <div className="admin-workspace">
      <section className="admin-queue" aria-label={`${tabs.find((tab) => tab.status === status)?.label} listings`}>
        {loading ? <p role="status">Loading submissions…</p> : items.length === 0 ? <div className="admin-empty"><Eye size={22}/><h2>Nothing in this queue.</h2><p>Listings in this status will appear here.</p></div> : items.map((item) => <button key={item._id} className={`admin-queue-item ${selectedId === item._id ? "selected" : ""}`} onClick={() => setSelectedId(item._id)}><span className={`listing-status status-${item.status}`}>{item.status.replace("_", " ")}</span><strong>{item.title}</strong><small>{item.locality}, {item.city}</small><small>Submitted {item.createdAt ? new Date(item.createdAt).toLocaleDateString() : "date unavailable"}</small></button>)}
      </section>
      <section className="admin-review" aria-label="Selected listing review">
        {detailLoading ? <p role="status">Loading listing details…</p> : !selected || selected._id !== selectedId ? <div className="admin-empty"><h2>Select a listing</h2><p>Property details and images will appear here.</p></div> : <>
          <div className="admin-review-heading"><div><span className={`listing-status status-${selected.status}`}>{selected.status.replace("_", " ")}</span><h2>{selected.title}</h2><p>{selected.locality}, {selected.city}{selected.pinCode ? ` · ${selected.pinCode}` : ""}</p></div><strong>₹{new Intl.NumberFormat("en-IN").format(selected.price)}</strong></div>
          <div className="admin-facts"><span>{selected.transactionType} · {selected.propertyType}</span><span>{selected.area} {selected.areaUnit ?? "sqft"}</span>{selected.bedrooms !== undefined && <span>{selected.bedrooms} bedrooms</span>}{selected.bathrooms !== undefined && <span>{selected.bathrooms} bathrooms</span>}{selected.furnishing && <span>{selected.furnishing}</span>}</div>
          <h3>Description</h3><p className="admin-description">{selected.description}</p>{selected.amenities?.length ? <><h3>Amenities</h3><p>{selected.amenities.join(" · ")}</p></> : null}
          <section className="admin-advertiser"><h3>Advertiser public profile</h3>{selected.advertiserProfile?.displayName ? <><strong>{selected.advertiserProfile.displayName}</strong><p>{selected.advertiserProfile.advertiserType ?? "Advertiser"}</p>{selected.advertiserProfile.businessDescription && <p>{selected.advertiserProfile.businessDescription}</p>}</> : <p>No public advertiser profile has been provided.</p>}</section>
          <h3>Property images</h3>{selected.images?.length ? <div className="admin-image-grid">{[...selected.images].sort((a, b) => Number(Boolean(b.isPrimary)) - Number(Boolean(a.isPrimary)) || a.order - b.order).map((image) => <ModerationImage key={image._id} token={token} listingId={selected._id} imageId={image._id} url={image.url} alt={image.alt ?? selected.title} primary={image.isPrimary}/>)}</div> : <p>No images attached.</p>}
          <section className="admin-history"><h3>Previous decisions</h3>{selected.moderationHistory?.length ? [...selected.moderationHistory].reverse().map((entry, index) => <article key={`${entry.reviewedAt}-${index}`}><strong>{entry.action === "approved" ? "Approved" : entry.action === "rejected" ? "Rejected" : "Archived"}</strong><time>{new Date(entry.reviewedAt).toLocaleString()}</time>{entry.reason && <p>{entry.reason}</p>}</article>) : <p>No moderation decisions have been recorded.</p>}</section>
          {status === "pending_review" && selected.status === "pending_review" && <div className="admin-decision"><button className="search-button" disabled={busy} onClick={() => void decide("approve")}><Check size={16}/>{busy ? "Saving…" : "Approve and publish"}</button><label htmlFor="rejection-reason">Reason for rejection <span>Required, at least 10 characters</span></label><textarea id="rejection-reason" minLength={10} maxLength={1000} value={reason} onChange={(event) => setReason(event.target.value)} rows={4}/><button className="reject-button" disabled={busy || reason.trim().length < 10} onClick={() => void decide("reject")}><X size={16}/>{busy ? "Saving…" : "Reject listing"}</button></div>}
          {status === "published" && selected.status === "published" && <div className="admin-decision"><label htmlFor="archive-reason">Reason for archiving <span>Required, at least 10 characters</span></label><textarea id="archive-reason" minLength={10} maxLength={1000} value={reason} onChange={(event) => setReason(event.target.value)} rows={4}/><button className="reject-button" disabled={busy || reason.trim().length < 10} onClick={() => void decide("archive")}><X size={16}/>{busy ? "Saving…" : "Archive listing"}</button></div>}
        </>}
      </section>
    </div>
  </main>;
}

function ModerationImage({ token, listingId, imageId, url, alt, primary }: { token: string; listingId: string; imageId: string; url: string; alt: string; primary?: boolean }) {
  const [source, setSource] = useState("");
  useEffect(() => {
    let active = true; let objectUrl = "";
    void getPrivateListingImage(token, listingId, imageId).then((blob) => { objectUrl = URL.createObjectURL(blob); if (active) setSource(objectUrl); else URL.revokeObjectURL(objectUrl); }).catch(() => {
      if (/^https?:\/\//i.test(url) && active) setSource(url);
    });
    return () => { active = false; if (objectUrl) URL.revokeObjectURL(objectUrl); };
  }, [token, listingId, imageId, url]);
  return <figure>{source ? <img src={source} alt={alt}/> : <div className="admin-image-loading" role="status">Loading image…</div>}{primary && <figcaption>Cover image</figcaption>}</figure>;
}
