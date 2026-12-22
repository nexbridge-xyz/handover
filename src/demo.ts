// `npm run demo`: runs the scenario on testnet with throwaway keys.
//   --docker   builds in a container without a network, like the workflow does
//   --record   writes the steps to docs/evidence.json
import { writeFile } from "node:fs/promises";
import { parseArgs, styleText } from "node:util";
import { fileURLToPath } from "node:url";

import { Keypair, rpc } from "@stellar/stellar-sdk";

import { TESTNET } from "./networks";
import { buildFromPack, buildRelease, inContainer, onThisComputer } from "./node/build";
import { deployContract, isDeployed } from "./node/deploy";
import { startService } from "./node/service";
import { runScenario, type Step } from "./scenario";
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
  options: { docker: { type: "boolean" }, record: { type: "boolean" } },
});
const runner = options.docker ? inContainer : () => onThisComputer;
const steps: Step[] = [];

function print(step: Step): void {
  steps.push(step);
  const { actor, chapter, refusal, text, transaction } = step;
  if (chapter) console.log(`\n${styleText("bold", chapter)}`);
  console.log(`  ${styleText("cyan", actor)} ${text}`);
  if (refusal) console.log(`    ${styleText("yellow", `Refused: ${refusal}`)}`);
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

console.log(`Runs on testnet and takes two to three minutes. Every party is played by a new key.
The custodians' services run on this computer, and this program signs the
build's statement in GitHub's place. For a real build see the README.`);
const contractId = await findContract();
const { agreement } = await runScenario(TESTNET, contractId, {
  transport: HTTP,
  serve: (custodian) => startService(custodian, { every: 3 }),
  build: () => buildRelease(EXAMPLE, { ...RELEASE, runner }),
  rebuild: (source) => buildFromPack(source, runner),
  report: print,
});
console.log(`\nAgreement ${agreement} of ${TESTNET.explorerUrl}/contract/${contractId}`);

if (options.record) {
  const recordedAt = new Date().toISOString();
  const evidence = { network: TESTNET.name, recordedAt, contract: contractId, agreement, steps };
  // The web page plays this file, and has the source that was opened anyway.
  const text = JSON.stringify(evidence, (key, value) => (key === "source" ? true : value), 2);
  await writeFile(new URL("../docs/evidence.json", import.meta.url), `${text}\n`);
  console.log("Wrote docs/evidence.json");
}
