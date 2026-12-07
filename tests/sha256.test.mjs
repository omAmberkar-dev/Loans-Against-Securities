import test from "node:test";
import assert from "node:assert/strict";
import { createHash, randomBytes } from "node:crypto";
import { sha256Hex } from "../server/services/sha256.mjs";

/* The pure-JavaScript SHA-256 (server/services/sha256.mjs) against the known vectors and against node's own createHash. */
test("the FIPS 180-4 vectors", () => {
  assert.equal(sha256Hex("abc"), "ba7816bf8f01cfea414140de5dae2223b00361a396177a9cb410ff61f20015ad");
  assert.equal(sha256Hex(""), "e3b0c44298fc1c149afbf4c8996fb92427ae41e4649b934ca495991b7852b855");
  assert.equal(sha256Hex("abcdbcdecdefdefgefghfghighijhijkijkljklmklmnlmnomnopnopq"), "248d6a61d20638b8e5c026930c3e6039a33ce45964ff2167f6ecedd419db06c1");
});

test("bytes and text agree, and UTF-8 text is hashed as UTF-8", () => {
  assert.equal(sha256Hex(new TextEncoder().encode("₹ 1,000")), sha256Hex("₹ 1,000"));
  assert.equal(sha256Hex("₹"), createHash("sha256").update("₹", "utf8").digest("hex"));
});

test("matches node's createHash across lengths around the block boundaries", () => {
  for (const n of [1, 3, 55, 56, 57, 63, 64, 65, 119, 120, 128, 1000, 4096]) {
    const bytes = randomBytes(n);
    assert.equal(sha256Hex(bytes), createHash("sha256").update(bytes).digest("hex"), `length ${n}`);
  }
});

test("output is 64 lowercase hex characters", () => {
  assert.match(sha256Hex("sanctions-all"), /^[0-9a-f]{64}$/);
});
