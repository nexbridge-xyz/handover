// Proof that a deposit builds, for people who may not read the source.
//
// GitHub gives a job a signed token (OpenID Connect) that says which repository
// it runs for and which reusable workflow it runs, down to the commit. The job
// chooses the token's audience. Ours is the hash of a statement about the
// deposit, so GitHub's signature covers the statement: this workflow, at this
// commit, on GitHub's own machine, built this archive for this agreement.
//
// Statement and token go to the custodians and the customer in an encrypted
// file, because they name the vendor's repository. The ledger holds its hash.
import { fromBase64, sameBytes, sha256, sha256Hex, toHex } from "./bytes";
import { decrypt, VerificationError, type AgreementPlace } from "./envelope";
import type { Deposit, Origin } from "./generated/contract";

export const STATEMENT_FORMAT = "handover statement v1";
const HOUR = 3_600;
/** How old a build may be when it is deposited, in seconds. */
const MAX_BUILD_AGE = 7 * 24 * HOUR;

/** How the archive is built. */
export interface Recipe {
  /** A Docker Official Image with its digest, such as `node:22-alpine@sha256:…`. */
  image: string;
  /** Ran with network access before the archive was made. May be empty. */
  prepare: string;
  /** Ran without network access, from the archive alone. */
  build: string;
  /** Path of the file that the build makes and the customer runs. */
  artifact: string;
}

/** Some files of the archive, described for people who may not read them. */
export interface FileSummary {
  files: number;
  bytes: number;
  /** Lines of text by file extension. */
  lines: Record<string, number>;
  binary: { files: number; bytes: number };
}

export interface Contents {
  /** Files of the vendor's commit. */
  committed: FileSummary;
  /** Files that `prepare` added or changed, such as dependencies. */
  prepared: FileSummary;
}

export interface Statement {
  format: typeof STATEMENT_FORMAT;
  network: string;
  contract: string;
  agreement: number;
  version: string;
  /** SHA-256 of the encrypted archive, in hex like the other hashes here. */
  archive: string;
  /** Covers every sealed part of the key: see `sealedHash`. */
  sealed: string;
  commit: string;
  /** The page of the run on GitHub, which shows the log. */
  run: string;
  recipe: Recipe;
  artifact: { sha256: string; bytes: number };
  contents: Contents;
}

export interface Evidence {
  /** The statement's exact text, because its hash is what GitHub signed. */
  statement: string;
  token: string;
}

/** Whoever signs the tokens: GitHub, or a stand-in for tests and the demo. */
export interface Issuer {
  url: string;
  keys(): Promise<JsonWebKey[]>;
}

export const GITHUB: Issuer = {
  url: "https://token.actions.githubusercontent.com",
  async keys() {
    const response = await fetch(`${GITHUB.url}/.well-known/jwks`);
    if (!response.ok) throw new Error(`GitHub's keys are not available: ${response.status}`);
    return (await response.json()).keys;
  },
};

/** What the build server makes and the contract's `deposit` takes. */
export type SealedRelease = Pick<Deposit, "release" | "shares" | "customer_part">;

/** What the evidence has to match. */
export interface Expected {
  place: AgreementPlace;
  origin: Origin;
  sealed: SealedRelease;
  /** Unix time of the deposit, or now if it is not on the ledger yet. */
  time: number;
}

export async function audience(statement: string): Promise<string> {
  return `handover:${await sha256Hex(statement)}`;
}

/** SHA-256 over all sealed parts of the key and their commitments, in hex. */
export async function sealedHash({ shares, customer_part }: SealedRelease): Promise<string> {
  const parts = [
    ...shares.map(({ commitment, sealed }) => [commitment, sealed.key_id, sealed.data]),
    [customer_part.key_id, customer_part.data],
  ];
  return sha256Hex(JSON.stringify(parts.map((part) => part.map(toHex))));
}

/** Covers all of a release, so that a spoiled copy of it has another hash. */
export async function releaseHash(sealed: SealedRelease): Promise<string> {
  const { version, archive_hash, evidence_hash } = sealed.release;
  const parts = [version, toHex(archive_hash), toHex(evidence_hash), await sealedHash(sealed)];
  return sha256Hex(JSON.stringify(parts));
}

/**
 * Returns the statement about a deposit if GitHub signed it and it matches the
 * deposit in every respect. Otherwise throws the first reason why not.
 */
export async function verifyEvidence(
  file: Uint8Array,
  key: Uint8Array,
  expected: Expected,
  issuer: Issuer,
): Promise<Statement> {
  const { text, token } = await openEvidence(file, key, expected);
  checkClaims(await verifyToken(token, issuer), expected, issuer, await audience(text));
  return matchingStatement(text, expected);
}

export interface Checked {
  statement: Statement;
  /** False if the issuer no longer publishes the key that signed the statement. */
  signatureChecked: boolean;
}

/**
 * The same for a deposit that enough custodians have confirmed, even years
 * later. If GitHub has replaced its key by then, their word has to do: they
 * checked the signature before they confirmed.
 */
export async function verifyConfirmed(
  file: Uint8Array,
  key: Uint8Array,
  expected: Expected,
  issuer: Issuer,
): Promise<Checked> {
  try {
    const statement = await verifyEvidence(file, key, expected, issuer);
    return { statement, signatureChecked: true };
  } catch (error) {
    if (!(error instanceof UnknownKeyError)) throw error;
    const { text } = await openEvidence(file, key, expected);
    return { statement: await matchingStatement(text, expected), signatureChecked: false };
  }
}

/** The issuer does not publish the key that signed a token, or no longer. */
class UnknownKeyError extends VerificationError {}

async function openEvidence(
  file: Uint8Array,
  key: Uint8Array,
  { sealed }: Expected,
): Promise<{ text: string; token: string }> {
  if (!sameBytes(sealed.release.evidence_hash, await sha256(file))) {
    throw new VerificationError("The evidence is not the file that was deposited");
  }
  try {
    const evidence: Evidence = JSON.parse(new TextDecoder().decode(await decrypt(key, file)));
    return { text: String(evidence.statement), token: String(evidence.token) };
  } catch (cause) {
    throw new VerificationError("The evidence does not open", { cause });
  }
}

interface Claims {
  iss: string;
  aud: string;
  iat: number;
  repository_id: string;
  job_workflow_ref: string;
  job_workflow_sha: string;
  runner_environment: string;
}

async function verifyToken(token: string, issuer: Issuer): Promise<Claims> {
  const [header, payload, signature, ...rest] = token.split(".");
  if (!header || !payload || !signature || rest.length) throw new VerificationError("The token is malformed");
  const { alg, kid } = decodeJson(header);
  // Never let a token choose its own algorithm.
  if (alg !== "RS256") throw new VerificationError(`The token is signed with ${alg} instead of RS256`);
  const jwk = (await issuer.keys()).find((key) => (key as { kid?: string }).kid === kid);
  if (!jwk) throw new UnknownKeyError("The token's issuer does not publish the key that signed it");
  const algorithm = { name: "RSASSA-PKCS1-v1_5", hash: "SHA-256" };
  const { kty, n, e } = jwk;
  const key = await crypto.subtle.importKey("jwk", { kty, n, e }, algorithm, false, ["verify"]);
  const signed = new TextEncoder().encode(`${header}.${payload}`);
  if (!(await crypto.subtle.verify(algorithm, key, fromBase64(signature), signed))) {
    throw new VerificationError("The token's signature is wrong");
  }
  return decodeJson(payload);
}

function checkClaims(
  claims: Claims,
  { origin, time }: Expected,
  issuer: Issuer,
  expectedAudience: string,
): void {
  const commit = origin.workflow.split("@")[1];
  expectEqual("issuer", claims.iss, issuer.url);
  expectEqual("audience", claims.aud, expectedAudience);
  expectEqual("repository", claims.repository_id, String(origin.repository));
  expectEqual("workflow", claims.job_workflow_ref, origin.workflow);
  expectEqual("workflow commit", claims.job_workflow_sha, commit);
  // The vendor could change what happens on a machine of its own.
  expectEqual("runner", claims.runner_environment, "github-hosted");
  // The token is used as a signature, so it does not matter that it expires
  // within minutes. The ledger shows when the evidence existed.
  const age = time - claims.iat;
  if (!(age > -HOUR && age < MAX_BUILD_AGE)) {
    throw new VerificationError("The release was not built within the week before it was deposited");
  }
}

async function matchingStatement(text: string, { place, sealed }: Expected): Promise<Statement> {
  const statement: Statement = JSON.parse(text);
  expectEqual("format", statement.format, STATEMENT_FORMAT);
  expectEqual("network", statement.network, place.networkPassphrase);
  expectEqual("contract", statement.contract, place.contractId);
  expectEqual("agreement", statement.agreement, place.agreement);
  expectEqual("version", statement.version, sealed.release.version);
  expectEqual("archive", statement.archive, toHex(sealed.release.archive_hash));
  expectEqual("set of sealed key parts", statement.sealed, await sealedHash(sealed));
  return statement;
}

function expectEqual(what: string, actual: unknown, expected: unknown): void {
  if (actual !== expected) {
    throw new VerificationError(`The evidence is for another ${what}: ${actual} instead of ${expected}`);
  }
}

function decodeJson(part: string): any {
  try {
    return JSON.parse(new TextDecoder().decode(fromBase64(part)));
  } catch (cause) {
    throw new VerificationError("The token is malformed", { cause });
  }
}
