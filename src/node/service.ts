// A custodian's service. It takes releases from the vendor's build server, gives
// the encrypted files to anyone who asks, and looks after the agreements.
import { createServer, type IncomingMessage, type ServerResponse } from "node:http";
import type { AddressInfo } from "node:net";
import { pipeline } from "node:stream/promises";

import type { Custodian } from "../custodian";
import { collect, limited, TooLargeError } from "../files";
import { decodeBundle } from "../release";
import { MAX_FILE_BYTES } from "../transport";

const MAX_BUNDLE_BYTES = 256 * 1024;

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
        const status = statusOf(error);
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

function statusOf(error: Error): number {
  if (error instanceof HttpError) return error.status;
  return error instanceof TooLargeError ? 413 : 400;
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
    const body = await collect(limited(request, MAX_BUNDLE_BYTES));
    await custodian.receive(decodeBundle(new TextDecoder().decode(body)));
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
    await custodian.files.save(hash, limited(request, MAX_FILE_BYTES));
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
