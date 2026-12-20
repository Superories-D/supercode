import { afterEach, expect, it, vi } from "vitest";
import { promises as fs } from "node:fs";
import os from "node:os";
import path from "node:path";
import { WindowsLocalFiles, windowsOpenDisposition, assertWindowsLocalFilePath } from "../src/main/windows-files";
const roots: string[] = [];
afterEach(async () => { await Promise.all(roots.splice(0).map(root => fs.rm(root, { recursive: true, force: true }))); });
async function fixture(name: string) {
  const root = await fs.mkdtemp(path.join(os.tmpdir(), "relay-windows-open-")); roots.push(root);
  const file = path.join(root, name); await fs.writeFile(file, "sample");
  const adapter = { openPath: vi.fn(async () => ""), showItemInFolder: vi.fn() };
  return { root, file, adapter, service: new WindowsLocalFiles(adapter) };
}
it.each(["C:\\Work\\build.EXE", "C:\\Work\\build.cmd. ", "C:\\Work\\shortcut.lnk", "C:\\Work\\script.PS1", "C:\\Work\\script.py", "C:\\Work\\fake\u202etxt.exe", "C:\\Work\\help.CHM", "C:\\Work\\run.settingcontent-ms", "C:\\Work\\macro.xlsm"])("reveals potentially executable file %s", file => {
  expect(windowsOpenDisposition(file)).toBe("reveal");
});
it("opens ordinary documents and directories and surfaces Windows default-app errors", async () => {
  const f = await fixture("report.txt");
  expect(await f.service.open(f.file)).toEqual({ action: "opened" });
  expect(await f.service.open(f.root)).toEqual({ action: "opened" });
  f.adapter.openPath.mockResolvedValue("No associated application");
  await expect(f.service.open(f.file)).rejects.toThrow("No associated application");
});
it("never executes a generated script when the user uses generic open", async () => {
  const f = await fixture("generated.cmd");
  expect(await f.service.open(f.file)).toEqual({ action: "revealed" });
  expect(f.adapter.showItemInFolder).toHaveBeenCalledWith(f.file); expect(f.adapter.openPath).not.toHaveBeenCalled();
});
it("checks the resolved target extension and does not let a harmless symlink name bypass the policy", async ({ skip }) => {
  const f = await fixture("generated.exe"), link = path.join(f.root, "report.txt");
  try { await fs.symlink(f.file, link); } catch (error) { if ((error as NodeJS.ErrnoException).code === "EPERM") return skip(); throw error; }
  expect(await f.service.open(link)).toEqual({ action: "revealed" }); expect(f.adapter.openPath).not.toHaveBeenCalled();
});
it("rejects alternate data streams before filesystem access, while accepting ordinary drive and UNC paths", async () => {
  for (const file of ["C:\\Work\\payload.exe:preview.txt", "C:\\Work\\doc.txt:run.exe", "\\\\?\\C:\\Work\\payload.exe:preview.txt", "\\\\server\\share\\doc.txt:stream"])
    expect(() => assertWindowsLocalFilePath(file)).toThrow("备用数据流");
  for (const file of ["C:\\Work\\doc.txt", "\\\\server\\share\\doc.txt", "\\\\?\\C:\\Work\\doc.txt"])
    expect(() => assertWindowsLocalFilePath(file)).not.toThrow();
  const f = await fixture("doc.txt");
  await expect(f.service.open(`${f.file}:payload.exe`)).rejects.toThrow("备用数据流");
  expect(f.adapter.openPath).not.toHaveBeenCalled();
});
it("rejects device namespaces and drive-relative file paths", () => {
  for (const file of ["\\\\.\\PhysicalDrive0", "\\\\?\\GLOBALROOT\\Device\\HarddiskVolume1", "C:relative.txt"])
    expect(() => assertWindowsLocalFilePath(file)).toThrow();
});
it("requires an existing local item for reveal and never masks failures", async () => {
  const f = await fixture("readme.txt");
  await f.service.reveal(f.file); expect(f.adapter.showItemInFolder).toHaveBeenCalledWith(f.file);
  await expect(f.service.reveal(path.join(f.root, "missing"))).rejects.toThrow();
  f.adapter.showItemInFolder.mockImplementation(() => { throw Error("Explorer failure"); });
  await expect(f.service.reveal(f.file)).rejects.toThrow("Explorer failure");
});
