// What a quantum computer would give to somebody who has copied the ledger: the
// X25519 half of every private key, worked out from the public key. The demo
// and the tests take that half from the reader itself.
import { x25519 } from "@noble/curves/ed25519.js";
import { sha3_256, shake256 } from "@noble/hashes/sha3.js";
import { ml_kem768 } from "@noble/post-quantum/ml-kem.js";

import { concat, randomBytes, type Bytes } from "./bytes";
import { openWithSecret, type EncryptionKeypair, type SealContext } from "./envelope";

const MLKEM_CIPHERTEXT_BYTES = 1088;
const MLKEM_PUBLIC_KEY_BYTES = 1184;

/**
 * Opens a sealed message with only some halves of the reader's key, and with a
 * guess for the secret of the other. This is X-Wing written out in its parts:
 * https://datatracker.ietf.org/doc/draft-connolly-cfrg-xwing-kem/
 */
export function openWithHalves(
  sealed: Uint8Array,
  { publicKey, secretKey }: EncryptionKeypair,
  known: ("ML-KEM-768" | "X25519")[],
  context: SealContext,
): Promise<Bytes> {
  const seeds = shake256(secretKey, { dkLen: 96 });
  const mlkemKey = ml_kem768.keygen(seeds.subarray(0, 64)).secretKey;
  const x25519Key = seeds.subarray(64);
  const mlkemCiphertext = sealed.subarray(0, MLKEM_CIPHERTEXT_BYTES);
  const x25519Ciphertext = sealed.subarray(MLKEM_CIPHERTEXT_BYTES, MLKEM_CIPHERTEXT_BYTES + 32);
  const secret = sha3_256(
    concat(
      known.includes("ML-KEM-768")
        ? ml_kem768.decapsulate(mlkemCiphertext, mlkemKey)
        : randomBytes(32),
      known.includes("X25519")
        ? x25519.getSharedSecret(x25519Key, x25519Ciphertext)
        : randomBytes(32),
      x25519Ciphertext,
      publicKey.subarray(MLKEM_PUBLIC_KEY_BYTES),
      new TextEncoder().encode("\\.//^\\"),
    ),
  );
  return openWithSecret(sealed, secret, context);
}
