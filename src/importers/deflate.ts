async function readAll(stream: ReadableStream<Uint8Array>): Promise<Uint8Array> {
  const reader = stream.getReader();
  const chunks: Uint8Array[] = [];
  let total = 0;
  for (;;) {
    const { done, value } = await reader.read();
    if (done) break;
    chunks.push(value);
    total += value.byteLength;
  }
  const out = new Uint8Array(total);
  let off = 0;
  for (const c of chunks) {
    out.set(c, off);
    off += c.byteLength;
  }
  return out;
}

function toArrayBuffer(bytes: Uint8Array): ArrayBuffer {
  if (bytes.buffer instanceof ArrayBuffer && bytes.byteOffset === 0 && bytes.byteLength === bytes.buffer.byteLength) {
    return bytes.buffer;
  }
  const copy = new Uint8Array(bytes.byteLength);
  copy.set(bytes);
  return copy.buffer;
}

export async function inflateZlib(bytes: Uint8Array): Promise<Uint8Array> {
  if (typeof globalThis.DecompressionStream !== "function") {
    throw new Error("DecompressionStream is unavailable in this runtime (requires Node 18+ or a modern browser)");
  }
  const ds = new DecompressionStream("deflate");
  const writer = ds.writable.getWriter();
  const writeP = writer.write(new Uint8Array(toArrayBuffer(bytes))).then(() => writer.close());
  const [out] = await Promise.all([readAll(ds.readable), writeP]);
  return out;
}

export async function deflateZlib(bytes: Uint8Array): Promise<Uint8Array> {
  if (typeof globalThis.CompressionStream !== "function") {
    throw new Error("CompressionStream is unavailable in this runtime (requires Node 18+ or a modern browser)");
  }
  const cs = new CompressionStream("deflate");
  const writer = cs.writable.getWriter();
  const writeP = writer.write(new Uint8Array(toArrayBuffer(bytes))).then(() => writer.close());
  const [out] = await Promise.all([readAll(cs.readable), writeP]);
  return out;
}
