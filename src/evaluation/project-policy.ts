import { measured } from "./measurement.js";
import { aggregateScoreAssessments, assessCriterion, summarizeCriteria } from "../scoring/assessment.js";
import { methodologyCriteria } from "../scoring/methodology-v2.js";
import { repositoryKinds, type CriterionAssessment, type RepositoryInput, type RepositoryKind, type ScoreAssessment } from "../shared/types.js";
import { digest } from "./digest.js";
import type { RepositoryEvaluation } from "./report.js";

export interface ProjectDimension {
  id: string;
  label: string;
  weight: number;
  criteria: readonly string[];
}

export interface ProjectPolicy {
  id: string;
  version: string;
  dimensions: readonly ProjectDimension[];
}

export interface ProjectPolicySet {
  schemaVersion: "buildmarks-project-policies/v1";
  ignoreMissingRepositories?: boolean;
  policies?: readonly ProjectPolicy[];
  byKind?: Partial<Record<RepositoryKind, string>>;
  byRepository?: Record<string, string>;
}

export interface ProjectAssessment {
  policyId: string;
  version: string;
  policyHash: string;
  origin: "official" | "custom";
  selectedBy: "repository" | "kind" | "default";
  assessment: ScoreAssessment;
  dimensions: (ProjectDimension & ScoreAssessment & { presenceOnlyCapApplied: boolean })[];
}

function area(id: string, label: string, weight: number, ...criteria: string[]): ProjectDimension {
  return Object.freeze({ id, label, weight, criteria: Object.freeze(criteria) });
}

function preset(id: string, ...dimensions: ProjectDimension[]): ProjectPolicy {
  return Object.freeze({ id, version: "1.0.0", dimensions: Object.freeze(dimensions) });
}

const examples = area("examples", "Examples", 0.25, "usability.docs", "usability.examples", "usability.docs-examples");
const setup = area("setup", "Getting started", 0.35, "completeness.readme", "completeness.usage", "completeness.readme-usage");
const testing = area("testing", "Test automation", 0.35, "maintainability.tests", "maintainability.ci",
  "maintainability.tests-ci", "maintainability.tests-files");
const support = area("support", "Maintenance guidance", 0.3, "stewardship.security",
  "stewardship.contributing", "stewardship.ownership");
const delivery = area("delivery", "Distribution", 0.4, "shipping.release", "shipping.package",
  "shipping.release-package", "shipping.release-notes");

export const officialProjectPolicies = Object.freeze([
  preset("library", testing, examples, delivery),
  preset("cli", setup, delivery, area("installation", "Installation examples", 0.25,
    "usability.examples", "usability.install-examples")),
  preset("web-application", setup, testing, support),
  preset("documentation", setup, examples, area("guidance", "Reader guidance", 0.4,
    "usability.docs-usage", "stewardship.license", "stewardship.community")),
  preset("developer-tool", setup, testing, area("maintenance", "Updates and support", 0.3,
    "maintainability.changelog", "maintainability.release-notes", "stewardship.security", "stewardship.ownership")),
  preset("general", setup, examples, area("continuity", "Project continuity", 0.4,
    "consistency.changelog", "consistency.history", "consistency.recent", "consistency.sustained"))
]);

export const defaultProjectPolicies: ProjectPolicySet = Object.freeze({ schemaVersion: "buildmarks-project-policies/v1" });
const defaults: Record<RepositoryKind, string> = {
  library: "library", application: "web-application", cli: "cli", documentation: "documentation",
  experiment: "general", general: "general", monorepo: "general"
};
const checks = new Map<string, string>(methodologyCriteria.map(item => [item.id, item.check]));
const identifier = /^[a-z][a-z0-9-]{0,63}$/;

function validateFields(value: unknown, allowed?: readonly string[]) {
  if (!value || typeof value !== "object" || Array.isArray(value) ||
      ![Object.prototype, null].includes(Object.getPrototypeOf(value)) ||
      (allowed && Object.keys(value).some(key => !allowed.includes(key)))) throw new Error("Invalid project policy fields");
}

function validatePolicy(policy: ProjectPolicy) {
  validateFields(policy, ["id", "version", "dimensions"]);
  if (typeof policy.id !== "string" || !identifier.test(policy.id) || typeof policy.version !== "string" ||
      !/^\d+\.\d+\.\d+$/.test(policy.version) || !Array.isArray(policy.dimensions) ||
      !policy.dimensions.length || policy.dimensions.length > 16) throw new Error("Invalid project policy");
  const ids = new Set<string>();
  const used = new Set<string>();
  for (const dimension of policy.dimensions) {
    validateFields(dimension, ["id", "label", "weight", "criteria"]);
    if (typeof dimension.id !== "string" || !identifier.test(dimension.id) || ids.has(dimension.id) ||
        typeof dimension.label !== "string" || !dimension.label.trim() || dimension.label.length > 80 ||
        !Number.isFinite(dimension.weight) || dimension.weight <= 0 || dimension.weight > 1 ||
        !Array.isArray(dimension.criteria) || !dimension.criteria.length) throw new Error("Invalid project dimension");
    ids.add(dimension.id);
    for (const id of dimension.criteria) {
      const check = checks.get(id);
      if (!check || used.has(check)) throw new Error("Unknown or repeated project check");
      used.add(check);
    }
  }
}

export function compileProjectPolicies(set: ProjectPolicySet, repositoryIds: ReadonlySet<string>) {
  validateFields(set, ["schemaVersion", "policies", "byKind", "byRepository", "ignoreMissingRepositories"]);
  if (set.ignoreMissingRepositories !== undefined && typeof set.ignoreMissingRepositories !== "boolean") throw new Error("Invalid repository matching option");
  if (set.schemaVersion !== defaultProjectPolicies.schemaVersion ||
      (set.policies !== undefined && (!Array.isArray(set.policies) || set.policies.length > 32))) {
    throw new Error("Invalid project policy set");
  }
  const policies = new Map(officialProjectPolicies.map(policy => [policy.id, policy]));
  for (const policy of set.policies ?? []) {
    validatePolicy(policy);
    if (policies.has(policy.id)) throw new Error("Duplicate or reserved project policy ID");
    policies.set(policy.id, policy);
  }
  if (set.byKind !== undefined) validateFields(set.byKind, repositoryKinds);
  if (set.byRepository !== undefined) validateFields(set.byRepository);
  for (const id of Object.keys(set.byRepository ?? {})) {
    if (!set.ignoreMissingRepositories && !repositoryIds.has(id)) throw new Error("Unknown project repository ID");
  }
  const kinds = new Map(Object.entries(set.byKind ?? {}));
  const repositories = new Map(Object.entries(set.byRepository ?? {}));
  for (const id of [...kinds.values(), ...repositories.values()]) {
    if (!policies.has(id)) throw new Error("Unknown project policy assignment");
  }
  const hashes = new Map([...policies].map(([id, policy]) => [id, digest(policy)]));
  return (repo: RepositoryEvaluation, input: RepositoryInput, now: Date, extra?: CriterionAssessment[]): ProjectAssessment => {
    const kind = repo.repositoryKind.kind;
    const id = repositories.get(repo.id) ?? kinds.get(kind) ?? defaults[kind];
    const policy = policies.get(id)!;
    const criteria = new Map(Object.values(repo.dimensions).flatMap(d => d.criteria).map(item => [item.criterionId, item]));
    const unavailable = new Set(input.unavailableObservations ?? []);
    const dimensions = policy.dimensions.map(dimension => {
      const selected = dimension.criteria.map(key => {
        const item = criteria.get(key);
        if (item) return item;
        const definition = methodologyCriteria.find(rule => rule.id === key)!;
        const check = assessCriterion(input, repo.repositoryKind, now, repo.name, definition, unavailable);
        criteria.set(key, check);
        extra?.push(check);
        return check;
      });
      return { ...dimension, criteria: [...dimension.criteria], ...summarizeCriteria(selected) };
    });
    return {
      policyId: id, version: policy.version, policyHash: hashes.get(id)!,
      origin: officialProjectPolicies.includes(policy) ? "official" : "custom",
      selectedBy: repositories.has(repo.id) ? "repository" : kinds.has(kind) ? "kind" : "default",
      assessment: measured(aggregateScoreAssessments(dimensions, dimensions.map(d => d.weight)),
        dimensions.map(area => ({ id: area.id, weight: area.weight, assessment: area }))),
      dimensions
    };
  };
}

export function projectChange(before: RepositoryEvaluation, after: RepositoryEvaluation) {
  const left = before.project;
  const right = after.project;
  if (!left && !right) return undefined;
  const describe = (value: ProjectAssessment | undefined) => value ? {
    id: value.policyId, version: value.version, hash: value.policyHash, score: value.assessment.score
  } : null;
  const beforeKind = before.repositoryKind.kind;
  const afterKind = after.repositoryKind.kind;
  const comparable = !!left && !!right && left.policyHash === right.policyHash && beforeKind === afterKind;
  const previous = left?.dimensions ?? [];
  const current = right?.dimensions ?? [];
  const dimensions = [...new Set([...previous, ...current].map(area => area.id))].map(id => {
    const a = previous.find(area => area.id === id);
    const b = current.find(area => area.id === id);
    const start = a?.score ?? null;
    const end = b?.score ?? null;
    const sameCoverage = a?.coverage.observed === b?.coverage.observed && a?.coverage.expected === b?.coverage.expected;
    return { id, label: (b ?? a)!.label, before: start, after: end,
      delta: comparable && sameCoverage && start !== null && end !== null ? end - start : null,
      added: b?.criteria.filter(key => !a?.criteria.includes(key)) ?? [],
      removed: a?.criteria.filter(key => !b?.criteria.includes(key)) ?? [] };
  });
  return { before: describe(left), after: describe(right), beforeKind, afterKind, comparable, dimensions };
}
