import { z } from "zod";
import { windowsWorkItemContentSchema } from "./windows-workbench";

const id = z.string().uuid(), revision = z.number().int().nonnegative(), time = z.number().finite().nonnegative();
export const playbookParameterSchema = z.object({
  name: z.string().regex(/^[a-z][a-z0-9_]{0,39}$/), label: z.string().trim().min(1).max(120),
  description: z.string().max(1000).default(""), required: z.boolean().default(true),
  defaultValue: z.string().max(4000).default(""), choices: z.array(z.string().max(4000)).max(30).default([]),
}).strict();
export type PlaybookParameter = z.infer<typeof playbookParameterSchema>;
export const playbookSaveInputSchema = z.object({ revision, requestId: id, id: id.optional(), source: z.object({ itemId: id, runId: id.optional(), expectedRevision: revision }).strict(),
  name: z.string().trim().min(1).max(160), description: z.string().max(8000), parameters: z.array(playbookParameterSchema).max(20) }).strict();
export type PlaybookSaveInput = z.infer<typeof playbookSaveInputSchema>;
export const playbookDefinitionSchema = windowsWorkItemContentSchema.omit({ projectId: true, contextPackIds: true });
export type PlaybookDefinition = z.infer<typeof playbookDefinitionSchema>;
export const playbookVersionSchema = z.object({
  version: z.number().int().positive(), createdAt: time, name: z.string().trim().min(1).max(160), description: z.string().max(8000),
  definition: playbookDefinitionSchema, parameters: z.array(playbookParameterSchema).max(20),
  source: z.object({ itemId: id, itemRevision: revision, runId: id.optional() }).strict().optional(),
  fingerprint: z.string().regex(/^[a-f0-9]{64}$/),
}).strict();
export type PlaybookVersion = z.infer<typeof playbookVersionSchema>;
export const playbookSchema = z.object({ id, createdAt: time, updatedAt: time, archivedAt: time.optional(), versions: z.array(playbookVersionSchema).min(1).max(30) }).strict();
export type Playbook = z.infer<typeof playbookSchema>;
export const playbookReceiptSchema = z.object({ requestId: id, fingerprint: z.string(), id, version: z.number().int().positive() }).strict();
export const playbookIntentSchema = z.object({
  id, requestId: id, playbookId: id, version: z.number().int().positive(), projectId: id,
  item: windowsWorkItemContentSchema, expectedRevision: revision, createdAt: time,
  state: z.enum(["pending", "created"]), itemId: id.optional(), issue: z.string().max(2000).optional(),
}).strict();
export type PlaybookIntent = z.infer<typeof playbookIntentSchema>;
export const playbookStateSchema = z.object({ version: z.literal(1), revision, items: z.array(playbookSchema).max(100),
  receipts: z.array(playbookReceiptSchema).max(3000), intents: z.array(playbookIntentSchema).max(500),
}).strict();
export type PlaybookState = z.infer<typeof playbookStateSchema>;
export interface PlaybookPreview {
  id: string; playbookId: string; version: number; fingerprint: string; projectId: string; projectRevision: number;
  createdAt: number; expiresAt: number; item: z.infer<typeof windowsWorkItemContentSchema>;
}
export const playbookCapsuleSchema = z.object({ format: z.literal("codex-relay-playbook"), version: z.literal(1), name: z.string().trim().min(1).max(160),
  description: z.string().max(8000), definition: playbookDefinitionSchema, parameters: z.array(playbookParameterSchema).max(20), sha256: z.string().regex(/^[a-f0-9]{64}$/),
}).strict();

/** Substitution is limited to authored text and check values. IDs, permissions,
 * project paths and references are generated or selected independently. */
export function playbookTextFields(definition: PlaybookDefinition): string[] {
  const criterion = (value: PlaybookDefinition["criteria"][number]) => [value.text, ...(value.kind === "delivery" ? [value.deliveryCheck.label, value.deliveryCheck.path,
    ...(value.deliveryCheck.kind === "contains" ? [value.deliveryCheck.text] : value.deliveryCheck.kind === "json" && typeof value.deliveryCheck.equals === "string" ? [value.deliveryCheck.equals] : [])] : [])];
  return [definition.title, definition.brief, ...definition.scope, ...definition.exclusions, ...definition.criteria.flatMap(criterion),
    ...definition.steps.flatMap(step => [step.title, step.prompt, ...step.criteria.flatMap(criterion)])];
}
export function playbookTokens(definition: PlaybookDefinition) {
  return [...new Set(playbookTextFields(definition).flatMap(text => [...text.matchAll(/\{\{([a-z][a-z0-9_]*)\}\}/g)].map(match => match[1])))].sort();
}
export function validatePlaybookParameters(definition: PlaybookDefinition, parameters: PlaybookParameter[]) {
  if (new Set(parameters.map(p => p.name)).size !== parameters.length) throw Error("参数名称不能重复");
  const tokens = playbookTokens(definition), names = new Set(parameters.map(p => p.name));
  if (tokens.some(token => !names.has(token))) throw Error("工作规程包含尚未定义的参数，请补充参数说明。");
  if (parameters.some(parameter => !tokens.includes(parameter.name))) throw Error("参数没有用于工作内容，请移除未使用的参数。");
  if (parameters.some(parameter => parameter.choices.length && parameter.defaultValue && !parameter.choices.includes(parameter.defaultValue))) throw Error("参数默认值必须属于可选值列表");
}
export function materializePlaybook(definition: PlaybookDefinition, parameters: PlaybookParameter[], values: Record<string, string>, uuid: () => string) {
  validatePlaybookParameters(definition, parameters);
  if (Object.keys(values).some(name => !parameters.some(p => p.name === name))) throw Error("输入包含未知参数");
  const resolved = Object.fromEntries(parameters.map(parameter => {
    const value = values[parameter.name] ?? parameter.defaultValue;
    if (typeof value !== "string" || value.length > 4000 || parameter.required && !value.trim() || parameter.choices.length && !parameter.choices.includes(value))
      throw Error("请填写所有必需参数，并使用允许的可选值。");
    return [parameter.name, value];
  }));
  const substitute = (text: string) => text.replace(/\{\{([a-z][a-z0-9_]*)\}\}/g, (_, name: string) => resolved[name]);
  const identities = new Map<string, string>();
  const remap = (old: string) => { if (!identities.has(old)) identities.set(old, uuid()); return identities.get(old)!; };
  const criterion = (value: PlaybookDefinition["criteria"][number]): PlaybookDefinition["criteria"][number] => {
    if (value.kind === "manual") return { ...value, id: remap(value.id), text: substitute(value.text) };
    const check = value.deliveryCheck;
    return { ...value, id: remap(value.id), text: substitute(value.text), deliveryCheck: { ...check, path: substitute(check.path), label: substitute(check.label),
      ...(check.kind === "contains" ? { text: substitute(check.text) } : check.kind === "json" && typeof check.equals === "string" ? { equals: substitute(check.equals) } : {}) } };
  };
  return playbookDefinitionSchema.parse({ ...definition, title: substitute(definition.title), brief: substitute(definition.brief),
    scope: definition.scope.map(substitute), exclusions: definition.exclusions.map(substitute), criteria: definition.criteria.map(criterion),
    steps: definition.steps.map(step => ({ ...step, id: remap(step.id), title: substitute(step.title), prompt: substitute(step.prompt), dependsOn: step.dependsOn.map(remap), criteria: step.criteria.map(criterion) })) });
}
