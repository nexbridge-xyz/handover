// `npm run demo`: runs the scenario on testnet with throwaway keys.
//   --docker                      builds in a container without a network
//   --github <owner/repository>   has GitHub build and sign the release
//   --record                      keeps the run in docs/recorded-run
import { writeFile } from "node:fs/promises";
import { parseArgs, styleText } from "node:util";
import { fileURLToPath } from "node:url";

import { Keypair, rpc } from "@stellar/stellar-sdk";

import { Escrow } from "./escrow";
import { GITHUB } from "./evidence";
import { TESTNET } from "./networks";
import { buildFromPack, buildRelease, inContainer, onThisComputer } from "./node/build";
import { deployContract, isDeployed } from "./node/deploy";
import { githubBuildServer } from "./node/github";
import { startService } from "./node/service";
import { runScenario, type Outcome, type Step } from "./scenario";
import { standInBuildServer } from "./stand-in";
import { HTTP } from "./transport";

const EXAMPLE = fileURLToPath(new URL("../examples/billing-engine", import.meta.url));
const RELEASE = {
  version: "1.0.0",
  commit: "5ca1ab1e".repeat(5),
  run: "none, because the demo builds on this computer",
  recipe: {
    image:
      "node:22-alpine@sha256:83d923b3c7447fd998cbada9d918d67f64efc7375a104f4ce681f0e8cd496400",
    prepare: "",
    build: "node build.mjs",
    artifact: "dist/billing-engine.mjs",
  },
};

const { values: options } = parseArgs({
  options: {
    docker: { type: "boolean" },
    github: { type: "string" },
    record: { type: "boolean" },
  },
});
if (options.record && !options.github) throw new Error("--record needs --github");
const runner = options.docker ? inContainer : () => onThisComputer;
const steps: Step[] = [];

function print(step: Step): void {
  steps.push(step);
  const { actor, chapter, log, refusal, text, transaction } = step;
  if (chapter) console.log(`\n${styleText("bold", chapter)}`);
  console.log(`  ${styleText("cyan", actor)} ${text}`);
  if (refusal) console.log(`    ${styleText("yellow", `Refused: ${refusal}`)}`);
  if (log) console.log(`    ${styleText("dim", log)}`);
  if (transaction) {
    console.log(`    ${styleText("dim", `${TESTNET.explorerUrl}/tx/${transaction}`)}`);
  }
}

/** The recorded contract, or a new copy if a reset of testnet has removed it. */
async function findContract(): Promise<string> {
  if (await isDeployed(TESTNET, TESTNET.contractId)) return TESTNET.contractId;
  console.log("The recorded contract is gone, so this run puts its own copy on testnet.");
  const signer = Keypair.random();
  await new rpc.Server(TESTNET.rpcUrl).fundAddress(signer.publicKey());
  return deployContract(TESTNET, signer);
}

/** Keeps what the web page and `npm run verify` need to show and to check this run. */
async function record({ agreement, archive, customer, proof }: Outcome): Promise<void> {
  const recordedAt = new Date().toISOString();
  const files = {
    "steps.json": json({ network: TESTNET.name, contract, agreement, recordedAt, steps }),
    "proof.json": json(proof),
    "github-keys.json": json({ copiedAt: recordedAt, keys: await GITHUB.keys() }),
    archive,
    // Everyone may have the keys of a customer that was made up.
    "customer.identity": customer.toString(),
  };
  for (const [name, content] of Object.entries(files)) {
    await writeFile(new URL(`../docs/recorded-run/${name}`, import.meta.url), content);
  }
}

function json(value: object): string {
  // The page has the source that the customer opens anyway.
  return `${JSON.stringify(value, (key, part) => (key === "source" ? true : part), 2)}\n`;
}

console.log(`Runs on testnet and takes two to three minutes. Every party is played by a new key,
and the custodians' services run on this computer.`);
if (!options.github) {
  console.log("This program also builds and signs in GitHub's place. For a real build see the README.");
}
const contract = await findContract();
const outcome = await runScenario(TESTNET, contract, {
  transport: HTTP,
  serve: (custodian) => startService(custodian, { every: 3 }),
  buildServer: options.github
    ? await githubBuildServer(options.github)
    : await standInBuildServer(new Escrow(TESTNET, contract), () =>
        buildRelease(EXAMPLE, { ...RELEASE, runner }),
      ),
  rebuild: (source) => buildFromPack(source, runner),
  report: print,
});
console.log(`\nAgreement ${outcome.agreement} of ${TESTNET.explorerUrl}/contract/${contract}`);
if (options.record) await record(outcome);
