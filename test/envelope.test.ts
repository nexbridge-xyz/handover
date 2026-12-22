import assert from "node:assert/strict";
import test from "node:test";

import { randomBytes } from "../src/bytes";
import {
  encryptionKeypair,
  lockArchive,
  open,
  seal,
  SHARE_BYTES,
  unlockArchive,
  type SealContext,
} from "../src/envelope";
import { openWithHalves } from "../src/quantum";

const SOURCE = new TextEncoder().encode("export const answer = 42;\n");
const CONTEXT: SealContext = {
  networkPassphrase: "Test SDF Network ; September 2015",
  contractId: "CONTRACT",
  agreement: 1,
  archive: "ab".repeat(32),
  holder: "CUSTODIAN",
};
const newKeypair = () => encryptionKeypair(randomBytes(32));

test("any two of three shares open the archive with the customer's part", async () => {
  const { archive, shares, customerPart } = await lockArchive(SOURCE, 3, 2);
  const [a, b, c] = shares as [Uint8Array, Uint8Array, Uint8Array];
  for (const pair of [[a, b], [a, c], [b, c], [a, b, c]]) {
    assert.deepEqual(await unlockArchive(archive, pair, customerPart), new Uint8Array(SOURCE));
  }
});

test("neither side opens the archive without the other", async () => {
  const { archive, shares, customerPart } = await lockArchive(SOURCE, 3, 2);
  const refused = /do not open this archive/;
  // All custodians together, without the customer.
  await assert.rejects(unlockArchive(archive, shares, new Uint8Array(32)), refused);
  await assert.rejects(unlockArchive(archive, shares, new Uint8Array()), refused);
  // The customer with too few custodians.
  await assert.rejects(unlockArchive(archive, shares.slice(0, 1), customerPart), refused);
  await assert.rejects(unlockArchive(archive, [shares[0]!, shares[0]!], customerPart), refused);
  await assert.rejects(unlockArchive(archive, [], customerPart), refused);
});

test("a changed archive does not open", async () => {
  const { archive, shares, customerPart } = await lockArchive(SOURCE, 2, 2);
  for (const position of [0, 20, archive.length - 1]) {
    const changed = Uint8Array.from(archive);
    changed[position]! ^= 1;
    await assert.rejects(unlockArchive(changed, shares, customerPart), /do not open/);
  }
});

test("every archive has its own key", async () => {
  const first = await lockArchive(SOURCE, 2, 2);
  const second = await lockArchive(SOURCE, 2, 2);
  assert.notDeepEqual(first.archive, second.archive);
  await assert.rejects(unlockArchive(first.archive, second.shares, second.customerPart));
});

test("a sealed message opens only for its reader and in its context", async () => {
  const reader = newKeypair();
  const message = randomBytes(SHARE_BYTES + 32);
  const sealed = await seal(message, reader.publicKey, CONTEXT);
  assert.equal(sealed.length, 1_201);
  assert.deepEqual(await open(sealed, reader.secretKey, CONTEXT), message);

  const refused = /not sealed to this key/;
  await assert.rejects(open(sealed, newKeypair().secretKey, CONTEXT), refused);
  const elsewhere: Partial<SealContext>[] = [
    { networkPassphrase: "Public Global Stellar Network ; September 2015" },
    { contractId: "OTHER" },
    { agreement: 2 },
    { archive: "cd".repeat(32) },
    { holder: "OTHER" },
  ];
  for (const change of elsewhere) {
    await assert.rejects(open(sealed, reader.secretKey, { ...CONTEXT, ...change }), refused);
  }
});

test("somebody who breaks either ML-KEM-768 or X25519 cannot open a sealed message", async () => {
  const reader = newKeypair();
  const message = randomBytes(64);
  const sealed = await seal(message, reader.publicKey, CONTEXT);
  assert.deepEqual(
    await openWithHalves(sealed, reader, ["ML-KEM-768", "X25519"], CONTEXT),
    message,
  );
  await assert.rejects(openWithHalves(sealed, reader, ["X25519"], CONTEXT));
  await assert.rejects(openWithHalves(sealed, reader, ["ML-KEM-768"], CONTEXT));
});

test("a changed sealed message does not open", async () => {
  const reader = newKeypair();
  const sealed = await seal(randomBytes(64), reader.publicKey, CONTEXT);
  // In the ML-KEM ciphertext, the X25519 key, the AES ciphertext and the tag.
  for (const position of [0, 1_100, 1_130, sealed.length - 1]) {
    const changed = Uint8Array.from(sealed);
    changed[position]! ^= 1;
    await assert.rejects(open(changed, reader.secretKey, CONTEXT), /not sealed to this key/);
  }
  await assert.rejects(open(sealed.subarray(0, 100), reader.secretKey, CONTEXT));
});
