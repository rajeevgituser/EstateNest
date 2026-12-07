import { useState, type FormEvent } from "react";
import { Link, useLocation, useNavigate, useSearchParams } from "react-router-dom";
import { accountAction, AuthApiError } from "./authApi";
import "./Auth.css";

type FlowKind = "verify" | "forgot" | "reset";

export default function AccountFlow({ kind }: { kind: FlowKind }) {
  const [params] = useSearchParams();
  const location = useLocation();
  const navigate = useNavigate();
  const [email, setEmail] = useState(params.get("email") ?? "");
  const [password, setPassword] = useState("");
  const [confirmation, setConfirmation] = useState("");
  const [message, setMessage] = useState("");
  const [error, setError] = useState("");
  const [busy, setBusy] = useState(false);
  const token = params.get("token") ?? "";
  const deliveryUnavailable = (location.state as { emailDelivery?: string } | null)?.emailDelivery === "unavailable";
  const title = kind === "verify" ? "Verify your email." : kind === "forgot" ? "Reset your password." : "Choose a new password.";

  async function submit(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    setError("");
    setMessage("");
    if ((kind === "forgot" || (kind === "verify" && !token)) && !/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(email)) {
      setError("Enter a valid email address.");
      return;
    }
    if (kind === "reset") {
      if (!token) { setError("This reset link is missing its token. Request a new link."); return; }
      if (password.length < 10 || password.length > 128) { setError("Use a password between 10 and 128 characters."); return; }
      if (password !== confirmation) { setError("Your passwords don't match."); return; }
    }
    setBusy(true);
    try {
      if (kind === "verify" && token) {
        const result = await accountAction("verify-email", { token });
        setMessage(typeof result === "object" && result && "message" in result ? String(result.message) : "Your email is verified. You can now sign in.");
      } else if (kind === "verify") {
        const result = await accountAction("resend-verification", { email });
        setMessage(typeof result === "object" && result && "message" in result ? String(result.message) : "If an unverified account exists, instructions can be sent when email delivery is available.");
      } else if (kind === "forgot") {
        const result = await accountAction("forgot-password", { email });
        setMessage(typeof result === "object" && result && "message" in result ? String(result.message) : "If an account exists, recovery instructions can be sent when email delivery is available.");
      } else {
        await accountAction("reset-password", { token, password });
        navigate("/login", { replace: true, state: { authNotice: "password-reset" } });
      }
    } catch (reason) {
      setError(reason instanceof AuthApiError ? reason.message : "We couldn't complete your request. Please try again.");
    } finally {
      setBusy(false);
    }
  }

  return <main className="auth-page"><section className="auth-card" aria-labelledby="flow-title">
    <span className="section-kicker">ESTATENEST ACCOUNT</span>
    <h1 id="flow-title">{title}</h1>
    <p className="auth-intro">{kind === "verify" ? "Confirm your email to finish setting up your account. If your link expired, request another." : kind === "forgot" ? "Enter the email on your account. We use the same response whether or not it exists." : "Use a new password you haven't used for this account."}</p>
    {deliveryUnavailable && <p className="auth-flow-message" role="status">Your account was created, but email delivery is not configured. Verification instructions were not sent.</p>}
    <form className="auth-form" onSubmit={submit} noValidate>
      {(kind === "forgot" || (kind === "verify" && !token)) && <label htmlFor="flow-email">Email address<input id="flow-email" type="email" autoComplete="email" required value={email} onChange={(event) => setEmail(event.target.value)} /></label>}
      {kind === "reset" && <>
        <label htmlFor="new-password">New password<input id="new-password" type="password" autoComplete="new-password" minLength={10} maxLength={128} required value={password} onChange={(event) => setPassword(event.target.value)} /></label>
        <label htmlFor="confirm-password">Confirm new password<input id="confirm-password" type="password" autoComplete="new-password" minLength={10} maxLength={128} required value={confirmation} onChange={(event) => setConfirmation(event.target.value)} /></label>
      </>}
      {error && <p className="auth-request-error" role="alert">{error}</p>}
      {message && <p className="auth-flow-message" role="status">{message}</p>}
      <button className="search-button auth-submit" type="submit" disabled={busy}>{busy ? "Please wait…" : kind === "verify" ? token ? "Verify email" : "Resend verification" : kind === "forgot" ? "Send recovery instructions" : "Update password"}</button>
    </form>
    <p className="auth-switch"><Link to="/login">Back to sign in</Link></p>
  </section></main>;
}
