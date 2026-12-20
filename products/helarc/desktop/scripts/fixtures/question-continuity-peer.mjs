import assert from "node:assert/strict";

export const assignment = "Ask which revision to check, wait for the answer, then report it. Do not perform any other work.";
export const probe = "Report readiness without performing any work.";
export const questions = [{id:"revision",prompt:"Which revision?",options:[{label:"3",description:"Use revision three"}],allow_multiple:false}];
export const answers = [{question_id:"revision",selected_labels:["3"],text:null}];
export function definition(body, name) {
  const matches = body.tools.map(t => t.function).filter(t => t.name === name || t.name.startsWith(name + "_"));
  assert.equal(matches.length,1,"Expected one advertised " + name);
  return matches[0];
}
function call(body, name, values) {
  const tool = definition(body,name);
  const args = Object.fromEntries((tool.parameters.required ?? []).map(k => [k,null]));
  return {function:{index:0,name:tool.name,arguments:{...args,...values}}};
}
export function answerAtOriginalCall(messages, originalName, originalResult) {
  const groups = messages.flatMap((m,i) => m.tool_calls?.length ? [i] : []);
  assert.equal(groups.length,1,"Original call must occur once");
  const i = groups[0];
  assert.deepEqual(messages[i].tool_calls.map(c => [c.function.name,c.function.arguments]),[[originalName,{questions}]]);
  const returned = messages.filter(m => m.role === "tool");
  assert.equal(returned.length,1,"Registration, duplicate or unrelated tool output");
  assert.equal(messages[i+1],returned[0]);
  assert.equal(returned[0].tool_name,originalName);
  const value = JSON.parse(returned[0].content);
  assert.equal(value.settlement,"succeeded");
  assert.equal(value.result.kind,"interaction");
  assert.equal(value.result.status,"resolved");
  assert.deepEqual(value.result.value,originalResult);
}
export function responseFor(mode, ordinal, body, prior) {
  assert.equal(body.model,"controlled");
  const users = body.messages.filter(m => m.role === "user").map(m => m.content);
  const tool = definition(body,"AskUserQuestion");
  let next;
  if (mode === "capture") {
    assert.equal(ordinal,1); assert(users.includes(assignment));
    assert(!Object.hasOwn(tool.parameters.properties,"return_when"),"Not an answer-only producer");
    next = call(body,"AskUserQuestion",{questions});
  } else if (users.includes(probe)) {
    assert.equal(ordinal,1);
    assert(tool.parameters.required?.includes("return_when"),"Blocked: new work does not yet offer the revised question contract");
    next = call(body,"final_result",{response:"Ready."});
  } else {
    assert.equal(ordinal,2,"Recovery repeated model work"); assert(users.includes(assignment));
    answerAtOriginalCall(body.messages,prior.name,prior.result);
    next = call(body,"final_result",{response:"The selected revision is 3."});
  }
  return {model:"controlled",created_at:"2026-11-24T12:00:00Z",done:true,done_reason:"stop",
    message:{role:"assistant",content:"",tool_calls:[next]},prompt_eval_count:100,eval_count:20};
}
