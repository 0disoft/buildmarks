import { readFile } from "node:fs/promises";
import { describe, expect, test } from "bun:test";

describe("profile README workflow example", () => {
  test("keeps community health templates aligned with project boundaries", async () => {
    const bugReport = await readFile(".github/ISSUE_TEMPLATE/bug_report.yml", "utf8");
    const featureRequest = await readFile(".github/ISSUE_TEMPLATE/feature_request.yml", "utf8");
    const pullRequest = await readFile(".github/pull_request_template.md", "utf8");
    const security = await readFile("SECURITY.md", "utf8");
    const readme = await readFile("README.md", "utf8");
    const combined = [bugReport, featureRequest, pullRequest, security, readme].join("\n");

    expect(bugReport).toContain("Reproduction");
    expect(bugReport).toContain("Expected behavior");
    expect(bugReport).toContain("Actual behavior");
    expect(bugReport).toContain("Environment");
    expect(featureRequest).toContain("Proposed behavior");
    expect(featureRequest).toContain("Boundary check");
    expect(pullRequest).toContain("dist/");
    expect(pullRequest).toContain("out/");
    expect(security).toContain("Please do not open public issues for sensitive vulnerabilities.");
    expect(security).toContain("GitHub Security Advisories");
    expect(readme).toContain("Contributing and Security");
    expect(readme).toContain("SECURITY.md");
    expect(combined).toContain("private GitHub data");
    expect(combined).toContain("secrets");
    expect(combined).toContain("developer ranking");
    expect(security).not.toContain("mailto:");
  });

  test("keeps repository CI read-only while validating core commands", async () => {
    const workflow = await readFile(".github/workflows/ci.yml", "utf8");

    expect(workflow).toContain("name: CI");
    expect(workflow).toContain("push:");
    expect(workflow).toContain("- main");
    expect(workflow).toContain("pull_request:");
    expect(workflow).toContain("permissions:");
    expect(workflow).toContain("contents: read");
    expect(workflow).toContain("actions/checkout@v7");
    expect(workflow).toContain("oven-sh/setup-bun@v2");
    expect(workflow).toContain("run: bun install --frozen-lockfile");
    expect(workflow).toContain("run: bun test");
    expect(workflow).toContain("run: bun run typecheck");
    expect(workflow).toContain("run: bun run build");
    expect(workflow).toContain("run: bun run build:card");
    expect(workflow).toContain("run: bun run build:report");
    expect(workflow).toContain("run: npm pack --dry-run");
    expect(workflow).not.toContain("git commit");
    expect(workflow).not.toContain("git push");
    expect(workflow).not.toContain("contents: write");
    expect(workflow).not.toContain("gh release");
    expect(workflow).not.toContain("GITHUB_TOKEN");
    expect(workflow).not.toContain("secrets.");
  });

  test("declares public package metadata for release readiness", async () => {
    const metadata = JSON.parse(await readFile("package.json", "utf8")) as {
      bugs?: { url?: string };
      bin?: unknown;
      files?: string[];
      homepage?: string;
      keywords?: string[];
      license?: string;
      repository?: { type?: string; url?: string };
      exports?: unknown;
      scripts?: Record<string, string>;
      types?: string;
      version?: string;
      devDependencies?: Record<string, string>;
    };
    const sharedVersion = await readFile("src/shared/version.ts", "utf8");

    expect(metadata.license).toBe("0BSD");
    expect(metadata.version).toBe("1.19.0");
    expect(sharedVersion).toContain(`buildmarksVersion = "${metadata.version}"`);
    expect(metadata.types).toBe("./dist/index.d.ts");
    expect(metadata.exports).toEqual({
      "./legacy": { types: "./dist/legacy.d.ts", import: "./dist/legacy.js" },
      ".": {
        types: "./dist/index.d.ts",
        import: "./dist/index.js",
        default: "./dist/index.js"
      }
    });
    expect(metadata.homepage).toBe("https://github.com/0disoft/buildmarks");
    expect(metadata.repository).toEqual({
      type: "git",
      url: "git+https://github.com/0disoft/buildmarks.git"
    });
    expect(metadata.bugs).toEqual({
      url: "https://github.com/0disoft/buildmarks/issues"
    });
    for (const keyword of [
      "github",
      "profile-readme",
      "svg",
      "developer-tools",
      "oss",
      "0bsd",
      "maintenance",
      "github-actions"
    ]) {
      expect(metadata.keywords).toContain(keyword);
    }
    for (const packagedPath of [
      "dist",
      "src",
      "docs",
      "examples",
      "fixtures",
      "schemas",
      "action.yml",
      "CHANGELOG.md",
      "README.md",
      "LICENSE"
    ]) {
      expect(metadata.files).toContain(packagedPath);
    }
    expect(metadata.scripts?.["pack:dry-run"]).toBe("npm pack --dry-run");
    expect(metadata.scripts?.prepack).toBe("bun run build && bun run build:types");
    expect(metadata.scripts?.["build:types"]).toBe("tsc -p tsconfig.build.json --emitDeclarationOnly");
    expect(metadata.scripts?.typecheck).toBe("tsc --noEmit");
    expect(metadata.devDependencies?.["@types/bun"]).toBeDefined();
    expect(metadata.devDependencies?.typescript).toBeDefined();
    expect(metadata.files).toContain("CHANGELOG.md");
    expect(metadata.bin).toEqual({ buildmarks: "dist/cli/buildmarks.js" });
  });

  test("keeps the changelog as the release source of truth", async () => {
    const changelog = await readFile("CHANGELOG.md", "utf8");
    const readme = await readFile("README.md", "utf8");

    expect(changelog).toContain("## Unreleased");
    expect(changelog).toContain("## v0.1.22 - 2026-07-11");
    expect(changelog).toContain("owner-supplied private repository metadata");
    expect(changelog).toContain("filtered owner matches");
    expect(changelog).toContain("## v0.1.18 - 2026-07-07");
    expect(changelog).toContain("dist/index.js");
    expect(changelog).toContain("private README text");
    expect(changelog).toContain("## v0.1.0 - 2026-05-30");
    expect(changelog).toContain("First public Buildmarks foundation release");
    expect(changelog).toContain("## v0.1.1 - 2026-05-30");
    expect(changelog).toContain("Published the `buildmarks` npm package as a library package");
    expect(changelog).toContain("## v0.1.2 - 2026-05-31");
    expect(changelog).toContain("## v0.1.3 - 2026-05-31");
    expect(changelog).toContain("## v0.1.4 - 2026-05-31");
    expect(changelog).toContain("## v0.1.5 - 2026-05-31");
    expect(changelog).toContain("## v0.1.6 - 2026-05-31");
    expect(changelog).toContain("## v0.1.7 - 2026-05-31");
    expect(changelog).toContain("## v0.1.8 - 2026-05-31");
    expect(changelog).toContain("## v0.1.9 - 2026-05-31");
    expect(changelog).toContain("## v0.1.11 - 2026-06-13");
    expect(changelog).toContain("explicit private-local collection");
    expect(changelog).toContain("compact highlight chips");
    expect(changelog).toContain("Simplify the front SVG card");
    expect(changelog).toContain("Rebalance the front SVG card layout");
    expect(changelog).toContain("max-repositories-scored");
    expect(changelog).toContain("from 8 to 12");
    expect(changelog).toContain("package version beside the top card brand mark");
    expect(changelog).toContain("private-local rules for owner-supplied private repositories");
    expect(changelog).toContain("0disoft/buildmarks@v0");
    expect(changelog).toContain("no developer ranking");
    expect(readme).toContain("[CHANGELOG.md](CHANGELOG.md)");
    expect(readme).toContain("0disoft/buildmarks@v0");
  });

  test("documents the profile README quick start paths", async () => {
    const readme = await readFile("README.md", "utf8");
    const example = await readFile("examples/profile-readme.md", "utf8");

    for (const document of [readme, example]) {
      expect(document).toContain("Quick Start");
      expect(document).toContain("workflow_dispatch");
      expect(document).toContain("assets/buildmarks.svg");
      expect(document).toContain("assets/buildmarks-report/buildmarks-report.html");
      expect(document).toContain("assets/buildmarks-report/buildmarks-report.json");
      expect(document).toContain("![Buildmarks public project snapshot](./assets/buildmarks.svg)");
      expect(document).toContain("[View the Buildmarks report](./assets/buildmarks-report/buildmarks-report.html)");
    }
  });

  test("documents release readiness without promoting the candidate domain", async () => {
    const readme = await readFile("README.md", "utf8");

    expect(readme).toContain("Release Readiness");
    expect(readme).toContain("https://github.com/0disoft/buildmarks");
    expect(readme).toContain("buildmarks.xyz");
    expect(readme).toContain("candidate-only");
    expect(readme).toContain("backend-free profile README generation");
    expect(readme).toContain("The composite action generates artifacts only");
    expect(readme).toContain(
      "Repository CI runs dependency installation from the lockfile, core tests, TypeScript typecheck, build, sample SVG, sample report, and npm package dry-run checks"
    );
    expect(readme).toContain("The CI workflow is read-only");
  });

  test("documents npm publishing while checking the CLI entry point", async () => {
    const readme = await readFile("README.md", "utf8");
    const npmPackaging = await readFile("docs/npm-packaging.md", "utf8");
    const releaseWorkflow = await readFile(".github/workflows/release.yml", "utf8");
    const combined = [readme, npmPackaging].join("\n");

    expect(readme).toContain("[docs/npm-packaging.md](docs/npm-packaging.md)");
    expect(readme).toContain("Buildmarks is published to npm as `buildmarks`");
    expect(readme).toContain("the `buildmarks` CLI");
    expect(readme).toContain(".github/workflows/release.yml");
    expect(readme).toContain("Trusted Publisher OIDC");
    expect(readme).toContain("npm pack --dry-run");
    expect(npmPackaging).toContain("Buildmarks is published to npm as a library");
    expect(npmPackaging).toContain("npm package name: `buildmarks`");
    expect(npmPackaging).toContain("Current package version: `1.19.0`");
    expect(npmPackaging).toContain("Workflow filename: `release.yml`");
    expect(npmPackaging).toContain("Environment name: `npm`");
    expect(npmPackaging).toContain("Allowed actions: `npm publish`");
    expect(npmPackaging).toContain("Export the library from `dist/index.js`");
    expect(npmPackaging).toContain("CLI entry point: `dist/cli/buildmarks.js`");
    expect(npmPackaging).toContain("npm pack --dry-run");
    expect(npmPackaging).toContain("Generated `dist/` is created during `prepack`");
    expect(npmPackaging).toContain("Generated `out/` demo artifacts are intentionally excluded");
    expect(npmPackaging).toContain("npx buildmarks");
    expect(releaseWorkflow).toContain("name: Release");
    expect(releaseWorkflow).toContain('      - "v[0-9]*.[0-9]*.[0-9]*"');
    expect(releaseWorkflow).toContain("id-token: write");
    expect(releaseWorkflow).toContain("contents: read");
    expect(releaseWorkflow).toContain("environment: npm");
    expect(releaseWorkflow).toContain("actions/checkout@v7");
    expect(releaseWorkflow).toContain("actions/setup-node@v6");
    expect(releaseWorkflow).toContain('node-version: "24"');
    expect(releaseWorkflow).toContain("registry-url: https://registry.npmjs.org");
    expect(releaseWorkflow).toContain("package-manager-cache: false");
    expect(releaseWorkflow).toContain("oven-sh/setup-bun@v2");
    expect(releaseWorkflow).toContain("bun install --frozen-lockfile");
    expect(releaseWorkflow).toContain("GITHUB_REF_NAME");
    expect(releaseWorkflow).toContain("bun test");
    expect(releaseWorkflow).toContain("bun run typecheck");
    expect(releaseWorkflow).toContain("bun run build");
    expect(releaseWorkflow).toContain("bun run build:types");
    expect(releaseWorkflow).toContain("npm pack --dry-run");
    expect(releaseWorkflow).toContain("npm publish --access public --provenance");
    expect(releaseWorkflow).not.toContain("NPM_TOKEN");
  });

  test("serializes scheduled updates and commits newly generated artifacts", async () => {
    const workflow = await readFile("examples/profile-readme-workflow.yml", "utf8");

    expect(workflow).toContain("concurrency:");
    expect(workflow).toContain("cancel-in-progress: true");
    expect(workflow).toContain("git add assets/buildmarks.svg assets/buildmarks-report");
    expect(workflow).toContain("git diff --cached --quiet");
    expect(workflow.indexOf("git add assets/buildmarks.svg assets/buildmarks-report")).toBeLessThan(
      workflow.indexOf("git diff --cached --quiet")
    );
  });

  test("keeps commit and push behavior outside the composite action", async () => {
    const action = await readFile("action.yml", "utf8");

    expect(action).toContain("branding:");
    expect(action).toContain("icon: activity");
    expect(action).toContain("color: green");
    expect(action).not.toContain("git commit");
    expect(action).not.toContain("git push");
    expect(action).not.toContain("contents: write");
  });

  test("documents every composite action input without changing action boundaries", async () => {
    const action = await readFile("action.yml", "utf8");
    const readme = await readFile("README.md", "utf8");
    const example = await readFile("examples/profile-readme.md", "utf8");

    for (const input of [
      "username",
      "output",
      "card-layout",
      "generate-report",
      "report-output",
      "token",
      "private-local",
      "max-repositories-scanned",
      "max-repositories-scored",
      "activity-window-days",
      "refresh-mode",
      "max-api-requests"
    ]) {
      expect(action).toContain(`  ${input}:`);
      expect(readme).toContain(`| \`${input}\``);
      expect(example).toContain(`| \`${input}\``);
    }

    expect(action).toContain('default: "12"');
    expect(readme).toContain("| `max-repositories-scored` | `12` |");
    expect(example).toContain("| `max-repositories-scored` | `12` |");
    expect(readme).toContain("capped at 24");
    expect(example).toContain("capped at 24");
    expect(readme).toContain("capped at 3650");
    expect(example).toContain("capped at 3650");
    expect(readme).toContain("| `max-api-requests` | `160` |");
    expect(example).toContain("| `max-api-requests` | `160` |");
    expect(action).toContain("Invalid max-api-requests");
    expect(action).toContain("less than or equal to 600");
    expect(readme).toContain('Must be exactly `"true"` or `"false"`');
    expect(example).toContain('Must be exactly `"true"` or `"false"`');
    expect(readme).toContain("private-local mode requires an explicit owner-provided read token");
    expect(example).toContain("private-local mode requires an explicit owner-provided read token");
    expect(readme).toContain("hide repository names");
    expect(example).toContain("hides their names");
    expect(readme).toContain("may miss setup guidance inside a private README");
    expect(readme).toContain("Do not commit private-local SVG, HTML, or JSON");
    expect(example).toContain("Do not commit private-local SVG, HTML, or JSON");
  });

  test("documents deferred activity aggregates and storage-neutral cache boundaries", async () => {
    const activity = await readFile("docs/activity-aggregate-methodology.md", "utf8");
    const cache = await readFile("docs/cache-contract.md", "utf8");
    const operations = await readFile("docs/github-collector-operations.md", "utf8");
    const combined = [activity, cache, operations].join("\n");

    expect(activity).toContain("public issue response traces");
    expect(activity).toContain("public pull request review traces");
    expect(activity).toContain("public external contributor traces");
    expect(activity).toContain("raw commit count");
    expect(activity).toContain("private contributions");
    expect(activity).toContain("hiring suitability");
    expect(cache).toContain("profile-report:v1:{username}:{policyHash}");
    expect(cache).toContain("repo-file-signals:v1:{owner}/{repo}:{defaultBranch}:{policyHash}");
    expect(cache).toContain("6 hours");
    expect(cache).toContain("24 hours");
    expect(cache).toContain("storage-neutral");
    expect(combined).toContain("private tokens");
    expect(combined).toContain("hosted endpoint");
    expect(operations).toContain("cache-contract.md");
    expect(operations).toContain("activity-aggregate-methodology.md");
    expect(operations).toContain("Budget exhaustion stops new repository work and preserves completed results");
  });

  test("keeps example assets and real smoke-test documentation discoverable", async () => {
    const readme = await readFile("README.md", "utf8");
    const example = await readFile("examples/profile-readme.md", "utf8");
    const smokeTest = await readFile("examples/profile-smoke-test.md", "utf8");
    const profileCard = await readFile("examples/assets/example-card.svg", "utf8");
    const gapsCard = await readFile("examples/assets/example-gaps-card.svg", "utf8");
    const repoCard = await readFile("examples/assets/example-repo-card.svg", "utf8");

    expect(readme).toContain("examples/assets");
    expect(example).toContain("[assets](assets)");
    for (const document of [readme, example]) {
      expect(document).toContain("example-card.svg");
      expect(document).toContain("example-gaps-card.svg");
      expect(document).toContain("example-repo-card.svg");
    }

    expect(smokeTest).toContain("0disoft/0disoft");
    expect(smokeTest).toContain(".github/workflows/update-buildmarks-card.yml");
    expect(smokeTest).toContain("assets/buildmarks.svg");
    expect(smokeTest).toContain("assets/buildmarks-report/buildmarks-report.html");
    expect(smokeTest).toContain("assets/buildmarks-report/buildmarks-report.json");
    expect(profileCard).toContain("Buildmarks");
    expect(gapsCard).toContain("Ways to Improve");
    expect(repoCard).toContain("Buildmarks repository card");
    expect(repoCard).not.toContain("Repository Signal Tier");
    expect(repoCard).toContain("Buildmarks Repo v");
  });

  test("validates action inputs before generating artifacts", async () => {
    const action = await readFile("action.yml", "utf8");

    expect(action).toContain("Validate Buildmarks inputs");
    expect(action).toContain("Invalid username");
    expect(action).toContain("Expected username to be a non-empty GitHub username.");
    expect(action).toContain("Invalid output");
    expect(action).toContain("Expected output to be a non-empty SVG path.");
    expect(action).toContain("Invalid report-output");
    expect(action).toContain("Expected report-output to be a non-empty report directory.");
    expect(action).toContain("Expected generate-report to be exactly 'true' or 'false'.");
    expect(action).toContain("Expected card-layout to be compact or detailed.");
    expect(action.match(/BUILDMARKS_CARD_LAYOUT: \$\{\{ inputs.card-layout \}\}/g)).toHaveLength(2);
    expect(action).toContain("src/cli/action.ts");
    expect(action).toContain("Invalid max-repositories-scanned");
    expect(action).toContain("Invalid max-repositories-scored");
    expect(action).toContain("Invalid repository limits");
    expect(action).toContain("max-repositories-scanned to be greater than or equal to max-repositories-scored");
    expect(action).toContain("Invalid activity-window-days");
    expect(action).toContain("less than or equal to 100");
    expect(action).toContain("less than or equal to 24");
    expect(action).toContain("less than or equal to 3650");
    expect(action).toContain("Invalid private-local");
    expect(action).toContain("Invalid refresh-mode");
    expect(action).toContain("BUILDMARKS_REFRESH_MODE: ${{ inputs.refresh-mode }}");
    expect(action).toContain("steps.buildmarks.outputs.regressions");
    expect(action).toContain("private-local mode requires an explicit token input");
    expect(action).toContain("Private-local files can reveal details about owner-supplied private repositories");
    expect(action).toContain("BUILDMARKS_TOKEN: ${{ inputs.token }}");
    expect(action).toContain("${BUILDMARKS_TOKEN//[[:space:]]/}");
    expect(action).toContain("set -euo pipefail");
    expect(action.indexOf("Validate Buildmarks inputs")).toBeLessThan(action.indexOf("Set up Bun"));
  });
});
