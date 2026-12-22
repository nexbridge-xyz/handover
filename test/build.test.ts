import assert from "node:assert/strict";
import { execFileSync, spawnSync } from "node:child_process";
import { mkdir, mkdtemp, readdir, readFile, rm, symlink, writeFile } from "node:fs/promises";
import { tmpdir, userInfo } from "node:os";
import { dirname, join } from "node:path";
import test, { after } from "node:test";
import { fileURLToPath } from "node:url";

import { sha256Hex } from "../src/bytes";
import type { Recipe } from "../src/evidence";
import { buildFromPack, buildRelease, inContainer, onThisComputer } from "../src/node/build";
import { exportCommit } from "../src/node/git";

const EXAMPLE = fileURLToPath(new URL("../examples/billing-engine", import.meta.url));
const NODE_IMAGE =
  "node:22-alpine@sha256:83d923b3c7447fd998cbada9d918d67f64efc7375a104f4ce681f0e8cd496400";
const here = () => onThisComputer;
const temporary: string[] = [];

after(() => Promise.all(temporary.map((directory) => rm(directory, { recursive: true }))));

async function newDirectory(files: Record<string, string | Uint8Array> = {}): Promise<string> {
  const directory = await mkdtemp(join(tmpdir(), "handover-test-"));
  temporary.push(directory);
  for (const [path, content] of Object.entries(files)) {
    await mkdir(dirname(join(directory, path)), { recursive: true });
    await writeFile(join(directory, path), content);
  }
  return directory;
}

function build(source: string, recipe: Partial<Recipe>, runner?: typeof here) {
  const complete = { image: NODE_IMAGE, prepare: "", build: "true", artifact: "app", ...recipe };
  const commit = "12".repeat(20);
  return buildRelease(source, { version: "1", commit, run: "", recipe: complete, runner });
}

test("the example builds from its pack alone, and gives the same file again", async () => {
  const recipe = { build: "node build.mjs", artifact: "dist/billing-engine.mjs" };
  const release = await build(EXAMPLE, recipe, here);
  const rebuilt = await buildFromPack(release.source, here);
  assert.deepEqual(rebuilt, release.software);
  assert.equal(
    await sha256Hex(rebuilt),
    "9a55889e662d423078be3d01d389ba0bb5eb4b1b5d3c1b779300c038404af41c",
  );
});

test("nothing that was committed can be kept out of a deposit unseen", async () => {
  const checkout = await newDirectory({
    ".gitattributes": "app/left-out.c export-ignore\napp/version.txt export-subst\n",
    "app/left-out.c": "int important;\n",
    "app/version.txt": "$Format:%H$\n",
    "other/file": "x\n",
  });
  const git = (...args: string[]) =>
    execFileSync("git", ["-c", "user.name=T", "-c", "user.email=t@example.com", ...args], {
      cwd: checkout,
      encoding: "utf8",
    });
  git("init", "--quiet");
  git("add", ".");
  git("commit", "--quiet", "--message=Test");
  await writeFile(join(checkout, "app/not-committed.c"), "");
  const { directory, hash } = await exportCommit(checkout, "app");
  temporary.push(directory, `${directory}.tar`);
  assert.equal(hash, git("rev-parse", "HEAD").trim());
  assert.deepEqual(await readdir(directory), ["left-out.c", "version.txt"]);
  assert.equal(await readFile(join(directory, "version.txt"), "utf8"), "$Format:%H$\n");
  const all = await exportCommit(checkout);
  temporary.push(all.directory, `${all.directory}.tar`);
  assert.deepEqual(await readdir(all.directory), [".gitattributes", "app", "other"]);
});

test("the contents tell written code, binaries and prepared files apart", async () => {
  const source = await newDirectory({
    "src/main.c": "int main() {\n  return 0;\n}\n",
    "src/util.c": "\n",
    LICENSE: "Text\n",
    "lib/hidden.bin": Uint8Array.of(1, 0, 2),
  });
  await symlink("/etc/passwd", join(source, "link"));
  // The second command puts something else in the place of a file that was committed.
  const prepare = "mkdir vendor && echo ok > vendor/dependency.c; printf 'a\\0b' > src/util.c";
  const { contents } = await build(source, { prepare, build: "cp vendor/dependency.c app" }, here);
  assert.deepEqual(contents, {
    committed: {
      files: 4,
      bytes: 36,
      lines: { c: 4, other: 1 },
      binary: { files: 1, bytes: 3 },
    },
    prepared: { files: 2, bytes: 6, lines: { c: 1 }, binary: { files: 1, bytes: 3 } },
  });
});

test("software that is there before the build proves nothing", async () => {
  const source = await newDirectory({ app: "made elsewhere" });
  await assert.rejects(build(source, {}, here), /is there before the build/);
  const prepare = "echo made elsewhere > app";
  await assert.rejects(build(await newDirectory(), { prepare }, here), /is there before the build/);
});

test("the build has to make the software, in its own directory", async () => {
  const source = await newDirectory();
  const refused = (command: string, reason: RegExp, artifact = "app") =>
    assert.rejects(build(source, { build: command, artifact }, here), reason);
  await refused("true", /did not make app/);
  await refused("mkdir app", /not a file in the source directory/);
  await refused("ln -s /etc/hostname app", /not a file in the source directory/);
  await refused("echo x > ../app", /not a file in the source directory/, "../app");
  await refused("exit 3", /Command failed/);
});

test("only official images with a digest are used", () => {
  const digest = NODE_IMAGE.split("@")[1];
  for (const image of [
    "node:22-alpine",
    `vendor/node@${digest}`,
    `ghcr.io/vendor/node@${digest}`,
    `localhost:5000/node@${digest}`,
    `--privileged@${digest}`,
    "mcr.microsoft.com/dotnet/sdk:10.0",
    `mcr.microsoft.com/vendor/sdk@${digest}`,
    `mcr.microsoft.com.example.com/dotnet/sdk@${digest}`,
  ]) {
    assert.throws(() => inContainer(image), /must be a Docker Official Image/, image);
  }
  inContainer(NODE_IMAGE);
  inContainer(`debian@${digest}`);
  inContainer(`mcr.microsoft.com/dotnet/sdk:10.0@${digest}`);
});

const hasDocker = spawnSync("docker", ["info"]).status === 0;
const isRoot = userInfo().uid === 0;

test("the container has no network and sees nothing else", { skip: !hasDocker }, async () => {
  const source = await newDirectory({ "main.txt": "source\n" });
  process.env.HANDOVER_TEST_SECRET = "secret";
  const software = await build(source, {
    build: `ls /sys/class/net > app; ls /src >> app; id -u >> app; env | grep -c SECRET >> app; true`,
  });
  const lines = Buffer.from(software.software).toString().trim().split("\n");
  const user = execFileSync("id", ["-u"]).toString().trim();
  assert.deepEqual(lines, ["lo", "app", "main.txt", user, "0"]);
  await assert.rejects(
    build(source, { build: "wget -q -T 5 -O app https://registry.npmjs.org/" }),
    /^Error: `wget .*` failed with status 1$/,
  );
});

// Root may enter every directory, but not in a container that has no capabilities.
test("root can build what another user packed", { skip: !hasDocker || !isRoot }, async () => {
  const source = await newDirectory({ "main.txt": "source\n" });
  const recipe = { prepare: "chown -R 1001 . && chmod 700 .", build: "cp main.txt app" };
  const release = await build(source, recipe, here);
  assert.deepEqual(await buildFromPack(release.source), release.software);
});
