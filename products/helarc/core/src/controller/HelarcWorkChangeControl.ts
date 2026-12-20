import {modelCallRefKey,type ModelCallableDefinition,type ModelCallableRequest,type ModelJsonSchema} from "@agent-anything/model-interaction";
import {modelInputValueDigest} from "@agent-anything/model-interaction/input";
import type {WorkChangeProposal} from "@agent-anything/agent-runtime/execution-coordinator";
import type {ProgressionCandidate} from "@agent-anything/agent-runtime/decision";

/** The task authority identifies references already available to this particular decision. */
export interface HelarcWorkChangeScope {
  readonly runId:string;
  readonly controllerRequestId:string;
  readonly work:readonly {readonly label:string;readonly ref:WorkChangeProposal["replace"][number]}[];
  readonly facts:readonly {readonly label:string;readonly ref:WorkChangeProposal["ref"]}[];
}
const string=(v:unknown):v is string=>typeof v==="string" && !!v.trim();
export function snapshotWorkChangeScope(scope:HelarcWorkChangeScope,requestId:string){
  if(!string(scope.runId)||!string(requestId)||scope.controllerRequestId!==requestId || !Array.isArray(scope.work)||!scope.work.length||
    !Array.isArray(scope.facts) || scope.work.some(w=>w.ref.run.id!==scope.runId || !string(w.ref.id)||!string(w.ref.revision))||
    scope.facts.some(f=>![f.ref.owner,f.ref.kind,f.ref.id,f.ref.revision].every(string)))throw new TypeError("helarc_work_scope_invalid");
  for(const list of [scope.work,scope.facts]){
    if(list.some(v=>!string(v.label)) || new Set(list.map(v=>v.label)).size!==list.length)throw new TypeError("helarc_work_label_invalid");
  }
  if(new Set(scope.work.map(w=>JSON.stringify([w.ref.run.id,w.ref.id,w.ref.revision]))).size!==scope.work.length ||
    new Set(scope.facts.map(f=>JSON.stringify([f.ref.owner,f.ref.kind,f.ref.id,f.ref.revision]))).size!==scope.facts.length)
    throw new TypeError("helarc_work_scope_duplicate");
  // Only the named references belong to the request; never retain arbitrary source contents here.
  return Object.freeze({runId:scope.runId,controllerRequestId:requestId,
    work:Object.freeze(scope.work.map(({label,ref})=>Object.freeze({label,ref:Object.freeze({id:ref.id,revision:ref.revision,run:Object.freeze({id:ref.run.id})})}))),
    facts:Object.freeze(scope.facts.map(({label,ref})=>Object.freeze({label,ref:Object.freeze({owner:ref.owner,kind:ref.kind,id:ref.id,revision:ref.revision})})))});
}
export function workChangeDefinition(scope:HelarcWorkChangeScope):ModelCallableDefinition{
  const list=(labels:readonly string[]):ModelJsonSchema=>({type:"array",items:labels.length?{type:"string",enum:labels}:{type:"string"},...(!labels.length?{maxItems:0}:{})});
  const work=list(scope.work.map(w=>w.label)),facts=list(scope.facts.map(f=>f.label));
  return {name:"propose_work_change",description:"Propose a change to the listed work. Identify what the replacement will do, the basis and tradeoffs. A proposal does not grant permission or execute anything.",
    inputSchema:{type:"object",additionalProperties:false,required:["replace","preserve","arrangement","tradeoffs","evidence","constraints"],
      properties:{replace:work,preserve:work,arrangement:{type:"string"},tradeoffs:{type:"string"},evidence:facts,constraints:facts}}};
}
export function bindWorkChange(call:ModelCallableRequest,scope:HelarcWorkChangeScope,runId:string):ProgressionCandidate {
  if(runId!==scope.runId || scope.controllerRequestId!==call.modelCallRef.controllerRequestId)throw new TypeError("helarc_work_scope_mismatch");
  const arg=call.input,resolve=<T>(v:unknown,list:readonly {readonly label:string;readonly ref:T}[])=>{
    if(!Array.isArray(v) || new Set(v).size!==v.length)throw new TypeError();
    return v.map(label=>{const item=list.find(i=>i.label===label);if(!item)throw new TypeError();return item.ref;});
  };
  try{
    if(Object.keys(arg).some(k=>!["replace","preserve","arrangement","tradeoffs","evidence","constraints"].includes(k)) ||
      !string(arg.arrangement)||!string(arg.tradeoffs))throw new TypeError();
    const [first,...rest]=resolve(arg.replace,scope.work),preserve=resolve(arg.preserve,scope.work);
    if(!first || preserve.some(w=>w===first || rest.includes(w)))throw new TypeError();
    const ref={owner:"runtime",kind:"model_call",id:call.modelCallRef.id,revision:modelInputValueDigest(modelCallRefKey(call.modelCallRef))};
    return {kind:"state_transition",transition:"work_change",modelCallRef:call.modelCallRef,
      input:{ref,replace:[first,...rest],preserve,replacement:ref,evidence:resolve(arg.evidence,scope.facts),constraints:resolve(arg.constraints,scope.facts),
        rationale:{arrangement:arg.arrangement,tradeoffs:arg.tradeoffs}}};
  }catch{return {kind:"model_call_rejection",name:call.name,code:"helarc_work_proposal_invalid",modelCallRef:call.modelCallRef,
    message:"No arrangement changed. Use the work and evidence labels supplied for this request, replace at least one revision, and keep the preserved and replaced work separate."};}
}
