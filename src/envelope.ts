// Encryption. Runs off chain, in Node and in the browser.
//
// Archive   AES-256-GCM under a fresh random key: nonce (12) | ciphertext | tag (16).
// Key       split with Shamir's scheme into 33-byte shares.
// Share     sealed to its reader's X-Wing key (ML-KEM-768 with X25519):
//           encapsulation (1120) | AES-256-GCM ciphertext (33) | tag (16).
//
// The AES key and nonce of a sealed share come from HKDF-SHA256 over the X-Wing
// secret, with the share's context as `info`. A share moved to another
// agreement, deposit or reader therefore does not open.
import { ml_kem768_x25519 as xwing } from "@noble/post-quantum/hybrid.js";
import { combine, split } from "shamir-secret-sharing";

type Bytes = Uint8Array<ArrayBuffer>;

const NONCE_BYTES = 12;
const ENCAPSULATION_BYTES = 1120;
const text = new TextEncoder();

export interface EncryptionKeypair {
  publicKey: Bytes;
  /** 32 random bytes that the whole key is derived from. */
  secretKey: Bytes;
}

/** Where a share belongs and who may read it. */
export interface ShareContext {
  networkPassphrase: string;
  contractId: string;
  agreement: number;
  deposit: number;
  /** The custodian whose share this is. */
  custodian: string;
  /** The address the share is sealed to: the custodian, or later the customer. */
  reader: string;
}

export interface LockedArchive {
  archive: Bytes;
  /** One share for each custodian. */
  shares: Bytes[];
}

export function generateEncryptionKeypair(): EncryptionKeypair {
  return encryptionKeypair(randomBytes(32));
}

export function encryptionKeypair(secretKey: Uint8Array): EncryptionKeypair {
  const pair = xwing.keygen(secretKey);
  return { publicKey: copy(pair.publicKey), secretKey: copy(pair.secretKey) };
}

export async function sha256(data: Uint8Array): Promise<Bytes> {
  return new Uint8Array(await crypto.subtle.digest("SHA-256", copy(data)));
}

export function sameBytes(a: Uint8Array, b: Uint8Array): boolean {
  return a.length === b.length && a.every((byte, i) => byte === b[i]);
}

/** Encrypts an archive and splits its key: any `threshold` shares open it. */
export async function lockArchive(
  content: Uint8Array,
  custodians: number,
  threshold: number,
): Promise<LockedArchive> {
  const key = randomBytes(32);
  const nonce = randomBytes(NONCE_BYTES);
  const ciphertext = await crypto.subtle.encrypt(
    { name: "AES-GCM", iv: nonce },
    await aesKey(key, "encrypt"),
    copy(content),
  );
  return {
    archive: concat(nonce, new Uint8Array(ciphertext)),
    shares: (await split(key, custodians, threshold)).map(copy),
  };
}

/** Fails if there are too few shares, or if a share or the archive is wrong. */
export async function unlockArchive(archive: Uint8Array, shares: Uint8Array[]): Promise<Bytes> {
  try {
    const key = await aesKey(copy(await combine(shares)), "decrypt");
    const nonce = copy(archive.subarray(0, NONCE_BYTES));
    const ciphertext = copy(archive.subarray(NONCE_BYTES));
    return new Uint8Array(await crypto.subtle.decrypt({ name: "AES-GCM", iv: nonce }, key, ciphertext));
  } catch (cause) {
    throw new Error("These shares do not open this archive", { cause });
  }
}

export async function sealShare(
  share: Uint8Array,
  readerKey: Uint8Array,
  context: ShareContext,
): Promise<Bytes> {
  const { cipherText, sharedSecret } = xwing.encapsulate(readerKey);
  const { key, nonce } = await deriveKey(sharedSecret, context);
  const ciphertext = await crypto.subtle.encrypt({ name: "AES-GCM", iv: nonce }, key, copy(share));
  return concat(cipherText, new Uint8Array(ciphertext));
}

export async function openShare(
  sealed: Uint8Array,
  secretKey: Uint8Array,
  context: ShareContext,
): Promise<Bytes> {
  try {
    const encapsulation = sealed.subarray(0, ENCAPSULATION_BYTES);
    const ciphertext = copy(sealed.subarray(ENCAPSULATION_BYTES));
    const { key, nonce } = await deriveKey(xwing.decapsulate(encapsulation, secretKey), context);
    return new Uint8Array(await crypto.subtle.decrypt({ name: "AES-GCM", iv: nonce }, key, ciphertext));
  } catch (cause) {
    throw new Error("This share was not sealed to this key, or it was changed", { cause });
  }
}

async function deriveKey(secret: Uint8Array, context: ShareContext) {
  const info = text.encode(
    JSON.stringify([
      "handover share v1",
      context.networkPassphrase,
      context.contractId,
      context.agreement,
      context.deposit,
      context.custodian,
      context.reader,
    ]),
  );
  const material = await crypto.subtle.importKey("raw", copy(secret), "HKDF", false, ["deriveBits"]);
  const bits = await crypto.subtle.deriveBits(
    { name: "HKDF", hash: "SHA-256", salt: new Uint8Array(), info },
    material,
    8 * (32 + NONCE_BYTES),
  );
  return {
    key: await aesKey(new Uint8Array(bits, 0, 32), "encrypt", "decrypt"),
    nonce: new Uint8Array(bits, 32),
  };
}

function aesKey(raw: Bytes, ...usages: ("encrypt" | "decrypt")[]): Promise<CryptoKey> {
  return crypto.subtle.importKey("raw", raw, "AES-GCM", false, usages);
}

function randomBytes(length: number): Bytes {
  return crypto.getRandomValues(new Uint8Array(length));
}

function copy(bytes: Uint8Array): Bytes {
  return Uint8Array.from(bytes);
}

function concat(...parts: Uint8Array[]): Bytes {
  const joined = new Uint8Array(parts.reduce((length, part) => length + part.length, 0));
  let offset = 0;
  for (const part of parts) {
    joined.set(part, offset);
    offset += part.length;
  }
  return joined;
}
