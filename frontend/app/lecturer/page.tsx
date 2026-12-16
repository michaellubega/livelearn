"use client";

import { FormEvent, useEffect, useState } from "react";
import Link from "next/link";
import { useRouter } from "next/navigation";
import AppShell from "@/components/app-shell";
import { Icon } from "@/components/ll-icons";
import { apiRequest, clearTokens, getAccessToken } from "@/lib/api";
import { redirectToSignIn } from "@/lib/auth";

type User = { id: string; role: string; first_name: string; last_name: string; email: string };
type Subject = { id: string; name: string; code: string; assigned_teacher: { id: string; name: string } | null };
type Lesson = { id: string; title: string; subject_name: string | null; is_general_meeting: boolean; starts_at: string; duration_minutes: number; is_free: boolean; status: string };

function getLatestAvailableLesson(items: Lesson[]) {
  return items
    .filter(isLessonStillAvailable)
    .sort((a, b) => new Date(b.starts_at).getTime() - new Date(a.starts_at).getTime())
    .slice(0, 1);
}

function isLessonStillAvailable(lesson: Lesson) {
  const endsAt = new Date(lesson.starts_at).getTime() + lesson.duration_minutes * 60_000;
  return lesson.status === "scheduled" && Date.now() < endsAt;
}

export default function LecturerWorkspacePage() {
  const router = useRouter();
  const [user, setUser] = useState<User | null>(null);
  const [subjects, setSubjects] = useState<Subject[]>([]);
  const [lessons, setLessons] = useState<Lesson[]>([]);
  const [message, setMessage] = useState("Loading teacher workspace…");
  const [subjectId, setSubjectId] = useState("");
  const [topic, setTopic] = useState("");
  const [subtopic, setSubtopic] = useState("");
  const [lessonType, setLessonType] = useState<"subject" | "general">("subject");
  const [duration, setDuration] = useState(60);
  const [isFree, setIsFree] = useState(true);
  const [creating, setCreating] = useState(false);

  async function loadWorkspace() {
    const current = await apiRequest<User>("/auth/me/", {}, true);
    if (current.role !== "lecturer") throw new Error("This workspace is available to approved teachers only.");
    setUser(current);
    const [subjectsResult, lessonsResult] = await Promise.allSettled([
      apiRequest<Subject[]>("/classrooms/subjects/", {}, true),
      apiRequest<Lesson[]>("/classrooms/lessons/", {}, true),
    ]);
    // Keep subject selection independent from the lesson-history endpoint. A
    // lesson-list failure must not leave the Start button disabled.
    const allSubjects = subjectsResult.status === "fulfilled" ? subjectsResult.value : [];
    setSubjects(allSubjects);
    setSubjectId(previous => allSubjects.some(item => item.id === previous) ? previous : allSubjects[0]?.id || "");
    if (lessonsResult.status === "fulfilled") {
      setLessons(getLatestAvailableLesson(lessonsResult.value));
      setMessage("");
    } else {
      setLessons([]);
      setMessage("Your lesson list could not be loaded, but you can still start a new lesson or General Meeting.");
    }
    if (subjectsResult.status === "rejected") {
      setMessage("Subjects could not be loaded. General Meeting is still available; please refresh or contact the administrator for subject classes.");
    }
  }

  useEffect(() => {
    if (!getAccessToken()) { redirectToSignIn(router, { next: "/lecturer" }); return; }
    loadWorkspace().catch(error => {
      const detail = error instanceof Error ? error.message : "";
      if (/token|credential|auth|session|sign in/i.test(detail)) {
        clearTokens();
        redirectToSignIn(router, { reason: "session-expired" });
        return;
      }
      setMessage(detail || "Could not load teacher workspace.");
    });
  }, [router]);

  useEffect(() => {
    if (!user) return;
    // Refresh server status and hide expired links even when the workspace stays open.
    const refreshLessons = async () => {
      try {
        const latest = await apiRequest<Lesson[]>("/classrooms/lessons/", {}, true);
        setLessons(getLatestAvailableLesson(latest));
      } catch {
        // Keep the current workspace state if a temporary refresh fails.
      }
    };
    const timer = window.setInterval(refreshLessons, 10_000);
    return () => window.clearInterval(timer);
  }, [user]);

  async function startLesson(event: FormEvent) {
    event.preventDefault();
    if (lessonType === "subject" && !subjectId) { setMessage("Choose a subject before starting the lesson."); return; }
    if (lessonType === "subject" && !topic.trim()) { setMessage("Enter the lesson topic."); return; }
    if (lessonType === "subject" && !subtopic.trim()) { setMessage("Enter the lesson subtopic."); return; }
    setCreating(true);
    setMessage("Creating your lesson. Please keep this screen open…");
    try {
      const lesson = await apiRequest<{ id: string }>("/classrooms/lessons/", {
        method: "POST",
        body: JSON.stringify({
          subject: lessonType === "general" ? null : subjectId,
          is_general_meeting: lessonType === "general",
          title: lessonType === "general" ? "General Meeting" : `${subjects.find(item => item.id === subjectId)?.name || "Subject"} Class`,
          description: "",
          topic: lessonType === "general" ? "" : topic.trim(),
          subtopic: lessonType === "general" ? "" : subtopic.trim(),
          starts_at: new Date().toISOString(),
          duration_minutes: duration,
          is_free: lessonType === "general" ? true : isFree,
          is_public: lessonType === "general" ? true : isFree,
        }),
      }, true);
      setMessage("Lesson created. Preparing your secure classroom…");
      router.push(`/classroom/${lesson.id}`);
    } catch (error) {
      setMessage(error instanceof Error ? error.message : "Could not start the lesson. Please check your connection and try again.");
    } finally {
      setCreating(false);
    }
  }

  const fullName = [user?.first_name, user?.last_name].filter(Boolean).join(" ") || user?.email || "LiveLearn teacher";
  const initials = [user?.first_name, user?.last_name].filter(Boolean).map(part => part![0]).join("").toUpperCase() || "LL";
  const currentLesson = lessons[0];

  return (
    <AppShell active="teacher" title="Start a lesson" user={user ? { name: fullName, role: "Teacher", initials } : null}>
      {!user ? (
        <section className="ll-content-head" style={{ gap: 14 }}>
          <p className="ll-kicker">Teacher workspace</p>
          <h1 className="ll-headline">Start a live lesson.</h1>
          {message && (
            <div className="ll-alert ll-alert-info" role="status">
              {message}
            </div>
          )}
        </section>
      ) : (
        <>
          <section className="ll-content-head">
            <p className="ll-kicker">Lesson launcher</p>
            <h1 className="ll-headline">Start a live lesson.</h1>
            <p className="ll-body ll-muted" style={{ maxWidth: "46rem" }}>
              Pick a teaching mode, set the topic and access, then open your classroom. Camera and microphone are confirmed inside the classroom.
            </p>
          </section>

          {message && <div className="ll-alert ll-alert-info" role="status">{message}</div>}

          <div className="ll-teach-grid">
            <form className="ll-card ll-card-body" onSubmit={startLesson}>
              <div className="ll-stack" style={{ gap: 8 }}>
                <span className="ll-label">Teaching mode</span>
                <div className="ll-choice-row" role="group" aria-label="Teaching mode">
                  <button
                    type="button"
                    className="ll-pill"
                    aria-pressed={lessonType === "subject"}
                    onClick={() => setLessonType("subject")}
                  >
                    <Icon name="school" size={16} />
                    Subject class
                  </button>
                  <button
                    type="button"
                    className="ll-pill"
                    aria-pressed={lessonType === "general"}
                    onClick={() => setLessonType("general")}
                  >
                    <Icon name="users" size={16} />
                    General Meeting
                  </button>
                </div>
                <p className="ll-body-sm ll-muted">
                  {lessonType === "general"
                    ? "Free and open to everyone — no subject needed."
                    : "Teach a scheduled subject class for your learners."}
                </p>
              </div>

              {lessonType === "subject" && (
                <>
                  <div className="ll-stack" style={{ gap: 8 }}>
                    <span className="ll-label">Subject</span>
                    {subjects.length ? (
                      <div className="ll-choice-row" role="group" aria-label="Choose a subject">
                        {subjects.map(subject => (
                          <button
                            key={subject.id}
                            type="button"
                            className="ll-pill"
                            aria-pressed={subjectId === subject.id}
                            onClick={() => setSubjectId(subject.id)}
                          >
                            {subject.name}
                          </button>
                        ))}
                      </div>
                    ) : (
                      <p className="ll-body-sm ll-muted">No subjects are available for your account. General Meeting is still available.</p>
                    )}
                  </div>

                  <div className="ll-field">
                    <label htmlFor="lesson-topic">Topic</label>
                    <input
                      id="lesson-topic"
                      className="ll-input"
                      value={topic}
                      onChange={event => setTopic(event.target.value)}
                      placeholder="e.g. Algebra"
                      maxLength={160}
                      required
                    />
                  </div>
                  <div className="ll-field">
                    <label htmlFor="lesson-subtopic">Subtopic</label>
                    <input
                      id="lesson-subtopic"
                      className="ll-input"
                      value={subtopic}
                      onChange={event => setSubtopic(event.target.value)}
                      placeholder="e.g. Quadratic Equations"
                      maxLength={180}
                      required
                    />
                  </div>
                </>
              )}

              <div className="ll-field" style={{ maxWidth: 320 }}>
                <label htmlFor="lesson-duration">Session length</label>
                <select
                  id="lesson-duration"
                  className="ll-input"
                  value={duration}
                  onChange={event => setDuration(Number(event.target.value))}
                >
                  <option value={30}>30 minutes</option>
                  <option value={45}>45 minutes</option>
                  <option value={60}>1 hour</option>
                  <option value={90}>1 hour 30 minutes</option>
                  <option value={120}>2 hours</option>
                  <option value={180}>3 hours</option>
                </select>
              </div>

              {lessonType === "subject" ? (
                <fieldset className="ll-fieldset">
                  <legend>Who can join?</legend>
                  <label className={`ll-radio${isFree ? " is-active" : ""}`}>
                    <input type="radio" name="access" checked={isFree} onChange={() => setIsFree(true)} />
                    <span>
                      Everyone
                      <small>Open to all learners</small>
                    </span>
                  </label>
                  <label className={`ll-radio${!isFree ? " is-active" : ""}`}>
                    <input type="radio" name="access" checked={!isFree} onChange={() => setIsFree(false)} />
                    <span>
                      Subscribers only
                      <small>Learners need an active subscription or VIP access</small>
                    </span>
                  </label>
                </fieldset>
              ) : (
                <p className="ll-body-sm ll-muted">Access: public and unrestricted.</p>
              )}

              <button
                className="ll-btn ll-btn-primary ll-btn-wide"
                type="submit"
                disabled={creating || (lessonType === "subject" && !subjectId)}
              >
                <Icon name={lessonType === "general" ? "users" : "broadcast"} />
                {creating ? "Starting classroom…" : lessonType === "general" ? "Start General Meeting" : "Start lesson now"}
              </button>
            </form>

            <aside className="ll-stack ll-teach-panel" style={{ gap: 24 }}>
              <section className="ll-card ll-card-body">
                <div className="ll-card-head">
                  <h2 className="ll-title-lg">Your classroom</h2>
                  {currentLesson && <span className={`ll-chip${isLessonStillAvailable(currentLesson) && Date.now() >= new Date(currentLesson.starts_at).getTime() ? " ll-chip-live" : ""}`}>Active</span>}
                </div>
                {currentLesson ? (
                  <>
                    <div className="ll-stack" style={{ gap: 6 }}>
                      <h3 className="ll-title-md">{currentLesson.title}</h3>
                      <p className="ll-body-sm ll-muted">
                        {currentLesson.is_general_meeting ? "General Meeting" : currentLesson.subject_name || "Subject lesson"} · {currentLesson.is_general_meeting || currentLesson.is_free ? "Open to everyone" : "Subscribers only"} · {currentLesson.duration_minutes} min
                      </p>
                    </div>
                    <Link className="ll-btn ll-btn-primary ll-btn-sm" href={`/classroom/${currentLesson.id}`}>
                      Open classroom
                      <Icon name="arrow" />
                    </Link>
                  </>
                ) : (
                  <div className="ll-empty" style={{ padding: "28px 16px" }}>
                    <Icon name="broadcast" size={26} />
                    <p className="ll-body-sm">No active lesson yet. Start one and it will appear here.</p>
                  </div>
                )}
              </section>

              <section className="ll-card ll-card-body" style={{ background: "var(--ll-surface-low)" }}>
                <h2 className="ll-title-md">Before you go live</h2>
                <div className="ll-stack" style={{ gap: 10 }}>
                  <div className="ll-detail-row" style={{ padding: "6px 0" }}>
                    <span className="ll-body-sm">Camera &amp; microphone</span>
                    <span className="ll-body-sm ll-muted">Checked in classroom</span>
                  </div>
                  <div className="ll-detail-row" style={{ padding: "6px 0" }}>
                    <span className="ll-body-sm">Learners</span>
                    <span className="ll-body-sm ll-muted">Join from Live lessons</span>
                  </div>
                </div>
                <p className="ll-body-sm ll-muted">
                  Your classroom opens in a secure room. Use the in-room controls to manage your devices and end the session.
                </p>
              </section>
            </aside>
          </div>
        </>
      )}
    </AppShell>
  );
}
