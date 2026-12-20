import { describe, expect, it } from "vitest";
import { operationObservation } from "../src/core/operations-observation";
import { observationSchema } from "../src/shared/operations";
import type { Job } from "../src/shared/types";

const makeJob = (overrides: Partial<Job> = {}): Job => ({
  id: "job-1",
  title: "Normal task title",
  prompt: "Run task",
  cwd: "D:\\project\\repo",
  mode: "cli",
  model: "gpt-5",
  effort: "medium",
  bucket: "codex",
  state: "queued",
  rotations: 0,
  createdAt: 1000,
  updatedAt: 1000,
  approvalPolicy: "on-request",
  sandbox: "workspaceWrite",
  ...overrides,
});

const emptyRuntime = () => ({
  active: new Set<string>(),
  controls: new Set<string>(),
  home: (id: string) => id,
});

const hasNoUnpairedSurrogates = (value: string) => {
  try {
    encodeURIComponent(value);
    return true;
  } catch {
    return false;
  }
};

describe("operationObservation title bounds", () => {
  it("bounds overlong job and workflow titles to 1000 UTF-16 units while preserving source jobs", () => {
    const longTitle = "x".repeat(1250);
    const longWorkflowTitle = "w".repeat(1400);
    const job = makeJob({
      title: longTitle,
      workflow: { id: "wf-1", title: longWorkflowTitle, step: 1, total: 3, fingerprint: "fp-1" },
    });

    const observation = operationObservation({ jobs: [job] }, [], emptyRuntime(), "win32", 1000);
    const parsed = observationSchema.safeParse(observation);

    expect(parsed.success).toBe(true);
    expect(observation.facts[0].title).toBe("x".repeat(1000));
    expect(observation.facts[0].title.length).toBe(1000);
    expect(observation.facts[0].workflow?.title).toBe("w".repeat(1000));
    expect(observation.facts[0].workflow?.title.length).toBe(1000);
    // Original Job titles remain completely intact
    expect(job.title).toBe(longTitle);
    expect(job.title.length).toBe(1250);
    expect(job.workflow?.title).toBe(longWorkflowTitle);
    expect(job.workflow?.title.length).toBe(1400);
  });

  it("keeps normal titles up to 1000 UTF-16 units unchanged", () => {
    const exactTitle = "a".repeat(1000);
    const shortWorkflowTitle = "Workflow step";
    const job = makeJob({
      title: exactTitle,
      workflow: { id: "wf-2", title: shortWorkflowTitle, step: 2, total: 2, fingerprint: "fp-2" },
    });

    const observation = operationObservation({ jobs: [job] }, [], emptyRuntime(), "win32", 2000);
    const parsed = observationSchema.safeParse(observation);

    expect(parsed.success).toBe(true);
    expect(observation.facts[0].title).toBe(exactTitle);
    expect(observation.facts[0].workflow?.title).toBe(shortWorkflowTitle);
  });

  it("avoids splitting a UTF-16 surrogate pair at the 1000 code-unit boundary", () => {
    const titleWithBoundaryEmoji = `${"a".repeat(999)}😀tail`;
    const workflowWithBoundaryEmoji = `${"b".repeat(999)}🚀more`;
    const job = makeJob({
      title: titleWithBoundaryEmoji,
      workflow: { id: "wf-3", title: workflowWithBoundaryEmoji, step: 1, total: 1, fingerprint: "fp-3" },
    });

    const observation = operationObservation({ jobs: [job] }, [], emptyRuntime(), "win32", 3000);
    const parsed = observationSchema.safeParse(observation);

    expect(parsed.success).toBe(true);
    expect(observation.facts[0].title).toBe("a".repeat(999));
    expect(observation.facts[0].title.length).toBe(999);
    expect(hasNoUnpairedSurrogates(observation.facts[0].title)).toBe(true);
    expect(observation.facts[0].workflow?.title).toBe("b".repeat(999));
    expect(observation.facts[0].workflow?.title.length).toBe(999);
    expect(hasNoUnpairedSurrogates(observation.facts[0].workflow?.title ?? "")).toBe(true);
    expect(job.title).toBe(titleWithBoundaryEmoji);
    expect(job.workflow?.title).toBe(workflowWithBoundaryEmoji);
  });

  it("does not normalize non-string invalid titles so schema validation still rejects them", () => {
    const invalidJob = makeJob({ title: undefined as unknown as string });
    const observation = operationObservation({ jobs: [invalidJob] }, [], emptyRuntime(), "win32", 4000);
    const parsed = observationSchema.safeParse(observation);

    expect(parsed.success).toBe(false);
  });
});
