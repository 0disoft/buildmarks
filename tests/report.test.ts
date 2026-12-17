import { mkdir, mkdtemp, readFile, rm, writeFile } from "node:fs/promises";
import { join } from "node:path";
import { tmpdir } from "node:os";
import { afterEach, describe, expect, test } from "bun:test";
import fixture from "../fixtures/example-public-profile.json";
import {
  createStaticReport,
  defaultGitHubCollectorPolicy,
  renderStaticReportHtml,
  scoringMethodologyVersion
} from "../src/legacy";
import { renderGitHubArtifacts } from "../src/cli/render-github-artifacts";
import { renderGitHubReportFiles } from "../src/cli/render-github-report";
import { renderReportFiles } from "../src/cli/render-report";
import type { GitHubCollectorFetch, ProfileInput } from "../src/legacy";

const tempDirectories: string[] = [];

afterEach(async () => {
  await Promise.all(tempDirectories.splice(0).map((directory) => rm(directory, { recursive: true, force: true })));
});

describe("static report", () => {
  test("creates an inspectable JSON report from a profile fixture", () => {
    const report = createStaticReport(fixture as ProfileInput);

    expect(report.version).toBe(1);
    expect(report.schemaVersion).toBe("buildmarks-report/v1");
    expect(report.methodologyVersion).toBe(scoringMethodologyVersion);
    expect(report.profile.methodologyVersion).toBe(scoringMethodologyVersion);
    expect(report.profile.coverage.ratio).toBeGreaterThan(0);
    expect(report.profile.confidence).not.toBeNull();
    expect(report.profile.selection).toMatchObject({
      attemptedCount: 2,
      missedCount: 0,
      checkedRatio: 1
    });
    expect(report.profile.username).toBe("example-builder");
    expect(report.profile.evidence.length).toBeGreaterThan(0);
    expect(report.gaps.gaps.length).toBeGreaterThan(0);
    expect(report.repositories.length).toBeGreaterThan(0);
  });

  test("ships a schema that identifies the additive report contract", async () => {
    const schema = JSON.parse(
      await readFile("schemas/buildmarks-report-v1.schema.json", "utf8")
    ) as {
      $schema: string;
      properties: {
        version: { const: number };
        schemaVersion: { const: string };
      };
      required: string[];
    };

    expect(schema.$schema).toBe("https://json-schema.org/draft/2020-12/schema");
    expect(schema.properties.version.const).toBe(1);
    expect(schema.properties.schemaVersion.const).toBe("buildmarks-report/v1");
    expect(schema.required).toContain("methodologyVersion");
  });

  test("uses the repository summary limit for profile and repository report sections", () => {
    const report = createStaticReport(fixture as ProfileInput, { maxRepositories: 1 });

    expect(report.profile.topRepos).toHaveLength(1);
    expect(report.repositories).toHaveLength(1);
    expect(report.profile.topRepos[0]?.name).toBe("usable-toolkit");
    expect(report.repositories[0]?.name).toBe("usable-toolkit");
    expect(report.gaps.gaps.length).toBeGreaterThan(0);
    expect(report.gaps.gaps.every((gap) => gap.repository === "usable-toolkit")).toBe(true);
    expect(report.gaps.gaps.some((gap) => gap.repository === "small-experiment")).toBe(false);
  });

  test("uses the same generated timestamp for profile and gap reports", () => {
    const report = createStaticReport(fixture as ProfileInput, {
      now: new Date("2026-05-28T00:00:00.000Z")
    });

    expect(report.profile.generatedAt).toBe("2026-05-28T00:00:00.000Z");
    expect(report.gaps.generatedAt).toBe("2026-05-28T00:00:00.000Z");
  });

  test("renders an HTML report without executable script content", () => {
    const report = createStaticReport(fixture as ProfileInput);
    const html = renderStaticReportHtml(report);

    expect(html).toContain("<!doctype html>");
    expect(html).toContain("Buildmarks static report");
    expect(html).toContain("Project Areas");
    expect(html).toContain("What We Found");
    expect(html).toContain("Ways to Improve");
    expect(html).toContain("Repository Highlights");
    expect(html).toContain("Not a ranking");
    expect(html).not.toMatch(/\b(?:confidence|coverage|provisional|evidence|applicability|assessment|methodology|signals?)\b/i);
    expect(html).not.toContain("<script");
  });

  test("renders honest empty states when no repository can be reviewed", () => {
    const report = createStaticReport({ username: "empty-profile", repositories: [] });
    const html = renderStaticReportHtml(report);

    expect(report.profile.resultStatus).toBe("unavailable");
    expect(html).toContain("Not enough project information yet");
    expect(html).toContain("No project-area scores are available.");
    expect(html).toContain("No project practices to show.");
    expect(html).toContain("No project suggestions are available for this report.");
    expect(html).toContain("No repository highlights to show.");
  });

  test("labels private-local static reports as owner-supplied and not independently verifiable", () => {
    const sourceRepository = (fixture as ProfileInput).repositories[0]!;
    const { url: _url, ...sourceRepositoryWithoutUrl } = sourceRepository;
    const report = createStaticReport({
      ...(fixture as ProfileInput),
      signalVisibility: {
        scope: "public-and-owner-supplied-private",
        privateRepositoriesIncluded: true,
        privateRepositoryNamesRedacted: true,
        independentlyVerifiable: false,
        cardLabel: "Public + Private Signals",
        reportVisibility: "private-local"
      },
      repositories: [{
        ...sourceRepositoryWithoutUrl,
        name: "Private repository 1",
        visibility: "private",
        redactedName: true
      }]
    });
    const html = renderStaticReportHtml(report);

    expect(report.gaps.signalVisibility?.privateRepositoriesIncluded).toBe(true);
    expect(report.gaps.limitations).toContain(
      "These suggestions include owner-supplied private repositories that cannot be checked independently on public GitHub."
    );
    expect(report.profile.limitations).toContain(
      "Private-local cards use the same project checks as public cards, while keeping private file contents out of the output."
    );
    expect(report.profile.limitations).toContain(
      "Private-local files can reveal details about owner-supplied private repositories. Do not commit generated SVG, HTML, or JSON files to a public profile unless you intend to share those details."
    );
    expect(html).toContain("Public GitHub plus owner-supplied private repositories");
    expect(html).toContain("Do not commit generated SVG, HTML, or JSON files");
    expect(html).toContain("Private details cannot be checked independently");
    expect(html).toContain("Suggestions drawn from the public and owner-supplied private repositories included in this local report");
    expect(html).not.toContain("<h3>Public Adoption</h3>");
    expect(html).not.toContain("<p><strong>N/A</strong></p>");
    expect(html).not.toContain("Based on public GitHub repositories only · Not a ranking");
  });

  test("writes HTML and JSON report files", async () => {
    const directory = await makeTempDirectory();
    const result = await renderReportFiles("fixtures/example-public-profile.json", directory);
    const html = await readFile(result.htmlPath, "utf8");
    const json = JSON.parse(await readFile(result.jsonPath, "utf8")) as {
      version: number;
      schemaVersion: string;
      methodologyVersion: string;
    };

    expect(result.ok).toBe(true);
    expect(html).toContain("Buildmarks static report");
    expect(json.version).toBe(2);
    expect(json.schemaVersion).toBe("buildmarks-report/v2");
    expect(json.methodologyVersion).toBe(scoringMethodologyVersion);
  });

  test("rejects empty report file paths before resolving them to the workspace", async () => {
    const directory = await makeTempDirectory();

    await expect(renderReportFiles("", directory)).rejects.toThrow("Profile JSON path is required.");
    await expect(renderReportFiles("fixtures/example-public-profile.json", "")).rejects.toThrow(
      "Output report directory is required."
    );
    await expect(renderGitHubReportFiles("", directory, {
      fetcher: makeGitHubFetch()
    })).rejects.toThrow("GitHub username is required.");
    await expect(renderGitHubReportFiles("example-builder", "", {
      fetcher: makeGitHubFetch()
    })).rejects.toThrow("Output report directory is required.");
    await expect(renderGitHubArtifacts("", join(directory, "buildmarks.svg"), join(directory, "report"), {
      fetcher: makeGitHubFetch()
    })).rejects.toThrow("GitHub username is required.");
    await expect(renderGitHubArtifacts("example-builder", "", join(directory, "report"), {
      fetcher: makeGitHubFetch()
    })).rejects.toThrow("Output SVG path is required.");
    await expect(renderGitHubArtifacts("example-builder", join(directory, "buildmarks.svg"), "", {
      fetcher: makeGitHubFetch()
    })).rejects.toThrow("Output report directory is required.");
  });

  test("preserves repository collection failures through local JSON report rendering", async () => {
    const directory = await makeTempDirectory();
    const inputPath = join(directory, "profile-with-failures.json");
    await writeFile(inputPath, JSON.stringify({
      ...(fixture as ProfileInput),
      repositoryCollectionFailureCount: 2
    }), "utf8");

    const result = await renderReportFiles(inputPath, directory);
    const html = await readFile(result.htmlPath, "utf8");
    const json = JSON.parse(await readFile(result.jsonPath, "utf8")) as {
      profile: { limitations: string[] };
    };
    const limitation = "2 repositories could not be read from GitHub and were left out.";

    expect(result.ok).toBe(true);
    expect(html).toContain(limitation);
    expect(json.profile.limitations).toContain(limitation);
  });

  test("writes HTML and JSON reports from public GitHub data", async () => {
    const directory = await makeTempDirectory();
    const result = await renderGitHubReportFiles(" example-builder ", directory, {
      fetcher: makeGitHubFetch()
    });
    const html = await readFile(result.htmlPath, "utf8");
    const json = JSON.parse(await readFile(result.jsonPath, "utf8")) as {
      version: number;
      profile: { username: string };
    };

    expect(result.ok).toBe(true);
    expect(result.username).toBe("example-builder");
    expect(html).toContain("Buildmarks static report");
    expect(html).toContain("example-builder");
    expect(html).toContain("rgba(15, 139, 108, 0.18)");
    expect(html).toContain("color-mix(in srgb, var(--accent), transparent 82%)");
    expect(html).toContain("Issue replies, pull request reviews, and outside contributors are not folded into this version&#39;s score");
    expect(json.version).toBe(2);
    expect(json.profile.username).toBe("example-builder");
  });

  test("writes private-local HTML and JSON reports from owner-supplied GitHub data", async () => {
    const directory = await makeTempDirectory();
    const result = await renderGitHubReportFiles("example-builder", directory, {
      fetcher: makeGitHubFetch([githubRepositoryResponse("private-toolkit", { private: true })]),
      privateLocal: true,
      token: "private-local-token"
    });
    const html = await readFile(result.htmlPath, "utf8");
    const json = JSON.parse(await readFile(result.jsonPath, "utf8")) as {
      profile: { signalVisibility?: { privateRepositoriesIncluded: boolean } };
      evaluations: Array<{ id: string; name: string }>;
    };

    expect(result.ok).toBe(true);
    expect(html).toContain("Public GitHub plus owner-supplied private repositories");
    expect(html).toContain("Private details cannot be checked independently");
    expect(json.profile.signalVisibility?.privateRepositoriesIncluded).toBe(true);
    expect(JSON.stringify(json.profile)).toContain("Do not commit generated SVG, HTML, or JSON files");
    expect(json.evaluations[0]?.name).toBe("Private repository 1");
    expect(JSON.stringify(json)).not.toContain("private-toolkit");
  });

  test("redacts private repository owners from static HTML and JSON reports", () => {
    const sourceRepository = (fixture as ProfileInput).repositories[0]!;
    const { url: _url, ...sourceRepositoryWithoutUrl } = sourceRepository;
    const privateRepository = {
      ...sourceRepositoryWithoutUrl,
      owner: "secret-client-org",
      name: "Private repository 1",
      visibility: "private" as const,
      redactedName: true
    };
    const report = createStaticReport({
      username: "owner-profile",
      signalVisibility: {
        scope: "public-and-owner-supplied-private",
        privateRepositoriesIncluded: true,
        privateRepositoryNamesRedacted: true,
        independentlyVerifiable: false,
        cardLabel: "Public + Private Signals",
        reportVisibility: "private-local"
      },
      repositories: [privateRepository]
    });
    const html = renderStaticReportHtml(report);
    const serialized = JSON.stringify(report);

    expect(html).toContain("Private owner/Private repository 1");
    expect(html).not.toContain("secret-client-org");
    expect(serialized).not.toContain("secret-client-org");
  });

  test("passes the GitHub policy repository summary limit into report generation", async () => {
    const directory = await makeTempDirectory();
    const result = await renderGitHubReportFiles("example-builder", directory, {
      fetcher: makeGitHubFetch([
        githubRepositoryResponse("usable-toolkit"),
        githubRepositoryResponse("second-toolkit")
      ]),
      policy: {
        publicOnly: true,
        allowPrivateRepositories: false,
        allowUnauthenticatedLocalDemo: true,
        requiredTokenScopes: [],
        cache: {
          profileReportTtlSeconds: 21_600,
          repositoryFileSignalsTtlSeconds: 86_400
        },
        limits: {
          ...defaultGitHubCollectorPolicy.limits,
          maxRepositoriesScannedPerProfile: 2,
          maxRepositoriesScoredPerProfile: 1,
          repositoryActivityWindowDays: 365,
          maxConcurrentRepositoryCollections: 3
        }
      }
    });
    const json = JSON.parse(await readFile(result.jsonPath, "utf8")) as {
      views: { featuredRepositoryIds: string[] };
      evaluations: Array<{ id: string; name: string }>;
      gaps: { gaps: Array<{ repository: string }> };
    };

    expect(result.ok).toBe(true);
    expect(json.views.featuredRepositoryIds).toHaveLength(1);
    expect(json.evaluations).toHaveLength(2);
    const selectedRepository = json.evaluations.find(repo => repo.id === json.views.featuredRepositoryIds[0])?.name;
    expect(selectedRepository).toBeDefined();

    expect(json.gaps.gaps.every((gap) => gap.repository === selectedRepository)).toBe(true);
  });

  test("writes SVG and static reports from one public GitHub collection", async () => {
    const directory = await makeTempDirectory();
    const baseFetch = makeGitHubFetch();
    let repositoryListRequests = 0;
    const fetcher: GitHubCollectorFetch = async (url, init) => {
      const parsed = new URL(url);
      if (parsed.pathname === "/users/example-builder/repos") {
        repositoryListRequests += 1;
      }
      return baseFetch(url, init);
    };

    const result = await renderGitHubArtifacts(" example-builder ", join(directory, "buildmarks.svg"), join(directory, "report"), {
      fetcher
    });
    const svg = await readFile(result.svgPath, "utf8");
    const html = await readFile(result.htmlPath, "utf8");
    const json = JSON.parse(await readFile(result.jsonPath, "utf8")) as {
      version: number;
      profile: { username: string };
    };

    expect(result.ok).toBe(true);
    expect(result.fallback).toBe(false);
    expect(result.username).toBe("example-builder");
    expect(repositoryListRequests).toBe(1);
    expect(svg).toContain("Buildmarks");
    expect(svg).not.toContain("<a href=");
    expect(svg).not.toContain("View report");
    expect(html).toContain("Buildmarks static report");
    expect(json.version).toBe(2);
    expect(json.profile.username).toBe("example-builder");
  });

  test("does not embed generated report links with reserved path characters", async () => {
    const directory = await makeTempDirectory();
    const result = await renderGitHubArtifacts(
      "example-builder",
      join(directory, "cards #1", "buildmarks.svg"),
      join(directory, "report #1"),
      {
        fetcher: makeGitHubFetch()
      }
    );
    const svg = await readFile(result.svgPath, "utf8");

    expect(result.ok).toBe(true);
    expect(svg).not.toContain("<a href=");
    expect(svg).not.toContain("report%20%231");
    expect(svg).not.toContain("report #1");
  });

  test("supports detailed cards alongside the same complete report contract", async () => {
    const directory = await makeTempDirectory();
    const result = await renderGitHubArtifacts("example-builder", join(directory, "card.svg"), directory, {
      fetcher: makeGitHubFetch(), layout: "detailed"
    });
    expect(result.ok).toBe(true);
    expect(await readFile(result.svgPath, "utf8")).toContain('viewBox="0 0 760 420"');
    const json = JSON.parse(await readFile(result.jsonPath, "utf8")) as { profile: { dimensions: Record<string, number> } };
    expect(Object.keys(json.profile.dimensions)).toHaveLength(6);
  });

  test("writes fallback report files when public GitHub collection fails", async () => {
    const directory = await makeTempDirectory();
    const result = await renderGitHubReportFiles("example-builder", directory, {
      fetcher: async () => jsonResponse({ message: "rate limited" }, { status: 403 })
    });
    const html = await readFile(result.htmlPath, "utf8");
    const json = JSON.parse(await readFile(result.jsonPath, "utf8")) as { ok: boolean; error: string };

    expect(result.ok).toBe(false);
    expect(result.error).toBeDefined();
    expect(html).toContain("Buildmarks GitHub report unavailable");
    expect(html).toContain("No score is shown");
    expect(html).not.toContain("Public GitHub signals only");
    expect(json.ok).toBe(false);
    expect(json.error).toBeDefined();
  });

  for (const surface of ["artifacts", "report"] as const) {
    test(`preserves existing ${surface} if a later output destination is invalid`, async () => {
      const directory = await makeTempDirectory();
      const svgPath = join(directory, "buildmarks.svg");
      const htmlPath = join(directory, "buildmarks-report.html");
      const jsonPath = join(directory, "buildmarks-report.json");
      await writeFile(htmlPath, "previous report");
      if (surface === "artifacts") await writeFile(svgPath, "previous card");
      await mkdir(jsonPath);
      const result = surface === "artifacts"
        ? await renderGitHubArtifacts("example-builder", svgPath, directory, { fetcher: makeGitHubFetch() })
        : await renderGitHubReportFiles("example-builder", directory, { fetcher: makeGitHubFetch() });
      expect(result).toMatchObject({ ok: false, preservedExisting: true });
      expect(await readFile(htmlPath, "utf8")).toBe("previous report");
      if (surface === "artifacts") expect(await readFile(svgPath, "utf8")).toBe("previous card");
    });
    for (const failure of ["network", "rate-limit"] as const) {
      test(`preserves existing ${surface} on ${failure} failure`, async () => {
        const directory = await makeTempDirectory();
        const svgPath = join(directory, "buildmarks.svg");
        const paths = [join(directory, "buildmarks-report.html"), join(directory, "buildmarks-report.json")];
        if (surface === "artifacts") paths.push(svgPath);
        for (const path of paths) await writeFile(path, `previous:${path}`);
        const fetcher: GitHubCollectorFetch = async () => {
          if (failure === "network") throw new TypeError("connection failed");
          return jsonResponse({}, { status: 429 });
        };
        const result = surface === "artifacts"
          ? await renderGitHubArtifacts("example-builder", svgPath, directory, { fetcher })
          : await renderGitHubReportFiles("example-builder", directory, { fetcher });
        expect(result).toMatchObject({ ok: false, preservedExisting: true });
        expect(result.error).toBeDefined();
        for (const path of paths) expect(await readFile(path, "utf8")).toBe(`previous:${path}`);
      });
    }
    test(`preserves existing ${surface} and fails when collected evidence is insufficient`, async () => {
      const directory = await makeTempDirectory();
      const svgPath = join(directory, "buildmarks.svg");
      const htmlPath = join(directory, "buildmarks-report.html");
      const jsonPath = join(directory, "buildmarks-report.json");
      const paths = surface === "artifacts" ? [svgPath, htmlPath, jsonPath] : [htmlPath, jsonPath];
      for (const path of paths) {
        await writeFile(path, `previous:${path}`, "utf8");
      }

      const options = { fetcher: makeIncompleteGitHubFetch() };
      const result = surface === "artifacts"
        ? await renderGitHubArtifacts("example-builder", svgPath, directory, options)
        : await renderGitHubReportFiles("example-builder", directory, options);

      expect(result.ok).toBe(false);
      expect(result.preservedExisting).toBe(true);
      expect(result.error).toContain("attempted=2, failed=1, truncated=0");
      expect(result.error).not.toContain("broken-toolkit");
      for (const path of paths) {
        expect(await readFile(path, "utf8")).toBe(`previous:${path}`);
      }
    });

    test(`fails the first ${surface} generation and writes readable fallback files when evidence is insufficient`, async () => {
      const directory = await makeTempDirectory();
      const options = { fetcher: makeIncompleteGitHubFetch() };
      const result = surface === "artifacts"
        ? await renderGitHubArtifacts("example-builder", join(directory, "buildmarks.svg"), directory, options)
        : await renderGitHubReportFiles("example-builder", directory, options);

      expect(result.ok).toBe(false);
      expect(result.error).toContain("Not enough complete repository data");
      expect(await readFile(result.htmlPath, "utf8")).toContain("No score is shown");
      expect(JSON.parse(await readFile(result.jsonPath, "utf8")).ok).toBe(false);
      if ("svgPath" in result) {
        expect(result.fallback).toBe(true);
        expect(await readFile(result.svgPath, "utf8")).toContain("No score is shown");
      }
    });
  }

  test("preserves a partially existing artifact set without creating mismatched fallback files", async () => {
    const directory = await makeTempDirectory();
    const svgPath = join(directory, "buildmarks.svg");
    const jsonPath = join(directory, "buildmarks-report.json");
    await writeFile(jsonPath, "previous-report", "utf8");

    const result = await renderGitHubArtifacts("example-builder", svgPath, directory, {
      fetcher: makeIncompleteGitHubFetch()
    });

    expect(result).toMatchObject({ ok: false, fallback: false, preservedExisting: true });
    expect(await readFile(jsonPath, "utf8")).toBe("previous-report");
    await expect(readFile(svgPath, "utf8")).rejects.toMatchObject({ code: "ENOENT" });
    await expect(readFile(result.htmlPath, "utf8")).rejects.toMatchObject({ code: "ENOENT" });
  });

  test("writes scope-neutral fallback artifacts when private-local GitHub collection fails", async () => {
    const directory = await makeTempDirectory();
    const result = await renderGitHubArtifacts("example-builder", join(directory, "buildmarks.svg"), join(directory, "report"), {
      fetcher: async () => jsonResponse({ message: "bad credentials" }, { status: 401 }),
      privateLocal: true,
      token: "private-local-token"
    });
    const svg = await readFile(result.svgPath, "utf8");
    const html = await readFile(result.htmlPath, "utf8");

    expect(result.ok).toBe(false);
    expect(result.fallback).toBe(true);
    expect(svg).toContain("No score is shown");
    expect(html).toContain("No score is shown");
    expect(svg).not.toContain("Public GitHub signals only");
    expect(html).not.toContain("Public GitHub signals only");
  });
});

async function makeTempDirectory(): Promise<string> {
  const directory = await mkdtemp(join(tmpdir(), "buildmarks-report-"));
  tempDirectories.push(directory);
  return directory;
}

function makeIncompleteGitHubFetch(): GitHubCollectorFetch {
  const baseFetch = makeGitHubFetch([
    githubRepositoryResponse("usable-toolkit"),
    githubRepositoryResponse("broken-toolkit")
  ]);
  return async (url, init) => {
    if (new URL(url).pathname === "/repos/example-builder/broken-toolkit/git/trees/main") {
      return jsonResponse({ tree: "invalid" });
    }
    return baseFetch(url, init);
  };
}

test("public GitHub snapshots retain stable IDs, separate tags and reject missing identities", async () => {
  const { collectGitHubSnapshot, evaluateSnapshot } = await import("../src/index");
  const record = githubRepositoryResponse("tool");
  const collect = async (name: string, id: number) => {
    const fetch = makeGitHubFetch([{ ...record, name, id }]);
    return collectGitHubSnapshot({
      username: "example-builder", now: new Date("2026-05-28T00:00:00Z"),
      fetcher: async (url, init) => {
        if (new URL(url).pathname.endsWith("/tags")) return jsonResponse([{ name: "v1" }]);
        if (new URL(url).pathname.endsWith("/releases")) return jsonResponse([]);
        return fetch(url, init);
      }
    });
  };
  const snapshot = await collect("tool", 21);
  const repo = snapshot.repositories[0]!;
  expect(repo.id).toBe("github:21");
  expect((await collect("renamed", 21)).repositories[0]!.id).toBe(repo.id);
  expect(repo.observations.releases).toMatchObject({ state: "observed", value: false });
  expect(repo.observations.tags).toMatchObject({ state: "observed", value: true });
  const shipping = evaluateSnapshot(snapshot).evaluations[0]!.dimensions.shipping!;
  expect(shipping.criteria.find(item => item.criterionId === "shipping.release")?.observed).toBe(false);
  await expect(collect("tool", 0)).rejects.toThrow("Missing public GitHub repository ID");
});

function makeGitHubFetch(repositories = [githubRepositoryResponse("usable-toolkit")]): GitHubCollectorFetch {
  return async (url) => {
    const parsed = new URL(url);

    if (parsed.pathname === "/user") {
      return jsonResponse({ login: "example-builder" });
    }

    if (parsed.pathname === "/users/example-builder/repos" || parsed.pathname === "/user/repos") {
      return jsonResponse(repositories);
    }

    if (parsed.pathname.endsWith("/community/profile")) {
      return jsonResponse({
        documentation: { html_url: "https://docs.example.test" },
        files: {
          license: {},
          readme: {}
        }
      });
    }

    if (parsed.pathname.endsWith("/readme")) {
      return new Response("Install and usage examples.", {
        headers: { "content-type": "text/plain" }
      });
    }

    if (parsed.pathname.endsWith("/releases")) {
      return jsonResponse([{ name: "v0.1.0" }]);
    }

    if (parsed.pathname.endsWith("/tags")) {
      return jsonResponse([]);
    }

    if (parsed.pathname.endsWith("/git/trees/main")) {
      return jsonResponse({
        tree: [
          { path: ".github/workflows/ci.yml" },
          { path: "tests/score.test.ts" },
          { path: "package.json" }
        ],
        truncated: false
      });
    }

    return jsonResponse({ message: "Not found" }, { status: 404 });
  };
}

function githubRepositoryResponse(name: string, options: { private?: boolean } = {}) {
  return {
    owner: { login: "example-builder" },
    name,
    html_url: `https://github.com/example-builder/${name}`,
    private: options.private ?? false,
    fork: false,
    archived: false,
    id: Bun.hash.crc32(name),
    stargazers_count: 42,
    forks_count: 7,
    created_at: "2025-01-01T00:00:00Z",
    pushed_at: "2026-05-27T00:00:00Z",
    homepage: "",
    default_branch: "main"
  };
}

function jsonResponse(body: unknown, options: { status?: number; headers?: HeadersInit } = {}): Response {
  return new Response(JSON.stringify(body), {
    status: options.status ?? 200,
    headers: {
      "content-type": "application/json",
      ...options.headers
    }
  });
}
