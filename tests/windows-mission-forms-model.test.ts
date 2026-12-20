import { describe, expect, it } from "vitest";
import { windowsProjectContentSchema, windowsWorkItemCreateSchema } from "../src/shared/windows-workbench";
import { mergeMissionProject, missionRevisionConflict, missionValidationIssue, parseMissionCreationDraft, parseMissionProjectDraft } from "../src/renderer/windows-mission-forms-model";
const uuid = (value: number) => `00000000-0000-4000-8000-${String(value).padStart(12, "0")}`;
const project = () => windowsProjectContentSchema.parse({ name: "Example", cwd: "C:\\Projects\\Example", description: "Base description", instructions: "Preserve user work" });
const payload = () => windowsWorkItemCreateSchema.parse({ requestId: uuid(2), expectedRevision: 1, item: { projectId: uuid(1), title: "Create report", brief: "A reviewable result", steps: [{ id: uuid(3), title: "Review", prompt: "Inspect the result", dependsOn: [], criteria: [], gate: "automatic", access: "readOnly" }] } });

describe("mission project and creation recovery", () => {
  it("merges independent project fields, identifies conflicting defaults and respects a relocated directory", () => {
    const base = project(), local = project(), remote = project();
    local.description = "Local context"; local.defaults.sandbox = "readOnly";
    remote.instructions = "Latest instructions"; remote.defaults.maxConcurrency = 1; remote.cwd = "D:\\Moved";
    const result = mergeMissionProject(base, local, remote);
    expect(result.conflicts).toEqual(["defaults"]);
    expect(result.merged.description).toBe("Local context"); expect(result.merged.instructions).toBe("Latest instructions");
    expect(result.merged.cwd).toBe("D:\\Moved"); expect(base.cwd).toBe("C:\\Projects\\Example");
  });
  it("keeps incomplete project input and the exact pending save bound to the same project", () => {
    const record = { version: 1, projectId: uuid(1), baseRevision: 1, base: project(), draft: { ...project(), name: "" }, pending: { name: "windows.workbench.project.patch", args: { requestId: uuid(4), expectedRevision: 1, id: uuid(1), patch: { instructions: "Saved intent" } } } };
    expect(parseMissionProjectDraft(JSON.stringify(record), uuid(1))?.draft.name).toBe("");
    expect(parseMissionProjectDraft(JSON.stringify(record), uuid(1))?.pending).toEqual(record.pending);
    expect(parseMissionProjectDraft(JSON.stringify(record), uuid(9))).toBeUndefined();
    record.pending.args.id = uuid(9);
    expect(parseMissionProjectDraft(JSON.stringify(record), uuid(1))).toBeUndefined();
  });
  it("recovers an unchanged creation intent after a lost reply but rejects cross-project or changed request identities", () => {
    const request = payload(), record = { version: 1, requestId: request.requestId, title: request.item.title, brief: request.item.brief, payload: request };
    expect(parseMissionCreationDraft(JSON.stringify(record), uuid(1))?.payload).toEqual(request);
    expect(parseMissionCreationDraft(JSON.stringify(record), uuid(8))).toBeUndefined();
    expect(parseMissionCreationDraft(JSON.stringify({ ...record, requestId: uuid(9) }), uuid(1))).toBeUndefined();
    expect(parseMissionCreationDraft("a".repeat(250001), uuid(1))).toBeUndefined();
  });
  it("distinguishes a definite CAS rejection from an uncertain transport failure", () => {
    expect(missionRevisionConflict(new Error("Error invoking remote method: 目标或项目版本已变化，请载入最新版本后合并修改"))).toBe(true);
    expect(missionRevisionConflict(new Error("Connection ended while saving"))).toBe(false);
    expect(missionRevisionConflict({ message: "目标或项目版本已变化，请载入最新版本后合并修改" })).toBe(false);
  });
  it("returns a readable field issue without displaying a schema object", () => {
    const result = windowsProjectContentSchema.safeParse({ ...project(), name: "" });
    expect(result.success).toBe(false);
    if (!result.success) expect(missionValidationIssue(result.error)).toEqual({ field: "项目名称", reason: "请补全必填内容并检查数量" });
    expect(missionValidationIssue(new Error("actual service error"))).toBeUndefined();
  });
});
