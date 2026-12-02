/**
 * Pure JavaScript FIPS 46-3 DES-ECB block cipher with Skland-compatible null padding.
 * Avoids OpenSSL 3 ERR_OSSL_EVP_UNSUPPORTED on legacy single DES in Node 20/22/24.
 */

const IP = [
  58, 50, 42, 34, 26, 18, 10, 2,
  60, 52, 44, 36, 28, 20, 12, 4,
  62, 54, 46, 38, 30, 22, 14, 6,
  64, 56, 48, 40, 32, 24, 16, 8,
  57, 49, 41, 33, 25, 17, 9, 1,
  59, 51, 43, 35, 27, 19, 11, 3,
  61, 53, 45, 37, 29, 21, 13, 5,
  63, 55, 47, 39, 31, 23, 15, 7,
];

const FP = [
  40, 8, 48, 16, 56, 24, 64, 32,
  39, 7, 47, 15, 55, 23, 63, 31,
  38, 6, 46, 14, 54, 22, 62, 30,
  37, 5, 45, 13, 53, 21, 61, 29,
  36, 4, 44, 12, 52, 20, 60, 28,
  35, 3, 43, 11, 51, 19, 59, 27,
  34, 2, 42, 10, 50, 18, 58, 26,
  33, 1, 41, 9, 49, 17, 57, 25,
];

const E = [
  32, 1, 2, 3, 4, 5,
  4, 5, 6, 7, 8, 9,
  8, 9, 10, 11, 12, 13,
  12, 13, 14, 15, 16, 17,
  16, 17, 18, 19, 20, 21,
  20, 21, 22, 23, 24, 25,
  24, 25, 26, 27, 28, 29,
  28, 29, 30, 31, 32, 1,
];

const P = [
  16, 7, 20, 21, 29, 12, 28, 17,
  1, 15, 23, 26, 5, 18, 31, 10,
  2, 8, 24, 14, 32, 27, 3, 9,
  19, 13, 30, 6, 22, 11, 4, 25,
];

const PC1 = [
  57, 49, 41, 33, 25, 17, 9,
  1, 58, 50, 42, 34, 26, 18,
  10, 2, 59, 51, 43, 35, 27,
  19, 11, 3, 60, 52, 44, 36,
  63, 55, 47, 39, 31, 23, 15,
  7, 62, 54, 46, 38, 30, 22,
  14, 6, 61, 53, 45, 37, 29,
  21, 13, 5, 28, 20, 12, 4,
];

const PC2 = [
  14, 17, 11, 24, 1, 5,
  3, 28, 15, 6, 21, 10,
  23, 19, 12, 4, 26, 8,
  16, 7, 27, 20, 13, 2,
  41, 52, 31, 37, 47, 55,
  30, 40, 51, 45, 33, 48,
  44, 49, 39, 56, 34, 53,
  46, 42, 50, 36, 29, 32,
];

const SHIFTS = [1, 1, 2, 2, 2, 2, 2, 2, 1, 2, 2, 2, 2, 2, 2, 1];

const SBOX = [
  [
    14, 4, 13, 1, 2, 15, 11, 8, 3, 10, 6, 12, 5, 9, 0, 7,
    0, 15, 7, 4, 14, 2, 13, 1, 10, 6, 12, 11, 9, 5, 3, 8,
    4, 1, 14, 8, 13, 6, 2, 11, 15, 12, 9, 7, 3, 10, 5, 0,
    15, 12, 8, 2, 4, 9, 1, 7, 5, 11, 3, 14, 10, 0, 6, 13,
  ],
  [
    15, 1, 8, 14, 6, 11, 3, 4, 9, 7, 2, 13, 12, 0, 5, 10,
    3, 13, 4, 7, 15, 2, 8, 14, 12, 0, 1, 10, 6, 9, 11, 5,
    0, 14, 7, 11, 10, 4, 13, 1, 5, 8, 12, 6, 9, 3, 2, 15,
    13, 8, 10, 1, 3, 15, 4, 2, 11, 6, 7, 12, 0, 5, 14, 9,
  ],
  [
    10, 0, 9, 14, 6, 3, 15, 5, 1, 13, 12, 7, 11, 4, 2, 8,
    13, 7, 0, 9, 3, 4, 6, 10, 2, 8, 5, 14, 12, 11, 15, 1,
    13, 6, 4, 9, 8, 15, 3, 0, 11, 1, 2, 12, 5, 10, 14, 7,
    1, 10, 13, 0, 6, 9, 8, 7, 4, 15, 14, 3, 11, 5, 2, 12,
  ],
  [
    7, 13, 14, 3, 0, 6, 9, 10, 1, 2, 8, 5, 11, 12, 4, 15,
    13, 8, 11, 5, 6, 15, 0, 3, 4, 7, 2, 12, 1, 10, 14, 9,
    10, 6, 9, 0, 12, 11, 7, 13, 15, 1, 3, 14, 5, 2, 8, 4,
    3, 15, 0, 6, 10, 1, 13, 8, 9, 4, 5, 11, 12, 7, 2, 14,
  ],
  [
    2, 12, 4, 1, 7, 10, 11, 6, 8, 5, 3, 15, 13, 0, 14, 9,
    14, 11, 2, 12, 4, 7, 13, 1, 5, 0, 15, 10, 3, 9, 8, 6,
    4, 2, 1, 11, 10, 13, 7, 8, 15, 9, 12, 5, 6, 3, 0, 14,
    11, 8, 12, 7, 1, 14, 2, 13, 6, 15, 0, 9, 10, 4, 5, 3,
  ],
  [
    12, 1, 10, 15, 9, 2, 6, 8, 0, 13, 3, 4, 14, 7, 5, 11,
    10, 15, 4, 2, 7, 12, 9, 5, 6, 1, 13, 14, 0, 11, 3, 8,
    9, 14, 15, 5, 2, 8, 12, 3, 7, 0, 4, 10, 1, 13, 11, 6,
    4, 3, 2, 12, 9, 5, 15, 10, 11, 14, 1, 7, 6, 0, 8, 13,
  ],
  [
    4, 11, 2, 14, 15, 0, 8, 13, 3, 12, 9, 7, 5, 10, 6, 1,
    13, 0, 11, 7, 4, 9, 1, 10, 14, 3, 5, 12, 2, 15, 8, 6,
    1, 4, 11, 13, 12, 3, 7, 14, 10, 15, 6, 8, 0, 5, 9, 2,
    6, 11, 13, 8, 1, 4, 10, 7, 9, 5, 0, 15, 14, 2, 3, 12,
  ],
  [
    13, 2, 8, 4, 6, 15, 11, 1, 10, 9, 3, 14, 5, 0, 12, 7,
    1, 15, 13, 8, 10, 3, 7, 4, 12, 5, 6, 11, 0, 14, 9, 2,
    7, 11, 4, 1, 9, 12, 14, 2, 0, 6, 10, 13, 15, 3, 5, 8,
    2, 1, 14, 7, 4, 10, 8, 13, 15, 12, 9, 0, 3, 5, 6, 11,
  ],
];

function bytesToBits(buf) {
  const bits = new Uint8Array(buf.length * 8);
  for (let i = 0; i < buf.length; i++) {
    const b = buf[i];
    for (let j = 0; j < 8; j++) {
      bits[i * 8 + j] = (b >>> (7 - j)) & 1;
    }
  }
  return bits;
}

function bitsToBytes(bits) {
  const out = Buffer.alloc(bits.length / 8);
  for (let i = 0; i < out.length; i++) {
    let val = 0;
    for (let j = 0; j < 8; j++) {
      val = (val << 1) | bits[i * 8 + j];
    }
    out[i] = val;
  }
  return out;
}

function permute(bits, table) {
  const out = new Uint8Array(table.length);
  for (let i = 0; i < table.length; i++) {
    out[i] = bits[table[i] - 1];
  }
  return out;
}

function leftRotate28(half, shift) {
  const out = new Uint8Array(28);
  for (let i = 0; i < 28; i++) {
    out[i] = half[(i + shift) % 28];
  }
  return out;
}

function generateSubkeys(key8) {
  const keyBits = bytesToBits(key8);
  const pc1 = permute(keyBits, PC1);
  let left = pc1.subarray(0, 28);
  let right = pc1.subarray(28, 56);

  const subkeys = [];
  for (let round = 0; round < 16; round++) {
    left = leftRotate28(left, SHIFTS[round]);
    right = leftRotate28(right, SHIFTS[round]);
    const combined = new Uint8Array(56);
    combined.set(left, 0);
    combined.set(right, 28);
    subkeys.push(permute(combined, PC2));
  }
  return subkeys;
}

function feistel(right32, subkey48) {
  const expanded = permute(right32, E);
  const sboxOut = new Uint8Array(32);

  for (let box = 0; box < 8; box++) {
    const offset = box * 6;
    const b0 = expanded[offset] ^ subkey48[offset];
    const b1 = expanded[offset + 1] ^ subkey48[offset + 1];
    const b2 = expanded[offset + 2] ^ subkey48[offset + 2];
    const b3 = expanded[offset + 3] ^ subkey48[offset + 3];
    const b4 = expanded[offset + 4] ^ subkey48[offset + 4];
    const b5 = expanded[offset + 5] ^ subkey48[offset + 5];

    const row = (b0 << 1) | b5;
    const col = (b1 << 3) | (b2 << 2) | (b3 << 1) | b4;
    const val = SBOX[box][row * 16 + col];

    const outOffset = box * 4;
    sboxOut[outOffset] = (val >>> 3) & 1;
    sboxOut[outOffset + 1] = (val >>> 2) & 1;
    sboxOut[outOffset + 2] = (val >>> 1) & 1;
    sboxOut[outOffset + 3] = val & 1;
  }

  return permute(sboxOut, P);
}

function encryptBlock(block8, subkeys) {
  const bits = bytesToBits(block8);
  const permuted = permute(bits, IP);
  let left = permuted.subarray(0, 32);
  let right = permuted.subarray(32, 64);

  for (let round = 0; round < 16; round++) {
    const fOut = feistel(right, subkeys[round]);
    const nextRight = new Uint8Array(32);
    for (let i = 0; i < 32; i++) {
      nextRight[i] = left[i] ^ fOut[i];
    }
    left = right;
    right = nextRight;
  }

  // Final swap: right || left before inverse initial permutation
  const preOutput = new Uint8Array(64);
  preOutput.set(right, 0);
  preOutput.set(left, 32);
  return bitsToBytes(permute(preOutput, FP));
}

/**
 * Encrypt data with single DES in ECB mode using null padding (always appends 1..8 zero bytes,
 * matching Python's `padding_len = 8 - (len(data) % 8)`).
 * @param {Buffer|Uint8Array|string} key
 * @param {Buffer|Uint8Array|string} data
 * @returns {Buffer}
 */
export function desEncryptEcbNullPad(key, data) {
  const keyBuf = Buffer.isBuffer(key) ? key : Buffer.from(key);
  const dataBuf = Buffer.isBuffer(data) ? data : Buffer.from(data);

  const key8 = Buffer.alloc(8, 0);
  keyBuf.subarray(0, 8).copy(key8);

  const paddingLen = 8 - (dataBuf.length % 8);
  const padded = Buffer.alloc(dataBuf.length + paddingLen, 0);
  dataBuf.copy(padded);

  const subkeys = generateSubkeys(key8);
  const out = Buffer.alloc(padded.length);

  for (let offset = 0; offset < padded.length; offset += 8) {
    const blockOut = encryptBlock(padded.subarray(offset, offset + 8), subkeys);
    blockOut.copy(out, offset);
  }
  return out;
}
