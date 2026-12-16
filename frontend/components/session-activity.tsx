"use client";

import { useEffect } from "react";
import { useRouter } from "next/navigation";
import { startSessionActivityTracking } from "@/lib/api";
import { isProtectedPath, signInPath } from "@/lib/auth";

export default function SessionActivity() {
  const router = useRouter();
  useEffect(() => {
    startSessionActivityTracking();
    const onExpired = () => {
      const pathname = window.location.pathname;
      if (!isProtectedPath(pathname)) return;
      const next = `${pathname}${window.location.search}${window.location.hash}`;
      router.replace(signInPath(next, "session-expired"));
    };
    window.addEventListener("livelearn:session-expired", onExpired);
    return () => window.removeEventListener("livelearn:session-expired", onExpired);
  }, [router]);
  return null;
}
