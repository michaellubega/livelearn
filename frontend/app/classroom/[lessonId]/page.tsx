"use client";

import { useEffect, useState } from "react";
import { useParams, useRouter } from "next/navigation";
import Link from "next/link";
import LiveClassroom from "@/components/live-classroom";
import "@livekit/components-styles";
import { Icon } from "@/components/ll-icons";
import { apiRequest, clearTokens, getAccessToken } from "@/lib/api";
import { redirectToSignIn } from "@/lib/auth";
import { postAuthDestination } from "@/lib/device";

type JoinDetails = {
  provider: "livekit";
  server_url: string;
  room_name: string;
  token: string;
  role: "teacher" | "student";
  teacher_identity?: string;
  can_publish?: boolean;
  lesson: {
    title: string;
    subject_name: string | null;
    starts_at: string;
    duration_minutes: number;
    is_free?: boolean;
    teacher: string;
  };
};

function StreamBar() {
  return (
    <div className="ll-stream-bar">
      <Link className="ll-stream-brand" href="/dashboard" aria-label="LiveLearn home">
        <span aria-hidden="true"><Icon name="book" size={18} /></span>
        <span>LiveLearn</span>
      </Link>
      <span className="ll-stream-pill">
        <i aria-hidden="true" />
        Live classroom
      </span>
    </div>
  );
}

export default function ClassroomPage() {
  const params = useParams<{ lessonId: string }>();
  const router = useRouter();
  const [details, setDetails] = useState<JoinDetails | null>(null);
  const [error, setError] = useState("");
  const [loading, setLoading] = useState(true);

  useEffect(() => {
    if (!getAccessToken()) {
      redirectToSignIn(router, { next: `/classroom/${params.lessonId}` });
      return;
    }
    setLoading(true);
    setError("");
    apiRequest<JoinDetails>(
      `/classrooms/lessons/${params.lessonId}/join-token/`,
      { method: "POST" },
      true
    )
      .then((result) => {
        setDetails(result);
        setLoading(false);
      })
      .catch((err) => {
        const detail = err instanceof Error ? err.message : "";
        if (/token|credential|auth|session|sign in/i.test(detail)) {
          clearTokens();
          redirectToSignIn(router, { reason: "session-expired" });
          return;
        }
        setError(detail || "Unable to join this classroom.");
        setLoading(false);
      });
  }, [params.lessonId, router]);

  if (loading) {
    return (
      <div className="ll-stream">
        <StreamBar />
        <main className="ll-stream-main">
          <div className="ll-stream-stage">
            <div className="ll-stream-orbit">
              <img src="/livelearn-mark-green.svg" alt="" />
            </div>
            <div>
              <p className="ll-stream-kicker">Secure connection</p>
              <h1 className="ll-stream-title">Preparing your classroom</h1>
              <p className="ll-stream-copy">
                Checking your access and warming up the live room. This usually takes a
                few seconds.
              </p>
            </div>
            <div className="ll-stream-progress" role="progressbar" aria-label="Connecting to classroom">
              <span />
            </div>
            <div className="ll-stream-meta">
              <span>Encrypted classroom</span>
              <span>Low-latency video</span>
            </div>
          </div>
        </main>
      </div>
    );
  }

  if (error || !details) {
    return (
      <div className="ll-stream">
        <StreamBar />
        <main className="ll-stream-main">
          <div className="ll-stream-stage">
            <div className="ll-stream-orbit">
              <img src="/livelearn-mark-green.svg" alt="" />
            </div>
            <div>
              <p className="ll-stream-kicker">Classroom unavailable</p>
              <h1 className="ll-stream-title">We couldn&apos;t open this room</h1>
              <p className="ll-stream-copy">
                {error || "This classroom is not available right now."}
              </p>
            </div>
            <div className="ll-stream-actions">
              <Link className="ll-btn ll-btn-primary" href={postAuthDestination()}>
                Back to workspace
                <Icon name="arrow" />
              </Link>
              <Link className="ll-btn ll-btn-secondary" href="/live-lessons">
                Browse live lessons
              </Link>
            </div>
          </div>
        </main>
      </div>
    );
  }

  return (
    <div style={{ minHeight: "100vh" }}>
      <LiveClassroom
        serverUrl={details.server_url}
        token={details.token}
        title={details.lesson.title}
        subject={details.lesson.subject_name || "General meeting"}
        lessonId={params.lessonId}
        isFree={details.lesson.is_free !== false}
        startsAt={details.lesson.starts_at}
        durationMinutes={details.lesson.duration_minutes}
        role={details.role}
        teacherIdentity={details.teacher_identity || details.lesson.teacher}
        onLeave={() => router.push(postAuthDestination())}
      />
    </div>
  );
}
