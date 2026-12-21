/** Converts an array of bytes to a lowercase hex string. */
export function bytesToHex(bytes: Uint8Array): string {
  let hex = ''
  for (const byte of bytes) {
    hex += byte.toString(16).padStart(2, '0')
  }
  return hex
}

/** SHA-256 digest of raw bytes as lowercase hex. Uses Web Crypto (browser + Node test runtime). */
export async function sha256Hex(bytes: Uint8Array): Promise<string> {
  const subtle = globalThis.crypto?.subtle
  if (!subtle) {
    throw new Error('SHA-256 is unavailable: Web Crypto subtle API is not present in this environment.')
  }
  // Copy into a fresh ArrayBuffer so TypeScript accepts both regular and shared-backed arrays.
  const buffer = new Uint8Array(bytes.byteLength)
  buffer.set(bytes)
  const digest = await subtle.digest('SHA-256', buffer.buffer)
  return bytesToHex(new Uint8Array(digest))
}
