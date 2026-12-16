"use client";

import { useState } from "react";
import { useParams } from "next/navigation";
import Link from "next/link";
import LiveClassroom from "@/components/live-classroom";
import "@livekit/components-styles";
import SiteHeader from "@/components/site-header";
import SiteFooter from "@/components/site-footer";
import { Icon } from "@/components/ll-icons";
import { apiRequest } from "@/lib/api";

type GuestConnection = {
  server_url: string;
  room_name: string;
  token: string;
  teacher_identity: string;
  lesson: { title: string; subject_name: string | null; starts_at?: string; duration_minutes?: number };
};

export default function GuestLessonJoinPage() {
  const { lessonId } = useParams<{ lessonId: string }>();
  const [name, setName] = useState("");
  const [connection, setConnection] = useState<GuestConnection | null>(null);
  const [error, setError] = useState("");
  const [sending, setSending] = useState(false);

  async function requestEntry(event: React.FormEvent) {
    event.preventDefault();
    setSending(true);
    setError("");
    try {
      const result = await apiRequest<GuestConnection>(
        "/classrooms/public-lessons/" + lessonId + "/join-token/",
        { method: "POST", body: JSON.stringify({ name: name.trim() }) }
      );
      setConnection(result);
    } catch (err) {
      setError(err instanceof Error ? err.message : "Could not join the meeting.");
    } finally {
      setSending(false);
    }
  }

  if (connection) {
    return (
      <div style={{ minHeight: "100vh" }}>
        <LiveClassroom
          serverUrl={connection.server_url}
          token={connection.token}
          title={connection.lesson.title}
          subject={connection.lesson.subject_name || "General Meeting"}
          lessonId={lessonId}
          role="student"
          teacherIdentity={connection.teacher_identity}
          startsAt={connection.lesson.starts_at}
          durationMinutes={connection.lesson.duration_minutes}
          guest
          onLeave={() => setConnection(null)}
        />
      </div>
    );
  }

  return (
    <div className="ll-page ll-join-shell">
      <SiteHeader />
      <main className="ll-container" style={{ paddingBlock: "clamp(28px, 5vw, 64px)" }}>
        <div className="ll-join-grid">
          <aside className="ll-join-aside">
            <div>
              <span className="ll-join-mark" aria-hidden="true"><Icon name="broadcast" /></span>
              <h1>Step into the live classroom.</h1>
              <p>
                Guest access for this session. Join with the name you would like your
                teacher and classmates to see.
              </p>
            </div>
            <div className="ll-join-points">
              <span><i aria-hidden="true">01</i> Secure LiveKit room</span>
              <span><i aria-hidden="true">02</i> Camera and mic permission stays in your control</span>
              <span><i aria-hidden="true">03</i> Leave the room at any time</span>
            </div>
          </aside>

          <section className="ll-join-main">
            <p className="ll-kicker">Science Hub · Guest access</p>
            <h2>Join the live lesson</h2>
            <form className="ll-join-form" onSubmit={requestEntry}>
              <div className="ll-field">
                <label htmlFor="guest-name">Your name</label>
                <input
                  id="guest-name"
                  className="ll-input"
                  required
                  maxLength={120}
                  value={name}
                  onChange={(event) => setName(event.target.value)}
                  placeholder="Enter your name"
                  autoComplete="name"
                />
              </div>
              {error && <p className="ll-join-error">{error}</p>}
              <button className="ll-btn ll-btn-primary" type="submit" disabled={sending}>
                {sending ? "Joining…" : "Join meeting"}
                {!sending && <Icon name="arrow" />}
              </button>
              <p className="ll-join-note">
                By joining you agree to keep the class respectful and private.{" "}
                <Link className="ll-link" href="/terms-of-service">Classroom terms</Link>
              </p>
            </form>
            <p className="ll-body-sm ll-muted" style={{ margin: 0 }}>
              <Link className="ll-link" href="/">Return to LiveLearn</Link>
            </p>
          </section>
        </div>
      </main>
      <SiteFooter />
    </div>
  );
}
