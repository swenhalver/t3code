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
  const match = /\/api\/assets\/([A-Za-z0-9_-]+)\.[A-Za-z0-9_-]+(?:\/[^/]*)?$/.exec(url.pathname);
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
