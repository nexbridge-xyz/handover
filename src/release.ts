// What the vendor's build server does with a release that it has built: it
// encrypts the source, seals the parts of the key, and has GitHub sign for it.
import { Buffer } from "buffer";

import { concat, fromBase64, fromHex, randomBytes, sha256, toBase64, toHex, type Bytes } from "./bytes";
import {
  encrypt,
  lockArchive,
  open,
  seal,
  SECRET_BYTES,
  type AgreementPlace,
  type SealContext,
} from "./envelope";
import type { Escrow } from "./escrow";
import {
  audience,
  sealedHash,
  STATEMENT_FORMAT,
  type Contents,
  type Recipe,
  type SealedRelease,
  type Statement,
} from "./evidence";
import type { Sealed } from "./generated/contract";
import type { Identity } from "./identity";

const BUNDLE_FORMAT = "handover bundle v1";

export interface Build {
  version: string;
  commit: string;
  run: string;
  recipe: Recipe;
  contents: Contents;
  /** The packed source that the software was built from. */
  source: Uint8Array;
  /** The file that the customer runs. */
  software: Uint8Array;
}

/** What the build server sends to the custodians, along with the archive. */
export interface Bundle {
  agreement: number;
  sealed: SealedRelease;
  /** The encrypted evidence. */
  evidence: Uint8Array;
}

/** `requestToken` returns a token signed by GitHub for the given audience. */
export async function sealRelease(
  escrow: Pick<Escrow, "agreement" | "profile" | "place">,
  agreement: number,
  build: Build,
  requestToken: (audience: string) => Promise<string>,
): Promise<{ bundle: Bundle; archive: Bytes }> {
  const { terms } = await escrow.agreement(agreement);
  const { custodians, customer, threshold } = terms;
  const place = escrow.place(agreement);
  const locked = await lockArchive(build.source, custodians.length, threshold);
  const archiveHash = await sha256(locked.archive);
  const evidenceKey = randomBytes(SECRET_BYTES);

  // Everyone who gets a part of the key can also read the evidence.
  const sealPart = async (part: Bytes, holder: string): Promise<Sealed> => {
    const { encryption_key } = await escrow.profile(holder);
    const context = { ...place, archive: toHex(archiveHash), holder };
    return {
      key_id: Buffer.from(await sha256(encryption_key)),
      data: Buffer.from(await seal(concat(part, evidenceKey), encryption_key, context)),
    };
  };
  const shares = await Promise.all(
    custodians.map(async (custodian, i) => ({
      commitment: Buffer.from(await sha256(locked.shares[i]!)),
      sealed: await sealPart(locked.shares[i]!, custodian),
    })),
  );
  const customer_part = await sealPart(locked.customerPart, customer);
  const release = {
    version: build.version,
    archive_hash: Buffer.from(archiveHash),
    evidence_hash: Buffer.alloc(32),
  };

  const statement: Statement = {
    format: STATEMENT_FORMAT,
    network: place.networkPassphrase,
    contract: place.contractId,
    agreement,
    version: build.version,
    archive: toHex(archiveHash),
    sealed: await sealedHash({ release, shares, customer_part }),
    commit: build.commit,
    run: build.run,
    recipe: build.recipe,
    artifact: { sha256: toHex(await sha256(build.software)), bytes: build.software.length },
    contents: build.contents,
  };
  const text = JSON.stringify(statement);
  const token = await requestToken(await audience(text));
  const plain = new TextEncoder().encode(JSON.stringify({ statement: text, token }));
  const evidence = await encrypt(evidenceKey, plain);
  release.evidence_hash = Buffer.from(await sha256(evidence));
  return {
    bundle: { agreement, sealed: { release, shares, customer_part }, evidence },
    archive: locked.archive,
  };
}

/** Opens a part of the archive key and the evidence key that was sealed with it. */
export async function openKeyPart(
  { key_id, data }: Sealed,
  identity: Identity,
  context: SealContext,
): Promise<{ part: Bytes; evidenceKey: Bytes }> {
  const { secretKey } = await identity.encryptionKey(key_id);
  const message = await open(data, secretKey, context);
  const partBytes = message.length - SECRET_BYTES;
  return { part: message.slice(0, partBytes), evidenceKey: message.slice(partBytes) };
}

export function encodeBundle({ agreement, sealed, evidence }: Bundle): string {
  const { release, shares, customer_part } = sealed;
  const encodeSealed = ({ key_id, data }: Sealed) => ({
    key_id: toHex(key_id),
    data: toBase64(data),
  });
  return JSON.stringify({
    format: BUNDLE_FORMAT,
    agreement,
    version: release.version,
    archive_hash: toHex(release.archive_hash),
    shares: shares.map((share) => ({
      commitment: toHex(share.commitment),
      sealed: encodeSealed(share.sealed),
    })),
    customer_part: encodeSealed(customer_part),
    evidence_hash: toHex(release.evidence_hash),
    evidence: toBase64(evidence),
  });
}

export function decodeBundle(text: string): Bundle {
  const hex = (value: string) => Buffer.from(fromHex(value));
  const decodeSealed = (sealed: { key_id: string; data: string }) => ({
    key_id: hex(sealed.key_id),
    data: Buffer.from(fromBase64(sealed.data)),
  });
  try {
    const json = JSON.parse(text);
    if (json.format !== BUNDLE_FORMAT) throw new Error(`The format is ${json.format}`);
    return {
      agreement: Number(json.agreement),
      sealed: {
        release: {
          version: String(json.version),
          archive_hash: hex(json.archive_hash),
          evidence_hash: hex(json.evidence_hash),
        },
        shares: json.shares.map((share: { commitment: string; sealed: never }) => ({
          commitment: hex(share.commitment),
          sealed: decodeSealed(share.sealed),
        })),
        customer_part: decodeSealed(json.customer_part),
      },
      evidence: fromBase64(json.evidence),
    };
  } catch (cause) {
    throw new Error("This is not a bundle from the build server", { cause });
  }
}

