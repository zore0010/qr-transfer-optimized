async function pipe(data: Uint8Array, stream: ReadableWritablePair<Uint8Array, Uint8Array>) {
  const body = new Blob([data as BlobPart]).stream().pipeThrough(stream as never);
  return new Uint8Array(await new Response(body).arrayBuffer());
}
export const gzip = (d: Uint8Array) => pipe(d, new CompressionStream('gzip') as never);
export const gunzip = (d: Uint8Array) => pipe(d, new DecompressionStream('gzip') as never);
