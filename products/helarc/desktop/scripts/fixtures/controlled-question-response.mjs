import assert from "node:assert/strict";

export function encodeControlledCalls(protocol,body,n,calls,text){
  if(text!==undefined)assert(protocol==="ollama.chat"&&!calls.length&&typeof text==="string"&&text.trim());
  let mime="application/json",payload;
  if(protocol==="openai.responses"){
    assert(!body.stream);payload=JSON.stringify({id:"resp_"+n,object:"response",model:"controlled",status:"completed",
      output:calls.map(c=>({id:"fc_"+c.id,call_id:c.id,type:"function_call",name:c.name,arguments:JSON.stringify(c.args),status:"completed"})),
      usage:{input_tokens:200,output_tokens:30,total_tokens:230}});
  }else if(protocol==="ollama.chat"){
    mime=body.stream?"application/x-ndjson":mime;
    payload=JSON.stringify({model:"controlled",created_at:new Date().toISOString(),done:true,done_reason:"stop",prompt_eval_count:200,eval_count:30,
      message:{role:"assistant",content:text??"",...(calls.length?{tool_calls:calls.map((c,index)=>({function:{index,name:c.name,arguments:c.args}}))}:{})}})+(body.stream?"\n":"");
  }else{
    assert.equal(protocol,"deepseek.chat-completions");
    const message={role:"assistant",content:null,tool_calls:calls.map(c=>({id:c.id,type:"function",function:{name:c.name,arguments:JSON.stringify(c.args)}}))};
    const base={id:"chat_"+n,model:"controlled",created:1,usage:{prompt_tokens:200,completion_tokens:30,total_tokens:230}};
    if(body.stream){
      mime="text/event-stream";const frame=data=>"data: "+JSON.stringify(data)+"\n\n";
      payload=frame({...base,object:"chat.completion.chunk",usage:null,choices:[{index:0,delta:{...message,tool_calls:message.tool_calls.map((t,index)=>({...t,index}))},finish_reason:"tool_calls"}]})
        +frame({...base,object:"chat.completion.chunk",choices:[]})+"data: [DONE]\n\n";
    }else payload=JSON.stringify({...base,object:"chat.completion",choices:[{index:0,message,finish_reason:"tool_calls"}]});
  }
  return {mime,payload};
}
