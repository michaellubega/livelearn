"use client";

import { type FormEvent, useCallback, useEffect, useMemo, useState } from "react";
import Link from "next/link";
import { useRouter } from "next/navigation";
import { apiRequest, clearTokens, getAccessToken } from "@/lib/api";
import m from "./mobile.module.css";

type User = {
  id: string;
  email: string;
  first_name: string;
  last_name: string;
  phone_number?: string;
  role: string;
};

type Lesson = {
  id: string;
  subject: string | null;
  subject_name: string | null;
  is_general_meeting: boolean;
  teacher: string;
  teacher_name: string;
  title: string;
  description: string;
  starts_at: string;
  duration_minutes: number;
  ends_at: string;
  status: string;
  is_public: boolean;
  is_free: boolean;
};

type Subject = { id: string; name: string; code: string };

type Tab = "home" | "classes" | "timetable" | "live" | "profile" | "subscription";

type Filter = "all" | "free" | "paid" | "live";

const JOIN_WINDOW_MS = 15 * 60 * 1000;

function initials(name: string) {
  const parts = name.trim().split(/\s+/).filter(Boolean);
  if (!parts.length) return "L";
  if (parts.length === 1) return parts[0].slice(0, 2).toUpperCase();
  return (parts[0][0] + parts[parts.length - 1][0]).toUpperCase();
}

function endsAt(lesson: Lesson) {
  const value = new Date(lesson.ends_at).getTime();
  return Number.isNaN(value)
    ? new Date(lesson.starts_at).getTime() + lesson.duration_minutes * 60000
    : value;
}

function isJoinable(lesson: Lesson, now: number) {
  if (lesson.status !== "scheduled" || endsAt(lesson) <= now) return false;
  if (lesson.is_general_meeting) return true;
  return now >= new Date(lesson.starts_at).getTime() - JOIN_WINDOW_MS;
}

function isLive(lesson: Lesson, now: number) {
  return isJoinable(lesson, now) && now >= new Date(lesson.starts_at).getTime();
}

function timeLabel(value: string) {
  return new Date(value).toLocaleTimeString([], { hour: "2-digit", minute: "2-digit" });
}

function dayLabel(value: string) {
  return new Date(value).toLocaleDateString([], {
    weekday: "short",
    day: "numeric",
    month: "short",
  });
}

function dateParts(value: string) {
  const date = new Date(value);
  return {
    day: date.getDate(),
    month: date.toLocaleDateString([], { month: "short" }),
  };
}

function Icon({ name, size = 20 }: { name: string; size?: number }) {
  const common = {
    width: size,
    height: size,
    viewBox: "0 0 24 24",
    fill: "none",
    stroke: "currentColor",
    strokeWidth: 1.8,
    strokeLinecap: "round" as const,
    strokeLinejoin: "round" as const,
    "aria-hidden": true,
  };
  switch (name) {
    case "home":
      return (
        <svg {...common}>
          <path d="M3 10.5 12 3l9 7.5V21a1 1 0 0 1-1 1h-5v-6H9v6H4a1 1 0 0 1-1-1z" />
        </svg>
      );
    case "classes":
      return (
        <svg {...common}>
          <path d="M4 5.5A2.5 2.5 0 0 1 6.5 3H20v16H6.5A2.5 2.5 0 0 0 4 21.5z" />
          <path d="M4 5.5v16" />
        </svg>
      );
    case "timetable":
      return (
        <svg {...common}>
          <rect x="3" y="5" width="18" height="16" rx="3" />
          <path d="M8 3v4M16 3v4M3 10h18" />
        </svg>
      );
    case "live":
      return (
        <svg {...common}>
          <circle cx="12" cy="12" r="2.5" />
          <path d="M7.5 7.5a6.4 6.4 0 0 0 0 9M16.5 7.5a6.4 6.4 0 0 1 0 9" />
          <path d="M4.6 4.6a10.5 10.5 0 0 0 0 14.8M19.4 4.6a10.5 10.5 0 0 1 0 14.8" />
        </svg>
      );
    case "profile":
      return (
        <svg {...common}>
          <circle cx="12" cy="8" r="4" />
          <path d="M4.5 21a7.5 7.5 0 0 1 15 0" />
        </svg>
      );
    case "search":
      return (
        <svg {...common}>
          <circle cx="11" cy="11" r="7" />
          <path d="m20 20-3.2-3.2" />
        </svg>
      );
    case "arrow":
      return (
        <svg {...common}>
          <path d="M5 12h14M13 6l6 6-6 6" />
        </svg>
      );
    case "clock":
      return (
        <svg {...common}>
          <circle cx="12" cy="12" r="9" />
          <path d="M12 7v5l3 2" />
        </svg>
      );
    case "users":
      return (
        <svg {...common}>
          <circle cx="9" cy="8" r="3.2" />
          <path d="M3.5 20a5.5 5.5 0 0 1 11 0" />
          <path d="M16 5.5a3 3 0 0 1 0 5.8M17 14.5a5 5 0 0 1 3.5 5.5" />
        </svg>
      );
    case "plus":
      return (
        <svg {...common}>
          <path d="M12 5v14M5 12h14" />
        </svg>
      );
    case "signout":
      return (
        <svg {...common}>
          <path d="M14 4h4a2 2 0 0 1 2 2v12a2 2 0 0 1-2 2h-4" />
          <path d="M10 8l-4 4 4 4M6 12h9" />
        </svg>
      );
    case "spark":
      return (
        <svg {...common}>
          <path d="M12 3l1.8 5.2L19 10l-5.2 1.8L12 17l-1.8-5.2L5 10l5.2-1.8z" />
        </svg>
      );
    default:
      return null;
  }
}

export default function MobileAppPage() {
  const router = useRouter();
  const [user, setUser] = useState<User | null>(null);
  const [lessons, setLessons] = useState<Lesson[]>([]);
  const [subjects, setSubjects] = useState<Subject[]>([]);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState("");
  const [notice, setNotice] = useState("");
  const [tab, setTab] = useState<Tab>("home");
  const [search, setSearch] = useState("");
  const [filter, setFilter] = useState<Filter>("all");
  const [now, setNow] = useState(() => Date.now());
  const [showSignOut, setShowSignOut] = useState(false);
  const [profileEditing, setProfileEditing] = useState(false);
  const [profileSaving, setProfileSaving] = useState(false);
  const [profileError, setProfileError] = useState("");
  const [profileForm, setProfileForm] = useState({ first_name: "", last_name: "", phone_number: "" });
  const [creating, setCreating] = useState(false);
  const [createError, setCreateError] = useState("");
  const [formSubject, setFormSubject] = useState("");
  const [formTopic, setFormTopic] = useState("");
  const [formSubtopic, setFormSubtopic] = useState("");
  const [formGeneral, setFormGeneral] = useState(false);
  const [formDuration, setFormDuration] = useState(60);
  const [formFree, setFormFree] = useState(true);
  const [submitting, setSubmitting] = useState(false);

  useEffect(() => {
    const timer = window.setInterval(() => setNow(Date.now()), 30_000);
    return () => window.clearInterval(timer);
  }, []);

  const loadLessons = useCallback(async () => {
    try {
      const list = await apiRequest<Lesson[]>("/classrooms/lessons/", {}, true);
      setLessons(list);
    } catch {
      setLessons([]);
    }
  }, []);

  useEffect(() => {
    if (!getAccessToken()) {
      setLoading(false);
      return;
    }
    let active = true;
    apiRequest<User>("/auth/me/", {}, true)
      .then(async (account) => {
        if (!active) return;
        setUser(account);
        await loadLessons();
        if (account.role === "lecturer") {
          try {
            const list = await apiRequest<Subject[]>("/classrooms/subjects/");
            if (active) setSubjects(list);
          } catch {
            if (active) setSubjects([]);
          }
        }
      })
      .catch((err) => {
        clearTokens();
        setError(err instanceof Error ? err.message : "Please sign in again.");
      })
      .finally(() => {
        if (active) setLoading(false);
      });
    return () => {
      active = false;
    };
  }, [loadLessons]);

  useEffect(() => {
    if (!notice) return;
    const timer = window.setTimeout(() => setNotice(""), 4500);
    return () => window.clearTimeout(timer);
  }, [notice]);

  const firstName = user?.first_name || user?.email.split("@")[0] || "there";
  const fullName = user
    ? [user.first_name, user.last_name].filter(Boolean).join(" ") || user.email
    : "";
  const isTeacher = user?.role === "lecturer";
  const isAdmin = user?.role === "admin";

  const visibleLessons = useMemo(
    () =>
      lessons
        .filter((lesson) => lesson.status === "scheduled" && endsAt(lesson) > now)
        .sort((a, b) => new Date(a.starts_at).getTime() - new Date(b.starts_at).getTime()),
    [lessons, now]
  );

  const joinableLessons = useMemo(
    () => visibleLessons.filter((lesson) => isJoinable(lesson, now)),
    [visibleLessons, now]
  );

  const liveLessons = useMemo(
    () => visibleLessons.filter((lesson) => isLive(lesson, now)),
    [visibleLessons, now]
  );

  const nextLesson = joinableLessons[0] || visibleLessons[0] || null;

  const todaysLessons = useMemo(() => {
    const today = new Date().toDateString();
    return visibleLessons
      .filter((lesson) => new Date(lesson.starts_at).toDateString() === today)
      .slice(0, 4);
  }, [visibleLessons]);

  const filteredLessons = useMemo(() => {
    let list = visibleLessons;
    const query = search.trim().toLowerCase();
    if (query) {
      list = list.filter((lesson) =>
        [lesson.title, lesson.subject_name, lesson.teacher_name]
          .filter(Boolean)
          .some((value) => String(value).toLowerCase().includes(query))
      );
    }
    if (filter === "free") list = list.filter((lesson) => lesson.is_free);
    if (filter === "paid") list = list.filter((lesson) => !lesson.is_free);
    if (filter === "live") list = list.filter((lesson) => isJoinable(lesson, now));
    return list;
  }, [visibleLessons, search, filter, now]);

  const groupedLessons = useMemo(() => {
    const groups = new Map<string, Lesson[]>();
    for (const lesson of visibleLessons) {
      const key = new Date(lesson.starts_at).toDateString();
      const list = groups.get(key) || [];
      list.push(lesson);
      groups.set(key, list);
    }
    return Array.from(groups.entries()).slice(0, 8);
  }, [visibleLessons]);

  function signOut() {
    clearTokens();
    setUser(null);
    setShowSignOut(false);
    router.replace("/mobile");
  }

  function openProfileEditor() {
    setProfileForm({
      first_name: user?.first_name || "",
      last_name: user?.last_name || "",
      phone_number: user?.phone_number || "",
    });
    setProfileError("");
    setProfileEditing(true);
  }

  async function saveProfile(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    if (!user || profileSaving) return;
    setProfileSaving(true);
    setProfileError("");
    try {
      const updated = await apiRequest<User>("/auth/me/", {
        method: "PATCH",
        body: JSON.stringify({
          first_name: profileForm.first_name.trim(),
          last_name: profileForm.last_name.trim(),
          phone_number: profileForm.phone_number.trim(),
        }),
      }, true);
      setUser(updated);
      setProfileEditing(false);
      setNotice("Profile updated.");
    } catch (err) {
      setProfileError(err instanceof Error ? err.message : "Could not update your profile.");
    } finally {
      setProfileSaving(false);
    }
  }

  function openCreate() {
    setCreateError("");
    setFormSubject(subjects[0]?.id || "");
    setFormTopic("");
    setFormSubtopic("");
    setFormGeneral(subjects.length === 0);
    setFormDuration(60);
    setFormFree(true);
    setCreating(true);
  }

  async function submitLesson() {
    if (submitting) return;
    if (!formGeneral && !formSubject) {
      setCreateError("Choose a subject or start a general meeting.");
      return;
    }
    if (!formGeneral && !formTopic.trim()) {
      setCreateError("Enter the lesson topic.");
      return;
    }
    if (!formGeneral && !formSubtopic.trim()) {
      setCreateError("Enter the lesson subtopic.");
      return;
    }
    setSubmitting(true);
    setCreateError("");
    const topic = formTopic.trim();
    const subtopic = formSubtopic.trim();
    const subjectName = subjects.find((subject) => subject.id === formSubject)?.name || "Subject";
    const title = formGeneral ? "General Meeting" : `${subjectName} Class`;
    try {
      await apiRequest(
        "/classrooms/lessons/",
        {
          method: "POST",
          body: JSON.stringify({
            title,
            description: "",
            subject: formGeneral ? null : formSubject,
            topic: formGeneral ? "" : formTopic.trim(),
            subtopic: formGeneral ? "" : formSubtopic.trim(),
            is_general_meeting: formGeneral,
            is_free: formGeneral ? true : formFree,
            duration_minutes: formDuration,
            starts_at: new Date().toISOString(),
          }),
        },
        true
      );
      setCreating(false);
      await loadLessons();
      setTab("classes");
      setNotice("Your classroom is live. Learners can join now.");
    } catch (err) {
      setCreateError(err instanceof Error ? err.message : "Could not start the lesson.");
    } finally {
      setSubmitting(false);
    }
  }

  if (loading) {
    return (
      <div className={m.loading}>
        <div className={m.spinner} />
      </div>
    );
  }

  if (!user) {
    return (
      <div className={m.welcome}>
        <div className={m.welcomeOrbTop} />
        <div className={m.welcomeOrbSide} />
        <div className={m.welcomeBody}>
          <div className={m.welcomeBrand}>
            <span className={m.brandMark}>
              <img src="/livelearn-mark-green.svg" alt="" />
            </span>
            <span className={m.brandName}>LiveLearn</span>
          </div>
          <div className={m.welcomeHeadlineWrap}>
            <h1 className={m.welcomeHeadline}>
              Learn
              <br />
              live.
            </h1>
          </div>
          <div className={m.welcomePanel}>
            {error && <div className={`${m.notice} ${m.noticeError}`}>{error}</div>}
            <Link href="/login" className={m.gradientButton}>
              Sign in <Icon name="arrow" size={18} />
            </Link>
            <Link href="/register" className={m.secondaryButton}>
              Create account
            </Link>
            <div className={m.poweredBy}>
              Powered by <a href="https://orion13.us" target="_blank" rel="noopener noreferrer">Orion13 ↗</a>
            </div>
          </div>
        </div>
      </div>
    );
  }

  const tabTitles: Record<Tab, string> = {
    home: "Home",
    classes: "Classes",
    timetable: "Timetable",
    live: "Live",
    profile: "Profile",
    subscription: "Subscription",
  };

  return (
    <div className={m.shell}>
      <div className={m.page}>
        <header className={m.topbar}>
          <span className={m.topbarMark}>
            <img src="/livelearn-mark-green.svg" alt="" />
          </span>
          <div className={m.topbarText}>
            <div className={m.topbarTitle}>LiveLearn</div>
            <div className={m.topbarSubtitle}>{tabTitles[tab]}</div>
          </div>
          <button
            type="button"
            className={m.avatarButton}
            onClick={() => setTab("profile")}
            aria-label="Open profile"
          >
            <span className={`${m.avatar} ${m.avatarSm}`} style={{ background: "#176b52" }}>
              {initials(fullName)}
            </span>
          </button>
        </header>

        {notice && <div className={`${m.notice} ${m.noticeSuccess}`}>{notice}</div>}

        {tab === "home" && (
          <>
            <div className={m.greeting}>
              <h1 className={m.greetingTitle}>Hello, {firstName}.</h1>
              <p className={m.greetingText}>
                {isTeacher
                  ? "Ready to teach."
                  : "Ready to learn?"}
              </p>
            </div>

            {nextLesson ? (
              <section className={m.hero}>
                <div className={m.heroOrbA} />
                <div className={m.heroOrbB} />
                <div className={m.heroTop}>
                  <span className={m.heroEyebrow}>
                    {isJoinable(nextLesson, now) ? "OPEN NOW" : "UP NEXT"}
                  </span>
                  <span className={m.heroStatus}>
                    {isJoinable(nextLesson, now) ? "Joinable" : dayLabel(nextLesson.starts_at)}
                  </span>
                </div>
                <h2 className={m.heroTitle}>{nextLesson.title}</h2>
                <p className={m.heroMeta}>
                  {nextLesson.subject_name || "General meeting"} ·{" "}
                  {timeLabel(nextLesson.starts_at)} · {nextLesson.duration_minutes} min
                </p>
                {isJoinable(nextLesson, now) ? (
                  <Link className={m.heroButton} href={`/classroom/${nextLesson.id}`}>
                    {isLive(nextLesson, now) ? "Join live classroom →" : "Open classroom →"}
                  </Link>
                ) : isTeacher ? (
                  <button type="button" className={m.heroButton} onClick={openCreate}>
                    Start a lesson →
                  </button>
                ) : (
                  <button
                    type="button"
                    className={m.heroButton}
                    onClick={() => setTab("classes")}
                  >
                    Browse classes →
                  </button>
                )}
              </section>
            ) : (
              <section className={m.hero}>
                <div className={m.heroOrbA} />
                <div className={m.heroOrbB} />
                <div className={m.heroTop}>
                  <span className={m.heroEyebrow}>LIVELEARN</span>
                  <span className={m.heroStatus}>{isTeacher ? "TEACHER" : "LEARNER"}</span>
                </div>
                <h2 className={m.heroTitle}>
                  {isTeacher ? "Start a class." : "No classes yet."}
                </h2>
                <p className={m.heroMeta}>
                  {isTeacher
                    ? "Start a subject class or general meeting."
                    : "New classes show here."}
                </p>
                {isTeacher ? (
                  <button type="button" className={m.heroButton} onClick={openCreate}>
                    Start a lesson →
                  </button>
                ) : (
                  <button type="button" className={m.heroButton} onClick={() => setTab("classes")}>
                    Explore classes →
                  </button>
                )}
              </section>
            )}

            <div className={m.actionGrid}>
              {isTeacher ? (
                <button type="button" className={m.actionCard} onClick={openCreate}>
                  <span
                    className={m.actionIcon}
                    style={{ background: "#e8f1eb", color: "#176b52" }}
                  >
                    <Icon name="plus" />
                  </span>
                  <span className={m.actionText}>
                    <span className={m.actionTitle}>Start a lesson</span>

                  </span>
                </button>
              ) : (
                <button type="button" className={m.actionCard} onClick={() => setTab("live")}>
                  <span
                    className={m.actionIcon}
                    style={{ background: "#e8f1eb", color: "#176b52" }}
                  >
                    <Icon name="live" />
                  </span>
                  <span className={m.actionText}>
                    <span className={m.actionTitle}>Join a class</span>

                  </span>
                </button>
              )}
              <button type="button" className={m.actionCard} onClick={() => setTab("classes")}>
                <span
                  className={m.actionIcon}
                  style={{ background: "#eef6d9", color: "#4f6b12" }}
                >
                  <Icon name="classes" />
                </span>
                <span className={m.actionText}>
                  <span className={m.actionTitle}>Classes</span>

                </span>
              </button>
              <button
                type="button"
                className={m.actionCard}
                onClick={() => setTab("timetable")}
              >
                <span
                  className={m.actionIcon}
                  style={{ background: "#e7f0f5", color: "#245d7a" }}
                >
                  <Icon name="timetable" />
                </span>
                <span className={m.actionText}>
                  <span className={m.actionTitle}>Timetable</span>

                </span>
              </button>
              {!isTeacher && (
                <button type="button" className={m.actionCard} onClick={() => setTab("subscription")}>
                  <span
                    className={m.actionIcon}
                    style={{ background: "#f4ecfb", color: "#6b3f9e" }}
                  >
                    <Icon name="spark" />
                  </span>
                  <span className={m.actionText}>
                    <span className={m.actionTitle}>Subscription</span>

                  </span>
                </button>
              )}
            </div>

            <section>
              <div className={m.sectionHeader}>
                <span className={m.sectionTitle}>Today&apos;s classes</span>
                <button
                  type="button"
                  className={m.sectionAction}
                  onClick={() => setTab("timetable")}
                >
                  See all
                </button>
              </div>
              <div style={{ display: "grid", gap: 10, marginTop: 12 }}>
                {todaysLessons.length ? (
                  todaysLessons.map((lesson) => (
                    <LessonRow key={lesson.id} lesson={lesson} now={now} />
                  ))
                ) : (
                  <div className={m.empty}>
                    <span
                      className={m.emptyIcon}
                      style={{ background: "#e8f1eb", color: "#176b52" }}
                    >
                      <Icon name="timetable" size={24} />
                    </span>
                    <h3 className={m.emptyTitle}>Nothing scheduled today</h3>
                    <p className={m.emptyText}>

                    </p>
                  </div>
                )}
              </div>
            </section>

          </>
        )}

        {!isTeacher && tab === "subscription" && (
          <>
            <div className={m.heading}>
              <button type="button" className={m.smallButton} onClick={() => setTab("profile")}>← Profile</button>
              <h1 className={m.headingTitle}>Subscription</h1>
            </div>
            <section className={m.card}>
              <div className={m.fieldLabel}>PAID CLASS ACCESS</div>
              <div className={m.actionGrid} style={{ marginTop: 14 }}>
                <div className={m.actionCard} style={{ border: "1px solid #dfe8df" }}>
                  <span className={m.actionText}><span className={m.actionTitle}>1 month</span></span>
                  <strong>UGX 50,000</strong>
                </div>
                <div className={m.actionCard} style={{ border: "1px solid #dfe8df" }}>
                  <span className={m.actionText}><span className={m.actionTitle}>2 months</span></span>
                  <strong>UGX 100,000</strong>
                </div>
              </div>
            </section>
            <section className={m.card} style={{ marginTop: 14 }}>
              <div className={m.fieldLabel}>MOBILE MONEY</div>
              <h2 className={m.lessonCardTitle} style={{ marginTop: 10 }}>0788996041</h2>
              <p className={m.lessonMetaRow}>NTWARANE GIDEON</p>
              <div className={m.divider} />
              <p className={m.lessonMetaRow}>Use your full name as reference. Send proof to your teacher.</p>
              <p className={m.lessonMetaRow} style={{ fontWeight: 700 }}>Never share your PIN.</p>
            </section>
          </>
        )}

        {tab === "classes" && (
          <>
            <div className={m.heading}>
              <h1 className={m.headingTitle}>Classes</h1>
              <p className={m.headingSub}>

              </p>
            </div>
            <div className={m.searchWrap}>
              <span className={m.searchIcon}>
                <Icon name="search" size={18} />
              </span>
              <input
                className={m.searchInput}
                value={search}
                onChange={(event) => setSearch(event.target.value)}
                placeholder="Search classes or teachers"
              />
              {search && (
                <button
                  type="button"
                  className={m.searchClear}
                  onClick={() => setSearch("")}
                  aria-label="Clear search"
                >
                  ✕
                </button>
              )}
            </div>
            <div className={m.filterRow}>
              {(["all", "free", "paid", "live"] as Filter[]).map((value) => (
                <button
                  key={value}
                  type="button"
                  className={`${m.filterPill} ${filter === value ? m.filterPillActive : ""}`}
                  onClick={() => setFilter(value)}
                >
                  {value === "all"
                    ? "All"
                    : value === "free"
                      ? "Free"
                      : value === "paid"
                        ? "Subscribers"
                        : "Live now"}
                </button>
              ))}
            </div>
            <div className={m.listCountRow}>
              <span className={m.listCount}>
                {filteredLessons.length} {filteredLessons.length === 1 ? "class" : "classes"}
              </span>
              <span className={m.listSort}></span>
            </div>
            <div style={{ display: "grid", gap: 12 }}>
              {filteredLessons.length ? (
                filteredLessons.map((lesson) => (
                  <LessonCard key={lesson.id} lesson={lesson} now={now} />
                ))
              ) : (
                <div className={m.empty}>
                  <span
                    className={m.emptyIcon}
                    style={{ background: "#e8f1eb", color: "#176b52" }}
                  >
                    <Icon name="classes" size={24} />
                  </span>
                  <h3 className={m.emptyTitle}>No classes found</h3>
                  <p className={m.emptyText}>

                  </p>
                  <button
                    type="button"
                    className={m.emptyButton}
                    onClick={() => {
                      setSearch("");
                      setFilter("all");
                    }}
                  >
                    Clear filters
                  </button>
                </div>
              )}
            </div>
          </>
        )}

        {tab === "timetable" && (
          <>
            <div className={m.heading}>
              <h1 className={m.headingTitle}>Timetable</h1>
              <p className={m.headingSub}></p>
            </div>
            {groupedLessons.length ? (
              groupedLessons.map(([key, list]) => (
                <section key={key}>
                  <div className={m.sectionHeader}>
                    <span className={m.sectionTitle}>{dayLabel(list[0].starts_at)}</span>
                    <span className={m.sectionAction}>{list.length} classes</span>
                  </div>
                  <div style={{ display: "grid", gap: 10, marginTop: 10 }}>
                    {list.map((lesson) => (
                      <LessonRow key={lesson.id} lesson={lesson} now={now} />
                    ))}
                  </div>
                </section>
              ))
            ) : (
              <div className={m.empty}>
                <span
                  className={m.emptyIcon}
                  style={{ background: "#e8f1eb", color: "#176b52" }}
                >
                  <Icon name="timetable" size={24} />
                </span>
                <h3 className={m.emptyTitle}>Your timetable is clear</h3>
                <p className={m.emptyText}></p>
                <button
                  type="button"
                  className={m.emptyButton}
                  onClick={() => setTab("classes")}
                >
                  Browse classes
                </button>
              </div>
            )}
          </>
        )}

        {tab === "live" && (
          <>
            <div className={m.heading}>
              <h1 className={m.headingTitle}>Live</h1>
              <p className={m.headingSub}>Opens 15 minutes before class.</p>
            </div>

            {liveLessons.length ? (
              liveLessons.map((lesson) => (
                <div key={lesson.id} className={m.liveBanner}>
                  <span className={m.liveBannerIcon}>
                    <Icon name="live" size={20} />
                  </span>
                  <div className={m.liveBannerText}>
                    <span className={m.liveBannerEyebrow}>
                      <span className={m.liveDot} /> LIVE NOW
                    </span>
                    <div className={m.liveBannerTitle}>{lesson.title}</div>
                  </div>
                  <Link className={m.heroButton} href={`/classroom/${lesson.id}`}>
                    Join
                  </Link>
                </div>
              ))
            ) : (
              <div className={m.liveEmpty}>
                <span className={m.liveEmptyIcon}>
                  <Icon name="live" size={26} />
                </span>
                <h3 className={m.liveEmptyTitle}>No live classes.</h3>
                <p className={m.liveEmptyText}>

                </p>
                <button
                  type="button"
                  className={m.liveEmptyButton}
                  onClick={() => setTab("classes")}
                >
                  Browse upcoming classes
                </button>
              </div>
            )}

            <section>
              <div className={m.sectionHeader}>
                <span className={m.sectionTitle}>Opening soon</span>
                <button
                  type="button"
                  className={m.sectionAction}
                  onClick={() => setTab("timetable")}
                >
                  Timetable
                </button>
              </div>
              <div style={{ display: "grid", gap: 10, marginTop: 12 }}>
                {visibleLessons.filter((lesson) => !isJoinable(lesson, now)).length ? (
                  visibleLessons
                    .filter((lesson) => !isJoinable(lesson, now))
                    .slice(0, 5)
                    .map((lesson) => (
                      <LessonRow key={lesson.id} lesson={lesson} now={now} />
                    ))
                ) : (
                  <div className={m.empty}>
                    <span
                      className={m.emptyIcon}
                      style={{ background: "#e8f1eb", color: "#176b52" }}
                    >
                      <Icon name="clock" size={24} />
                    </span>
                    <h3 className={m.emptyTitle}>Nothing opening soon</h3>
                    <p className={m.emptyText}>

                    </p>
                  </div>
                )}
              </div>
            </section>
          </>
        )}

        {tab === "profile" && (
          <>
            {profileEditing ? (
              <>
                <div className={m.heading}>
                  <h1 className={m.headingTitle}>Edit profile</h1>
                  <p className={m.headingSub}></p>
                </div>
                {profileError && <div className={`${m.notice} ${m.noticeError}`} role="alert">{profileError}</div>}
                <form className={`${m.card} ${m.profileEditForm}`} onSubmit={saveProfile}>
                  <label className={m.field}>
                    <span className={m.fieldLabel}>First name</span>
                    <input className={m.fieldInput} autoComplete="given-name" value={profileForm.first_name} onChange={(event) => setProfileForm((current) => ({ ...current, first_name: event.target.value }))} />
                  </label>
                  <label className={m.field}>
                    <span className={m.fieldLabel}>Last name</span>
                    <input className={m.fieldInput} autoComplete="family-name" value={profileForm.last_name} onChange={(event) => setProfileForm((current) => ({ ...current, last_name: event.target.value }))} />
                  </label>
                  <label className={m.field}>
                    <span className={m.fieldLabel}>Phone number</span>
                    <input className={m.fieldInput} type="tel" autoComplete="tel" required value={profileForm.phone_number} onChange={(event) => setProfileForm((current) => ({ ...current, phone_number: event.target.value }))} placeholder="e.g. +256 700 000 000" />
                  </label>
                  <label className={m.field}>
                    <span className={m.fieldLabel}>Email address</span>
                    <input className={m.fieldInput} type="email" value={user.email} disabled />
                  </label>
                  <div className={m.profileEditActions}>
                    <button className={m.secondaryButton} type="button" onClick={() => setProfileEditing(false)}>Cancel</button>
                    <button className={m.primaryButton} type="submit" disabled={profileSaving}>{profileSaving ? "Saving…" : "Save changes"}</button>
                  </div>
                </form>
              </>
            ) : (
              <>
            <div className={m.heading}>
              <h1 className={m.headingTitle}>Profile</h1>
              <p className={m.headingSub}></p>
            </div>
            <section className={m.profileHero}>
              <div className={m.profileHeroOrb} />
              <div className={m.profileRow}>
                <span className={m.profileAvatarRing}>
                  <span
                    className={`${m.avatar} ${m.avatarLg}`}
                    style={{ background: "#176b52" }}
                  >
                    {initials(fullName)}
                  </span>
                </span>
                <div className={m.profileInfo}>
                  <div className={m.profileName}>{fullName}</div>
                  <div className={m.profileEmail}>{user.email}</div>
                  <span className={m.roleBadge}>
                    {isAdmin ? "Administrator" : isTeacher ? "Teacher" : "Student"}
                  </span>
                </div>
              </div>
            </section>

            <section className={m.card}>
              <div className={m.infoLine}>
                <span className={m.infoIcon}>
                  <Icon name="profile" size={18} />
                </span>
                <span className={m.infoText}>
                  <span className={m.infoLabel}>ACCOUNT</span>
                  <span className={m.infoValue}>{fullName}</span>
                </span>
              </div>
              <div className={m.divider} />
              <div className={m.infoLine}>
                <span className={m.infoIcon}>
                  <Icon name="arrow" size={18} />
                </span>
                <span className={m.infoText}>
                  <span className={m.infoLabel}>EMAIL</span>
                  <span className={m.infoValue}>{user.email}</span>
                </span>
              </div>
              <div className={m.divider} />
              <div className={m.infoLine}>
                <span className={m.infoIcon}>
                  <Icon name="users" size={18} />
                </span>
                <span className={m.infoText}>
                  <span className={m.infoLabel}>ROLE</span>
                  <span className={m.infoValue}>
                    {isAdmin ? "Administrator" : isTeacher ? "Teacher" : "Student"}
                  </span>
                </span>
              </div>
            </section>

            <div className={m.actionGrid}>
              <button type="button" className={m.actionCard} onClick={openProfileEditor}>
                <span
                  className={m.actionIcon}
                  style={{ background: "#e8f1eb", color: "#176b52" }}
                >
                  <Icon name="profile" />
                </span>
                <span className={m.actionText}>
                  <span className={m.actionTitle}>Edit profile</span>

                </span>
              </button>
              {!isTeacher && (
                <button type="button" className={m.actionCard} onClick={() => setTab("subscription")}>
                  <span
                    className={m.actionIcon}
                    style={{ background: "#f4ecfb", color: "#6b3f9e" }}
                  >
                    <Icon name="spark" />
                  </span>
                  <span className={m.actionText}>
                    <span className={m.actionTitle}>Subscription</span>

                  </span>
                </button>
              )}
            </div>

            <button
              type="button"
              className={m.signOutCard}
              onClick={() => setShowSignOut(true)}
            >
              <span className={m.signOutIcon}>
                <Icon name="signout" size={18} />
              </span>
              <span className={m.signOutText}>
                <span className={m.signOutTitle}>Sign out</span>
                <span className={m.signOutSub}>End this session on this device.</span>
              </span>
            </button>
              </>
            )}
          </>
        )}
        <div className={m.poweredBy}>
          Powered by <a href="https://orion13.us" target="_blank" rel="noopener noreferrer">Orion13 ↗</a>
        </div>
      </div>

      <div className={m.bottomBar}>
        <nav className={m.bottomNav} aria-label="Main navigation">
          {(
            [
              ["home", "Home", "home"],
              ["classes", "Classes", "classes"],
              ["timetable", "Timetable", "timetable"],
              ["live", "Live", "live"],
              ["profile", "Profile", "profile"],
            ] as [Tab, string, string][]
          ).map(([value, label, icon]) => (
            <button
              key={value}
              type="button"
              className={`${m.navItem} ${tab === value || (tab === "subscription" && value === "profile") ? m.navItemActive : ""}`}
              onClick={() => {
                setTab(value);
                if (value !== "profile") setProfileEditing(false);
              }}
            >
              <span className={m.navPill}>
                <Icon name={icon} size={19} />
              </span>
              {label}
            </button>
          ))}
        </nav>
      </div>

      {creating && (
        <div className={m.dialogBackdrop} role="dialog" aria-modal="true" aria-labelledby="create-lesson-title">
          <div className={`${m.dialog} ${m.lessonComposer}`}>
            <div className={m.lessonComposerHeader}>
              <span className={m.lessonComposerMark}><Icon name="live" size={20} /></span>
              <div className={m.lessonComposerHeading}>
                <span className={m.lessonComposerEyebrow}>TEACHER STUDIO</span>
                <h2 id="create-lesson-title" className={m.lessonComposerTitle}>Start a lesson</h2>
              </div>
              <button type="button" className={m.lessonComposerClose} onClick={() => setCreating(false)} disabled={submitting} aria-label="Close">×</button>
            </div>
            {createError && <div className={`${m.notice} ${m.noticeError}`} role="alert">{createError}</div>}
            <div className={m.lessonComposerFields}>
              <section className={m.composerSection}>
                <span className={m.composerSectionLabel}>Class type</span>
                <div className={m.composerOptionGrid}>
                  <button type="button" className={`${m.composerOption} ${!formGeneral ? m.composerOptionActive : ""}`} aria-pressed={!formGeneral} disabled={!subjects.length} onClick={() => setFormGeneral(false)}>Subject class</button>
                  <button type="button" className={`${m.composerOption} ${formGeneral ? m.composerOptionActive : ""}`} aria-pressed={formGeneral} onClick={() => setFormGeneral(true)}>General meeting</button>
                </div>
              </section>
              {!formGeneral && (
                <>
                  <label className={m.field}>
                    <span className={m.fieldLabel}>Subject</span>
                    <select className={m.fieldInput} value={formSubject} onChange={(event) => setFormSubject(event.target.value)} required>
                      {subjects.map((subject) => <option key={subject.id} value={subject.id}>{subject.name}</option>)}
                    </select>
                  </label>
                  <label className={m.field}>
                    <span className={m.fieldLabel}>Topic</span>
                    <input className={m.fieldInput} value={formTopic} onChange={(event) => setFormTopic(event.target.value)} maxLength={160} placeholder="e.g. Algebra" required />
                  </label>
                  <label className={m.field}>
                    <span className={m.fieldLabel}>Subtopic</span>
                    <input className={m.fieldInput} value={formSubtopic} onChange={(event) => setFormSubtopic(event.target.value)} maxLength={180} placeholder="e.g. Quadratic equations" required />
                  </label>
                  <section className={m.composerSection}>
                    <span className={m.composerSectionLabel}>Who can join?</span>
                    <div className={m.composerOptionGrid}>
                      <button type="button" className={`${m.composerOption} ${formFree ? m.composerOptionActive : ""}`} aria-pressed={formFree} onClick={() => setFormFree(true)}>Everyone</button>
                      <button type="button" className={`${m.composerOption} ${!formFree ? m.composerOptionActive : ""}`} aria-pressed={!formFree} onClick={() => setFormFree(false)}>Subscribers</button>
                    </div>
                  </section>
                </>
              )}
              <section className={m.composerSection}>
                <span className={m.composerSectionLabel}>Duration</span>
                <div className={m.durationChoiceGrid} role="group" aria-label="Lesson duration">
                  {[15, 30, 45, 60, 90, 120, 180].map((minutes) => (
                    <button key={minutes} type="button" className={`${m.durationChoice} ${formDuration === minutes ? m.durationChoiceActive : ""}`} aria-pressed={formDuration === minutes} onClick={() => setFormDuration(minutes)}>{minutes} min</button>
                  ))}
                </div>
              </section>
            </div>
            <div className={m.dialogActions}>
              <button type="button" className={`${m.dialogButton} ${m.dialogCancel}`} onClick={() => setCreating(false)} disabled={submitting}>Cancel</button>
              <button type="button" className={`${m.dialogButton} ${m.dialogConfirm} ${m.lessonComposerSubmit}`} onClick={() => void submitLesson()} disabled={submitting}>{submitting ? "Starting…" : "Start lesson"}</button>
            </div>
          </div>
        </div>
      )}

      {showSignOut && (
        <div className={m.dialogBackdrop} role="dialog" aria-modal="true">
          <div className={m.dialog}>
            <h2 className={m.dialogTitle}>Sign out?</h2>
            <p className={m.dialogText}>
              You will need to sign in again to join your classes on this device.
            </p>
            <div className={m.dialogActions}>
              <button
                type="button"
                className={`${m.dialogButton} ${m.dialogCancel}`}
                onClick={() => setShowSignOut(false)}
              >
                Cancel
              </button>
              <button
                type="button"
                className={`${m.dialogButton} ${m.dialogConfirm}`}
                onClick={signOut}
              >
                Sign out
              </button>
            </div>
          </div>
        </div>
      )}
    </div>
  );
}

function LessonRow({ lesson, now }: { lesson: Lesson; now: number }) {
  const parts = dateParts(lesson.starts_at);
  const joinable = isJoinable(lesson, now);
  const live = isLive(lesson, now);
  return (
    <Link href={`/classroom/${lesson.id}`} className={m.lessonRow}>
      <span
        className={m.dateBlock}
        style={{
          background: joinable ? "#e8f1eb" : "#f2f4f1",
          color: joinable ? "#176b52" : "#65746d",
        }}
      >
        <span className={m.dateDay}>{parts.day}</span>
        <span className={m.dateMonth}>{parts.month}</span>
      </span>
      <span className={m.lessonRowBody}>
        <span className={m.lessonSubject}>
          {lesson.subject_name || "General meeting"}
        </span>
        <span className={m.lessonRowTitle}>{lesson.title}</span>
        <span className={m.lessonRowMeta}>
          {timeLabel(lesson.starts_at)} · {lesson.duration_minutes} min ·{" "}
          {lesson.is_free ? "Free" : "Subscribers"}
        </span>
      </span>
      <span className={m.rowArrow} style={{ color: live ? "#176b52" : "#8a968e" }}>
        {live ? <span className={m.liveDot} /> : <Icon name="arrow" size={18} />}
      </span>
    </Link>
  );
}

function LessonCard({ lesson, now }: { lesson: Lesson; now: number }) {
  const joinable = isJoinable(lesson, now);
  const live = isLive(lesson, now);
  return (
    <article className={`${m.lessonCard} ${live ? m.lessonCardLive : ""}`}>
      <div className={m.lessonCardTop}>
        <span
          className={m.subjectBadge}
          style={{ background: "#e8f1eb", color: "#176b52" }}
        >
          {lesson.subject_name || "General meeting"}
        </span>
        <span
          className={`${m.statusPill} ${joinable ? m.statusPillLive : ""}`}
        >
          {live ? (
            <>
              <span className={m.liveDot} /> Live now
            </>
          ) : joinable ? (
            "Open now"
          ) : (
            "Upcoming"
          )}
        </span>
      </div>
      <h3 className={m.lessonCardTitle}>{lesson.title}</h3>
      <div className={m.lessonMetaRow}>
        <Icon name="clock" size={15} />
        {dayLabel(lesson.starts_at)} · {timeLabel(lesson.starts_at)} ·{" "}
        {lesson.duration_minutes} min
      </div>
      <div className={m.lessonMetaRow}>
        <Icon name="users" size={15} />
        {lesson.teacher_name}
      </div>
      <div className={m.lessonCardFooter}>
        <span
          className={`${m.lessonFooterState} ${joinable ? m.lessonFooterStateLive : ""}`}
        >
          {lesson.is_free ? "FREE" : "SUBSCRIBERS"}
        </span>
        <Link
          href={`/classroom/${lesson.id}`}
          className={`${m.smallButton} ${joinable ? m.smallButtonFilled : ""}`}
        >
          {joinable ? (live ? "Join now" : "Open classroom") : "View class"}
        </Link>
      </div>
    </article>
  );
}
