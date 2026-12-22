// `npm run verify`: checks what the README claims against testnet. It sends
// nothing and needs no keys.
import { existsSync } from "node:fs";
import { readFile } from "node:fs/promises";
import { fileURLToPath } from "node:url";
import { styleText } from "node:util";

import { Address, rpc, TransactionBuilder } from "@stellar/stellar-sdk";

import { sha256Hex } from "./bytes";
import { Escrow } from "./escrow";
import { TESTNET } from "./networks";
import { buildRelease, onThisComputer } from "./node/build";
import { checkProof, type Proof } from "./proof";

const file = (path: string) => new URL(`../${path}`, import.meta.url);
const evidence = JSON.parse(await readFile(file("docs/evidence.json"), "utf8"));
const transactions: string[] = evidence.steps.flatMap(
  ({ transaction }: { transaction?: string }) => transaction ?? [],
);

/** Which function of our contract a transaction called, if it succeeded. */
async function calledFunction(hash: string): Promise<string> {
  const response = await fetch(`${TESTNET.horizonUrl}/transactions/${hash}`);
  if (!response.ok) throw new Error(`Transaction ${hash} is not on testnet`);
  const { envelope_xdr, successful } = await response.json();
  const [operation] = TransactionBuilder.fromXDR(envelope_xdr, TESTNET.passphrase).operations;
  if (!successful || operation?.type !== "invokeHostFunction") throw new Error(`${hash} failed`);
  if (operation.func.type !== "hostFunctionTypeInvokeContract") throw new Error(`${hash} is no call`);
  const { contractAddress, functionName } = operation.func.invokeContract;
  if (Address.fromScAddress(contractAddress).toString() !== evidence.contract) {
    throw new Error(`${hash} called another contract`);
  }
  return String(functionName);
}

const checks: Record<string, () => Promise<string>> = {
  async "The contract on testnet is the one in this repository"() {
    const deployed = await new rpc.Server(TESTNET.rpcUrl).getContractWasmByContractId(
      TESTNET.contractId,
    );
    const [here, there] = [await readFile(file("wasm/handover.wasm")), deployed].map(sha256Hex);
    if ((await here) !== (await there)) throw new Error(`Its Wasm has SHA-256 ${await there}`);
    return `SHA-256 ${await here}`;
  },
  async "The transactions in docs/evidence.json succeeded"() {
    const functions = await Promise.all([...new Set(transactions)].map(calledFunction));
    return functions.join(", ");
  },
  async "GitHub built a deposit and signed for it"() {
    if (!existsSync(file("docs/github-build.json"))) throw new Error("There is no record of one");
    const proof: Proof = JSON.parse(await readFile(file("docs/github-build.json"), "utf8"));
    const escrow = new Escrow(TESTNET, TESTNET.contractId);
    const { agreement, deposit, signatureChecked, statement } = await checkProof(escrow, proof);
    const { artifact, commit, recipe } = statement;
    const example = fileURLToPath(file("examples/billing-engine"));
    const here = await buildRelease(example, { ...statement, runner: () => onThisComputer });
    if ((await sha256Hex(here.software)) !== artifact.sha256) {
      throw new Error("The example builds to another file here than on GitHub");
    }
    return [
      `agreement ${proof.agreement}, deposit ${proof.deposit}, confirmed by ${deposit.confirmed.length}`,
      signatureChecked
        ? "GitHub's signature is genuine, checked now"
        : "GitHub has replaced its key since. The custodians checked the signature before they confirmed",
      `workflow ${agreement.terms.origin.workflow}`,
      `commit ${commit}, \`${recipe.build}\` in ${recipe.image}`,
      `the same build here gives the same file, SHA-256 ${artifact.sha256}`,
      statement.run,
    ].join("\n    ");
  },
};

for (const [claim, check] of Object.entries(checks)) {
  try {
    console.log(`${styleText("green", "✓")} ${claim}\n    ${await check()}`);
  } catch (error) {
    console.log(`${styleText("red", "✗")} ${claim}\n    ${(error as Error).message}`);
    process.exitCode = 1;
  }
}
