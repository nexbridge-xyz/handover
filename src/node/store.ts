import { createHash, randomUUID } from "node:crypto";
import { createReadStream, createWriteStream } from "node:fs";
import { access, mkdir, readFile, rename, rm } from "node:fs/promises";
import { join } from "node:path";
import { Readable } from "node:stream";
import { pipeline } from "node:stream/promises";

import { VerificationError } from "../envelope";
import type { FileStore, Pieces } from "../files";

/** Keeps files in a directory, named after their SHA-256. */
export class DiskStore implements FileStore {
  constructor(private readonly directory: string) {}

  async has(hash: string): Promise<boolean> {
    return access(this.path(hash)).then(
      () => true,
      () => false,
    );
  }

  async read(hash: string): Promise<Uint8Array> {
    return readFile(this.path(hash));
  }

  stream(hash: string): AsyncIterable<Uint8Array> {
    return createReadStream(this.path(hash));
  }

  async save(hash: string, content: Pieces): Promise<void> {
    await mkdir(this.directory, { recursive: true });
    const temporary = join(this.directory, `${randomUUID()}.part`);
    const digest = createHash("sha256");
    async function* hashed() {
      for await (const chunk of content) {
        digest.update(chunk);
        yield chunk;
      }
    }
    try {
      await pipeline(Readable.from(hashed()), createWriteStream(temporary));
      if (digest.digest("hex") !== hash) throw new VerificationError("The file has another hash");
      await rename(temporary, this.path(hash));
    } finally {
      await rm(temporary, { force: true });
    }
  }

  private path(hash: string): string {
    if (!/^[0-9a-f]{64}$/.test(hash)) throw new Error(`${hash} is not a SHA-256 in hex`);
    return join(this.directory, hash);
  }
}
