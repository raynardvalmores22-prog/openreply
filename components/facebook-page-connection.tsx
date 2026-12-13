"use client";

import { useSearchParams } from "next/navigation";
import { useEffect, useState } from "react";

type PageOption = { id: string; name: string; username: string | null };

const NOTICES: Record<string, { tone: "error" | "warning" | "success"; text: string }> = {
  connected: { tone: "success", text: "Facebook Page connected. Create a campaign and pick it as the account." },
  denied: { tone: "warning", text: "Facebook connection cancelled. Start again and allow all requested permissions." },
  invalid: { tone: "error", text: "The Facebook login link expired. Click Connect Facebook Page again." },
  forbidden: { tone: "error", text: "Only workspace owners and admins can connect a Facebook Page." },
  already_connected: { tone: "warning", text: "That Facebook Page is already connected to another workspace." },
  no_pages: { tone: "warning", text: "Facebook returned no Pages. In the Facebook login, tick the Page you want under “Choose the Pages”." },
};

const TONES = {
  error: "border-error/20 bg-error/10 text-error",
  warning: "border-warning/20 bg-warning/10 text-warning",
  success: "border-success/20 bg-success/10 text-success",
};

/**
 * Connect a Facebook Page for comment → Messenger DM campaigns. Shows the
 * outcome of the OAuth round trip (?facebook=...) and, when the login returned
 * several Pages, a picker so the right one is chosen explicitly.
 */
export function FacebookPageConnection({ onConnected }: { onConnected?: () => void }) {
  const searchParams = useSearchParams();
  const status = searchParams.get("facebook");
  const [pages, setPages] = useState<PageOption[] | null>(null);
  const [actionMessage, setMessage] = useState<{ tone: keyof typeof TONES; text: string } | null>(null);
  const [busy, setBusy] = useState<string | null>(null);

  // The OAuth outcome comes straight from the URL; only the picker needs a fetch.
  const statusMessage: { tone: keyof typeof TONES; text: string } | null =
    status === "misconfigured"
      ? {
          tone: "error",
          text: `Facebook app not configured. Set: ${searchParams.get("missing") ?? "FACEBOOK_APP_ID, FACEBOOK_APP_SECRET"}`,
        }
      : status === "failed"
        ? { tone: "error", text: `Facebook connection failed: ${searchParams.get("reason") ?? "unknown error"}` }
        : status
          ? NOTICES[status] ?? null
          : null;
  const message = actionMessage ?? statusMessage;

  useEffect(() => {
    if (status !== "choose") return;
    let cancelled = false;
    fetch("/api/facebook/pages")
      .then((res) => res.json())
      .then((payload) => {
        if (cancelled) return;
        if (payload.success) setPages(payload.data);
        else setMessage({ tone: "error", text: "The Page list expired. Click Connect Facebook Page again." });
      })
      .catch(() => {
        if (!cancelled) setMessage({ tone: "error", text: "Could not load your Pages." });
      });
    return () => {
      cancelled = true;
    };
  }, [status]);

  async function choose(pageId: string) {
    setBusy(pageId);
    try {
      const res = await fetch("/api/facebook/pages", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ pageId }),
      });
      const payload = await res.json();
      if (payload.success) {
        setPages(null);
        setMessage(NOTICES.connected);
        onConnected?.();
      } else {
        setMessage({ tone: "error", text: payload.error === "expired" ? "The Page list expired. Click Connect Facebook Page again." : payload.error });
      }
    } finally {
      setBusy(null);
    }
  }

  return (
    <section className="panel rounded p-4 sm:p-6 space-y-4">
      <div>
        <h2 className="text-base font-semibold">Facebook Page</h2>
        <p className="text-xs text-muted mt-1">
          Comment on a Page post → the commenter gets a Messenger DM. Connected Pages appear in the account list above and in the campaign account picker.
        </p>
      </div>

      {message && (
        <div className={`rounded border px-4 py-3 text-sm ${TONES[message.tone]}`}>{message.text}</div>
      )}

      {pages && (
        <div className="space-y-2">
          <p className="text-sm font-medium">Pick the Page to connect:</p>
          {pages.map((page) => (
            <div
              key={page.id}
              className="flex items-center justify-between gap-3 rounded border border-border bg-surface/70 p-3"
            >
              <div>
                <p className="text-sm font-semibold">{page.name}</p>
                {page.username && <p className="text-xs text-muted">@{page.username}</p>}
              </div>
              <button
                onClick={() => choose(page.id)}
                disabled={busy !== null}
                className="rounded px-3 py-1.5 text-sm font-medium bg-accent text-white hover:bg-accent-hover disabled:opacity-50"
              >
                {busy === page.id ? "Connecting..." : "Connect"}
              </button>
            </div>
          ))}
        </div>
      )}

      <a
        href="/api/facebook/connect"
        className="inline-flex px-4 py-2 rounded text-sm font-medium transition-colors bg-accent text-white hover:bg-accent-hover"
      >
        Connect Facebook Page
      </a>
    </section>
  );
}
