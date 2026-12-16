"use client";

import { useCallback, useEffect, useMemo, useState } from "react";
import Link from "next/link";
import { useRouter } from "next/navigation";
import AppShell from "@/components/app-shell";
import { Icon } from "@/components/ll-icons";
import { apiRequest, clearTokens, getAccessToken } from "@/lib/api";
import { redirectToSignIn } from "@/lib/auth";

type User = { role: string; first_name?: string; last_name?: string; email: string };
type Lesson = {
  id: string;
  title: string;
  subject_name: string | null;
  is_general_meeting?: boolean;
  starts_at: string;
  duration_minutes: number;
  is_free: boolean;
  status: string;
  teacher_name?: string;
  topic?: string;
  subtopic?: string;
};
type Access = { has_access: boolean; is_vip: boolean };

function isAvailable(lesson: Lesson) {
  const start = new Date(lesson.starts_at).getTime();
  const end = start + lesson.duration_minutes * 60_000;
  return lesson.status === "scheduled" && Date.now() < end;
}

function isLive(lesson: Lesson) {
  const start = new Date(lesson.starts_at).getTime();
  return start <= Date.now() && Date.now() < start + lesson.duration_minutes * 60_000;
}

export default function LiveLessonsPage() {
  const router = useRouter();
  const [user, setUser] = useState<User | null>(null);
  const [lessons, setLessons] = useState<Lesson[]>([]);
  const [hasPaidAccess, setHasPaidAccess] = useState(false);
  const [message, setMessage] = useState("Loading…");
  const [search, setSearch] = useState("");

  const loadLessons = useCallback(async () => {
    const [items, access] = await Promise.all([
      apiRequest<Lesson[]>("/classrooms/lessons/", {}, true),
      user?.role === "student"
        ? apiRequest<Access>("/payments/subscription/status/", {}, true)
        : Promise.resolve<Access>({ has_access: true, is_vip: true }),
    ]);
    setLessons(items.filter(isAvailable).sort((a, b) => new Date(a.starts_at).getTime() - new Date(b.starts_at).getTime()));
    setHasPaidAccess(access.has_access || access.is_vip);
    setMessage("");
  }, [user?.role]);

  useEffect(() => {
    if (!getAccessToken()) { redirectToSignIn(router, { next: "/live-lessons" }); return; }
    apiRequest<User>("/auth/me/", {}, true)
      .then(async current => {
        setUser(current);
        const [items, access] = await Promise.all([
          apiRequest<Lesson[]>("/classrooms/lessons/", {}, true),
          current.role === "student"
            ? apiRequest<Access>("/payments/subscription/status/", {}, true)
            : Promise.resolve<Access>({ has_access: true, is_vip: true }),
        ]);
        setLessons(items.filter(isAvailable).sort((a, b) => new Date(a.starts_at).getTime() - new Date(b.starts_at).getTime()));
        setHasPaidAccess(access.has_access || access.is_vip);
        setMessage("");
      })
      .catch(error => {
        const detail = error instanceof Error ? error.message : "";
        if (/token|credential|auth|session|sign in/i.test(detail)) {
          clearTokens();
          redirectToSignIn(router, { reason: "session-expired" });
          return;
        }
        setMessage(detail || "Could not load live lessons.");
      });
  }, [router]);

  useEffect(() => {
    if (!user) return;
    const refresh = () => loadLessons().catch(() => undefined);
    const timer = window.setInterval(refresh, 5000);
    const onVisible = () => { if (document.visibilityState === "visible") refresh(); };
    window.addEventListener("focus", refresh);
    document.addEventListener("visibilitychange", onVisible);
    return () => {
      window.clearInterval(timer);
      window.removeEventListener("focus", refresh);
      document.removeEventListener("visibilitychange", onVisible);
    };
  }, [user, loadLessons]);

  const isTeacher = user?.role === "lecturer";
  const isAdmin = user?.role === "admin";
  const liveCount = lessons.filter(isLive).length;
  const fullName = [user?.first_name, user?.last_name].filter(Boolean).join(" ") || user?.email || "LiveLearn learner";
  const initials = [user?.first_name, user?.last_name].filter(Boolean).map(part => part![0]).join("").toUpperCase() || "LL";
  const roleLabel = isTeacher ? "Teacher" : isAdmin ? "Administrator" : "Student";

  const visible = useMemo(() => {
    const term = search.toLowerCase();
    return lessons.filter(lesson =>
      [lesson.title, lesson.subject_name, lesson.topic, lesson.subtopic, lesson.teacher_name].join(" ").toLowerCase().includes(term),
    );
  }, [lessons, search]);

  return (
    <AppShell active="live" title="Live Now" liveCount={liveCount} user={user ? { name: fullName, role: roleLabel, initials } : null}>
      <section className="ll-content-head">
        <p className="ll-kicker">Live classrooms</p>
        <h1 className="ll-headline">Live right now.</h1>
        <p className="ll-body ll-muted">{lessons.length} {lessons.length === 1 ? "classroom is" : "classrooms are"} available to join.</p>
      </section>

      {message && (
        <div className="ll-alert ll-alert-info">
          {message}
        </div>
      )}

      {user && (
        <>
          <div className="ll-section-head">
            <div className="ll-search">
              <Icon name="search" />
              <input
                className="ll-input"
                type="search"
                aria-label="Search lessons"
                placeholder="Search lessons..."
                value={search}
                onChange={event => setSearch(event.target.value)}
              />
            </div>
          </div>

          {visible.length ? (
            <div className="ll-grid ll-grid-2">
              {visible.map(lesson => {
                const allowed = isTeacher || isAdmin || lesson.is_free || hasPaidAccess || lesson.is_general_meeting;
                const live = isLive(lesson);
                return (
                  <article className="ll-lesson-card" key={lesson.id}>
                    <div className="ll-lesson-meta">
                      <span className={`ll-chip${live ? " ll-chip-live" : ""}`}>{live ? "Live now" : "Available"}</span>
                      <span className="ll-mono ll-muted">
                        {new Date(lesson.starts_at).toLocaleTimeString([], { hour: "2-digit", minute: "2-digit" })} · {lesson.duration_minutes} min
                      </span>
                    </div>
                    <div className="ll-stack" style={{ gap: 6 }}>
                      <h3 className="ll-title-lg">{lesson.title}</h3>
                      <p className="ll-body-sm ll-muted">
                        {lesson.is_general_meeting ? "General Meeting" : lesson.subject_name || "Subject lesson"} · {lesson.teacher_name || "LiveLearn teacher"}
                      </p>
                      {(lesson.topic || lesson.subtopic) && <p className="ll-body-sm ll-muted">{lesson.topic}{lesson.subtopic ? ` · ${lesson.subtopic}` : ""}</p>}
                    </div>
                    <div className="ll-card-foot">
                      {allowed ? (
                        <Link className="ll-btn ll-btn-primary ll-btn-sm" href={`/classroom/${lesson.id}`}>
                          {isTeacher || isAdmin ? "Join classroom" : "Join lesson"}
                          <Icon name="arrow" />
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
              <Icon name="broadcast" size={28} />
              <h3 className="ll-title-md">{lessons.length ? "No lessons match your search." : "No live lessons now."}</h3>
              <Link className="ll-btn ll-btn-secondary ll-btn-sm" href="/dashboard">Open workspace <Icon name="arrow" /></Link>
            </div>
          )}

          {(isTeacher || isAdmin) && (
            <section className="ll-callout">
              <div className="ll-stack" style={{ gap: 4 }}>
                <p className="ll-kicker">Teaching workspace</p>
                <h2 className="ll-headline-md">Run your classroom.</h2>
                <p className="ll-body ll-muted">Start lessons and manage your schedule.</p>
              </div>
              <Link className="ll-btn ll-btn-primary" href={isTeacher ? "/lecturer" : "/admin-dashboard"}>
                {isTeacher ? "Open teacher workspace" : "Open admin dashboard"}
                <Icon name="arrow" />
              </Link>
            </section>
          )}
        </>
      )}
    </AppShell>
  );
}
