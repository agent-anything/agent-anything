import assert from "node:assert/strict";

export const task="Ask for the revision and the manifest colour separately, then report both answers.";
export const pairs=[["revision","Which revision?","3"],["colour","Which manifest colour?","\u84dd"]];
export const answerFor=([id,,label])=>[{question_id:id,selected_labels:[label],text:null}];
function question([id,prompt,label]) {
  return {return_when:"answered",questions:[{id,prompt,options:[{label,description:"Choose "+label}],allow_multiple:false}]};
}
export function questionCalls(body) {
  const tools=body.tools.map(t=>t.function??t);
  const ask=tools.find(t=>/^AskUserQuestion(?:_|$)/.test(t.name));
  assert(ask?.parameters.required?.includes("return_when"),"Blocked: answer-mode contract not exposed");
  return pairs.map((p,i)=>({id:"question_"+i,name:ask.name,args:question(p)}));
}
export function assertReturnedPairs(protocol,body,original) {
  const messages=body.input??body.messages;
  let results,calls;
  if(protocol==="openai.responses"){
    assert(!body.previous_response_id,"This case exercises explicit history only");
    calls=messages.filter(i=>i.type==="function_call").map(c=>({id:c.call_id,name:c.name,args:JSON.parse(c.arguments)}));
    results=messages.filter(i=>i.type==="function_call_output").map(i=>[i.call_id,JSON.parse(i.output)]);
    for(const output of messages.filter(i=>i.type==="function_call_output")){
      const pos=messages.findIndex(i=>i.type==="function_call"&&i.call_id===output.call_id);
      assert(pos>=0&&pos<messages.indexOf(output));
    }
  } else {
    const groups=messages.filter(m=>m.tool_calls?.length);
    assert.equal(groups.length,1);
    calls=groups[0].tool_calls.map((c,i)=>({id:protocol==="ollama.chat"?i:c.id,name:c.function.name,
      args:protocol==="ollama.chat"?c.function.arguments:JSON.parse(c.function.arguments)}));
    const returned=messages.filter(i=>i.role==="tool");
    assert(returned.every(i=>messages.indexOf(i)>messages.indexOf(groups[0])));
    results=returned.map((m,i)=>{
      if(protocol==="ollama.chat")assert.equal(m.tool_name,original[i]?.name);
      return [protocol==="ollama.chat"?i:m.tool_call_id,JSON.parse(m.content)];
    });
  }
  assert.deepEqual(calls,original.map((c,i)=>({...c,id:protocol==="ollama.chat"?i:c.id})));
  assert.equal(results.length,2);
  const references={};
  for(const [i,pair] of pairs.entries()){
    const match=results.filter(([key])=>key===(protocol==="ollama.chat"?i:original[i].id));
    assert.equal(match.length,1);
    const {settlement,result}=match[0][1];
    assert.equal(settlement,"succeeded");
    assert(result.value.request_ref,"No reference to the answered request");
    references[pair[0]]=result.value.request_ref;
    assert.deepEqual(result.value.answers,answerFor(pair));
    if(result.value.status!==undefined)assert.equal(result.value.status,"answered");
  }
  return references;
}
