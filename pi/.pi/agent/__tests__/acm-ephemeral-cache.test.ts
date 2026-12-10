/**
 * With no session dir (pi -p, --no-session) the cache path used to be the
 * relative ".acm/cache", so stray .acm dirs appeared in whatever cwd pi ran
 * in. It must be an absolute per-process temp dir, removed at shutdown.
 */
import { describe, it, expect, afterEach } from "vitest";
import { getCacheDir, writeCacheFile, removeEphemeralCache } from "../acm-lib/cache.ts";
import { existsSync, mkdirSync, rmSync } from "node:fs";
import { isAbsolute, join } from "node:path";
import { tmpdir } from "node:os";

afterEach(() => removeEphemeralCache());

describe("cache dir without a session dir", () => {
  it("is absolute, under tmpdir, and keeps .acm/cache", () => {
    const dir = getCacheDir("");
    expect(isAbsolute(dir)).toBe(true);
    expect(dir.startsWith(tmpdir())).toBe(true);
    expect(dir.endsWith(join(".acm", "cache"))).toBe(true);
  });

  it("stays the same within the process until removed", () => {
    expect(getCacheDir("")).toBe(getCacheDir(""));
  });

  it("gets a fresh root after removal, so an old dir is never adopted", () => {
    // A pid-named root let a new process with a reused pid adopt the old
    // dir and its acm.db after a crash.
    const a = getCacheDir("");
    removeEphemeralCache();
    expect(getCacheDir("")).not.toBe(a);
  });

  it("does not write into the cwd", () => {
    const p = writeCacheFile("", "web_fetch", "tc1", "x".repeat(300));
    expect(p.startsWith(process.cwd() + "/")).toBe(tmpdir().startsWith(process.cwd() + "/"));
    expect(isAbsolute(p)).toBe(true);
    expect(existsSync(p)).toBe(true);
  });

  it("removeEphemeralCache deletes the temp root", () => {
    const p = writeCacheFile("", "web_fetch", "tc1", "x".repeat(300));
    removeEphemeralCache();
    expect(existsSync(p)).toBe(false);
  });

  it("removeEphemeralCache leaves a real session dir alone", () => {
    const real = join(tmpdir(), `acm-real-${process.pid}`);
    mkdirSync(real, { recursive: true });
    const p = writeCacheFile(real, "web_fetch", "tc1", "x".repeat(300));
    removeEphemeralCache();
    expect(existsSync(p)).toBe(true);
    rmSync(real, { recursive: true, force: true });
  });
});
