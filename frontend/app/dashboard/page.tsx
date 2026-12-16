"use client";
import { useEffect, useMemo, useState } from "react";
import Link from "next/link";
import { useRouter } from "next/navigation";
import AppShell from "@/components/app-shell";
import { Icon } from "@/components/ll-icons";
import { apiRequest, clearTokens, getAccessToken } from "@/lib/api";
import { redirectToSignIn } from "@/lib/auth";

type User = { id: string; email: string; phone_number: string; first_name: string; last_name: string; role: string; is_email_verified: boolean; is_phone_verified: boolean };
type Lesson = { id: string; title: string; subject_name: string; starts_at: string; duration_minutes: number; is_free: boolean; status: string; teacher_name?: string };
type Access = { has_access: boolean; is_vip: boolean };

export default function DashboardPage() {
  const router = useRouter();
  const [user, setUser] = useState<User | null>(null);
  const [message, setMessage] = useState("Loading your account…");
  const [lessons, setLessons] = useState<Lesson[]>([]);
  const [hasPaidAccess, setHasPaidAccess] = useState(false);

  useEffect(() => {
    if (!getAccessToken()) { redirectToSignIn(router, { next: "/dashboard" }); return; }
    apiRequest<User>("/auth/me/", {}, true)
      .then(async data => {
        setUser(data);
        setMessage("");
        if (data.role === "student") {
          const [available, access] = await Promise.all([
            apiRequest<Lesson[]>("/classrooms/lessons/", {}, true),
            apiRequest<Access>("/payments/subscription/status/", {}, true),
          ]);
          setLessons(available);
          setHasPaidAccess(access.has_access);
        }
      })
      .catch(err => {
        const detail = err instanceof Error ? err.message : "";
        if (/token|credential|auth|session|sign in/i.test(detail)) {
          clearTokens();
          redirectToSignIn(router, { reason: "session-expired" });
          return;
        }
        setMessage(detail || "Could not load your dashboard.");
      });
  }, [router]);

  useEffect(() => {
    if (!user || user.role !== "student") return;
    const refresh = async () => {
      try {
        const [available, access] = await Promise.all([
          apiRequest<Lesson[]>("/classrooms/lessons/", {}, true),
          apiRequest<Access>("/payments/subscription/status/", {}, true),
        ]);
        setLessons(available);
        setHasPaidAccess(access.has_access || access.is_vip);
      } catch {
        // Keep the last successful lesson list during temporary network interruptions.
      }
    };
    const timer = window.setInterval(refresh, 5000);
    const onVisible = () => { if (document.visibilityState === "visible") void refresh(); };
    window.addEventListener("focus", refresh);
    document.addEventListener("visibilitychange", onVisible);
    return () => {
      window.clearInterval(timer);
      window.removeEventListener("focus", refresh);
      document.removeEventListener("visibilitychange", onVisible);
    };
  }, [user]);

  const firstName = user?.first_name?.trim() || "learner";
  const fullName = [user?.first_name, user?.last_name].filter(Boolean).join(" ") || user?.email || "LiveLearn learner";
  const initials = [user?.first_name, user?.last_name].filter(Boolean).map(part => part![0]).join("").toUpperCase() || "LL";
  const roleLabel = user?.role === "lecturer" ? "Teacher" : user?.role === "admin" ? "Administrator" : "Student";

  const liveNow = useMemo(() => lessons.filter(lesson => {
    const start = new Date(lesson.starts_at).getTime();
    return start <= Date.now() && Date.now() < start + lesson.duration_minutes * 60_000;
  }), [lessons]);

  const featured = liveNow[0] || lessons[0];

  return (
    <AppShell active="home" title="Home" liveCount={liveNow.length} user={user ? { name: fullName, role: roleLabel, initials } : null}>
      <section className="ll-welcome">
        <div className="ll-stack" style={{ gap: 6 }}>
          <p className="ll-kicker">Your learning space</p>
          <h1 className="ll-headline">Welcome back, {firstName}.</h1>
          <p className="ll-body ll-muted">
            {liveNow.length > 0
              ? `${liveNow.length} live ${liveNow.length === 1 ? "class is" : "classes are"} in session right now. Jump straight in.`
              : lessons.length > 0
                ? `${lessons.length} ${lessons.length === 1 ? "lesson is" : "lessons are"} available in your classroom.`
                : "Explore your classes and step into a live lesson."}
          </p>
        </div>
        <div className="ll-stat-row">
          <div className="ll-stat"><strong>{lessons.length}</strong><span>Available</span></div>
          <div className="ll-stat"><strong>{liveNow.length}</strong><span>Live now</span></div>
          <div className="ll-stat"><strong>{hasPaidAccess ? "Active" : "Open"}</strong><span>Access</span></div>
        </div>
      </section>

      {message && (
        <div className="ll-alert ll-alert-info">
          {message}
        </div>
      )}

      {user && (
        <>
          {featured && (
            <article className="ll-featured">
              <div className="ll-stack" style={{ gap: 10 }}>
                <div className="ll-row" style={{ gap: 10 }}>
                  {liveNow.includes(featured) && <span className="ll-chip ll-chip-live">Live now</span>}
                  <span className="ll-chip">{featured.is_free ? "Free session" : hasPaidAccess ? "Member access" : "Subscription"}</span>
                  <span className="ll-mono ll-muted">
                    {new Date(featured.starts_at).toLocaleTimeString([], { hour: "2-digit", minute: "2-digit" })} · {featured.duration_minutes} min
                  </span>
                </div>
                <h2 className="ll-headline-md">{featured.title}</h2>
                <p className="ll-body ll-muted">
                  {featured.subject_name || "Live lesson"} · {featured.teacher_name || "LiveLearn teacher"}
                </p>
              </div>
              <div className="ll-row">
                {featured.is_free || hasPaidAccess ? (
                  <Link className="ll-btn ll-btn-primary" href={`/classroom/${featured.id}`}>
                    Join lesson
                    <Icon name="arrow" />
                  </Link>
                ) : (
                  <Link className="ll-btn ll-btn-secondary" href="/subscription">Unlock access</Link>
                )}
                <Link className="ll-btn ll-btn-secondary" href="/live-lessons">Live lessons</Link>
              </div>
            </article>
          )}

          <section className="ll-stack" style={{ gap: 16 }}>
            <div className="ll-section-head">
              <h2 className="ll-title-lg">Today&apos;s classes</h2>
              <Link className="ll-link" href="/live-lessons" style={{ fontSize: "0.8125rem" }}>View all classes</Link>
            </div>
            {lessons.length ? (
              <div className="ll-grid ll-grid-2">
                {lessons.map(lesson => {
                  const allowed = lesson.is_free || hasPaidAccess;
                  const isLive = liveNow.includes(lesson);
                  return (
                    <article className="ll-lesson-card" key={lesson.id}>
                      <div className="ll-lesson-meta">
                        <span className={`ll-chip${isLive ? " ll-chip-live" : ""}`}>{isLive ? "Live now" : lesson.is_free ? "Free session" : "Class"}</span>
                        <span className="ll-mono ll-muted">
                          {new Date(lesson.starts_at).toLocaleTimeString([], { hour: "2-digit", minute: "2-digit" })} · {lesson.duration_minutes} min
                        </span>
                      </div>
                      <div className="ll-stack" style={{ gap: 6 }}>
                        <h3 className="ll-title-lg">{lesson.title}</h3>
                        <p className="ll-body-sm ll-muted">{lesson.subject_name} · {lesson.teacher_name || "LiveLearn teacher"}</p>
                      </div>
                      <div className="ll-card-foot">
                        {allowed ? (
                          <Link className="ll-btn ll-btn-soft ll-btn-sm" href={`/classroom/${lesson.id}`}>
                            Join live <Icon name="arrow" />
                          </Link>
                        ) : (
                          <Link className="ll-btn ll-btn-secondary ll-btn-sm" href="/subscription">Unlock access</Link>
                        )}
                      </div>
                    </article>
                  );
                })}
              </div>
            ) : (
              <div className="ll-empty">
                <Icon name="calendar" size={28} />
                <h3 className="ll-title-md">No lessons scheduled.</h3>
                <Link className="ll-btn ll-btn-secondary ll-btn-sm" href="/live-lessons">Explore lessons <Icon name="arrow" /></Link>
              </div>
            )}
            <p className="ll-body-sm ll-muted">Paid lessons need VIP access or a subscription. <Link className="ll-link" href="/subscription">View learning plans</Link></p>
          </section>

          <a className="ll-app-banner" href="/downloads/app-release.apk">
            <span className="ll-app-banner-mark" aria-hidden="true"><Icon name="download" /></span>
            <span className="ll-stack" style={{ gap: 2, flex: 1, minWidth: 160 }}>
              <strong className="ll-title-md">Take LiveLearn with you</strong>
              <span className="ll-body-sm ll-muted">Join classes and get session alerts on Android.</span>
            </span>
            <span className="ll-btn ll-btn-secondary ll-btn-sm">Download app <Icon name="arrow" /></span>
          </a>
        </>
      )}
    </AppShell>
  );
}
