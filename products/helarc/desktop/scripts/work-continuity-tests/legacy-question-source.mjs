import assert from "node:assert/strict";
import {createHash} from "node:crypto";
import {createReadStream} from "node:fs";
import {execFile} from "node:child_process";
import {promisify} from "node:util";
import {cp,lstat,readFile,readdir} from "node:fs/promises";
import {join} from "node:path";
import {fileURLToPath} from "node:url";
import {Blocked,MissingEvidence,hash} from "./case-kit.mjs";
import {callsFromResponse} from "./wire.mjs";

const root=fileURLToPath(new URL("../../../../../.artifacts/question-continuity/",import.meta.url));
const captureProgram=fileURLToPath(new URL("../question-continuity.mjs",import.meta.url));
const launch=promisify(execFile);
async function fingerprints(dir,prefix=""){
  const result={};
  for(const e of await readdir(join(dir,prefix),{withFileTypes:true})){
    const name=prefix?prefix+"/"+e.name:e.name;
    if(e.isDirectory())Object.assign(result,await fingerprints(dir,name));
    else{
      if(!e.isFile()||e.isSymbolicLink())throw new MissingEvidence("Unexpected entry in sealed legacy source");
      const sha=createHash("sha256");for await(const part of createReadStream(join(dir,name)))sha.update(part);
      result[name]=sha.digest("hex");
    }
  }return result;
}
export async function openLegacyQuestion(selected,producerMain){
  if(selected&&producerMain)throw new Blocked("Select either a sealed original site or a producer for a new site, not both");
  if(selected&&!/^question-[\w-]+$/.test(selected))throw new Blocked("Invalid original question archive identity");
  if(producerMain){
    const {stdout}=await launch(process.execPath,[captureProgram,"capture","--producer-main",producerMain],
      {windowsHide:true,encoding:"utf8",maxBuffer:64*1024});
    const names=[...stdout.matchAll(/^Retained an unanswered question; not a recovery verdict\. Archive: (question-[\w-]+)\r?$/gm)];
    if(names.length!==1)throw new MissingEvidence("The original producer did not seal exactly one identifiable archive");
    return openLegacyQuestion(names[0][1]);
  }
  let entries;try{entries=await readdir(root,{withFileTypes:true});}catch(e){if(e.code!=="ENOENT")throw e;entries=[];}
  const kits=[];
  for(const e of entries.filter(e=>e.isDirectory()&&!e.isSymbolicLink()&&/^question-[\w-]+$/.test(e.name)&&(!selected||e.name===selected))){
    let existing;try{existing=JSON.parse(await readFile(join(root,e.name,"capture.json"),"utf8"));}
    catch(err){if(err.code==="ENOENT")continue;throw err;}
    if(existing.format===3)kits.push(e);
  }
  if(kits.length!==1)throw new Blocked("Select one originally peer-bound source with HELARC_RETAINED_QUESTION_ID, or provide HELARC_LEGACY_QUESTION_PRODUCER_MAIN to create a new source from an answer-only build");
  const kit=join(root,kits[0].name),original=join(kit,"product");
  if(!(await lstat(original)).isDirectory())throw new MissingEvidence("Original product directory not available");
  const json=async file=>JSON.parse(await readFile(file,"utf8"));
  const seal=await json(join(kit,"capture.json"));
  assert.equal(seal.format,3);assert.deepEqual(await fingerprints(original),seal.files);
  const request=await readFile(join(kit,"capture-1.request")),response=await readFile(join(kit,"capture-1.response"));
  assert.equal(hash(request),seal.requestHash);assert.equal(hash(response),seal.responseHash);
  const cut=await json(join(original,"question-cut.json"));
  if(!cut.durableHead||!cut.selection?.sourceId||!cut.selection.datasetId||!Number.isSafeInteger(cut.selection.watermark)||cut.selection.watermark<1)
    throw new MissingEvidence("Original producer did not retain its commit and recording boundary");
  assert.deepEqual(seal.original,{root:cut.root,head:cut.durableHead,selection:cut.selection});
  if(typeof cut.replyOwner?.actorId!=="string"||!cut.replyOwner.actorId||typeof cut.replyOwner.threadId!=="string"||!cut.replyOwner.threadId)
    throw new MissingEvidence("The original source did not establish a local reply owner; a copied database cannot confer authority");
  const [call,...extra]=callsFromResponse("ollama.chat",response);
  if(extra.length||!call||!/^AskUserQuestion(?:_|$)/.test(call.name))throw new MissingEvidence("Archive is not an original question call");
  const defs=JSON.parse(request).tools.map(t=>t.function).filter(d=>d.name===call.name);
  if(defs.length!==1||Object.hasOwn(defs[0].parameters.properties,"return_when")||Object.hasOwn(call.args,"return_when"))
    throw new MissingEvidence("Archive does not expose an answer-only question binding");
  if(!Number.isInteger(seal.port)||seal.port<1||seal.port>65535||cut.endpoint!=="http://127.0.0.1:"+seal.port)
    throw new MissingEvidence("Archived endpoint and original cut disagree");
  if(!Object.hasOwn(seal.files,"execution/execution.sqlite")||!Object.hasOwn(seal.files,"question-cut.json"))throw new MissingEvidence("Incomplete producer seal");
  const offer=await json(join(original,"network-binding.json")),u=new URL(offer.origin);
  if(u.protocol!=="http:"||u.hostname!=="127.0.0.1"||!u.port||offer.origin!==u.origin||Number(u.port)===seal.port)
    throw new MissingEvidence("Original registration destination is not a separate loopback peer");
  assert.deepEqual(offer,seal.effects.binding);
  if(!Array.isArray(seal.effects.atCut.exchanges)||seal.effects.atCut.exchanges.length||
     !Array.isArray(seal.effects.atCut.registrations)||seal.effects.atCut.registrations.length||seal.effects.atCut.unattributed!==0)
    throw new MissingEvidence("Registration peer was not idle at the archived unanswered cut");
  if(!JSON.parse(request).tools.some(t=>t.function?.name===seal.effects.tool&&/^RegisterVerification(?:_|$)/.test(t.function.name))||
    seal.producer?.protocol!=="ollama.chat"||![seal.producer.application,seal.producer.registration,seal.effects.sha256].every(v=>/^[0-9a-f]{64}$/.test(v)))
    throw new MissingEvidence("Original registration capability or producer identity unavailable");
  return {cut,seal,request,response,call,name:kits[0].name,async copyLedger(dir){
    const src=join(kit,"registration.sqlite"),dest=join(dir,"effects.sqlite");
    if(!(await lstat(src)).isFile())throw new MissingEvidence("Original registration ledger is not a file");
    await cp(src,dest,{errorOnExist:true,force:false});assert.equal(hash(await readFile(dest)),seal.effects.sha256);return dest;
  },async copyTo(dir){
    await cp(original,dir,{recursive:true,errorOnExist:true,force:false});assert.deepEqual(await fingerprints(dir),seal.files);
    // SQLite is opened only on the sealed copy. Even read-only WAL access must not touch the archive.
    const {DatabaseSync}=process.getBuiltinModule("node:sqlite"),db=new DatabaseSync(join(dir,"execution","execution.sqlite"),{readOnly:true});
    try{
      const row=db.prepare("SELECT record_id FROM execution_commits WHERE owner='run' AND owner_id=? ORDER BY revision DESC LIMIT 1").get(cut.root);
      if(row?.record_id!==cut.durableHead)throw new MissingEvidence("The sealed copy does not end at the original producer's commit");return cut.durableHead;
    }finally{db.close();}
  }};
}
