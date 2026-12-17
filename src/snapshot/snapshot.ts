import { randomUUID } from "node:crypto";
import { parseProfileInput } from "../cli/profile-input.js";
import { normalizePublicGitHubProfile } from "../collector/normalize-public-profile.js";
import { repositoryIdentityKey } from "../shared/repository-identity.js";
import { validatePrivateRepositoryDisclosure } from "../scoring/private-disclosure.js";
import { repositoryObservationKeys, type CollectedGitHubProfile, type ProfileInput,
  type RepositoryInput, type RepositoryObservationKey } from "../shared/types.js";

const fields = {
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
const counts = ["issueResponseCount", "pullRequestReviewCount", "externalContributorCount"] as const;
type Count = typeof counts[number];
type Field = typeof fields[RepositoryObservationKey];
type Source = "github" | "legacy" | "local";

export type Observation<T> =
  | { state: "observed"; value: T; sourceId: Source; observedAt: string | null }
  | { state: "unavailable" | "deferred"; reason: string };

type Observations = {
  [K in RepositoryObservationKey]: Observation<NonNullable<RepositoryInput[typeof fields[K]]>>
} & Record<Count, Observation<number>> & { tags: Observation<boolean> };

export interface RepositorySnapshot extends Omit<RepositoryInput, Field | Count | "unavailableObservations"> {
  id: string;
  observations: Observations;
}

export interface ObservationSnapshot extends Omit<ProfileInput, "repositories" | "generatedAt" | "activityAggregatesDeferred" | "repositoryCollectionFailures"> {
  schemaVersion: "buildmarks-snapshot/v1";
  snapshotId: string;
  collectedAt: string | null;
  repositories: RepositorySnapshot[];
}

function unavailable(reason: string): Observation<never> {
  return { state: "unavailable", reason };
}

export function snapshotFromCollected(collected: CollectedGitHubProfile): ObservationSnapshot {
  return buildSnapshot(normalizePublicGitHubProfile(collected), collected);
}

export function importLegacyProfile(value: unknown): ObservationSnapshot {
  return buildSnapshot(parseProfileInput(value));
}

function buildSnapshot(input: ProfileInput, collected?: CollectedGitHubProfile): ObservationSnapshot {
  validatePrivateRepositoryDisclosure(input);
  const { repositories, generatedAt, activityAggregatesDeferred, repositoryCollectionFailures, ...header } = input;
  const sourceId = collected ? "github" : "legacy";
  const observedAt = generatedAt ? new Date(generatedAt).toISOString() : null;
  function observe(value: unknown) {
    if (value == null) return unavailable("Not recorded");
    return { state: "observed", value, sourceId, observedAt };
  }
  const snapshot: ObservationSnapshot = {
    ...header,
    schemaVersion: "buildmarks-snapshot/v1",
    snapshotId: randomUUID(),
    collectedAt: observedAt,
    repositories: repositories.map((repository, index) => {
      const raw = collected?.repositories[index];
      const privateLocal = repository.visibility === "private";
      if (collected && !privateLocal && !raw?.githubId) throw new Error("Missing public GitHub repository ID");
      const id = privateLocal ? "private:" + randomUUID()
        : raw?.githubId ? "github:" + raw.githubId
        : "local:" + repositoryIdentityKey(repository.owner, repository.name);
      const { unavailableObservations, ...metadata } = repository;
      const observations: Record<string, unknown> = {};
      for (const key of repositoryObservationKeys) {
        const field = fields[key];
        const value = repository[field];
        delete metadata[field];
        if (unavailableObservations?.includes(key)) observations[key] = unavailable("Not collected");
        else if ((key === "createdAt" || key === "pushedAt") &&
            typeof value === "string" && !Number.isFinite(Date.parse(value))) {
          observations[key] = unavailable("Invalid source date");
        } else if (key === "releases") {
          observations[key] = raw ? observe(raw.releases)
            : value ? unavailable("Release or tag only; recollect to distinguish") : observe(false);
        } else observations[key] = observe(value);
      }
      observations.tags = raw ? observe(raw.tags) : unavailable("Tags not recorded separately");
      for (const key of counts) {
        observations[key] = activityAggregatesDeferred
          ? { state: "deferred", reason: "Activity collection deferred" } : observe(repository[key]);
        delete metadata[key];
      }
      if (privateLocal) metadata.owner = "Private owner";
      return { ...metadata, id, observations: observations as Observations };
    })
  };
  profileFromSnapshot(snapshot);
  return snapshot;
}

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
  const input = parseProfileInput({ ...snapshot, repositories, generatedAt: snapshot.collectedAt ?? undefined,
    activityAggregatesDeferred: deferred });
  if (input.repositories.length !== repositories.length) throw new Error("Duplicate repository identity");
  validatePrivateRepositoryDisclosure(input);
  return input;
}

export function parseSnapshot(value: unknown): ObservationSnapshot {
  const snapshot = value as ObservationSnapshot;
  profileFromSnapshot(snapshot);
  return snapshot;
}

export function readAnalysisInput(value: unknown): ObservationSnapshot {
  return value && typeof value === "object" && "schemaVersion" in value
    ? parseSnapshot(value) : importLegacyProfile(value);
}
