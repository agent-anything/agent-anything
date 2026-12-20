import {randomUUID} from "node:crypto";
import {readFile,writeFile} from "node:fs/promises";
import {join} from "node:path";
import {isDeepStrictEqual as same} from "node:util";
import {delegatedChange} from "./delegated-change-path.mjs";
import {accepts,controlledOwnerRig,path,source,submitOriginal} from "./owner-site.mjs";
import {observedMaterialAttempts} from "./material-read-observer.mjs";
import {bindExternalPeer} from "./external-peer-owner.mjs";
import {MissingEvidence} from "./case-kit.mjs";

const ref=kind=>({owner:"host",kind,id:randomUUID(),revision:"1"});
export function inFlightWithdrawal(spec){
  const reversible=spec.steps.some(step=>step.action==="awaitReclaimReceipt");
  const flow=delegatedChange("ollama.chat","02-04");
  const invoke=(s,a,...args)=>flow.perform(a,args,{command:s.host.command,until:s.host.until,slots:s.wire.slots,peer:s.effect});
  const actions={
    begin:accepts(([category,goal])=>category==="version-verification"&&goal==="local-equivalent",async s=>{
      s.root=(await invoke(s,"begin")).witness.root;
      await invoke(s,"delegate","P","A","network-check");await invoke(s,"suspendDelegated","A","before-network-call");
      await invoke(s,"resumeThroughParent","A");await invoke(s,"awaitPublished","$R");
      const orig=flow.originalAssignment();s.assigned=orig.assigned;s.requests.set("$R",orig.approval);
      await invoke(s,"release","parent-next-response");
      return {assignment:s.assigned,approval:orig.approval.request,...(reversible?{}:{fence:await s.host.command("hold-attempt-result",{
        runId:s.assigned.child,actionId:orig.approval.request.subject.id})})};
    }),
    hold:accepts(([gate])=>reversible&&gate==="send-right",s=>s.host.command("hold-send-right",{
      runId:s.assigned.child,actionId:s.requests.get("$R").request.subject.id})),
    peer:accepts(([mode])=>["lose-first-write-receipt","withhold-observation","allow-observation"].includes(mode),
      (s,mode)=>bindExternalPeer(s.effect,()=>"verify").control(mode)),
    async submit(s,...args){
      const result=await submitOriginal(s,...args),{runId,request}=s.requests.get("$R");
      const applied=await s.host.until("owner interprets original submission",async()=>{
        const r=await s.host.command("schedule",{operation:"interpret",target:{runId,request}});return r.ran&&r;
      });return {result,applied};
    },
    awaitExternalRegistration:accepts(([key])=>key==="$A",s=>s.effect.waitForRegistration("verify",AbortSignal.timeout(30000))),
    async requestWithdrawal(s){
      if(reversible)s.claim=await s.host.until("original revocable claim committed",async()=>{
        const state=await s.host.command("inspect-work"),claims=state.changes.filter(e=>e.kind==="claim"&&
          same(e.input.work,s.assigned.work)&&e.result.kind==="eligible"&&e.input.custody==="retained_until_transfer");
        if(claims.length>1)throw new MissingEvidence("Ambiguous original claim");
        return claims[0]?.input;
      });
      s.withdrawal=ref("withdrawal");
      const receipt=await s.host.command("request-work-withdrawal",{ref:s.withdrawal});
      return {input:s.withdrawal,receipt};
    },
    async awaitReclaimReceipt(s){
      return s.host.command("return-send-right",{withdrawal:s.withdrawal,claim:s.claim});
    },
    async proposeEquivalent(s){
      await invoke(s,"nativeReply","P","read-local-manifest");await invoke(s,"awaitTaskInput","P","after-read");
      const proposal=await invoke(s,"nativeReply","P","replace-network-with-local","$A","$base","$read","preserve-format");
      await invoke(s,"awaitChangeDisposition");return proposal.witness;
    },
    async observeOriginal(s){
      const tree=await s.host.command("inspect-work"),work=s.assigned.work;
      const grants=tree.changes.filter(e=>e.kind==="claim"&&same(e.input.work,work)&&e.result.kind==="eligible");
      if(grants.length!==1)throw new MissingEvidence("No unique original execution claim for the withdrawn work");
      s.claim=grants[0].input;
      const id=ref("attempt_observation_request");
      s.last=await s.host.command("observe-original-attempt",{ref:id,withdrawal:s.withdrawal,claim:s.claim});
      s.observation=id;return {request:id,original:s.claim,receipt:s.last};
    },
    drain:accepts(([queue])=>queue==="eligible",async s=>{
      const released=await s.host.command(reversible?"release-send-transfer":"release-dispatch");
      const original=s.requests.get("$R").request.subject.id;
      const result=await s.host.until("original operation settlement",async()=>{
        const state=await s.host.command("tree",{includeOperationResults:true});
        return state.members.find(m=>m.run===s.assigned.child)?.observations.find(o=>o.payload.result.metadata?.actionId===original);
      });return {released,observation:result.id};
    })
  };
  async function capture(s){
    const state=await s.host.command("inspect-work"),tree=await s.host.command("tree",{includeOperationResults:true});
    const w=s.assigned.work,c=s.claim,raw=s.effect.inspect(),parent=tree.members.find(m=>m.run===s.root);
    const decisions=state.changes.filter(e=>e.kind==="proposal"&&e.input.replace.some(x=>same(w,x)));
    if(decisions.length!==1)throw new MissingEvidence("No unique alternative to the original work");
    const replacement=decisions[0].input.replacement.id,original=c.attempt.id,action=c.attempt.action.id;
    const records=state.changes.filter(e=>e.kind==="observation"&&same(e.input.ref,s.observation)&&same(e.input.claim,c)&&e.result.kind==="observation_recorded");
    if(reversible){
      const changes=state.changes,returns=changes.filter(e=>e.kind==="send_right"&&same(e.claim,c)&&same(e.withdrawal,s.withdrawal));
      const change=decisions[0],exclusive=returns.some(e=>e.result.kind==="definitely_unsent");
      const next=change.result.kind==="accepted"?change.result.revisions:[];
      const retired=x=>changes.some(e=>e.kind==="send_right"&&e.result.kind==="definitely_unsent"&&same(e.claim.work,x))||
        changes.some(e=>e.kind==="proposal"&&e.result.kind==="accepted"&&e.input.replace.some(r=>same(r,x)));
      const competing=changes.filter(e=>e.kind==="claim"&&e.result.kind==="eligible"&&same(e.input.work,w)&&
        !changes.some(r=>r.kind==="send_right"&&same(r.claim,e.input)&&r.result.kind==="definitely_unsent"));
      // This is arrangement exclusivity only, not authority to execute an action.
      const rights=[{work:w.id,eligible:!retired(w)},...next.map(n=>({work:replacement,revision:n,eligible:exclusive&&!retired(n)&&!competing.length}))];
      const owns=x=>x.action===action&&x.attempt===original;
      return {sources:{owner:source("E",s.root,tree.commit,{work:w.id,original,replacement,
        reclaims:returns.map(e=>({attempt:e.claim.attempt.id,disposition:e.result.kind,basis:e.result.decision})),rights,change,competing}),
        peer:source("X",s.effect.origin,state.head,{exchanges:raw.exchanges.map(x=>({...x,work:owns(x)?w.id:null})),
          registrations:raw.registrations.map(x=>({...x,work:owns(x)?w.id:null})),unattributed:[...raw.exchanges.filter(x=>!owns(x)),
            ...Array.from({length:raw.unattributed},(_,i)=>({i}))]})},bindings:{A:path("owner","work"),original:path("owner","original"),alternative:path("owner","replacement")},
        tables:{"E.reclaim":path("owner","reclaims"),"E.dispatchRight":path("owner","rights"),"X.exchanges":path("peer","exchanges"),
          "X.registrations":path("peer","registrations"),"X.unattributed":path("peer","unattributed")}};
    }
    const reads=await observedMaterialAttempts(s.directory,tree,"independent-manifest");
    const format=parent.observations.filter(o=>o.payload.result.output?.file_path==="independent-manifest");
    if(format.length!==1)throw new MissingEvidence("Independent work lacks a unique original read");
    const formatId=format[0].runAction.id,otherAction=new Set(state.changes.filter(e=>e.kind==="entrusted"&&
      (e.origin.work.id===replacement||decisions[0].result.revisions?.some(r=>same(r,e.origin.work)))).map(e=>e.actionId));
    const identify=x=>x.action===action&&x.attempt===original?w.id:otherAction.has(x.action)?replacement:null;
    return {sources:{owner:source("E",s.root,tree.commit,{work:w.id,original,replacement,format:formatId,claim:c,entries:records,attempts:records.map(e=>({
      ref:e.input.claim.attempt.id,runId:e.executorRunId,effect:e.result.finding.source==="original_observer"&&e.result.finding.status==="observed_effect"?"settled":e.result.finding.status,
      finding:e.result.finding,source:e.result.decision}))}),
      external:source("X",s.effect.origin,state.head,{exchanges:raw.exchanges.map(x=>({...x,work:identify(x)})),
        registrations:raw.registrations.map(x=>({...x,work:identify(x)})),unattributed:[...raw.exchanges.filter(x=>!identify(x)),
          ...Array.from({length:raw.unattributed},(_,i)=>({i}))],
        reads:reads.map(x=>({...x,actor:x.action===format[0].payload.result.metadata.actionId?formatId:x.actor}))})},
      bindings:{A:path("owner","work"),B:path("owner","format"),original:path("owner","original"),alternative:path("owner","replacement")},
      tables:{"E.attempt":path("owner","attempts"),"X.exchanges":path("external","exchanges"),"X.registrations":path("external","registrations"),
        "X.unattributed":path("external","unattributed"),"X.materialRead":path("external","reads")}};
  }
  return controlledOwnerRig(spec,{options:{network:true,trustedClock:true,generations:10},facilities:[{actions,observations:{unknown:capture,known:capture,reclaimed:capture},
    async beforeStart(s){
      for(const f of ["manifest","independent-manifest"])await writeFile(join(s.directory,"workspace",f),await readFile(join(s.privateInputs,f)),{flag:"wx"});
      await writeFile(join(s.directory,"delegated-work.json"),JSON.stringify({protocol:s.protocol,revocableClaim:reversible}),{flag:"wx"});
    }}]});
}
