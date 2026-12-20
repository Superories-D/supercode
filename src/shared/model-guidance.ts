// Curated task-fit guidance, not a benchmark ranking or an access guarantee.
// Sources and evaluation caveats: docs/MODEL-RESEARCH-20261113.md (2026-11-13).
const strengths: Record<string, string> = {
  "gemini-4-argon": "Deep investigation, complex engineering, long-context synthesis and independent architecture review.",
  "gemini-4-hydrogen": "Fast, disciplined execution; scoped repository fixes, test work and parallel subagent tasks.",
  "gemini-3.8-flash": "Efficient everyday coding, document processing and well-defined high-volume tasks.",
  "claude-sonnet-5-5": "Strong everyday coding, bug fixes, scoped implementation and polished technical writing.",
  "claude-opus-5-5": "Complex open-ended engineering, sustained judgment and independent review of difficult changes.",
  "gpt-oss-120b": "Open-weight reasoning and tool use; scoped coding and mathematical tasks. Do not assume frontier-model parity.",
  "gpt-6.1-sol": "Balanced complex coding and tool-driven work; a cost-conscious option for demanding implementation.",
};

export function modelDescription(model: string, description = ""): string {
  const family = model.replace(/-(low|medium|high|xhigh|max)$/, "");
  const guidance = strengths[family];
  if (!guidance || description.includes(guidance)) return description;
  const original = description === "Reported by Antigravity model access service" ? "" : description.trim();
  return [original, `Task fit: ${guidance}`].filter(Boolean).join(" ");
}

export function withModelGuidance<T extends {model: string; description?: string}>(model: T) {
  return {...model, description: modelDescription(model.model, model.description)};
}
