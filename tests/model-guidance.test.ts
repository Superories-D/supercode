import {expect, it} from "vitest";
import {modelDescription, withModelGuidance} from "../src/shared/model-guidance";
import {antigravityModels} from "../src/core/antigravity-models";

it("matches exact known model families across effort variants without inventing future capabilities", () => {
  expect(modelDescription("gemini-4-hydrogen-xhigh")).toContain("parallel subagent");
  expect(modelDescription("claude-opus-5-5-high")).toContain("independent review");
  expect(modelDescription("gemini-4-hydrogen-future", "Server description")).toBe("Server description");
  expect(modelDescription("unknown-model")).toBe("");
});

it("keeps service descriptions and quotas without duplicating guidance or mutating cached input", () => {
  const source = {model:"claude-sonnet-5-5-high", description:"Account-specific detail.", remainingFraction:0, resetsAt:123};
  const decorated = withModelGuidance(source);
  expect(decorated.description).toContain("Account-specific detail.");
  expect(decorated.description).toContain("bug fixes");
  expect(withModelGuidance(decorated)).toEqual(decorated);
  expect(source.description).toBe("Account-specific detail.");
  expect(decorated).toMatchObject({remainingFraction:0, resetsAt:123});
});

it("fills the Antigravity default description but preserves actual server text and exact model IDs", () => {
  const models = antigravityModels({models:{
    "gemini-4-argon-high":{},
    "gemini-4-hydrogen-medium":{description:"Custom server guidance"},
    "future-model":{},
  }});
  expect(models[0]).toMatchObject({model:"gemini-4-argon-high", availability:"unknown"});
  expect(models[0].description).toContain("Deep investigation");
  expect(models[1].description).toBe("Custom server guidance");
  expect(models[2].description).toBe("Reported by Antigravity model access service");
});
