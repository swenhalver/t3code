import { shuttlePositionSession } from "./shuttlePositionSession";

/**
 * Where each file was left, for this app session (see shuttlePositionSession), as the desktop Shuttle player keeps it:
 * a file opened again starts there, paused. Near the start or finished clears it (the next play starts over), and the
 * now-playing bar's close forgets it.
 */
const POSITION_MIN = 3;
const POSITION_CAP = 500;

interface Saved {
  readonly t: number;
  readonly d: number;
  readonly session: string;
}

const saved = new Map<string, Saved>();

/** The last stretch that counts as finished: up to 5 s (a tenth of a short clip), or 3% of a long one (at most 60 s). */
function finishZone(duration: number) {
  return Math.max(Math.min(5, duration * 0.1), Math.min(duration * 0.03, 60));
}

function positionAction(t: number, d: number): "keep" | "clear" | "skip" {
  if (!(d > 0) || !Number.isFinite(t)) return "skip";
  return t < POSITION_MIN || t >= d - finishZone(d) ? "clear" : "keep";
}

function decodeClaims(segment: string): Record<string, unknown> | null {
  try {
    const json = atob(segment.replace(/-/g, "+").replace(/_/g, "/"));
    const bytes = Uint8Array.from(json, (c) => c.charCodeAt(0));
    const value: unknown = JSON.parse(new TextDecoder().decode(bytes));
    return typeof value === "object" && value !== null ? (value as Record<string, unknown>) : null;
  } catch {
    return null;
  }
}

/**
 * The file a URL names, the same across re-signed URLs: T3 serves files at /api/assets/<base64url claims>.<signature>,
 * and chat (media-file-exact) and the file preview (workspace-file-exact) both reduce to "file:<absolute path>". Any
 * other URL is "url:<origin + path>".
 */
export function shuttleMediaIdentity(src: string): string | null {
  let url: URL;
  try {
    url = new URL(src);
  } catch {
    return null;
  }
  const match = /\/api\/assets\/([A-Za-z0-9_-]+)\.[A-Za-z0-9_-]+$/.exec(url.pathname);
  const claims = match?.[1] ? decodeClaims(match[1]) : null;
  if (claims !== null) {
    const slash = (path: string) => path.replace(/\\/g, "/");
    if (claims.kind === "media-file-exact" && typeof claims.filePath === "string") {
      return `file:${slash(claims.filePath)}`;
    }
    if (
      claims.kind === "workspace-file-exact" &&
      typeof claims.workspaceRoot === "string" &&
      typeof claims.relativePath === "string"
    ) {
      return `file:${slash(claims.workspaceRoot).replace(/\/+$/, "")}/${slash(claims.relativePath).replace(/^\/+/, "")}`;
    }
    if (claims.kind === "attachment" && typeof claims.attachmentId === "string") {
      return `attachment:${claims.attachmentId}`;
    }
  }
  if (!/^(https?|file):$/.test(url.protocol)) return null;
  return `url:${url.origin}${url.pathname}`;
}

/** Where `identity` was left this session, or null to start from the beginning. */
export function savedShuttlePosition(identity: string | null, duration?: number): number | null {
  const entry = identity === null ? undefined : saved.get(identity);
  if (entry === undefined || entry.session !== shuttlePositionSession()) return null;
  if (duration !== undefined && duration > 0 && Math.abs(entry.d - duration) > 1) return null;
  return positionAction(entry.t, entry.d) === "keep" ? entry.t : null;
}

export function keepShuttlePosition(identity: string | null, t: number, d: number) {
  if (identity === null) return;
  const action = positionAction(t, d);
  if (action === "skip") return;
  saved.delete(identity);
  if (action === "clear") return;
  saved.set(identity, { t, d, session: shuttlePositionSession() });
  if (saved.size > POSITION_CAP) {
    const oldest = saved.keys().next().value;
    if (oldest !== undefined) saved.delete(oldest);
  }
}

export function forgetShuttlePosition(identity: string | null) {
  if (identity !== null) saved.delete(identity);
}
