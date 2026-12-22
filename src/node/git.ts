import { execFile } from "node:child_process";
import { mkdtemp, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { promisify } from "node:util";

const execute = promisify(execFile);

export interface Commit {
  hash: string;
  /** Has the files of the commit, without the history. */
  directory: string;
}

/** Copies the commit that is checked out, or only this path of it. */
export async function exportCommit(checkout: string, path = "."): Promise<Commit> {
  const git = (...args: string[]) => execute("git", ["-C", checkout, ...args]);
  // Otherwise .gitattributes could quietly keep files out of the deposit.
  const attributes = join(checkout, ".git", "info", "attributes");
  await writeFile(attributes, "* -export-ignore -export-subst\n");
  const directory = await mkdtemp(join(tmpdir(), "handover-source-"));
  const archive = `${directory}.tar`;
  await git("archive", "--format=tar", "-o", archive, path === "." ? "HEAD" : `HEAD:${path}`);
  await execute("tar", ["-xf", archive, "-C", directory]);
  return { hash: (await git("rev-parse", "HEAD")).stdout.trim(), directory };
}
