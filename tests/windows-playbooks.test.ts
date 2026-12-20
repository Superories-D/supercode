import { beforeEach, afterEach, expect, it } from "vitest";
import { promises as fs } from "node:fs";
import os from "node:os";
import path from "node:path";
import { randomUUID } from "node:crypto";
import { WindowsPlaybooks } from "../src/main/windows-playbooks";
import { atomicWrite } from "../src/core/store";
import { materializePlaybook, playbookDefinitionSchema, playbookTokens, validatePlaybookParameters } from "../src/shared/windows-playbooks";
import { windowsExecutionDefaultsSchema, type WindowsWorkbenchView, type WindowsWorkItem, type WindowsWorkItemView } from "../src/shared/windows-workbench";

let root: string, projectId: string, item: WindowsWorkItem, view: WindowsWorkbenchView, receipts: Map<string, WindowsWorkItem>;
beforeEach(async () => {
  root = await fs.mkdtemp(path.join(os.tmpdir(), "relay-playbook-")); projectId = randomUUID(); receipts = new Map();
  const first = randomUUID(), second = randomUUID();
  item = { id: randomUUID(), projectId, revision: 1, title: "Ship {{name}}", brief: "Build {{name}}", scope: ["Create {{name}}"], exclusions: ["No publishing"],
    criteria: [{ id: randomUUID(), kind: "delivery", text: "Result exists", required: true, deliveryCheck: { kind: "file", label: "Result", path: "output/{{name}}.json", minBytes: 1 } }],
    steps: [{ id: first, title: "Build", prompt: "Build {{name}}", dependsOn: [], criteria: [], gate: "automatic", access: "workspaceWrite" },
      { id: second, title: "Review", prompt: "Review {{name}}", dependsOn: [first], criteria: [], gate: "approval-before-start", access: "readOnly" }],
    priority: "normal", contextPackIds: [randomUUID()], dueAt: 12345, runs: [], reviews: [], decisions: [], createdAt: 1, updatedAt: 1 };
  view = { schemaVersion: 1, revision: 1, projects: [{ id: projectId, revision: 1, name: "Demo", cwd: "C:\\Demo", description: "", instructions: "", defaults: windowsExecutionDefaultsSchema.parse({}), createdAt: 1, updatedAt: 1 }], items: [item], runViews: [], updatedAt: 1 };
});
afterEach(async () => { await fs.rm(root, { recursive: true, force: true }); });
const parameters = [{ name: "name", label: "Product", description: "", required: true, defaultValue: "", choices: [] }];
function workbench() {
  return {
    read: async () => structuredClone(view),
    item: async (id: string): Promise<WindowsWorkItemView> => { const found = view.items.find(i => i.id === id); if (!found) throw Error("missing"); return { item: structuredClone(found), project: view.projects[0], runs: [] }; },
    create: async (command: any) => {
      if (receipts.has(command.requestId)) return structuredClone(receipts.get(command.requestId)!);
      if (command.expectedRevision !== view.revision) throw Error("revision conflict");
      const result = { ...command.item, id: randomUUID(), revision: 1, runs: [], reviews: [], decisions: [], createdAt: 2, updatedAt: 2 };
      view.items.push(result); view.revision++; receipts.set(command.requestId, result); return structuredClone(result);
    },
    lookupCreation: async (command: any) => receipts.get(command.requestId),
  };
}
const service = (extra: Partial<ConstructorParameters<typeof WindowsPlaybooks>[0]> = {}) => new WindowsPlaybooks({ root, workbench: workbench(), ...extra });
async function save(s: WindowsPlaybooks) { return s.save({ revision: 0, requestId: randomUUID(), source: { itemId: item.id, expectedRevision: item.revision }, name: "Delivery playbook", description: "Produce and review", parameters }); }
it("saves immutable versions with source provenance, while excluding project paths, selected context and due dates", async () => {
  const s = service(), first = await save(s), definition = first.view.items[0].versions[0].definition;
  expect(definition).not.toHaveProperty("projectId"); expect(definition).not.toHaveProperty("contextPackIds"); expect(definition).not.toHaveProperty("dueAt");
  item.brief = "Changed {{name}}";
  const second = await s.save({ revision: 1, requestId: randomUUID(), id: first.id, source: { itemId: item.id, expectedRevision: item.revision }, name: "Delivery v2", description: "New", parameters });
  expect(second.view.items[0].versions).toHaveLength(2); expect(second.view.items[0].versions[0].definition.brief).toBe("Build {{name}}");
  expect((await service().list()).items[0].versions[1].definition.brief).toBe("Changed {{name}}");
});
it("materializes a reviewed definition into a durable draft with fresh stable graph IDs, and never starts execution", async () => {
  const s = service(), saved = await save(s), preview = await s.preview({ id: saved.id, version: 1, projectId, values: { name: "Widget" } });
  expect(view.items).toHaveLength(1); expect(preview.item.title).toBe("Ship Widget"); expect(preview.item.contextPackIds).toEqual([]);
  expect(preview.item.steps[1].dependsOn).toEqual([preview.item.steps[0].id]); expect(preview.item.steps[0].id).not.toBe(item.steps[0].id);
  const result = await s.instantiate({ previewId: preview.id }); expect(result.item.runs).toEqual([]); expect(view.items).toHaveLength(2);
  const resumed = await service().retry(preview.id); expect(resumed.item.id).toBe(result.item.id); expect(view.items).toHaveLength(2);
});
it("uses authoritative receipts after a lost create response and does not create duplicate work", async () => {
  const adapter = workbench(), create = adapter.create;
  adapter.create = async command => { await create(command); throw Error("response lost"); };
  const s = service({ workbench: adapter }), saved = await save(s), preview = await s.preview({ id: saved.id, version: 1, projectId, values: { name: "Result" } });
  const result = await s.instantiate({ previewId: preview.id }); expect(result.item.title).toBe("Ship Result"); expect(view.items).toHaveLength(2);
});
it("reconciles an interrupted uncommitted intent against a new global revision before retrying", async () => {
  const adapter = workbench(), create = adapter.create; let fail = true;
  adapter.create = async command => { if (fail) throw Error("disk busy"); return create(command); };
  const s = service({ workbench: adapter }), saved = await save(s), preview = await s.preview({ id: saved.id, version: 1, projectId, values: { name: "Result" } });
  await expect(s.instantiate({ previewId: preview.id })).rejects.toThrow("disk busy");
  expect((await s.list()).intents[0].state).toBe("pending"); view.revision++; fail = false;
  expect((await s.retry(preview.id)).item.title).toBe("Ship Result"); expect(view.items).toHaveLength(2);
});
it("rejects stale project previews, undefined variables, invalid choices and path traversal introduced by parameters", async () => {
  const s = service(), saved = await save(s), preview = await s.preview({ id: saved.id, version: 1, projectId, values: { name: "Safe" } });
  view.projects[0].revision++;
  await expect(s.instantiate({ previewId: preview.id })).rejects.toThrow("项目配置已变化");
  await expect(s.preview({ id: saved.id, version: 1, projectId, values: { name: "../../outside" } })).rejects.toThrow();
  const definition = saved.view.items[0].versions[0].definition;
  expect(playbookTokens(definition)).toEqual(["name"]);
  expect(() => validatePlaybookParameters(definition, [])).toThrow("尚未定义");
  expect(() => materializePlaybook(definition, [{ ...parameters[0], choices: ["Allowed"] }], { name: "Other" }, randomUUID)).toThrow("可选值");
});
it("deduplicates save requests and rejects identity reuse with different content", async () => {
  const s = service(), command = { revision: 0, requestId: randomUUID(), source: { itemId: item.id, expectedRevision: item.revision }, name: "Recipe", description: "", parameters };
  const first = await s.save(command); expect((await s.save(command)).id).toBe(first.id);
  await expect(s.save({ ...command, name: "Different" })).rejects.toThrow("请求编号");
});
it("exports and imports a verified portable playbook without original work or project identity", async () => {
  const s = service(), saved = await save(s), document = await s.export({ id: saved.id, version: 1 });
  const raw = JSON.stringify(document); expect(raw).not.toContain(item.id); expect(raw).not.toContain(projectId); expect(raw).not.toContain("C:\\\\Demo");
  const preview = await s.previewImport(raw), result = await s.import({ revision: 1, previewId: preview.previewId });
  expect(result.id).not.toBe(saved.id); expect(result.view.items[1].versions[0]).not.toHaveProperty("source");
  document.name = "tampered"; await expect(s.previewImport(JSON.stringify(document))).rejects.toThrow("校验失败");
});
it("reconciles acknowledgements lost after both the admission intent and created link were durably saved", async () => {
  const s = service({ write: async (file, text) => { await atomicWrite(file, text); if (!file.endsWith(".previous")) throw Error("write acknowledgement lost"); } });
  const saved = await save(s), preview = await s.preview({ id: saved.id, version: 1, projectId, values: { name: "Durable" } });
  const result = await s.instantiate({ previewId: preview.id });
  expect(result.view.intents[0].state).toBe("created"); expect(view.items).toHaveLength(2);
  const requestId = result.view.intents[0].requestId;
  expect((await s.instantiate({ previewId: preview.id })).item.id).toBe(result.item.id);
  const reopened = await service().retry(preview.id);
  expect(reopened.item.id).toBe(result.item.id); expect(reopened.view.intents[0].requestId).toBe(requestId); expect(receipts.size).toBe(1);
});
it("blocks further writes when the primary result cannot be reconciled with the previous or desired state", async () => {
  let calls = 0;
  const s = service({ write: async (file, text) => { calls++; await atomicWrite(file, "{unrecognized"); throw Error("ambiguous storage result"); } });
  await expect(save(s)).rejects.toThrow("保存结果无法确认");
  await expect(save(s)).rejects.toThrow("保存结果无法确认");
  expect(calls).toBe(1); expect(await fs.readFile(path.join(root, "windows-playbooks.json"), "utf8")).toBe("{unrecognized");
});
