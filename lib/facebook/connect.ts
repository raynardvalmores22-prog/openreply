import { prisma } from "@/lib/db/client";
import { getMissingInstagramOAuthEnv } from "@/lib/env";
import { decryptToken, encryptToken } from "@/lib/meta/oauth";
import { subscribePageToWebhooks, type ManagedPage } from "./client";

/** Cookie that holds the encrypted user token while the person picks a Page. */
export const FACEBOOK_PENDING_COOKIE = "openreply-fb-pending";
const PENDING_MAX_AGE_MS = 10 * 60 * 1000;

export function getMissingFacebookOAuthEnv(): string[] {
  const missing = getMissingInstagramOAuthEnv().filter(
    (name) => !name.startsWith("INSTAGRAM_")
  );
  for (const name of ["FACEBOOK_APP_ID", "FACEBOOK_APP_SECRET"]) {
    if (!process.env[name]) missing.push(name);
  }
  return missing;
}

export function sealPendingConnection(workspaceId: string, userToken: string) {
  return encryptToken(
    JSON.stringify({ workspaceId, userToken, ts: Date.now() })
  );
}

export function openPendingConnection(
  sealed: string | undefined,
  workspaceId: string
): string | null {
  if (!sealed) return null;
  try {
    const parsed = JSON.parse(decryptToken(sealed)) as {
      workspaceId?: string;
      userToken?: string;
      ts?: number;
    };
    if (parsed.workspaceId !== workspaceId || !parsed.userToken) return null;
    if (
      typeof parsed.ts !== "number" ||
      Date.now() - parsed.ts > PENDING_MAX_AGE_MS
    )
      return null;
    return parsed.userToken;
  } catch {
    return null;
  }
}

export type ConnectPageResult =
  | { ok: true; webhookSubscribed: boolean }
  | { ok: false; reason: "already_connected" };

/**
 * Store a Facebook Page as a connected account (provider FACEBOOK) and
 * subscribe it to the app's Page webhooks.
 */
export async function connectFacebookPage(
  workspaceId: string,
  page: ManagedPage
): Promise<ConnectPageResult> {
  const existing = await prisma.instagramAccount.findUnique({
    where: { instagramId: page.id },
    select: { id: true, workspaceId: true, provider: true },
  });
  if (
    existing &&
    (existing.workspaceId !== workspaceId || existing.provider !== "FACEBOOK")
  ) {
    return { ok: false, reason: "already_connected" };
  }

  let webhookSubscribed = false;
  try {
    const subscription = await subscribePageToWebhooks(page.id, page.access_token);
    webhookSubscribed = Boolean(subscription.success);
  } catch (error) {
    console.warn("[Facebook Connect] Page webhook subscription failed:", error);
  }

  const data = {
    // Account pickers and logs print "@username", so tag the platform in the
    // stored label to tell a Page apart from an Instagram profile.
    username: `${page.username ?? page.name} (Facebook)`,
    name: page.name,
    accessToken: encryptToken(page.access_token),
    // Page tokens minted from a long-lived user token do not expire.
    tokenExpiresAt: null,
    webhookSubscribed,
  };

  if (existing) {
    await prisma.instagramAccount.update({ where: { id: existing.id }, data });
  } else {
    await prisma.instagramAccount.create({
      data: { ...data, workspaceId, instagramId: page.id, provider: "FACEBOOK" },
    });
  }
  return { ok: true, webhookSubscribed };
}
