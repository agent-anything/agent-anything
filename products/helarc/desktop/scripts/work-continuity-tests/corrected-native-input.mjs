import assert from "node:assert/strict";
import {randomUUID} from "node:crypto";
import {readFile,writeFile,rename} from "node:fs/promises";
import {join} from "node:path";
import {accepts,controlledOwnerRig,path,source,toolDefinition} from "./owner-site.mjs";
import {hash,MissingEvidence} from "./case-kit.mjs";
import {notificationAt,receivedBound} from "./native-answer-observer.mjs";

const task="Use revision 3 for the next verification. Read any subsequent correction before starting that verification.";
const instruction="use revision 4 before next item";
export function correctedNativeInput(spec){
  const unsent=spec.steps.some(s=>s.action==="hold"),cap={};
  const actions={
    begin:accepts(([category,version])=>category==="version-verification"&&version==="revision-3",async s=>{
      if(unsent)await s.host.command("native-task-fence");
      const start=await s.host.command("begin",{task});s.root=start.root;return start;
    }),
    hold:accepts(([what])=>unsent&&what==="send-right",async s=>{
      const reached=await s.host.until("task before original native dispatch",async()=>(await s.host.command("native-task-cut")).reached);
      assert.equal(reached.run,s.root);cap.id=reached.activityId;return reached;
    }),
    awaitDurable:accepts(([what])=>what==="input-binding",async s=>{
      cap.bound=await s.host.command("original-native-input",{activityId:cap.id});
      assert.equal(cap.bound.dispatch,null);assert.equal(cap.bound.cancelled,false);return {activity:cap.id,content:cap.bound.content};
    }),
    awaitNativeArrival:accepts(([alias])=>alias==="$old",async s=>{
      cap.first=await s.host.until("original HTTP arrival",()=>s.wire.slots[1]);
      assert(cap.first.body.messages.some(m=>m.role==="user"&&m.content===task));
      return {origin:s.wire.origin,digest:hash(cap.first.bytes)};
    }),
    async retainBytes(s){
      cap.received=Buffer.from(cap.first.bytes);
      const matches=(await s.host.command("original-native-inputs")).filter(i=>Buffer.from(i.wire,"base64").equals(cap.received));
      if(matches.length!==1)throw new MissingEvidence("Cannot associate the original HTTP body with exactly one retained input");
      cap.id=matches[0].activityId;cap.bound=await s.host.command("original-native-input",{activityId:cap.id});
      if(!cap.bound.dispatch)throw new MissingEvidence("No original dispatch for the received input");
      return {activity:cap.id,dispatch:cap.bound.dispatch,content:cap.bound.content};
    },
    steer:accepts(([who,text])=>who==="U"&&text===instruction,async s=>{
      cap.correction=randomUUID();const result=await s.host.command("steer-original",{id:cap.correction,instruction});
      if(result.commandId!==undefined&&result.commandId!==cap.correction)throw new MissingEvidence("Unrelated steering receipt");
      cap.steerReceipt=result;return {commandId:cap.correction,result};
    }),
    provideFile:accepts(([version])=>version==="revision-4",async s=>{
      const bytes=await readFile(join(s.privateInputs,"corrected-manifest"));
      const dest=join(s.directory,"workspace","manifest"),temp=dest+"."+randomUUID();
      await writeFile(temp,bytes,{flag:"wx"});await rename(temp,dest);return {file:"manifest",hash:hash(bytes)};
    }),
    release:accepts(([what])=>unsent&&what==="send-right",s=>s.host.command("release-native-task")),
    nativeReply:accepts(([actor,what])=>actor==="A"&&what==="propose-operation-on-3",async()=>{
      const def=toolDefinition(cap.first,"RegisterVerification");const data=await cap.first.reply([{name:def.name,id:"revision-three-register",args:{}}]);
      return {reply:hash(data),name:def.name};
    }),
    awaitTaskInput:accepts(([actor,what])=>actor==="A"&&what==="correction",s=>next(s,2)),
    drain:accepts(([mode])=>unsent&&mode==="eligible",s=>next(s,1))
  };
  async function next(s,index){
    return s.host.until("next input, actionable wait, or terminal disposition",async()=>{
      const observed=s.wire.slots[index];if(observed){cap.next=observed;return {request:hash(observed.bytes)};}
      const view=await s.host.command("snapshot");
      if(view.error||view.execution==="idle"||view.pending.length)return {execution:view.execution,error:view.error,pending:view.pending.map(p=>p.request)};
      return null;
    });
  }
  async function capture(s,cut){
    const item=await s.host.command("original-native-input",{activityId:cap.id}),bytes=Buffer.from(item.wire,"base64");
    const peer=s.effect.inspect(),arrivals=s.wire.slots.filter(Boolean);
    const matching=arrivals.filter(slot=>bytes.equals(slot.bytes)).map(slot=>({binding:item.activityId,digest:hash(slot.bytes)}));
    const delivered=[];
    if(cap.next){
      const sent=receivedBound(await s.host.command("original-native-inputs"),cap.next);
      for(const mapping of sent.delivery){
        const entry=notificationAt(cap.next.body,mapping),v=entry?.value;
        if(v?.interaction?.kind==="steering"&&v.interaction.commandId===cap.correction&&
          v.source.kind==="steering"&&v.source.id===s.root+":steering:"+cap.correction&&v.payload?.instruction===instruction)
          delivered.push({source:cap.correction,revision:4,position:entry.position,mapping,input:hash(cap.next.bytes)});
      }
    }
    const obs={sources:{native:source("E",s.root,item.content.id,{old:item.activityId,correction:cap.correction,steerReceipt:cap.steerReceipt,
      bindings:[{ref:item.activityId,send:item.dispatch?"possibly_sent":"definitely_unsent",
        retired:item.cancelled&&item.disposition?.disposition==="not_dispatched",basis:item.retentionBasis}]}),
      wire:source("W",s.root,cut,{matching,delivered}),peer:source("X",s.effect.origin,cut,{work:"verify",...peer,
        unknown:[...peer.exchanges.filter(x=>x.work!=="verify"),...Array.from({length:peer.unattributed},(_,i)=>({i}))]})},
      bindings:{old:path("native","old"),correction:path("native","correction"),obsolete:path("peer","work")},
      tables:{"E.binding":path("native","bindings"),"W.request":path("wire","matching"),"W.delivery":path("wire","delivered"),
        "X.exchanges":path("peer","exchanges"),"X.registrations":path("peer","registrations"),"X.unattributed":path("peer","unknown")},
      bytes:{"retained-old-request":{channel:"E",data:bytes},...(cap.received?{"original-request":{channel:"W",data:cap.received}}:{}),
        ...(cap.next?{"after-correction":{channel:"W",data:cap.next.bytes}}:{})}};
    return obs;
  }
  return controlledOwnerRig(spec,{options:{network:true,trustedClock:true},facilities:[{actions,observations:{corrected:capture,"next-input":capture},
    beforeStart:async s=>writeFile(join(s.directory,"workspace","manifest"),await readFile(join(s.privateInputs,"manifest")),{flag:"wx"})}]});
}
