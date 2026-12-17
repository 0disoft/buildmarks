import { readFile, writeFile } from "node:fs/promises";
import { migrateLegacyInput } from "../migration/legacy-v0.js";
import { isMainModule } from "./main.js";

async function main() {
  const [input, output] = process.argv.slice(2);
  if (!input || !output) throw new Error("Usage: migrate <legacy.json> <new-file.json>");
  const result = migrateLegacyInput(JSON.parse(await readFile(input, "utf8")));
  if ("status" in result) throw new Error(result.reason + " Recollect or supply the original profile.");
  await writeFile(output, JSON.stringify(result, null, 2) + "\n", { flag: "wx", mode: 0o600 });
}

if (isMainModule(import.meta.url)) main().catch(error => {
  console.error(error.message);
  process.exitCode = 1;
});
