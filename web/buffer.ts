// The Stellar SDK's generated clients expect Node's Buffer.
import { Buffer } from "buffer";

globalThis.Buffer ??= Buffer;
