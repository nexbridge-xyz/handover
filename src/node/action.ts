// What .github/workflows/deposit.yml runs in the vendor's repository: it builds
// a release, seals it, and gives it to the custodians. Its input comes from
// environment variables that the workflow sets.
import { randomUUID } from "node:crypto";
import { appendFile, mkdir, writeFile } from "node:fs/promises";
import { basename, join } from "node:path";

import { sha256Hex, toHex } from "../bytes";
import { Escrow, Stage } from "../escrow";
import { TESTNET } from "../networks";
import { encodeBundle, sealRelease, type Bundle } from "../release";
import { HTTP } from "../transport";
import { buildRelease } from "./build";
import { exportCommit } from "./git";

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

/** GitHub signs the audience, which holds the hash of our statement. */
async function requestToken(audience: string): Promise<string> {
  const url = new URL(variable("ACTIONS_ID_TOKEN_REQUEST_URL"));
  url.searchParams.set("audience", audience);
  const authorization = `Bearer ${variable("ACTIONS_ID_TOKEN_REQUEST_TOKEN")}`;
  const response = await fetch(url, { headers: { authorization } });
  if (!response.ok) throw new Error(`GitHub did not give a token: ${response.status}`);
  return (await response.json()).value;
}

async function main(): Promise<void> {
  await checkAgreement();
  const commit = await exportCommit(variable("HANDOVER_SOURCE"), variable("HANDOVER_PATH", "."));
  console.log(`Building ${version} from commit ${commit.hash}`);
  const page = `${variable("GITHUB_SERVER_URL")}/${variable("GITHUB_REPOSITORY")}/actions/runs`;
  const run = `${page}/${variable("GITHUB_RUN_ID")}`;
  const options = { version, commit: commit.hash, run, recipe };
  const build = await withoutCommands(() => buildRelease(commit.directory, options));
  const { bundle, archive } = await sealRelease(escrow, agreement, build, requestToken);

  const file = basename(recipe.artifact);
  await save("software", { [file]: build.software });
  await save("deposit", { "bundle.json": encodeBundle(bundle), archive });
  await report(`Built and sealed ${version} for agreement ${agreement}.`);
  await report(`SHA-256 of ${file}, the file to ship: ${await sha256Hex(build.software)}`);
  await report(`SHA-256 of the encrypted source: ${toHex(bundle.sealed.release.archive_hash)}`);
  await sendToCustodians(bundle, archive);
}

/** What the vendor's commands print must not work as a command to GitHub. */
async function withoutCommands<T>(work: () => Promise<T>): Promise<T> {
  const token = randomUUID();
  console.log(`::stop-commands::${token}`);
  try {
    return await work();
  } finally {
    console.log(`::${token}::`);
  }
}

/** Writes files that the workflow keeps as an artifact. */
async function save(artifact: string, files: Record<string, string | Uint8Array>): Promise<void> {
  const directory = join(output, artifact);
  await mkdir(directory, { recursive: true });
  for (const [name, content] of Object.entries(files)) {
    await writeFile(join(directory, name), content);
  }
}

/** One custodian is enough: the others get everything from it. */
async function sendToCustodians(bundle: Bundle, archive: Uint8Array): Promise<void> {
  const { terms } = await escrow.agreement(agreement);
  // The demo's custodians have addresses that only work on the computer they run on.
  const isPublic = (service: string) => service.startsWith("https://");
  const services = (await escrow.services(terms.custodians)).filter(isPublic);
  let accepted = 0;
  for (const service of services) {
    try {
      await HTTP.send(service, bundle, archive);
      accepted++;
      await report(`${quoted(service)} has it.`);
    } catch (error) {
      await report(`${quoted(service)} did not take it: ${quoted((error as Error).message)}`);
    }
  }
  if (accepted) return;
  const advice = `Give the artifact \`handover-deposit-${agreement}\` of this run to a custodian.`;
  if (services.length) throw new Error(`No custodian has the release. ${advice}`);
  await report(`These custodians have no service on the internet. ${advice}`);
}

/** For text from a custodian, so that nobody takes it for ours. */
function quoted(text: string): string {
  return `\`${text.replace(/[^ -_a-~]/g, " ").slice(0, 200)}\``;
}

/** Shows a line in the log and on the page of the run. */
async function report(line: string): Promise<void> {
  console.log(line);
  const summary = process.env.GITHUB_STEP_SUMMARY;
  if (summary) await appendFile(summary, `${line}\n\n`);
}

try {
  await main();
} catch (error) {
  // GitHub shows this line on the page of the run.
  console.log(`::error::${(error as Error).message.replaceAll("\n", "%0A")}`);
  process.exitCode = 1;
}
