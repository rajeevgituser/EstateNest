import { useEffect, useState } from "react";
import { Link, Navigate } from "react-router-dom";
import { useAuth } from "../auth/AuthContext";
import { getAdminAudit, getAdminUsers, type adminAuditSchema, type adminUserSchema } from "./adminApi";
import "./admin.css";
import { z } from "zod";

type UserRow = z.infer<typeof adminUserSchema>;
type AuditRow = z.infer<typeof adminAuditSchema>;

export function AdminOperationsPage() {
  const { session, ready } = useAuth(); const token = session?.accessToken ?? "";
  const [tab, setTab] = useState<"users" | "audit">("users"); const [users, setUsers] = useState<UserRow[]>([]); const [audit, setAudit] = useState<AuditRow[]>([]); const [page, setPage] = useState(1); const [pages, setPages] = useState(1); const [role, setRole] = useState("all"); const [loadedKey, setLoadedKey] = useState(""); const [requestError, setRequestError] = useState<{ key: string; message: string } | null>(null);
  const requestKey = `${tab}:${page}:${token}`;
  const loading = loadedKey !== requestKey;
  const error = requestError?.key === requestKey ? requestError.message : "";
  useEffect(() => { let active = true; const load = tab === "users" ? getAdminUsers(token, page).then(result => { if (active) { setUsers(result.items); setPages(result.pages); } }) : getAdminAudit(token).then(result => { if (active) setAudit(result.items); }); void load.catch(cause => { if (active) setRequestError({ key: requestKey, message: cause instanceof Error ? cause.message : "The admin data could not be loaded." }); }).finally(() => { if (active) setLoadedKey(requestKey); }); return () => { active = false; }; }, [tab, page, token, requestKey]);
  if (!ready) return <main className="simple-page"><p role="status">Restoring your EstateNest session…</p></main>;
  if (!session) return <Navigate to="/login" replace state={{ from: { pathname: "/admin/operations" } }} />;
  if (session.user.role !== "admin") return <Navigate to="/" replace />;
  const shownUsers = role === "all" ? users : users.filter(user => user.role === role);
  return <main className="admin-page"><div className="admin-heading"><div><span className="section-kicker">ESTATENEST ADMIN</span><h1>Platform operations</h1><p>Review registered accounts and recent property moderation decisions.</p></div><Link to="/admin/moderation">Back to moderation</Link></div><div className="admin-tabs" role="tablist" aria-label="Admin operations"><button role="tab" aria-selected={tab === "users"} className={tab === "users" ? "active" : ""} onClick={() => { setTab("users"); setPage(1); }}>Users and advertisers</button><button role="tab" aria-selected={tab === "audit"} className={tab === "audit" ? "active" : ""} onClick={() => setTab("audit")}>Moderation audit</button></div>{error && <p className="advertiser-error" role="alert">{error}</p>}{loading ? <p role="status">Loading platform records…</p> : tab === "users" ? <section aria-label="Registered users"><label>Show <select value={role} onChange={event => setRole(event.target.value)}><option value="all">All accounts</option><option value="advertiser">Advertisers</option><option value="user">Buyers</option><option value="admin">Administrators</option></select></label><div className="operations-table-wrap"><table className="operations-table"><thead><tr><th>Name</th><th>Email</th><th>Role</th><th>Email status</th><th>Joined</th></tr></thead><tbody>{shownUsers.map(user => <tr key={user._id}><td>{user.name}</td><td>{user.email}</td><td>{user.role}</td><td>{user.verifiedAt ? "Verified" : "Unverified"}</td><td>{new Date(user.createdAt).toLocaleDateString()}</td></tr>)}</tbody></table></div>{shownUsers.length === 0 && <p>No accounts in this view.</p>}{pages > 1 && <div className="pagination"><button disabled={page <= 1} onClick={() => setPage(page - 1)}>Previous</button><span>Page {page} of {pages}</span><button disabled={page >= pages} onClick={() => setPage(page + 1)}>Next</button></div>}</section> : <section className="admin-history" aria-label="Moderation audit">{audit.length ? audit.map((entry, index) => <article key={`${entry.propertyId}-${entry.reviewedAt}-${index}`}><strong>{entry.action === "approved" ? "Approved" : entry.action === "rejected" ? "Rejected" : "Archived"}: <Link to="/admin/moderation">{entry.title}</Link></strong><time>{new Date(entry.reviewedAt).toLocaleString()}</time><small>Status: {entry.status}</small>{entry.reason && <p>{entry.reason}</p>}</article>) : <p>No moderation decisions have been recorded.</p>}</section>}</main>;
}
