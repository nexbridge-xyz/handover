// A custodian's service. It takes releases from the vendor's build server, gives
// the encrypted files to anyone who asks, and looks after the agreements.
import { createServer, type IncomingMessage, type ServerResponse } from "node:http";
import type { AddressInfo } from "node:net";
import { pipeline } from "node:stream/promises";

import type { Custodian } from "../custodian";
import { decodeBundle } from "../release";

const MAX_BUNDLE_BYTES = 256 * 1024;
const MAX_ARCHIVE_BYTES = 1024 * 1024 * 1024;

export interface ServiceOptions {
  port?: number;
  host?: string;
  /** Seconds between two looks at the ledger. */
  every?: number;
  onError?: (agreement: number, error: Error) => void;
}

export interface Service {
  address: string;
  stop(): Promise<void>;
}

export async function startService(
  custodian: Custodian,
  options: ServiceOptions = {},
): Promise<Service> {
  const { port = 0, host = "127.0.0.1", every = 60, onError = () => {} } = options;
  let isStopped = false;
  let wake = () => {};

  const server = createServer((request, response) => {
    answer(custodian, request, response).then(
      (isNew) => isNew && wake(),
      (error: Error) => {
        if (response.headersSent) return response.destroy();
        const status = error instanceof HttpError ? error.status : 400;
        // The rest of the request may still be on its way. It is not wanted.
        return response.writeHead(status, { ...HEADERS, connection: "close" }).end(error.message);
      },
    );
  });
  await new Promise<void>((resolve, reject) => {
    server.once("error", reject).listen(port, host, resolve);
  });

  const look = async () => {
    while (!isStopped) {
      const pause = new Promise<void>((resolve) => {
        const timer = setTimeout(resolve, every * 1_000);
        wake = () => {
          clearTimeout(timer);
          resolve();
        };
      });
      for (const id of custodian.agreements) {
        await custodian.tend(id).catch((error) => onError(id, error));
      }
      await pause;
    }
  };
  const looking = look();

  return {
    address: `http://${host}:${(server.address() as AddressInfo).port}`,
    async stop() {
      isStopped = true;
      wake();
      server.closeAllConnections();
      await new Promise((resolve) => server.close(resolve));
      await looking;
    },
  };
}

class HttpError extends Error {
  constructor(
    readonly status: number,
    message: string,
  ) {
    super(message);
  }
}

/** Everything here is public or encrypted, so web pages may read it. */
const HEADERS = {
  "access-control-allow-origin": "*",
  "x-content-type-options": "nosniff",
  "content-type": "text/plain; charset=utf-8",
};

/** Returns whether there is something new for the custodian to do. */
async function answer(
  custodian: Custodian,
  request: IncomingMessage,
  response: ServerResponse,
): Promise<boolean> {
  const route = `${request.method} ${request.url}`;
  const [, hash] = /^(?:GET|PUT) \/files\/([0-9a-f]{64})$/.exec(route) ?? [];

  if (route === "POST /deposits") {
    const chunks: Uint8Array[] = [];
    for await (const chunk of limited(request, MAX_BUNDLE_BYTES)) chunks.push(chunk);
    await custodian.receive(decodeBundle(Buffer.concat(chunks).toString("utf8")));
    response.writeHead(202, HEADERS).end("The archive may follow");
    return false;
  }
  const isKept = hash !== undefined && (await custodian.files.has(hash));
  if (hash && request.method === "PUT") {
    // Nobody can fill the disk: only an archive that GitHub vouched for may come,
    // and only once.
    if (isKept) {
      request.resume();
      response.writeHead(200, HEADERS).end("Already kept");
      return true;
    }
    if (!custodian.expects(hash)) throw new HttpError(403, "This file is not expected");
    await custodian.files.save(hash, limited(request, MAX_ARCHIVE_BYTES));
    response.writeHead(201, HEADERS).end("Kept");
    return true;
  }
  if (isKept) {
    response.writeHead(200, { ...HEADERS, "content-type": "application/octet-stream" });
    await pipeline(custodian.files.stream(hash), response);
    return false;
  }
  throw new HttpError(404, "There is nothing here");
}

async function* limited(request: IncomingMessage, limit: number): AsyncGenerator<Uint8Array> {
  let bytes = 0;
  for await (const chunk of request) {
    bytes += chunk.length;
    if (bytes > limit) throw new HttpError(413, `More than ${limit} bytes`);
    yield chunk;
  }
}
