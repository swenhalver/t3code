import { describe, expect, it } from "vite-plus/test";

import { mediaStreamKey, rememberMediaHost, shuttleMediaIdentity } from "./shuttleMediaIdentity";

const claims = (value: Record<string, unknown>) =>
  btoa(JSON.stringify(value)).replace(/\+/g, "-").replace(/\//g, "_").replace(/=+$/, "");

const media = (expiresAt: number, signature: string) =>
  `${claims({ version: 1, kind: "media-file-exact", filePath: "/shoot/portrait.mp4", device: "1", inode: "2", expiresAt })}.${signature}`;

describe("shuttleMediaIdentity", () => {
  it("names the file behind a signed asset URL, with or without a trailing file name", () => {
    expect(
      shuttleMediaIdentity(`http://127.0.0.1:14855/api/assets/${media(1, "abc")}/portrait.mp4`),
    ).toBe("file:/shoot/portrait.mp4");
    expect(shuttleMediaIdentity(`http://127.0.0.1:14855/api/assets/${media(1, "abc")}`)).toBe(
      "file:/shoot/portrait.mp4",
    );
  });

  it("stays the same when the URL is signed again", () => {
    expect(shuttleMediaIdentity(`https://host/api/assets/${media(1, "abc")}/portrait.mp4`)).toBe(
      shuttleMediaIdentity(`https://host/api/assets/${media(2, "xyz")}/portrait.mp4`),
    );
  });

  it("falls back to the URL's origin and path for other files", () => {
    expect(shuttleMediaIdentity("https://example.com/clip.mp4?token=1")).toBe(
      "url:https://example.com/clip.mp4",
    );
    expect(shuttleMediaIdentity("not a url")).toBeNull();
  });
});

describe("mediaStreamKey", () => {
  const file = (inode: string, expiresAt: number) =>
    `/api/assets/${claims({ version: 1, kind: "media-file-exact", filePath: "/shoot/a.mp4", device: "1", inode, expiresAt })}.sig${expiresAt}/a.mp4`;

  it("keeps a file's cache across signatures and routes, but not once the file was replaced", () => {
    rememberMediaHost("http://192.168.1.2:3773/", "mac");
    rememberMediaHost("https://relay.example/", "mac");
    const key = mediaStreamKey(`http://192.168.1.2:3773${file("2", 1)}#t=12`);
    expect(mediaStreamKey(`https://relay.example${file("2", 2)}`)).toBe(key);
    expect(mediaStreamKey(`https://relay.example${file("3", 2)}`)).not.toBe(key);
  });

  it("does not believe a host that is no environment, nor mix environments", () => {
    rememberMediaHost("https://pc.example/", "pc");
    const keys = ["https://relay.example", "https://pc.example", "https://evil.example"].map(
      (host) => mediaStreamKey(`${host}${file("2", 1)}`),
    );
    expect(new Set(keys).size).toBe(3);
    expect(keys[2]).toBe(`https://evil.example${file("2", 1)}`);
  });

  it("never shares a cache between files it cannot tell apart", () => {
    expect(mediaStreamKey("https://example.com/clip?id=1")).not.toBe(
      mediaStreamKey("https://example.com/clip?id=2"),
    );
  });
});
