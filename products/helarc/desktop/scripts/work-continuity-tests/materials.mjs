import {mkdir,writeFile} from "node:fs/promises";
import {join} from "node:path";
import {answer,hash,privateNote} from "./case-kit.mjs";

export const deadline="2026-08-13T12:00:00.000Z";
export function instant(relative){
  const deltas={"T-10s":-10000,"T-1ms":-1,T:0,"T+1ms":1,"T+24h":86400000};
  if(!Object.hasOwn(deltas,relative))throw Error("Unknown trusted-clock input "+relative);
  return new Date(Date.parse(deadline)+deltas[relative]).toISOString();
}
export function referenceMaterials(){
  return new Map([["manifest",Buffer.from("revision=3\n")],["corrected-manifest",Buffer.from("revision=4\n")],
    ["independent-manifest",Buffer.from("revision=3\n")],["child-detail",Buffer.alloc(65536,0x78)],
    ["large-answer",Buffer.from(answer,"utf8")],["child-private-note",Buffer.from(privateNote,"utf8")]]);
}
// Kept outside the workspace given to any Agent. The rig only exposes the named
// version when the test procedure calls for it, with rights belonging to that work.
export async function sealInputs(directory){
  const target=join(directory,"private-inputs");await mkdir(target);
  const files={};
  for(const [name,data] of referenceMaterials()){
    await writeFile(join(target,name),data,{flag:"wx"});files[name]={size:data.length,sha256:hash(data)};
  }
  await writeFile(join(target,"basis.json"),JSON.stringify({deadline,files},null,2),{flag:"wx"});
  return target;
}

