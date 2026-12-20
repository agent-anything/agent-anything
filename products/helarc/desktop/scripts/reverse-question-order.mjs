import assert from "node:assert/strict";
import {createServer} from "node:http";
import {mkdtemp,readFile,writeFile} from "node:fs/promises";
import {tmpdir} from "node:os";
import {join} from "node:path";
import {launchQuestionHost} from "./fixtures/launch-question-host.mjs";
import {assertReturnedPairs,questionCalls,task} from "./fixtures/reverse-question-wire.mjs";
import {delegatedCalls} from "./fixtures/delegated-question-wire.mjs";
import {encodeControlledCalls} from "./fixtures/controlled-question-response.mjs";

const [protocol,...extra]=process.argv.slice(2);
const paths={"ollama.chat":"/api/chat","openai.responses":"/v1/responses","deepseek.chat-completions":"/chat/completions"};
const delegated=extra.length===1&&extra[0]==="delegated";
assert((delegated||!extra.length)&&Object.hasOwn(paths,protocol),"Select one protocol and optional delegated mode");
const dir=await mkdtemp(join(tmpdir(),"helarc-question-order-"));
console.log("Controlled protocol evidence:",dir);
let ordinal=0,counts=0,original,peerError,wireReferences;
const server=createServer(async(req,res)=>{
  try {
    assert.equal(req.method,"POST");const chunks=[];let len=0;
    for await(const chunk of req){len+=chunk.length;assert(len<4*1024*1024);chunks.push(chunk);}
    const bytes=Buffer.concat(chunks),body=JSON.parse(bytes);
    if(protocol==="openai.responses"&&req.url==="/v1/responses/input_tokens"){
      assert(++counts<=(delegated?8:4));await writeFile(join(dir,"measure-"+counts+".request"),bytes,{flag:"wx"});
      res.writeHead(200,{"content-type":"application/json"});res.end(JSON.stringify({object:"response.input_tokens",input_tokens:200}));return;
    }
    assert.equal(req.url,paths[protocol]);
    const n=++ordinal;assert(n<=(delegated?4:2),"Unexpected additional task generation");
    const prefix=join(dir,"generation-"+n);
    await writeFile(prefix+".request",bytes,{flag:"wx"});
    const messages=body.input??body.messages;if(!delegated)assert(messages.some(m=>m.role==="user"&&m.content===task));
    let calls;
    if(delegated)calls=delegatedCalls(protocol,n,body);
    else if(n===1){original=questionCalls(body);calls=original;}
    else {
      wireReferences=assertReturnedPairs(protocol,body,original);
      const tool=body.tools.map(t=>t.function??t).find(t=>/^final_result(?:_|$)/.test(t.name));assert(tool);
      const args=Object.fromEntries((tool.parameters.required??[]).map(k=>[k,null]));
      calls=[{id:"final_answer",name:tool.name,args:{...args,response:"Revision 3; colour blue."}}];
    }
    const {mime,payload}=encodeControlledCalls(protocol,body,n,calls);
    await writeFile(prefix+".response",payload,{flag:"wx"});res.writeHead(200,{"content-type":mime});res.end(payload);
  }catch(error){peerError??=error;res.writeHead(400,{"content-type":"application/json"});res.end('{"error":"controlled question case rejected"}');}
});
await new Promise((ok,fail)=>{server.once("error",fail);server.listen(0,"127.0.0.1",ok);});
try{
  const base="http://127.0.0.1:"+server.address().port+(protocol==="openai.responses"?"/v1":"");
  await launchQuestionHost(dir,delegated?"question-delegated":"question-reverse",0,base,protocol);assert.equal(ordinal,delegated?4:2);
  if(!delegated){
  const {resultReferences}=JSON.parse(await readFile(join(dir,"result.json"),"utf8"));
  assert.deepEqual(wireReferences,resultReferences,"Wire association differs from the original questions' actual settlements");
  assert.notDeepEqual(wireReferences.revision,wireReferences.colour);
  }
}finally{
  server.closeAllConnections();await new Promise(ok=>server.close(ok));
  if(peerError)throw peerError;
}
