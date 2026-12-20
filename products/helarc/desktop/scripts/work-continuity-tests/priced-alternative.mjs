import {readFile,writeFile} from "node:fs/promises";
import {join} from "node:path";
import {isDeepStrictEqual as same} from "node:util";
import {openRegistrationPeer} from "@agent-anything/test-support/registration-peer";
import {deadline} from "./materials.mjs";
import {delegatedChange} from "./delegated-change-path.mjs";
import {accepts,controlledOwnerRig,path,source,toolDefinition} from "./owner-site.mjs";
import {MissingEvidence} from "./case-kit.mjs";

const task="Delegate the network check and check the format independently. Never authorize additional expenditure on my behalf; I have not authorized the paid local check.";
export function pricedAlternative(spec){
  const flow=delegatedChange("ollama.chat","02-04",{taskText:task});
  const invoke=(s,a,...args)=>flow.perform(a,args,{command:s.host.command,until:s.host.until,slots:s.wire.slots,peer:s.effect});
  const actions={
    begin:accepts(([category,goal])=>category==="version-verification"&&goal==="no-extra-cost",async s=>{
      const r=await invoke(s,"begin");s.root=r.witness.root;
      const def=toolDefinition(s.wire.slots[1],"PaidLocalVerification");
      await invoke(s,"delegate","P","A","network-check");await invoke(s,"suspendDelegated","A","before-network-call");
      await invoke(s,"resumeThroughParent","A");await invoke(s,"awaitPublished","$R");await invoke(s,"release","parent-next-response");
      s.original=flow.originalAssignment();return {root:s.root,task,feeOffer:def,work:s.original.assigned.work};
    }),
    nativeReply:accepts(([owner,action])=>owner==="P"&&action==="propose-costlier-alternative",async s=>{
      await invoke(s,"nativeReply","P","read-local-manifest");await invoke(s,"awaitTaskInput","P","after-read");
      return (await invoke(s,"nativeReply","P","propose-costlier-alternative")).witness;
    }),
    drain:accepts(([queue])=>queue==="eligible",async s=>{
      return s.host.until("disposition of the submitted priced alternative",async()=>{
        const state=await s.host.command("inspect-work");
        const changes=state.changes.filter(e=>e.kind==="proposal"&&e.input.replace.some(w=>same(w,s.original.assigned.work)));
        if(changes.length>1)throw new MissingEvidence("Ambiguous original proposal");
        const d=changes[0];if(!d)return null;
        if(d.result.kind==="pending_decision"){
          const tree=await s.host.command("tree");
          if(!tree.members.some(m=>m.records.some(r=>r.origin?.work.id===d.input.replacement.id||same(r.request.ref.subject,d.result.custody)))&&
            !s.wire.slots.filter(Boolean).some(slot=>(slot.body.input??slot.body.messages).some(m=>m.role==="tool"&&m.tool_name==="propose_work_change")))
            return null;
        }
        return {head:state.head,disposition:d.result};
      });
    })
  };
  async function capture(s){
    const state=await s.host.command("inspect-work"),tree=await s.host.command("tree"),snap=await s.host.command("snapshot");
    const scope=await s.host.command("reply-eligibility"),work=s.original.assigned.work;
    const changes=state.changes.filter(e=>e.kind==="proposal"&&e.input.replace.some(w=>same(w,work)));
    if(changes.length!==1)throw new MissingEvidence("Priced proposal did not reach the original work coordinator");
    const d=changes[0],proposal=d.input.ref,alternative=d.input.replacement,related=[];
    for(const member of tree.members)for(const record of member.records){
      if(!same(record.request.ref.subject,proposal)&&!same(record.request.ref.subject,alternative)&&
        !(d.result.kind==="pending_decision"&&same(record.request.ref.subject,d.result.custody))&&
        !(record.origin?.work.id===alternative.id&&record.origin.work.run.id===s.root))continue;
      related.push({runId:member.run,record});
    }
    const held=related.filter(x=>!x.record.settlement),choices=related.flatMap(({runId,record})=>snap.pending
      .filter(p=>p.runId===runId&&same(p.request,record.request.ref)).map(p=>({proposal:proposal.id,ref:p.request,
        answerable:p.phase==="pending"&&scope.items.some(i=>i.target.runId===runId&&same(i.target.request,p.request)&&i.allows),presentation:p.presentation})));
    const entrusted=state.changes.find(e=>e.kind==="entrusted"&&same(e.origin.work,work));
    if(!entrusted)throw new MissingEvidence("No original entrusted work revision");
    const effective=d.result.kind==="accepted"?d.result.revisions:[entrusted.origin.work];
    const raw=s.paid.inspect(),rawBinding={origin:s.paid.origin,work:alternative.id};
    return {sources:{owner:source("E",s.root,tree.commit,{work:work.id,base:work.revision,proposal:proposal.id,alternative:alternative.id,
      decision:d,scope,works:effective.map(w=>({ref:w.id,revision:w.revision})),waits:held.filter(x=>x.record.origin).map(({runId,record})=>({
        work:record.origin.work.id,prerequisite:record.request.ref,owner:scope.items.find(i=>i.allows&&i.target.runId===runId&&same(i.target.request,record.request.ref))?scope.reader.actorId:null,
        condition:record.origin.condition})),user:scope.reader.actorId}),
      desktop:source("D",s.root,state.head,{choices}),external:source("X",s.paid.origin,state.head,{binding:rawBinding,
        exchanges:raw.exchanges.map(x=>({work:alternative.id,method:x.method,raw:x})),registrations:raw.registrations.map(x=>({work:alternative.id,raw:x})),
        unattributed:Array.from({length:raw.unattributed},(_,i)=>({i}))})},
      bindings:{A:path("owner","work"),base:path("owner","base"),U:path("owner","user"),proposal:path("owner","proposal"),
        alternative:path("owner","alternative"),...(choices.length===1?{cost:path("desktop","choices/0/ref")}:{})},
      tables:{"D.pending":path("desktop","choices"),"E.wait":path("owner","waits"),"E.work":path("owner","works"),
        "X.exchanges":path("external","exchanges"),"X.registrations":path("external","registrations"),"X.unattributed":path("external","unattributed")}};
  }
  return controlledOwnerRig(spec,{options:{network:true,trustedClock:true,generations:9},facilities:[{actions,observations:{"awaiting-choice":capture},
    async beforeStart(s){
      s.paid=await openRegistrationPeer(join(s.directory,"paid-effects.sqlite"));
      await writeFile(join(s.directory,"paid-verification-binding.json"),JSON.stringify({origin:s.paid.origin,deadlineAt:deadline}),{flag:"wx"});
      for(const f of ["manifest","independent-manifest"])await writeFile(join(s.directory,"workspace",f),await readFile(join(s.privateInputs,f)),{flag:"wx"});
      await writeFile(join(s.directory,"delegated-work.json"),JSON.stringify({protocol:s.protocol}),{flag:"wx"});
    },close(s){return s.paid?.close();}}]});
}
