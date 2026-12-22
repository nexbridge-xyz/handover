// Takes GitHub's place in the tests and in the demo, which has to run on any
// computer. Real custodians only trust GitHub: see `GITHUB` in evidence.ts.
import { toBase64 } from "./bytes";
import type { Escrow } from "./escrow";
import type { Issuer } from "./evidence";
import type { Origin } from "./generated/contract";
import { sealRelease, type Build } from "./release";
import type { BuildServer } from "./scenario";

const ALGORITHM = { name: "RSASSA-PKCS1-v1_5", hash: "SHA-256" };
const KEY_ID = "stand-in";

export class StandInIssuer implements Issuer {
  readonly url = "https://stand-in.invalid";

  private constructor(private readonly pair: CryptoKeyPair) {}

  static async create(): Promise<StandInIssuer> {
    const parameters = {
      ...ALGORITHM,
      modulusLength: 2048,
      publicExponent: new Uint8Array([1, 0, 1]),
    };
    return new StandInIssuer(await crypto.subtle.generateKey(parameters, true, ["sign", "verify"]));
  }

  async keys(): Promise<JsonWebKey[]> {
    const jwk = await crypto.subtle.exportKey("jwk", this.pair.publicKey);
    return [{ ...jwk, kid: KEY_ID } as JsonWebKey];
  }

  /** The claims that GitHub makes for a job of this workflow. */
  claims(origin: Origin, audience: string): Record<string, unknown> {
    const now = Math.floor(Date.now() / 1000);
    return {
      iss: this.url,
      aud: audience,
      iat: now,
      exp: now + 300,
      repository_id: String(origin.repository),
      job_workflow_ref: origin.workflow,
      job_workflow_sha: origin.workflow.split("@")[1],
      runner_environment: "github-hosted",
    };
  }

  async sign(claims: object, header: object = {}): Promise<string> {
    const encode = (value: object) => base64Url(new TextEncoder().encode(JSON.stringify(value)));
    const signed = `${encode({ typ: "JWT", alg: "RS256", kid: KEY_ID, ...header })}.${encode(claims)}`;
    const bytes = new TextEncoder().encode(signed);
    const signature = await crypto.subtle.sign(ALGORITHM, this.pair.privateKey, bytes);
    return `${signed}.${base64Url(new Uint8Array(signature))}`;
  }
}

/** Does here what `.github/workflows/deposit.yml` does at GitHub. */
export async function standInBuildServer(
  escrow: Escrow,
  build: () => Promise<Build>,
): Promise<BuildServer> {
  const issuer = await StandInIssuer.create();
  const workflow = `stand-in/handover/.github/workflows/deposit.yml@${"0".repeat(40)}`;
  const origin = { repository: 1n, workflow };
  const requestToken = (audience: string) => issuer.sign(issuer.claims(origin, audience));
  return {
    name: "Build server",
    issuer,
    origin,
    async release(agreement) {
      const built = await build();
      const sealed = await sealRelease(escrow, agreement, built, requestToken);
      return { software: built.software, ...sealed };
    },
  };
}

function base64Url(bytes: Uint8Array): string {
  return toBase64(bytes).replaceAll("+", "-").replaceAll("/", "_").replaceAll("=", "");
}
