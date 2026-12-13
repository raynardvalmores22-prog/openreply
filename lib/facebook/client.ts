/**
 * Facebook Page support: comment → Messenger DM.
 *
 * A connected Facebook Page is stored as an InstagramAccount row with
 * provider FACEBOOK (instagramId = Page ID, accessToken = encrypted Page access
 * token). Messenger's Send API takes the same message/template payloads as
 * Instagram messaging, so every send here mirrors lib/meta/client.ts but goes
 * to graph.facebook.com/{page-id}/messages with the Page token.
 */
import { getMetaGraphApiVersion, requireEnv } from "@/lib/env";
import {
  handleResponse,
  type FollowerCountPoint,
  type InstagramComment,
  type InstagramConversation,
  type InstagramMedia,
  type InstagramMessage,
  type InstagramUser,
  type LinkButton,
} from "@/lib/meta/client";

const FACEBOOK_OAUTH_URL = "https://www.facebook.com";

function graphBase() {
  return `https://graph.facebook.com/${getMetaGraphApiVersion()}`;
}

/** Permissions requested when connecting a Page. */
export const FACEBOOK_PAGE_SCOPES = [
  "pages_show_list",
  "pages_manage_metadata",
  "pages_messaging",
  "pages_read_engagement",
  "pages_read_user_content",
  "pages_manage_engagement",
];

/** Page webhook fields: comments arrive on `feed`, DMs/taps on the rest. */
export const FACEBOOK_PAGE_WEBHOOK_FIELDS = [
  "feed",
  "messages",
  "messaging_postbacks",
  "message_reads",
];

type SendResult = { recipient_id: string; message_id: string };
type Recipient = { comment_id: string } | { id: string };

async function sendMessage(
  pageToken: string,
  pageId: string,
  recipient: Recipient,
  message: Record<string, unknown>
): Promise<SendResult> {
  const response = await fetch(`${graphBase()}/${pageId}/messages`, {
    method: "POST",
    headers: {
      "Content-Type": "application/json",
      Authorization: `Bearer ${pageToken}`,
    },
    body: JSON.stringify({
      recipient,
      messaging_type: "RESPONSE",
      message,
    }),
  });
  return handleResponse(response);
}

function buttonTemplate(text: string, buttons: unknown[]) {
  return {
    attachment: {
      type: "template",
      payload: {
        template_type: "button",
        // Button template text is capped at 640 chars by Meta.
        text: text.slice(0, 640),
        buttons,
      },
    },
  };
}

function postbackButton(title: string, payload: string) {
  return { type: "postback", title: title.slice(0, 20), payload };
}

function webUrlButtons(buttons: LinkButton[]) {
  return buttons
    .slice(0, 3)
    .map((b) => ({ type: "web_url", url: b.url, title: b.title.slice(0, 20) }));
}

// --- Sending ---------------------------------------------------------------

export function sendPrivateReply(
  pageToken: string,
  pageId: string,
  commentId: string,
  text: string
) {
  return sendMessage(pageToken, pageId, { comment_id: commentId }, { text });
}

export function sendPrivateReplyWithButton(
  pageToken: string,
  pageId: string,
  commentId: string,
  text: string,
  buttonTitle: string,
  payload: string
) {
  return sendMessage(
    pageToken,
    pageId,
    { comment_id: commentId },
    buttonTemplate(text, [postbackButton(buttonTitle, payload)])
  );
}

export function sendPrivateReplyWithLinkButton(
  pageToken: string,
  pageId: string,
  commentId: string,
  text: string,
  buttons: LinkButton[]
) {
  return sendMessage(
    pageToken,
    pageId,
    { comment_id: commentId },
    buttonTemplate(text, webUrlButtons(buttons))
  );
}

export function sendDirectMessage(
  pageToken: string,
  pageId: string,
  userId: string,
  text: string
) {
  return sendMessage(pageToken, pageId, { id: userId }, { text });
}

export function sendDirectMessageWithButton(
  pageToken: string,
  pageId: string,
  userId: string,
  text: string,
  buttonTitle: string,
  payload: string
) {
  return sendMessage(
    pageToken,
    pageId,
    { id: userId },
    buttonTemplate(text, [postbackButton(buttonTitle, payload)])
  );
}

export function sendDirectMessageWithLinkButton(
  pageToken: string,
  pageId: string,
  userId: string,
  text: string,
  buttons: LinkButton[]
) {
  return sendMessage(
    pageToken,
    pageId,
    { id: userId },
    buttonTemplate(text, webUrlButtons(buttons))
  );
}

/** Public reply under the comment, posted as the Page. */
export async function sendCommentReply(
  pageToken: string,
  commentId: string,
  message: string
): Promise<{ id: string }> {
  const response = await fetch(`${graphBase()}/${commentId}/comments`, {
    method: "POST",
    headers: {
      "Content-Type": "application/json",
      Authorization: `Bearer ${pageToken}`,
    },
    body: JSON.stringify({ message }),
  });
  return handleResponse(response);
}

// --- Reading ---------------------------------------------------------------

type PagePost = {
  id: string;
  message?: string;
  created_time: string;
  full_picture?: string;
  permalink_url?: string;
  status_type?: string;
  attachments?: { data?: { media_type?: string; type?: string }[] };
  comments?: { summary?: { total_count?: number } };
  reactions?: { summary?: { total_count?: number } };
};

function toMedia(post: PagePost): InstagramMedia {
  const attachmentType = post.attachments?.data?.[0]?.media_type ?? "";
  const isVideo =
    attachmentType === "video" || post.status_type === "added_video";
  return {
    id: post.id,
    caption: post.message,
    timestamp: post.created_time,
    media_type: isVideo ? "VIDEO" : "IMAGE",
    media_url: post.full_picture,
    thumbnail_url: post.full_picture,
    permalink: post.permalink_url,
    like_count: post.reactions?.summary?.total_count,
    comments_count: post.comments?.summary?.total_count,
  };
}

const POST_FIELDS =
  "id,message,created_time,full_picture,permalink_url,status_type,attachments{media_type,type},comments.summary(true).limit(0),reactions.summary(true).limit(0)";

export async function getPagePosts(
  pageToken: string,
  pageId: string,
  max = 25
): Promise<InstagramMedia[]> {
  const results: InstagramMedia[] = [];
  const first = new URL(`${graphBase()}/${pageId}/posts`);
  first.searchParams.set("fields", POST_FIELDS);
  first.searchParams.set("limit", String(Math.min(max, 100)));
  first.searchParams.set("access_token", pageToken);
  let nextUrl: string | null = first.toString();
  let pages = 0;
  while (nextUrl && results.length < max && pages < 20) {
    pages++;
    const page: { data?: PagePost[]; paging?: { next?: string } } =
      await handleResponse(await fetch(nextUrl));
    results.push(...(page.data ?? []).map(toMedia));
    nextUrl = page.paging?.next ?? null;
  }
  return results.slice(0, max);
}

type PageComment = {
  id: string;
  message?: string;
  created_time: string;
  from?: { id: string; name?: string };
  comments?: { data?: { id: string; from?: { id: string; name?: string } }[] };
};

/** Recent comments on a Page post, newest first, with their replies. */
export async function getRecentPostComments(
  pageToken: string,
  postId: string,
  sinceMs: number,
  max = 800
): Promise<InstagramComment[]> {
  const results: InstagramComment[] = [];
  const first = new URL(`${graphBase()}/${postId}/comments`);
  first.searchParams.set(
    "fields",
    "id,message,created_time,from,comments{id,from}"
  );
  first.searchParams.set("filter", "toplevel");
  first.searchParams.set("order", "reverse_chronological");
  first.searchParams.set("limit", "50");
  first.searchParams.set("access_token", pageToken);
  let nextUrl: string | null = first.toString();

  while (nextUrl !== null && results.length < max) {
    const page: { data?: PageComment[]; paging?: { next?: string } } =
      await handleResponse(await fetch(nextUrl));
    const data = page.data ?? [];
    results.push(
      ...data.map((c) => ({
        id: c.id,
        text: c.message ?? "",
        timestamp: c.created_time,
        from: c.from ? { id: c.from.id, username: c.from.name } : undefined,
        replies: {
          data: (c.comments?.data ?? []).map((r) => ({
            id: r.id,
            from: r.from ? { id: r.from.id, username: r.from.name } : undefined,
          })),
        },
      }))
    );
    const oldest = data[data.length - 1];
    if (oldest?.created_time && Date.parse(oldest.created_time) < sinceMs)
      break;
    nextUrl = page.paging?.next ?? null;
  }

  return results
    .filter((c) => !c.timestamp || Date.parse(c.timestamp) >= sinceMs)
    .slice(0, max);
}

export async function getPageInfo(
  pageToken: string,
  pageId: string
): Promise<InstagramUser> {
  const url = new URL(`${graphBase()}/${pageId}`);
  url.searchParams.set("fields", "id,name,username,picture{url},followers_count");
  url.searchParams.set("access_token", pageToken);
  const page: {
    id: string;
    name: string;
    username?: string;
    picture?: { data?: { url?: string } };
    followers_count?: number;
  } = await handleResponse(await fetch(url.toString()));
  return {
    id: page.id,
    user_id: page.id,
    username: page.username ?? page.name,
    name: page.name,
    profile_picture_url: page.picture?.data?.url,
    ...(typeof page.followers_count === "number"
      ? { followers_count: page.followers_count }
      : {}),
  };
}

export async function getPageConversations(
  pageToken: string,
  pageId: string
): Promise<InstagramConversation[]> {
  const url = new URL(`${graphBase()}/${pageId}/conversations`);
  url.searchParams.set("platform", "messenger");
  url.searchParams.set(
    "fields",
    "participants,updated_time,messages.limit(1){message,from,created_time}"
  );
  url.searchParams.set("limit", "50");
  const page: {
    data?: Array<
      Omit<InstagramConversation, "participants"> & {
        participants?: { data: { id: string; name?: string }[] };
      }
    >;
  } = await handleResponse(
    await fetch(url.toString(), {
      headers: { Authorization: `Bearer ${pageToken}` },
      signal: AbortSignal.timeout(10_000),
    })
  );
  // Messenger participants carry a display name rather than a username.
  return (page.data ?? []).map((c) => ({
    ...c,
    participants: c.participants
      ? {
          data: c.participants.data.map((p) => ({
            id: p.id,
            username: p.name,
          })),
        }
      : undefined,
  }));
}

export async function getPageConversationMessages(
  pageToken: string,
  conversationId: string
): Promise<InstagramMessage[]> {
  const url = new URL(`${graphBase()}/${conversationId}`);
  url.searchParams.set("fields", "messages{id,created_time,from,to,message}");
  url.searchParams.set("access_token", pageToken);
  const data: {
    messages?: {
      data: Array<
        Omit<InstagramMessage, "from"> & { from?: { id: string; name?: string } }
      >;
    };
  } = await handleResponse(await fetch(url.toString()));
  return (data.messages?.data ?? []).map((m) => ({
    ...m,
    from: m.from ? { id: m.from.id, username: m.from.name } : undefined,
  }));
}

export async function getPostInsights(): Promise<Record<string, number>> {
  // Page post insights need read_insights, which this integration does not
  // request; campaign reports fall back to DM-level numbers.
  return {};
}

export function getPageFollowerSeries(): FollowerCountPoint[] | null {
  return null;
}

// --- Connecting -------------------------------------------------------------

export function getFacebookAuthorizationUrl(
  redirectUri: string,
  state: string
): string {
  // Apps using Facebook Login for Business ignore `scope` and only grant
  // what a saved login configuration lists, so prefer its config_id.
  const configId = process.env.FACEBOOK_LOGIN_CONFIG_ID;
  const params = new URLSearchParams({
    client_id: requireEnv("FACEBOOK_APP_ID"),
    redirect_uri: redirectUri,
    ...(configId
      ? { config_id: configId }
      : { scope: FACEBOOK_PAGE_SCOPES.join(",") }),
    response_type: "code",
    state,
  });
  return `${FACEBOOK_OAUTH_URL}/${getMetaGraphApiVersion()}/dialog/oauth?${params.toString()}`;
}

/** Code → short-lived user token → long-lived user token. */
export async function exchangeFacebookCode(
  code: string,
  redirectUri: string
): Promise<string> {
  const shortUrl = new URL(`${graphBase()}/oauth/access_token`);
  shortUrl.searchParams.set("client_id", requireEnv("FACEBOOK_APP_ID"));
  shortUrl.searchParams.set("client_secret", requireEnv("FACEBOOK_APP_SECRET"));
  shortUrl.searchParams.set("redirect_uri", redirectUri);
  shortUrl.searchParams.set("code", code);
  const short: { access_token: string } = await handleResponse(
    await fetch(shortUrl.toString())
  );

  const longUrl = new URL(`${graphBase()}/oauth/access_token`);
  longUrl.searchParams.set("grant_type", "fb_exchange_token");
  longUrl.searchParams.set("client_id", requireEnv("FACEBOOK_APP_ID"));
  longUrl.searchParams.set("client_secret", requireEnv("FACEBOOK_APP_SECRET"));
  longUrl.searchParams.set("fb_exchange_token", short.access_token);
  const long: { access_token: string } = await handleResponse(
    await fetch(longUrl.toString())
  );
  return long.access_token;
}

export type ManagedPage = {
  id: string;
  name: string;
  username?: string;
  access_token: string;
  tasks?: string[];
};

/**
 * Pages the user manages, each with a Page token. Page tokens obtained from a
 * long-lived user token do not expire, so no refresh cron is needed.
 */
export async function getManagedPages(
  userToken: string
): Promise<ManagedPage[]> {
  const url = new URL(`${graphBase()}/me/accounts`);
  url.searchParams.set("fields", "id,name,username,access_token,tasks");
  url.searchParams.set("limit", "100");
  url.searchParams.set("access_token", userToken);
  const page: { data?: ManagedPage[] } = await handleResponse(
    await fetch(url.toString())
  );
  if (page.data?.length) return page.data;
  return getGrantedPages(userToken);
}

/**
 * Facebook Login for Business can grant Pages that /me/accounts does not list
 * (e.g. Pages in a business portfolio or the new Pages experience). The token's
 * granular scopes still name them, so read the Page ids from there and fetch
 * each Page's token directly.
 */
async function getGrantedPages(userToken: string): Promise<ManagedPage[]> {
  const debugUrl = new URL(`${graphBase()}/debug_token`);
  debugUrl.searchParams.set("input_token", userToken);
  debugUrl.searchParams.set(
    "access_token",
    `${requireEnv("FACEBOOK_APP_ID")}|${requireEnv("FACEBOOK_APP_SECRET")}`
  );
  const debug: {
    data?: { granular_scopes?: { scope: string; target_ids?: string[] }[] };
  } = await handleResponse(await fetch(debugUrl.toString()));

  const ids = new Set<string>();
  for (const grant of debug.data?.granular_scopes ?? []) {
    if (grant.scope === "pages_messaging" || grant.scope === "pages_show_list") {
      for (const id of grant.target_ids ?? []) ids.add(id);
    }
  }

  const pages: ManagedPage[] = [];
  for (const id of ids) {
    const url = new URL(`${graphBase()}/${id}`);
    url.searchParams.set("fields", "id,name,username,access_token");
    url.searchParams.set("access_token", userToken);
    try {
      const page: ManagedPage = await handleResponse(await fetch(url.toString()));
      if (page.access_token) pages.push(page);
    } catch (error) {
      console.warn("[Facebook Connect] Could not read granted Page", id, error);
    }
  }
  return pages;
}

export async function subscribePageToWebhooks(
  pageId: string,
  pageToken: string
): Promise<{ success: boolean }> {
  const url = new URL(`${graphBase()}/${pageId}/subscribed_apps`);
  url.searchParams.set(
    "subscribed_fields",
    FACEBOOK_PAGE_WEBHOOK_FIELDS.join(",")
  );
  url.searchParams.set("access_token", pageToken);
  return handleResponse(await fetch(url.toString(), { method: "POST" }));
}
