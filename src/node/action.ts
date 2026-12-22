// What .github/workflows/deposit.yml runs in the vendor's repository: it builds
// a release, seals it, and gives it to the custodians. Its input comes from
// environment variables that the workflow sets.
import { execFile } from "node:child_process";
import { appendFile, mkdir, mkdtemp, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { basename, join } from "node:path";
import { promisify } from "node:util";

import { sha256Hex, toHex } from "../bytes";
import { Escrow, Stage } from "../escrow";
import { TESTNET } from "../networks";
import { encodeBundle, sealRelease } from "../release";
import { HTTP } from "../transport";
import { buildRelease } from "./build";

const run = promisify(execFile);

function variable(name: string, fallback?: string): string {
  const value = process.env[name]?.trim() || fallback;
  if (value === undefined) throw new Error(`${name} is not set`);
  return value;
}

const agreement = Number(variable("HANDOVER_AGREEMENT"));
const version = variable("HANDOVER_VERSION");
const output = variable("HANDOVER_OUTPUT");
const recipe = {
  image: variable("HANDOVER_IMAGE"),
  prepare: variable("HANDOVER_PREPARE", ""),
  build: variable("HANDOVER_BUILD"),
  artifact: variable("HANDOVER_ARTIFACT"),
};
const escrow = new Escrow(TESTNET, variable("HANDOVER_CONTRACT", TESTNET.contractId));

/** Finds mistakes that would only show after a long build. */
async function checkAgreement(): Promise<void> {
  const [{ terms }, stage] = await Promise.all([
    escrow.agreement(agreement),
    escrow.stage(agreement),
  ]);
  if (stage === Stage.Proposed) throw new Error("The vendor has not accepted this agreement yet");
  if (stage >= Stage.Released) throw new Error("This agreement has ended or was released");
  const repository = variable("GITHUB_REPOSITORY_ID");
  if (String(terms.origin.repository) !== repository) {
    throw new Error(
      `Agreement ${agreement} is for repository ${terms.origin.repository}, and this is ${repository}`,
    );
  }
  const workflow = variable("HANDOVER_WORKFLOW");
  if (terms.origin.workflow !== workflow) {
    throw new Error(`The agreement names ${terms.origin.workflow}, and this is ${workflow}`);
  }
}

/** Copies the files of the commit, without the history. Returns the directory. */
async function exportCommit(checkout: string, path: string): Promise<string> {
  const directory = await mkdtemp(join(tmpdir(), "handover-source-"));
  const archive = `${directory}.tar`;
  const tree = path === "." ? "HEAD" : `HEAD:${path}`;
  await run("git", ["-C", checkout, "archive", "--format=tar", "-o", archive, tree]);
  await run("tar", ["-xf", archive, "-C", directory]);
  return directory;
}

/** GitHub signs the audience, which holds the hash of our statement. */
async function requestToken(audience: string): Promise<string> {
  const url = new URL(variable("ACTIONS_ID_TOKEN_REQUEST_URL"));
  url.searchParams.set("audience", audience);
  const authorization = `Bearer ${variable("ACTIONS_ID_TOKEN_REQUEST_TOKEN")}`;
  const response = await fetch(url, { headers: { authorization } });
  if (!response.ok) throw new Error(`GitHub did not give a token: ${response.status}`);
  return (await response.json()).value;
}

await checkAgreement();
const checkout = variable("HANDOVER_SOURCE");
const commit = (await run("git", ["-C", checkout, "rev-parse", "HEAD"])).stdout.trim();
const source = await exportCommit(checkout, variable("HANDOVER_PATH", "."));
console.log(`Building ${version} from commit ${commit}`);
const build = await buildRelease(source, { version, commit, recipe });
const { bundle, archive } = await sealRelease(escrow, agreement, build, requestToken);

const software = join(output, "software", basename(recipe.artifact));
await mkdir(join(output, "software"), { recursive: true });
await mkdir(join(output, "deposit"), { recursive: true });
await writeFile(software, build.software);
await writeFile(join(output, "deposit", "bundle.json"), encodeBundle(bundle));
await writeFile(join(output, "deposit", "archive"), archive);
await report([
  `Built and sealed ${version} for agreement ${agreement}.`,
  `SHA-256 of ${basename(recipe.artifact)}, the file to ship: ${await sha256Hex(build.software)}`,
  `SHA-256 of the encrypted source: ${toHex(bundle.sealed.release.archive_hash)}`,
]);

const { terms } = await escrow.agreement(agreement);
const services = await escrow.services(terms.custodians);
let accepted = 0;
for (const service of services) {
  const problem = await HTTP.send(service, bundle, archive).then(
    () => void accepted++,
    (error: Error) => error,
  );
  await report([problem ? `${service} refused it: ${problem.message}` : `${service} has it.`]);
}
if (!accepted) {
  await report([
    "No custodian has it yet. Give the workflow's artifact `handover-deposit` to one of them.",
  ]);
  if (services.length) process.exitCode = 1;
}

async function report(lines: string[]): Promise<void> {
  for (const line of lines) console.log(line);
  const summary = process.env.GITHUB_STEP_SUMMARY;
  if (summary) await appendFile(summary, `${lines.join("\n\n")}\n\n`);
}
