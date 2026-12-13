import { NextRequest, NextResponse } from "next/server";
import { auth } from "@/lib/auth";
import { prisma } from "@/lib/db/client";
import { getBaseUrl } from "@/lib/env";
import { verifyOAuthState } from "@/lib/meta/oauth";
import { canManageWorkspace } from "@/lib/workspace-access";
import { exchangeFacebookCode, getManagedPages } from "@/lib/facebook/client";
import {
  connectFacebookPage,
  FACEBOOK_PENDING_COOKIE,
  sealPendingConnection,
} from "@/lib/facebook/connect";

export async function GET(request: NextRequest) {
  const code = request.nextUrl.searchParams.get("code");
  const error = request.nextUrl.searchParams.get("error");
  const state = verifyOAuthState(request.nextUrl.searchParams.get("state"));
  const baseUrl = getBaseUrl();

  if (error) return NextResponse.redirect(`${baseUrl}/settings?facebook=denied`);
  if (!code || !state) return NextResponse.redirect(`${baseUrl}/settings?facebook=invalid`);

  const session = await auth();
  if (!session?.user?.id) return NextResponse.redirect(`${baseUrl}/login`);

  const membership = await prisma.workspaceMember.findFirst({
    where: { workspaceId: state.workspaceId, userId: session.user.id },
  });
  if (!membership || !canManageWorkspace(membership.role)) {
    return NextResponse.redirect(`${baseUrl}/settings?facebook=forbidden`);
  }

  try {
    const userToken = await exchangeFacebookCode(
      code,
      `${baseUrl}/api/facebook/callback`
    );
    const pages = await getManagedPages(userToken);

    if (pages.length === 0) {
      return NextResponse.redirect(`${baseUrl}/settings?facebook=no_pages`);
    }

    if (pages.length === 1) {
      const result = await connectFacebookPage(state.workspaceId, pages[0]);
      return NextResponse.redirect(
        result.ok
          ? `${baseUrl}/settings?facebook=connected`
          : `${baseUrl}/settings?facebook=already_connected`
      );
    }

    // Several Pages: never guess. Let the person pick on the settings page;
    // the user token waits, encrypted, in a short-lived httpOnly cookie.
    const response = NextResponse.redirect(`${baseUrl}/settings?facebook=choose`);
    response.cookies.set(
      FACEBOOK_PENDING_COOKIE,
      sealPendingConnection(state.workspaceId, userToken),
      {
        httpOnly: true,
        secure: baseUrl.startsWith("https://"),
        sameSite: "lax",
        path: "/api/facebook",
        maxAge: 10 * 60,
      }
    );
    return response;
  } catch (err) {
    const message = err instanceof Error ? err.message : "Unknown error";
    console.error("[Facebook Callback] Error:", err);
    await prisma.operationalEvent
      .create({
        data: {
          source: "SYSTEM",
          level: "ERROR",
          workspaceId: state.workspaceId,
          message: "Facebook Page connection failed",
          payload: { reason: message },
        },
      })
      .catch(() => {});
    return NextResponse.redirect(
      `${baseUrl}/settings?facebook=failed&reason=${encodeURIComponent(message.slice(0, 200))}`
    );
  }
}
