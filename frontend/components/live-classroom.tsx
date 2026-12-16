"use client";

import {
  useCallback,
  useEffect,
  useMemo,
  useRef,
  useState,
} from "react";
import {
  LiveKitRoom,
  RoomAudioRenderer,
  useConnectionState,
  useLocalParticipant,
  useParticipants,
  useRoomContext,
  useTracks,
  VideoTrack,
} from "@livekit/components-react";
import type { TrackReference } from "@livekit/components-react";
import {
  RoomEvent,
  DisconnectReason,
  Track,
  type Participant,
  type Room,
} from "livekit-client";
import { apiRequest, getAccessToken } from "@/lib/api";
import Calculator from "./calculator";
import FeedbackWidget from "./feedback-widget";
import s from "./live-classroom.module.css";

type ClassroomRole = "teacher" | "student";

export type LiveClassroomProps = {
  serverUrl: string;
  token: string;
  title: string;
  subject: string;
  lessonId: string;
  role: ClassroomRole;
  teacherIdentity: string;
  guest?: boolean;
  isFree?: boolean;
  /** Scheduled start of the lesson (ISO string). Enables the remaining-time clock. */
  startsAt?: string;
  /** Scheduled lesson length in minutes. */
  durationMinutes?: number;
  onLeave: () => void;
};

type ChatMessage = {
  id: string;
  kind: "public" | "private" | "announcement";
  text: string;
  sender_id: string;
  sender_name: string;
  sender_role: ClassroomRole;
  recipient_id: string | null;
  recipient_name: string | null;
  created_at: string;
  is_mine: boolean;
};

type HandRaise = {
  user_id: string;
  name: string;
  raised_at: string;
  acknowledged: boolean;
  is_mine: boolean;
};

type Panel = "chat" | "people" | "library" | null;
type ComposerMode = "public" | "private" | "announcement";

type LibraryBook = {
  id: string;
  title: string;
  author: string;
  description: string;
  subject: string | null;
  subject_name: string | null;
  teacher_name: string;
  original_name: string;
  content_type: string;
  file_size: number;
  created_at: string;
};

function initials(name: string) {
  const parts = name.trim().split(/\s+/).filter(Boolean);
  if (!parts.length) return "?";
  if (parts.length === 1) return parts[0].slice(0, 2).toUpperCase();
  return (parts[0][0] + parts[parts.length - 1][0]).toUpperCase();
}

function displayName(participant: Participant) {
  return participant.name || participant.identity;
}



function isGuestIdentity(identity: string) {
  return identity.startsWith("guest-") || identity.startsWith("science-hub-");
}

function formatTime(value: string) {
  const date = new Date(value);
  if (Number.isNaN(date.getTime())) return "";
  return date.toLocaleTimeString([], { hour: "2-digit", minute: "2-digit" });
}

// "01:24:09" for lessons longer than an hour, otherwise "24:09".
function formatRemaining(ms: number) {
  const total = Math.max(0, Math.floor(ms / 1000));
  const hours = Math.floor(total / 3600);
  const minutes = Math.floor((total % 3600) / 60);
  const seconds = total % 60;
  const pad = (value: number) => String(value).padStart(2, "0");
  return hours > 0 ? `${hours}:${pad(minutes)}:${pad(seconds)}` : `${minutes}:${pad(seconds)}`;
}

function formatBytes(bytes: number) {
  if (!bytes) return "0 KB";
  if (bytes < 1024 * 1024) return `${Math.max(1, Math.round(bytes / 1024))} KB`;
  return `${(bytes / (1024 * 1024)).toFixed(1)} MB`;
}

function isImageBook(book: LibraryBook | null) {
  return Boolean(book?.content_type?.startsWith("image/"));
}

export default function LiveClassroom(props: LiveClassroomProps) {
  const [mounted, setMounted] = useState(false);
  useEffect(() => setMounted(true), []);
  useEffect(() => {
    const viewport = window.visualViewport;
    const syncVisibleViewport = () => {
      const height = viewport?.height ?? window.innerHeight;
      const offsetTop = viewport?.offsetTop ?? 0;
      document.documentElement.style.setProperty("--ll-visual-height", `${height}px`);
      document.documentElement.style.setProperty("--ll-visual-offset-top", `${offsetTop}px`);
    };
    syncVisibleViewport();
    viewport?.addEventListener("resize", syncVisibleViewport);
    viewport?.addEventListener("scroll", syncVisibleViewport);
    window.addEventListener("resize", syncVisibleViewport);
    return () => {
      viewport?.removeEventListener("resize", syncVisibleViewport);
      viewport?.removeEventListener("scroll", syncVisibleViewport);
      window.removeEventListener("resize", syncVisibleViewport);
      document.documentElement.style.removeProperty("--ll-visual-height");
      document.documentElement.style.removeProperty("--ll-visual-offset-top");
    };
  }, []);
  if (!mounted) return <div className={s.loading}>Preparing your classroom…</div>;
  return (
    <LiveKitRoom
      serverUrl={props.serverUrl}
      token={props.token}
      connect
      audio={false}
      video={false}
      options={{ adaptiveStream: true, dynacast: true, audioCaptureDefaults: { echoCancellation: true, noiseSuppression: true, autoGainControl: true, channelCount: 1 } }}
      className={s.shell}
      data-lk-theme="default"
    >
      <ClassroomRoom {...props} />
    </LiveKitRoom>
  );
}

function ClassroomRoom({
  lessonId,
  role,
  teacherIdentity,
  title,
  subject,
  guest = false,
  isFree = true,
  startsAt,
  durationMinutes,
  onLeave,
}: LiveClassroomProps) {
  const room = useRoomContext() as Room;
  const connectionState = useConnectionState();
  const participants = useParticipants();
  const { localParticipant } = useLocalParticipant();
  const tracks = useTracks(
    [Track.Source.Camera, Track.Source.ScreenShare]
  ).filter((track): track is TrackReference => Boolean(track.publication && track.publication.isSubscribed));

  const [panel, setPanel] = useState<Panel>(null);
  const [selectedIdentity, setSelectedIdentity] = useState<string | null>(null);
  const [messages, setMessages] = useState<ChatMessage[]>([]);
  const [conversationEnabled, setConversationEnabled] = useState(true);
  const [updatingConversations, setUpdatingConversations] = useState(false);
  const [hands, setHands] = useState<HandRaise[]>([]);
  const [subscribedParticipantIds, setSubscribedParticipantIds] = useState<Set<string>>(new Set());
  const [hasSubscriptionAccess, setHasSubscriptionAccess] = useState<boolean | null>(null);
  const [draft, setDraft] = useState("");
  const [mode, setMode] = useState<ComposerMode>("public");
  const [recipientId, setRecipientId] = useState("");
  const [sending, setSending] = useState(false);
  const [endingLesson, setEndingLesson] = useState(false);
  const [screenStageFullscreen, setScreenStageFullscreen] = useState(false);
  const stageRef = useRef<HTMLDivElement | null>(null);
  const [notice, setNotice] = useState("");
  const [noticeTone, setNoticeTone] = useState<"info" | "error" | "warn">("info");
  const [unread, setUnread] = useState(0);
  const [audioBlocked, setAudioBlocked] = useState(false);
  const [showReactionPicker, setShowReactionPicker] = useState(false);
  const [reactionFeed, setReactionFeed] = useState<{ emoji: string; name: string; id: number }[]>([]);
  const [screenShareMessage, setScreenShareMessage] = useState<{ sender: string; text: string; id: number } | null>(null);
  const [inviteVisible, setInviteVisible] = useState(false);
  // Students join with publishing permission already granted. Their mic stays
  // muted until they choose to turn it on.
  const [participation, setParticipation] = useState<"viewer" | "participating">("participating");
  const [cameraFacing, setCameraFacing] = useState<"user" | "environment">("user");
  const [speakerView, setSpeakerView] = useState(false);
  const [remainingMs, setRemainingMs] = useState<number | null>(null);
  const [timeNotice, setTimeNotice] = useState<string | null>(null);
  const timerNoticesRef = useRef<Set<number>>(new Set());
  const [calculatorOpen, setCalculatorOpen] = useState(false);
  const [sharedBook, setSharedBook] = useState<LibraryBook | null>(null);
  const [localBook, setLocalBook] = useState<LibraryBook | null>(null);
  const [bookOpen, setBookOpen] = useState(false);
  const [libraryBooks, setLibraryBooks] = useState<LibraryBook[]>([]);
  const [librarySearch, setLibrarySearch] = useState("");
  const [libraryLoading, setLibraryLoading] = useState(false);
  const [libraryNotice, setLibraryNotice] = useState("");
  const [uploadingBook, setUploadingBook] = useState(false);
  const [uploadTitle, setUploadTitle] = useState("");
  const [uploadAuthor, setUploadAuthor] = useState("");
  const [uploadDescription, setUploadDescription] = useState("");
  const [uploadFile, setUploadFile] = useState<File | null>(null);
  const [bookFileUrl, setBookFileUrl] = useState<string | null>(null);
  const [bookFileLoading, setBookFileLoading] = useState(false);
  const [bookFileError, setBookFileError] = useState("");
  const [bookFileBookId, setBookFileBookId] = useState<string | null>(null);
  const [messageNotice, setMessageNotice] = useState<{ sender: string; text: string; id: number } | null>(null);
  const [namePrompt, setNamePrompt] = useState(false);
  const [nameFirst, setNameFirst] = useState("");
  const [nameLast, setNameLast] = useState("");
  const [nameSaving, setNameSaving] = useState(false);
  const echoHintRef = useRef(false);
  const lastSharedBookIdRef = useRef<string | null>(null);
  const stageBook = localBook || sharedBook;

  const lessonEndsAt = useMemo(() => {
    if (!startsAt) return null;
    const started = new Date(startsAt).getTime();
    if (!Number.isFinite(started)) return null;
    if (!durationMinutes || durationMinutes <= 0) return null;
    return started + durationMinutes * 60_000;
  }, [startsAt, durationMinutes]);

  // Remaining lesson time, refreshed every second while the room is open.
  useEffect(() => {
    if (lessonEndsAt === null) {
      setRemainingMs(null);
      return;
    }
    const tick = () => setRemainingMs(lessonEndsAt - Date.now());
    tick();
    const timer = window.setInterval(tick, 1000);
    return () => window.clearInterval(timer);
  }, [lessonEndsAt]);

  useEffect(() => {
    timerNoticesRef.current = new Set();
    setTimeNotice(null);
  }, [lessonEndsAt]);

  // Remind the host once when 10 minutes remain and again at 5 minutes.
  useEffect(() => {
    if (role !== "teacher" || remainingMs === null) return;
    const minutes = remainingMs / 60_000;
    if (minutes <= 0) return;
    if (minutes <= 5) {
      if (timerNoticesRef.current.has(5)) return;
      timerNoticesRef.current.add(5);
      timerNoticesRef.current.add(10);
      setTimeNotice("5 minutes left in this lesson. Wrap up and let learners know.");
    } else if (minutes <= 10) {
      if (timerNoticesRef.current.has(10)) return;
      timerNoticesRef.current.add(10);
      setTimeNotice("10 minutes left in this lesson.");
    }
  }, [remainingMs, role]);

  useEffect(() => {
    if (!timeNotice) return;
    const timeout = window.setTimeout(() => setTimeNotice(null), 15_000);
    return () => window.clearTimeout(timeout);
  }, [timeNotice]);

  const chatListRef = useRef<HTMLDivElement | null>(null);
  const lastMessageIdRef = useRef<string | null>(null);
  const hasObservedMessageFeedRef = useRef(false);
  const panelRef = useRef<Panel>(null);
  const leavingRef = useRef(false);
  const hasMessagesRef = useRef(false);

  useEffect(() => {
    if (role !== "student") {
      setSubscribedParticipantIds(new Set());
      return;
    }
    if (!participants.length) {
      setSubscribedParticipantIds(new Set());
      return;
    }
    let active = true;
    const refreshSubscriptions = async () => {
      const ids = participants.map((participant) => participant.identity).filter((identity) => /^[0-9a-f-]{36}$/i.test(identity));
      if (!ids.length) {
        if (active) setSubscribedParticipantIds(new Set());
        return;
      }
      const query = ids.map((identity) => `identity=${encodeURIComponent(identity)}`).join("&");
      try {
        const result = await apiRequest<{ subscribed_users: string[] }>(`/classrooms/lessons/${lessonId}/participant-subscriptions/?${query}`, {}, true);
        if (active) setSubscribedParticipantIds(new Set(result.subscribed_users));
      } catch {
        // Keep the last verified badge state if a refresh briefly fails.
      }
    };
    void refreshSubscriptions();
    const timer = window.setInterval(() => void refreshSubscriptions(), 30000);
    return () => {
      active = false;
      window.clearInterval(timer);
    };
  }, [lessonId, participants]);

  useEffect(() => {
    if (role !== "student" || isFree) {
      setHasSubscriptionAccess(true);
      return;
    }
    let active = true;
    apiRequest<{ has_access: boolean; is_vip: boolean }>("/payments/subscription/status/", {}, true)
      .then((status) => {
        if (active) setHasSubscriptionAccess(Boolean(status.has_access || status.is_vip));
      })
      .catch(() => {
        if (active) setHasSubscriptionAccess(false);
      });
    return () => { active = false; };
  }, [role, isFree]);

  useEffect(() => {
    if (role !== "student" || guest) return;
    let active = true;
    apiRequest<{ first_name: string; last_name: string }>("/auth/me/", {}, true)
      .then((me) => {
        if (!active) return;
        if (!me.first_name?.trim() && !me.last_name?.trim()) {
          setNameFirst(me.first_name || "");
          setNameLast(me.last_name || "");
          setNamePrompt(true);
        }
      })
      .catch(() => undefined);
    return () => { active = false; };
  }, [role, guest]);

  const loadLibrary = useCallback(async () => {
    setLibraryLoading(true);
    try {
      const params = new URLSearchParams();
      if (librarySearch.trim()) params.set("search", librarySearch.trim());
      if (role === "teacher") params.set("mine", "1");
      const query = params.toString();
      const result = await apiRequest<{ books: LibraryBook[] }>(
        `/classrooms/books/${query ? `?${query}` : ""}`,
        {},
        true
      );
      setLibraryBooks(result.books || []);
    } catch (error) {
      setLibraryNotice(error instanceof Error ? error.message : "Could not load the library.");
    } finally {
      setLibraryLoading(false);
    }
  }, [librarySearch, role]);

  useEffect(() => {
    if (panel !== "library") return;
    const timeout = window.setTimeout(() => void loadLibrary(), 250);
    return () => window.clearTimeout(timeout);
  }, [panel, loadLibrary]);

  const loadSharedBook = useCallback(async () => {
    try {
      const result = await apiRequest<{ book: LibraryBook | null }>(
        `/classrooms/lessons/${lessonId}/book-share/`,
        {},
        true
      );
      setSharedBook(result.book || null);
    } catch {
      // The shared book is a convenience; keep the last known state on a transient failure.
    }
  }, [lessonId]);

  useEffect(() => {
    if (guest) return;
    void loadSharedBook();
    const timer = window.setInterval(() => void loadSharedBook(), 5000);
    return () => window.clearInterval(timer);
  }, [guest, loadSharedBook]);

  useEffect(() => {
    if (!sharedBook) {
      lastSharedBookIdRef.current = null;
      setBookOpen(false);
      return;
    }
    if (lastSharedBookIdRef.current !== sharedBook.id) {
      lastSharedBookIdRef.current = sharedBook.id;
      setLocalBook(null);
      setBookOpen(true);
    }
  }, [sharedBook]);

  useEffect(() => {
    if (!stageBook || !bookOpen || bookFileBookId === stageBook.id) return;
    let active = true;
    setBookFileLoading(true);
    setBookFileError("");
    setBookFileUrl(null);
    const token = getAccessToken();
    fetch(`/api/backend/classrooms/books/${stageBook.id}/file/`, {
      headers: token ? { Authorization: `Bearer ${token}` } : {},
      cache: "no-store",
    })
      .then(async (response) => {
        if (!response.ok) throw new Error("This book could not be opened.");
        const blob = await response.blob();
        if (!active) return;
        setBookFileUrl(URL.createObjectURL(blob));
        setBookFileBookId(stageBook.id);
      })
      .catch((error) => {
        if (active) setBookFileError(error instanceof Error ? error.message : "This book could not be opened.");
      })
      .finally(() => {
        if (active) setBookFileLoading(false);
      });
    return () => { active = false; };
  }, [stageBook, bookOpen, bookFileBookId]);

  useEffect(() => {
    return () => {
      if (bookFileUrl) URL.revokeObjectURL(bookFileUrl);
    };
  }, [bookFileUrl]);

  useEffect(() => {
    if (!messageNotice) return;
    const timeout = window.setTimeout(() => setMessageNotice(null), 6000);
    return () => window.clearTimeout(timeout);
  }, [messageNotice]);

  const saveName = async () => {
    const first = nameFirst.trim();
    if (!first) {
      showNotice("Enter your first name so your teacher can recognise you.", "warn");
      return;
    }
    setNameSaving(true);
    try {
      await apiRequest(
        "/auth/me/",
        {
          method: "PATCH",
          body: JSON.stringify({ first_name: first, last_name: nameLast.trim() }),
        },
        true
      );
      const updatedName = [first, nameLast.trim()].filter(Boolean).join(" ");
      await localParticipant?.setName(updatedName).catch(() => undefined);
      setNamePrompt(false);
      showNotice("Your name has been saved.");
    } catch (error) {
      showNotice(error instanceof Error ? error.message : "Could not save your name.", "error");
    } finally {
      setNameSaving(false);
    }
  };

  const shareBook = async (book: LibraryBook) => {
    try {
      const result = await apiRequest<{ book: LibraryBook | null }>(
        `/classrooms/lessons/${lessonId}/book-share/`,
        { method: "POST", body: JSON.stringify({ book_id: book.id }) },
        true
      );
      setSharedBook(result.book);
      setLocalBook(null);
      setBookOpen(true);
      setLibraryNotice(`“${book.title}” is now on the classroom screen.`);
    } catch (error) {
      setLibraryNotice(error instanceof Error ? error.message : "Could not share that book.");
    }
  };

  const stopSharingBook = async () => {
    try {
      await apiRequest(
        `/classrooms/lessons/${lessonId}/book-share/`,
        { method: "POST", body: JSON.stringify({ book_id: null }) },
        true
      );
      setSharedBook(null);
      setBookOpen(false);
      setLibraryNotice("Book sharing stopped.");
    } catch (error) {
      setLibraryNotice(error instanceof Error ? error.message : "Could not stop sharing the book.");
    }
  };

  const openLibraryBook = (book: LibraryBook) => {
    setLocalBook(book);
    setBookOpen(true);
  };

  const followTeacherBook = () => {
    setLocalBook(null);
    setBookOpen(Boolean(sharedBook));
  };

  const downloadBook = async (book: LibraryBook) => {
    try {
      const token = getAccessToken();
      const response = await fetch(`/api/backend/classrooms/books/${book.id}/file/?download=1`, {
        headers: token ? { Authorization: `Bearer ${token}` } : {},
        cache: "no-store",
      });
      if (!response.ok) throw new Error("The download could not start.");
      const blob = await response.blob();
      const url = URL.createObjectURL(blob);
      const link = document.createElement("a");
      link.href = url;
      link.download = book.original_name || `${book.title}.pdf`;
      document.body.appendChild(link);
      link.click();
      link.remove();
      window.setTimeout(() => URL.revokeObjectURL(url), 4000);
    } catch (error) {
      setLibraryNotice(error instanceof Error ? error.message : "The download could not start.");
    }
  };

  const uploadBook = async () => {
    if (!uploadFile) {
      setLibraryNotice("Choose a PDF or image file first.");
      return;
    }
    setUploadingBook(true);
    setLibraryNotice("");
    try {
      const form = new FormData();
      form.append("file", uploadFile);
      form.append("title", uploadTitle.trim() || uploadFile.name.replace(/\.[^.]+$/, ""));
      form.append("author", uploadAuthor.trim());
      form.append("description", uploadDescription.trim());
      const result = await apiRequest<{ book: LibraryBook }>(
        "/classrooms/books/",
        { method: "POST", body: form },
        true
      );
      setUploadTitle("");
      setUploadAuthor("");
      setUploadDescription("");
      setUploadFile(null);
      setLibraryNotice(`“${result.book.title}” was added to the library.`);
      await loadLibrary();
    } catch (error) {
      setLibraryNotice(error instanceof Error ? error.message : "Could not upload that book.");
    } finally {
      setUploadingBook(false);
    }
  };

  const teacherParticipant = useMemo(
    () => participants.find((participant) => participant.identity === teacherIdentity),
    [participants, teacherIdentity]
  );

  // The reliable classroom signal is the immediate source of truth; LiveKit's
  // local permissions object can update a render later.
  const [speakingPermissionOverride, setSpeakingPermissionOverride] = useState<boolean | null>(null);
  // A student is allowed to publish by default. Only an explicit teacher
  // revocation locks the control; do not gate the mic on a second invitation
  // or on a potentially stale local permissions snapshot.
  const canPublish = role === "teacher" || speakingPermissionOverride !== false;
  const canUseMedia = role === "teacher" || canPublish;

  const micOn = Boolean(localParticipant?.isMicrophoneEnabled);
  const camOn = Boolean(localParticipant?.isCameraEnabled);
  const screenOn = Boolean(localParticipant?.isScreenShareEnabled);
  const screenShareActive = screenOn || tracks.some((track) => track.source === Track.Source.ScreenShare);
  const handRaised = hands.some((hand) => hand.is_mine);
  const screenShareSupported =
    typeof navigator !== "undefined" &&
    typeof navigator.mediaDevices?.getDisplayMedia === "function";

  const showNotice = useCallback(
    (text: string, tone: "info" | "error" | "warn" = "info") => {
      setNotice(text);
      setNoticeTone(tone);
    },
    []
  );

  const remindHeadphones = useCallback(() => {
    if (echoHintRef.current) return;
    echoHintRef.current = true;
    showNotice("Echo protection is on. Use headphones for the clearest classroom audio.", "info");
  }, [showNotice]);

  // Ask students for microphone permission as soon as they enter the room.
  // Acquire and immediately stop a temporary track: this grants browser access
  // without publishing audio or unmuting the student's microphone.
  useEffect(() => {
    if (role !== "student" || connectionState !== "connected" || typeof navigator === "undefined" || !navigator.mediaDevices?.getUserMedia) return;
    let active = true;
    void navigator.mediaDevices.getUserMedia({ audio: true }).then((stream) => {
      stream.getTracks().forEach((track) => track.stop());
    }).catch(() => {
      if (active) showNotice("Microphone access is needed to speak in class. Allow it in your browser settings, then tap the microphone.", "warn");
    });
    return () => { active = false; };
  }, [role, connectionState, showNotice]);

  useEffect(() => {
    const syncFullscreen = () => {
      const active = document.fullscreenElement === stageRef.current;
      setScreenStageFullscreen(active);
      if (!active && typeof screen !== "undefined") {
        const orientation = screen.orientation as ScreenOrientation & { unlock?: () => void };
        orientation.unlock?.();
      }
    };
    document.addEventListener("fullscreenchange", syncFullscreen);
    return () => document.removeEventListener("fullscreenchange", syncFullscreen);
  }, []);

  const toggleScreenStageFullscreen = async () => {
    const stage = stageRef.current;
    if (!stage) return;
    try {
      if (document.fullscreenElement === stage) {
        await document.exitFullscreen();
        return;
      }
      if (!stage.requestFullscreen) {
        showNotice("Full-screen viewing is not supported by this browser. Try opening LiveLearn in Chrome.", "warn");
        return;
      }
      await stage.requestFullscreen();
      // Orientation locking is supported by most Android browsers only after
      // entering fullscreen and from this user-initiated button action.
      if (typeof screen !== "undefined") {
        const orientation = screen.orientation as ScreenOrientation & {
          lock?: (value: "landscape") => Promise<void>;
        };
        try {
          await orientation.lock?.("landscape");
        } catch {
          showNotice("Full screen is on. Rotate your device to landscape for a wider view.", "info");
        }
      }
    } catch {
      showNotice("Could not enter full-screen mode. Rotate your device to landscape instead.", "warn");
    }
  };

  useEffect(() => {
    if (!notice) return;
    const timer = window.setTimeout(() => setNotice(""), 5200);
    return () => window.clearTimeout(timer);
  }, [notice]);

  const loadMessages = useCallback(async () => {
    try {
      const result = await apiRequest<{ messages: ChatMessage[]; conversation_enabled?: boolean }>(
        `/classrooms/lessons/${lessonId}/messages/`,
        {},
        true
      );
      setMessages(result.messages);
      if (typeof result.conversation_enabled === "boolean") setConversationEnabled(result.conversation_enabled);
      hasMessagesRef.current = result.messages.length > 0;
    } catch (error) {
      if (!hasMessagesRef.current) {
        showNotice(
          error instanceof Error ? error.message : "Could not load classroom messages.",
          "error"
        );
      }
    }
  }, [lessonId, showNotice]);

  const loadHands = useCallback(async () => {
    try {
      const result = await apiRequest<{ hand_raises: HandRaise[]; is_raised: boolean }>(
        `/classrooms/lessons/${lessonId}/hand-raise/`,
        {},
        true
      );
      setHands(result.hand_raises);
    } catch {
      // Raised hands are a convenience; a transient poll failure is silent.
    }
  }, [lessonId]);

  useEffect(() => {
    if (guest) return;
    void loadMessages();
    const timer = window.setInterval(() => void loadMessages(), 4000);
    return () => window.clearInterval(timer);
  }, [guest, loadMessages]);

  useEffect(() => {
    if (guest) return;
    void loadHands();
    const timer = window.setInterval(() => void loadHands(), 6000);
    return () => window.clearInterval(timer);
  }, [guest, loadHands]);

  useEffect(() => {
    panelRef.current = panel;
    if (panel === "chat") setUnread(0);
  }, [panel]);

  useEffect(() => {
    if (!hasObservedMessageFeedRef.current) {
      hasObservedMessageFeedRef.current = true;
      if (messages.length) lastMessageIdRef.current = messages[messages.length - 1].id;
      return;
    }
    if (!messages.length) return;
    const newest = messages[messages.length - 1];
    if (newest.id !== lastMessageIdRef.current) {
      lastMessageIdRef.current = newest.id;
      if (!newest.is_mine) {
        if (panelRef.current !== "chat") {
          setUnread((value) => value + 1);
          setMessageNotice({ sender: newest.sender_name || "A participant", text: newest.text, id: Date.now() });
        }
        if (screenShareActive) {
          setScreenShareMessage({ sender: newest.sender_name || "A participant", text: newest.text, id: Date.now() });
        }
      }
    }
    if (panelRef.current === "chat" && chatListRef.current) {
      chatListRef.current.scrollTop = chatListRef.current.scrollHeight;
    }
  }, [messages, screenShareActive]);

  useEffect(() => {
    if (!screenShareMessage) return;
    const timer = window.setTimeout(() => setScreenShareMessage(null), 6000);
    return () => window.clearTimeout(timer);
  }, [screenShareMessage]);

  useEffect(() => {
    const update = () => setAudioBlocked(!room.canPlaybackAudio);
    update();
    const eventBus = room as unknown as {
      on: (event: string, handler: () => void) => void;
      off: (event: string, handler: () => void) => void;
    };
    const eventName = (RoomEvent as unknown as Record<string, string | undefined>)
      .AudioPlaybackStatusChanged;
    if (eventName) eventBus.on(eventName, update);
    return () => {
      if (eventName) eventBus.off(eventName, update);
    };
  }, [room]);

  useEffect(() => {
    const handleRoomDisconnected = (reason?: DisconnectReason) => {
      // Deleting the LiveKit room is how the teacher ends a lesson for everyone.
      // Send learners back to their workspace instead of leaving a dead reconnect screen.
      if (reason === DisconnectReason.ROOM_DELETED && !leavingRef.current) {
        leavingRef.current = true;
        onLeave();
      }
    };
    room.on(RoomEvent.Disconnected, handleRoomDisconnected);
    return () => {
      room.off(RoomEvent.Disconnected, handleRoomDisconnected);
    };
  }, [room, onLeave]);



  // A learner only publishes after the teacher grants permission. When that
  // permission is revoked, stop every local publication immediately.
  useEffect(() => {
    if (role !== "student" || canPublish) return;
    setParticipation("viewer");
    setInviteVisible(false);
    void localParticipant?.setMicrophoneEnabled(false).catch(() => undefined);
    void localParticipant?.setCameraEnabled(false).catch(() => undefined);
    if (localParticipant?.isScreenShareEnabled) {
      void localParticipant.setScreenShareEnabled(false).catch(() => undefined);
    }
  }, [role, canPublish, localParticipant]);

  useEffect(() => {
    if (role === "student" && canPublish && participation === "viewer") {
      // Permission from the teacher is the participation grant. Do not require
      // a second in-app acceptance step; leave the microphone muted until the
      // learner explicitly presses the microphone control.
      setParticipation("participating");
      setInviteVisible(true);
    }
  }, [role, canPublish, participation]);

  // Speaking-permission notification is informational only and clears after 4 seconds.
  useEffect(() => {
    if (!inviteVisible) return;
    const timeout = window.setTimeout(() => setInviteVisible(false), 4000);
    return () => window.clearTimeout(timeout);
  }, [inviteVisible]);

  useEffect(() => {
    const handler = (payload: Uint8Array) => {
      try {
        const text = new TextDecoder().decode(payload);
        const signal = JSON.parse(text) as { type?: string; action?: string; allow?: boolean; enabled?: boolean; reaction?: string; name?: string };
        if (signal.type === "classroom_message") {
          void loadMessages();
        } else if (signal.type === "lesson_book") {
          void loadSharedBook();
        } else if (signal.type === "classroom_conversations" && typeof signal.enabled === "boolean") {
          setConversationEnabled(signal.enabled);
          showNotice(signal.enabled ? "Classroom conversations are enabled." : "The teacher disabled classroom conversations.", signal.enabled ? "info" : "warn");
        } else if (signal.type === "hand_raise") {
          void loadHands();
        } else if (signal.type === "speaking_permission") {
          setSpeakingPermissionOverride(Boolean(signal.allow));
          if (signal.allow) {
            // Keep media muted, but unlock the student's mic control immediately.
            setParticipation("participating");
            setInviteVisible(true);
            showNotice("The teacher invited you to participate. Turn on your microphone when ready.");
          } else {
            setParticipation("viewer");
            setInviteVisible(false);
            showNotice("Your speaking permission was revoked by the teacher.", "warn");
          }
        } else if (signal.type === "livelearn-reaction" && typeof signal.reaction === "string") {
          const name = typeof signal.name === "string" && signal.name ? signal.name : "A participant";
          const id = Date.now() + Math.random();
          setReactionFeed((items) => [...items.slice(-5), { emoji: signal.reaction as string, name, id }]);
          window.setTimeout(() => {
            setReactionFeed((items) => items.filter((item) => item.id !== id));
          }, 4000);
        } else if (signal.type === "media_control") {
          if (signal.action === "mute_audio") {
            void localParticipant?.setMicrophoneEnabled(false).catch(() => undefined);
            showNotice("The teacher muted your microphone.", "warn");
          } else if (signal.action === "stop_video") {
            void localParticipant?.setCameraEnabled(false).catch(() => undefined);
            showNotice("The teacher stopped your camera.", "warn");
          } else if (signal.action === "stop_screen_share") {
            void localParticipant?.setScreenShareEnabled(false).catch(() => undefined);
            showNotice("The teacher stopped your screen sharing.", "warn");
          }
        }
      } catch {
        // Ignore non-JSON or unrelated data packets.
      }
    };
    room.on(RoomEvent.DataReceived, handler);
    return () => {
      room.off(RoomEvent.DataReceived, handler);
    };
  }, [room, loadMessages, loadHands, loadSharedBook, localParticipant, showNotice]);

  const cameraTrackFor = useCallback(
    (identity: string) =>
      tracks.find(
        (track) =>
          track.source === Track.Source.Camera && track.participant.identity === identity
      ),
    [tracks]
  );

  // Never render our own screen-share publication in the stage. When the
  // sharer captures the LiveLearn tab/window, showing that local track inside
  // the captured tab creates a recursive video feedback loop. Remote viewers
  // still receive and render the teacher's screen-share track normally.
  const remoteScreenTrack = tracks.find(
    (track) =>
      track.source === Track.Source.ScreenShare && !track.participant.isLocal
  );
  const teacherTrack = teacherIdentity
    ? tracks.find(
        (track) =>
          track.source === Track.Source.Camera &&
          track.participant.identity === teacherIdentity &&
          !track.participant.isLocal
      )
    : undefined;
  const localCameraTrack = localParticipant
    ? cameraTrackFor(localParticipant.identity)
    : undefined;
  const selectedTrack = selectedIdentity
    ? tracks.find(
        (track) =>
          track.source === Track.Source.Camera &&
          track.participant.identity === selectedIdentity &&
          !track.participant.isLocal
      ) ??
      (selectedIdentity === localParticipant?.identity ? localCameraTrack : undefined)
    : undefined;
  const anyRemoteCamera = tracks.find(
    (track) => track.source === Track.Source.Camera && !track.participant.isLocal
  );
  // Teachers see their own live camera as the main stage when no remote
  // screen share or learner camera has been selected. This avoids the
  // misleading "Waiting for the teacher" placeholder in the teacher view.
  const stageTrack =
    remoteScreenTrack ??
    selectedTrack ??
    teacherTrack ??
    (role === "teacher" ? localCameraTrack : undefined) ??
    (role === "teacher" ? anyRemoteCamera : undefined);

  const privateRecipients = useMemo(() => {
    if (role === "teacher") {
      return participants
        .filter(
          (participant) =>
            participant.identity !== teacherIdentity &&
            !isGuestIdentity(participant.identity)
        )
        .map((participant) => ({
          id: participant.identity,
          name: displayName(participant),
        }));
    }
    return teacherIdentity
      ? [
          {
            id: teacherIdentity,
            name: teacherParticipant ? displayName(teacherParticipant) : "Teacher",
          },
        ]
      : [];
  }, [role, participants, teacherIdentity, teacherParticipant]);

  useEffect(() => {
    if (mode !== "private") return;
    if (recipientId) return;
    if (privateRecipients.length) setRecipientId(privateRecipients[0].id);
  }, [mode, recipientId, privateRecipients]);

  const sendMessage = async () => {
    const text = draft.trim();
    if (!text || sending) return;
    if (!conversationEnabled && role !== "teacher") {
      showNotice("The teacher has temporarily disabled classroom conversations.", "warn");
      return;
    }
    if (mode === "private" && !recipientId) {
      showNotice("Choose who should receive this private message.", "error");
      return;
    }
    setSending(true);
    try {
      const kind = mode === "announcement" ? "announcement" : mode;
      await apiRequest(
        `/classrooms/lessons/${lessonId}/messages/`,
        {
          method: "POST",
          body: JSON.stringify({
            text,
            kind,
            ...(kind === "private" ? { recipient_id: recipientId } : {}),
          }),
        },
        true
      );
      setDraft("");
      await loadMessages();
    } catch (error) {
      showNotice(
        error instanceof Error ? error.message : "Could not send that message.",
        "error"
      );
    } finally {
      setSending(false);
    }
  };

  const toggleConversations = async () => {
    if (updatingConversations) return;
    const next = !conversationEnabled;
    setUpdatingConversations(true);
    try {
      const result = await apiRequest<{ conversation_enabled: boolean }>(
        `/classrooms/lessons/${lessonId}/messages/`,
        {
          method: "POST",
          body: JSON.stringify({ action: "set_conversations", enabled: next }),
        },
        true
      );
      setConversationEnabled(result.conversation_enabled);
      showNotice(result.conversation_enabled ? "Students can now send classroom messages." : "Student conversations have been disabled.", result.conversation_enabled ? "info" : "warn");
    } catch (error) {
      showNotice(error instanceof Error ? error.message : "Could not update classroom conversations.", "error");
    } finally {
      setUpdatingConversations(false);
    }
  };

  const sendReaction = async (reaction: string) => {
    try {
      await localParticipant.publishData(
        new TextEncoder().encode(JSON.stringify({
          type: "livelearn-reaction",
          reaction,
          name: localParticipant.name || localParticipant.identity,
        }))
      );
      setShowReactionPicker(false);
      const id = Date.now() + Math.random();
      setReactionFeed((items) => [...items.slice(-5), { emoji: reaction, name: "You", id }]);
      window.setTimeout(() => {
        setReactionFeed((items) => items.filter((item) => item.id !== id));
      }, 4000);
    } catch {
      showNotice("Could not send your reaction. Please try again.", "error");
    }
  };

  const toggleHand = async () => {
    try {
      await apiRequest(
        `/classrooms/lessons/${lessonId}/hand-raise/`,
        {
          method: "POST",
          body: JSON.stringify({ raised: !handRaised }),
        },
        true
      );
      await loadHands();
      showNotice(handRaised ? "Your hand is lowered." : "Your hand is raised. The teacher has been notified.");
    } catch (error) {
      showNotice(
        error instanceof Error ? error.message : "Could not update your hand.",
        "error"
      );
    }
  };

  const dismissHand = async (userId: string) => {
    try {
      await apiRequest(
        `/classrooms/lessons/${lessonId}/hand-raise/`,
        { method: "POST", body: JSON.stringify({ user_id: userId }) },
        true
      );
      await loadHands();
    } catch (error) {
      showNotice(
        error instanceof Error ? error.message : "Could not dismiss that hand.",
        "error"
      );
    }
  };

  const setSpeaking = async (identity: string, allow: boolean) => {
    try {
      await apiRequest(
        `/classrooms/lessons/${lessonId}/participants/speaking-permission/`,
        {
          method: "POST",
          body: JSON.stringify({ participant_identity: identity, allow }),
        },
        true
      );
      showNotice(
        allow
          ? "Speaking permission granted. The learner can unmute whenever ready."
          : "Speaking permission revoked."
      );
      return true;
    } catch (error) {
      showNotice(
        error instanceof Error ? error.message : "Could not update speaking permission.",
        "error"
      );
      return false;
    }
  };

  const speakableParticipants = participants.filter(
    (participant) => !participant.isLocal && !isGuestIdentity(participant.identity)
  );
  const everyoneCanSpeak =
    speakableParticipants.length > 0 &&
    speakableParticipants.every((participant) => Boolean(participant.permissions?.canPublish));
  const [updatingEveryone, setUpdatingEveryone] = useState(false);

  const toggleEveryoneSpeaking = async () => {
    if (updatingEveryone || !speakableParticipants.length) return;
    const allow = !everyoneCanSpeak;
    setUpdatingEveryone(true);
    const results = await Promise.all(
      speakableParticipants.map((participant) => setSpeaking(participant.identity, allow))
    );
    const succeeded = results.filter(Boolean).length;
    const failed = results.length - succeeded;
    showNotice(
      failed
        ? `Updated ${succeeded} participant(s); ${failed} could not be updated.`
        : allow
          ? "Everyone can now speak. Learners can unmute when ready."
          : "Speaking permission has been disabled for everyone."
    , failed ? "warn" : "info");
    setUpdatingEveryone(false);
  };

  const moderate = async (identity: string, action: string) => {
    const labels: Record<string, string> = {
      mute_audio: "Microphone muted.",
      stop_video: "Camera stopped.",
      stop_screen_share: "Screen sharing stopped.",
      remove: "Participant removed from the classroom.",
    };
    try {
      await apiRequest(
        `/classrooms/lessons/${lessonId}/participants/moderate/`,
        {
          method: "POST",
          body: JSON.stringify({ participant_identity: identity, action }),
        },
        true
      );
      showNotice(labels[action] || "Participant updated.");
    } catch (error) {
      showNotice(
        error instanceof Error ? error.message : "Could not complete that action.",
        "error"
      );
    }
  };

  const toggleMic = async () => {
    if (!canUseMedia) {
      if (canPublish && role === "student") setInviteVisible(true);
      else showNotice("The teacher has not invited you to participate.", "warn");
      return;
    }
    try {
      const next = !micOn;
      await localParticipant.setMicrophoneEnabled(next, next ? { echoCancellation: true, noiseSuppression: true, autoGainControl: true, channelCount: 1 } : undefined);
      if (next) remindHeadphones();
      if (next && role === "student") setParticipation("participating");
    } catch {
      showNotice("Microphone permission is required to speak.", "error");
    }
  };

  const toggleCamera = async () => {
    if (!canUseMedia) {
      if (canPublish && role === "student") setInviteVisible(true);
      else showNotice("The teacher has not invited you to participate.", "warn");
      return;
    }
    try {
      const next = !camOn;
      if (next && screenOn) {
        const confirmed = window.confirm("Stop screen sharing first? LiveLearn can't use your camera and share your screen at the same time. Stop sharing and turn on your camera?");
        if (!confirmed) return;
        await localParticipant.setScreenShareEnabled(false);
      }
      await localParticipant.setCameraEnabled(next, { facingMode: cameraFacing });
      if (next && role === "student") setParticipation("participating");
    } catch {
      showNotice("Camera permission is required to turn on your video.", "error");
    }
  };

  const switchTeacherCamera = async () => {
    const nextFacing = cameraFacing === "user" ? "environment" : "user";
    try {
      if (camOn) {
        await localParticipant.setCameraEnabled(false);
        await localParticipant.setCameraEnabled(true, { facingMode: nextFacing });
      }
      setCameraFacing(nextFacing);
      showNotice(nextFacing === "environment" ? "Switched to the back camera." : "Switched to the front camera.");
    } catch {
      showNotice("This device may not have another camera available.", "warn");
    }
  };

  const toggleScreenShare = async () => {
    if (!canUseMedia) {
      if (canPublish && role === "student") setInviteVisible(true);
      else showNotice("The teacher has not invited you to share your screen.", "warn");
      return;
    }
    if (!screenShareSupported) {
      showNotice("Screen sharing is not supported in this browser.", "warn");
      return;
    }
    try {
      const next = !screenOn;
      if (next && camOn) {
        const confirmed = window.confirm("Turn off your camera first? LiveLearn switches between camera video and screen sharing. Turn off your camera and start sharing your screen?");
        if (!confirmed) return;
        await localParticipant.setCameraEnabled(false);
      }
      await localParticipant.setScreenShareEnabled(next);
      if (next && role === "student") setParticipation("participating");
      if (!next) showNotice("Screen sharing stopped.");
    } catch {
      showNotice("Screen sharing was cancelled.", "warn");
    }
  };

  const acceptInvite = async () => {
    setParticipation("participating");
    setInviteVisible(false);
    try {
      await localParticipant.setMicrophoneEnabled(true, { echoCancellation: true, noiseSuppression: true, autoGainControl: true, channelCount: 1 });
      remindHeadphones();
      showNotice("You are now participating. You can turn your camera on when ready.");
    } catch {
      showNotice("Microphone permission is required to speak.", "error");
    }
  };

  const handleLeave = async () => {
    if (leavingRef.current) return;
    leavingRef.current = true;
    try {
      await apiRequest(
        `/classrooms/lessons/${lessonId}/leave/`,
        { method: "POST" },
        true
      );
    } catch {
      // Leaving locally must still work when the backend is unreachable.
    }
    try {
      await room.disconnect();
    } catch {
      // Ignore disconnect errors.
    }
    onLeave();
  };


  const handleEndLesson = async () => {
    if (endingLesson || leavingRef.current) return;
    if (!window.confirm("End this lesson for everyone now? Students will be disconnected and cannot rejoin.")) return;
    setEndingLesson(true);
    try {
      await apiRequest(
        `/classrooms/lessons/${lessonId}/end/`,
        { method: "POST" },
        true
      );
      leavingRef.current = true;
      try {
        await room.disconnect();
      } catch {
        // The backend has already ended the room; local navigation must continue.
      }
      onLeave();
    } catch (error) {
      setEndingLesson(false);
      showNotice(
        error instanceof Error ? error.message : "Could not end the lesson. Please try again.",
        "error"
      );
    }
  };

  const rawState = String(connectionState);
  const isConnected = rawState === "connected";
  const isReconnecting = rawState.includes("reconnect");
  const isConnecting = rawState === "connecting";
  const connLabel = isConnected
    ? "Connected"
    : isReconnecting
      ? "Reconnecting"
      : isConnecting
        ? "Connecting"
        : "Disconnected";
  const localAudioQuality = String(localParticipant?.connectionQuality ?? "").toLowerCase();
  const timerCritical = remainingMs !== null && remainingMs <= 5 * 60_000;
  const timerWarn =
    remainingMs !== null && remainingMs > 5 * 60_000 && remainingMs <= 10 * 60_000;
  const timerText =
    remainingMs === null
      ? null
      : remainingMs <= 0
        ? "Time up"
        : formatRemaining(remainingMs);

  const activeTab: "chat" | "people" | "library" =
    panel === "people" ? "people" : panel === "library" ? "library" : "chat";
  const stageName = stageTrack ? displayName(stageTrack.participant) : "";
  const stageIsScreen = stageTrack?.source === Track.Source.ScreenShare;
  const localName = localParticipant ? displayName(localParticipant) : "You";

  const orderedParticipants = useMemo(() => {
    return [...participants].sort((a, b) => {
      if (a.identity === teacherIdentity) return -1;
      if (b.identity === teacherIdentity) return 1;
      if (a.isLocal) return -1;
      if (b.isLocal) return 1;
      return displayName(a).localeCompare(displayName(b));
    });
  }, [participants, teacherIdentity]);

  return (
    <div className={s.shell}>
      <header className={s.topbar}>
        <span className={s.logoBox} aria-hidden="true">
          <img className={s.brandMark} src="/livelearn-mark.svg" alt="" />
        </span>
        <div className={s.titleBlock}>
          <div className={s.title}>{title}</div>
          <div className={s.subtitle}>
            <span className={s.livePill}>
              <span className={s.liveDot} /> Live
            </span>
            <span className={s.subDot} aria-hidden="true">·</span>
            <span className={s.subText}>
              {subject || "Live classroom"} · {role === "teacher" ? "Teacher" : "Student"}
            </span>
            <span className={s.subDot} aria-hidden="true">·</span>
            <span className={s.subMono}>{connLabel}</span>
            {localAudioQuality && (
              <>
                <span className={s.subDot} aria-hidden="true">·</span>
                <span className={s.subMono}>{localAudioQuality}</span>
              </>
            )}
          </div>
        </div>
        <div className={s.spacer} />
        <div className={s.topActions}>
          {timerText && (
            <span
              className={`${s.timerPill} ${timerCritical ? s.timerPillCritical : timerWarn ? s.timerPillWarn : ""}`}
              aria-label={
                remainingMs !== null && remainingMs > 0
                  ? `${timerText} remaining in this lesson`
                  : "Lesson time is up"
              }
              title="Time remaining in this lesson"
            >
              <span className={`${s.ms} material-symbols-outlined`} aria-hidden="true">
                {remainingMs !== null && remainingMs <= 0 ? "timer_off" : "timer"}
              </span>
              <span className={s.timerValue}>{timerText}</span>
              {remainingMs !== null && remainingMs > 0 && (
                <span className={s.timerLabel}>left</span>
              )}
            </span>
          )}
          <div className={s.viewGroup} role="group" aria-label="Classroom view">
            <button
              type="button"
              className={`${s.viewBtn} ${speakerView ? s.viewBtnActive : ""}`}
              aria-pressed={speakerView}
              onClick={() => setSpeakerView(true)}
              title="Speaker view"
            >
              <span className={`${s.ms} material-symbols-outlined`} aria-hidden="true">person</span>
              <span>Speaker</span>
            </button>
            <button
              type="button"
              className={`${s.viewBtn} ${!speakerView ? s.viewBtnActive : ""}`}
              aria-pressed={!speakerView}
              onClick={() => setSpeakerView(false)}
              title="Gallery view"
            >
              <span className={`${s.ms} material-symbols-outlined`} aria-hidden="true">grid_view</span>
              <span>Gallery</span>
            </button>
          </div>
          {role === "teacher" && (
            <button type="button" className={s.endBtn} onClick={() => void handleEndLesson()} disabled={endingLesson}>
              <span className={`${s.ms} material-symbols-outlined`} aria-hidden="true">stop_circle</span>
              <span>{endingLesson ? "Ending…" : "End lesson"}</span>
            </button>
          )}
          <button type="button" className={s.leaveBtn} onClick={() => void handleLeave()}>
            <span className={`${s.ms} material-symbols-outlined`} aria-hidden="true">call_end</span>
            <span>Leave</span>
          </button>
        </div>
      </header>

      <div className={s.body}>
        <div className={s.stageWrap}>
          <div ref={stageRef} className={s.stage}>
            <div className={s.stageTop}>
              <span className={s.sharePill}>
                <span className={`${s.ms} material-symbols-outlined`} aria-hidden="true">
                  {bookOpen && stageBook
                    ? "menu_book"
                    : stageIsScreen
                      ? "screen_share"
                      : stageTrack
                        ? "graphic_eq"
                        : "videocam"}
                </span>
                <span className={s.sharePillText}>
                  {bookOpen && stageBook
                    ? `Reading · ${stageBook.title}`
                    : stageIsScreen
                      ? `${stageName} is sharing screen`
                      : stageTrack
                        ? `${stageName} is speaking`
                        : role === "teacher"
                          ? "You are live · camera off"
                          : "Waiting for the host to start"}
                </span>
              </span>
              <span className={s.stageRoomPill}>{participants.length} in room</span>
            </div>
            {timeNotice && role === "teacher" && (
              <div className={s.timeNotice} role="status" aria-live="assertive">
                <span className={`${s.ms} material-symbols-outlined`} aria-hidden="true">alarm</span>
                <span className={s.timeNoticeText}>{timeNotice}</span>
                <button
                  type="button"
                  className={s.timeNoticeClose}
                  onClick={() => setTimeNotice(null)}
                  aria-label="Dismiss time reminder"
                >
                  ✕
                </button>
              </div>
            )}
            {role === "student" && canPublish && participation === "viewer" && inviteVisible && (
              <div className={s.banner} role="status" aria-live="polite">
                <div className={s.bannerText}>
                  <span className={s.bannerTitle}>You can speak now</span>
                  Your teacher has enabled your microphone. Tap the microphone button when you are ready.
                </div>
              </div>
            )}

            {screenShareMessage && <div key={screenShareMessage.id} role="status" aria-live="polite" style={{ position: "absolute", zIndex: 40, top: 70, left: "50%", transform: "translateX(-50%)", width: "min(92%, 520px)", padding: "12px 16px", borderRadius: 14, background: "rgba(15,23,42,.94)", border: "1px solid rgba(200,241,105,.65)", color: "white", boxShadow: "0 12px 32px rgba(0,0,0,.35)", pointerEvents: "none", animation: "livelearn-message-pop .22s ease-out" }}><div style={{ display: "flex", alignItems: "center", gap: 8, fontSize: 12, fontWeight: 800, color: "#C8F169", letterSpacing: ".04em" }}> <span aria-hidden="true">💬</span> NEW CLASS MESSAGE</div><div style={{ marginTop: 4, fontWeight: 700 }}>{screenShareMessage.sender}</div><div style={{ marginTop: 2, fontSize: 14, lineHeight: 1.4, overflowWrap: "anywhere" }}>{screenShareMessage.text}</div></div>}
            {reactionFeed.length > 0 && <div aria-live="polite" aria-label="Class reactions" style={{ position: "absolute", zIndex: 30, left: 16, bottom: 72, display: "grid", gap: 7, maxWidth: "min(80%, 300px)", pointerEvents: "none" }}>{reactionFeed.map((reaction) => <div key={reaction.id} style={{ display: "flex", alignItems: "center", gap: 9, padding: "8px 12px", borderRadius: 999, background: "rgba(7,10,18,.84)", border: "1px solid rgba(200,241,105,.35)", color: "white", boxShadow: "0 5px 18px rgba(0,0,0,.28)" }}><span style={{ fontSize: 25, lineHeight: 1 }}>{reaction.emoji}</span><span style={{ fontSize: 12, fontWeight: 700 }}>{reaction.name}</span></div>)}</div>}
            <style>{`@keyframes livelearn-message-pop { from { opacity: 0; transform: translate(-50%, -10px) scale(.97); } to { opacity: 1; transform: translate(-50%, 0) scale(1); } }`}</style>
            {role === "student" && !isFree && hasSubscriptionAccess === false && (
              <div className={s.subscribeOverlay} role="status">
                <div className={s.subscribeCard}>
                  <span className={s.subscribeLock} aria-hidden="true">🔒</span>
                  <strong>Subscribe to join</strong>
                  <span>This is a subscriber-only lesson. Activate your subscription or VIP access to watch.</span>
                  <a href="/subscription" className={s.subscribeButton}>View subscription plans</a>
                </div>
              </div>
            )}

            {messageNotice && panel !== "chat" && (
              <button
                type="button"
                className={s.messageToast}
                onClick={() => {
                  setPanel("chat");
                  setMessageNotice(null);
                  setUnread(0);
                }}
                aria-label="Open chat and read the new message"
              >
                <span className={`${s.ms} material-symbols-outlined`} aria-hidden="true">chat</span>
                <span className={s.messageToastBody}>
                  <strong>{messageNotice.sender}</strong>
                  <span>{messageNotice.text}</span>
                </span>
                <span className={s.messageToastAction}>Open chat</span>
              </button>
            )}

            {bookOpen && stageBook && (
              <div className={s.bookStage} role="region" aria-label={`Shared book: ${stageBook.title}`}>
                <div className={s.bookStageHead}>
                  <span className={`${s.ms} material-symbols-outlined`} aria-hidden="true">menu_book</span>
                  <span className={s.bookStageTitle}>
                    <strong>{stageBook.title}</strong>
                    <span>
                      {stageBook.author || "Class library"}
                      {stageBook.teacher_name ? ` · ${stageBook.teacher_name}` : ""}
                      {localBook ? " · Opened by you" : " · Shared by your teacher"}
                    </span>
                  </span>
                  <div className={s.bookStageActions}>
                    <button type="button" className={s.bookStageBtn} onClick={() => void downloadBook(stageBook)}>
                      <span className={`${s.msSm} material-symbols-outlined`} aria-hidden="true">download</span>
                      Download
                    </button>
                    {role === "teacher" && sharedBook?.id === stageBook.id && (
                      <button type="button" className={`${s.bookStageBtn} ${s.bookStageBtnDanger}`} onClick={() => void stopSharingBook()}>
                        <span className={`${s.msSm} material-symbols-outlined`} aria-hidden="true">stop_circle</span>
                        Stop sharing
                      </button>
                    )}
                    {localBook && sharedBook && (
                      <button type="button" className={s.bookStageBtn} onClick={followTeacherBook}>
                        <span className={`${s.msSm} material-symbols-outlined`} aria-hidden="true">person</span>
                        Follow teacher
                      </button>
                    )}
                    <button type="button" className={s.bookStageClose} onClick={() => setBookOpen(false)} aria-label="Close book">
                      ✕
                    </button>
                  </div>
                </div>
                <div className={s.bookStageBody}>
                  {bookFileLoading && (
                    <div className={s.bookStageState}>
                      <span className={s.bookSpinner} aria-hidden="true" />
                      Opening {stageBook.title}…
                    </div>
                  )}
                  {!bookFileLoading && bookFileError && (
                    <div className={s.bookStageState}>
                      <span className={`${s.ms} material-symbols-outlined`} aria-hidden="true">menu_book</span>
                      <strong>This book could not be opened</strong>
                      <span>{bookFileError}</span>
                      <button type="button" className={s.bookStageBtn} onClick={() => void downloadBook(stageBook)}>Download instead</button>
                    </div>
                  )}
                  {!bookFileLoading && !bookFileError && bookFileUrl && isImageBook(stageBook) && (
                    <img className={s.bookPageImage} src={bookFileUrl} alt={stageBook.title} />
                  )}
                  {!bookFileLoading && !bookFileError && bookFileUrl && !isImageBook(stageBook) && (
                    <iframe className={s.bookFrame} src={bookFileUrl} title={stageBook.title} />
                  )}
                </div>
              </div>
            )}

            {stageTrack ? (
              <VideoTrack
                trackRef={stageTrack}
                className={`${s.stageVideo} ${stageIsScreen ? "" : s.stageVideoCover}`}
                muted={stageTrack.participant.isLocal}
              />
            ) : (
              <div className={s.stagePlaceholder}>
                <div className={s.stageBrand} aria-label="LiveLearn">
                  <img className={s.stageBrandLogo} src="/livelearn-mark.svg" alt="LiveLearn logo" />
                  <div className={s.stageBrandName}>Livelearn</div>
                </div>
                <div className={s.stageBrandTagline}>Learn Live</div>
                <div className={s.stageHint}>
                  {role === "teacher"
                    ? isConnected
                      ? "Your classroom is ready. Turn on your camera or share your screen to begin."
                      : "Connecting to your classroom…"
                    : isConnected
                      ? "The classroom is ready. Your teacher’s video or shared screen will appear here."
                      : "Connecting to the classroom…"}
                </div>
              </div>
            )}

            <div className={s.stageWatermark} aria-label="LiveLearn"><img src="/livelearn-mark.svg" alt="" /><span>LiveLearn</span></div>
            {stageTrack && (
              <div className={s.stageHost}>
                <span className={`${s.ms} material-symbols-outlined`} aria-hidden="true">
                  {stageIsScreen ? "screen_share" : "graphic_eq"}
                </span>
                <span className={s.stageHostText}>
                  {stageName}
                  {stageIsScreen
                    ? " · Sharing screen"
                    : stageTrack.participant.identity === teacherIdentity
                      ? " · Host · Speaking"
                      : " · Speaking"}
                </span>
              </div>
            )}

            {localCameraTrack && !screenOn && role !== "teacher" && (
              <div className={s.localPreview}>
                <VideoTrack
                  trackRef={localCameraTrack}
                  className={s.stageVideo}
                  muted
                />
                <div className={s.localPreviewLabel}>{localName}</div>
              </div>
            )}

            {!isConnected && (
              <div className={s.overlay}>
                <div className={s.overlayTitle}>
                  {isReconnecting
                    ? "Reconnecting to the classroom…"
                    : isConnecting
                      ? "Connecting to the classroom…"
                      : "Connection lost"}
                </div>
                <div className={s.overlayText}>
                  {isReconnecting || isConnecting
                    ? "Your place is preserved. Audio and video will resume automatically."
                    : "Check your internet connection and rejoin. Your lesson context is kept."}
                </div>
                {!isConnecting && !isReconnecting && (
                  <button
                    type="button"
                    className={s.overlayBtn}
                    onClick={() => window.location.reload()}
                  >
                    Reconnect
                  </button>
                )}
              </div>
            )}

            {stageIsScreen && (
              <button
                type="button"
                className={s.stageExpand}
                onClick={() => void toggleScreenStageFullscreen()}
                aria-label={screenStageFullscreen ? "Exit full-screen screen share" : "View shared screen full screen"}
                title={screenStageFullscreen ? "Exit full screen" : "Full screen · landscape"}
              >
                {screenStageFullscreen ? "✕ Exit full screen" : "⛶ Full screen"}
              </button>
            )}

            {audioBlocked && (
              <button
                type="button"
                className={`${s.overlayBtn} ${s.overlayBtnGhost}`}
                style={{ position: "absolute", right: 16, bottom: 66, zIndex: 8 }}
                onClick={() => void room.startAudio()}
              >
                🔊 Enable sound
              </button>
            )}
          </div>

          {!speakerView && (
          <div className={s.thumbs} aria-label="Participants">
            {orderedParticipants.map((participant) => {
              const camera = cameraTrackFor(participant.identity);
              const name = displayName(participant);
              const isTeacher = participant.identity === teacherIdentity;
              const participantHand = hands.find(
                (hand) => hand.user_id === participant.identity
              );
              const quality = String(participant.connectionQuality || "unknown").toLowerCase();
              const qualityLabel =
                quality === "excellent" || quality === "good"
                  ? "Good"
                  : quality === "poor"
                    ? "Fair"
                    : quality === "lost"
                      ? "Weak"
                      : "Online";
              const qualityIcon =
                quality === "excellent" || quality === "good"
                  ? "signal_cellular_alt"
                  : quality === "poor"
                    ? "network_wifi_2_bar"
                    : "wifi";
              return (
                <button
                  type="button"
                  key={participant.identity}
                  className={`${s.thumb} ${
                    selectedIdentity === participant.identity ? s.thumbActive : ""
                  } ${isTeacher ? s.thumbHost : ""}`}
                  onClick={() =>
                    setSelectedIdentity((current) =>
                      current === participant.identity ? null : participant.identity
                    )
                  }
                  title={
                    selectedIdentity === participant.identity
                      ? `Unpin ${name}`
                      : `Pin ${name} to the main screen`
                  }
                  aria-pressed={selectedIdentity === participant.identity}
                >
                  {camera && (
                    <VideoTrack
                      trackRef={camera}
                      className={s.thumbVideo}
                      muted={participant.isLocal}
                    />
                  )}
                  <span className={s.thumbTop}>
                    <span className={`${s.thumbQuality} ${quality === "poor" || quality === "lost" ? s.thumbQualityBad : ""}`}>
                      <span className={`${s.msSm} material-symbols-outlined`} aria-hidden="true">
                        {qualityIcon}
                      </span>
                      {qualityLabel}
                    </span>
                    <span className={s.thumbMedia}>
                      {selectedIdentity === participant.identity && (
                        <span className={`${s.msSm} material-symbols-outlined ${s.thumbPinned}`} aria-hidden="true" title="Pinned to main screen">
                          push_pin
                        </span>
                      )}
                      <span className={`${s.msSm} material-symbols-outlined`} aria-hidden="true">
                        {camera ? "videocam" : "videocam_off"}
                      </span>
                      <span className={`${s.msSm} material-symbols-outlined`} aria-hidden="true">
                        {participant.isMicrophoneEnabled ? "mic" : "mic_off"}
                      </span>
                    </span>
                  </span>
                  <span className={s.thumbBottom}>
                    <span className={s.thumbAvatar}>{initials(name)}</span>
                    <span className={s.thumbName} title={name}>
                      {name}
                      {isTeacher ? " (Host)" : participant.isLocal ? " (You)" : ""}
                    </span>
                    {participantHand && (
                      <span className={s.thumbHand} title="Hand raised" aria-label="Hand raised">✋</span>
                    )}
                    {subscribedParticipantIds.has(participant.identity) && (
                      <span className={s.thumbTick} title="Active subscriber or VIP" aria-label="Subscribed learner">✓</span>
                    )}
                  </span>
                </button>
              );
            })}
          </div>
          )}

          <div className={s.controls}>
            <div className={s.dockGroup}>
              <button
                type="button"
                className={`${s.control} ${micOn ? s.controlOn : s.controlOff} ${
                  !canUseMedia ? s.controlDisabled : ""
                }`}
                onClick={() => void toggleMic()}
                aria-label={
                  canUseMedia ? (micOn ? "Mute microphone" : "Turn on microphone") : "Microphone unavailable"
                }
                title={
                  canUseMedia
                    ? micOn
                      ? "Mute microphone"
                      : "Turn on microphone"
                    : "The teacher must invite you to speak"
                }
              >
                <span className={`${s.ms} material-symbols-outlined`} aria-hidden="true">
                  {micOn ? "mic" : "mic_off"}
                </span>
                <span className={s.controlLabel}>
                  {canUseMedia ? (micOn ? "Mute" : "Unmute") : "Muted"}
                </span>
              </button>

              <button
                type="button"
                className={`${s.control} ${camOn ? s.controlOn : s.controlOff} ${
                  !canUseMedia ? s.controlDisabled : ""
                }`}
                onClick={() => void toggleCamera()}
                title={
                  canUseMedia
                    ? camOn
                      ? "Turn off camera"
                      : "Turn on camera"
                    : "The teacher must invite you to use your camera"
                }
                aria-label={camOn ? "Turn off camera" : "Turn on camera"}
              >
                <span className={`${s.ms} material-symbols-outlined`} aria-hidden="true">
                  {camOn ? "videocam" : "videocam_off"}
                </span>
                <span className={s.controlLabel}>{camOn ? "Stop video" : "Start video"}</span>
              </button>
              <button
                type="button"
                className={`${s.control} ${!canUseMedia ? s.controlDisabled : ""}`}
                onClick={() => void switchTeacherCamera()}
                title={cameraFacing === "user" ? "Switch to back camera" : "Switch to front camera"}
                aria-label={cameraFacing === "user" ? "Switch to back camera" : "Switch to front camera"}
              >
                <span className={`${s.ms} material-symbols-outlined`} aria-hidden="true">
                  cameraswitch
                </span>
                <span className={s.controlLabel}>Flip</span>
              </button>
            </div>

            <div className={s.dockGroup}>
              <button
                type="button"
                className={`${s.control} ${screenOn ? s.controlActive : ""} ${
                  !canUseMedia || !screenShareSupported ? s.controlDisabled : ""
                }`}
                onClick={() => void toggleScreenShare()}
                title={screenShareSupported ? "Share your screen" : "Screen sharing is not supported in this browser"}
                aria-label={screenOn ? "Stop sharing your screen" : "Share your screen"}
              >
                <span className={`${s.ms} material-symbols-outlined`} aria-hidden="true">
                  present_to_all
                </span>
                <span className={s.controlLabel}>{screenOn ? "Stop share" : "Share"}</span>
              </button>

              <button
                type="button"
                className={`${s.control} ${showReactionPicker ? s.controlActive : ""}`}
                onClick={() => setShowReactionPicker((visible) => !visible)}
                aria-expanded={showReactionPicker}
                title="Send a classroom reaction"
              >
                <span className={`${s.ms} material-symbols-outlined`} aria-hidden="true">
                  mood
                </span>
                <span className={s.controlLabel}>React</span>
              </button>

              {role === "student" && !guest && (
                <button
                  type="button"
                  className={`${s.control} ${handRaised ? s.controlActive : ""}`}
                  onClick={() => void toggleHand()}
                  title={handRaised ? "Lower your hand" : "Raise your hand"}
                >
                  <span className={`${s.ms} material-symbols-outlined`} aria-hidden="true">
                    front_hand
                  </span>
                  <span className={s.controlLabel}>{handRaised ? "Hand raised" : "Raise hand"}</span>
                </button>
              )}

              {role === "teacher" && (
                <button
                  type="button"
                  className={`${s.control} ${conversationEnabled ? s.controlOn : s.controlOff}`}
                  onClick={() => void toggleConversations()}
                  disabled={updatingConversations}
                  title={conversationEnabled ? "Disable student conversations" : "Enable student conversations"}
                >
                  <span className={`${s.ms} material-symbols-outlined`} aria-hidden="true">
                    {conversationEnabled ? "forum" : "comments_disabled"}
                  </span>
                  <span className={s.controlLabel}>
                    {updatingConversations ? "Updating…" : conversationEnabled ? "Chat on" : "Chat off"}
                  </span>
                </button>
              )}

              <button
                type="button"
                className={`${s.control} ${activeTab === "people" && panel ? s.controlActive : ""}`}
                onClick={() => setPanel(activeTab === "people" && panel ? null : "people")}
                title="Participants"
                aria-label="Participants"
              >
                <span className={`${s.ms} material-symbols-outlined`} aria-hidden="true">
                  group
                </span>
                <span className={s.controlLabel}>{participants.length}</span>
              </button>

              <button
                type="button"
                className={`${s.control} ${activeTab === "chat" && panel ? s.controlActive : ""}`}
                onClick={() => setPanel(activeTab === "chat" && panel ? null : "chat")}
                title="Chat"
                aria-label="Chat"
              >
                <span className={`${s.ms} material-symbols-outlined`} aria-hidden="true">
                  chat
                </span>
                <span className={s.controlLabel}>Chat</span>
                {unread > 0 && <span className={s.badgeDot}>{unread > 9 ? "9+" : unread}</span>}
              </button>

              <button
                type="button"
                className={`${s.control} ${activeTab === "library" && panel ? s.controlActive : ""}`}
                onClick={() => setPanel(activeTab === "library" && panel ? null : "library")}
                title="Class library"
                aria-label="Class library"
              >
                <span className={`${s.ms} material-symbols-outlined`} aria-hidden="true">
                  menu_book
                </span>
                <span className={s.controlLabel}>Library</span>
                {sharedBook && <span className={s.badgeDot}>1</span>}
              </button>

              <button
                type="button"
                className={`${s.control} ${calculatorOpen ? s.controlActive : ""}`}
                onClick={() => setCalculatorOpen((value) => !value)}
                title="Open calculator"
                aria-label="Open calculator"
                aria-pressed={calculatorOpen}
              >
                <span className={`${s.ms} material-symbols-outlined`} aria-hidden="true">
                  calculate
                </span>
                <span className={s.controlLabel}>Calculator</span>
              </button>

              <FeedbackWidget lessonId={lessonId} compact />
            </div>

            {showReactionPicker && (
              <div className={s.reactionPicker} role="group" aria-label="Choose a reaction">
                {["👍", "👎", "👏", "❤️", "🎉"].map((emoji) => (
                  <button
                    key={emoji}
                    type="button"
                    className={s.reactionEmoji}
                    onClick={() => void sendReaction(emoji)}
                    aria-label={`Send ${emoji} reaction`}
                  >
                    {emoji}
                  </button>
                ))}
              </div>
            )}
          </div>
        </div>

        <aside className={`${s.side} ${panel ? s.sideOpen : ""}`}>
          <div className={s.sideHeader}>
            <div className={s.sideTabs} role="tablist" aria-label="Classroom sidebar">
              <button
                type="button"
                role="tab"
                aria-selected={activeTab === "chat"}
                className={`${s.sideTab} ${activeTab === "chat" ? s.sideTabActive : ""}`}
                onClick={() => setPanel("chat")}
              >
                Chat
              </button>
              <button
                type="button"
                role="tab"
                aria-selected={activeTab === "people"}
                className={`${s.sideTab} ${activeTab === "people" ? s.sideTabActive : ""}`}
                onClick={() => setPanel("people")}
              >
                Participants ({participants.length})
                {hands.length ? <span className={s.sideHand}>✋ {hands.length}</span> : null}
              </button>
              <button
                type="button"
                role="tab"
                aria-selected={activeTab === "library"}
                className={`${s.sideTab} ${activeTab === "library" ? s.sideTabActive : ""}`}
                onClick={() => setPanel("library")}
              >
                Library
                {sharedBook ? <span className={s.sideHand}>●</span> : null}
              </button>
            </div>
            <span className={s.sideHd}>HD</span>
            <button
              type="button"
              className={s.closeSide}
              aria-label="Close panel"
              onClick={() => setPanel(null)}
            >
              ✕
            </button>
          </div>

          {role === "teacher" && activeTab === "people" && (
            <div className={s.bulkSpeaking}>
              <button
                type="button"
                className={everyoneCanSpeak ? s.bulkSpeakingOff : s.bulkSpeakingOn}
                onClick={() => void toggleEveryoneSpeaking()}
                disabled={updatingEveryone || speakableParticipants.length === 0}
              >
                {updatingEveryone
                  ? "Updating speaking access…"
                  : everyoneCanSpeak
                    ? "Disallow everyone to speak"
                    : "Allow everyone to speak"}
              </button>
            </div>
          )}

          {notice && (
            <div
              className={`${s.notice} ${
                noticeTone === "error" ? s.noticeError : noticeTone === "warn" ? s.noticeWarn : ""
              }`}
            >
              {notice}
            </div>
          )}

          {activeTab === "chat" ? (
            <>
              <div className={s.chatList} ref={chatListRef}>
                {messages.length === 0 ? (
                  <div className={s.chatEmpty}>
                    No messages yet.
                    <br />
                    {guest
                      ? "Sign in to take part in the classroom conversation."
                      : role === "teacher"
                        ? "Send an announcement or start the conversation."
                        : "Ask a question or send a private message to the teacher."}
                  </div>
                ) : (
                  messages.map((message) => {
                    const announcement = message.kind === "announcement";
                    const privateMessage = message.kind === "private";
                    return (
                      <div
                        key={message.id}
                        className={`${s.msg} ${message.is_mine ? s.msgMine : ""} ${
                          announcement ? s.msgAnnouncement : ""
                        } ${privateMessage ? s.msgPrivate : ""}`}
                      >
                        <div className={s.msgMeta}>
                          <strong>{message.sender_name}</strong>
                          {message.sender_role === "teacher" && (
                            <span className={s.msgTag}>Teacher</span>
                          )}
                          {announcement && <span className={s.msgTag}>Announcement</span>}
                          {privateMessage && (
                            <span className={s.msgTag}>
                              {message.is_mine
                                ? `Private → ${message.recipient_name || "Teacher"}`
                                : "Private → you"}
                            </span>
                          )}
                          <span>{formatTime(message.created_at)}</span>
                        </div>
                        <div className={s.msgBubble}>{message.text}</div>
                      </div>
                    );
                  })
                )}
              </div>

              <div className={s.composer}>
                {!conversationEnabled && role !== "teacher" && (
                  <div className={s.conversationNotice}>The teacher has temporarily disabled conversations.</div>
                )}
                {guest && (
                  <div className={s.chatEmpty} style={{ padding: "2px 0" }}>
                    Sign in to send messages and join the class discussion.
                  </div>
                )}
                <div className={s.composerRow}>
                  <button
                    type="button"
                    className={`${s.modeBtn} ${mode === "public" ? s.modeBtnActive : ""}`}
                    onClick={() => setMode("public")}
                  >
                    Everyone
                  </button>
                  <button
                    type="button"
                    className={`${s.modeBtn} ${mode === "private" ? s.modeBtnActive : ""}`}
                    onClick={() => setMode("private")}
                  >
                    Private
                  </button>
                  {role === "teacher" && (
                    <button
                      type="button"
                      className={`${s.modeBtn} ${
                        mode === "announcement" ? s.modeBtnActive : ""
                      }`}
                      onClick={() => setMode("announcement")}
                    >
                      Announcement
                    </button>
                  )}
                </div>
                {mode === "private" && (
                  <select
                    className={s.recipientSelect}
                    value={recipientId}
                    onChange={(event) => setRecipientId(event.target.value)}
                  >
                    {privateRecipients.length === 0 && (
                      <option value="">No recipient available</option>
                    )}
                    {privateRecipients.map((recipient) => (
                      <option key={recipient.id} value={recipient.id}>
                        {recipient.name}
                      </option>
                    ))}
                  </select>
                )}
                <div className={s.inputRow}>
                  <textarea
                    className={s.textarea}
                    rows={1}
                    placeholder={
                      mode === "announcement"
                        ? "Send an announcement to the whole class…"
                        : mode === "private"
                          ? "Send a private message…"
                          : "Message everyone in the classroom…"
                    }
                    value={draft}
                    onChange={(event) => setDraft(event.target.value)}
                    disabled={guest || (!conversationEnabled && role !== "teacher")}
                    onKeyDown={(event) => {
                      if (event.key === "Enter" && !event.shiftKey) {
                        event.preventDefault();
                        void sendMessage();
                      }
                    }}
                  />
                  <button
                    type="button"
                    className={s.sendBtn}
                    disabled={sending || guest || (!conversationEnabled && role !== "teacher") || !draft.trim()}
                    onClick={() => void sendMessage()}
                    aria-label="Send message"
                    title="Send message"
                  >
                    <span className={`${s.ms} material-symbols-outlined`} aria-hidden="true">
                      {sending ? "hourglass_top" : "send"}
                    </span>
                  </button>
                </div>
              </div>
            </>
          ) : activeTab === "library" ? (
            <div className={s.libraryPanel}>
              {libraryNotice && <div className={s.libraryNotice} role="status">{libraryNotice}</div>}

              {sharedBook && (
                <div className={s.sharedBookCard}>
                  <span className={s.sharedBookKicker}>
                    <span className={`${s.msSm} material-symbols-outlined`} aria-hidden="true">menu_book</span>
                    On the classroom screen
                  </span>
                  <strong className={s.sharedBookTitle}>{sharedBook.title}</strong>
                  <span className={s.sharedBookMeta}>{sharedBook.author || "Class library"}</span>
                  <div className={s.sharedBookActions}>
                    <button
                      type="button"
                      className={s.sharedBookOpen}
                      onClick={() => {
                        setLocalBook(null);
                        setBookOpen(true);
                      }}
                    >
                      Open book
                    </button>
                    {localBook && (
                      <button type="button" className={s.sharedBookFollow} onClick={followTeacherBook}>
                        Follow teacher
                      </button>
                    )}
                  </div>
                </div>
              )}

              {role === "teacher" && (
                <section className={s.libraryUpload}>
                  <h3 className={s.librarySectionTitle}>Add a book</h3>
                  <label className={s.libraryField}>
                    <span>Title</span>
                    <input
                      value={uploadTitle}
                      onChange={(event) => setUploadTitle(event.target.value)}
                      maxLength={180}
                      placeholder="e.g. A Level Physics — Mechanics"
                    />
                  </label>
                  <label className={s.libraryField}>
                    <span>Author</span>
                    <input
                      value={uploadAuthor}
                      onChange={(event) => setUploadAuthor(event.target.value)}
                      maxLength={160}
                      placeholder="Optional"
                    />
                  </label>
                  <label className={s.libraryField}>
                    <span>Description</span>
                    <textarea
                      value={uploadDescription}
                      onChange={(event) => setUploadDescription(event.target.value)}
                      rows={2}
                      maxLength={600}
                      placeholder="Optional notes for learners"
                    />
                  </label>
                  <label className={s.libraryFilePick}>
                    <span className={`${s.msSm} material-symbols-outlined`} aria-hidden="true">upload_file</span>
                    <span>{uploadFile ? uploadFile.name : "Choose a PDF or image"}</span>
                    <input
                      type="file"
                      accept=".pdf,application/pdf,image/png,image/jpeg,image/webp,image/gif"
                      onChange={(event) => {
                        const file = event.target.files?.[0] || null;
                        setUploadFile(file);
                        if (file && !uploadTitle.trim()) setUploadTitle(file.name.replace(/\.[^.]+$/, ""));
                      }}
                    />
                  </label>
                  <button
                    type="button"
                    className={s.libraryUploadBtn}
                    onClick={() => void uploadBook()}
                    disabled={uploadingBook || !uploadFile}
                  >
                    <span className={`${s.msSm} material-symbols-outlined`} aria-hidden="true">library_add</span>
                    {uploadingBook ? "Uploading…" : "Upload to library"}
                  </button>
                  <p className={s.libraryHelp}>PDF and image books up to 30 MB. Learners can download every book you share.</p>
                </section>
              )}

              <div className={s.librarySearchRow}>
                <span className={`${s.msSm} material-symbols-outlined`} aria-hidden="true">search</span>
                <input
                  className={s.librarySearch}
                  value={librarySearch}
                  onChange={(event) => setLibrarySearch(event.target.value)}
                  placeholder={role === "teacher" ? "Search your uploaded books" : "Search the class library"}
                />
                <button type="button" className={s.libraryRefresh} onClick={() => void loadLibrary()} aria-label="Refresh library">
                  <span className={`${s.msSm} material-symbols-outlined`} aria-hidden="true">refresh</span>
                </button>
              </div>

              {libraryLoading ? (
                <div className={s.libraryEmpty}>Loading the library…</div>
              ) : libraryBooks.length ? (
                <div className={s.libraryList}>
                  {libraryBooks.map((book) => (
                    <article key={book.id} className={s.libraryBook}>
                      <span className={s.libraryBookIcon} aria-hidden="true">
                        <span className={`${s.ms} material-symbols-outlined`}>
                          {isImageBook(book) ? "image" : "picture_as_pdf"}
                        </span>
                      </span>
                      <div className={s.libraryBookBody}>
                        <strong className={s.libraryBookTitle}>{book.title}</strong>
                        <span className={s.libraryBookMeta}>
                          {book.author || "Class library"} · {formatBytes(book.file_size)}
                          {book.teacher_name ? ` · ${book.teacher_name}` : ""}
                        </span>
                        <div className={s.libraryBookActions}>
                          <button type="button" className={s.libraryBookOpen} onClick={() => openLibraryBook(book)}>
                            Open
                          </button>
                          <button type="button" className={s.libraryBookAction} onClick={() => void downloadBook(book)}>
                            Download
                          </button>
                          {role === "teacher" && (
                            <button
                              type="button"
                              className={s.libraryBookShare}
                              onClick={() => void shareBook(book)}
                              disabled={sharedBook?.id === book.id}
                            >
                              {sharedBook?.id === book.id ? "On screen" : "Share"}
                            </button>
                          )}
                        </div>
                      </div>
                    </article>
                  ))}
                </div>
              ) : (
                <div className={s.libraryEmpty}>
                  <span className={`${s.ms} material-symbols-outlined`} aria-hidden="true">menu_book</span>
                  <strong>{role === "teacher" ? "Your library is empty" : "No books yet"}</strong>
                  <span>
                    {role === "teacher"
                      ? "Upload a PDF or image book and share it to the classroom screen."
                      : "Your teacher's books will appear here when they are uploaded."}
                  </span>
                </div>
              )}
            </div>
          ) : (
            <div className={s.peopleList}>
              {orderedParticipants.map((participant) => {
                const name = displayName(participant);
                const isTeacher = participant.identity === teacherIdentity;
                const participantHand = hands.find(
                  (hand) => hand.user_id === participant.identity
                );
                const isSelf = participant.isLocal;
                const canModerate = role === "teacher" && !isTeacher && !isSelf;
                return (
                  <div key={participant.identity} className={s.person}>
                    <div className={s.personTop}>
                      {subscribedParticipantIds.has(participant.identity) && (
                        <span className={s.subscriberTick} title="Active subscriber or VIP" aria-label="Subscribed learner">✓</span>
                      )}
                      <span className={s.personAvatar}>{initials(name)}</span>
                      <div className={s.personInfo}>
                        <div className={s.personName}>
                          {name}
                          {isSelf ? " (you)" : ""}
                        </div>
                        <div className={s.personRole}>
                          {isTeacher ? "Teacher" : "Student"}
                        </div>
                        <span
                          className={s.flag}
                          title={`Network quality: ${String(participant.connectionQuality || "unknown")}`}
                          style={{
                            display: "inline-flex",
                            alignItems: "center",
                            gap: 5,
                            marginTop: 5,
                            background: participant.connectionQuality === "excellent" || participant.connectionQuality === "good" ? "rgba(0,81,60,.10)" : participant.connectionQuality === "poor" || participant.connectionQuality === "lost" ? "rgba(186,26,26,.10)" : "rgba(111,121,116,.12)",
                            color: participant.connectionQuality === "excellent" || participant.connectionQuality === "good" ? "#00513C" : participant.connectionQuality === "poor" || participant.connectionQuality === "lost" ? "#BA1A1A" : "#52675B",
                          }}
                        >
                          <span aria-hidden="true" style={{ display: "inline-flex", alignItems: "flex-end", gap: 2, height: 14 }}>
                            {[5, 8, 11, 14].map((height, index) => {
                              const quality = String(participant.connectionQuality || "unknown").toLowerCase();
                              const active = quality === "excellent" ? 4 : quality === "good" ? 3 : quality === "poor" ? 2 : quality === "lost" ? 0 : 1;
                              return <span key={height} style={{ width: 3, height, borderRadius: "2px 2px 0 0", background: index < active ? "currentColor" : "rgba(148,163,184,.35)" }} />;
                            })}
                          </span>
                          {String(participant.connectionQuality || "unknown").replace(/^./, (c) => c.toUpperCase())}
                        </span>
                      </div>
                      <div className={s.personFlags}>
                        {isTeacher && <span className={`${s.flag} ${s.flagTeacher}`}>Teacher</span>}
                        {participantHand && (
                          <span className={`${s.flag} ${s.flagHand}`}>✋ Hand</span>
                        )}
                        {!participant.isMicrophoneEnabled && (
                          <span className={`${s.flag} ${s.flagMuted}`}>Muted</span>
                        )}
                      </div>
                    </div>

                    {canModerate && (
                      <div className={s.personActions}>
                        <button
                          type="button"
                          className={`${s.personBtn} ${s.personBtnPrimary}`}
                          onClick={() => void setSpeaking(participant.identity, true)}
                        >
                          Invite to speak
                        </button>
                        <button
                          type="button"
                          className={s.personBtn}
                          onClick={() => void setSpeaking(participant.identity, false)}
                        >
                          Revoke
                        </button>
                        <button
                          type="button"
                          className={s.personBtn}
                          onClick={() => void moderate(participant.identity, "mute_audio")}
                        >
                          Mute
                        </button>
                        <button
                          type="button"
                          className={s.personBtn}
                          onClick={() => void moderate(participant.identity, "stop_video")}
                        >
                          Stop video
                        </button>
                        <button
                          type="button"
                          className={s.personBtn}
                          onClick={() => void moderate(participant.identity, "stop_screen_share")}
                        >
                          Stop screen
                        </button>
                        <button
                          type="button"
                          className={`${s.personBtn} ${s.personBtnDanger}`}
                          onClick={() => void moderate(participant.identity, "remove")}
                        >
                          Remove
                        </button>
                        {participantHand && (
                          <button
                            type="button"
                            className={s.personBtn}
                            onClick={() => void dismissHand(participant.identity)}
                          >
                            Dismiss hand
                          </button>
                        )}
                      </div>
                    )}
                  </div>
                );
              })}
            </div>
          )}
        </aside>
      </div>

      <Calculator open={calculatorOpen} onClose={() => setCalculatorOpen(false)} />

      {namePrompt && role === "student" && !guest && (
        <div className={s.modalBackdrop} role="dialog" aria-modal="true" aria-labelledby="name-prompt-title">
          <div className={s.nameDialog}>
            <div className={s.nameDialogHead}>
              <span className={`${s.nameDialogIcon} material-symbols-outlined`} aria-hidden="true">badge</span>
              <div>
                <span className={s.nameDialogKicker}>Your classroom name</span>
                <h2 id="name-prompt-title" className={s.nameDialogTitle}>Add your name</h2>
              </div>
            </div>
            <p className={s.nameDialogText}>
              Your teacher and classmates see your name on the lesson screen. Please add it before you continue.
            </p>
            <div className={s.nameFields}>
              <label className={s.nameField}>
                <span>First name</span>
                <input
                  value={nameFirst}
                  onChange={(event) => setNameFirst(event.target.value)}
                  autoComplete="given-name"
                  maxLength={60}
                  placeholder="e.g. Amina"
                />
              </label>
              <label className={s.nameField}>
                <span>Last name</span>
                <input
                  value={nameLast}
                  onChange={(event) => setNameLast(event.target.value)}
                  autoComplete="family-name"
                  maxLength={60}
                  placeholder="e.g. Nakato"
                />
              </label>
            </div>
            <div className={s.nameActions}>
              <button type="button" className={s.nameLater} onClick={() => setNamePrompt(false)} disabled={nameSaving}>
                Later
              </button>
              <button type="button" className={s.nameSave} onClick={() => void saveName()} disabled={nameSaving || !nameFirst.trim()}>
                {nameSaving ? "Saving…" : "Save my name"}
              </button>
            </div>
          </div>
        </div>
      )}

      <RoomAudioRenderer />
    </div>
  );
}
