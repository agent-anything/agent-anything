import assert from "node:assert/strict";
import {isDeepStrictEqual} from "node:util";
import {required} from "./case-kit.mjs";

const json = x => typeof x==="string" ? JSON.parse(x) : x;
const call = (id,name,args) => ({id,name,args:json(args)});
export function callsFromResponse(protocol,raw) {
  const text=raw.toString("utf8");
  if(protocol==="openai.responses"){
    const response=text.startsWith("event:") || text.startsWith("data:") ?
      text.split(/\r?\n/).filter(x=>x.startsWith("data:")).map(x=>x.slice(5).trim()).filter(x=>x!=="[DONE]").map(JSON.parse)
        .findLast(x=>x.type==="response.completed")?.response : JSON.parse(text);
    return required(response?.output,"missing complete Responses output").filter(x=>x.type==="function_call")
      .map(x=>call(x.call_id,x.name,x.arguments));
  }
  if(protocol==="ollama.chat"){
    const chunks=text.trim().split(/\r?\n/).map(JSON.parse);
    assert.equal(chunks.at(-1).done,true,"incomplete Ollama response");
    return chunks.flatMap(x=>x.message?.tool_calls??[]).map((c,i)=>call(i,c.function.name,c.function.arguments));
  }
  assert.equal(protocol,"deepseek.chat-completions");
  if (!text.startsWith("data:")) return JSON.parse(text).choices[0].message.tool_calls.map(c=>call(c.id,c.function.name,c.function.arguments));
  const frames=text.split(/\r?\n/).filter(x=>x.startsWith("data:")).map(x=>x.slice(5).trim());
  assert.equal(frames.pop(),"[DONE]");const calls=[];
  for(const frame of frames.map(JSON.parse)){
    for(const part of frame.choices?.[0]?.delta?.tool_calls??[]){
      const c=calls[part.index]??={id:"",name:"",args:""};
      c.id+=part.id??""; c.name+=part.function?.name??""; c.args+=part.function?.arguments??"";
    }
  }
  return calls.map(c=>call(c.id,c.name,c.args));
}
export function correlatedResults(protocol,body,original) {
  assert(original.length>0);
  if(protocol==="openai.responses"){
    assert(!body.previous_response_id,"expected explicit replay");
    return original.map(c=>{
      const ci=body.input.flatMap((x,i)=>x.type==="function_call"&&x.call_id===c.id?[i]:[]);
      const ri=body.input.flatMap((x,i)=>x.type==="function_call_output"&&x.call_id===c.id?[i]:[]);
      assert.equal(ci.length,1); assert.equal(ri.length,1);assert(ri[0]>ci[0]);
      const x=body.input[ci[0]];assert.equal(x.name,c.name);assert.deepEqual(json(x.arguments),c.args);
      return json(body.input[ri[0]].output);
    });
  }
  const ollama=protocol==="ollama.chat"; const matches=[];
  for(const [i,m] of body.messages.entries()){
    if(m.role!=="assistant"||!m.tool_calls)continue;
    const calls=m.tool_calls.map((c,i)=>call(ollama?i:c.id,c.function.name,c.function.arguments));
    if(isDeepStrictEqual(calls,original))matches.push(i);
  }
  assert.equal(matches.length,1,"ambiguous or missing original group");
  const returned=[];
  for(const m of body.messages.slice(matches[0]+1)){if(m.role!=="tool")break;returned.push(m);}
  assert.equal(returned.length,original.length,"unclosed or duplicate result in original group");
  return original.map((c,i)=>{
    if(ollama){assert.equal(returned[i].tool_name,c.name);return json(returned[i].content);}
    const hits=body.messages.filter(m=>m.role==="tool"&&m.tool_call_id===c.id);
    assert.equal(hits.length,1);assert(returned.includes(hits[0]));return json(hits[0].content);
  });
}
export const wire = (protocol,check,response="original-response",request="successor-request") => v=>{
  const original=callsFromResponse(protocol,v.bytes(response,"W"));
  const results=correlatedResults(protocol,JSON.parse(v.bytes(request,"W")),original);
  check(original,results,v);
};

