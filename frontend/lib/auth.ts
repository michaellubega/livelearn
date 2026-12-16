import { postAuthDestination } from "./device";

const AUTH_PATHS = new Set(["/login", "/register"]);
const AUTH_BASE = "http://livelearn.local";
const PROTECTED_PREFIXES = [
  "/dashboard",
  "/live-lessons",
  "/profile",
  "/lecturer",
  "/admin-dashboard",
  "/classroom",
  "/mobile",
];

type ReplaceRouter = {
  replace: (href: string) => void;
};

/**
 * Return a safe same-origin path for post-login navigation. Rejects external
 * URLs, protocol-relative URLs, control characters, and auth pages so the
 * login form can never bounce a visitor into a loop or off the site.
 */
export function sanitizeNextPath(value: string | null | undefined): string | null {
  if (!value) return null;
  const trimmed = value.trim();
  if (!trimmed.startsWith("/") || trimmed.startsWith("//")) return null;
  if (trimmed.includes("\\") || /[\u0000-\u001f\u007f]/.test(trimmed)) return null;
  try {
    const url = new URL(trimmed, AUTH_BASE);
    if (url.origin !== AUTH_BASE) return null;
    if (AUTH_PATHS.has(url.pathname)) return null;
    if (url.pathname.startsWith("/api/")) return null;
    return `${url.pathname}${url.search}${url.hash}`;
  } catch {
    return null;
  }
}

export function isAuthPath(pathname: string): boolean {
  return AUTH_PATHS.has(pathname);
}

export function isProtectedPath(pathname: string): boolean {
  return PROTECTED_PREFIXES.some(
    (prefix) => pathname === prefix || pathname.startsWith(`${prefix}/`)
  );
}

export function signInPath(next?: string | null, reason?: string): string {
  const params = new URLSearchParams();
  const safeNext = sanitizeNextPath(next);
  if (safeNext) params.set("next", safeNext);
  if (reason) params.set("reason", reason);
  const query = params.toString();
  return query ? `/login?${query}` : "/login";
}

export function currentPath(): string {
  if (typeof window === "undefined") return "";
  return `${window.location.pathname}${window.location.search}${window.location.hash}`;
}

export function redirectToSignIn(
  router: ReplaceRouter,
  options: { next?: string; reason?: string } = {}
) {
  if (typeof window === "undefined") return;
  const next = options.next ?? currentPath();
  router.replace(signInPath(next, options.reason));
}

/** Where an authenticated visitor should go after completing the login form. */
export function postLoginDestination(): string {
  if (typeof window === "undefined") return postAuthDestination();
  const next = sanitizeNextPath(
    new URLSearchParams(window.location.search).get("next")
  );
  return next || postAuthDestination();
}
