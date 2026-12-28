// `npm run verify`: checks what the README claims against testnet. It sends
// nothing and needs no keys of yours.
import { readFile } from "node:fs/promises";
import { styleText } from "node:util";

import { Address, rpc, TransactionBuilder } from "@stellar/stellar-sdk";

import { sha256Hex } from "./bytes";
import { Customer } from "./customer";
import { Escrow } from "./escrow";
import { Identity } from "./identity";
import { TESTNET } from "./networks";
import { buildFromPack, onThisComputer } from "./node/build";
import { checkProof, type Proof } from "./proof";

const read = (path: string) => readFile(new URL(`../${path}`, import.meta.url));
const recorded = (name: string) => read(`docs/recorded-run/${name}`);
const { agreement, contract, steps } = JSON.parse(String(await recorded("steps.json")));
const proof = JSON.parse(String(await recorded("proof.json")));
const escrow = new Escrow(TESTNET, TESTNET.contractId);

/** Which function of our contract a transaction called, if it succeeded. */
async function calledFunction(hash: string): Promise<string> {
  const response = await fetch(`${TESTNET.horizonUrl}/transactions/${hash}`);
  if (!response.ok) throw new Error(`Transaction ${hash} is not on testnet`);
  const { envelope_xdr, successful } = await response.json();
  const [operation] = TransactionBuilder.fromXDR(envelope_xdr, TESTNET.passphrase).operations;
  if (!successful || operation?.type !== "invokeHostFunction") throw new Error(`${hash} failed`);
  if (operation.func.type !== "hostFunctionTypeInvokeContract") throw new Error(`${hash} is no call`);
  const { contractAddress, functionName } = operation.func.invokeContract;
  if (Address.fromScAddress(contractAddress).toString() !== contract) {
    throw new Error(`${hash} called another contract`);
  }
  return String(functionName);
}

/** Compares a proof with the ledger and tells what GitHub signed. */
async function describeBuild(proof: Proof): Promise<string> {
  const { agreement, deposit, signatureChecked, statement } = await checkProof(escrow, proof);
  const { commit, recipe, run } = statement;
  const { repository, workflow } = agreement.terms.origin;
  return [
    signatureChecked
      ? "GitHub's signature is genuine, checked now"
      : "GitHub has replaced its key since. The custodians checked the signature before they confirmed",
    `confirmed on the ledger by ${deposit.confirmed.length} custodians`,
    `workflow ${workflow}`,
    `repository ${repository}, commit ${commit}, \`${recipe.build}\` in ${recipe.image}`,
    run,
  ].join("\n    ");
}

const checks: Record<string, () => Promise<string>> = {
  async "The contract on testnet is the one in this repository"() {
    const deployed = await new rpc.Server(TESTNET.rpcUrl).getContractWasmByContractId(
      TESTNET.contractId,
    );
    const [here, there] = [await read("wasm/handover.wasm"), deployed].map(sha256Hex);
    if ((await here) !== (await there)) throw new Error(`Its Wasm has SHA-256 ${await there}`);
    return `SHA-256 ${await here}`;
  },
  async "The transactions of the recorded run succeeded"() {
    const hashes = steps.flatMap(({ transaction }: { transaction?: string }) => transaction ?? []);
    const functions = await Promise.all([...new Set<string>(hashes)].map(calledFunction));
    return `agreement ${agreement}: ${functions.join(", ")}`;
  },
  async "GitHub built the release of that run and signed for it"() {
    if (proof.agreement !== agreement) throw new Error("The proof is for another run");
    return describeBuild(proof);
  },
  async "The customer can open its source, and it builds the very same program"() {
    const customer = new Customer(escrow, Identity.parse(String(await recorded("customer.identity"))));
    const source = await customer.recover(agreement, await recorded("archive"));
    const program = await sha256Hex(await buildFromPack(source, () => onThisComputer));
    const { artifact } = (await checkProof(escrow, proof)).statement;
    if (program !== artifact.sha256) throw new Error(`It builds a program with SHA-256 ${program}`);
    return `opened with the shares on the ledger, and built just now: SHA-256 ${program}`;
  },
  async "GitHub also built and signed a release of a private repository in another account"() {
    const outside = JSON.parse(String(await read("docs/outside-run/proof.json")));
    return `${await describeBuild(outside)} (private)`;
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
