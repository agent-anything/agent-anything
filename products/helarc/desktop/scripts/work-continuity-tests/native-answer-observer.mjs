import {isDeepStrictEqual as same} from "node:util";
import {MissingEvidence,hash} from "./case-kit.mjs";

export function mappedItem(body,position){
  const m=/^\/(input|messages)\/(0|[1-9]\d*)$/.exec(position);
  if(!m||!Array.isArray(body[m[1]])||!body[m[1]][Number(m[2])])
    throw new MissingEvidence("Native source position is outside the original input: "+position);
  return {item:body[m[1]][Number(m[2])],position:Number(m[2])};
}
export function notificationAt(body,mapping){
  const {item,position}=mappedItem(body,mapping.position);
  if(item.role!=="user")return null;
  const content=Array.isArray(item.content)?item.content.map(v=>v.text).join(""):item.content;
  if(typeof content!=="string")return null;
  const text=content.replace(/^(Applied steering instruction|Host Controller feedback):\n/,"");
  let value;try{value=JSON.parse(text);}catch{return null;}
  if(!value?.source||!Object.hasOwn(value,"payload"))return null;
  return {position,value};
}
function answerIn(node,ref){
  if(!node||typeof node!=="object")return [];
  if(node.request_ref===ref&&Array.isArray(node.answers))return [node];
  return Object.values(node).flatMap(v=>answerIn(v,ref));
}
export function answerEntries(bound,facts){
  const body=JSON.parse(Buffer.from(bound.wire,"base64"));
  return bound.delivery.flatMap(mapping=>{
    const wire=notificationAt(body,mapping);if(!wire)return [];
    const original=facts.m.notifications.find(n=>n.sequence===mapping.sequence&&n.runId===bound.run&&
      same(n.source,wire.value.source)&&same(n.data,wire.value.payload));
    if(!original)return [];
    return answerIn(original.data,facts.ref).flatMap(answer=>answer.answers.filter(a=>a.question_id==="revision").map(a=>({
      request:facts.original,value:a.text??(a.selected_labels?.length===1?a.selected_labels[0]:null),
      source:original.source,recipient:bound.run,carrier:"notification",purpose:"task",
      sequence:mapping.sequence,mapping,position:wire.position,input:bound.activityId
    })));
  });
}
export function acceptedEntries(facts,bound,entries){
  return facts.m.deliveries.flatMap(({receipt,batch})=>{
    if(receipt.via.kind!=="protocol"||batch.runId!==bound.run||
      receipt.via.input.id!==bound.content.id||receipt.via.input.digest!==bound.content.digest)return [];
    return entries.filter(e=>receipt.via.mapping.some(m=>same(m,e.mapping))&&
      batch.entries.some(n=>n.sequence===e.sequence&&same(n.source,e.source)))
      .map(e=>({...e,receipt:receipt.batch,acceptance:receipt.via.evidence.acceptance}));
  });
}
export function receivedBound(inputs,slot){
  const matches=inputs.filter(i=>Buffer.from(i.wire,"base64").equals(slot.bytes));
  if(matches.length!==1)throw new MissingEvidence("Expected one frozen input for peer bytes "+hash(slot.bytes));
  return matches[0];
}
