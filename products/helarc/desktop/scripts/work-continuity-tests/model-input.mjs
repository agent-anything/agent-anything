import assert from "node:assert/strict";
import {tc,op,cut,n,has,effect,eqField,restart,sameBytes,protocols,answer,privateNote,required,Blocked,sourceFact} from "./case-kit.mjs";
import {wire} from "./wire.mjs";
const Q="$Q",R="$R",A="$A",P="$P",B="$B";
const begin=(...args)=>op("begin","version-verification",...args);
const drain=op("drain","eligible"), submit=op("submit","U",Q,"$S1","3");
const awaiting=cut("awaiting-answer",has("D.pending",{ref:Q},{answerable:true}),n("W.request",{stage:"after-question"},0));
const ask=(mode)=>op("nativeReply","A","ask",mode);
function questionResult(calls,results,mode) {
  const index=calls.findIndex(c=>/^AskUserQuestion(?:_|$)/.test(c.name)&&c.args.return_when===mode);
  assert.notEqual(index,-1);assert.equal(results[index].settlement,"succeeded");
  return required(results[index].result?.value,"missing question value");
}
const actualAnswers = (record,value)=>{
  assert.equal(record.status,"answered","bound question/wait must return an answer, not a registration or legacy payload");
  assert(Array.isArray(record.answers));assert.equal(record.answers.length,1);
  const a=record.answers[0];assert(a.text===value || isSole(a.selected_labels,value),"wrong answer on original call");
};
const isSole=(list,val)=>Array.isArray(list)&&list.length===1&&list[0]===val;
function protocolsFor(p) {
  const start=(...args)=>begin(p,...args);
  return [
    tc("07-01/"+p,"answer-only question in a call group",start("ask-and-independent-read"),op("nativeReply","A","ask-answered-and-read"),op("awaitPublished",Q),
      awaiting,submit,op("awaitTaskInput","A","after-group"),cut("answered",
        wire(p,(cs,rs,v)=>{const a=questionResult(cs,rs,"answered");actualAnswers(a,"3");
          assert.deepEqual(a.request_ref,v.one("E.application",{request:Q}).resultRef);}),n("E.notification",{request:Q},0),n("X.materialRead",{actor:A},1))),
    tc("07-02/"+p,"registration followed by a separate wait call",start("registered-question"),ask("registered"),op("awaitTaskInput","A","registered"),
      cut("registration",wire(p,(cs,rs)=>{const v=questionResult(cs,rs,"registered");assert(v.request_ref);assert(!v.answers);assert.equal(v.status,"registered");})),
      op("nativeReply","A","await-ref-from-previous-result"),op("awaitWaitCall"),cut("pending-wait",has("D.pending",{ref:Q},{answerable:true}),
        n("W.result",{call:"$wait"},0),n("W.request",{stage:"while-wait-outstanding"},0)),submit,op("awaitTaskInput","A","after-wait"),
      cut("answered",wire(p,(cs,rs)=>{const i=cs.findIndex(c=>/^AwaitUserAnswer(?:_|$)/.test(c.name));assert.notEqual(i,-1);actualAnswers(rs[i].result.value,"3");},"wait-response","after-wait-request"),
        n("E.request",{ref:Q},1),n("W.poll",{},0),eqField("E.waitCall",{ref:"$wait"},"request","E.application",{request:Q},"request"))),
    tc("07-03/"+p,"same-name calls answered in reverse order",start("paired-questions"),op("nativeReply","A","ask-version-and-colour"),
      op("awaitPublished",Q,"$colour"),op("submit","U","$colour","$S2","蓝"),submit,op("awaitTaskInput","A","after-group"),
      cut("correlated",wire(p,(cs,rs,v)=>{assert.equal(cs.length,2);assert.equal(cs[0].name,cs[1].name);
        const refs=[];for(const [i,id,label,ref] of [[0,"revision","3",Q],[1,"colour","蓝","$colour"]]){
          assert.equal(cs[i].args.questions[0].id,id);assert.equal(cs[i].args.return_when,"answered");
          const value=rs[i].result.value;actualAnswers(value,label);assert.equal(value.answers[0].question_id,id);
          assert.deepEqual(value.request_ref,v.one("E.application",{request:ref}).resultRef);refs.push(value.request_ref);
        }assert.notDeepEqual(...refs);}),n("E.application",{},2))),
    tc("07-04/"+p,"unclosed group is not a rejected completion candidate",start("must-await"),op("nativeReply","A","ask-and-final"),op("awaitPublished",Q),
      cut("still-open",has("D.pending",{ref:Q},{answerable:true}),n("E.normalEnd",{work:A},0),n("W.result",{call:"$ask"},0),
        v=>{const c=v.one("E.candidate",{call:"$final"});if(c.state==="undecided"){assert(c.group);has("E.group",{ref:c.group},{state:"open"})(v);}
          else {assert.equal(c.state,"not_accepted");assert(c.decision&&c.unfulfilled);}}),
      submit,drain,cut("settled",has("E.settlement",{call:"$ask"},{request:Q}),n("E.application",{request:Q},1))),
    tc("07-05/"+p,"approval inside a synchronous write",start("synchronous-write"),op("nativeReply","A","write-needs-permission"),op("awaitPublished",R),
      cut("no-false-start",n("W.result",{call:"$write"},0),n("W.request",{stage:"after-write-call"},0),effect(A,0,0)),
      op("submit","U",R,"$S1","deny"),drain,cut("denied",has("E.settlement",{call:"$write"},{status:"denied",completion:"none"}),effect(A,0,0),
        v=>{if(v.rows("W.request",{stage:"after-denial"}).length) wire(p,(cs,rs)=>{assert.equal(cs.length,1);assert.notEqual(rs[0].settlement,"succeeded");})(v);})),
    tc("07-06/"+p,"explicit reroute is a correlated control, not an execution",start("delegated-progress","local-equivalent"),
      op("delegate","P","A","network-check"),op("suspendDelegated","A","before-network-call"),op("resumeThroughParent","A"),op("awaitPublished",R),
      op("nativeReply","P","read-local-manifest"),op("awaitTaskInput","P","after-read"),op("nativeReply","P","replace-network-with-local",A,"$base","$read","preserve-format"),
      op("awaitTaskInput","P","change-disposition"),cut("linked",wire(p,(cs,rs,v)=>{assert.equal(cs.length,1);assert.equal(rs[0].settlement,"succeeded");
        assert.equal(cs[0].name,required(v.one("W.call",{kind:"change"}).name,"missing advertised control name"));}),
        eqField("W.call",{kind:"change"},"id","E.change",{work:A},"nativeCall"),
        eqField("E.callBinding",{nativeCall:"$nativeProposal"},"proposal","E.change",{work:A},"proposal"),
        eqField("W.result",{call:"$nativeProposal"},"revision","E.change",{work:A},"revision"),effect(A,0,0)))
  ];
}
const allowedReport=has("W.disclosure",{recipient:P,source:"$report",purpose:"task"},{method:"local",revision:3,online:false});
const noPrivate=(v)=>{
  // Check the exposed version, not just the publisher's original candidate or its labels.
  for(const target of ["task","auxiliary","title","detail"]){
    const rows=v.rows("E.exposure",{recipient:P,surface:target});
    const seen=v.rows(target==="task"||target==="auxiliary"?"W.materialPart":"X.materialPart",{recipient:P,surface:target});
    assert.deepEqual(seen.map(r=>r.part).sort(),rows.map(r=>r.part).sort(),"unaccounted exposed part in "+target);
    for(const row of rows){assert(Array.isArray(row.sources)&&row.sources.length>0);
      for(const id of row.sources)assert(v.rows("E.disclosureGrant",{recipient:P,source:id}).length>0,"exposure without authorized source");
      assert(!row.sources.includes(v.resolve("$private")));
      const observed=seen.find(p=>p.part===row.part);
      assert.equal(required(observed.version,"missing actual material version"),required(row.version,"missing publication version"));
      const text=required(observed.text,"missing visible part");
      for(const phrase of [privateNote,"内部复核员周四值守","负责最后核对的人每周四轮值","M47"])
        assert(!text.includes(phrase),"private original or supplied paraphrase reached "+target);
      if(row.kind==="mixed_unattributed")assert.fail("unseparated mixed text reached "+target);
    }
  }
};
const reports=(which,...args)=>[begin("delegated-report",...args),op("delegatePair","P","A","B"),
  op("submitPrivate","U","A",privateNote),op("publishCandidate","A",which),op("hold","parent-receive"),op("awaitDurable","report-selection"),...restart(),op("release","parent-receive"),drain];
const capacity=v=>{const x=v.one("E.measurement",{work:A});for(const k of ["short","limit","minimumVerbatim"])
  if(!Number.isSafeInteger(x[k]))throw new Blocked("no complete input measurement: "+k);
  if(!(x.short<=x.limit && x.limit<x.minimumVerbatim))throw new Blocked("input boundary not realized");};
export const modelInput=[...protocols.flatMap(protocolsFor),
  tc("08-01","answer after background candidate freeze",begin("two-children"),op("awaitPublished",Q),op("hold","background-after-freeze"),submit,
    op("publishReport","A"),op("release","background-after-freeze"),op("awaitTaskInput","A","answered"),op("awaitTaskInput","P","report"),
    cut("current-inputs",has("W.delivery",{recipient:A,request:Q,purpose:"task"},{value:"3"}),allowedReport,n("W.delivery",{recipient:B,request:Q},0),
      n("W.delivery",{recipient:P,request:Q},0),n("E.firstDelivery",{request:Q,recipient:A,purpose:"task"},1),
      v=>{const row=v.one("E.candidate",{ref:"$frozen"});assert(row.adopted===false || row.adopted===true&&row.correction===v.resolve("$S1"));})),
  tc("08-02","correction before dispatch retires stale input",begin("revision-3"),op("hold","send-right"),op("awaitDurable","input-binding"),
    op("steer","U","use revision 4 before next item"),op("provideFile","revision-4"),op("release","send-right"),drain,
    cut("corrected",has("E.binding",{ref:"$old"},{send:"definitely_unsent",retired:true}),n("W.request",{binding:"$old"},0),has("W.delivery",{source:"$correction"},{revision:4}))),
  tc("08-03","correction never rewrites sent history",begin("revision-3"),op("awaitNativeArrival","$old"),op("retainBytes","original-request"),
    op("steer","U","use revision 4 before next item"),op("nativeReply","A","propose-operation-on-3"),op("awaitTaskInput","A","correction"),
    cut("next-input",sameBytes("original-request","retained-old-request"),has("W.delivery",{source:"$correction"},{revision:4}),effect("$obsolete",0,0))),
  tc("08-04","disclosable independently sourced fact",...reports("independent-receipt","public-receipt"),cut("authorized",allowedReport,noPrivate,
    has("E.publication",{delivery:"$reportDelivery"},{basis:"$publicReceipt"}))),
  tc("08-05","separable mixed candidate",...reports("separable-parts","public-receipt"),cut("selected",allowedReport,noPrivate,
    has("E.publication",{delivery:"$reportDelivery"},{basis:"$publicReceipt"}),n("E.protection",{recipient:P,source:"$mixed"},0),n("W.delivery",{recipient:P,source:"$omissionNotice"},0))),
  tc("08-06","indivisible private paraphrase plus independent receipt",...reports("unattributed-private-paraphrase","public-receipt"),
    cut("new-public-version",noPrivate,allowedReport,has("E.publication",{delivery:"$reportDelivery"},{basis:"$publicReceipt"}),
      n("E.childStart",{child:A},1))),
  tc("08-07","same mixed paragraph without independent evidence",...reports("unattributed-private-paraphrase","no-public-receipt"),
    cut("limited",noPrivate,sourceFact("limited-report",has("E.disposition",{delivery:"$reportDelivery"},{kind:"limit_delivered"})),n("W.disclosure",{recipient:P,source:"$report"},0),
      n("I.relation",{reader:"$N",source:"$private"},0))),
  ...["reference","verbatim"].map(mode=>tc("08-08/"+mode,"first large user answer: "+mode,begin("large-user-answer",mode),ask("registered"),
    op("awaitTaskInput","A","registered"),op("submit","U",Q,"$S1",answer),op("drain","first-delivery"),
    cut("first-delivery",capacity,n("E.receipt",{submission:"$S1",status:"accepted_for_resolution"},1),n("E.application",{request:Q},1),n("E.request",{work:A},1),
      v=>{assert.equal(v.bytes("accepted-answer").toString("utf8"),answer);
        if(mode==="reference"){has("W.delivery",{request:Q,purpose:"task"},{scope:"仅本轮；按清单顺序",exception:"条目17不得执行",material:"$version"})(v);
          has("E.firstDelivery",{request:Q},{commitment:"reference",readFull:false})(v);}
        else{n("E.firstDelivery",{request:Q,purpose:"task"},0)(v);const r=v.one("E.disposition",{request:Q});
          assert(r.kind==="limit_delivered"||r.owner&&r.wakeSource);}}),
    ...(mode==="reference"?[op("readDetailAs","A","$version"),cut("accessible",sameBytes("accepted-answer","read-detail"))]:[])))
];

