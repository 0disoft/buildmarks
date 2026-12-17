import { methodologyCriteria } from "../scoring/methodology-v2.js";
import { repositoryOverallWeights } from "../scoring/score-repo.js";
import { signalDimensions, scoringMethodologyVersion, type SignalDimension } from "../shared/types.js";

export interface EvaluationPolicy {
  schemaVersion: "buildmarks-policy/v1";
  id: string;
  version: string;
  dimensions: readonly { id: string; weight: number }[];
  criteria: readonly string[];
}

const builtIn = {
  schemaVersion: "buildmarks-policy/v1",
  id: "buildmarks",
  version: scoringMethodologyVersion,
  dimensions: signalDimensions.map(id => ({ id, weight: repositoryOverallWeights[id] })),
  criteria: methodologyCriteria.map(item => item.id)
} satisfies EvaluationPolicy;

export const defaultPolicy: EvaluationPolicy = Object.freeze({
  ...builtIn,
  dimensions: Object.freeze(builtIn.dimensions.map(item => Object.freeze({ ...item }))),
  criteria: Object.freeze([...builtIn.criteria])
});

export function compilePolicy(policy: EvaluationPolicy) {
  if (policy?.schemaVersion !== builtIn.schemaVersion ||
      typeof policy.id !== "string" || !/^[a-z][a-z0-9.-]*$/.test(policy.id) ||
      typeof policy.version !== "string" || !/^\d+\.\d+\.\d+$/.test(policy.version) ||
      !Array.isArray(policy.dimensions) || policy.dimensions.length !== signalDimensions.length ||
      !Array.isArray(policy.criteria) || !policy.criteria.length) throw new Error("Invalid evaluation policy");
  const weights = {} as Record<SignalDimension, number>;
  for (const id of signalDimensions) {
    const weight = policy.dimensions.find(item => item.id === id)?.weight;
    if (!Number.isFinite(weight) || weight <= 0 || weight > 1) throw new Error("Invalid dimension weights");
    weights[id] = weight;
  }
  const criteria = new Set(policy.criteria);
  const known = new Set<string>(builtIn.criteria);
  if (criteria.size !== policy.criteria.length || policy.criteria.some(id => !known.has(id))) {
    throw new Error("Invalid policy criteria");
  }
  if (policy.id === builtIn.id && (policy.version !== builtIn.version ||
      criteria.size !== known.size || builtIn.dimensions.some(item => weights[item.id] !== item.weight))) {
    throw new Error("Modified policies require a distinct ID");
  }
  return { weights, criteria };
}
