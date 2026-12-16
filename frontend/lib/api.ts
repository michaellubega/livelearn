const API_BASE = "/api/backend";
const IDLE_LIMIT_MS = 48 * 60 * 60 * 1000;
const ACTIVITY_KEY = "olm_last_activity";
const ACCESS_KEY = "olm_access";
const REFRESH_KEY = "olm_refresh";

export function getAccessToken() {
  if (typeof window === "undefined") return null;
  return window.localStorage.getItem(ACCESS_KEY);
}

export function saveTokens(access: string, refresh: string) {
  window.localStorage.setItem(ACCESS_KEY, access);
  window.localStorage.setItem(REFRESH_KEY, refresh);
  window.localStorage.setItem(ACTIVITY_KEY, String(Date.now()));
}

export function clearTokens() {
  if (typeof window === "undefined") return;
  window.localStorage.removeItem(ACCESS_KEY);
  window.localStorage.removeItem(REFRESH_KEY);
  window.localStorage.removeItem(ACTIVITY_KEY);
}

function expireSession() {
  if (typeof window === "undefined") return;
  clearTokens();
  window.dispatchEvent(new Event("livelearn:session-expired"));
}

function sessionExpiredFromInactivity() {
  if (typeof window === "undefined") return false;
  const last = Number(window.localStorage.getItem(ACTIVITY_KEY) || 0);
  return !last || Date.now() - last >= IDLE_LIMIT_MS;
}

export function recordUserActivity() {
  if (typeof window === "undefined" || !getAccessToken()) return;
  if (sessionExpiredFromInactivity()) {
    expireSession();
    return;
  }
  window.localStorage.setItem(ACTIVITY_KEY, String(Date.now()));
}

let activityTrackingStarted = false;
export function startSessionActivityTracking() {
  if (typeof window === "undefined" || activityTrackingStarted) return;
  activityTrackingStarted = true;
  const update = () => recordUserActivity();
  ["pointerdown", "keydown", "touchstart", "scroll"].forEach(eventName =>
    window.addEventListener(eventName, update, { passive: true })
  );
  window.addEventListener("storage", event => {
    if (event.key === ACCESS_KEY && !event.newValue) {
      expireSession();
    }
  });
  window.setInterval(() => {
    if (getAccessToken() && sessionExpiredFromInactivity()) {
      expireSession();
    }
  }, 60_000);
}

let refreshInFlight: Promise<boolean> | null = null;
async function refreshAccessToken(): Promise<boolean> {
  if (typeof window === "undefined" || sessionExpiredFromInactivity()) {
    clearTokens();
    return false;
  }
  if (refreshInFlight) return refreshInFlight;
  refreshInFlight = (async () => {
    const refresh = window.localStorage.getItem(REFRESH_KEY);
    if (!refresh) return false;
    try {
      const response = await fetch(`${API_BASE}/auth/token/refresh/`, {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ refresh }),
        cache: "no-store",
      });
      if (!response.ok) return false;
      const payload = await response.json() as { access?: string; refresh?: string };
      if (!payload.access) return false;
      window.localStorage.setItem(ACCESS_KEY, payload.access);
      if (payload.refresh) window.localStorage.setItem(REFRESH_KEY, payload.refresh);
      return true;
    } catch {
      return false;
    }
  })().finally(() => { refreshInFlight = null; });
  const ok = await refreshInFlight;
  if (!ok) clearTokens();
  return ok;
}

export async function apiRequest<T>(path: string, options: RequestInit = {}, authenticated = false): Promise<T> {
  if (authenticated && typeof window !== "undefined") {
    if (sessionExpiredFromInactivity()) {
      expireSession();
      throw new Error("Your session expired after 2 days of inactivity. Please sign in again.");
    }
    recordUserActivity();
  }
  const send = async () => {
    const headers = new Headers(options.headers || {});
    if (!(options.body instanceof FormData) && options.body) headers.set("Content-Type", "application/json");
    if (authenticated) {
      const token = getAccessToken();
      if (token) headers.set("Authorization", `Bearer ${token}`);
    }
    return fetch(`${API_BASE}${path.startsWith("/") ? path : `/${path}`}`, {
      ...options, headers, cache: "no-store",
    });
  };
  let response = await send();
  if (authenticated && response.status === 401 && await refreshAccessToken()) {
    response = await send();
  }
  if (authenticated && response.status === 401) {
    expireSession();
    throw new Error("Your session expired. Please sign in again.");
  }
  const payload = await response.json().catch(() => ({}));
  if (!response.ok) {
    const detail = payload.detail || Object.values(payload).flat().join(" ") || "Request failed. Please try again.";
    throw new Error(String(detail));
  }
  return payload as T;
}
