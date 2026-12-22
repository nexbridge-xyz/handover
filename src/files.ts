// Where a custodian keeps the encrypted files. Anyone may read them: they are
// useless without the parts of the key.
import { concat, sha256Hex, type Bytes } from "./bytes";
import { VerificationError } from "./envelope";

export interface FileStore {
  has(hash: string): Promise<boolean>;
  /** Fails if the file is not there. */
  read(hash: string): Promise<Uint8Array>;
  /** Reads a large file piece by piece. */
  stream(hash: string): AsyncIterable<Uint8Array>;
  /** Keeps a file only if this is its SHA-256. */
  save(hash: string, content: Pieces): Promise<void>;
}

export type Pieces = AsyncIterable<Uint8Array> | Iterable<Uint8Array>;

export class TooLargeError extends Error {}

/** Passes the pieces on until they have more bytes than this. */
export async function* limited(content: Pieces, limit: number): AsyncGenerator<Uint8Array> {
  let bytes = 0;
  for await (const piece of content) {
    bytes += piece.length;
    if (bytes > limit) throw new TooLargeError(`More than ${limit} bytes`);
    yield piece;
  }
}

export async function collect(content: Pieces): Promise<Bytes> {
  const pieces: Uint8Array[] = [];
  for await (const piece of content) pieces.push(piece);
  return concat(...pieces);
}

export class MemoryStore implements FileStore {
  private readonly files = new Map<string, Uint8Array>();

  async has(hash: string): Promise<boolean> {
    return this.files.has(hash);
  }

  async read(hash: string): Promise<Uint8Array> {
    const file = this.files.get(hash);
    if (!file) throw new Error(`There is no file ${hash}`);
    return file;
  }

  async *stream(hash: string): AsyncGenerator<Uint8Array> {
    yield await this.read(hash);
  }

  async save(hash: string, content: Pieces): Promise<void> {
    const file = await collect(content);
    if ((await sha256Hex(file)) !== hash) throw new VerificationError("The file has another hash");
    this.files.set(hash, file);
  }
}
