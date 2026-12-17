import { importLegacyProfile } from "../snapshot/snapshot.js";

export function migrateLegacyInput(value: unknown) {
  if (value && typeof value === "object" && "schemaVersion" in value) {
    if (value.schemaVersion !== "buildmarks-report/v1" || !("version" in value) || value.version !== 1 ||
        !("profile" in value) || !value.profile || typeof value.profile !== "object" ||
        !("username" in value.profile) || typeof value.profile.username !== "string" ||
        !("repositories" in value) || !Array.isArray(value.repositories)) {
      throw new Error("Unsupported legacy report");
    }
    // v1 contains a selection, not the inputs. Never manufacture a snapshot from scores.
    return { status: "recollection-required", username: value.profile.username,
      displayedCount: value.repositories.length, reason: "Original observations are missing. Keep the original report." } as const;
  }
  return importLegacyProfile(value);
}
