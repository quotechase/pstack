import { env } from "$env/dynamic/private";
import { env as publicEnv } from "$env/dynamic/public";
import type { RequestHandler } from "./$types";
import { getSessionUser } from "$lib/auth";
import { convexClient } from "$lib/convex";
import { checkPreflight } from "$lib/preflight";
import { api } from "../../../../../convex/_generated/api";

// Names and sides only. The report never carries a value, so the JSON is
// safe to paste into an issue. The Convex side comes from the deployment
// itself through envForPreflight, which returns presence and match
// booleans instead of secret values.
export const GET: RequestHandler = async (event) => {
  if (!getSessionUser(event)) {
    return Response.json({ ok: false, errors: ["sign-in required"] }, { status: 401 });
  }
  if (!event.locals.owner) {
    return Response.json({ ok: false, errors: ["owner row required"] }, { status: 403 });
  }

  // PUBLIC_ vars live in dynamic/public, not dynamic/private.
  const vercelEnv = {
    ...(publicEnv as Record<string, string | undefined>),
    ...(env as Record<string, string | undefined>),
  };
  let convexInfo;
  try {
    convexInfo = await convexClient(event).query(api.preflight.envForPreflight, {
      webhookSecret: vercelEnv.POLAR_WEBHOOK_SECRET ?? "",
      workosClientId: vercelEnv.WORKOS_CLIENT_ID ?? "",
    });
  } catch {
    return Response.json(
      { ok: false, errors: ["convex env check requires an owner session on this deployment"] },
      { status: 403 },
    );
  }

  const convexEnv: Record<string, string | undefined> = {};
  for (const name of convexInfo.presentNames) convexEnv[name] = "present";
  if (convexInfo.baseUrl !== null) convexEnv.QUOTECHASE_BASE_URL = convexInfo.baseUrl;
  if (convexInfo.dryRun !== null) convexEnv.QUOTECHASE_DRY_RUN = convexInfo.dryRun;
  convexEnv.POLAR_WEBHOOK_SECRET = convexInfo.webhookMatches
    ? (vercelEnv.POLAR_WEBHOOK_SECRET ?? "present")
    : "placeholder-mismatch";
  convexEnv.WORKOS_CLIENT_ID = convexInfo.workosMatches
    ? (vercelEnv.WORKOS_CLIENT_ID ?? "present")
    : "placeholder-mismatch";

  return Response.json(checkPreflight({ vercel: vercelEnv, convex: convexEnv }));
};
