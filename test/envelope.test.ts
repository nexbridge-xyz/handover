import assert from "node:assert/strict";
import { test } from "node:test";

import {
  encryptionKeypair,
  generateEncryptionKeypair,
  lockArchive,
  openShare,
  sealShare,
  unlockArchive,
  type ShareContext,
} from "../src/envelope";

const SOURCE = new TextEncoder().encode("fn main() {}");

const CONTEXT: ShareContext = {
  networkPassphrase: "Test SDF Network ; September 2015",
  contractId: "CONTRACT",
  agreement: 1,
  deposit: 1,
  custodian: "CUSTODIAN",
  reader: "CUSTODIAN",
};

test("any two of three shares open the archive", async () => {
  const { archive, shares } = await lockArchive(SOURCE, 3, 2);
  for (const pair of [[0, 1], [0, 2], [1, 2]]) {
    const opened = await unlockArchive(archive, pair.map((i) => shares[i]!));
    assert.deepEqual(opened, SOURCE);
  }
});

test("one share, a wrong share or a changed archive opens nothing", async () => {
  const { archive, shares } = await lockArchive(SOURCE, 3, 2);
  const other = await lockArchive(SOURCE, 3, 2);
  await assert.rejects(unlockArchive(archive, [shares[0]!]));
  await assert.rejects(unlockArchive(archive, [shares[0]!, other.shares[1]!]));
  archive[20]! ^= 1;
  await assert.rejects(unlockArchive(archive, shares));
});

test("a sealed share opens only with its reader's key", async () => {
  const reader = generateEncryptionKeypair();
  const share = crypto.getRandomValues(new Uint8Array(33));
  const sealed = await sealShare(share, reader.publicKey, CONTEXT);
  assert.equal(sealed.length, 1_169);
  assert.deepEqual(await openShare(sealed, reader.secretKey, CONTEXT), share);
  await assert.rejects(openShare(sealed, generateEncryptionKeypair().secretKey, CONTEXT));
});

test("a sealed share opens only in its own place", async () => {
  const reader = generateEncryptionKeypair();
  const sealed = await sealShare(new Uint8Array(33), reader.publicKey, CONTEXT);
  const elsewhere: Partial<ShareContext>[] = [
    { networkPassphrase: "Public Global Stellar Network ; September 2015" },
    { contractId: "OTHER" },
    { agreement: 2 },
    { deposit: 2 },
    { custodian: "OTHER" },
    { reader: "CUSTOMER" },
  ];
  for (const change of elsewhere) {
    await assert.rejects(openShare(sealed, reader.secretKey, { ...CONTEXT, ...change }));
  }
});

test("either half of the sealed key being changed stops the share from opening", async () => {
  const reader = generateEncryptionKeypair();
  const sealed = await sealShare(new Uint8Array(33), reader.publicKey, CONTEXT);
  for (const position of [0 /* ML-KEM-768 */, 1_100 /* X25519 */]) {
    const changed = Uint8Array.from(sealed);
    changed[position]! ^= 1;
    await assert.rejects(openShare(changed, reader.secretKey, CONTEXT));
  }
});

test("a keypair is restored from its 32 secret bytes", () => {
  const original = generateEncryptionKeypair();
  assert.equal(original.secretKey.length, 32);
  assert.deepEqual(encryptionKeypair(original.secretKey), original);
});
