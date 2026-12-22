// How encrypted files travel: to the custodians' services, and from them.
import { sha256Hex } from "./bytes";
import type { Custodian } from "./custodian";
import { encodeBundle, type Bundle } from "./release";

export interface Transport {
  /** Gives a release to a custodian's service. */
  send(service: string, bundle: Bundle, archive: Uint8Array): Promise<void>;
  /** Gets a file from a custodian's service by its SHA-256. */
  download(service: string, hash: string): Promise<Uint8Array>;
}

export const HTTP: Transport = {
  async send(service, bundle, archive) {
    await request(service, "deposits", { method: "POST", body: encodeBundle(bundle) });
    const body = new Uint8Array(archive);
    await request(service, `files/${await sha256Hex(archive)}`, { method: "PUT", body });
  },
  async download(service, hash) {
    const response = await request(service, `files/${hash}`);
    return new Uint8Array(await response.arrayBuffer());
  },
};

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

async function request(service: string, path: string, init?: RequestInit): Promise<Response> {
  const url = new URL(path, service.endsWith("/") ? service : `${service}/`);
  const isLocal = ["localhost", "127.0.0.1"].includes(url.hostname);
  if (url.protocol !== "https:" && !isLocal) throw new Error("Services must use https");
  const response = await fetch(url, init);
  if (!response.ok) throw new Error((await response.text()) || `status ${response.status}`);
  return response;
}
