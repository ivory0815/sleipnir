/** Packen und Auspacken. Läuft im Browser, im Hintergrund und in den Tests gleich. */
const through = (data: BlobPart, stream: CompressionStream | DecompressionStream): Response => new Response(new Blob([data]).stream().pipeThrough(stream));

/** Gepackt braucht ein Block etwa ein Sechstel. */
export const pack = (value: unknown): Promise<ArrayBuffer> => through(JSON.stringify(value), new CompressionStream('gzip')).arrayBuffer();
export const unpack = async <T>(data: ArrayBuffer): Promise<T> => (await through(data, new DecompressionStream('gzip')).json()) as T;

/** Ganze Zahlen, von denen sich Nachbarn wenig unterscheiden. */
export function packNumbers(values: Int32Array): Promise<ArrayBuffer> {
  return through(Int32Array.from(values, (value, at) => value - (values[at - 1] ?? 0)), new CompressionStream('gzip')).arrayBuffer();
}

export async function unpackNumbers(data: ArrayBuffer): Promise<Int32Array> {
  const values = new Int32Array(await through(data, new DecompressionStream('gzip')).arrayBuffer());
  for (let at = 1; at < values.length; at++) values[at] = values[at]! + values[at - 1]!;
  return values;
}
