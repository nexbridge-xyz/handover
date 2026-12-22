// `npm run real-program -- ach`: takes a program from docs/RECIPES.md through
// everything that happens to a deposit off the ledger. It packs and builds the
// program with the workflow's code, encrypts the pack, opens it like the customer
// after a release, and builds the program again. Needs Docker and a network.
import { execFileSync } from "node:child_process";
import { appendFile, mkdtemp, readFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";

import { sameBytes } from "../src/bytes";
import { lockArchive, unlockArchive } from "../src/envelope";
import type { Recipe } from "../src/evidence";
import { buildFromPack, buildRelease } from "../src/node/build";
import { exportCommit } from "../src/node/git";

const COLUMNS = [
  "Program",
  "In the commit",
  "Fetched by `prepare`",
  "Encrypted source",
  "Built file",
  "Time in the job",
  "Time to rebuild",
  "Same bytes again",
];

const name = process.argv[2];
const page = await readFile(new URL("../docs/RECIPES.md", import.meta.url), "utf8");
const section = page.split(/^## /m).find((part) => part.startsWith(`${name}:`));
if (!section) throw new Error(`docs/RECIPES.md has no recipe with the name ${name}`);
const [, repository, commit] = /(https:\/\/github\.com\/[^/]+\/[^/]+)\/tree\/([0-9a-f]{40})/.exec(section)!;

/** Reads as much YAML as the recipes use: single lines, and blocks after a `|`. */
function readRecipe(yaml: string): Recipe {
  const values = yaml.matchAll(/^(\w+): (?:\|\n((?: {2}.*\n)+)|(.*)\n)/gm);
  const entries = [...values].map(([, key, block, line]) => [key, block?.replace(/^ {2}/gm, "") ?? line]);
  return { prepare: "", ...Object.fromEntries(entries) };
}

async function checkout(): Promise<string> {
  const directory = await mkdtemp(join(tmpdir(), "real-program-"));
  const git = (...args: string[]) => execFileSync("git", ["-C", directory, ...args], { stdio: "inherit" });
  git("init", "--quiet");
  git("fetch", "--quiet", "--depth=1", repository!, commit!);
  git("checkout", "--quiet", "FETCH_HEAD");
  return directory;
}

async function timed<T>(work: Promise<T>): Promise<[T, string]> {
  const start = performance.now();
  return [await work, `${((performance.now() - start) / 60_000).toFixed(1)} min`];
}

const count = (value: number, unit: string) => `${value.toLocaleString("en-US")} ${unit}`;
const megabytes = (bytes: number) => count(Math.round(bytes / 1e5) / 10, "MB");

const recipe = readRecipe(/^```yaml\n(.*?)^```/ms.exec(section)![1]!);
const { directory, hash } = await exportCommit(await checkout());
const options = { version: "test", commit: hash, run: "", recipe };
const [build, buildTime] = await timed(buildRelease(directory, options));
const { archive, shares, customerPart } = await lockArchive(build.source, 3, 2);
const opened = await unlockArchive(archive, [shares[0]!, shares[2]!], customerPart);
const [again, rebuildTime] = await timed(buildFromPack(opened));

const { committed, prepared } = build.contents;
const lines = Object.values(committed.lines).reduce((sum, value) => sum + value, 0);
const row = [
  name,
  `${count(committed.files, "files")}, ${count(lines, "lines")}`,
  prepared.files ? `${count(prepared.files, "files")}, ${megabytes(prepared.bytes)}` : "nothing",
  megabytes(archive.length),
  megabytes(build.software.length),
  buildTime,
  rebuildTime,
  sameBytes(again, build.software) ? "yes" : "no",
];
const table = [COLUMNS, COLUMNS.map(() => "---"), row].map((cells) => `| ${cells.join(" | ")} |\n`).join("");
console.log(table);
if (process.env.GITHUB_STEP_SUMMARY) await appendFile(process.env.GITHUB_STEP_SUMMARY, table);
