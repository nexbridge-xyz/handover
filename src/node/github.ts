// Has GitHub release the example in this repository, for the demo. This needs the
// GitHub CLI, signed in to an account that may start workflows there.
import { execFile } from "node:child_process";
import { readFile } from "node:fs/promises";
import { promisify } from "node:util";

import { GITHUB } from "../evidence";
import { decodeBundle } from "../release";
import type { BuildServer } from "../scenario";

const WORKFLOW = "example-release.yml";

async function gh(...args: string[]): Promise<Buffer> {
  const { stdout } = await promisify(execFile)("gh", args, { encoding: "buffer" });
  return stdout;
}

/** `repository` is this one or a fork, such as `nexbridge-xyz/handover`. */
export async function githubBuildServer(repository: string): Promise<BuildServer> {
  const api = (path: string, ...args: string[]) => gh("api", `repos/${repository}${path}`, ...args);
  const file = new URL(`../../.github/workflows/${WORKFLOW}`, import.meta.url);
  const [, workflow] = /uses: (\S+@[0-9a-f]{40})/.exec(await readFile(file, "utf8"))!;
  const { id } = JSON.parse(String(await api("")));

  /** Starts the workflow, waits for its end and returns the address of its page. */
  async function run(agreement: number): Promise<string> {
    const where = ["--repo", repository];
    const input = `agreement=${agreement}`;
    const started = await gh("workflow", "run", WORKFLOW, ...where, "--ref", "main", "-f", input);
    const [page, number] = /https:\S+\/runs\/(\d+)/.exec(String(started)) ?? [];
    if (!page) throw new Error("This needs GitHub CLI 2.87 or later, which tells what it started");
    await gh("run", "watch", number!, ...where, "--exit-status");
    return page;
  }

  return {
    name: "GitHub",
    issuer: GITHUB,
    origin: { repository: BigInt(id), workflow: workflow! },
    async release(agreement) {
      const log = await run(agreement);
      const { assets } = JSON.parse(String(await api(`/releases/tags/agreement-${agreement}`)));
      const download = (name: string) => {
        const { id } = assets.find((asset: { name: string }) => asset.name === name);
        return api(`/releases/assets/${id}`, "--header", "Accept: application/octet-stream");
      };
      return {
        software: await download("billing-engine.mjs"),
        bundle: decodeBundle(String(await download("bundle.json"))),
        archive: await download("archive"),
        log,
      };
    },
  };
}
