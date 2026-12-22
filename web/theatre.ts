// What the demo needs in a web page: custodians that run in the page itself,
// and a build without a container.
import { bundle } from "../examples/billing-engine/bundle.mjs";
import { type Custodian } from "../src/custodian";
import { Escrow } from "../src/escrow";
import { TESTNET } from "../src/networks";
import type { Build } from "../src/release";
import type { Step, Theatre } from "../src/scenario";
import { standInBuildServer } from "../src/stand-in";
import { DirectTransport } from "../src/transport";

const ROOT = "../examples/billing-engine/";
const sources = import.meta.glob<string>("../examples/billing-engine/**/*", {
  query: "?raw",
  import: "default",
  eager: true,
});

/** The files of the example, by their path in it. */
const FILES = Object.fromEntries(
  Object.entries(sources).map(([path, content]) => [path.slice(ROOT.length), content]),
);

const encode = (text: string) => new TextEncoder().encode(text);

function buildFrom(files: Record<string, string>): Uint8Array {
  return encode(bundle((path: string) => files[path]!));
}

/** The example's source as this page packs it, which is just JSON. */
export const packExample = (): Uint8Array => encode(JSON.stringify(FILES));

export function unpack(source: Uint8Array): Record<string, string> {
  return JSON.parse(new TextDecoder().decode(source));
}

function build(): Build {
  const lines: Record<string, number> = {};
  for (const [path, content] of Object.entries(FILES)) {
    const type = path.split(".").at(-1)!;
    lines[type] = (lines[type] ?? 0) + content.split("\n").length - 1;
  }
  const source = packExample();
  const files = Object.keys(FILES).length;
  const none = { files: 0, bytes: 0 };
  return {
    version: "1.0.0",
    commit: "5ca1ab1e".repeat(5),
    run: "none, because this build runs in a web page",
    recipe: {
      image: "none",
      prepare: "",
      build: "node build.mjs",
      artifact: "dist/billing-engine.mjs",
    },
    contents: {
      committed: { files, bytes: source.length, lines, binary: none },
      prepared: { ...none, lines: {}, binary: none },
    },
    source,
    software: buildFrom(FILES),
  };
}

export async function pageTheatre(report: (step: Step) => void): Promise<Theatre> {
  const transport = new DirectTransport();
  const escrow = new Escrow(TESTNET, TESTNET.contractId);
  return {
    transport,
    report,
    buildServer: await standInBuildServer(escrow, async () => build()),
    rebuild: async (source) => buildFrom(unpack(source)),
    async serve(custodian: Custodian, name: string) {
      transport.custodians.set(name, custodian);
      let isStopped = false;
      const work = async () => {
        while (!isStopped) {
          for (const id of custodian.agreements) {
            await custodian.tend(id).catch((error) => console.warn(name, error));
          }
          await new Promise((resolve) => setTimeout(resolve, 3_000));
        }
      };
      void work();
      return {
        address: name,
        async stop() {
          isStopped = true;
          transport.custodians.delete(name);
        },
      };
    },
  };
}
