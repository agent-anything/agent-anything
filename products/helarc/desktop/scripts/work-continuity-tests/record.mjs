import {mkdir, mkdtemp, writeFile} from "node:fs/promises";
import {join} from "node:path";
import {Blocked, MissingEvidence, UnreachedPrerequisite, hash} from "./case-kit.mjs";
import {openBundle,verifyActionReceipt,verifyWireRequirement} from "./evidence.mjs";
import {sealInputs} from "./materials.mjs";

export async function inspectRecordingBinding(c, rig) {
  for (const method of ["preflight","open","perform","capture","close"]) {
    if (typeof rig?.[method] !== "function") throw new Blocked("missing recording facility: "+method);
  }
  const operations=c.steps.filter(x=>x.action).map(({action,args})=>({action,args}));
  const requiredActions=[...new Set(operations.map(x=>x.action))];
  const cuts=c.steps.filter(x=>x.cut).map(x=>x.cut);
  const info=await rig.preflight({case:c.id,requiredActions,cuts,operations});
  if(!info?.site || !info.build || info.isolated!==true || !info.protocol)throw new Blocked("missing isolated formal composition/build/binding");
  const missing=requiredActions.filter(x=>!info.actions?.includes(x));
  if(missing.length)throw new Blocked("missing driver actions: "+missing.join(", "));
  if(info.case!==c.id || cuts.some(x=>!info.cuts?.includes(x)))throw new Blocked("case composition or observation points not bound: "+c.id);
  if(c.id.startsWith("07-") && c.id.split("/")[1]!==info.protocol)throw new Blocked("wrong native protocol for "+c.id);
  if(!c.id.startsWith("12-") && info.transport!=="loopback")throw new Blocked("controlled cases require isolated loopback transport");
  return info;
}

// A rig is test infrastructure. It drives the public entrypoints and reads individual
// evidence owners; it is not a product extension or a second decision maker.
export async function recordCase(c,rig,base,authorize,checkRetained) {
  await mkdir(base,{recursive:true}); const dir=await mkdtemp(join(base,"site-"));
  const manifest={format:1,case:c.id,steps:[],artifacts:{}};
  let serial=0, closed=false;
  const needsLive=c.id.startsWith("12-");
  async function put(channel,b){
    const name=channel+"-"+(++serial),file=name+".dat";
    await writeFile(join(dir,file),b,{flag:"wx"});
    manifest.artifacts[name]={channel,file,sha256:hash(b)};return name;
  }
  async function save(){await writeFile(join(dir,"manifest.json"),JSON.stringify(manifest,null,2),{flag:"wx"});}
  async function close(){
    if(closed)return;closed=true;
    try{await rig.close();}finally{await save();}
  }
  return {dir,open:async()=>{
    const info=await inspectRecordingBinding(c,rig);
    if(needsLive){
      if(!authorize||authorize.case!==c.id||authorize.protocol!==info.protocol||authorize.model!==info.model||
          authorize.configuration!==info.configuration||typeof authorize.remoteRetention!=="boolean"||
          !Number.isFinite(Date.parse(authorize.expires))||Date.now()>=Date.parse(authorize.expires)||
          !["generation","measurement","input"].every(k=>Number.isSafeInteger(authorize[k])&&authorize[k]>0)||
          !Number.isFinite(authorize.cost)||authorize.cost<0)throw new Blocked("missing or mismatched case-scoped authorization");
      if(!info.enforcesTreeBudget||info.remoteRetention!==authorize.remoteRetention)throw new Blocked("live rig cannot enforce authorized scope");
    }
    Object.assign(manifest,{site:info.site,build:info.build,protocol:info.protocol,live:needsLive,
      ...(needsLive?{authorization:{case:c.id,protocol:authorize.protocol,model:authorize.model,expires:authorize.expires}}:{})});
    const privateInputs=await sealInputs(dir);
    await rig.open(needsLive?authorize:undefined,{privateInputs});
  },act:async(action,args)=>{
    const ordinal=manifest.steps.length+1;
    let receipt;
    if(action==="openRetained" && checkRetained){
      try{checkRetained(args[0],args[1],args[3]);}
      catch(error){
        if(!(error instanceof UnreachedPrerequisite))throw error;
        receipt={status:"blocked",prerequisite:error.source,reason:error.message};
      }
    }
    receipt??=await rig.perform(action,args);
    if(!receipt)throw new MissingEvidence("no operation witness: "+action);
    let wireRequirement;
    if(receipt.wireRequirement){
      const {kind,data}=receipt.wireRequirement;
      if(receipt.status!=="blocked"||!Buffer.isBuffer(data))throw new MissingEvidence("invalid native prerequisite evidence");
      verifyWireRequirement(c.id,action,kind,data);
      wireRequirement={kind,source:await put("W",data)};
    }
    const witness=await put("driver",Buffer.from(JSON.stringify({site:manifest.site,build:manifest.build,
      step:ordinal,action,args,status:receipt.status,detail:receipt.witness,reason:receipt.reason,prerequisite:receipt.prerequisite})));
    manifest.steps.push({action,witness,...(wireRequirement?{wireRequirement}:{})});
    verifyActionReceipt(action,args,{...receipt,detail:receipt.witness});
  },observe:async(cut)=>{
    const step=manifest.steps.length+1, snapshot=await rig.capture(cut);
    const refs={},tables={},bindings={},bytes={};
    for(const [key,raw] of Object.entries(snapshot.sources)){
      const {channel,values,scope,boundary,complete}=raw;
      if(!["E","X","W","D","I"].includes(channel)||!scope||!boundary||complete!==true)
        throw new MissingEvidence("missing owner coverage for "+key);
      const original=await put(channel,Buffer.from(JSON.stringify({values,scope,boundary,complete,channel,step,cut,
        site:manifest.site,build:manifest.build})));refs[key]=original;
    }
    function mapped(input){
      const result={};for(const [k,s] of Object.entries(input)){
        if(!Object.hasOwn(refs,s.source))throw new MissingEvidence("unresolved source for "+k);
        result[k]={...s,source:refs[s.source]};}return result;
    }
    Object.assign(tables,mapped(snapshot.tables));Object.assign(bindings,mapped(snapshot.bindings));
    for(const [key,s] of Object.entries(snapshot.bytes??{})){
      if(!Buffer.isBuffer(s.data))throw new MissingEvidence("expected unmodified received bytes for "+key);
      bytes[key]={source:await put(s.channel,s.data),channel:s.channel};
    }
    manifest.steps.push({cut,tables,bindings,bytes});
    // Use the very same decoder as offline replay; never grade a separate in-memory verdict.
    const bundle=await openBundle(dir,manifest);
    return bundle.checkpointAt(step,cut);
  },end:async()=>{},close};
}

