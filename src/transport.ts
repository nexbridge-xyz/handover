// How encrypted files travel: to the custodians' services, and from them.
import { sha256Hex } from "./bytes";
import type { Custodian } from "./custodian";
import { collect, limited } from "./files";
import { encodeBundle, type Bundle } from "./release";

/** The largest encrypted file that a custodian takes or gives. */
export const MAX_FILE_BYTES = 1024 ** 3;

export interface Transport {
  /** Gives a release to a custodian's service. */
  send(service: string, bundle: Bundle, archive: Uint8Array): Promise<void>;
  /** Gets a file from a custodian's service by its SHA-256. */
  download(service: string, hash: string): Promise<Uint8Array>;
}

/**
 * A custodian may be hostile. Its service can neither fill the memory of those
 * who use it nor keep them waiting forever.
 */
export function httpTransport(maxBytes = MAX_FILE_BYTES, timeout = 10 * 60_000): Transport {
  async function request(service: string, path: string, init?: RequestInit) {
    const url = new URL(path, service.endsWith("/") ? service : `${service}/`);
    const isLocal = ["localhost", "127.0.0.1"].includes(url.hostname);
    if (url.protocol !== "https:" && !isLocal) throw new Error("Services must use https");
    const response = await fetch(url, { ...init, signal: AbortSignal.timeout(timeout) });
    const body = await collect(limited(response.body ?? [], response.ok ? maxBytes : 1_000));
    if (response.ok) return body;
    throw new Error(new TextDecoder().decode(body) || `status ${response.status}`);
  }

  return {
    async send(service, bundle, archive) {
      await request(service, "deposits", { method: "POST", body: encodeBundle(bundle) });
      const body = new Uint8Array(archive);
      await request(service, `files/${await sha256Hex(archive)}`, { method: "PUT", body });
    },
    download: (service, hash) => request(service, `files/${hash}`),
  };
}

export const HTTP = httpTransport();

/** Reaches custodians that run in the same program, by the name of their service. */
export class DirectTransport implements Transport {
  readonly custodians = new Map<string, Custodian>();

  async send(service: string, bundle: Bundle, archive: Uint8Array): Promise<void> {
    const custodian = this.find(service);
    await custodian.receive(bundle);
    await custodian.files.save(await sha256Hex(archive), [archive]);
  }

  async download(service: string, hash: string): Promise<Uint8Array> {
    return this.find(service).files.read(hash);
  }

  private find(service: string): Custodian {
    const custodian = this.custodians.get(service);
    if (!custodian) throw new Error("This service does not answer");
    return custodian;
  }
}

/** Tries one service after the other, and takes only the file with this SHA-256. */
export async function downloadFromAny(
  transport: Transport,
  services: string[],
  hash: string,
): Promise<Uint8Array> {
  const problems: string[] = [];
  for (const service of services) {
    try {
      const file = await transport.download(service, hash);
      if ((await sha256Hex(file)) === hash) return file;
      problems.push(`${service} sent another file`);
    } catch (error) {
      problems.push(`${service}: ${(error as Error).message}`);
    }
  }
  throw new Error(`No custodian has file ${hash}. ${problems.join("; ")}`);
}
