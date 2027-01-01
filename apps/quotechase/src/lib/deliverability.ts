// Pure helpers for the deliverability check. DNS record sets arrive as
// string[][] (one inner array per TXT record, chunked by the resolver).
// Nothing here touches the network, so every rule is unit-testable.

export function senderDomain(fromEmail: string): string | null {
  const bracketed = fromEmail.match(/<([^<>]+)>/);
  const address = bracketed ? bracketed[1] : fromEmail;
  const at = address.lastIndexOf("@");
  if (at < 1) return null;
  const domain = address.slice(at + 1).trim().toLowerCase().replace(/\.+$/, "");
  if (!domain.includes(".") || domain.includes(" ") || domain.includes("@")) return null;
  return domain;
}

function joinedRecords(records: string[][]): string[] {
  return records.map((chunks) => chunks.join(""));
}

export function hasSpfRecord(records: string[][]): boolean {
  return joinedRecords(records).some((record) => record.startsWith("v=spf1"));
}

export function hasDkimRecord(records: string[][]): boolean {
  return joinedRecords(records).some(
    (record) => record.includes("v=DKIM1") && /(?:^|;\s*)p=\s*[^;\s]/.test(record),
  );
}

export interface ResendSendResult {
  ok: boolean;
  error: string | null;
}

// Status only. Error strings name the failure class, never a response body,
// because bodies can echo request data back.
export function classifyResendSend(status: number): ResendSendResult {
  if (status >= 200 && status < 300) return { ok: true, error: null };
  if (status === 401 || status === 403) {
    return { ok: false, error: "resend rejected the api key for this sender domain" };
  }
  if (status === 422) return { ok: false, error: "resend rejected the sender or recipient address" };
  if (status === 429) return { ok: false, error: "resend rate limit reached" };
  return { ok: false, error: `resend send failed with status ${status}` };
}
