import { fields, counts, profileFromSnapshot } from "./profile-adapter.js";
export { profileFromSnapshot };
import { randomUUID } from "node:crypto";
import { parseProfileInput } from "../cli/profile-input.js";
import { normalizePublicGitHubProfile } from "../collector/normalize-public-profile.js";
import { repositoryIdentityKey } from "../shared/repository-identity.js";
import { validatePrivateRepositoryDisclosure } from "../scoring/private-disclosure.js";
import { repositoryObservationKeys, type CollectedGitHubProfile, type ProfileInput,
  type RepositoryInput, type RepositoryObservationKey } from "../shared/types.js";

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
  delivery?: import("../collector/delivery.js").DeliveryReport;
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
    ...(collected?.delivery ? { delivery: collected.delivery } : {}),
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

export function parseSnapshot(value: unknown): ObservationSnapshot {
  const snapshot = value as ObservationSnapshot;
  profileFromSnapshot(snapshot);
  return snapshot;
}

export function readAnalysisInput(value: unknown): ObservationSnapshot {
  return value && typeof value === "object" && "schemaVersion" in value
    ? parseSnapshot(value) : importLegacyProfile(value);
}
