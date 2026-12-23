/**
 * Verifies calls Pluggie signs: webhook deliveries, before-write hooks and job handler calls.
 *
 *   X-Pluggie-Signature: t=<unix seconds>,v1=<hex HMAC-SHA256(secret, `${t}.${raw body}`)>
 *
 * During a secret rotation the header carries one `v1=` per live secret.
 */

export const SIGNATURE_HEADER = "x-pluggie-signature";
export const DEFAULT_TOLERANCE_SECONDS = 300;

export type VerifyResult =
  { ok: true; t: number } | { ok: false; reason: "malformed" | "stale" | "mismatch" };

/** A signed request that failed verification; answer it 401. */
export class PluggieSignatureError extends Error {
  override name = "PluggieSignatureError";
  constructor(readonly reason: "malformed" | "stale" | "mismatch") {
    super(`signature does not verify (${reason})`);
  }
}

function parseHeader(header: string): { t: number; signatures: string[] } | null {
  let t: number | null = null;
  const signatures: string[] = [];
  for (const part of header.split(",")) {
    const eq = part.indexOf("=");
    if (eq < 0) continue;
    const key = part.slice(0, eq).trim();
    const value = part.slice(eq + 1).trim();
    if (key === "t" && /^\d{1,12}$/.test(value)) t = Number(value);
    else if (key === "v1" && /^[0-9a-f]{64}$/.test(value)) signatures.push(value);
  }
  return t === null || signatures.length === 0 ? null : { t, signatures };
}

async function hmacHex(secret: string, payload: string): Promise<string> {
  const enc = new TextEncoder();
  const key = await crypto.subtle.importKey(
    "raw",
    enc.encode(secret),
    { name: "HMAC", hash: "SHA-256" },
    false,
    ["sign"],
  );
  const mac = new Uint8Array(await crypto.subtle.sign("HMAC", key, enc.encode(payload)));
  return Array.from(mac, (b) => b.toString(16).padStart(2, "0")).join("");
}

/** Hex digests compared without an early exit; both are 64 characters (parseHeader checks). */
function sameDigest(a: string, b: string): boolean {
  let diff = 0;
  for (let i = 0; i < a.length; i++) diff |= a.charCodeAt(i) ^ b.charCodeAt(i);
  return diff === 0;
}

/** Checks the header over the raw body against any of `secrets`, within the clock tolerance. */
export async function verifySignature(opts: {
  header: string | null;
  body: string;
  secrets: readonly string[];
  nowSeconds?: number;
  toleranceSeconds?: number;
}): Promise<VerifyResult> {
  if (opts.secrets.length === 0) throw new Error("verifySignature needs at least one secret");
  const parsed = opts.header ? parseHeader(opts.header) : null;
  if (!parsed) return { ok: false, reason: "malformed" };
  const now = opts.nowSeconds ?? Math.floor(Date.now() / 1000);
  if (Math.abs(now - parsed.t) > (opts.toleranceSeconds ?? DEFAULT_TOLERANCE_SECONDS)) {
    return { ok: false, reason: "stale" };
  }
  for (const secret of opts.secrets) {
    const expected = await hmacHex(secret, `${parsed.t}.${opts.body}`);
    if (parsed.signatures.some((s) => sameDigest(s, expected))) return { ok: true, t: parsed.t };
  }
  return { ok: false, reason: "mismatch" };
}

/** The request's JSON body once its signature verifies; throws `PluggieSignatureError` otherwise. */
export async function readSignedJson(
  request: Request,
  secrets: readonly string[],
): Promise<unknown> {
  const body = await request.text();
  const result = await verifySignature({
    header: request.headers.get(SIGNATURE_HEADER),
    body,
    secrets,
  });
  if (!result.ok) throw new PluggieSignatureError(result.reason);
  const parsed: unknown = JSON.parse(body);
  return parsed;
}
