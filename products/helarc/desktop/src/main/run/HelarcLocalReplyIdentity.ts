import {createHash, randomBytes, randomUUID} from "node:crypto";
import {link, mkdir, readFile, unlink, writeFile} from "node:fs/promises";
import {join} from "node:path";

interface UserProtection {
  isEncryptionAvailable(): boolean;
  encryptString(value: string): string;
  decryptString(value: string): string;
}

/** The execution store gets only a reference. Possessing that store is not proof of identity. */
export async function openHelarcLocalReplyIdentity(directory: string, protection: UserProtection): Promise<string> {
  if (!protection.isEncryptionAvailable()) throw new Error("local_reply_identity_protection_unavailable");
  await mkdir(directory, {recursive:true});
  const path = join(directory, "local-reply-identity.v1");
  const read = async () => {
    const envelope = await readFile(path, "utf8");
    const secret = protection.decryptString(envelope);
    if (!/^helarc-reply-v1:[a-f0-9]{64}$/.test(secret)) throw new Error("local_reply_identity_invalid");
    return "local-profile:" + createHash("sha256").update(secret).digest("hex");
  };
  try { return await read(); }
  catch (error) { if ((error as NodeJS.ErrnoException).code !== "ENOENT") throw error; }

  const temporary = join(directory, randomUUID()+".reply-identity.tmp");
  const secret = "helarc-reply-v1:" + randomBytes(32).toString("hex");
  await writeFile(temporary, protection.encryptString(secret), {flag:"wx",mode:0o600,flush:true});
  try {
    // Publish a complete envelope only if no other window has already won.
    try { await link(temporary, path); }
    catch (error) { if ((error as NodeJS.ErrnoException).code !== "EEXIST") throw error; }
  } finally { await unlink(temporary); }
  return read();
}
