import { beforeEach, describe, expect, it, vi } from "vitest";
vi.mock("@/lib/db/client", () => ({
  prisma: { zernioConnection: { findUnique: vi.fn() } },
}));
vi.mock("@/lib/meta/oauth", () => ({
  decryptToken: (value: string) => `decrypted:${value}`,
}));
import { normalizeFacebookPagePayload, isFacebookPagePayload } from "@/lib/facebook/webhook";
import {
  parseCommentEvents,
  parseMessageEvents,
  parsePostbackEvents,
} from "@/lib/meta/webhook";
import {
  createInstagramContext,
  getUserFollowStatus,
  sendCommentReply,
  sendPrivateReplyWithButton,
  sendDirectMessageWithLinkButton,
} from "@/lib/instagram/provider";

const PAGE = "111";

function feed(value: Record<string, unknown>) {
  return {
    object: "page",
    entry: [{ id: PAGE, time: 1, changes: [{ field: "feed", value }] }],
  };
}

describe("Facebook Page webhook normalization", () => {
  it("detects Page payloads only", () => {
    expect(isFacebookPagePayload({ object: "page" })).toBe(true);
    expect(isFacebookPagePayload({ object: "instagram" })).toBe(false);
    expect(isFacebookPagePayload(null)).toBe(false);
  });

  it("turns a new comment into a comment event keyed by post id", () => {
    const events = parseCommentEvents(
      normalizeFacebookPagePayload(
        feed({
          item: "comment",
          verb: "add",
          comment_id: "111_222_333",
          post_id: "111_222",
          parent_id: "111_222",
          message: "PRESET please",
          from: { id: "999", name: "Jane Doe" },
        })
      )
    );
    expect(events).toEqual([
      {
        instagramAccountId: PAGE,
        commentId: "111_222_333",
        commentText: "PRESET please",
        commenterId: "999",
        commenterName: "Jane Doe",
        mediaId: "111_222",
        originalMediaId: undefined,
      },
    ]);
  });

  it("ignores reactions, edits, removals and the Page's own comments", () => {
    for (const value of [
      { item: "reaction", verb: "add", post_id: "111_222", reaction_type: "like" },
      { item: "comment", verb: "edited", comment_id: "c", post_id: "p", from: { id: "9" } },
      { item: "comment", verb: "remove", comment_id: "c", post_id: "p", from: { id: "9" } },
      { item: "comment", verb: "add", comment_id: "c", post_id: "p", from: { id: PAGE } },
    ]) {
      expect(parseCommentEvents(normalizeFacebookPagePayload(feed(value)))).toEqual([]);
    }
  });

  it("keeps a comment whose author Meta withheld, keyed by the comment", () => {
    const [event] = parseCommentEvents(
      normalizeFacebookPagePayload(
        feed({ item: "comment", verb: "add", comment_id: "c1", post_id: "p1", message: "MOTION" })
      )
    );
    expect(event.commenterId).toBe("fbcomment_c1");
    expect(event.commentText).toBe("MOTION");
  });

  it("passes Messenger DMs and button taps through unchanged", () => {
    const payload = normalizeFacebookPagePayload({
      object: "page",
      entry: [
        {
          id: PAGE,
          time: 1,
          messaging: [
            { sender: { id: "psid" }, recipient: { id: PAGE }, message: { mid: "m1", text: "SFX" } },
            { sender: { id: "psid" }, recipient: { id: PAGE }, postback: { mid: "m2", payload: "reveal:abc:open" } },
            { sender: { id: PAGE }, recipient: { id: "psid" }, message: { mid: "m3", text: "echo", is_echo: true } },
          ],
        },
      ],
    });
    expect(parseMessageEvents(payload)).toEqual([
      { instagramAccountId: PAGE, messageId: "m1", messageText: "SFX", senderId: "psid" },
    ]);
    expect(parsePostbackEvents(payload)).toEqual([
      { instagramAccountId: PAGE, userId: "psid", payload: "reveal:abc:open", mid: "m2" },
    ]);
  });
});

describe("Facebook Page provider", () => {
  const fetchMock = vi.fn();
  beforeEach(() => {
    vi.clearAllMocks();
    vi.stubGlobal("fetch", fetchMock);
    fetchMock.mockResolvedValue(
      new Response(JSON.stringify({ recipient_id: "r", message_id: "m", id: "c" }))
    );
  });

  it("builds a Page context from the stored account", async () => {
    expect(
      await createInstagramContext({
        provider: "FACEBOOK",
        workspaceId: "w",
        zernioAccountId: null,
        instagramId: PAGE,
        accessToken: "tok",
      })
    ).toEqual({ provider: "FACEBOOK", accessToken: "decrypted:tok", pageId: PAGE });
  });

  const context = { provider: "FACEBOOK" as const, accessToken: "page-token", pageId: PAGE };

  it("sends a private reply with a postback button through Messenger", async () => {
    await sendPrivateReplyWithButton({
      context,
      instagramAccountId: PAGE,
      commentId: "c1",
      text: "Tap below",
      buttonTitle: "Send it",
      payload: "reveal:abc:open",
    });
    const [url, init] = fetchMock.mock.calls[0];
    expect(url).toMatch(/^https:\/\/graph\.facebook\.com\/v[\d.]+\/111\/messages$/);
    expect(init.headers.Authorization).toBe("Bearer page-token");
    expect(JSON.parse(init.body)).toEqual({
      recipient: { comment_id: "c1" },
      messaging_type: "RESPONSE",
      message: {
        attachment: {
          type: "template",
          payload: {
            template_type: "button",
            text: "Tap below",
            buttons: [{ type: "postback", title: "Send it", payload: "reveal:abc:open" }],
          },
        },
      },
    });
  });

  it("sends link buttons to a Messenger user", async () => {
    await sendDirectMessageWithLinkButton({
      context,
      instagramAccountId: PAGE,
      userId: "psid",
      text: "Here you go",
      buttons: [{ title: "Get the pack", url: "https://example.com" }],
    });
    const body = JSON.parse(fetchMock.mock.calls[0][1].body);
    expect(body.recipient).toEqual({ id: "psid" });
    expect(body.message.attachment.payload.buttons).toEqual([
      { type: "web_url", url: "https://example.com", title: "Get the pack" },
    ]);
  });

  it("posts public replies as a comment on the comment", async () => {
    await sendCommentReply({ context, commentId: "c1", message: "Sent!" });
    const [url, init] = fetchMock.mock.calls[0];
    expect(url).toMatch(/\/c1\/comments$/);
    expect(JSON.parse(init.body)).toEqual({ message: "Sent!" });
  });

  it("reports follow status as unknown without calling Meta", async () => {
    expect(await getUserFollowStatus({ context, recipientId: "psid" })).toBeNull();
    expect(fetchMock).not.toHaveBeenCalled();
  });
});
