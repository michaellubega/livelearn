import Link from "next/link";
import type { ReactNode } from "react";
import { Icon } from "@/components/ll-icons";

export default function AuthShell({
  active,
  next,
  children,
}: {
  active: "signin" | "register";
  next?: string | null;
  children: ReactNode;
}) {
  const query = next ? `?next=${encodeURIComponent(next)}` : "";
  const signInHref = `/login${query}`;
  const registerHref = `/register${query}`;
  return (
    <div className="ll-page">
      <div className="ll-auth">
        <aside className="ll-auth-aside">
          <div className="ll-row" style={{ justifyContent: "space-between" }}>
            <Link className="ll-brand" href="/" aria-label="LiveLearn home">
              <span className="ll-brand-mark" aria-hidden="true"><Icon name="book" /></span>
              <span className="ll-brand-name">LiveLearn</span>
            </Link>
            <Link className="ll-link" href="/" style={{ display: "inline-flex", alignItems: "center", gap: 6, fontSize: "0.8125rem" }}>
              <Icon name="chevronLeft" size={16} />
              Back to home
            </Link>
          </div>

          <div className="ll-auth-aside-copy">
            <span className="ll-chip" style={{ alignSelf: "flex-start" }}>
              <Icon name="broadcast" />
              <span>Live classes · Expert teachers</span>
            </span>
            <h1 className="ll-display ll-balance">
              Learn live. <span className="ll-primary-text">Grow together.</span>
            </h1>
            <p className="ll-body-lg ll-muted">
              Sign in to reserve your seat, join interactive video classrooms, and sync your schedule with the LiveLearn Android app.
            </p>
            <div className="ll-auth-snapshot">
              <div className="ll-card-head">
                <span className="ll-chip">Live today</span>
                <span className="ll-mono ll-muted">10:01 AM · 120 min</span>
              </div>
              <p className="ll-title-md">Biology Class: Cell Structure &amp; Energy</p>
              <p className="ll-body-sm ll-muted">Joash Asiimwe · 24 learners currently in session</p>
            </div>
          </div>

          <p className="ll-body-sm ll-muted">© {new Date().getFullYear()} LiveLearn · Free open classrooms daily</p>
        </aside>

        <main className="ll-auth-main">
          <div className="ll-auth-card">
            <div className="ll-auth-tabs" role="tablist" aria-label="Authentication mode">
              <Link href={signInHref} role="tab" aria-selected={active === "signin"} className={`ll-auth-tab${active === "signin" ? " is-active" : ""}`} style={{ display: "flex", alignItems: "center", justifyContent: "center", textDecoration: "none" }}>
                Sign in
              </Link>
              <Link href={registerHref} role="tab" aria-selected={active === "register"} className={`ll-auth-tab${active === "register" ? " is-active" : ""}`} style={{ display: "flex", alignItems: "center", justifyContent: "center", textDecoration: "none" }}>
                Create account
              </Link>
            </div>
            {children}
            <p className="ll-auth-switch">
              {active === "signin" ? (
                <>New here? <Link href={registerHref}>Create an account</Link></>
              ) : (
                <>Have an account? <Link href={signInHref}>Sign in</Link></>
              )}
            </p>
          </div>
        </main>
      </div>
    </div>
  );
}
