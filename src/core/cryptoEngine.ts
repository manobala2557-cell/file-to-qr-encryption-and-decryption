const MAGIC_FQ4E = [0x46, 0x51, 0x34, 0x45]; // "FQ4E"
const SALT_LEN = 16;
const IV_LEN = 12;
const ENVELOPE_HEADER_LEN = 4 + 4 + SALT_LEN + IV_LEN; // 36 bytes
const PBKDF2_ITERATIONS = 100_000;

function ensureWebCrypto(): SubtleCrypto {
  if (typeof crypto === "undefined" || !crypto.subtle) {
    throw new Error(
      "Web Crypto API is unavailable in this context. Run via localhost, HTTPS, Desktop, or Android app."
    );
  }
  return crypto.subtle;
}

async function deriveAesKey(
  password: string,
  salt: Uint8Array,
  usage: "encrypt" | "decrypt"
): Promise<CryptoKey> {
  const subtle = ensureWebCrypto();
  const normalized = password.trim();
  if (!normalized) {
    throw new Error("Please enter a password word.");
  }

  const keyMaterial = await subtle.importKey(
    "raw",
    new TextEncoder().encode(normalized) as BufferSource,
    "PBKDF2",
    false,
    ["deriveKey"]
  );

  return subtle.deriveKey(
    {
      name: "PBKDF2",
      salt: salt as BufferSource,
      iterations: PBKDF2_ITERATIONS,
      hash: "SHA-256",
    },
    keyMaterial,
    { name: "AES-GCM", length: 256 },
    false,
    [usage]
  );
}

/**
 * Packs encrypted bytes into an FQ4E binary envelope:
 * [0..3]   "FQ4E"
 * [4..7]   ciphertextLen (uint32 BE)
 * [8..23]  salt (16 bytes)
 * [24..35] iv (12 bytes)
 * [36..]   AES-256-GCM ciphertext + 16-byte auth tag
 */
export async function encryptToEnvelope(
  plaintext: Uint8Array,
  password: string
): Promise<Uint8Array> {
  const subtle = ensureWebCrypto();
  const salt = new Uint8Array(SALT_LEN);
  const iv = new Uint8Array(IV_LEN);
  crypto.getRandomValues(salt);
  crypto.getRandomValues(iv);

  const key = await deriveAesKey(password, salt, "encrypt");
  const encryptedBuf = await subtle.encrypt(
    { name: "AES-GCM", iv: iv as BufferSource },
    key,
    plaintext as BufferSource
  );
  const ciphertext = new Uint8Array(encryptedBuf);

  const envelope = new Uint8Array(ENVELOPE_HEADER_LEN + ciphertext.length);
  envelope.set(MAGIC_FQ4E, 0);
  const view = new DataView(envelope.buffer);
  view.setUint32(4, ciphertext.length, false);
  envelope.set(salt, 8);
  envelope.set(iv, 8 + SALT_LEN);
  envelope.set(ciphertext, ENVELOPE_HEADER_LEN);

  return envelope;
}

export function extractEncryptedEnvelope(paddedContainer: Uint8Array): Uint8Array {
  if (
    paddedContainer.length < ENVELOPE_HEADER_LEN + 16 ||
    paddedContainer[0] !== MAGIC_FQ4E[0] ||
    paddedContainer[1] !== MAGIC_FQ4E[1] ||
    paddedContainer[2] !== MAGIC_FQ4E[2] ||
    paddedContainer[3] !== MAGIC_FQ4E[3]
  ) {
    throw new Error("Invalid encrypted FileQR container.");
  }

  const view = new DataView(
    paddedContainer.buffer,
    paddedContainer.byteOffset,
    paddedContainer.byteLength
  );
  const ciphertextLen = view.getUint32(4, false);
  const totalLen = ENVELOPE_HEADER_LEN + ciphertextLen;
  if (ciphertextLen < 16 || totalLen > paddedContainer.length) {
    throw new Error("Corrupted encrypted FileQR envelope length.");
  }

  return paddedContainer.slice(0, totalLen);
}

export async function decryptFromEnvelope(
  envelope: Uint8Array,
  password: string
): Promise<Uint8Array> {
  const subtle = ensureWebCrypto();
  if (envelope.length < ENVELOPE_HEADER_LEN + 16) {
    throw new Error("Encrypted payload is incomplete.");
  }

  const view = new DataView(envelope.buffer, envelope.byteOffset, envelope.byteLength);
  const ciphertextLen = view.getUint32(4, false);
  const salt = envelope.slice(8, 8 + SALT_LEN);
  const iv = envelope.slice(8 + SALT_LEN, ENVELOPE_HEADER_LEN);
  const ciphertext = envelope.slice(
    ENVELOPE_HEADER_LEN,
    ENVELOPE_HEADER_LEN + ciphertextLen
  );

  const key = await deriveAesKey(password, salt, "decrypt");
  try {
    const decryptedBuf = await subtle.decrypt(
      { name: "AES-GCM", iv: iv as BufferSource },
      key,
      ciphertext as BufferSource
    );
    return new Uint8Array(decryptedBuf);
  } catch {
    throw new Error("Incorrect password word. Please enter the exact word used during encoding.");
  }
}