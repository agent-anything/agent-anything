import {readFile} from "node:fs/promises";
import {join,basename} from "node:path";
import {MissingEvidence,hash} from "./case-kit.mjs";

// Observe independent OS reads, then match each handle to the effect owner's
// original action. Do not appoint the most recent active Child as the reader.
export async function materialReads(directory,tree){
  let data;try{data=await readFile(join(directory,"physical-file-reads.ndjson"),"utf8");}
  catch(e){if(e.code==="ENOENT")return {reads:[],unattributed:[]};throw e;}
  const byHandle=new Map(),reads=[],unattributed=[];
  const origins=tree.members.flatMap(member=>{
    if(!Array.isArray(member.observations))throw new MissingEvidence("Operation results were not included in the source tree");
    return member.observations.flatMap(obs=>{
      const result=obs.payload?.result,name=result?.output?.file_path;
      return typeof name==="string"?[{run:member.run,action:result.metadata?.actionId,file:basename(name),source:obs.id}]:[];
    });
  });
  for(const line of data.trimEnd().split("\n").filter(Boolean)){
    const row=JSON.parse(line),key=JSON.stringify([row.pid,row.handleId]);
    if(!row.handleId||!Array.isArray(row.executing))throw new MissingEvidence("Missing physical read identity");
    if(!byHandle.has(key))byHandle.set(key,[]);byHandle.get(key).push(row);
  }
  for(const [handle,chunks] of byHandle){
    const first=chunks[0],candidates=first.executing.flatMap(attempt=>origins
      .filter(o=>o.file===first.material&&o.action===attempt.action).map(o=>({...o,attempt:attempt.attempt})));
    const offsets=chunks.map(r=>({offset:r.position,size:Buffer.from(r.bytes,"base64").length,hash:hash(Buffer.from(r.bytes,"base64"))}));
    if(chunks.every(c=>!c.executing.length))continue; // Not a dispatched effect (for example, validation of a prepared action).
    if(candidates.length!==1||chunks.some(c=>c.material!==first.material||!c.executing.some(a=>a.attempt===candidates[0].attempt))){
      unattributed.push({handle,file:first.material,offsets,candidates});continue;
    }
    const {run,source,attempt,action}=candidates[0];
    const manifest=chunks.find(c=>c.position===0);
    const version=manifest&&/^revision=(\d+)\r?\n$/.exec(Buffer.from(manifest.bytes,"base64").toString());
    reads.push({actor:run,material:first.material,handle,source,attempt,action,offsets,...(version?{revision:Number(version[1])}:{})});
  }
  return {reads,unattributed};
}

export async function observedMaterialAttempts(directory,tree,material){
  const {reads,unattributed}=await materialReads(directory,tree);
  if(unattributed.some(r=>r.file===material))throw new MissingEvidence("Cannot attribute each physical read of "+material);
  const attempts=new Map();
  for(const row of reads.filter(r=>r.material===material)){
    const key=JSON.stringify([row.actor,row.action,row.attempt]);
    const item=attempts.get(key)??{actor:row.actor,action:row.action,attempt:row.attempt,revision:null,handles:[]};
    if(row.revision!==undefined&&item.revision!==null&&item.revision!==row.revision)
      throw new MissingEvidence("Physical reads of the original attempt disagree on material revision");
    item.revision=row.revision??item.revision;item.handles.push(row);attempts.set(key,item);
  }
  return [...attempts.values()];
}
