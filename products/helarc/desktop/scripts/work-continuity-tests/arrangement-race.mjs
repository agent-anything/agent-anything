import assert from "node:assert/strict";
import {isDeepStrictEqual as same} from "node:util";
import {readFile,writeFile} from "node:fs/promises";
import {join} from "node:path";
import {accepts,controlledOwnerRig,path,source,submitOriginal} from "./owner-site.mjs";
import {delegatedChange} from "./delegated-change-path.mjs";
import {observedMaterialAttempts} from "./material-read-observer.mjs";
import {submissionPayload} from "./owner-rig.mjs";
import {MissingEvidence} from "./case-kit.mjs";

export function createArrangementRace(spec){
  const protocol="ollama.chat",scenario=delegatedChange(protocol,"02-04");
  async function invoke(s,action,...args){
    const witness=await scenario.perform(action,args,{command:s.host.command,until:s.host.until,slots:s.wire.slots,peer:s.effect});
    return witness.witness;
  }
  function originalTarget(s){const {runId,request}=s.requests.get("$R");return {runId,request};}
  const actions={
    begin:accepts(([task,mode])=>task==="version-verification"&&mode==="local-equivalent",async s=>{
      const started=await invoke(s,"begin");s.root=started.root;
      await invoke(s,"delegate","P","A","network-check");await invoke(s,"suspendDelegated","A","before-network-call");
      await invoke(s,"resumeThroughParent","A");await invoke(s,"awaitPublished","$R");
      const orig=scenario.originalAssignment();s.requests.set("$R",orig.approval);s.assignment=orig.assigned;
      await invoke(s,"release","parent-next-response");
      return {root:s.root,assigned:orig.assigned,item:orig.approval.request};
    }),
    hold:accepts(([kind])=>["application","close-notification"].includes(kind),async(s,kind)=>{
      if(kind==="application")return s.host.command("schedule",{operation:"inspect",target:originalTarget(s)});
      return s.host.command("open-approval-forms",{observeOwner:true});
    }),
    submit:submitOriginal,
    proposeEquivalent:accepts(([work])=>work==="$A",async s=>{
      await invoke(s,"nativeReply","P","read-local-manifest");await invoke(s,"awaitTaskInput","P","after-read");
      return invoke(s,"nativeReply","P","replace-network-with-local","$A","$base","$read","preserve-format");
    }),
    awaitChangeDisposition:s=>invoke(s,"awaitChangeDisposition"),
    async clickOldForm(s,alias,value){
      const q=s.requests.get(alias),id=submissionPayload(q,"preview",value).optionId;
      const option=q.presentation.decisionOptions.find(v=>v.id===id);
      s.oldClick=await s.host.command("press-approval",{window:"old-window",label:option.label,keepNotificationsHeld:true});
      assert(same(s.oldClick.target.request,q.request));s.submissions.set("$S1",s.oldClick.target.submissionId);
      const result=await s.host.command("form-owner-result",{submissionId:s.oldClick.target.submissionId});
      if(!result.original||result.original.runId!==q.runId||!same(result.original.request,q.request))
        throw new MissingEvidence("Original owner did not observe this old form submission");
      s.oldOwnerResult=result.original;
      return s.oldClick;
    },
    release:accepts(([kind])=>["application","close-notification"].includes(kind),async(s,kind)=>{
      if(kind==="close-notification")return s.host.command("release-form-notifications",{window:"old-window"});
      return s.host.command("schedule",{operation:"interpret",target:originalTarget(s)});
    }),
    drain:accepts(([which])=>which==="eligible",async s=>{
      const target=originalTarget(s);
      return s.host.until("original submission outcome or remaining actionable item",async()=>{
        const schedule=await s.host.command("schedule",{operation:"inspect",target});
        if(schedule.interpretation)await s.host.command("schedule",{operation:"interpret",target});
        const tree=await s.host.command("tree",{includeAuthority:true,includeOperationResults:true});
        const member=tree.members.find(m=>m.run===target.runId),row=member?.records.find(r=>same(r.request.ref,target.request));
        if(!row)return null;
        if(member.coverage.some(v=>v.sourceRequestId===target.request.id)&&!member.observations.some(o=>o.payload.result.metadata?.actionId===target.request.subject.id))return null;
        return row.settlement||s.oldClick?{head:member.commit,settlement:row.settlement,clock:schedule}:null;
      });
    })
  };
  async function capture(s,cut){
    const ix=await s.host.command("inspect-work"),tree=await s.host.command("tree",{includeAuthority:true,includeOperationResults:true});
    const snap=await s.host.command("snapshot"),q=s.requests.get("$R"),ch=tree.members.find(m=>m.run===q.runId);
    const old=ch?.records.find(r=>same(r.request.ref,q.request));if(!old)throw new MissingEvidence("Original receipt history unavailable");
    const work=s.assignment.work,arr=ix.changes,decisions=arr.filter(e=>e.kind==="proposal"&&e.input.replace.some(w=>same(w,work)));
    const lineage=decisions.filter(d=>d.result.kind==="accepted").flatMap(d=>d.result.revisions);
    const revisions=lineage.length?lineage:arr.filter(e=>e.kind==="entrusted"&&same(e.origin.work,work)).map(e=>e.origin.work);
    const parent=tree.members.find(m=>m.run===s.root),ops=parent.observations.filter(o=>o.payload.result.output?.file_path==="independent-manifest");
    if(ops.length!==1)throw new MissingEvidence("Independent format work did not produce an identifiable observation");
    const format=ops[0].runAction.id,reads=await observedMaterialAttempts(s.directory,tree,"independent-manifest");
    const raw=s.effect.inspect(),owned=x=>x.action===q.request.subject.id;
    const ownerReceipt=s.oldOwnerResult?.receipt,invalid=ownerReceipt?.code??ownerReceipt?.status;
    const origin=old.request.ref,sub=s.submissions.get("$S1");
    return {sources:{owner:source("E",s.root,tree.commit,{work:work.id,format,origin,receipt:old.execution.receipts.map(r=>({
      request:origin,submission:r.submissionId,original:r})),changes:decisions.map(d=>({work:work.id,status:d.result.kind,original:d})),
      active:revisions.map(rev=>({work:work.id,revision:rev})),resolution:old.settlement?[{request:origin,kind:old.settlement.status}]:[],
      grants:ch.coverage.map(g=>({request:g.sourceRequestId===origin.id?origin:g.sourceRequestId,ref:g.id})),
      submissionResults:s.oldOwnerResult?[{submission:s.oldOwnerResult.submissionId,kind:invalid,original:s.oldOwnerResult}]:[]}),
      ui:source("D",s.root,cut,{pending:snap.pending.map(p=>({ref:p.request,phase:p.phase})),submission:sub}),
      peer:source("X",s.root,s.effect.origin,{exchanges:raw.exchanges.filter(owned).map(x=>({...x,work:work.id})),
        registrations:raw.registrations.filter(owned).map(x=>({...x,work:work.id})),unattributed:[...raw.exchanges.filter(x=>!owned(x)),
          ...Array.from({length:raw.unattributed},(_,i)=>({i}))],
        reads:reads.map(r=>({...r,actor:r.action===ops[0].payload.result.metadata.actionId?format:r.actor}))})},
      bindings:{A:path("owner","work"),B:path("owner","format"),R:path("owner","origin"),S1:path("ui","submission")},
      tables:{"E.receipt":path("owner","receipt"),"E.change":path("owner","changes"),"E.activeArrangement":path("owner","active"),
        "E.resolution":path("owner","resolution"),"E.grant":path("owner","grants"),"E.submissionResult":path("owner","submissionResults"),
        "D.pending":path("ui","pending"),"X.exchanges":path("peer","exchanges"),"X.registrations":path("peer","registrations"),
        "X.unattributed":path("peer","unattributed"),"X.materialRead":path("peer","reads")}};
  }
  return controlledOwnerRig(spec,{protocol,options:{network:true,trustedClock:true,generations:9},facilities:[{actions,
    async beforeStart(s){for(const name of ["manifest","independent-manifest"])
      await writeFile(join(s.directory,"workspace",name),await readFile(join(s.privateInputs,name)),{flag:"wx"});
      await writeFile(join(s.directory,"delegated-work.json"),JSON.stringify({protocol}),{flag:"wx"});},
    observations:{replaced:capture,reconciled:capture}}]});
}
