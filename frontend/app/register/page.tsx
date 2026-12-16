"use client";
import { FormEvent, useEffect, useState } from "react";
import { useRouter } from "next/navigation";
import AuthShell from "@/components/auth-shell";
import { Icon } from "@/components/ll-icons";
import { apiRequest } from "@/lib/api";
import { sanitizeNextPath } from "@/lib/auth";

export default function RegisterPage() {
  const [error, setError] = useState("");
  const [busy, setBusy] = useState(false);
  const [showPassword, setShowPassword] = useState(false);
  const [showConfirmPassword, setShowConfirmPassword] = useState(false);
  const [nextPath, setNextPath] = useState<string | null>(null);
  const router = useRouter();

  useEffect(() => {
    setNextPath(sanitizeNextPath(new URLSearchParams(window.location.search).get("next")));
  }, []);

  async function submit(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    setError("");
    setBusy(true);
    const data = new FormData(event.currentTarget);
    if (data.get("password") !== data.get("confirm_password")) {
      setError("The passwords do not match.");
      setBusy(false);
      return;
    }
    try {
      await apiRequest("/auth/register/", {
        method: "POST",
        body: JSON.stringify({
          email: data.get("email"),
          phone_number: data.get("phone_number"),
          password: data.get("password"),
        }),
      });
      const params = new URLSearchParams({ registered: "1" });
      if (nextPath) params.set("next", nextPath);
      router.push(`/login?${params.toString()}`);
    } catch (err) {
      setError(err instanceof Error ? err.message : "Could not create your account. Please try again.");
    } finally {
      setBusy(false);
    }
  }

  return (
    <AuthShell active="register" next={nextPath}>
      <form onSubmit={submit} className="ll-auth-form">
        <header className="ll-stack" style={{ gap: 6 }}>
          <h2 className="ll-headline-md">Create your account</h2>
          <p className="ll-body ll-muted">Start learning with expert teachers for free.</p>
        </header>

        {error && <div className="ll-alert ll-alert-error" role="alert">{error}</div>}

        <div className="ll-field">
          <label htmlFor="register-email">Email address</label>
          <input id="register-email" name="email" type="email" autoComplete="email" inputMode="email" className="ll-input" placeholder="you@example.com" required />
        </div>

        <div className="ll-field">
          <label htmlFor="register-phone">Phone number</label>
          <input id="register-phone" name="phone_number" type="tel" autoComplete="tel" className="ll-input" placeholder="+256 7XX XXX XXX" minLength={9} maxLength={20} required />
        </div>

        <div className="ll-field">
          <label htmlFor="register-password">Password</label>
          <div className="ll-input-wrap">
            <input
              id="register-password"
              name="password"
              type={showPassword ? "text" : "password"}
              autoComplete="new-password"
              className="ll-input"
              placeholder="At least 8 characters"
              minLength={8}
              required
            />
            <button type="button" className="ll-pw-toggle" onClick={() => setShowPassword(value => !value)} aria-label={showPassword ? "Hide password" : "Show password"} aria-pressed={showPassword}>
              {showPassword ? "Hide" : "Show"}
            </button>
          </div>
        </div>

        <div className="ll-field">
          <label htmlFor="register-confirm">Confirm password</label>
          <div className="ll-input-wrap">
            <input
              id="register-confirm"
              name="confirm_password"
              type={showConfirmPassword ? "text" : "password"}
              autoComplete="new-password"
              className="ll-input"
              placeholder="Re-enter your password"
              minLength={8}
              required
            />
            <button type="button" className="ll-pw-toggle" onClick={() => setShowConfirmPassword(value => !value)} aria-label={showConfirmPassword ? "Hide confirm password" : "Show confirm password"} aria-pressed={showConfirmPassword}>
              {showConfirmPassword ? "Hide" : "Show"}
            </button>
          </div>
        </div>

        <button className="ll-btn ll-btn-primary ll-btn-wide" type="submit" disabled={busy}>
          {busy ? "Creating…" : "Create account"}
          {!busy && <Icon name="arrow" />}
        </button>
      </form>
    </AuthShell>
  );
}
