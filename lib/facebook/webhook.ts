import type { parseCommentEvents } from "@/lib/meta/webhook";

type InstagramShapedPayload = Parameters<typeof parseCommentEvents>[0];

interface PageFeedValue {
  item?: string;
  verb?: string;
  comment_id?: string;
  post_id?: string;
  parent_id?: string;
  message?: string;
  from?: { id?: string; name?: string };
}

interface PageWebhookPayload {
  object?: string;
  entry?: Array<{
    id?: string;
    time?: number;
    changes?: Array<{ field?: string; value?: PageFeedValue }>;
    messaging?: InstagramShapedPayload["entry"][number]["messaging"];
  }>;
}

export function isFacebookPagePayload(payload: unknown): boolean {
  return (
    typeof payload === "object" &&
    payload !== null &&
    (payload as { object?: unknown }).object === "page"
  );
}

/**
 * Turn a Facebook Page webhook (object "page") into the Instagram-shaped
 * payload the rest of the pipeline already understands:
 *
 * - `feed` changes for newly added comments become `comments` changes, with the
 *   post id standing in for the media id campaigns are bound to.
 * - Messenger `messaging` events (DMs, button postbacks, read receipts) already
 *   share Instagram's shape and pass through unchanged.
 *
 * Everything else on the feed (reactions, edits, removals, the Page's own
 * posts) is dropped.
 */
export function normalizeFacebookPagePayload(
  payload: PageWebhookPayload
): InstagramShapedPayload {
  const entry: InstagramShapedPayload["entry"] = [];

  for (const raw of payload.entry ?? []) {
    if (!raw.id) continue;
    const changes: NonNullable<InstagramShapedPayload["entry"][number]["changes"]> = [];

    for (const change of raw.changes ?? []) {
      const value = change.value;
      if (change.field !== "feed" || !value) continue;
      if (value.item !== "comment" || value.verb !== "add") continue;
      if (!value.comment_id || !value.post_id) continue;

      // Without pages_read_user_content (or for some privacy settings) Meta
      // omits the commenter. A private reply only needs the comment id, so
      // keep the comment and key the person by it instead of dropping it.
      const commenterId = value.from?.id ?? `fbcomment_${value.comment_id}`;

      changes.push({
        field: "comments",
        value: {
          id: value.comment_id,
          text: value.message ?? "",
          from: { id: commenterId, username: value.from?.name },
          media: { id: value.post_id },
        },
      });
    }

    entry.push({
      id: raw.id,
      time: raw.time ?? Math.floor(Date.now() / 1000),
      ...(changes.length ? { changes } : {}),
      ...(raw.messaging?.length ? { messaging: raw.messaging } : {}),
    });
  }

  return { object: "instagram", entry };
}
