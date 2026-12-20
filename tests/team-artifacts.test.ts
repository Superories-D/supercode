import { promises as fs } from "node:fs";
import path from "node:path";
import os from "node:os";
import { describe, expect, it } from "vitest";
import { observeTeamDirectory } from "../src/core/team-artifacts";
const fixture = async (run: (root: string) => Promise<void>) => {
  const root = await fs.mkdtemp(path.join(os.tmpdir(), "team-artifacts-"));
  try { await fs.mkdir(path.join(root, "output")); await run(root); }
  finally { await fs.rm(root, {recursive: true, force: true}); }
};
describe("selected directory artifact observations", () => {
  it("fingerprints a complete selected tree deterministically including an empty directory", async () => fixture(async root => {
    await fs.mkdir(path.join(root, "output", "empty")); await fs.writeFile(path.join(root, "output", "a"), "alpha");
    const first = await observeTeamDirectory(root, "output"), second = await observeTeamDirectory(root, "output");
    expect(first).toMatchObject({status: "current", complete: true, path: "output"}); expect(first.fingerprint).toMatch(/^[a-f0-9]{64}$/); expect(second.fingerprint).toBe(first.fingerprint);
    await fs.rmdir(path.join(root, "output", "empty")); expect((await observeTeamDirectory(root, "output")).fingerprint).not.toBe(first.fingerprint);
  }));
  it("observes file content changes, filenames, additions and deletions", async () => fixture(async root => {
    const file = path.join(root, "output", "a"); await fs.writeFile(file, "one"); const one = await observeTeamDirectory(root, "output");
    await fs.writeFile(file, "two"); const two = await observeTeamDirectory(root, "output"); expect(two.fingerprint).not.toBe(one.fingerprint);
    await fs.rename(file, path.join(root, "output", "b")); const renamed = await observeTeamDirectory(root, "output"); expect(renamed.fingerprint).not.toBe(two.fingerprint);
    await fs.unlink(path.join(root, "output", "b")); const empty = await observeTeamDirectory(root, "output"); expect(empty.status).toBe("current"); expect(empty.fingerprint).not.toBe(renamed.fingerprint);
  }));
  it("does not scan unrelated paths and distinguishes missing from an invalid workspace or file", async () => fixture(async root => {
    const before = await observeTeamDirectory(root, "output");
    await fs.mkdir(path.join(root, "unrelated")); await fs.writeFile(path.join(root, "unrelated", "large"), "irrelevant");
    expect((await observeTeamDirectory(root, "output")).fingerprint).toBe(before.fingerprint);
    expect(await observeTeamDirectory(root, "missing")).toMatchObject({status: "missing", complete: false});
    expect(await observeTeamDirectory(path.join(root, "missing"), "output")).toMatchObject({status: "unverified", complete: false});
    await fs.writeFile(path.join(root, "file"), "x"); expect((await observeTeamDirectory(root, "file")).status).toBe("unverified");
  }));
  it("rejects external, internal and dangling symlink directory ambiguity", async () => fixture(async root => {
    await fs.symlink(os.tmpdir(), path.join(root, "outside"), "junction");
    expect((await observeTeamDirectory(root, "outside")).status).toBe("unverified");
    await fs.symlink(path.join(root, "output"), path.join(root, "alias"), "junction");
    expect((await observeTeamDirectory(root, "alias")).status).toBe("unverified");
    await fs.symlink(path.join(root, "no-target"), path.join(root, "dangling"), "junction");
    expect((await observeTeamDirectory(root, "dangling")).status).toBe("unverified");
    await fs.symlink(path.join(root, "output"), path.join(root, "output", "cycle"), "junction");
    expect((await observeTeamDirectory(root, "output")).status).toBe("unverified");
  }));
  it("returns no partial fingerprint on byte, file or total-entry bounds", async () => fixture(async root => {
    await fs.writeFile(path.join(root, "output", "a"), "alpha"); await fs.writeFile(path.join(root, "output", "b"), "beta");
    for (const options of [{maxBytes: 1}, {maxFiles: 1}, {maxEntries: 1}]) {
      const value = await observeTeamDirectory(root, "output", options);
      expect(value).toMatchObject({status: "unverified", complete: false}); expect(value.fingerprint).toBeUndefined();
    }
  }));
  it("rejects traversal and Git metadata without reporting a partial success", async () => fixture(async root => {
    expect((await observeTeamDirectory(root, "../output")).status).toBe("unverified");
    await fs.mkdir(path.join(root, "output", ".git"));
    const value = await observeTeamDirectory(root, "output"); expect(value.status).toBe("unverified"); expect(value.fingerprint).toBeUndefined();
  }));
  it.skipIf(process.platform === "win32")("includes POSIX permission mode changes", async () => fixture(async root => {
    const file = path.join(root, "output", "a"); await fs.writeFile(file, "same"); await fs.chmod(file, 0o600);
    const before = await observeTeamDirectory(root, "output"); await fs.chmod(file, 0o700);
    expect((await observeTeamDirectory(root, "output")).fingerprint).not.toBe(before.fingerprint);
  }));
});
