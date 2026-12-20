import {readFile, realpath, stat} from "node:fs/promises";
import {isAbsolute, relative, resolve, sep} from "node:path";
import {Blocked, MissingEvidence, UnreachedPrerequisite, hash, required} from "./case-kit.mjs";

const channels=new Set(["E","X","W","D","I","driver"]);
export function verifyWireRequirement(id,action,kind,bytes){
  const asksForNewContract=action==="nativeReply"&&(/^07-0[123]\//.test(id)||/^05-0[1-7]$/.test(id)||/^08-08\/(?:reference|verbatim)$/.test(id));
  evidence((asksForNewContract||id==="04-08"&&action==="probeFreshQuestionContract")&&kind==="question_return_when_required","wrong native prerequisite");
  let body;try{body=JSON.parse(bytes);}catch{throw new MissingEvidence("invalid native request");}
  evidence(Array.isArray(body.tools) && Array.isArray(id.endsWith("/openai.responses")?body.input:body.messages),"not a complete native tool request");
  const defs=body.tools.map(t=>t.function??t).filter(t=>/^AskUserQuestion(?:_|$)/.test(t.name));
  evidence(defs.length===1 && Array.isArray(defs[0].parameters?.required) && !defs[0].parameters.required.includes("return_when"),
    "original request does not establish the claimed legacy question binding");
}
function evidence(condition,message){if(!condition)throw new MissingEvidence(message);}
export function verifyActionReceipt(action,args,receipt){
  if(receipt.status==="blocked" && receipt.prerequisite){
    const p=receipt.prerequisite;
    evidence(action==="openRetained" && p.id===args[0] && p.requiredCut===args[1] && (!p.missingFact || p.missingFact===args[3]) &&
      typeof p.failedAt==="string" && p.failedAt.length && typeof p.site==="string" && p.site.length,
      "unmatched source prerequisite");
    throw new UnreachedPrerequisite(p);
  }
  if(receipt.status==="blocked")throw new Blocked(receipt.reason??action);
  evidence(receipt.status==="performed" && receipt.detail,"action was not observed: "+action);
  if(action==="openRetained"){
    const r=receipt.detail;
    evidence(r.case===args[0] && r.cut===args[1] && r.readerScope===args[2] &&
      r.readOnly===true && r.originalBuild && r.binding && r.sourceDigest,
      "cannot reuse a different cut, binding or reader scope");
  }
}
function inside(base,path){const rel=relative(base,path);return rel!==""&&rel!==".."&&!rel.startsWith(".."+sep)&&!isAbsolute(rel);}
function pointer(root,path){
  evidence(typeof path==="string" && (path===""||path.startsWith("/")),"invalid evidence pointer");
  for(const k of path===""?[]:path.slice(1).split("/").map(k=>k.replaceAll("~1","/").replaceAll("~0","~"))){
    evidence(root!==null&&typeof root==="object"&&Object.hasOwn(root,k),"missing source field "+path);root=root[k];
  }return root;
}
export async function openBundle(directory, inProgress) {
  let base,manifest;
  try {base=await realpath(directory);
    if(inProgress)manifest=inProgress;
    else {
      const path=await realpath(resolve(base,"manifest.json"));evidence(inside(base,path),"manifest escaped bundle");
      evidence((await stat(path)).size<=8*1024*1024,"oversized manifest");manifest=JSON.parse(await readFile(path,"utf8"));
    }
  }catch(e){throw new MissingEvidence("cannot open evidence manifest: "+e.message);}
  evidence(manifest.format===1 && typeof manifest.site==="string" && manifest.site.length && manifest.build && Array.isArray(manifest.steps),"invalid evidence manifest");
  let index=0;
  async function bytes(name,channel){
    const spec=required(manifest.artifacts?.[name],"missing artifact "+name);
    evidence(channels.has(spec.channel) && (!channel||spec.channel===channel),"wrong source channel for "+name);
    evidence(typeof spec.file==="string"&&!isAbsolute(spec.file)&&/^[0-9a-f]{64}$/.test(spec.sha256),"invalid artifact ref "+name);
    try{
      const path=await realpath(resolve(base,spec.file));evidence(inside(base,path),"artifact escaped bundle");
      const st=await stat(path);evidence(st.isFile()&&st.size<=64*1024*1024,"invalid artifact size "+name);
      const b=await readFile(path);evidence(hash(b)===spec.sha256,"original artifact hash changed: "+name);
      return b;
    }catch(e){throw new MissingEvidence("cannot read "+name+": "+e.message);}
  }
  async function json(name,channel){
    try{return JSON.parse(await bytes(name,channel));}catch(e){throw new MissingEvidence("invalid source "+name+": "+e.message);}
  }
  async function next(kind,name) {
    const s=manifest.steps[index++];
    evidence(s && s[kind]===name,"missing or out-of-order "+kind+" "+name+" at step "+index);
    return s;
  }
  async function open(c){
    if(manifest.case!==c.id)throw new Blocked("bundle is for "+manifest.case+", not "+c.id);
    if(c.id.startsWith("07-"))evidence(c.id.split("/")[1]===manifest.protocol,"wrong wire protocol for this case");
    if(c.id.startsWith("12-"))evidence(manifest.live===true && manifest.protocol && manifest.authorization,"no separately authorized live site");
  }
  async function checkpointAt(ordinal,cut){
    const s=manifest.steps[ordinal-1],tables={},bindings={}, buffers=new Map(), cache=new Map();
    evidence(s?.cut===cut,"missing checkpoint "+cut);
    async function source(name,channel){
      if(!cache.has(name))cache.set(name,await json(name,channel));
      const doc=cache.get(name);
      evidence(manifest.artifacts[name].channel===channel && doc.channel===channel&&doc.site===manifest.site&&doc.build===manifest.build&&
        doc.step===ordinal&&doc.cut===cut,"source does not identify requested checkpoint: "+name);
      return doc;
    }
    for(const [alias,spec] of Object.entries(s.bindings??{})){
      const ch=manifest.artifacts?.[spec.source]?.channel;
      evidence(ch&&ch!=="driver","unwitnessed identity "+alias);
      bindings[alias]=pointer(await source(spec.source,ch),spec.path);
    }
    for(const [t,spec] of Object.entries(s.tables??{})){
      const ch=t.split(".")[0];evidence(channels.has(ch)&&ch!=="driver","bad table "+t);
      const doc=await source(spec.source,ch), scope=required(doc.scope,"no evidence scope");
      evidence(doc.complete===true && scope && doc.boundary,"missing coverage or observation boundary: "+t);
      const rows=pointer(doc,spec.path);
      evidence(Array.isArray(rows),"expected collection at "+t);
      tables[t]={source:spec.source,complete:true,rows:spec.columns?rows.map(row=>Object.fromEntries(
        Object.entries(spec.columns).map(([key,path])=>[key,pointer(row,path)]))):rows};
    }
    for(const [key,ref] of Object.entries(s.bytes??{})){
      const ch=ref.channel; evidence(channels.has(ch)&&ch!=="driver","unwitnessed raw bytes");
      buffers.set(key,await bytes(ref.source,ch));
    }
    return {tables,bindings,byteRefs:s.bytes??{},bytes:key=>required(buffers.get(key),"missing original bytes "+key)};
  }
  return {open,checkpointAt, async act(action,args){
    const s=await next("action",action);
    const witness=await json(s.witness,"driver");
    evidence(witness.site===manifest.site&&witness.build===manifest.build&&witness.step===index&&witness.action===action,"unmatched driver action");
    evidence(JSON.stringify(witness.args)===JSON.stringify(args),"wrong action inputs: "+action);
    if(s.wireRequirement){
      evidence(witness.status==="blocked","native prerequisite contradicts driver receipt");
      verifyWireRequirement(manifest.case,action,s.wireRequirement.kind,await bytes(s.wireRequirement.source,"W"));
    }
    verifyActionReceipt(action,args,witness);
  },async observe(cut){await next("cut",cut);return checkpointAt(index,cut);},
  async end(){evidence(index===manifest.steps.length,"unconsumed captured steps");},async close(){}};
}

