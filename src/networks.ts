export const TESTNET = {
  name: "testnet",
  passphrase: "Test SDF Network ; September 2015",
  rpcUrl: "https://soroban-testnet.stellar.org",
  horizonUrl: "https://horizon-testnet.stellar.org",
  explorerUrl: "https://stellar.expert/explorer/testnet",
  /** The escrow contract. It has no owner and cannot be changed. */
  contractId: "CDEGWJ27YILBPKFMXCFOZBHA4W6WYQ53KYDUJG7MV42BBPB3R4X4CYCM",
};

export type Network = Pick<typeof TESTNET, "passphrase" | "rpcUrl">;
