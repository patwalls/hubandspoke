import { createHmac, timingSafeEqual } from "node:crypto";

const BASE_URL = "https://api.typefully.com";

function authHeader(): string {
  const token = process.env.TYPEFULLY_API_TOKEN;
  if (!token) throw new Error("TYPEFULLY_API_TOKEN not set");
  return `Bearer ${token}`;
}

export type TypefullyPlatform = "x" | "linkedin";

export type TypefullyStatus =
  | "draft"
  | "scheduled"
  | "published"
  | "publishing"
  | "error";

export interface TypefullyDraft {
  id: number;
  social_set_id: number;
  status: TypefullyStatus;
  scheduled_date: string | null;
  published_at: string | null;
  share_url: string | null;
  private_url: string;
  draft_title: string | null;
  x_published_url?: string | null;
  linkedin_published_url?: string | null;
  x_post_published_at?: string | null;
  linkedin_post_published_at?: string | null;
}

/** One post of a draft. Several = a thread (X: post 2 replies to post 1;
 *  that's where the reply-CTA goes). */
export interface TypefullyPost {
  text: string;
  mediaIds?: string[];
}

interface CreateDraftArgs {
  socialSetId: number;
  platform: TypefullyPlatform;
  posts: TypefullyPost[];
  draftTitle?: string;
}

export async function createTypefullyDraft(
  args: CreateDraftArgs,
): Promise<TypefullyDraft> {
  const body = {
    platforms: {
      [args.platform]: {
        enabled: true,
        posts: args.posts.map((p) => ({
          text: p.text,
          ...(p.mediaIds?.length ? { media_ids: p.mediaIds } : {}),
        })),
      },
    },
    ...(args.draftTitle ? { draft_title: args.draftTitle } : {}),
  };
  const res = await fetch(
    `${BASE_URL}/v2/social-sets/${args.socialSetId}/drafts`,
    {
      method: "POST",
      headers: {
        "Content-Type": "application/json",
        Authorization: authHeader(),
      },
      body: JSON.stringify(body),
    },
  );
  const json = await res.json().catch(() => null);
  if (!res.ok) {
    const msg =
      (json && (json.message || json.detail || json.error)) ||
      `HTTP ${res.status}`;
    throw new Error(`Typefully createDraft failed: ${msg}`);
  }
  return json as TypefullyDraft;
}

/** A Typefully API error that keeps the HTTP status (404 = draft gone). */
export class TypefullyApiError extends Error {
  constructor(message: string, readonly status: number) {
    super(message);
  }
}

export async function fetchTypefullyDraft(args: {
  socialSetId: number;
  draftId: number;
}): Promise<TypefullyDraft> {
  const res = await fetch(
    `${BASE_URL}/v2/social-sets/${args.socialSetId}/drafts/${args.draftId}?exclude_comment_markers=true`,
    { headers: { Authorization: authHeader() } },
  );
  const json = await res.json().catch(() => null);
  if (!res.ok) {
    const msg =
      (json && (json.message || json.detail || json.error)) ||
      `HTTP ${res.status}`;
    throw new TypefullyApiError(`Typefully fetchDraft failed: ${msg}`, res.status);
  }
  return json as TypefullyDraft;
}

/** Delete a draft. A draft that's already gone (404) counts as deleted. */
export async function deleteTypefullyDraft(args: {
  socialSetId: number;
  draftId: number;
}): Promise<void> {
  const res = await fetch(
    `${BASE_URL}/v2/social-sets/${args.socialSetId}/drafts/${args.draftId}`,
    { method: "DELETE", headers: { Authorization: authHeader() } },
  );
  if (res.ok || res.status === 404) return;
  const json = await res.json().catch(() => null);
  const msg =
    (json && (json.message || json.detail || json.error?.message)) ||
    `HTTP ${res.status}`;
  throw new TypefullyApiError(`Typefully deleteDraft failed: ${msg}`, res.status);
}

/** The live post's URL once Typefully has published the draft, else null. */
export function typefullyPublishedUrl(
  draft: Pick<TypefullyDraft, "status" | "x_published_url" | "linkedin_published_url">,
  platform: TypefullyPlatform,
): string | null {
  const url = platform === "x" ? draft.x_published_url : draft.linkedin_published_url;
  return url && url.trim() ? url.trim() : null;
}

type MediaStatus = "processing" | "ready" | "failed";

/**
 * Upload one file to Typefully and wait until it's ready to attach:
 * POST /media/upload → presigned PUT (raw bytes, NO extra headers — any
 * Content-Type breaks the signature) → poll GET /media/{id} until ready.
 * Throws on failure or when processing outlasts `maxWaitMs`.
 */
export async function uploadTypefullyMedia(args: {
  socialSetId: number;
  fileName: string;
  bytes: ArrayBuffer;
  maxWaitMs?: number;
  signal?: AbortSignal;
}): Promise<string> {
  const res = await fetch(`${BASE_URL}/v2/social-sets/${args.socialSetId}/media/upload`, {
    method: "POST",
    headers: { "Content-Type": "application/json", Authorization: authHeader() },
    body: JSON.stringify({ file_name: args.fileName }),
    signal: args.signal,
  });
  const json = (await res.json().catch(() => null)) as { media_id?: string; upload_url?: string; message?: string; detail?: string } | null;
  if (!res.ok || !json?.media_id || !json.upload_url) {
    throw new Error(`Typefully media upload failed: ${json?.message || json?.detail || `HTTP ${res.status}`}`);
  }
  const put = await fetch(json.upload_url, { method: "PUT", body: args.bytes, signal: args.signal });
  if (!put.ok) throw new Error(`Typefully media PUT failed: HTTP ${put.status}`);

  const deadline = Date.now() + (args.maxWaitMs ?? 180_000);
  for (;;) {
    const st = await fetch(`${BASE_URL}/v2/social-sets/${args.socialSetId}/media/${json.media_id}`, {
      headers: { Authorization: authHeader() },
      signal: args.signal,
    });
    const body = (await st.json().catch(() => null)) as { status?: MediaStatus; error_reason?: string } | null;
    if (st.ok && body?.status === "ready") return json.media_id;
    if (body?.status === "failed") {
      throw new Error(`Typefully media processing failed: ${body.error_reason ?? "unknown"}`);
    }
    if (Date.now() > deadline) throw new Error("Typefully media still processing after wait — giving up");
    await new Promise((r) => setTimeout(r, 3000));
  }
}

/**
 * Verify the X-Typefully-Signature header against the raw request body.
 * Recipe per Typefully docs:
 *   payload = `${timestamp}.${rawBody}`
 *   expected = `sha256=${hmac_sha256(secret, payload).hex()}`
 * Returns false on any malformed input rather than throwing — caller
 * decides the HTTP response.
 */
export function verifyTypefullySignature(args: {
  rawBody: string;
  timestamp: string | null;
  signatureHeader: string | null;
  secret: string;
}): boolean {
  if (!args.timestamp || !args.signatureHeader) return false;
  const payload = `${args.timestamp}.${args.rawBody}`;
  const expected =
    "sha256=" +
    createHmac("sha256", args.secret).update(payload).digest("hex");
  const a = Buffer.from(expected);
  const b = Buffer.from(args.signatureHeader);
  if (a.length !== b.length) return false;
  return timingSafeEqual(a, b);
}
