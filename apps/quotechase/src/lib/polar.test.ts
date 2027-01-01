import { describe, expect, test } from "bun:test";
import { classifyPolarProbe, polarApiBaseUrl, polarCheckoutUrl, polarModeName } from "./polar";

const SANDBOX = "https://sandbox-api.polar.sh";
const LIVE = "https://api.polar.sh";

describe("polarApiBaseUrl", () => {
  test("defaults to sandbox with no env", () => {
    expect(polarApiBaseUrl({})).toBe(SANDBOX);
  });

  test("sandbox and unknown modes fall back to sandbox", () => {
    expect(polarApiBaseUrl({ POLAR_ENV: "sandbox" })).toBe(SANDBOX);
    expect(polarApiBaseUrl({ POLAR_ENV: "staging" })).toBe(SANDBOX);
    expect(polarApiBaseUrl({ POLAR_ENV: "" })).toBe(SANDBOX);
  });

  test("live and production modes select the live API", () => {
    expect(polarApiBaseUrl({ POLAR_ENV: "live" })).toBe(LIVE);
    expect(polarApiBaseUrl({ POLAR_ENV: "production" })).toBe(LIVE);
    expect(polarApiBaseUrl({ POLAR_ENV: " Live " })).toBe(LIVE);
  });

  test("explicit base URL wins over the mode and drops trailing slashes", () => {
    expect(polarApiBaseUrl({ POLAR_API_BASE_URL: "https://example.test/api/", POLAR_ENV: "live" })).toBe(
      "https://example.test/api",
    );
    expect(polarApiBaseUrl({ POLAR_API_BASE_URL: "  " })).toBe(SANDBOX);
  });
});

describe("polarModeName", () => {
  test("names sandbox, live, and custom bases", () => {
    expect(polarModeName({})).toBe("sandbox");
    expect(polarModeName({ POLAR_ENV: "live" })).toBe("live");
    expect(polarModeName({ POLAR_API_BASE_URL: "https://proxy.example.com" })).toBe("custom");
  });
});

describe("polarCheckoutUrl", () => {
  test("builds the checkout creation endpoint for a mode", () => {
    expect(polarCheckoutUrl(SANDBOX)).toBe("https://sandbox-api.polar.sh/v1/checkouts/");
    expect(polarCheckoutUrl(`${LIVE}/`)).toBe("https://api.polar.sh/v1/checkouts/");
  });
});

describe("classifyPolarProbe", () => {
  const created = JSON.stringify({ id: "polar_chk_1", url: "https://sandbox.polar.sh/checkout/polar_chk_1" });

  test("201 with a checkout url is ok and carries no url", () => {
    const result = classifyPolarProbe(201, created);
    expect(result).toEqual({ ok: true, checkoutCreated: true, error: null });
    expect(JSON.stringify(result)).not.toContain("sandbox.polar.sh");
  });

  test("401 names a mode or token mismatch", () => {
    const result = classifyPolarProbe(401, '{"error":"invalid_token"}');
    expect(result.error).toContain("rejected the access token");
    expect(JSON.stringify(result)).not.toContain("invalid_token");
  });

  test("403 names the scope problem, 404 and 422 name org or product", () => {
    expect(classifyPolarProbe(403, '{"error":"insufficient_scope"}').error).toContain("lacks scope");
    expect(classifyPolarProbe(404, "{}").error).toContain("not found");
    expect(classifyPolarProbe(422, "{}").error).toContain("rejected the organization or product");
  });

  test("other statuses report the number only", () => {
    expect(classifyPolarProbe(502, "bad gateway").error).toContain("502");
  });

  test("non-JSON and url-less success bodies fail", () => {
    expect(classifyPolarProbe(200, "not json").error).toContain("not JSON");
    expect(classifyPolarProbe(200, "{}").error).toContain("no checkout url");
  });
});
