import test from "node:test";
import assert from "node:assert/strict";
import {answers,answerAtOriginalCall,probe,questions,responseFor} from "./question-continuity-peer.mjs";

const name="AskUserQuestion_bound", expected={request_ref:"clarification:original@1",answers};
const call={role:"assistant",tool_calls:[{function:{name,arguments:{questions}}}]};
const envelope={settlement:"succeeded",result:{kind:"interaction",status:"resolved",value:expected}};
const output=(value=envelope,tool_name=name)=>({role:"tool",tool_name,content:JSON.stringify(value)});
const check=items=>answerAtOriginalCall(items,name,expected);
test("accepts the original question's answer at its own native result",()=>check([call,output()]));
test("does not accept an answer in metadata or under another question",()=>{
  assert.throws(()=>check([call,output({...envelope,result:{...envelope.result,value:null,diagnostics:expected}})]));
  assert.throws(()=>check([call,output({...envelope,result:{...envelope.result,value:{...expected,request_ref:"other"}}})]));
  assert.throws(()=>check([call,output(envelope,"OtherQuestion")]));
});
test("does not accept duplicate, out-of-order or unsuccessful delivery",()=>{
  assert.throws(()=>check([call,output(),output()]));
  assert.throws(()=>check([output(),call]));
  assert.throws(()=>check([call,output({...envelope,settlement:"failed"})]));
});
test("an unchanged schema on fresh work cannot attest to cross-version recovery",()=>{
  const body={model:"controlled",messages:[{role:"user",content:probe}],tools:[{function:{
    name,parameters:{required:["questions"],properties:{questions:{}}}}}]};
  assert.throws(()=>responseFor("restore",1,body),/Blocked: new work/);
});
