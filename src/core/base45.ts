// RFC 9285 Base45 — uses only the 45 characters in QR Code Alphanumeric Mode
const CHARSET = "0123456789ABCDEFGHIJKLMNOPQRSTUVWXYZ $%*+-./:";

export function encodeBase45(bytes: Uint8Array): string {
  let out = "";
  for (let i = 0; i < bytes.length; i += 2) {
    if (i + 1 < bytes.length) {
      const x = (bytes[i] << 8) + bytes[i + 1];
      const e = Math.floor(x / 2025);
      const rem = x % 2025;
      const d = Math.floor(rem / 45);
      const c = rem % 45;
      out += CHARSET[c] + CHARSET[d] + CHARSET[e];
    } else {
      const x = bytes[i];
      const d = Math.floor(x / 45);
      const c = x % 45;
      out += CHARSET[c] + CHARSET[d];
    }
  }
  return out;
}

export function decodeBase45(str: string): Uint8Array {
  const result: number[] = [];
  for (let i = 0; i < str.length; i += 3) {
    if (i + 2 < str.length) {
      const c = CHARSET.indexOf(str[i]);
      const d = CHARSET.indexOf(str[i + 1]);
      const e = CHARSET.indexOf(str[i + 2]);
      if (c < 0 || d < 0 || e < 0) throw new Error("Invalid Base45 character");
      const x = c + d * 45 + e * 2025;
      if (x > 0xffff) throw new Error("Base45 overflow");
      result.push((x >> 8) & 0xff, x & 0xff);
    } else if (i + 1 < str.length) {
      const c = CHARSET.indexOf(str[i]);
      const d = CHARSET.indexOf(str[i + 1]);
      if (c < 0 || d < 0) throw new Error("Invalid Base45 character");
      const x = c + d * 45;
      if (x > 0xff) throw new Error("Base45 byte overflow");
      result.push(x & 0xff);
    } else {
      throw new Error("Invalid Base45 length");
    }
  }
  return new Uint8Array(result);
}