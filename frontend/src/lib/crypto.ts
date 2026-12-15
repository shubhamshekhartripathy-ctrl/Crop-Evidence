/** SHA-256 via crypto.subtle (requires https or localhost) + token minting. */

export async function sha256Hex(input: Blob | ArrayBuffer | string): Promise<string> {
  let buf: ArrayBuffer;
  if (typeof input === "string") {
    buf = new TextEncoder().encode(input).buffer as ArrayBuffer;
  } else if (input instanceof Blob) {
    buf = await input.arrayBuffer();
  } else {
    buf = input;
  }
  const digest = await crypto.subtle.digest("SHA-256", buf);
  return [...new Uint8Array(digest)]
    .map((b) => b.toString(16).padStart(2, "0"))
    .join("");
}

/** 256-bit token, generated on the device. Server stores only its hash. */
export function newUploadToken(): string {
  const bytes = crypto.getRandomValues(new Uint8Array(32));
  return [...bytes].map((b) => b.toString(16).padStart(2, "0")).join("");
}

export function newClientId(): string {
  return crypto.randomUUID();
}
