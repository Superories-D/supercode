import { expect, it } from "vitest";
import { verifyCockpitAccount } from "../src/core/cockpit-codex";
import { cockpitAntigravityModels } from "../src/core/cockpit-antigravity";
import { eligible } from "../src/core/quota";
import { parseFastCommand } from "../src/renderer/chat-speed";
import type { Account } from "../src/shared/types";

it("pins the active Codex user and workspace across native profile reads", () => {
  const user = {owner:"owner", email:"a@example.test"};
  const read = {account:{type:"chatgpt", email:user.email}, workspaceRouting:{chatgptAccountId:"ws"}};
  expect(() => verifyCockpitAccount(user, user, read, "ws")).not.toThrow();
  expect(() => verifyCockpitAccount(user, {...user, owner:"other"}, read, "ws")).toThrow();
  expect(() => verifyCockpitAccount(user, user, read, "different")).toThrow();
  expect(() => verifyCockpitAccount(user, user, {account:{type:"apiKey"}})).toThrow();
});

it("selects a Cockpit Antigravity model from ACP without inventing quota", () => {
  const models = cockpitAntigravityModels({models:{currentModelId:"model-a",availableModels:[{modelId:"model-a",name:"A"}]}});
  const now = Date.now();
  const account = {enabled:true,provider:"gemini",status:"ready",gemini:{authSource:"cockpit",models},
    modelAccess:{complete:true,ids:models.map(m=>m.id),observedAt:now},quotas:{}} as Account;
  expect(eligible(account,"gemini:model-a",now,"model-a")).toBe(true);
  expect(eligible(account,"gemini:model-b",now,"model-b")).toBe(false);
  expect(account.quotas).toEqual({});
});

it("treats a bare /fast as enable and rejects unknown arguments", () => {
  expect(["","on","off","auto","typo"].map(parseFastCommand)).toEqual(["fast","fast","default","auto",undefined]);
});
