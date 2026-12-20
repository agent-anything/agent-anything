import assert from "node:assert/strict";
import {randomUUID} from "node:crypto";
import {readFile} from "node:fs/promises";
import {join} from "node:path";
import {isDeepStrictEqual} from "node:util";
import {Blocked,MissingEvidence,required} from "./case-kit.mjs";
import {instant} from "./materials.mjs";

// Bind once per facility, not once per case. None of these ports may append an
// expected domain fact. Model proposals and Child reports enter on the native peer.
const routes={
  begin:["site","beginWork"],liveBegin:["site","beginLiveWork"],changeDailyDefault:["site","changeDefault"],makeOriginalBindingUnavailable:["site","disconnectOriginal"],
  retainLegacyQuestion:["site","captureLegacy"],probeFreshQuestionContract:["site","probeNewQuestion"],seedViaProduct:["site","seedReadCostControls"],
  desktop:["desktop","operate"],openForm:["desktop","openForm"],clickOldForm:["desktop","clickOldForm"],clientClick:["desktop","captureClick"],
  denyIfOffered:["desktop","denyIfOffered"],answerIfAsked:["desktop","answerIfAsked"],causeUserApproval:["nativePeer","requestReviewableOperation"],
  peer:["externalPeer","control"],awaitExternalArrival:["externalPeer","awaitArrival"],awaitExternalRegistration:["externalPeer","awaitRegistration"],
  nativeReply:["nativePeer","replyToObservedRequest"],delegate:["nativePeer","issueDelegation"],delegatePair:["nativePeer","issueDelegations"],
  awaitNativeArrival:["nativePeer","awaitRequest"],holdNativeResponse:["nativePeer","holdResponse"],awaitTaskInput:["nativePeer","awaitTaskInput"],awaitWaitCall:["nativePeer","awaitWaitCall"],
  proposeEquivalent:["nativePeer","proposeLocalAlternative"],attemptConflictingDispatch:["nativePeer","proposeCompetingOperation"],
  publishCandidate:["nativePeer","returnChildCandidate"],publishReport:["nativePeer","returnChildReport"],readDetailAs:["nativePeer","requestAuthorizedDetail"],
  submitPrivate:["user","submitWithDisclosureScope"],acceptPartial:["user","acceptPartial"],steer:["user","steer"],
  requestRenewal:["user","requestRenewal"],requestWithdrawal:["user","requestWithdrawal"],remind:["user","deliverReminder"],
  suspendDelegated:["host","suspendDelegated"],resumeThroughParent:["host","resumeOriginalChild"],cancelChild:["host","cancelChild"],
  cancelTree:["host","cancelTree"],cancelAsTestOwner:["host","cancelOwnedWork"],stopTaskWorker:["processes","stopTaskWorker"],
  hold:["barrier","hold"],release:["barrier","release"],drop:["barrier","loseAcknowledgement"],drain:["barrier","drainEligibleWork"],
  awaitDurable:["barrier","awaitDurable"],awaitReclaimReceipt:["barrier","awaitReclaim"],awaitLocalCheck:["barrier","awaitLocalCheck"],
  awaitChildTerminal:["barrier","awaitChildTerminal"],awaitProductDisposition:["barrier","awaitDisposition"],awaitWaitOrTerminal:["barrier","awaitWaitOrTerminal"],
  awaitChangeDisposition:["barrier","awaitChangeDisposition"],closePurpose:["host","closeReceiveScope"],observeOriginal:["host","observeOriginalAttempt"],
  replaceViaOwner:["user","requestReplacement"],invalidateProposal:["site","invalidateOriginalPrecondition"],
  openRetained:["archive","openReadOnly"],retainBytes:["archive","retainOriginalBytes"],checkpointAgain:["archive","checkpoint"],
  flushRecording:["inspection","flush"],rejectDiagnosticAtIngress:["inspection","rejectDiagnostic"],awaitProjectionCursor:["inspection","awaitCursor"],
  inspectAs:["inspection","openAsReader"],inspectFrom:["inspection","followFromOrigin"],discardReadCache:["inspection","coldRead"],
  inspectSummary:["inspection","openSummary"],inspectRelations:["inspection","relations"],inspectNextPage:["inspection","nextPage"],inspectDetail:["inspection","openDetail"],
};
const specialized={
  clock:[["clock","advanceTo"]],provideFile:[["material","offerFile"],["material","providePrerequisite"]],
  awaitPublished:[["ingress","waitForPublished"]],submit:[["ingress","resolveOriginal"],["ingress","replyIngress"]],
  submitFrom:[["ingress","resolveOriginal"],["ingress","replyIngress"]],resubmit:[["ingress","replyIngress"]],
  stopAtDurableCut:[["archive","checkpoint"],["processes","stopOriginal"]],recoverOriginal:[["processes","recoverCopy"]],
};
export const boundActions=Object.freeze([...Object.keys(routes),...Object.keys(specialized)].sort());
export function ownerOperations(action) {
  if (!Object.hasOwn(specialized,action) && !Object.hasOwn(routes,action)) throw Error("unrouted action: "+action);
  return (specialized[action]??[routes[action]]).map(([owner,method])=>({owner,method}));
}
export function submissionPayload(item,id,value){
  const p=item.presentation,ref=item.request;
  if(ref.protocol.kind==="clarification"){
    if(!Array.isArray(p.questions)||p.questions.length!==1)throw new Blocked("expected one published clarification field");
    const q=p.questions[0], selected=q.options?.some(o=>o.label===value);
    return {answers:[{question_id:q.id,selected_labels:selected?[value]:[],text:selected?null:value}]};
  }
  const kinds=value==="allow"?["accept","grantPermissions"]:value==="deny"?["decline","deny"]:null;
  const choices=p.decisionOptions??[];
  const options=kinds?choices.filter(o=>kinds.includes(o.kind) && (!o.scope||o.scope==="action"||o.scope==="once")):[];
  if(kinds&&options.length!==1)throw new Blocked("cannot identify exactly one offered one-action decision: "+value);
  const option=options[0];
  return {submissionId:id,runId:p.runId,requestId:p.id,pendingVersion:ref.requestVersion,optionId:option?.id??value,
    grantedPermissions:option?.kind==="grantPermissions"&&p.category==="permissions"?p.payload.permissions:null,reason:null};
}
export function bindOwners(owners){
  if(!owners || typeof owners!=="object")throw new Blocked("no formal owners for this instance");
  const items=new Map(),submissions=new Map();
  let retained=null,privateInputs,openingStarted=false;
  const supports=([owner,fn])=>typeof owners[owner]?.[fn]==="function";
  const call=async(owner,fn,...args)=>{
    if(!supports([owner,fn]))throw new Blocked("missing test binding "+owner+"."+fn);
    return owners[owner][fn](...args);
  };
  function requireReceipt(x,where){return required(x,"no witness from "+where);}
  async function submit(window,user,alias,key,value,retry=false){
    let original=submissions.get(key);
    if(!original){
      if(retry)throw new MissingEvidence("cannot replay an unknown submission");
      const item=items.get(alias)??await call("ingress","resolveOriginal",alias);
      requireReceipt(item?.request?.id,"published item");original={id:randomUUID(),item,user,window};submissions.set(key,original);
    }else if(!retry)throw Error("test attempted to allocate a duplicate submission identity");
    const {id,item}=original, target=await call("ingress","replyIngress",original.user,original.window);
    const command={version:1,commandId:randomUUID(),runId:requireReceipt(item.presentation.runId??item.runId,"original run"),kind:"interaction.submit",
      payload:{request:item.request,submissionId:id,payload:submissionPayload(item,id,value)}};
    const receipt=await target.submit(command);
    return {request:item.request,submissionId:id,commandId:command.commandId,receipt:requireReceipt(receipt,"scoped Host reply ingress")};
  }
  return {
    async preflight(plan){
      const missing=[];for(const a of plan.requiredActions){
        for(const {owner,method} of ownerOperations(a))if(!supports([owner,method]))missing.push(owner+"."+method);
      }
      for(const [o,f] of [["site","preflight"],["site","open"],["site","closeOwned"],["evidence","captureOwners"]])
        if(!supports([o,f]))missing.push(o+"."+f);
      if(missing.length)throw new Blocked("missing owner bindings: "+[...new Set(missing)].join(", "));
      const info=await call("site","preflight",plan);
      for(const operation of plan.operations) {
        if(!info?.operations?.some(item=>item.action===operation.action && isDeepStrictEqual(item.args,operation.args)))
          throw new Blocked("unbound operation or gate: "+JSON.stringify(operation));
      }
      return {...info,actions:[...new Set(info.operations.map(op=>op.action))]};
    },
    async open(auth,inputs){privateInputs=inputs.privateInputs;openingStarted=true;await call("site","open",auth,inputs);},
    async close(){if(openingStarted){await call("site","closeOwned");openingStarted=false;}},
    async perform(a,args){
      let witness;
      switch(a){
        case "clock": witness=await call("clock","advanceTo",instant(args[0]));break;
        case "provideFile":{
          if(args[0]==="F")witness=await call("material","providePrerequisite","F");
          else{assert.equal(args[0],"revision-4");witness=await call("material","offerFile",args[0],await readFile(join(privateInputs,"corrected-manifest")));}break;
        }
        case "awaitPublished":{
          const real=await call("ingress","waitForPublished",...args);
          assert.equal(real.length,args.length);for(let i=0;i<args.length;i++){
            requireReceipt(real[i]?.request?.id,"published item");items.set(args[i],real[i]);
          }witness=real.map(p=>p.request);break;
        }
        case "submit": witness=await submit("main",...args);break;
        case "submitFrom": witness=await submit(...args);break;
        case "resubmit": witness=await submit(null,null,null,args[0],args[1],true);break;
        case "stopAtDurableCut":{
          const cut=await call("archive","checkpoint");requireReceipt(cut?.durableHead,"durable checkpoint");
          const stopped=await call("processes","stopOriginal",cut);requireReceipt(stopped?.host,"original host stopped");
          requireReceipt(stopped?.worker,"original worker stopped");retained=cut;witness={cut,stopped};break;
        }
        case "recoverOriginal":{
          if(!retained)throw new Blocked("no original durable checkpoint");
          witness=await call("processes","recoverCopy",retained);retained=null;break;
        }
        default:{const [owner,fn]=routes[a]??[];witness=await call(owner,fn,...args);}
      }
      return {status:"performed",witness:requireReceipt(witness,a)};
    },
    async capture(cut){return call("evidence","captureOwners",cut);}
  };
}

