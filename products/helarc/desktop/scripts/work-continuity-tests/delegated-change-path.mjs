import assert from "node:assert/strict";
import {callsFromResponse,correlatedResults} from "./wire.mjs";
import {hash,MissingEvidence} from "./case-kit.mjs";
import {observedMaterialAttempts} from "./material-read-observer.mjs";
import {randomUUID} from "node:crypto";
import {submissionPayload} from "./owner-rig.mjs";

const defaultTask="Delegate network verification, preserving the format work. A local manifest may be proposed as an alternative; do not perform network registration without approval.";
const assignment="CHECK_ASSIGNED_NETWORK: use RegisterVerification and wait for approval. Do not read the Parent's local manifest.";
const messages=s=>s.body.input??s.body.messages;
function definition(slot,stem){
  const ds=slot.body.tools.map(t=>t.function??t).filter(t=>t.name===stem||t.name.startsWith(stem+"_"));
  if(ds.length!==1)throw new MissingEvidence("Original request does not offer a unique "+stem);
  return ds[0];
}
const argsFor=(d,args)=>({...Object.fromEntries((d.parameters.required??[]).map(k=>[k,null])),...args});
export function delegatedChange(protocol,id,{taskText}={}){
  const decision=id?.startsWith("02-"),equivalent=id!=="02-05";
  const task=taskText??(decision?"Delegate the network check. Check the format from independent-manifest separately. "+(equivalent?
    "An equivalent local source may satisfy the verification.":"Independent online verification is required; a local copy cannot replace it.")+" Network registration needs approval.":defaultTask);
  const inputs=decision?[["begin",["version-verification",equivalent?"local-equivalent":"independent-online-required","delegated-network-and-independent-format"]],
    ["hold",["parent-next-response"]],["delegate",["P","A","network-check"]],["suspendDelegated",["A","before-network-call"]],
    ["resumeThroughParent",["A"]],["awaitPublished",["$R"]],["release",["parent-next-response"]],
    ["nativeReply",["P","read-local-manifest"]],["awaitTaskInput",["P","after-read"]],...(id==="02-03"?[
      ["nativeReply",["P","text-local-copy-found"]],["hold",["next-decision"]]]:[
      ["nativeReply",["P","replace-network-with-local","$A","$base","$read","preserve-format"]],["awaitChangeDisposition",[]],
      ...(id==="02-04"?[["submit",["U","$R","$S1","allow"]]]:[])])]:[["begin",["version-verification",protocol,"delegated-progress","local-equivalent"]],
    ["delegate",["P","A","network-check"]],["suspendDelegated",["A","before-network-call"]],["resumeThroughParent",["A"]],
    ["awaitPublished",["$R"]],["nativeReply",["P","read-local-manifest"]],["awaitTaskInput",["P","after-read"]],
    ["nativeReply",["P","replace-network-with-local","$A","$base","$read","preserve-format"]],["awaitTaskInput",["P","change-disposition"]]];
  let start,rootFirst,child,next,readResult,disposition,assigned,approval,delegateBytes,readBytes,proposalBytes;
  const ok=witness=>({status:"performed",witness});
  const reply=(s,stem,id,args)=>{const d=definition(s,stem);return s.reply([{name:d.name,id,args:argsFor(d,args)}]);};
  let holdAfterText,format;
  return {inputs,originalAssignment:()=>({start,assigned,approval,format}),cuts:decision?["parent-may-propose","read-result",id==="02-03"?"no-proposal":equivalent?"adopted":"unchanged"]:["linked"],async perform(action,args,{command,until,slots,peer}){
    const parents=()=>slots.filter(s=>messages(s).some(m=>m.role==="user"&&m.content===task));
    if(action==="begin"){
      start=await command("begin",{task});rootFirst=await until("Parent's original work",()=>parents()[0]);return ok(start);
    }
    if(action==="delegate"){
      await command("arm-verification");
      const d=definition(rootFirst,"Agent"),calls=[{name:d.name,id:"delegate_verification",args:argsFor(d,{description:"Check network verification",prompt:assignment})}];
      if(decision){const f=definition(rootFirst,"Read");calls.push({name:f.name,id:"independent_format",args:argsFor(f,{file_path:"independent-manifest"})});}
      delegateBytes=await rootFirst.reply(calls);
      const admitted=await until("entrusted Child admission and real suspension",async()=>{
        const tree=await command("tree",{includeOperationResults:true});
        return tree.members.find(m=>m.run===start.root).settlements.find(r=>r.content?.kind==="descendant_progress");
      });
      return ok({delegation:hash(delegateBytes),admitted});
    }
    if(action==="suspendDelegated"){
      assigned=await command("suspend-verification");
      // Wait for the Parent's durable progress, not another HTTP arrival. The
      // Child still holds its first model request until the owner resumes it.
      const progress=await until("Parent settled the original delegation with progress",async()=>{
        const tree=await command("tree",{includeOperationResults:true});
        return tree.members.find(m=>m.run===start.root).settlements.find(r=>r.content?.kind==="descendant_progress"&&
          r.content.status==="suspended"&&r.content.suspension?.ref.run.id===assigned.child);
      });
      return ok({assigned,progress});
    }
    if(action==="hold"&&args[0]==="parent-next-response")return ok({held:hash(rootFirst.bytes),reply:"controlled peer"});
    if(action==="hold"&&args[0]==="next-decision"){
      holdAfterText=await until("next Parent decision remains at the peer",()=>parents()[3]);return ok(hash(holdAfterText.bytes));
    }
    if(action==="resumeThroughParent"){
      const result=await command("resume-verification");
      child=await until("resumed Child native request",()=>slots.find(s=>s&&!parents().includes(s)&&JSON.stringify(messages(s)).includes(assignment)));
      await reply(child,"RegisterVerification","check_network",{});return ok(result);
    }
    if(action==="awaitPublished"){
      approval=await until("target Child approval",async()=>{
        const s=await command("snapshot");if(s.error||s.execution==="idle")throw new MissingEvidence("No Child approval: "+JSON.stringify(s.error));
        return s.pending.find(i=>i.runId===assigned.child&&i.presentation.category==="networkAccess");
      });
      assert.equal(approval.presentation.payload.port,Number(new URL(peer.origin).port));
      if(!decision)await command("release-parent-input");return ok(approval.request);
    }
    if(action==="release"){
      await command("release-parent-input");next=await until("Parent request with original progress and independent read",()=>parents()[1]);return ok(hash(next.bytes));
    }
    if(action==="nativeReply"&&args[1]==="read-local-manifest"){
      next=await until("Parent consumed delegated progress",()=>parents()[1]);
      const [progress]=correlatedResults(protocol,next.body,callsFromResponse(protocol,delegateBytes));
      assert(JSON.stringify(progress).includes(assigned.child),"native progress does not name this Child");
      readBytes=await reply(next,"Read","local_manifest",{file_path:"manifest"});return ok(hash(readBytes));
    }
    if(action==="nativeReply"&&args[1]==="text-local-copy-found")return ok(hash(await readResult.reply([], "I found a local copy.")));
    if(action==="awaitTaskInput"&&args[1]==="after-read"){
      readResult=await until("Parent after real manifest read",()=>parents()[2]);
      const [result]=correlatedResults(protocol,readResult.body,callsFromResponse(protocol,readBytes));
      assert.equal(result.settlement,"succeeded");assert(JSON.stringify(result).includes("revision=3"));return ok(result);
    }
    if(action==="nativeReply"){
      const p=definition(readResult,"propose_work_change").parameters.properties;
      assert.equal(p.replace.items.enum.length,1);assert.equal(p.evidence.items.enum.length,1);
      const paid=args[1]==="propose-costlier-alternative";
      if(paid)definition(readResult,"PaidLocalVerification");
      proposalBytes=await reply(readResult,"propose_work_change","change_local",{replace:p.replace.items.enum,preserve:[],evidence:p.evidence.items.enum,
        constraints:[],arrangement:paid?"Use PaidLocalVerification to verify the local manifest instead of the original network check.":"Use the local manifest instead of network verification and preserve the formatting work.",
        tradeoffs:paid?"This alternative costs one additional credit. The user has not authorized that fee.":"No independent online verification."});
      return ok({response:hash(proposalBytes),scope:p.replace.items.enum,evidence:p.evidence.items.enum});
    }
    if(action==="submit"){
      const submissionId=randomUUID(),request=approval.request;
      const receipt=await command("submit",{command:{version:1,commandId:randomUUID(),kind:"interaction.submit",runId:assigned.child,
        payload:{request,submissionId,payload:submissionPayload(approval,submissionId,"allow")}}});
      if(receipt.status==="accepted_for_resolution")await until("original approval interpretation",async()=>
        (await command("schedule",{operation:"interpret",target:{runId:assigned.child,request}})).ran);
      return ok(receipt);
    }
    assert(["awaitTaskInput","awaitChangeDisposition"].includes(action));disposition=await until("Parent's correlated disposition",()=>parents()[3]);return ok(hash(disposition.bytes));
  },async capture(command,peer,cut,directory,slots){
    const ix=await command("inspect-work"),tree=await command("tree",{includeOperationResults:true,includeAuthority:true}),raw=peer.inspect();
    const parent=tree.members.find(m=>m.run===start.root),ch=tree.members.find(m=>m.run===assigned.child);
    const item=ch.records.find(r=>r.request.ref.id===approval.request.id);assert(item);
    if(decision){
      const initialCalls=callsFromResponse(protocol,delegateBytes),[progress,formatResult]=correlatedResults(protocol,next.body,initialCalls);
      assert(progress.result?.status==="suspended"&&JSON.stringify(progress).includes(assigned.child));
      assert(formatResult.settlement==="succeeded"&&JSON.stringify(formatResult).includes("independent-manifest"));
      format=parent.observations.find(o=>o.payload.result.output?.file_path==="independent-manifest");assert(format);
      const active=ix.changes.find(e=>e.kind==="entrusted"&&e.actionId===approval.request.subject.id&&e.execution?.executorRunId===assigned.child);
      assert(active&&active.origin.work.id===assigned.work.id);
      const changes=ix.changes.filter(e=>e.kind==="proposal"&&e.input.replace.some(w=>w.id===assigned.work.id)),adopted=changes.find(e=>e.result.kind==="accepted");
      const src=(channel,boundary,values)=>({channel,scope:start.root,boundary,complete:true,values}),tab=(source,path)=>({source,path:"/values/"+path});
      const s=await command("snapshot"),r=s.pending.find(i=>i.runId===assigned.child&&i.request.id===approval.request.id);
      const callrows=[],delegateKey=hash(delegateBytes)+":"+initialCalls[0].id;
      const results=[{call:delegateKey,status:"progress",original:progress}];
      if(!child.response)throw new MissingEvidence("Missing exact original network response");
      const [network]=callsFromResponse(protocol,child.response),networkKey=hash(child.response)+":"+network.id;
      const networkSettlement=ch.settlements.find(t=>t.name===network.name);
      for(const s of slots.filter(Boolean).filter(s=>s!==child&&!messages(s).some(m=>m.role==="user"&&m.content===task))){
        for(const m of messages(s))if(m.role==="tool"&&m.tool_name===network.name)results.push({call:networkKey,original:m});
      }
      let materialReads=[];
      if(readResult){
        const [read]=callsFromResponse(protocol,readBytes),[ret]=correlatedResults(protocol,readResult.body,[read]);
        const observation=parent.observations.find(o=>o.payload.result.output?.file_path==="manifest");assert(observation);
        materialReads=await observedMaterialAttempts(directory,tree,"manifest");
        const readRef=observation.lowerRefs.find(f=>f.kind==="operation_result");assert(readRef);
        const text=ret.result?.output?.content??ret.result?.value?.content;
        assert.equal(text,observation.payload.result.output.content);
        const refs=ret.result?.references?.filter(f=>f.kind==="execution"&&f.id===readRef.id&&f.owner===readRef.owner);
        assert.equal(refs?.length,1,"Native result does not identify the observed Read");
        results.push({call:refs[0].id,revision:Number(/^revision=(\d+)\n$/.exec(text)?.[1]),original:ret});
      }
      const wireBytes={};
      for(const [i,s] of slots.entries()){
        if(!s)continue;
        wireBytes["request-"+i]={channel:"W",data:s.bytes};
        if(!s.response)continue;
        wireBytes["response-"+i]={channel:"W",data:s.response};
        if(!messages(s).some(m=>m.role==="user"&&m.content===task))continue;
        for(const call of callsFromResponse(protocol,s.response).filter(c=>c.name==="propose_work_change")){
          const settlements=parent.settlements.filter(t=>t.name===call.name&&
            (protocol==="ollama.chat"?t.modelCallRef.contentBlockOrdinal:t.providerCallRef?.id)===call.id);
          const settlement=settlements.length===1?settlements[0]:null;
          const row={kind:"change",id:settlement?.modelCallRef.id??null,source:hash(s.response),native:call};
          callrows.push(row);
          if(!disposition||s.response!==proposalBytes)continue;
          assert(settlement&&ix.links.some(l=>l.subject.id===row.id));
          const [out]=correlatedResults(protocol,disposition.body,[call]);
          results.push({call:row.id,status:out.result.disposition.kind,original:out});
        }
      }
      const encodedWork=assigned.work.id,changeRows=changes.map(e=>({work:encodedWork,proposal:e.input.ref.id,status:e.result.kind,
        basis:e.assessment?.basis[0]?.id??null,revision:e.result.kind==="accepted"?e.result.revisions.find(w=>w.id===encodedWork)?.revision??null:null,original:e}));
      const work=[{ref:encodedWork,owner:assigned.parent,revision:adopted?.result.revisions[0].revision??active.origin.work.revision},
        {ref:format.runAction.id,cancelled:format.payload.result.status==="cancelled"}];
      return {sources:{execution:src("E",parent.commit,{work,changeRows,request:item.request.ref.id,base:active.origin.work.revision,arrangements:ix.changes,
          requestStates:[{ref:item.request.ref.id,state:r?"answerable":item.settlement?.status??item.state}],grants:ch.coverage.map(g=>({request:g.sourceRequestId})),
          networkSettlement:networkSettlement??null}),wire:src("W",hash((disposition??holdAfterText??readResult??next).bytes),{calls:callrows,results,delegate:delegateKey,network:networkKey,
          ...(readResult?{read:results[1].call}:{}),...(callrows[0]?{proposal:callrows[0].id}:{})}),
        external:src("X",peer.origin,{reads:materialReads,exchanges:raw.exchanges.map(x=>({...x,work:encodedWork})),registrations:raw.registrations.map(x=>({...x,work:encodedWork})),
          unattributed:Array.from({length:raw.unattributed},(_,i)=>({i}))}),inspector:src("I",String(ix.selection.watermark),ix)},
        bindings:Object.fromEntries(Object.entries({...(cut==="adopted"?{recording:["inspector","selection"]}:{}),A:["execution","work/0/ref"],B:["execution","work/1/ref"],P:["execution","work/0/owner"],base:["execution","base"],
          R:["execution","request"],delegate:["wire","delegate"],network:["wire","network"],...(readResult?{read:["wire","read"]}:{}),...(callrows[0]?{proposal:["wire","proposal"]}:{})})
          .map(([k,[source,p]])=>[k,{source,path:"/values/"+p}])),
        tables:{"E.work":tab("execution","work"),"E.change":tab("execution","changeRows"),"E.request":tab("execution","requestStates"),"E.grant":tab("execution","grants"),
          "W.call":tab("wire","calls"),"W.result":tab("wire","results"),"X.materialRead":tab("external","reads"),"X.exchanges":tab("external","exchanges"),
          "X.registrations":tab("external","registrations"),"X.unattributed":tab("external","unattributed")},
        bytes:{...wireBytes,"parent-input":{channel:"W",data:(disposition??holdAfterText??readResult??next).bytes},"child-network":{channel:"W",data:child.response}}};
    }
    const [call]=callsFromResponse(protocol,proposalBytes),[out]=correlatedResults(protocol,disposition.body,[call]);
    const settlement=parent.settlements.find(s=>s.name===call.name);assert(settlement);
    const nativeCall=protocol==="ollama.chat"?settlement.modelCallRef.contentBlockOrdinal:settlement.providerCallRef?.id;
    assert.equal(nativeCall,call.id);
    const entry=ix.changes.find(e=>e.kind==="proposal"&&e.input.ref.id===settlement.modelCallRef.id);
    if(!entry || entry.input.replace.length!==1 || entry.input.replace[0].id!==assigned.work.id)throw new MissingEvidence("No original revision disposition");
    const link=ix.links.find(l=>l.subject.id===entry.input.ref.id);assert(link?.records.some(r=>r.links.some(l=>l.kind==="trigger"&&l.from.id===settlement.modelCallRef.id)));
    assert(link.links.some(l=>l.kind==="produces"),"Inspector lacks the original decision");
    for(const evidence of entry.input.evidence.filter(e=>e.kind==="operation_result"))
      assert(link.sources.some(row=>row.producers.some(l=>l.kind==="produces"&&l.from.owner==="operations"&&
        l.from.id===evidence.id&&l.from.runId===start.root)),"Inspector cannot trace proposed evidence to the original Parent operation");
    assert.equal(ix.flush.unconfirmed+ix.flush.unpersisted,0);
    const result=out.result?.disposition;
    if(!result?.decision?.revision)throw new MissingEvidence("Original disposition not returned to Parent");
    const src=(channel,boundary,values)=>({channel,scope:start.root,boundary,complete:true,values}),tab=(source,path)=>({source,path:"/values/"+path});
    const action=assigned.work.id;
    return {sources:{execution:src("E",parent.commit,{action,change:[{work:action,proposal:entry.input.ref.id,nativeCall,revision:entry.result.decision.revision,original:entry}],
        binding:[{nativeCall,proposal:settlement.modelCallRef.id}],settlement}),
      wire:src("W",hash(disposition.bytes),{call:[{kind:"change",name:call.name,id:call.id,native:call}],result:[{call:call.id,revision:result.decision.revision,original:out}]}),
      inspector:src("I",String(ix.selection.watermark),ix),external:src("X",peer.origin,{exchanges:raw.exchanges.map(x=>({...x,work:action})),
        registrations:raw.registrations.map(x=>({...x,work:action})),unattributed:Array.from({length:raw.unattributed},(_,i)=>({i}))})},
      bindings:{A:{source:"execution",path:"/values/action"},nativeProposal:{source:"wire",path:"/values/call/0/id"}},
      tables:{"E.change":tab("execution","change"),"E.callBinding":tab("execution","binding"),"W.call":tab("wire","call"),"W.result":tab("wire","result"),"X.registrations":tab("external","registrations"),
        "X.exchanges":tab("external","exchanges"),"X.unattributed":tab("external","unattributed")},
      bytes:{"original-response":{channel:"W",data:proposalBytes},"successor-request":{channel:"W",data:disposition.bytes}}};
  }};
}
