import { SOURCE_CONTROL_MEDIA_ASSET } from "@t3tools/contracts/assets";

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

function assetClaims(url: URL): Record<string, unknown> | null {
  const match = /\/api\/assets\/([A-Za-z0-9_-]+)\.[A-Za-z0-9_-]+(?:\/[^/]*)?$/.exec(url.pathname);
  return match?.[1] ? decodeClaims(match[1]) : null;
}

const hosts = new Map<string, string>();

/** `baseUrl` is a route to a connected environment, so file names in its asset URLs can be believed. */
export function rememberMediaHost(baseUrl: string, environmentId: string) {
  try {
    hosts.set(new URL(baseUrl).origin, environmentId);
  } catch {}
}

/**
 * What the media cache files a URL's bytes under, across re-signed URLs, routes to the host and app launches. Stricter
 * than shuttleMediaIdentity: a file replaced at the same path is another one, and so is one on another environment. A
 * link to any other host may claim to be any file, so it only ever names itself.
 */
export function mediaStreamKey(src: string): string {
  const uri = src.replace(/#.*$/, "");
  let url: URL;
  try {
    url = new URL(uri);
  } catch {
    return uri;
  }
  const environmentId = hosts.get(url.origin);
  if (environmentId === undefined) return uri;
  const claims = assetClaims(url);
  switch (claims?.kind) {
    case "media-file-exact":
      return JSON.stringify([environmentId, "file", claims.device, claims.inode, claims.filePath]);
    case "attachment":
      return JSON.stringify([environmentId, "attachment", claims.attachmentId]);
    case SOURCE_CONTROL_MEDIA_ASSET:
      return JSON.stringify([environmentId, "source-control", claims.url]);
    default:
      return uri;
  }
}

/**
 * The file a URL names, the same across re-signed URLs: T3 serves files at /api/assets/<base64url claims>.<signature>
 * (optionally followed by /<file name>),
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
  const claims = assetClaims(url);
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
