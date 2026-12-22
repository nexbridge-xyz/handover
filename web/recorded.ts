// Checks the recorded run with what its auditor and its customer had. Its parties
// were made up, so everyone may have the customer's keys.
import archiveUrl from "../docs/recorded-run/archive?url";
import identity from "../docs/recorded-run/customer.identity?raw";
import copied from "../docs/recorded-run/github-keys.json";
import proof from "../docs/recorded-run/proof.json";
import { sha256Hex } from "../src/bytes";
import { Customer } from "../src/customer";
import { Escrow } from "../src/escrow";
import { GITHUB } from "../src/evidence";
import { Identity } from "../src/identity";
import { TESTNET } from "../src/networks";
import { checkProof } from "../src/proof";

/** Names and values for the page to show. */
export type Rows = [string, string][];

const escrow = new Escrow(TESTNET, TESTNET.contractId);
// Web pages may not read GitHub's keys from GitHub, so this one has a copy.
const issuer = { url: GITHUB.url, keys: async () => copied.keys };

export async function checkAsAuditor(): Promise<Rows> {
  const { agreement, deposit, statement } = await checkProof(escrow, proof, issuer);
  const { artifact, commit, recipe, run } = statement;
  const day = new Date(copied.copiedAt).toLocaleDateString("en-GB", { dateStyle: "long" });
  return [
    ["Signature", `genuine, by a key that GitHub published on ${day}`],
    ["Built by", agreement.terms.origin.workflow],
    ["Built with", `${recipe.build}, without a network, in ${recipe.image}`],
    ["From commit", commit],
    ["Program", `SHA-256 ${artifact.sha256}`],
    ["Ledger", `agreement ${proof.agreement}, deposit ${proof.deposit}, confirmed by ${deposit.confirmed.length} custodians`],
    ["Log", run],
  ];
}

/** Opens the deposit with the shares on the ledger, and builds what is in it. */
export async function openAsCustomer(): Promise<{ rows: Rows; source: string }> {
  const archive = new Uint8Array(await (await fetch(archiveUrl)).arrayBuffer());
  const customer = new Customer(escrow, Identity.parse(identity));
  const files = await unpack(await customer.recover(proof.agreement, archive));
  const program = await sha256Hex(await build(files));
  const { artifact, version } = (await checkProof(escrow, proof, issuer)).statement;
  if (program !== artifact.sha256) throw new Error(`The source builds a program with SHA-256 ${program}`);
  const code = Object.entries(files).filter(([path]) => path.startsWith("source/src/"));
  return {
    rows: [
      ["Opened", `release ${version}, ${Object.keys(files).length - 1} files`],
      ["Built", `the very program that GitHub built, SHA-256 ${program}`],
    ],
    source: code.map(([path, text]) => `// ${path.slice("source/".length)}\n${text}`).join("\n"),
  };
}

/** The files in a .tar.gz of text files, by their path. */
async function unpack(archive: Uint8Array<ArrayBuffer>): Promise<Record<string, string>> {
  const stream = new Blob([archive]).stream().pipeThrough(new DecompressionStream("gzip"));
  const tar = new Uint8Array(await new Response(stream).arrayBuffer());
  const text = (from: number, bytes: number) =>
    new TextDecoder().decode(tar.subarray(from, from + bytes));
  // Each file has a header of 512 bytes, and its content is filled up to a multiple of that.
  const field = (from: number, bytes: number) => text(from, bytes).split("\0")[0]!;
  const files: Record<string, string> = {};
  for (let at = 0; tar[at]; ) {
    const bytes = parseInt(field(at + 124, 12), 8);
    if (field(at + 156, 1) === "0") files[field(at, 100)] = text(at + 512, bytes);
    at += 512 + 512 * Math.ceil(bytes / 512);
  }
  return files;
}

/** Runs the build script that is among these files. */
async function build(files: Record<string, string>): Promise<string> {
  const script = new Blob([files["source/bundle.mjs"]!], { type: "text/javascript" });
  const { bundle } = await import(/* @vite-ignore */ URL.createObjectURL(script));
  return bundle((path: string) => files[`source/${path}`]);
}
