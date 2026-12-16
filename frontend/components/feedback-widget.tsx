"use client";

import { useState } from "react";
import { apiRequest } from "@/lib/api";
import f from "./feedback-widget.module.css";

type Kind = "suggestion" | "bug";

export default function FeedbackWidget({
  lessonId,
  compact = false,
}: {
  lessonId?: string;
  compact?: boolean;
}) {
  const [open, setOpen] = useState(false);
  const [kind, setKind] = useState<Kind>("suggestion");
  const [message, setMessage] = useState("");
  const [sending, setSending] = useState(false);
  const [notice, setNotice] = useState("");
  const [error, setError] = useState("");

  const submit = async () => {
    if (message.trim().length < 5) {
      setError("Tell us a little more so we can act on it.");
      return;
    }
    setSending(true);
    setError("");
    setNotice("");
    try {
      const result = await apiRequest<{ detail: string }>(
        "/classrooms/feedback/",
        {
          method: "POST",
          body: JSON.stringify({
            kind,
            message: message.trim(),
            page: typeof window !== "undefined" ? window.location.pathname : "",
            ...(lessonId ? { lesson_id: lessonId } : {}),
          }),
        },
        true
      );
      setNotice(result.detail || "Thank you. Your feedback has been sent.");
      setMessage("");
    } catch (caught) {
      setError(caught instanceof Error ? caught.message : "Could not send feedback. Please try again.");
    } finally {
      setSending(false);
    }
  };

  return (
    <>
      <button
        type="button"
        className={compact ? f.triggerCompact : f.trigger}
        onClick={() => {
          setOpen(true);
          setNotice("");
          setError("");
        }}
        title="Suggest a feature or report a bug"
        aria-label="Suggest a feature or report a bug"
      >
        <span className={`${f.triggerIcon} material-symbols-outlined`} aria-hidden="true">help</span>
        {!compact && <span>Feedback</span>}
      </button>

      {open && (
        <div className={f.backdrop} role="dialog" aria-modal="true" aria-labelledby="feedback-title">
          <div className={f.dialog}>
            <div className={f.head}>
              <div>
                <span className={f.kicker}>LiveLearn support</span>
                <h2 id="feedback-title" className={f.title}>Help us improve</h2>
              </div>
              <button type="button" className={f.close} onClick={() => setOpen(false)} aria-label="Close feedback">✕</button>
            </div>

            <div className={f.kindGrid} role="group" aria-label="Feedback type">
              <button
                type="button"
                className={`${f.kindBtn} ${kind === "suggestion" ? f.kindActive : ""}`}
                onClick={() => setKind("suggestion")}
                aria-pressed={kind === "suggestion"}
              >
                <span className={`${f.kindIcon} material-symbols-outlined`} aria-hidden="true">lightbulb</span>
                Suggest a feature
              </button>
              <button
                type="button"
                className={`${f.kindBtn} ${kind === "bug" ? f.kindActive : ""}`}
                onClick={() => setKind("bug")}
                aria-pressed={kind === "bug"}
              >
                <span className={`${f.kindIcon} material-symbols-outlined`} aria-hidden="true">bug_report</span>
                Report a bug
              </button>
            </div>

            <label className={f.field}>
              <span className={f.label}>{kind === "bug" ? "What went wrong?" : "What should we build?"}</span>
              <textarea
                className={f.textarea}
                rows={4}
                maxLength={4000}
                value={message}
                onChange={(event) => setMessage(event.target.value)}
                placeholder={
                  kind === "bug"
                    ? "Describe what happened, what you expected, and the device you used."
                    : "Describe the feature and how it would help your lessons."
                }
              />
            </label>

            {error && <p className={f.error} role="alert">{error}</p>}
            {notice && <p className={f.success} role="status">{notice}</p>}

            <div className={f.actions}>
              <button type="button" className={f.cancel} onClick={() => setOpen(false)} disabled={sending}>
                Cancel
              </button>
              <button type="button" className={f.send} onClick={() => void submit()} disabled={sending}>
                {sending ? "Sending…" : "Send feedback"}
              </button>
            </div>
          </div>
        </div>
      )}
    </>
  );
}
