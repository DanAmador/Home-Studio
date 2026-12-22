import { describe, expect, it } from "vitest";
import { isNewer, latestRelease } from "./version";

describe("isNewer", () => {
  it("compares x.y.z numerically", () => {
    expect(isNewer("0.2.0", "0.1.0")).toBe(true);
    expect(isNewer("0.10.0", "0.9.5")).toBe(true);
    expect(isNewer("0.1.0", "0.1.0")).toBe(false);
    expect(isNewer("0.0.9", "0.1.0")).toBe(false);
    expect(isNewer("v1.0.0", "0.9.9")).toBe(true);
  });
  it("never calls something that is not a version newer", () => {
    expect(isNewer("latest", "0.1.0")).toBe(false);
    expect(isNewer("1.0.0", "unknown")).toBe(false);
  });
});

describe("latestRelease", () => {
  it("reads GitHub's tag_name without the v", async () => {
    const fake = (async () => new Response(JSON.stringify({ tag_name: "v0.2.0" }))) as typeof fetch;
    expect(await latestRelease(fake)).toBe("0.2.0");
  });
  it("is null when it cannot be read", async () => {
    expect(await latestRelease((async () => new Response("", { status: 403 })) as typeof fetch)).toBeNull();
    expect(await latestRelease((async () => { throw new Error("offline"); }) as typeof fetch)).toBeNull();
  });
});
