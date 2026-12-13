import { NextRequest, NextResponse } from "next/server";
import { canManageWorkspace, getCurrentWorkspaceContext } from "@/lib/workspace-access";
import { getManagedPages } from "@/lib/facebook/client";
import {
  connectFacebookPage,
  FACEBOOK_PENDING_COOKIE,
  openPendingConnection,
} from "@/lib/facebook/connect";

async function pendingToken(request: NextRequest) {
  const context = await getCurrentWorkspaceContext();
  if (!context || !canManageWorkspace(context.role)) return { context: null, token: null };
  return {
    context,
    token: openPendingConnection(
      request.cookies.get(FACEBOOK_PENDING_COOKIE)?.value,
      context.workspaceId
    ),
  };
}

/** Pages waiting to be picked after a Facebook login with several Pages. */
export async function GET(request: NextRequest) {
  const { context, token } = await pendingToken(request);
  if (!context) return NextResponse.json({ success: false, error: "Unauthorized" }, { status: 401 });
  if (!token) return NextResponse.json({ success: false, error: "expired" }, { status: 410 });

  const pages = await getManagedPages(token);
  return NextResponse.json({
    success: true,
    data: pages.map((p) => ({ id: p.id, name: p.name, username: p.username ?? null })),
  });
}

/** Connect the picked Page. */
export async function POST(request: NextRequest) {
  const { context, token } = await pendingToken(request);
  if (!context) return NextResponse.json({ success: false, error: "Unauthorized" }, { status: 401 });
  if (!token) return NextResponse.json({ success: false, error: "expired" }, { status: 410 });

  const body = await request.json().catch(() => ({}));
  const pageId = typeof body.pageId === "string" ? body.pageId : null;
  const page = (await getManagedPages(token)).find((p) => p.id === pageId);
  if (!page) return NextResponse.json({ success: false, error: "Page not found" }, { status: 404 });

  const result = await connectFacebookPage(context.workspaceId, page);
  const response = NextResponse.json(
    result.ok
      ? { success: true, data: { webhookSubscribed: result.webhookSubscribed } }
      : { success: false, error: "That Page is already connected to another workspace." },
    { status: result.ok ? 200 : 409 }
  );
  if (result.ok) response.cookies.delete({ name: FACEBOOK_PENDING_COOKIE, path: "/api/facebook" });
  return response;
}
