import { validateDeliveryReport } from "./delivery-validation.js";
import { parseProfileInput } from "../cli/profile-input.js";
import { validatePrivateRepositoryDisclosure } from "../scoring/private-disclosure.js";
import { repositoryObservationKeys, type ProfileInput, type RepositoryObservationKey } from "../shared/types.js";
import type { Observation, ObservationSnapshot } from "./snapshot.js";

export const fields = {
  "readme": "hasReadme",
  "license": "hasLicense",
  "usageGuide": "hasUsageGuide",
  "ci": "hasCi",
  "tests": "hasTests",
  "changelog": "hasChangelog",
  "contributing": "hasContributing",
  "codeOfConduct": "hasCodeOfConduct",
  "securityPolicy": "hasSecurityPolicy",
  "releases": "hasReleases",
  "demoOrDocs": "hasDemoOrDocs",
  "packageArtifact": "hasPackageArtifact",
  "codebaseShape": "codebaseShape",
  "createdAt": "createdAt",
  "pushedAt": "pushedAt"
} as const;
export const counts = ["issueResponseCount", "pullRequestReviewCount", "externalContributorCount"] as const;

function readObservation(item: Observation<unknown>) {
  if (item?.state === "observed") {
    if (!["github", "legacy", "local"].includes(item.sourceId) || item.value == null ||
        !(item.observedAt === null && item.sourceId === "legacy" ||
          typeof item.observedAt === "string" && Number.isFinite(Date.parse(item.observedAt)))) {
      throw new Error("Invalid observation value or provenance");
    }
    return item.value;
  }
  if (!item || !["unavailable", "deferred"].includes(item.state) ||
      typeof item.reason !== "string" || !item.reason.trim() || "value" in item) {
    throw new Error("Invalid observation state");
  }
  return undefined;
}

// Reuse the validated scoring input internally. Missing values never count as negatives.
export function profileFromSnapshot(snapshot: ObservationSnapshot): ProfileInput {
  if (snapshot?.schemaVersion !== "buildmarks-snapshot/v1" ||
      typeof snapshot.snapshotId !== "string" || !/^[a-zA-Z0-9_-]{1,128}$/.test(snapshot.snapshotId) ||
      !Array.isArray(snapshot.repositories) ||
      !(snapshot.collectedAt === null || typeof snapshot.collectedAt === "string" && Number.isFinite(Date.parse(snapshot.collectedAt)))) {
    throw new Error("Invalid Buildmarks snapshot");
  }
  const ids = new Set<string>();
  let deferred = false;
  const repositories = snapshot.repositories.map(repository => {
    const { observations, id, ...metadata } = repository;
    if (!observations || typeof observations !== "object") throw new Error("Missing repository observations");
    const privateLocal = metadata.visibility === "private";
    if (typeof id !== "string" || ids.has(id) || !(privateLocal
        ? /^private:[a-f0-9-]{36}$/.test(id) && metadata.owner === "Private owner"
        : /^(github:[1-9]\d*|local:.+)$/.test(id))) throw new Error("Invalid or duplicate repository ID");
    ids.add(id);
    const unavailableObservations: RepositoryObservationKey[] = [];
    const record: Record<string, unknown> = { ...metadata, unavailableObservations };
    for (const key of repositoryObservationKeys) {
      const value = readObservation(observations[key]);
      if (value === undefined) unavailableObservations.push(key);
      const date = key === "createdAt" || key === "pushedAt";
      if (date && value !== undefined && (typeof value !== "string" || !Number.isFinite(Date.parse(value)))) {
        throw new Error("Invalid observed repository date");
      }
      record[fields[key]] = value ?? (date ? null : key === "codebaseShape" ? undefined : false);
    }
    const tags = readObservation(observations.tags);
    if (tags !== undefined && typeof tags !== "boolean") throw new Error("Invalid tag observation");
    for (const key of counts) {
      const value = readObservation(observations[key]);
      if (value === undefined) deferred = true;
      record[key] = value ?? 0;
    }
    return record;
  });
  if (snapshot.delivery !== undefined) validateDeliveryReport(snapshot.delivery, snapshot);
  const input = parseProfileInput({ ...snapshot, repositories, generatedAt: snapshot.collectedAt ?? undefined,
    activityAggregatesDeferred: deferred });
  if (input.repositories.length !== repositories.length) throw new Error("Duplicate repository identity");
  validatePrivateRepositoryDisclosure(input);
  return input;
}
