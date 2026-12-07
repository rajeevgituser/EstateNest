import { useState, type FormEvent } from "react";
import { Link, useLocation, useNavigate } from "react-router-dom";
import { z } from "zod";
import { useAuth } from "./AuthContext";
import { AuthApiError, loginWithEmail, registerWithEmail } from "./authApi";
import "./Auth.css";

const emailSchema = z
  .string()
  .trim()
  .min(1, "Enter your email address.")
  .superRefine((email, context) => {
    if (email && !z.email().safeParse(email).success)
      context.addIssue({ code: "custom", message: "Enter a valid email address." });
  })
  .max(254, "Email address is too long.");
const passwordSchema = z
  .string()
  .min(10, "Use at least 10 characters.")
  .max(128, "Password must be 128 characters or fewer.");

type AuthPageProps = { mode: "login" | "register" };
type FieldErrors = Record<string, string>;

function validationErrors(error: z.ZodError): FieldErrors {
  return Object.fromEntries(
    error.issues.map((issue) => [String(issue.path[0] ?? "form"), issue.message]),
  );
}

export default function AuthPage({ mode }: AuthPageProps) {
  const isRegister = mode === "register";
  const navigate = useNavigate();
  const location = useLocation();
  const { acceptSession } = useAuth();
  const [fieldErrors, setFieldErrors] = useState<FieldErrors>({});
  const [requestError, setRequestError] = useState("");
  const [submitting, setSubmitting] = useState(false);

  async function submit(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    setFieldErrors({});
    setRequestError("");

    const values = new FormData(event.currentTarget);
    const email = String(values.get("email") ?? "").trim();
    const password = String(values.get("password") ?? "");

    if (isRegister) {
      const name = String(values.get("name") ?? "").trim();
      const confirmation = String(values.get("confirmPassword") ?? "");
      const parsed = z
        .object({
          name: z.string().min(2, "Enter at least 2 characters for your name.").max(
            100,
            "Name must be 100 characters or fewer.",
          ),
          email: emailSchema,
          password: passwordSchema,
        })
        .safeParse({ name, email, password });
      const errors = parsed.success ? {} : validationErrors(parsed.error);
      if (confirmation !== password)
        errors.confirmPassword = "Your passwords don't match.";
      if (Object.keys(errors).length) {
        setFieldErrors(errors);
        return;
      }

      setSubmitting(true);
      try {
        const result = await registerWithEmail({ name, email, password });
        navigate(`/verify-email?email=${encodeURIComponent(result.user.email)}`, {
          replace: true,
          state: { emailDelivery: result.emailDelivery },
        });
      } catch (error) {
        setRequestError(
          error instanceof Error
            ? error.message
            : "We couldn't create your account. Please try again.",
        );
      } finally {
        setSubmitting(false);
      }
      return;
    }

    const parsed = z
      .object({ email: emailSchema, password: z.string().min(1, "Enter your password.").max(128) })
      .safeParse({ email, password });
    if (!parsed.success) {
      setFieldErrors(validationErrors(parsed.error));
      return;
    }

    setSubmitting(true);
    try {
      const result = await loginWithEmail(parsed.data);
      acceptSession(result);
      const routeState = location.state as {
        from?: { pathname?: string; search?: string };
      } | null;
      const nextPath = routeState?.from?.pathname
        ? `${routeState.from.pathname}${routeState.from.search ?? ""}`
        : "/";
      navigate(nextPath, { replace: true, state: { authNotice: "signed-in" } });
    } catch (error) {
      // The API intentionally gives the same 401 for unknown email, wrong
      // password, and an unverified account. Keep that non-enumerating
      // contract while guiding newly registered users to verification.
      setRequestError(error instanceof AuthApiError && error.status === 401
        ? "We couldn't sign you in. Check your email and password. New accounts must verify their email before signing in; use Resend verification if needed."
        : error instanceof Error
          ? error.message
          : "We couldn't sign you in. Please try again.");
    } finally {
      setSubmitting(false);
    }
  }

  function fieldError(field: string) {
    return fieldErrors[field] ? (
      <span className="auth-field-error" id={`${field}-error`}>
        {fieldErrors[field]}
      </span>
    ) : null;
  }

  return (
    <main className="auth-page">
      <section className="auth-card" aria-labelledby="auth-title">
        <span className="section-kicker">ESTATENEST ACCOUNT</span>
        <h1 id="auth-title">{isRegister ? "Make yourself at home." : "Welcome home."}</h1>
        <p className="auth-intro">
          {isRegister
            ? "Create an account to make your EstateNest experience yours."
            : "Sign in to continue to your EstateNest account."}
        </p>

        <form className="auth-form" onSubmit={submit} noValidate>
          {isRegister && (
            <label htmlFor="name">
              Your name
              <input
                id="name"
                name="name"
                autoComplete="name"
                required
                minLength={2}
                maxLength={100}
                aria-invalid={Boolean(fieldErrors.name)}
                aria-describedby={fieldErrors.name ? "name-error" : undefined}
              />
              {fieldError("name")}
            </label>
          )}

          <label htmlFor="email">
            Email address
            <input
              id="email"
              name="email"
              type="email"
              autoComplete="email"
              required
              maxLength={254}
              aria-invalid={Boolean(fieldErrors.email)}
              aria-describedby={fieldErrors.email ? "email-error" : undefined}
            />
            {fieldError("email")}
          </label>

          <label htmlFor="password">
            Password
            <input
              id="password"
              name="password"
              type="password"
              autoComplete={isRegister ? "new-password" : "current-password"}
              required
              minLength={isRegister ? 10 : 1}
              maxLength={128}
              aria-invalid={Boolean(fieldErrors.password)}
              aria-describedby={fieldErrors.password ? "password-error" : undefined}
            />
            {fieldError("password")}
          </label>

          {isRegister && (
            <label htmlFor="confirmPassword">
              Confirm password
              <input
                id="confirmPassword"
                name="confirmPassword"
                type="password"
                autoComplete="new-password"
                required
                minLength={10}
                maxLength={128}
                aria-invalid={Boolean(fieldErrors.confirmPassword)}
                aria-describedby={
                  fieldErrors.confirmPassword ? "confirmPassword-error" : undefined
                }
              />
              {fieldError("confirmPassword")}
            </label>
          )}

          {requestError && (
            <p className="auth-request-error" role="alert">
              {requestError}
            </p>
          )}

          <button className="search-button auth-submit" type="submit" disabled={submitting}>
            {submitting
              ? isRegister
                ? "Creating your account…"
                : "Signing you in…"
              : isRegister
                ? "Create account"
                : "Sign in"}
          </button>
        </form>

        {!isRegister && <p className="auth-switch"><Link to="/forgot-password">Forgot your password?</Link> · <Link to="/verify-email">Resend verification</Link></p>}
        <p className="auth-switch">
          {isRegister ? "Already have an account?" : "New to EstateNest?"}{" "}
          <Link to={isRegister ? "/login" : "/register"}>
            {isRegister ? "Sign in" : "Create an account"}
          </Link>
        </p>
        <Link className="auth-back" to="/">
          Back to exploring homes
        </Link>
      </section>
    </main>
  );
}
