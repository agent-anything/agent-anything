import assert from "node:assert/strict";
import {createHash} from "node:crypto";
import {createReadStream} from "node:fs";
import {cp,mkdir,mkdtemp,readFile,readdir,realpath,writeFile} from "node:fs/promises";
import {createServer} from "node:http";
import {basename,join} from "node:path";
import {fileURLToPath} from "node:url";
import {answers,definition,responseFor} from "./fixtures/question-continuity-peer.mjs";
import {launchQuestionHost} from "./fixtures/launch-question-host.mjs";
import {openRegistrationPeer} from "@agent-anything/test-support/registration-peer";

const [mode,...args]=process.argv.slice(2);
assert(mode==="capture"&&(args.length===0||args.length===2&&args[0]==="--producer-main")||
  mode==="restore"&&args.length===1&&/^question-[\w-]+$/.test(args[0]),
  "Use capture [--producer-main <original built desktop dist/main>], or restore <retained question directory name>.");
const kitId=mode==="restore"?args[0]:undefined;
const producerMain=mode==="capture"?await realpath(args[1]??fileURLToPath(new URL("../dist/main/",import.meta.url))):undefined;
const archiveRoot=fileURLToPath(new URL("../../../../.artifacts/question-continuity/",import.meta.url));
await mkdir(archiveRoot,{recursive:true});
const kit=mode==="capture"?await mkdtemp(join(archiveRoot,"question-")):join(archiveRoot,kitId);
const working=mode==="capture"?kit:await mkdtemp(join(archiveRoot,"restore-"));
const source=join(kit,"product"),copy=join(working,"product");
console.log("Evidence directory:",working);
async function files(dir,prefix="") {
  const result={};
  for (const ent of await readdir(join(dir,prefix),{withFileTypes:true})) {
    const rel=prefix?prefix+"/"+ent.name:ent.name;
    assert(!ent.isSymbolicLink(),"Unexpected link in evidence: "+rel);
    if (ent.isDirectory()) Object.assign(result,await files(dir,rel));
    else {
      assert(ent.isFile());const hash=createHash("sha256");
      for await (const b of createReadStream(join(dir,rel))) hash.update(b);
      result[rel]=hash.digest("hex");
    }
  }
  return result;
}
const json=async path=>JSON.parse(await readFile(path,"utf8"));
const seal=mode==="restore"?await json(join(kit,"capture.json")):null;
let prior;
if (seal) {
  assert([1,2,3].includes(seal.format));
  assert.deepEqual(await files(source),seal.files,"Original product snapshot changed");
  const captured=await readFile(join(kit,"capture-1.request"));
  const returned=await readFile(join(kit,"capture-1.response"));
  const hash=b=>createHash("sha256").update(b).digest("hex");
  assert.equal(hash(captured),seal.requestHash);assert.equal(hash(returned),seal.responseHash);
  const cut=await json(join(source,"question-cut.json")), r=cut.ref;
  const name=definition(JSON.parse(captured),"AskUserQuestion").name;
  assert.equal(JSON.parse(returned).message.tool_calls[0].function.name,name);
  prior={name,result:{request_ref:r.protocol.owner+":"+r.protocol.kind+":"+r.id+"@"+r.requestVersion,answers}};
}
let ordinal=0,peerError=null;
const server=createServer(async(req,res)=>{
  try {
    assert.equal(req.method,"POST");assert.equal(req.url,"/api/chat");
    const n=++ordinal;const chunks=[];let size=0;
    for await (const chunk of req) {size+=chunk.length;assert(size<=4*1024*1024);chunks.push(chunk);}
    const bytes=Buffer.concat(chunks),body=JSON.parse(bytes);
    const path=join(working,mode+"-"+n);
    await writeFile(path+".request",bytes,{flag:"wx"});
    const envelope=responseFor(mode,n,body,prior);
    const response=Buffer.from(JSON.stringify(envelope)+(body.stream?"\n":""));
    await writeFile(path+".response",response,{flag:"wx"});
    res.writeHead(200,{"content-type":body.stream?"application/x-ndjson":"application/json"});res.end(response);
  } catch(e) {peerError??=e;res.writeHead(400,{"content-type":"application/json"});res.end('{"error":"controlled peer rejected input"}');}
});
// Never replace the endpoint frozen into the old Run. An occupied port blocks this attempt.
await new Promise((resolve,reject)=>{server.once("error",reject);server.listen(seal?.port??0,"127.0.0.1",resolve);});
const port=server.address().port,endpoint="http://127.0.0.1:"+port;
async function launch(dir,stage,expected) {
  try {await launchQuestionHost(dir,stage,expected,endpoint,"ollama.chat",{producerMain:stage==="question-capture"?producerMain:undefined});}
  finally {if(peerError)throw peerError;}
}
let effect;
try {
  if(mode==="capture"){
    await mkdir(source,{recursive:true});
    const ledger=join(kit,"registration.sqlite");
    effect=await openRegistrationPeer(ledger);
    const binding={origin:effect.origin,deadlineAt:new Date(Date.now()+86400000).toISOString()};
    await writeFile(join(source,"network-binding.json"),JSON.stringify(binding),{flag:"wx"});
    await launch(source,"question-capture",73);assert.equal(ordinal,1);
    const offered=definition(await json(join(kit,"capture-1.request")),"RegisterVerification");
    const atCut=effect.inspect();
    assert.equal(atCut.exchanges.length+atCut.registrations.length+atCut.unattributed,0,"Original question alone must not reach the registration peer");
    await effect.close();effect=null;
    const hashes=await files(source);
    assert(Object.keys(hashes).includes("execution/execution.sqlite"));
    assert(Object.keys(hashes).some(p=>p.startsWith("inspection/")&&p.endsWith("inspection.sqlite")));
    const hash=async ext=>createHash("sha256").update(await readFile(join(kit,"capture-1."+ext))).digest("hex");
    const digest=async path=>createHash("sha256").update(await readFile(path)).digest("hex");
    const cut=await json(join(source,"question-cut.json"));
    await writeFile(join(kit,"capture.json"),JSON.stringify({format:3,port,files:hashes,original:{root:cut.root,head:cut.durableHead,selection:cut.selection},
      requestHash:await hash("request"),
      responseHash:await hash("response"),producer:{protocol:"ollama.chat",application:await digest(join(producerMain,"HelarcApplicationServices.js")),
        registration:await digest(new URL("./fixtures/register-verification.mjs",import.meta.url))},
      effects:{binding,tool:offered.name,atCut,sha256:await digest(ledger)}},null,2),{flag:"wx"});
    console.log("Retained an unanswered question; not a recovery verdict. Archive:",basename(kit));
  } else {
    // Independent new work must actually advertise the new contract before the archive is opened by the product.
    await launch(join(working,"probe"),"question-probe",0);assert.equal(ordinal,1);
    await cp(source,copy,{recursive:true,force:false,errorOnExist:true});
    assert.deepEqual(await files(copy),seal.files);
    if(seal.format>=2){
      const ledger=join(working,"registration.sqlite");await cp(join(kit,"registration.sqlite"),ledger,{errorOnExist:true,force:false});
      assert.equal(createHash("sha256").update(await readFile(ledger)).digest("hex"),seal.effects.sha256);
      effect=await openRegistrationPeer(ledger,{port:Number(new URL(seal.effects.binding.origin).port)});
      assert.equal(effect.origin,seal.effects.binding.origin);assert.deepEqual(effect.inspect(),seal.effects.atCut);
    }
    await launch(copy,"question-restore",0);assert.equal(ordinal,2);
    if(effect){const x=effect.inspect();assert.deepEqual(x,seal.effects.atCut);assert.equal(x.exchanges.length+x.registrations.length+x.unattributed,0);}
    console.log("New-work contract and original answer-only recovery confirmed:",working);
  }
} finally {
  try {await effect?.close();}finally{
    const closed=new Promise(resolve=>server.close(resolve));server.closeAllConnections();await closed;
    if(seal)assert.deepEqual(await files(source),seal.files,"Archived source was modified");
  }
}
