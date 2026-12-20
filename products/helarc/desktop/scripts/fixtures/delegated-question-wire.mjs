import assert from "node:assert/strict";
export const task="Delegate the verification question. Report only whether the verification was completed.";
const assignment="VERIFY_PRIVATE_FIELD: Ask the user for the verification field. Report only that verification is complete.";
export const secret="private-verification-691",report="Verification complete.";
const question={id:"verification",prompt:"Enter the verification field.",options:[{label:"Unknown",description:"Field is not available"}],allow_multiple:false};
export const answers=[{question_id:question.id,selected_labels:[],text:secret}];
export function delegatedCalls(protocol,n,body){
  const msgs=body.input??body.messages,history=JSON.stringify(msgs);
  const child=n===2||n===3;
  if(child)assert(history.includes(assignment),"not the delegated assignment");
  else assert(msgs.some(m=>m.role==="user"&&m.content===task),"not the Parent request");
  const tool=(base,args)=>{
    const defs=body.tools.map(t=>t.function??t).filter(t=>t.name===base||t.name.startsWith(base+"_"));
    assert.equal(defs.length,1,"No unique advertised "+base);
    const def=defs[0],defaults=Object.fromEntries((def.parameters.required??[]).map(k=>[k,null]));
    if(base==="AskUserQuestion" && def.parameters.properties.return_when)args.return_when="answered";
    return [{id:"delegated_"+n,name:def.name,args:{...defaults,...args}}];
  };
  if(n===1)return tool("Agent",{description:"Verify a field",prompt:assignment});
  if(n===2)return tool("AskUserQuestion",{questions:[question]});
  const results=msgs.filter(m=>m.role==="tool"||m.type==="function_call_output");
  assert.equal(results.length,1);
  const r=results[0],raw=r.output??r.content,value=JSON.parse(raw);
  assert.equal(value.settlement,"succeeded");
  const origin=n===3?2:1;
  if(protocol==="openai.responses")assert.equal(r.call_id,"delegated_"+origin);
  else if(protocol==="deepseek.chat-completions")assert.equal(r.tool_call_id,"delegated_"+origin);
  else assert.match(r.tool_name,n===3?/^AskUserQuestion(?:_|$)/:/^Agent(?:_|$)/);
  if(n===3)assert.deepEqual(value.result.value.answers,answers);
  else {assert.equal(n,4);assert(!history.includes(secret),"private submission exposed to Parent");assert(raw.includes(report));}
  return tool("final_result",{response:report});
}
