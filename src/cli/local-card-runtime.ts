import { isOutputSafetyError } from "./output-errors.js";
import { readProfileSource, resolveFileSystem } from "./file-system";
import { throwIfCancelled } from "../shared/cancellation";
import { dirname } from "node:path";
import { assertInputNotReplaced } from "./input-output";
import { appendWriteFailure, resolveRequiredPath, tryWriteTextFile, writeTextFileAtomically } from "./write-output";
import { readAnalysisInput, type ObservationSnapshot } from "../snapshot/snapshot.js";
import type { LocalRenderOptions } from "./local-render-options";

interface LocalCard {
  render(snapshot: ObservationSnapshot): string;
  fallback(): string;
  unknownError: string;
}

export async function renderLocalCard(inputPath: string, outputPath: string, options: LocalRenderOptions, card: LocalCard) {
  throwIfCancelled(options.signal);
  const fs = resolveFileSystem(options.fileSystem);
  const resolvedInputPath = resolveRequiredPath(inputPath, "Profile JSON path");
  const resolvedOutputPath = resolveRequiredPath(outputPath, "Output SVG path");
  await assertInputNotReplaced(resolvedInputPath, [resolvedOutputPath], options);

  throwIfCancelled(options.signal);
  await fs.mkdir(dirname(resolvedOutputPath), { recursive: true });

  try {
    const rawInput = await readProfileSource(resolvedInputPath, options);
    throwIfCancelled(options.signal);
    const snapshot = readAnalysisInput(JSON.parse(rawInput));
    const svg = card.render(snapshot);

    await writeTextFileAtomically(resolvedOutputPath, svg, options);

    return {
      ok: true,
      inputPath: resolvedInputPath,
      outputPath: resolvedOutputPath,
      fallback: false
    };
  } catch (error) {
    if (isOutputSafetyError(error)) throw error;
    throwIfCancelled(options.signal);
    const message = error instanceof Error ? error.message : card.unknownError;
    const svg = card.fallback();
    const writeError = await tryWriteTextFile(resolvedOutputPath, svg, options);

    return {
      ok: false,
      inputPath: resolvedInputPath,
      outputPath: resolvedOutputPath,
      fallback: true,
      error: appendWriteFailure(message, "Fallback SVG", writeError)
    };
  }
}
