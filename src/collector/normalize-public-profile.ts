import type {
  CodebaseShapeSignals,
  CollectedGitHubProfile,
  ProfileInput,
  RepositoryInput
} from "../shared/types.js";
import { normalizeProfileRepositories } from "../shared/repository-identity.js";

export function normalizePublicGitHubProfile(profile: CollectedGitHubProfile): ProfileInput {
  return normalizeProfileRepositories({
    username: profile.username,
    ...(profile.totalOwnedRepositoryCount === undefined ? {} : { totalOwnedRepositoryCount: profile.totalOwnedRepositoryCount }),
    ...(profile.collectedAt === undefined ? {} : { generatedAt: profile.collectedAt }),
    ...(profile.activityWindowDays === undefined ? {} : { activityWindowDays: profile.activityWindowDays }),
    ...(profile.activityAggregatesDeferred === undefined
      ? {}
      : { activityAggregatesDeferred: profile.activityAggregatesDeferred }),
    ...(profile.repositoryCollectionFailureCount === undefined
      ? {}
      : { repositoryCollectionFailureCount: profile.repositoryCollectionFailureCount }),
    ...(profile.repositoryCollectionAttemptCount === undefined
      ? {}
      : { repositoryCollectionAttemptCount: profile.repositoryCollectionAttemptCount }),
    ...(profile.repositoryCollectionSkippedCount === undefined
      ? {}
      : { repositoryCollectionSkippedCount: profile.repositoryCollectionSkippedCount }),
    ...(profile.repositoryCollectionFailures === undefined
      ? {}
      : { repositoryCollectionFailures: profile.repositoryCollectionFailures.map((failure) => ({ ...failure })) }),
    ...(profile.signalVisibility ? { signalVisibility: { ...profile.signalVisibility } } : {}),
    repositories: profile.repositories.map(normalizePublicGitHubRepository)
  });
}

function normalizePublicGitHubRepository(repository: CollectedGitHubProfile["repositories"][number]): RepositoryInput {
  return {
    owner: repository.owner,
    name: repository.name,
    ...(repository.url === undefined ? {} : { url: repository.url }),
    ...(repository.visibility ? { visibility: repository.visibility } : {}),
    ...(repository.redactedName === undefined ? {} : { redactedName: repository.redactedName }),
    ...(repository.repositoryKind === undefined ? {} : { repositoryKind: repository.repositoryKind }),
    ...(repository.repositoryKindSource === undefined
      ? {}
      : { repositoryKindSource: repository.repositoryKindSource }),
    ...(repository.repositoryKindConfidence === undefined
      ? {}
      : { repositoryKindConfidence: repository.repositoryKindConfidence }),
    ...(repository.unavailableObservations === undefined
      ? {}
      : { unavailableObservations: [...repository.unavailableObservations] }),
    isFork: repository.isFork,
    isArchived: repository.isArchived,
    stars: repository.stars,
    forks: repository.forks,
    createdAt: repository.createdAt,
    pushedAt: repository.pushedAt,
    hasReadme: repository.files.hasReadme,
    hasLicense: repository.files.hasLicense,
    hasUsageGuide: repository.files.hasUsageGuide,
    hasCi: repository.files.hasCi,
    hasTests: repository.files.hasTests,
    hasChangelog: repository.files.hasChangelog,
    hasContributing: repository.files.hasContributing,
    hasCodeOfConduct: repository.files.hasCodeOfConduct,
    hasSecurityPolicy: repository.files.hasSecurityPolicy,
    hasReleases: repository.releases === undefined ? repository.hasReleasesOrTags : repository.releases === true,
    hasDemoOrDocs: repository.files.hasDemoOrDocs,
    hasPackageArtifact: repository.files.hasPackageArtifact,
    codebaseShape: repository.files.codebaseShape ? { ...repository.files.codebaseShape } : emptyCodebaseShape(),
    issueResponseCount: repository.activity.issueResponseCount,
    pullRequestReviewCount: repository.activity.pullRequestReviewCount,
    externalContributorCount: repository.activity.externalContributorCount
  };
}

function emptyCodebaseShape(): CodebaseShapeSignals {
  return {
    sourceFileCount: 0,
    testFileCount: 0,
    exampleFileCount: 0,
    medianSourceFileBytes: 0,
    p90SourceFileBytes: 0,
    oversizedSourceFileCount: 0,
    testToSourceRatio: 0
  };
}
