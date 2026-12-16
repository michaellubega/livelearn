"use client";

import { FormEvent, useEffect, useState } from "react";
import Link from "next/link";
import { useRouter } from "next/navigation";
import AppShell from "@/components/app-shell";
import { Icon } from "@/components/ll-icons";
import { apiRequest, clearTokens, getAccessToken } from "@/lib/api";
import { redirectToSignIn } from "@/lib/auth";

type SubscriptionAccess = { has_access: boolean; is_vip: boolean; subscription: { starts_on: string; ends_on: string; status: string } | null };

type User = {
  email: string;
  phone_number: string;
  first_name: string;
  last_name: string;
  role: string;
};

export default function ProfilePage() {
  const router = useRouter();
  const [user, setUser] = useState<User | null>(null);
  const [firstName, setFirstName] = useState("");
  const [lastName, setLastName] = useState("");
  const [phone, setPhone] = useState("");
  const [message, setMessage] = useState("Loading your profile…");
  const [saving, setSaving] = useState(false);
  const [subscription, setSubscription] = useState<SubscriptionAccess | null>(null);

  useEffect(() => {
    if (!getAccessToken()) { redirectToSignIn(router, { next: "/profile" }); return; }
    apiRequest<User>("/auth/me/", {}, true)
      .then(data => {
        setUser(data);
        setFirstName(data.first_name || "");
        setLastName(data.last_name || "");
        setPhone(data.phone_number || "");
        setMessage("");
        if (data.role === "student") {
          apiRequest<SubscriptionAccess>("/payments/subscription/status/", {}, true)
            .then(setSubscription)
            .catch(() => setSubscription({ has_access: false, is_vip: false, subscription: null }));
        } else {
          setSubscription(null);
        }
      })
      .catch(error => {
        const detail = error instanceof Error ? error.message : "";
        if (/token|credential|auth|session|sign in/i.test(detail)) {
          clearTokens();
          redirectToSignIn(router, { reason: "session-expired" });
          return;
        }
        setMessage(detail || "Unable to load your profile.");
      });
  }, [router]);

  async function saveProfile(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    setSaving(true);
    setMessage("");
    try {
      const updated = await apiRequest<User>("/auth/me/", {
        method: "PATCH",
        body: JSON.stringify({ first_name: firstName.trim(), last_name: lastName.trim(), phone_number: phone.trim() }),
      }, true);
      setUser(updated);
      setMessage("Your profile has been updated.");
    } catch (error) {
      setMessage(error instanceof Error ? error.message : "Could not update your profile.");
    } finally {
      setSaving(false);
    }
  }

  const initials = [firstName, lastName].filter(Boolean).map(part => part[0]).join("").toUpperCase() || "U";
  const fullName = [firstName, lastName].filter(Boolean).join(" ") || "Your name";
  const roleLabel = user?.role === "lecturer" ? "Teacher" : user?.role === "admin" ? "Administrator" : "Student";
  const showSubscription = user?.role === "student";
  const subscriptionLabel = subscription ? (subscription.has_access ? (subscription.is_vip ? "VIP access" : "Subscribed") : "Not subscribed") : "Checking…";

  return (
    <AppShell active="profile" title="Profile" user={user ? { name: fullName, role: roleLabel, initials } : null}>
      {message && (
        <div className={`ll-alert ${message.includes("updated") ? "ll-alert-info" : message.includes("Loading") ? "ll-alert-info" : "ll-alert-error"}`} role="status">
          {message}
        </div>
      )}

      {user && (
        <>
          <section className="ll-card ll-identity">
            <div className="ll-identity-main">
              <span className="ll-avatar ll-avatar-lg">{initials}</span>
              <div className="ll-identity-copy">
                <div className="ll-identity-tags">
                  <h1 className="ll-headline-md">{fullName}</h1>
                  {showSubscription && (
                    <span className="ll-chip"><Icon name="badge" size={15} />{subscription?.has_access ? "Subscriber · Active" : "Learner"}</span>
                  )}
                  <span className="ll-chip ll-chip-neutral">{roleLabel}</span>
                </div>
                <p className="ll-body ll-muted">{user.email} · Africa/Kampala (EAT)</p>
                <p className="ll-body-sm ll-muted">Keep your details up to date so we can reach you about classes.</p>
              </div>
            </div>
            <a className="ll-btn ll-btn-primary" href="#edit-profile">
              <Icon name="edit" />
              Edit profile
            </a>
          </section>

          <section className="ll-grid ll-grid-3" aria-label="Account overview">
            <div className="ll-stat"><strong>Active</strong><span>Account status</span></div>
            <div className="ll-stat"><strong>{roleLabel}</strong><span>Account type</span></div>
            <div className="ll-stat"><strong>{showSubscription ? (subscription ? (subscription.has_access ? "Active" : "None") : "—") : "Full"}</strong><span>{showSubscription ? "Subscription" : "Lesson access"}</span></div>
          </section>

          <div className="ll-grid ll-grid-2">
            <section className="ll-card ll-card-body">
              <h2 className="ll-title-lg">{showSubscription ? "Subscription & notifications" : "Notifications"}</h2>
              <div>
                {showSubscription && (
                  <div className="ll-detail-row">
                    <span className="ll-body">Subscriber status</span>
                    <span className="ll-label" style={{ color: subscription?.has_access ? "var(--ll-primary)" : "var(--ll-on-surface-variant)" }}>{subscriptionLabel}</span>
                  </div>
                )}
                <div className="ll-detail-row">
                  <span className="ll-body">Class reminders</span>
                  <span className="ll-label" style={{ color: "var(--ll-primary)" }}>Enabled</span>
                </div>
                <div className="ll-detail-row">
                  <span className="ll-body">Android push notifications</span>
                  <span className="ll-label" style={{ color: "var(--ll-primary)" }}>Enabled</span>
                </div>
                {showSubscription && subscription?.subscription && (
                  <p className="ll-body-sm ll-muted" style={{ marginTop: 10 }}>
                    Valid {subscription.subscription.starts_on} – {subscription.subscription.ends_on}
                  </p>
                )}
              </div>
              {showSubscription && !subscription?.has_access && subscription && (
                <Link className="ll-btn ll-btn-primary ll-btn-sm" href="/subscription">View subscription options</Link>
              )}
            </section>

            <section className="ll-card ll-card-body">
              <h2 className="ll-title-lg">Account links</h2>
              <div>
                <div className="ll-detail-row">
                  <Link className="ll-body ll-link" href="/live-lessons">Live lessons</Link>
                  <Icon name="chevronRight" size={18} />
                </div>
                <div className="ll-detail-row">
                  <Link className="ll-body ll-link" href="/dashboard">Workspace</Link>
                  <Icon name="chevronRight" size={18} />
                </div>
              </div>
              <div className="ll-row" style={{ marginTop: "auto" }}>
                <Link className="ll-body-sm ll-muted" href="/privacy-policy">Privacy</Link>
                <Link className="ll-body-sm ll-muted" href="/terms-of-service">Terms</Link>
                <Link className="ll-body-sm ll-muted" href="/delete-account">Delete account</Link>
              </div>
            </section>
          </div>

          <form className="ll-card ll-card-body" id="edit-profile" onSubmit={saveProfile}>
            <div className="ll-card-head">
              <div className="ll-stack" style={{ gap: 2 }}>
                <h2 className="ll-title-lg">Personal information</h2>
                <p className="ll-body-sm ll-muted">Update your name and phone number.</p>
              </div>
              <span className="ll-chip ll-chip-neutral"><Icon name="edit" size={15} />Editable</span>
            </div>

            <div className="ll-field-grid">
              <div className="ll-field">
                <label htmlFor="firstName">First name</label>
                <input id="firstName" className="ll-input" value={firstName} onChange={e => setFirstName(e.target.value)} autoComplete="given-name" placeholder="First name" />
              </div>
              <div className="ll-field">
                <label htmlFor="lastName">Last name</label>
                <input id="lastName" className="ll-input" value={lastName} onChange={e => setLastName(e.target.value)} autoComplete="family-name" placeholder="Last name" />
              </div>
              <div className="ll-field ll-field-full">
                <label htmlFor="phone">Phone number</label>
                <input id="phone" className="ll-input" type="tel" value={phone} onChange={e => setPhone(e.target.value)} autoComplete="tel" placeholder="e.g. +256 700 000 000" required />
              </div>
              <div className="ll-field ll-field-full">
                <label htmlFor="email">Email address</label>
                <div className="ll-readonly">
                  <Icon name="mail" size={18} />
                  <input id="email" value={user.email} disabled style={{ border: 0, background: "transparent", color: "inherit", font: "inherit", flex: 1 }} />
                  <b>Verified account</b>
                </div>
              </div>
            </div>

            <div className="ll-row" style={{ justifyContent: "flex-end" }}>
              <button className="ll-btn ll-btn-primary" type="submit" disabled={saving}>
                {saving ? "Saving changes…" : "Save changes"}
                {!saving && <Icon name="arrow" />}
              </button>
            </div>
          </form>
        </>
      )}
    </AppShell>
  );
}
