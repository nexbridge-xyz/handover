// Has GitHub release the example in this repository, for the demo. This needs the
// GitHub CLI, signed in to an account that may start workflows there.
import { execFile } from "node:child_process";
import { mkdtemp, readFile, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { promisify } from "node:util";

import { GITHUB } from "../evidence";
import { decodeBundle } from "../release";
import type { BuildServer } from "../scenario";

const WORKFLOW = "example-release.yml";
const SOFTWARE = "billing-engine.mjs";

async function gh(...args: string[]): Promise<string> {
  const { stdout } = await promisify(execFile)("gh", args);
  return stdout.trim();
}

/** `repository` is this one or a fork, such as `nexbridge-xyz/handover`. */
export async function githubBuildServer(repository: string): Promise<BuildServer> {
  const file = new URL(`../../.github/workflows/${WORKFLOW}`, import.meta.url);
  const [, workflow] = /uses: (\S+@[0-9a-f]{40})/.exec(await readFile(file, "utf8"))!;
  const id = await gh("api", `repos/${repository}`, "--jq", ".id");
  return {
    name: "GitHub",
    issuer: GITHUB,
    origin: { repository: BigInt(id), workflow: workflow! },
    async release(agreement) {
      const where = ["--repo", repository];
      const input = `agreement=${agreement}`;
      const started = await gh("workflow", "run", WORKFLOW, ...where, "--ref", "main", "-f", input);
      const [log, run] = /https:\S+\/runs\/(\d+)/.exec(started) ?? [];
      if (!run) throw new Error("This needs GitHub CLI 2.87 or later, which tells what it started");
      await gh("run", "watch", run, ...where, "--exit-status");
      const directory = await mkdtemp(join(tmpdir(), "handover-"));
      try {
        await gh("run", "download", run, ...where, "--dir", directory);
        const read = (artifact: string, name: string) =>
          readFile(join(directory, `${artifact}-${agreement}`, name));
        return {
          software: await read("software", SOFTWARE),
          bundle: decodeBundle(String(await read("handover-deposit", "bundle.json"))),
          archive: await read("handover-deposit", "archive"),
          log,
        };
      } finally {
        await rm(directory, { recursive: true, force: true });
      }
    },
  };
}
