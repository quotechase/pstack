import { describe, expect, test } from "bun:test";
import {
  classifyResendSend,
  hasDkimRecord,
  hasSpfRecord,
  senderDomain,
} from "./deliverability";

describe("senderDomain", () => {
  test("extracts and normalizes the domain", () => {
    expect(senderDomain("Owner <owner@Example.COM>")).toBe("example.com");
    expect(senderDomain("owner@example.com.")).toBe("example.com");
  });

  test("rejects missing or malformed addresses", () => {
    expect(senderDomain("not-an-email")).toBeNull();
    expect(senderDomain("@example.com")).toBeNull();
    expect(senderDomain("owner@localhost")).toBeNull();
    expect(senderDomain("owner@exa mple.com")).toBeNull();
  });
});

describe("hasSpfRecord", () => {
  test("finds an spf record across resolver chunks", () => {
    expect(hasSpfRecord([["v=spf1 include:_spf.example.com", " ~all"]])).toBe(true);
  });

  test("ignores records that are not spf", () => {
    expect(hasSpfRecord([["google-site-verification=abc"]])).toBe(false);
    expect(hasSpfRecord([])).toBe(false);
  });
});

describe("hasDkimRecord", () => {
  test("finds a dkim record with a public key", () => {
    expect(hasDkimRecord([["v=DKIM1; k=rsa; p=MIGfMA0GCS"]])).toBe(true);
  });

  test("a revoked empty key does not count", () => {
    expect(hasDkimRecord([["v=DKIM1; k=rsa; p="]])).toBe(false);
    expect(hasDkimRecord([["v=DKIM1; k=rsa; p= ;"]])).toBe(false);
  });

  test("records without the dkim version tag do not count", () => {
    expect(hasDkimRecord([["k=rsa; p=MIGfMA0GCS"]])).toBe(false);
  });
});

describe("classifyResendSend", () => {
  test("2xx is ok", () => {
    expect(classifyResendSend(200).ok).toBe(true);
    expect(classifyResendSend(201).error).toBeNull();
  });

  test("auth failures name the class without a body", () => {
    const result = classifyResendSend(401);
    expect(result.ok).toBe(false);
    expect(result.error).toContain("api key");
  });

  test("other failures still report a status number only", () => {
    expect(classifyResendSend(500).error).toContain("500");
  });
});
