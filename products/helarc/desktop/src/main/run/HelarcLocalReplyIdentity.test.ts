import {mkdtemp,readFile,rm,writeFile} from "node:fs/promises";
import {tmpdir} from "node:os";
import {join} from "node:path";
import {it,expect} from "vitest";
import {openHelarcLocalReplyIdentity} from "./HelarcLocalReplyIdentity.js";

it("concurrent first windows keep one identity; loss of protection or corruption cannot silently replace it",async()=>{
  const dir=await mkdtemp(join(tmpdir(),"helarc-reply-id-"));
  const protection={isEncryptionAvailable:()=>true,encryptString:(s:string)=>Buffer.from(s).toString("base64"),
    decryptString:(s:string)=>Buffer.from(s,"base64").toString()};
  try {
    const ids=await Promise.all(Array.from({length:8},()=>openHelarcLocalReplyIdentity(dir,protection)));
    expect(new Set(ids).size).toBe(1);
    const file=join(dir,"local-reply-identity.v1"),original=await readFile(file);
    await expect(openHelarcLocalReplyIdentity(dir,{...protection,isEncryptionAvailable:()=>false})).rejects.toThrow(/protection/);
    expect(await readFile(file)).toEqual(original);
    await writeFile(file,"invalid envelope");
    await expect(openHelarcLocalReplyIdentity(dir,protection)).rejects.toThrow(/invalid/);
    expect(await readFile(file,"utf8")).toBe("invalid envelope");
  } finally {await rm(dir,{recursive:true,force:true});}
});
