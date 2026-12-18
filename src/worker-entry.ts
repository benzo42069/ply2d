// Worker entry used by `createWorkerSpriteStack`: wires the runtime to this worker's message channel.
import { createWorkerRuntime } from "./worker-runtime.js";
import type { ToWorker } from "./worker-protocol.js";

const scope = globalThis as unknown as { postMessage(m: unknown): void; addEventListener(t: string, f: (e: MessageEvent) => void): void };
const rt = createWorkerRuntime((m) => scope.postMessage(m));
scope.addEventListener("message", (e: MessageEvent) => rt.handle(e.data as ToWorker));
