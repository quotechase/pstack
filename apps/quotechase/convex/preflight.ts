import { v } from "convex/values";
import { query } from "./_generated/server";
import { ownerForQuery } from "./owners";

// The Convex runtime provides process.env without @types/node.
declare const process: { env: Record<string, string | undefined> };

const ENV_NAMES = [
  "WORKOS_CLIENT_ID",
  "QUOTECHASE_TOKEN_SECRET",
  "QUOTECHASE_BASE_URL",
  "POLAR_WEBHOOK_SECRET",
  "QUOTECHASE_DRY_RUN",
] as const;

function present(value: string | undefined): boolean {
  return typeof value === "string" && value.trim().length > 0;
}

// Env presence for the in-app preflight endpoint. The caller passes its own
// side's shared values in, and this query returns only presence, the public
// base URL, the dry-run flag, and match booleans. Secret values never leave
// the deployment, and a caller who does not already know a secret learns
// nothing from the boolean beyond whether their guess was right.
// ownerForQuery throws for signed-out callers and for identities with no
// owner row, so only an owner of this deployment can call it.
export const envForPreflight = query({
  args: {
    webhookSecret: v.string(),
    workosClientId: v.string(),
  },
  handler: async (ctx, args) => {
    await ownerForQuery(ctx);
    const presentNames = ENV_NAMES.filter((name) => present(process.env[name]));
    return {
      presentNames,
      dryRun: present(process.env.QUOTECHASE_DRY_RUN) ? (process.env.QUOTECHASE_DRY_RUN as string).trim() : null,
      baseUrl: present(process.env.QUOTECHASE_BASE_URL) ? (process.env.QUOTECHASE_BASE_URL as string).trim() : null,
      webhookMatches:
        present(process.env.POLAR_WEBHOOK_SECRET) &&
        (process.env.POLAR_WEBHOOK_SECRET as string).trim() === args.webhookSecret.trim(),
      workosMatches:
        present(process.env.WORKOS_CLIENT_ID) &&
        (process.env.WORKOS_CLIENT_ID as string).trim() === args.workosClientId.trim(),
    };
  },
});
