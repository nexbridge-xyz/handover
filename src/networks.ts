export const TESTNET = {
  name: "testnet",
  passphrase: "Test SDF Network ; September 2015",
  rpcUrl: "https://soroban-testnet.stellar.org",
  explorerUrl: "https://stellar.expert/explorer/testnet",
  /** The escrow contract. It has no owner and cannot be changed. */
  contractId: "CAHH7RVRGO6JSQB3XCZJZZBVFIK5V7K6OJVPMYU5OQAU3UOGAABSDEZV",
};

export type Network = Pick<typeof TESTNET, "passphrase" | "rpcUrl">;
