import { useEffect, useState } from "react";
import { Link } from "react-router-dom";
import { Heart, MessageCircle } from "lucide-react";
import { useAuth } from "./auth/AuthContext";

const API = (import.meta.env.VITE_API_URL ?? "http://localhost:4000/api").replace(/\/$/, "");
type Property = { _id: string; title: string; city: string; locality: string; price: number; images?: { url: string; isPrimary?: boolean }[] };
type Favorite = { _id: string; property: Property };
type Inquiry = { _id: string; name: string; email: string; phone: string; message?: string; status: "new" | "contacted" | "closed"; createdAt: string; property: { _id: string; title: string; city: string; locality: string } };

function imageUrl(url: string) { return /^https?:\/\//i.test(url) ? url : `${new URL(API).origin}${url}`; }
async function getItems<T>(path: string, token: string): Promise<T[]> {
  const response = await fetch(`${API}${path}`, { headers: { Authorization: `Bearer ${token}` } });
  const body = await response.json().catch(() => null);
  if (!response.ok) throw new Error(body?.error ?? "EstateNest could not load this page.");
  return body.items ?? [];
}

export function FavoritesPage() {
  const { session } = useAuth(); const [items, setItems] = useState<Favorite[]>([]); const [loading, setLoading] = useState(true); const [error, setError] = useState("");
  useEffect(() => { let active = true; void getItems<Favorite>("/favorites", session?.accessToken ?? "").then(value => { if (active) setItems(value); }).catch(cause => { if (active) setError(cause instanceof Error ? cause.message : "We could not load your saved homes."); }).finally(() => { if (active) setLoading(false); }); return () => { active = false; }; }, [session?.accessToken]);
  async function remove(id: string) { const response = await fetch(`${API}/favorites/${encodeURIComponent(id)}`, { method: "DELETE", headers: { Authorization: `Bearer ${session?.accessToken ?? ""}` } }); if (response.ok) setItems(current => current.filter(item => item.property._id !== id)); else setError("We could not remove that saved home."); }
  return <main className="results-page buyer-page"><span className="section-kicker">YOUR SAVED PLACES</span><h1>Favorites</h1>{error && <p role="alert" className="form-error">{error}</p>}{loading ? <p role="status">Loading your saved homes…</p> : items.length ? <div className="property-grid">{items.map(item => <article className="property-card" key={item._id}><Link to={`/property/${item.property._id}`}><div className="property-image" style={item.property.images?.[0]?.url ? { backgroundImage: `url("${imageUrl(item.property.images[0].url)}")` } : {}}/><div className="property-info"><strong>{item.property.title}</strong><small>{item.property.locality}, {item.property.city}</small><b>₹{new Intl.NumberFormat("en-IN").format(item.property.price)}</b></div></Link><button className="text-link" onClick={() => void remove(item.property._id)}><Heart size={15}/> Remove favorite</button></article>)}</div> : <section className="search-empty"><Heart size={26}/><h2>No saved homes yet.</h2><p>Save a published property and it will appear here.</p><Link className="text-link" to="/search">Explore homes</Link></section>}</main>;
}

export function AdvertiserInquiriesPage() {
  const { session } = useAuth(); const [items, setItems] = useState<Inquiry[]>([]); const [loading, setLoading] = useState(true); const [error, setError] = useState("");
  const token = session?.accessToken ?? "";
  useEffect(() => { let active = true; void getItems<Inquiry>("/inquiries/mine", token).then(value => { if (active) setItems(value); }).catch(cause => { if (active) setError(cause instanceof Error ? cause.message : "We could not load inquiries."); }).finally(() => { if (active) setLoading(false); }); return () => { active = false; }; }, [token]);
  async function update(id: string, status: Inquiry["status"]) { setError(""); const response = await fetch(`${API}/inquiries/${encodeURIComponent(id)}`, { method: "PATCH", headers: { Authorization: `Bearer ${token}`, "Content-Type": "application/json" }, body: JSON.stringify({ status }) }); const body = await response.json().catch(() => null); if (!response.ok) { setError(body?.error ?? "We could not update this inquiry."); return; } setItems(current => current.map(item => item._id === id ? { ...item, status } : item)); }
  return <main className="results-page buyer-page"><span className="section-kicker">ADVERTISER WORKSPACE</span><h1>Property inquiries</h1><p>Messages for properties you manage.</p>{error && <p role="alert" className="form-error">{error}</p>}{loading ? <p role="status">Loading inquiries…</p> : items.length ? <div className="inquiry-list">{items.map(item => <article key={item._id}><div><Link to={`/property/${item.property._id}`}><strong>{item.property.title}</strong></Link><small>{item.property.locality}, {item.property.city} · {new Date(item.createdAt).toLocaleDateString()}</small></div><h2>{item.name}</h2><p><a href={`mailto:${encodeURIComponent(item.email)}`}>{item.email}</a> · <a href={`tel:${encodeURIComponent(item.phone)}`}>{item.phone}</a></p>{item.message && <p>{item.message}</p>}<label>Status <select value={item.status} onChange={event => void update(item._id, event.target.value as Inquiry["status"])}><option value="new">New</option><option value="contacted">Contacted</option><option value="closed">Closed</option></select></label></article>)}</div> : <section className="search-empty"><MessageCircle size={26}/><h2>No inquiries yet.</h2><p>Inquiries for your published properties will show up here.</p><Link className="text-link" to="/advertiser">Back to listings</Link></section>}</main>;
}
