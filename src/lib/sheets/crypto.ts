import { env } from "cloudflare:workers";

const encoder = new TextEncoder();
const decoder = new TextDecoder();

function toBase64(bytes: Uint8Array): string {
    let binary = "";
    for (const byte of bytes) binary += String.fromCharCode(byte);
    return btoa(binary);
}

function fromBase64(value: string): Uint8Array<ArrayBuffer> {
    const binary = atob(value);
    const bytes = new Uint8Array(new ArrayBuffer(binary.length));
    for (let i = 0; i < binary.length; i++) bytes[i] = binary.charCodeAt(i);
    return bytes;
}

async function encryptionKey(): Promise<CryptoKey> {
    const configured = env.SHEETS_TOKEN_KEY;
    if (!configured) throw new Error("SHEETS_TOKEN_KEY is not configured");
    let raw: Uint8Array<ArrayBuffer>;
    try {
        raw = fromBase64(configured);
    } catch {
        throw new Error("SHEETS_TOKEN_KEY must be base64 encoded");
    }
    if (raw.length !== 32) throw new Error("SHEETS_TOKEN_KEY must decode to 32 bytes");
    return crypto.subtle.importKey("raw", raw, "AES-GCM", false, ["encrypt", "decrypt"]);
}

/** Encrypts an OAuth refresh token for storage in D1. */
export async function encryptToken(token: string): Promise<string> {
    const key = await encryptionKey();
    const iv = crypto.getRandomValues(new Uint8Array(12));
    const ciphertext = await crypto.subtle.encrypt({ name: "AES-GCM", iv }, key, encoder.encode(token));
    return `v1.${toBase64(iv)}.${toBase64(new Uint8Array(ciphertext))}`;
}

export async function decryptToken(stored: string): Promise<string> {
    const [version, ivValue, ciphertextValue] = stored.split(".");
    if (version !== "v1" || !ivValue || !ciphertextValue) throw new Error("Stored Google token is malformed");
    const key = await encryptionKey();
    const plaintext = await crypto.subtle.decrypt(
        { name: "AES-GCM", iv: fromBase64(ivValue) },
        key,
        fromBase64(ciphertextValue),
    );
    return decoder.decode(plaintext);
}
