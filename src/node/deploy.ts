import { readFile } from "node:fs/promises";

import { hash, Operation, rpc, TransactionBuilder, type Keypair } from "@stellar/stellar-sdk";

import { Client } from "../generated/contract";
import type { Network } from "../networks";

const WASM = new URL("../../wasm/handover.wasm", import.meta.url);

/** Puts a new copy of the contract on the network. Returns its address. */
export async function deployContract(network: Network, signer: Keypair): Promise<string> {
  const { passphrase: networkPassphrase, rpcUrl } = network;
  const wasm = await readFile(WASM);
  const server = new rpc.Server(rpcUrl);
  const upload = new TransactionBuilder(await server.getAccount(signer.publicKey()), {
    fee: "1000000",
    networkPassphrase,
  })
    .addOperation(Operation.uploadContractWasm({ wasm }))
    .setTimeout(60)
    .build();
  const prepared = await server.prepareTransaction(upload);
  prepared.sign(signer);
  const { status } = await server.pollTransaction((await server.sendTransaction(prepared)).hash);
  if (status !== "SUCCESS") throw new Error(`The upload failed: ${status}`);
  const deployment = await Client.deploy({
    networkPassphrase,
    rpcUrl,
    publicKey: signer.publicKey(),
    signTransaction: signer,
    wasmHash: Buffer.from(hash(wasm)).toString("hex"),
  });
  return (await deployment.signAndSend()).result.options.contractId;
}

/** Whether the network has a contract at this address. */
export async function isDeployed(network: Network, contractId: string): Promise<boolean> {
  const server = new rpc.Server(network.rpcUrl);
  return server.getContractWasmByContractId(contractId).then(
    () => true,
    (error) => {
      if (error?.code === 404) return false;
      throw error;
    },
  );
}
