// `npm run real-program -- <name>`: takes a program from docs/RECIPES.md through
// everything that happens to a deposit off the ledger. It packs and builds the
// program like the workflow, encrypts the pack, opens it like the customer, and
// builds the program again. Needs Docker and a network.
import { execFileSync } from "node:child_process";
import { appendFile, mkdtemp, readFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";

import { sha256Hex } from "../src/bytes";
import { lockArchive, unlockArchive } from "../src/envelope";
import type { Recipe } from "../src/evidence";
import { buildFromPack, buildRelease } from "../src/node/build";
import { exportCommit } from "../src/node/git";

const page = await readFile(new URL("../docs/RECIPES.md", import.meta.url), "utf8");
const name = process.argv[2] ?? "";
const section = page.split(/^## /m).find((part) => part.startsWith(`${name}:`));
if (!section) throw new Error(`docs/RECIPES.md has no recipe for ${name || "a program without a name"}`);
const [, repository, commit] = /https:\/\/github\.com\/([\w.-]+\/[\w.-]+)\/tree\/([\w.-]+)/.exec(section)!;
const recipe = readRecipe(/^```yaml\n(.*?)^```/ms.exec(section)![1]!);

/** Reads the few forms of YAML that this page uses. */
function readRecipe(yaml: string): Recipe {
  const values = yaml.matchAll(/^(\w+): (?:\|\n((?:  .*\n)+)|(.*)\n)/gm);
  const entries = [...values].map(([, key, lines, line]) => [key, lines?.replace(/^  /gm, "") ?? line]);
  return { prepare: "", ...Object.fromEntries(entries) };
}

async function checkout(): Promise<string> {
  const directory = await mkdtemp(join(tmpdir(), "real-program-"));
  const git = (...args: string[]) => execFileSync("git", ["-C", directory, ...args], { stdio: "inherit" });
  git("init", "--quiet");
  git("fetch", "--quiet", "--depth=1", `https://github.com/${repository}`, commit!);
  git("checkout", "--quiet", "FETCH_HEAD");
  return directory;
}

async function timed<T>(work: () => Promise<T>): Promise<[T, string]> {
  const start = performance.now();
  return [await work(), `${((performance.now() - start) / 60_000).toFixed(1)} min`];
}

const megabytes = (bytes: number) => `${(bytes / 1e6).toFixed(1)} MB`;
const count = (value: number) => value.toLocaleString("en-US");

const { directory, hash } = await exportCommit(await checkout());
const options = { version: commit!, commit: hash, run: "", recipe };
const [build, buildTime] = await timed(() => buildRelease(directory, options));
const { archive, shares, customerPart } = await lockArchive(build.source, 3, 2);
const opened = await unlockArchive(archive, [shares[0]!, shares[2]!], customerPart);
const [again, rebuildTime] = await timed(() => buildFromPack(opened));

if (process.env.KEEP) {
  const { writeFileSync } = await import("node:fs");
  writeFileSync("/tmp/first.bin", build.software);
  writeFileSync("/tmp/second.bin", again);
}
const { committed, prepared } = build.contents;
const lines = Object.values(committed.lines).reduce((sum, value) => sum + value, 0);
const isSame = (await sha256Hex(again)) === (await sha256Hex(build.software));
const row = [
  `${name}, commit ${hash}`,
  `${count(committed.files)} files, ${count(lines)} lines`,
  `${count(prepared.files)} files, ${megabytes(prepared.bytes)}`,
  megabytes(archive.length),
  `${recipe.artifact}, ${megabytes(build.software.length)}`,
  buildTime,
  rebuildTime,
  isSame ? "yes" : "no",
];
const heading = ["Program", "Committed", "Fetched", "Encrypted", "Built", "First time", "From the deposit", "Same bytes"];
const table = [heading, heading.map(() => "---"), row].map((cells) => `| ${cells.join(" | ")} |`).join("\n");
console.log(table);
if (process.env.GITHUB_STEP_SUMMARY) await appendFile(process.env.GITHUB_STEP_SUMMARY, `${table}\n`);
