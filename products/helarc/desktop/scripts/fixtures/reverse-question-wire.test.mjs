import assert from "node:assert/strict";
import test from "node:test";
import {answerFor,assertReturnedPairs,pairs,questionCalls} from "./reverse-question-wire.mjs";

const original=questionCalls({tools:[{name:"AskUserQuestion_bound",parameters:{required:["questions","return_when"]}}]});
function history(protocol,swap){
  const output=i=>JSON.stringify({settlement:"succeeded",result:{value:{status:"answered",
    request_ref:"original-"+i,answers:answerFor(pairs[i])}}});
  if(protocol==="openai.responses")return {input:[
    ...original.map(c=>({type:"function_call",call_id:c.id,name:c.name,arguments:JSON.stringify(c.args)})),
    ...[1,0].map(i=>({type:"function_call_output",call_id:original[i].id,output:output(swap?1-i:i)}))]};
  const ollama=protocol==="ollama.chat";
  return {messages:[{role:"assistant",tool_calls:original.map(c=>({id:ollama?undefined:c.id,
    function:{name:c.name,arguments:ollama?c.args:JSON.stringify(c.args)}}))},
    ...(ollama?[0,1]:[1,0]).map(i=>({role:"tool",tool_name:ollama?original[i].name:undefined,
      tool_call_id:ollama?undefined:original[i].id,content:output(swap?1-i:i)}))]};
}
for(const protocol of ["openai.responses","deepseek.chat-completions","ollama.chat"]){
  test(protocol+" attributes both answers to the original calls",()=>{
    assert.deepEqual(assertReturnedPairs(protocol,history(protocol,false),original),{revision:"original-0",colour:"original-1"});
  });
  test(protocol+" rejects both correct answers delivered to the wrong calls",()=>{
    assert.throws(()=>assertReturnedPairs(protocol,history(protocol,true),original));
  });
}
