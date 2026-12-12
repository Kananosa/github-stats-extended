const PREFIX = "gse.v1.";
const IV_BYTES = 12;
const TAG_BYTES = 16;
const utf8 = new TextEncoder();

/** @returns {Uint8Array<ArrayBuffer>} Decoded bytes for Web Crypto. */
function fromBase64(value) {
  return Uint8Array.from(atob(value), (char) => char.charCodeAt(0));
}

/** @returns {string} Standard padded base64 for the storage format. */
function toBase64(bytes) {
  return btoa(String.fromCharCode(...bytes));
}

export class TokenDecryptionError extends Error {}

export class AccessTokenCipher {
  #keys;

  static async fromSecret(secret) {
    const values = (secret ?? "")
      .split(",")
      .map((s) => s.trim())
      .filter(Boolean);
    if (!values.length) {
      throw new Error(
        "Set TOKEN_ENCRYPTION_KEY to store or decrypt OAuth tokens.",
      );
    }
    const keys = [];
    for (const value of values) {
      let bytes;
      try {
        bytes = /^[0-9a-f]{64}$/i.test(value)
          ? Uint8Array.from(value.match(/../g), (hex) => parseInt(hex, 16))
          : fromBase64(value.replaceAll("-", "+").replaceAll("_", "/"));
      } catch {
        // Report the invalid binding without its value.
      }
      if (bytes?.length !== 32) {
        throw new Error(
          "Invalid TOKEN_ENCRYPTION_KEY: expected 32 bytes per key (base64 or hex).",
        );
      }
      keys.push(
        await crypto.subtle.importKey("raw", bytes, "AES-GCM", false, [
          "encrypt",
          "decrypt",
        ]),
      );
    }
    return new AccessTokenCipher(keys);
  }

  constructor(keys) {
    this.#keys = keys;
  }

  async encrypt(token, userId) {
    const iv = crypto.getRandomValues(new Uint8Array(IV_BYTES));
    const sealed = new Uint8Array(
      await crypto.subtle.encrypt(
        {
          name: "AES-GCM",
          iv,
          additionalData: utf8.encode(userId),
          tagLength: TAG_BYTES * 8,
        },
        this.#keys[0],
        utf8.encode(token),
      ),
    );
    // Web Crypto appends the tag. The backend's versioned format stores it before the ciphertext.
    return (
      PREFIX +
      [iv, sealed.subarray(-TAG_BYTES), sealed.subarray(0, -TAG_BYTES)]
        .map(toBase64)
        .join(".")
    );
  }

  async open(value, userId) {
    if (!value.startsWith(PREFIX)) {
      return { token: value, current: false };
    }
    let iv, tag, ciphertext;
    try {
      const parts = value.slice(PREFIX.length).split(".");
      if (parts.length !== 3) {
        throw new Error();
      }
      [iv, tag, ciphertext] = parts.map(fromBase64);
      if (iv.length !== IV_BYTES || tag.length !== TAG_BYTES) {
        throw new Error();
      }
    } catch {
      throw new TokenDecryptionError("Malformed encrypted access token.");
    }
    const sealed = new Uint8Array(ciphertext.length + TAG_BYTES);
    sealed.set(ciphertext);
    sealed.set(tag, ciphertext.length);
    const algorithm = {
      name: "AES-GCM",
      iv,
      additionalData: utf8.encode(userId),
      tagLength: TAG_BYTES * 8,
    };
    for (const [index, key] of this.#keys.entries()) {
      try {
        const plaintext = await crypto.subtle.decrypt(algorithm, key, sealed);
        return {
          token: new TextDecoder().decode(plaintext),
          current: index === 0,
        };
      } catch (err) {
        if (err.name !== "OperationError") {
          throw err;
        }
      }
    }
    throw new TokenDecryptionError(
      "No configured key can decrypt the stored access token for this user.",
    );
  }
}
