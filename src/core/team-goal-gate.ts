import type { Job } from "../shared/types";
import { goalBudgetState } from "../shared/goal";
import { findLatestGoalSnapshot } from "./provider-handoff";

/** Goal controls remain independent from project/team budgets and provider selection. */
export function goalDispatchHeld(job: Job): boolean {
  const goal = job.goalCleared ? job.goal : findLatestGoalSnapshot(job);
  if (!goal || job.review) return false;
  if (goalBudgetState(goal) !== "available") return true;
  return !job.pendingMessage && (job.goalStartRequested === true || !!job.providerHandoff) && ["paused", "blocked", "budgetLimited"].includes(goal.status);
}
