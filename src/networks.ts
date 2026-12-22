export const TESTNET = {
  name: "testnet",
  passphrase: "Test SDF Network ; September 2015",
  rpcUrl: "https://soroban-testnet.stellar.org",
  explorerUrl: "https://stellar.expert/explorer/testnet",
  /** The escrow contract. It has no owner and cannot be changed. */
  contractId: "CDH2Q3PQ7D62F5VTHAGF2ORKHYR5HYJ6MWX6FW53JGQS5VBBXL6AJFVA",
};

export type Network = Pick<typeof TESTNET, "passphrase" | "rpcUrl">;
