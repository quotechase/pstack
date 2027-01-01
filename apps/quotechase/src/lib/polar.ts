export interface PolarEnv {
  POLAR_ENV?: string;
  POLAR_API_BASE_URL?: string;
}

const SANDBOX_API = "https://sandbox-api.polar.sh";
const LIVE_API = "https://api.polar.sh";

// An explicit base URL wins. Otherwise POLAR_ENV selects the mode, and any
// value other than live or production falls back to sandbox, so a typo can
// never point checkout at the live API by accident.
export function polarApiBaseUrl(env: PolarEnv): string {
  const explicit = env.POLAR_API_BASE_URL?.trim().replace(/\/+$/, "");
  if (explicit) return explicit;
  const mode = env.POLAR_ENV?.trim().toLowerCase();
  return mode === "live" || mode === "production" ? LIVE_API : SANDBOX_API;
}

export function polarModeName(env: PolarEnv): "sandbox" | "live" | "custom" {
  const base = polarApiBaseUrl(env);
  return base === LIVE_API ? "live" : base === SANDBOX_API ? "sandbox" : "custom";
}

export function polarCheckoutUrl(base: string): string {
  return `${base.replace(/\/+$/, "")}/v1/checkouts/`;
}

export interface PolarProbeResult {
  ok: boolean;
  checkoutCreated: boolean;
  error: string | null;
}

// Interprets a checkout-creation response. The probe creates an unpaid
// checkout through the same call the checkout route makes, because sandbox
// tokens minted for checkout creation often lack products:read scope.
// Error strings name the failure class only. The response body, including
// the checkout URL, is never copied into the result.
export function classifyPolarProbe(status: number, body: string): PolarProbeResult {
  if (status === 401) {
    return { ok: false, checkoutCreated: false, error: "polar rejected the access token for this mode" };
  }
  if (status === 403) {
    return { ok: false, checkoutCreated: false, error: "polar token lacks scope for checkout creation in this mode" };
  }
  if (status === 404) {
    return { ok: false, checkoutCreated: false, error: "polar organization or product not found for this mode" };
  }
  if (status === 422) {
    return { ok: false, checkoutCreated: false, error: "polar rejected the organization or product for this mode" };
  }
  if (status < 200 || status >= 300) {
    return { ok: false, checkoutCreated: false, error: `polar probe failed with status ${status}` };
  }
  let url: unknown;
  try {
    url = (JSON.parse(body) as { url?: unknown }).url;
  } catch {
    return { ok: false, checkoutCreated: false, error: "polar probe response was not JSON" };
  }
  return typeof url === "string" && url.length > 0
    ? { ok: true, checkoutCreated: true, error: null }
    : { ok: false, checkoutCreated: false, error: "polar probe response had no checkout url" };
}
