// Encryption. Runs off chain, in Node and in the browser.
//
// Archive   AES-256-GCM. The key comes from HKDF-SHA256 over two secrets: one is
//           split among the custodians with Shamir's scheme, the other goes to
//           the customer. Neither side can open the archive without the other.
// Sealed    a message for one reader: X-Wing encapsulation (ML-KEM-768 with
//           X25519, 1120 bytes) | AES-256-GCM ciphertext | tag (16).
//
// The AES key and nonce of a sealed message come from HKDF-SHA256 over the
// X-Wing secret, with its context as `info`. A message that is moved to another
// agreement, archive or holder therefore does not open.
import { ml_kem768_x25519 as xwing } from "@noble/post-quantum/hybrid.js";
import { combine, split } from "shamir-secret-sharing";

import { concat, copy, randomBytes, type Bytes } from "./bytes";

export const SECRET_BYTES = 32;
/** What `lockArchive` makes for each custodian: a secret and its index. */
export const SHARE_BYTES = SECRET_BYTES + 1;
const NONCE_BYTES = 12;
const ENCAPSULATION_BYTES = 1120;

export interface EncryptionKeypair {
  publicKey: Bytes;
  secretKey: Bytes;
}

/** Something is not what it should be. Trying again does not help. */
export class VerificationError extends Error {}

export interface AgreementPlace {
  networkPassphrase: string;
  contractId: string;
  agreement: number;
}

/** What a sealed message belongs to, and who may read it. */
export interface SealContext extends AgreementPlace {
  /** SHA-256 of the encrypted archive, in hex. */
  archive: string;
  /** Address of the party whose part of the archive key this is. */
  holder: string;
}

export interface LockedArchive {
  archive: Bytes;
  /** One share for each custodian. */
  shares: Bytes[];
  customerPart: Bytes;
}

export function encryptionKeypair(secretKey: Uint8Array): EncryptionKeypair {
  const pair = xwing.keygen(secretKey);
  return { publicKey: copy(pair.publicKey), secretKey: copy(pair.secretKey) };
}

/** Encrypts under new secrets: any `threshold` shares and the customer's part open it. */
export async function lockArchive(
  content: Uint8Array,
  custodians: number,
  threshold: number,
): Promise<LockedArchive> {
  const custodiansSecret = randomBytes(SECRET_BYTES);
  const customerPart = randomBytes(SECRET_BYTES);
  return {
    archive: await encrypt(await archiveKey(custodiansSecret, customerPart), content),
    shares: (await split(custodiansSecret, custodians, threshold)).map(copy),
    customerPart,
  };
}

/** Fails if there are too few shares, or if a share, the customer's part or the archive is wrong. */
export async function unlockArchive(
  archive: Uint8Array,
  shares: Uint8Array[],
  customerPart: Uint8Array,
): Promise<Bytes> {
  try {
    return await decrypt(await archiveKey(await combine(shares), customerPart), archive);
  } catch (cause) {
    throw new VerificationError("These parts of the key do not open this archive", { cause });
  }
}

/** AES-256-GCM: nonce (12) | ciphertext | tag (16). */
export async function encrypt(key: Uint8Array, content: Uint8Array): Promise<Bytes> {
  const nonce = randomBytes(NONCE_BYTES);
  const aesKey = await importAesKey(key);
  return concat(
    nonce,
    new Uint8Array(await crypto.subtle.encrypt({ name: "AES-GCM", iv: nonce }, aesKey, copy(content))),
  );
}

export async function decrypt(key: Uint8Array, data: Uint8Array): Promise<Bytes> {
  const iv = copy(data.subarray(0, NONCE_BYTES));
  const ciphertext = copy(data.subarray(NONCE_BYTES));
  const aesKey = await importAesKey(key);
  return new Uint8Array(await crypto.subtle.decrypt({ name: "AES-GCM", iv }, aesKey, ciphertext));
}

export async function seal(
  message: Uint8Array,
  readerKey: Uint8Array,
  context: SealContext,
): Promise<Bytes> {
  const { cipherText, sharedSecret } = xwing.encapsulate(readerKey);
  const { key, iv } = await sealingKey(sharedSecret, context);
  const ciphertext = await crypto.subtle.encrypt({ name: "AES-GCM", iv }, key, copy(message));
  return concat(cipherText, new Uint8Array(ciphertext));
}

export async function open(
  sealed: Uint8Array,
  secretKey: Uint8Array,
  context: SealContext,
): Promise<Bytes> {
  try {
    const secret = xwing.decapsulate(sealed.subarray(0, ENCAPSULATION_BYTES), secretKey);
    return await openWithSecret(sealed, secret, context);
  } catch (cause) {
    const reason = "This was not sealed to this key for this purpose, or it was changed";
    throw new VerificationError(reason, { cause });
  }
}

/** `secret` is what the message's encapsulation holds for its reader. */
export async function openWithSecret(
  sealed: Uint8Array,
  secret: Uint8Array,
  context: SealContext,
): Promise<Bytes> {
  const { key, iv } = await sealingKey(secret, context);
  const ciphertext = copy(sealed.subarray(ENCAPSULATION_BYTES));
  return new Uint8Array(await crypto.subtle.decrypt({ name: "AES-GCM", iv }, key, ciphertext));
}

function archiveKey(custodiansSecret: Uint8Array, customerPart: Uint8Array): Promise<Bytes> {
  return hkdf(concat(custodiansSecret, customerPart), "handover archive v2", 32);
}

async function sealingKey(secret: Uint8Array, context: SealContext) {
  const info = JSON.stringify([
    "handover seal v3",
    context.networkPassphrase,
    context.contractId,
    context.agreement,
    context.archive,
    context.holder,
  ]);
  const material = await hkdf(secret, info, 32 + NONCE_BYTES);
  return { key: await importAesKey(material.subarray(0, 32)), iv: material.subarray(32) };
}

async function hkdf(secret: Uint8Array, info: string, bytes: number): Promise<Bytes> {
  const material = await crypto.subtle.importKey("raw", copy(secret), "HKDF", false, ["deriveBits"]);
  const parameters = {
    name: "HKDF",
    hash: "SHA-256",
    salt: new Uint8Array(),
    info: new TextEncoder().encode(info),
  };
  return new Uint8Array(await crypto.subtle.deriveBits(parameters, material, 8 * bytes));
}

function importAesKey(raw: Uint8Array): Promise<CryptoKey> {
  return crypto.subtle.importKey("raw", copy(raw), "AES-GCM", false, ["encrypt", "decrypt"]);
}
