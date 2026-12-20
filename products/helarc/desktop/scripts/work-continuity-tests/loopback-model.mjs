import assert from "node:assert/strict";
import {createServer} from "node:http";
import {writeFile} from "node:fs/promises";
import {join} from "node:path";
import {encodeControlledCalls} from "../fixtures/controlled-question-response.mjs";

const paths={"openai.responses":"/v1/responses","ollama.chat":"/api/chat","deepseek.chat-completions":"/chat/completions"};
export async function openLoopbackModel(directory,protocol,{maxGenerations,maxMeasurements,prefix="generation",port=0}){
  assert(Object.hasOwn(paths,protocol));assert(Number.isSafeInteger(maxGenerations)&&maxGenerations>0);
  const slots=[];let n=0,measures=0,failure;
  async function exchange(req,res){
    assert.equal(req.method,"POST");const chunks=[];let length=0;
    for await(const part of req){length+=part.length;assert(length<=4*1024*1024);chunks.push(part);}
    const bytes=Buffer.concat(chunks),body=JSON.parse(bytes);
    if(protocol==="openai.responses"&&req.url==="/v1/responses/input_tokens"){
      assert(++measures<=maxMeasurements);res.writeHead(200,{"content-type":"application/json"}).end(JSON.stringify({object:"response.input_tokens",input_tokens:200}));return;
    }
    assert.equal(req.url,paths[protocol]);const ordinal=++n;assert(ordinal<=maxGenerations);
    const path=join(directory,prefix+"-"+ordinal);
    await writeFile(path+".request",bytes,{flag:"wx"});
    slots[ordinal]={bytes,body,async reply(calls,text){
      const {mime,payload}=encodeControlledCalls(protocol,body,ordinal,calls,text);
      const result=Buffer.from(payload);await writeFile(path+".response",result,{flag:"wx"});
      slots[ordinal].response=result;res.writeHead(200,{"content-type":mime}).end(result);return result;
    }};
  }
  const server=createServer((req,res)=>{exchange(req,res).catch(e=>{failure??=e;res.destroy();});});
  await new Promise((ok,fail)=>server.once("error",fail).listen(port,"127.0.0.1",ok));
  const origin="http://127.0.0.1:"+server.address().port;
  return {slots,origin,endpoint:origin+(protocol==="openai.responses"?"/v1":""),failure:()=>failure,
    async close(){const closed=new Promise(ok=>server.close(ok));server.closeAllConnections();await closed;if(failure)throw failure;}};
}
