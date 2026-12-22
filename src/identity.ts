// A party's own keys: ML-KEM-768 with X25519 to read what is sealed to it, and
// ML-DSA-65 to sign the replacement of its published keys.
import { ml_dsa65 } from "@noble/post-quantum/ml-dsa.js";
import { Address, hash, xdr } from "@stellar/stellar-sdk";
import { Buffer } from "buffer";

import { fromHex, randomBytes, sameBytes, sha256, toHex, type Bytes } from "./bytes";
import { encryptionKeypair, type EncryptionKeypair } from "./envelope";
import { Client, type Profile } from "./generated/contract";

const FORMAT = "handover identity v1";
/** `PROFILE_CONTEXT` in contracts/handover/src/lib.rs. */
const PROFILE_CONTEXT = new TextEncoder().encode("handover/profile/v1");

/** Two seeds of 32 bytes. The keys are derived from them. */
interface Seeds {
  encryption: Bytes;
  signing: Bytes;
}

/** Whose profile it is, and where. */
export interface ProfilePlace {
  networkPassphrase: string;
  contractId: string;
  owner: string;
}

export class Identity {
  /** `seeds[n - 1]` belongs to revision `n` of the published profile. */
  private constructor(private readonly seeds: Seeds[]) {}

  static generate(): Identity {
    return new Identity([newSeeds()]);
  }

  static parse(text: string): Identity {
    try {
      const { format, keys } = JSON.parse(text);
      if (format !== FORMAT || !keys.length) throw new Error(`The format is ${format}`);
      const seeds = keys.map((key: { encryption: string; signing: string }) => ({
        encryption: seed(key.encryption),
        signing: seed(key.signing),
      }));
      return new Identity(seeds);
    } catch (cause) {
      throw new Error("This is not an identity file", { cause });
    }
  }

  toString(): string {
    const keys = this.seeds.map(({ encryption, signing }) => ({
      encryption: toHex(encryption),
      signing: toHex(signing),
    }));
    return `${JSON.stringify({ format: FORMAT, keys }, null, 2)}\n`;
  }

  /**
   * An identity that has keys for this revision. The older ones stay in it,
   * because they still open what was sealed to them.
   */
  withRevision(revision: number): Identity {
    const missing = Math.max(0, revision - this.seeds.length);
    return new Identity([...this.seeds, ...Array.from({ length: missing }, newSeeds)]);
  }

  /** What the owner publishes as this revision of its profile. */
  profile(revision: number, service: string): Profile {
    const { encryption, signing } = this.revision(revision);
    return {
      revision,
      encryption_key: Buffer.from(encryptionKeypair(encryption).publicKey),
      signing_key: Buffer.from(ml_dsa65.keygen(signing).publicKey),
      service,
    };
  }

  /** Signs a new profile with the key of the revision before it. */
  signProfile(place: ProfilePlace, profile: Profile): Buffer {
    const { secretKey } = ml_dsa65.keygen(this.revision(profile.revision - 1).signing);
    const message = profileMessage(place, profile);
    return Buffer.from(ml_dsa65.sign(message, secretKey, { context: PROFILE_CONTEXT }));
  }

  /** The key pair whose public half has this SHA-256. */
  async encryptionKey(keyId: Uint8Array): Promise<EncryptionKeypair> {
    for (const { encryption } of this.seeds) {
      const pair = encryptionKeypair(encryption);
      if (sameBytes(keyId, await sha256(pair.publicKey))) return pair;
    }
    throw new Error("This was sealed to a key that is not in this identity file");
  }

  private revision(revision: number): Seeds {
    const seeds = this.seeds[revision - 1];
    if (!seeds) throw new Error(`This identity file has no keys for revision ${revision}`);
    return seeds;
  }
}

/** The same bytes as `profile_message` in contracts/handover/src/lib.rs. */
export function profileMessage(place: ProfilePlace, profile: Profile): Uint8Array {
  const { networkPassphrase, contractId, owner } = place;
  const rpcUrl = "https://unused.invalid";
  const { spec } = new Client({ contractId, networkPassphrase, rpcUrl });
  const message = xdr.ScVal.scvVec([
    xdr.ScVal.scvBytes(hash(Buffer.from(networkPassphrase))),
    new Address(contractId).toScVal(),
    ...spec.funcArgsToScVals("publish_profile", { owner, profile }),
  ]);
  return message.toXDR();
}

function newSeeds(): Seeds {
  return { encryption: randomBytes(32), signing: randomBytes(32) };
}

function seed(hex: string): Bytes {
  const bytes = fromHex(hex);
  if (bytes.length !== 32) throw new Error("A seed has 32 bytes");
  return bytes;
}
