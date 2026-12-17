import { renderLocalCard } from "./local-card-runtime.js";
import { renderFallbackCard, renderSignalGapsCard } from "../legacy.js";
import { isOptionLikeArgument, unknownOptionMessage } from "./args";
import { runLocalRenderCli } from "./input-output";
import { evaluateSnapshot } from "../evaluation/report.js";
import type { LocalRenderOptions } from "./local-render-options";
import { isMainModule } from "./main";

export interface RenderGapsCardFileResult {
  ok: boolean;
  inputPath: string;
  outputPath: string;
  fallback: boolean;
  error?: string;
}

export async function renderGapsCardFile(
  inputPath: string,
  outputPath: string,
  options: LocalRenderOptions = {}
): Promise<RenderGapsCardFileResult> {
  return renderLocalCard(inputPath, outputPath, options, {
    render(snapshot) {
      return renderSignalGapsCard(evaluateSnapshot(snapshot, options).gaps, options);
    },
    fallback: () => renderFallbackCard("Buildmarks couldn't generate project suggestions right now"),
    unknownError: "unknown gaps render failure"
  });
}

async function main(args: readonly string[]): Promise<void> {
  const parsed = parseArgs(args);
  if (parsed.ok === false) {
    console.error(parsed.message);
    console.error("Usage: bun src/cli/render-gaps-card.ts <profile.json> <output.svg>");
    process.exitCode = 2;
    return;
  }

  const result = await renderGapsCardFile(parsed.inputPath, parsed.outputPath);

  if (!result.ok) {
    console.error(`Buildmarks wrote fallback SVG: ${result.error ?? "unknown gaps render failure"}`);
    process.exitCode = 1;
    return;
  }

  console.log(`Buildmarks gaps SVG written: ${result.outputPath}`);
}

function parseArgs(args: readonly string[]):
  | { ok: true; inputPath: string; outputPath: string }
  | { ok: false; message: string } {
  const [inputPath, outputPath, ...extra] = args;

  if (inputPath === undefined || inputPath.trim() === "") {
    return { ok: false, message: "Profile JSON path is required." };
  }
  if (outputPath === undefined || outputPath.trim() === "") {
    return { ok: false, message: "Output SVG path is required." };
  }
  if (isOptionLikeArgument(inputPath)) {
    return { ok: false, message: unknownOptionMessage(inputPath) };
  }
  if (isOptionLikeArgument(outputPath)) {
    return { ok: false, message: unknownOptionMessage(outputPath) };
  }
  if (extra.length > 0) {
    return { ok: false, message: `Unexpected positional argument: ${extra[0]}` };
  }

  return { ok: true, inputPath, outputPath };
}

if (isMainModule(import.meta.url)) {
  await runLocalRenderCli(main, process.argv.slice(2));
}
