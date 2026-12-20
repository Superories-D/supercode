import { describe, expect, it } from "vitest";
import type { WindowsPlanStep, WindowsWorkbenchView, WindowsWorkItem, WindowsWorkItemContent } from "../src/shared/windows-workbench";
import { canMissionStepDependOn, mergeMissionContent, missionContent, missionEqual, missionPage, moveMissionStep, normalizeMissionContent, parseMissionDraft, parseMissionLocation, removeMissionStep, resolveMissionLocation } from "../src/renderer/windows-mission-model";
const uuid = (value: number) => `00000000-0000-4000-8000-${String(value).padStart(12, "0")}`;
const step = (value: number, parents: number[] = []): WindowsPlanStep => ({ id: uuid(value), title: `Step ${value}`, prompt: "Create a verified result", dependsOn: parents.map(uuid), criteria: [], gate: "automatic", access: "workspaceWrite" });
const content = (): WindowsWorkItemContent => ({ projectId: uuid(1), title: "Deliver an update", brief: "Keep existing user work and verify the result", scope: ["src"], exclusions: ["credentials"], criteria: [], steps: [step(2)], contextPackIds: [], priority: "normal" });

describe("mission editing preserves work across concurrent changes", () => {
  it("merges independent changes but holds an entire conflicting plan for review", () => {
    const base = content(), local = missionContent(base), remote = missionContent(base);
    local.brief = "User's new goal"; local.steps[0].prompt = "Local plan";
    remote.title = "Renamed elsewhere"; remote.steps[0].prompt = "Remote plan";
    const result = mergeMissionContent(base, local, remote);
    expect(result.merged.title).toBe(remote.title); expect(result.merged.brief).toBe(local.brief);
    expect(result.conflicts).toEqual(["steps"]); expect(result.merged.steps[0].prompt).toBe("Local plan");
    expect(base.steps[0].prompt).toBe("Create a verified result");
  });
  it("preserves explicit clearing and does not conflict on equivalent object key order", () => {
    const base = { ...content(), dueAt: 1000 }, local = missionContent(base), remote = missionContent(base);
    delete local.dueAt; remote.title = "Latest title";
    expect(mergeMissionContent(base, local, remote).merged.dueAt).toBeUndefined();
    expect(missionEqual({ a: 1, b: { c: 2 } }, { b: { c: 2 }, a: 1 })).toBe(true);
  });
  it("recovers incomplete drafts only into their original work item and project", () => {
    const base = content(), draft = missionContent(base); draft.steps[0].prompt = "";
    const record = JSON.stringify({ version: 1, itemId: uuid(4), baseRevision: 3, base, draft, updatedAt: 20 });
    expect(parseMissionDraft(record, uuid(4), uuid(1))?.draft.steps[0].prompt).toBe("");
    expect(parseMissionDraft(record, uuid(5), uuid(1))).toBeUndefined();
    expect(parseMissionDraft(record, uuid(4), uuid(9))).toBeUndefined();
    expect(parseMissionDraft("{".repeat(1800001), uuid(4), uuid(1))).toBeUndefined();
    expect(() => normalizeMissionContent(draft)).toThrow();
  });
  it("normalizes scope lists without rewriting instructions", () => {
    const input = content(); input.scope = [" src ", "", "src", "tests"]; input.steps[0].prompt = "Keep C:\\Projects\\Demo\nPreserve indentation";
    expect(normalizeMissionContent(input).scope).toEqual(["src", "tests"]);
    expect(normalizeMissionContent(input).steps[0].prompt).toBe(input.steps[0].prompt);
  });
});

describe("mission navigation and graph editing", () => {
  it("does not permit cycles or silently detach dependent stages", () => {
    const steps = [step(2), step(3, [2]), step(4, [3])];
    expect(canMissionStepDependOn(steps, uuid(2), uuid(4))).toBe(false);
    expect(canMissionStepDependOn(steps, uuid(4), uuid(2))).toBe(true);
    expect(() => removeMissionStep(steps, uuid(2))).toThrow();
    expect(removeMissionStep(steps, uuid(4)).map(value => value.id)).toEqual([uuid(2), uuid(3)]);
    expect(moveMissionStep(steps, uuid(3), 1)[2].dependsOn).toEqual([uuid(2)]);
  });
  it("resolves stale navigation by stable IDs without selecting a similarly named work item", () => {
    const item = { ...content(), id: uuid(5), runs: [], archivedAt: undefined } as unknown as WindowsWorkItem;
    const view = { projects: [{ id: uuid(1) }], items: [item] } as unknown as WindowsWorkbenchView;
    expect(resolveMissionLocation(view, { projectId: uuid(1), itemId: uuid(6), tab: "runs" })).toEqual({ projectId: uuid(1), itemId: undefined, runId: undefined, tab: "brief" });
    expect(parseMissionLocation('{"version":1,"tab":"javascript:alert(1)"}')).toEqual({ tab: "brief" });
  });
  it("renders bounded pages and clamps navigation after the last item is removed", () => {
    const result = missionPage(Array.from({ length: 10000 }, (_, index) => index), 499);
    expect(result.items).toHaveLength(20); expect(result.total).toBe(10000);
    expect(missionPage([1, 2], 499).page).toBe(0);
    expect(missionPage([], 2).pages).toBe(1);
  });
});
