/*
 * SHA-256 in plain JavaScript, synchronous, with no Node or browser API: it runs in the LAS Central browser build as well as on the
 * server. (node:crypto's createHash is not in the browser shim, and crypto.subtle is async.)
 *
 *   sha256Hex(input)   input: a string (UTF-8) or a Uint8Array; returns 64 lowercase hex characters.
 *
 * The round constants and the initial hash values are not typed in: they are the first 32 bits of the fractional parts of the cube
 * roots (K) and square roots (H) of the first primes, computed exactly with BigInt, as FIPS 180-4 defines them.
 */

const iroot = (n, k) => {
  // floor(n^(1/k)) for a BigInt n >= 0 and an integer k >= 1, by Newton's method from above.
  if (n < 2n) return n;
  const K = BigInt(k);
  let x = 1n << BigInt(Math.ceil(n.toString(2).length / k) + 1);
  for (;;) {
    const y = ((K - 1n) * x + n / x ** (K - 1n)) / K;
    if (y >= x) return x;
    x = y;
  }
};

const primes = (count) => {
  const out = [];
  for (let n = 2; out.length < count; n++) if (out.every((p) => n % p !== 0)) out.push(n);
  return out;
};

const MASK = (1n << 32n) - 1n;
const K = primes(64).map((p) => Number(iroot(BigInt(p) << 96n, 3) & MASK));
const H0 = primes(8).map((p) => Number(iroot(BigInt(p) << 64n, 2) & MASK));

const rotr = (x, n) => ((x >>> n) | (x << (32 - n))) >>> 0;

/* Digest of the bytes, as 32 bytes. */
export function sha256Bytes(bytes) {
  const len = bytes.length;
  const padded = ((len + 9 + 63) >> 6) << 6;
  const buf = new Uint8Array(padded);
  buf.set(bytes);
  buf[len] = 0x80;
  const view = new DataView(buf.buffer);
  view.setUint32(padded - 8, Math.floor(len / 0x20000000)); // the message length in bits, big-endian
  view.setUint32(padded - 4, (len << 3) >>> 0);

  const H = Uint32Array.from(H0);
  const W = new Uint32Array(64);
  for (let off = 0; off < padded; off += 64) {
    for (let t = 0; t < 16; t++) W[t] = view.getUint32(off + 4 * t);
    for (let t = 16; t < 64; t++) {
      const s0 = rotr(W[t - 15], 7) ^ rotr(W[t - 15], 18) ^ (W[t - 15] >>> 3);
      const s1 = rotr(W[t - 2], 17) ^ rotr(W[t - 2], 19) ^ (W[t - 2] >>> 10);
      W[t] = (W[t - 16] + s0 + W[t - 7] + s1) >>> 0;
    }
    let a = H[0], b = H[1], c = H[2], d = H[3], e = H[4], f = H[5], g = H[6], h = H[7];
    for (let t = 0; t < 64; t++) {
      const S1 = rotr(e, 6) ^ rotr(e, 11) ^ rotr(e, 25);
      const ch = (e & f) ^ (~e & g);
      const t1 = (h + S1 + ch + K[t] + W[t]) >>> 0;
      const S0 = rotr(a, 2) ^ rotr(a, 13) ^ rotr(a, 22);
      const maj = (a & b) ^ (a & c) ^ (b & c);
      const t2 = (S0 + maj) >>> 0;
      h = g;
      g = f;
      f = e;
      e = (d + t1) >>> 0;
      d = c;
      c = b;
      b = a;
      a = (t1 + t2) >>> 0;
    }
    H[0] = (H[0] + a) >>> 0;
    H[1] = (H[1] + b) >>> 0;
    H[2] = (H[2] + c) >>> 0;
    H[3] = (H[3] + d) >>> 0;
    H[4] = (H[4] + e) >>> 0;
    H[5] = (H[5] + f) >>> 0;
    H[6] = (H[6] + g) >>> 0;
    H[7] = (H[7] + h) >>> 0;
  }
  const out = new Uint8Array(32);
  const outView = new DataView(out.buffer);
  for (let i = 0; i < 8; i++) outView.setUint32(4 * i, H[i]);
  return out;
}

export function sha256Hex(input) {
  const bytes = typeof input === "string" ? new TextEncoder().encode(input) : input;
  return Array.from(sha256Bytes(bytes), (b) => b.toString(16).padStart(2, "0")).join("");
}
