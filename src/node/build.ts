// Packs a release and builds it from the pack alone, without a network. If that
// works for the vendor's build server, it works for the customer later.
import { exec, spawn } from "node:child_process";
import { once } from "node:events";
import { cp, lstat, mkdir, mkdtemp, readdir, readFile, realpath, rm, writeFile } from "node:fs/promises";
import { tmpdir, userInfo } from "node:os";
import { extname, isAbsolute, join, relative, sep } from "node:path";
import { promisify } from "node:util";

import { sha256Hex } from "../bytes";
import type { FileSummary, Recipe } from "../evidence";
import type { Build } from "../release";

/** Runs a shell command in a directory. */
export type Run = (directory: string, command: string, network: boolean) => Promise<void>;

/**
 * Docker Official Images, which have no slash in their name, and Microsoft's image
 * for .NET. The vendor can publish neither, so it cannot hide a part of its
 * software in the image.
 */
const OFFICIAL_IMAGE =
  /^([a-z0-9][a-z0-9._-]*|mcr\.microsoft\.com\/dotnet\/sdk)(:[\w.-]+)?@sha256:[0-9a-f]{64}$/;

/** Runs commands in containers that see nothing of this computer but the directory. */
export function inContainer(image: string): Run {
  if (!OFFICIAL_IMAGE.test(image)) {
    throw new Error(
      "The image must be a Docker Official Image or the .NET SDK, with its digest: node:22@sha256:…",
    );
  }
  return async (directory, command, network) => {
    const { uid, gid } = userInfo();
    const args = [
      "--rm",
      ...(network ? [] : ["--network=none"]),
      "--cap-drop=ALL",
      "--security-opt=no-new-privileges",
      `--user=${uid}:${gid}`,
      "--env=HOME=/tmp",
      `--volume=${directory}:/src`,
      "--workdir=/src",
    ];
    await run("docker", ["run", ...args, image, "sh", "-c", command], command);
  };
}

/** Runs commands right here. Only for the demo, which cannot count on Docker. */
export const onThisComputer: Run = async (directory, command) => {
  await promisify(exec)(command, { cwd: directory });
};

export interface ReleaseOptions {
  version: string;
  commit: string;
  /** The page of the run on GitHub. */
  run: string;
  recipe: Recipe;
  /** Finds a way to run commands in the recipe's image. */
  runner?: (image: string) => Run;
}

/** `source` is a directory with the files of the vendor's commit. */
export function buildRelease(source: string, options: ReleaseOptions): Promise<Build> {
  const { version, commit, recipe, runner = inContainer } = options;
  return inTemporaryDirectory(async (temporary) => {
    const pack = join(temporary, "pack");
    const copy = join(pack, "source");
    await cp(source, copy, { recursive: true, verbatimSymlinks: true });
    const committed = await readFiles(copy);
    if (recipe.prepare) await runner(recipe.image)(copy, recipe.prepare, true);
    const isNew = ({ path, hash }: PackedFile) => committed.get(path)?.hash !== hash;
    const prepared = [...(await readFiles(copy)).values()].filter(isNew);

    await writeFile(join(pack, "recipe.json"), `${JSON.stringify({ version, commit, ...recipe }, null, 2)}\n`);
    const archive = join(temporary, "source.tar.gz");
    await run("tar", ["-czf", archive, "-C", pack, "recipe.json", "source"]);
    const packed = await readFile(archive);
    return {
      version,
      commit,
      run: options.run,
      recipe,
      contents: { committed: summarize(committed.values()), prepared: summarize(prepared) },
      source: packed,
      software: await buildFromPack(packed, runner),
    };
  });
}

/** Builds the software from a packed source and nothing else. Returns the file. */
export function buildFromPack(packed: Uint8Array, runner = inContainer): Promise<Uint8Array> {
  return inTemporaryDirectory(async (temporary) => {
    const archive = join(temporary, "source.tar.gz");
    await writeFile(archive, packed);
    const directory = join(temporary, "unpacked");
    await mkdir(directory);
    // Root would otherwise get files that belong to the user who packed them.
    await run("tar", ["--no-same-owner", "-xzf", archive, "-C", directory]);
    const recipe: Recipe = JSON.parse(await readFile(join(directory, "recipe.json"), "utf8"));
    const source = join(directory, "source");
    if (await exists(join(source, recipe.artifact))) {
      throw new Error(`${recipe.artifact} is there before the build, which would prove nothing`);
    }
    await runner(recipe.image)(source, recipe.build, false);
    return readArtifact(source, recipe.artifact);
  });
}

/** Reads the file that the build made. The vendor's commands chose what is there. */
async function readArtifact(source: string, path: string): Promise<Uint8Array> {
  if (!(await exists(join(source, path)))) throw new Error(`The build did not make ${path}`);
  const file = await realpath(join(source, path));
  const inside = relative(await realpath(source), file);
  if (isAbsolute(inside) || inside.split(sep)[0] === ".." || !(await lstat(file)).isFile()) {
    throw new Error(`${path} is not a file in the source directory`);
  }
  return readFile(file);
}

interface PackedFile {
  path: string;
  hash: string;
  bytes: number;
  /** Undefined if the file is not text. */
  lines?: number;
}

/** Regular files only: no links, and nothing that would block when it is read. */
async function readFiles(directory: string): Promise<Map<string, PackedFile>> {
  const files = new Map<string, PackedFile>();
  for (const entry of await readdir(directory, { recursive: true, withFileTypes: true })) {
    if (!entry.isFile()) continue;
    const file = join(entry.parentPath, entry.name);
    const [path, content] = [relative(directory, file), await readFile(file)];
    const isText = !content.subarray(0, 8_000).includes(0);
    const lines = isText ? content.toString("latin1").split("\n").length - 1 : undefined;
    files.set(path, { path, hash: await sha256Hex(content), bytes: content.length, lines });
  }
  return files;
}

function summarize(files: Iterable<PackedFile>): FileSummary {
  const summary: FileSummary = { files: 0, bytes: 0, lines: {}, binary: { files: 0, bytes: 0 } };
  for (const { path, bytes, lines } of files) {
    summary.files++;
    summary.bytes += bytes;
    if (lines === undefined) {
      summary.binary.files++;
      summary.binary.bytes += bytes;
    } else {
      const extension = extname(path).slice(1) || "other";
      summary.lines[extension] = (summary.lines[extension] ?? 0) + lines;
    }
  }
  return summary;
}

async function exists(path: string): Promise<boolean> {
  return lstat(path).then(
    () => true,
    () => false,
  );
}

async function inTemporaryDirectory<T>(use: (directory: string) => Promise<T>): Promise<T> {
  const directory = await mkdtemp(join(tmpdir(), "handover-"));
  try {
    return await use(directory);
  } finally {
    await rm(directory, { recursive: true, force: true });
  }
}

/** Lets the program write to this one's output, where the vendor sees what went wrong. */
async function run(program: string, args: string[], name = program): Promise<void> {
  // macOS would otherwise add its own files to the archive.
  const env = { ...process.env, COPYFILE_DISABLE: "1" };
  const child = spawn(program, args, { env, stdio: ["ignore", "inherit", "inherit"] });
  const [status] = await once(child, "exit");
  if (status !== 0) throw new Error(`\`${name}\` failed with status ${status}`);
}
