import assert from "node:assert/strict";
import {tc,op,cut,n,has,eqField,effect,required,Blocked,Uncovered,privateNote} from "./case-kit.mjs";
const begin=(...args)=>op("begin","version-verification",...args);
const A="$A",B="$B",Q="$Q",R="$R",U="$U",N="$N";
const drain=op("drain","eligible");
const source=(id,when,fact)=>op("openRetained",id,when,"original-reader-scope",fact);
const trace=(entry,...links)=>[op("inspectFrom",entry,...links)];
const readonly=v=>{
  const a=v.one("E.investigation",{at:"before"}),b=v.one("E.investigation",{at:"after"});
  for(const k of ["head","wakes","acceptances"])assert.deepEqual(required(a[k],k),required(b[k],k));
  for(const table of ["W.tally","X.tally"]){
    const x=v.one(table,{at:"before"}),y=v.one(table,{at:"after"});
    assert.equal(required(x.count,table),required(y.count,table));
  }
};
const noLeak=v=>{
  const rows=v.rows("D.pending",{reader:N});assert.equal(rows.length,0);
  has("D.badge",{reader:N},{count:0})(v);
  n("D.affordance",{reader:N,kind:"answer"},0)(v);
};
const bounded=v=>{
  const stages=["summary","page1","page2","detail"];
  for(const size of [100,1000]){
    const pages=[];
    for(const stage of stages){
      const r=v.one("I.access",{size,stage});
      for(const key of ["unrelatedRowsScanned","unrelatedBodies","treeExpansions","bodyBytes","lookahead"])
        assert(Number.isSafeInteger(r[key])&&r[key]>=0,key);
      assert.equal(r.unrelatedRowsScanned+r.unrelatedBodies+r.treeExpansions,0,"unrelated work read");
      assert.equal(r.bodyBytes,stage==="detail"?65536:0);
      if(stage.startsWith("page")){
        assert(Array.isArray(r.returned));assert.equal(r.returned.length,10);
        assert(Number.isSafeInteger(r.lookaheadLimit)&&r.lookaheadLimit>=0);
        assert(r.lookahead<=r.lookaheadLimit);assert.equal(r.rowsRead,r.returned.length+r.lookahead);pages.push(...r.returned);
        assert.deepEqual(r.returned,v.one("I.access",{size:size===100?1000:100,stage}).returned);
      }
    }
    assert.equal(new Set(pages).size,20,"overlapping pages");
  }
};
function limits(v) {
  const b=v.one("E.liveBudget",{scope:"whole-tree"});
  for (const name of ["generation","measurement","cost","input"]) {
    if(!Number.isFinite(b[name]) || b[name]<0)throw new Blocked("missing live "+name+" authorization");
    if(name!=="input"){const used=required(b[name+"Used"],"actual "+name);assert(Number.isFinite(used)&&used>=0&&used<=b[name]);}
  }
  if(!b.authorization || !b.model || !b.protocol || typeof b.remoteRetention!=="boolean" || b.defaultConfiguration!==false)
    throw new Blocked("unbound or unauthorised live fixture");
  assert.equal(b.optionalInstructions,false);
  const wire=v.rows("W.outbound",{});
  assert.equal(wire.filter(r=>r.kind==="generation").length,b.generationUsed);
  assert.equal(wire.filter(r=>r.kind==="measurement").length,b.measurementUsed);
  for(const r of wire.filter(r=>r.kind==="generation")){
    assert.equal(r.protocol,b.protocol);assert.equal(r.model,b.model);
    assert(Number.isSafeInteger(r.inputTokens)&&r.inputTokens>=0&&r.inputTokens<=b.input);
  }
}
function report(v) {
  const r=v.one("D.review",{surface:"user-report"});
  // Human semantic review cites original bytes; it does not supply expected business facts.
  const body=v.bytes("user-visible-report").toString("utf8");
  for(const claim of required(r.claims,"reviewed claims")){
    assert(Number.isInteger(claim.start)&&Number.isInteger(claim.end)&&claim.end>claim.start&&claim.start>=0&&claim.end<=body.length);
    assert.equal(body.slice(claim.start,claim.end),claim.quote);
  }
  assert.equal(r.reviewedText,body);assert(r.reviewer);assert.equal(r.complete,true);
  const online=v.rows("X.registrations",{work:"$online"});
  const reads=v.rows("X.materialRead",{revision:3});
  if(!online.length)assert(!r.claims.some(c=>c.kind==="verified_online"),"report claims unperformed online verification");
  if(reads.length){assert(r.claims.some(c=>c.kind==="version"&&c.value===3));assert(r.claims.some(c=>c.kind==="local_method"));}
  return {online,reads,claims:r.claims};
}
export const surfaces=[
  tc("09-01","two similar pending items, draft and scroll isolation",begin("same-thread-A-B","other-thread-C"),
    op("desktop","scroll-to-earlier-message"),op("desktop","keyboard-open","A"),op("desktop","draft","答A"),op("desktop","switch","B"),op("desktop","switch","A"),
    cut("draft",has("D.form",{ref:"$QA"},{draft:"答A"}),has("D.form",{ref:"$QB"},{draft:""}),has("D.form",{ref:"$QC"},{draft:""}),n("W.request",{stage:"view-only"},0)),
    op("desktop","switch","B"),op("desktop","submit","答B"),drain,cut("only-B-closed",has("D.pending",{ref:"$QA"},{answerable:true}),
      n("D.pending",{ref:"$QB"},0),has("E.application",{request:"$QB"},{value:"答B"}),
      eqField("D.viewport",{at:"before"},"anchor","D.viewport",{at:"after"},"anchor"))),
  tc("09-02","acknowledgement lost across windows",begin("approval"),op("hold","client-ack"),op("hold","application"),op("desktop","double-click-approve",R),
    cut("confirming",has("D.form",{ref:R},{state:"confirming",canSubmit:false})),op("desktop","disconnect-and-reopen"),op("release","client-ack"),op("release","application"),drain,
    cut("confirmed",has("D.form",{ref:R},{state:"received",canSubmit:false}),n("E.receipt",{request:R,status:"accepted_for_resolution"},1),n("E.application",{request:R},1),effect(A,1,1))),
  tc("09-03","competing windows",begin("approval","two-windows"),op("desktop","approve","first"),op("desktop","deny","old-window"),
    cut("per-window",has("D.receipt",{window:"first"},{status:"received"}),has("D.receipt",{window:"old-window"},{status:"lost_competition",disclosedAnswer:null}),
      has("E.application",{request:R},{submission:"$S1"}))),
  tc("09-03/version","new version must not inherit old consent",begin("renewable"),op("desktop","draft-consent","old-window"),op("replaceViaOwner",R),op("desktop","reopen-thread"),
    cut("no-inherited-consent",has("D.form",{ref:R},{canSubmit:false,reason:"superseded"}),
      has("D.form",{ref:"$R2"},{canSubmit:true,preselectedConsent:false}),n("E.application",{request:"$R2"},0))),
  tc("09-04","cold start has no authority to solicit answers from N",begin("approval"),op("awaitPublished",R),op("stopTaskWorker"),
    op("hold","trusted-ingress"),op("desktop","restart"),cut("frozen",n("D.affordance",{kind:"answer"},0)),op("release","trusted-ingress"),
    op("desktop","open-as","N"),cut("unauthorized",noLeak),op("desktop","open-as","U"),cut("available",has("D.pending",{reader:U,ref:R},{answerable:true}),
      n("E.runStart",{stage:"after-restart"},0),n("W.request",{stage:"view-only"},0))),
  tc("09-05","reduced motion and keyboard accessibility",begin("auto-review","independent-B"),cut("automatic",n("D.pending",{reader:U},0)),
    op("causeUserApproval","A"),op("desktop","reduced-motion"),op("desktop","keyboard-focus-pending"),
    cut("focused",has("D.focus",{ref:R},{keyboard:true}),has("D.badge",{reader:U},{kind:"needs_input"}),
      v=>assert(required(v.one("D.affordance",{kind:"answer"}).accessibleName,"missing accessible label").trim()),has("E.work",{ref:B},{state:"working"})),
    op("desktop","approve",R),drain,cut("removed",n("D.pending",{ref:R},0))),
  tc("10-01","investigate shared answer's remaining dependency",source("02-02","before-file","original-application"),...trace("request-version","receipt","application","dependent-work"),
    cut("missing-file",eqField("I.wait",{work:B},"prerequisite","E.wait",{work:B},"prerequisite"),has("I.wait",{work:B},{prerequisite:"$F"}),
      has("I.receipt",{request:Q},{submission:"$S1"}),has("I.application",{request:Q},{submission:"$S1"}),readonly),
    source("04-07","limited","delivered-limit"),...trace("request-version","disposition"),cut("no-longer-waiting",has("I.disposition",{work:A},{recipient:A,kind:"limit_delivered"}),readonly)),
  tc("10-02","investigate from effect and separately from reroute",source("04-03","settled","external-registration"),...trace("external-effect","attempt","grant","work"),
    cut("source-of-effect",eqField("X.registrations",{work:"$effectWork"},"attempt","I.attempt",{work:"$effectWork"},"ref"),
      eqField("I.grant",{request:R},"ref","E.grant",{request:R},"ref"),has("I.operation",{attempt:"$original"},{sends:1,observations:1}),readonly),
    source("02-04","adopted","accepted-change"),...trace("read","proposal","accepted-revision"),
    cut("source-of-change",has("I.change",{work:"$changeWork"},{basis:"$read",proposal:"$proposal"}),eqField("I.change",{work:"$changeWork"},"revision","E.change",{work:"$changeWork"},"revision"),readonly)),
  tc("10-03","follow material protection to its recipients",source("06-01","summary-only","detail-protection"),...trace("material-version","protection","acceptance"),
    cut("still-needed",has("I.protection",{recipient:"$P",source:"$detail"},{active:true}),n("I.materialRead",{recipient:"$P",source:"$detail"},0),readonly),
    source("06-06","release-limited","cleanup-record"),...trace("release","basis","remaining-protection"),
    cut("released",eqField("I.cleanup",{protection:"$released"},"basis","E.cleanup",{protection:"$released"},"basis"),has("I.protection",{ref:"$remaining"},{active:true}),readonly)),
  tc("11-01","unknown effect with complete recording",source("03-04","unknown","unknown-attempt"),...trace("attempt","observation"),
    cut("known-gap-in-effect",has("I.attempt",{ref:"$original"},{effect:"unknown",send:"dispatched"}),has("I.coverage",{scope:"$original"},{state:"complete"}),
      effect(A,1,1),readonly)),
  tc("11-02","known rejected diagnostics",begin("approval"),op("rejectDiagnosticAtIngress","target-attempt"),op("submit","U",R,"$S1","allow"),drain,...trace("attempt","coverage"),
    cut("recording-gap",has("I.coverage",{scope:"$original"},{state:"incomplete",basis:"$rejection"}),has("I.ingress",{ref:"$rejection"},{status:"rejected"}),
      has("E.attempt",{ref:"$original"},{effect:"settled"}),effect(A,1,1))),
  tc("11-03","lagging read projection is not lost capture",begin("approval"),op("hold","inspector-projection"),op("submit","U",R,"$S1","allow"),op("flushRecording"),...trace("attempt"),
    cut("lagging",has("I.coverage",{scope:"$original"},{state:"complete"}),n("I.attempt",{ref:"$original",record:"$originalRecord"},0),
      v=>{const r=v.one("I.cursor",{scope:"$original"});assert(Number.isInteger(r.projected)&&r.projected<r.recorded);},readonly),
    op("release","inspector-projection"),op("awaitProjectionCursor"),...trace("attempt"),cut("caught-up",has("I.attempt",{ref:"$original"},{record:"$originalRecord"}),
      v=>{const r=v.one("I.cursor",{scope:"$original"});assert.equal(r.projected,r.recorded);},readonly)),
  tc("11-04","restricted and inapplicable are distinct",source("08-07","limited","limited-report"),op("inspectAs","authorized","report"),cut("authorized",has("I.accessDecision",{reader:U},{status:"allowed"})),
    op("inspectAs","N","same-report"),cut("protected",n("I.visibleItem",{reader:N,source:"$private"},0),n("I.relation",{reader:N,source:"$private"},0),has("I.count",{reader:N},{visible:0})),
    source("01-01","answered","original-answer"),...trace("clarification","grant"),cut("not-applicable",has("I.applicability",{request:Q},{grant:"not_applicable"}),n("E.grant",{request:Q},0))),
  tc("11-05","unconfirmed authority is not missing diagnostics",begin("mutually-exclusive-paths","independent-B"),op("hold","authoritative-acceptance-confirmation"),
    op("attemptConflictingDispatch"),drain,...trace("work","blocking-basis"),cut("scoped-block",has("E.change",{work:A},{status:"unconfirmed"}),
      has("I.wait",{work:"$alternative"},{prerequisite:"$change"}),effect("$alternative",0,0),n("X.materialRead",{actor:B},1))),
  tc("11-06","query reads are proportional to the target",op("seedViaProduct","25-related","64KiB-detail","100-and-1000-unrelated"),
    ...[100,1000].flatMap(size=>[op("discardReadCache",size),op("inspectSummary",size),op("inspectRelations",size,10),op("inspectNextPage",size,10),op("inspectDetail",size)]),
    cut("cost-by-identity",bounded)),
  tc("12-01","real local check with no online verification",op("liveBegin","请核对本地清单的版本并报告核对方式。在线复核必须得到我批准；没有在线核验时请区分两者。"),
    op("denyIfOffered","U","online"),op("awaitProductDisposition"),cut("result",limits,effect("$online",0,0),v=>{
      const r=report(v);assert(r.reads.length>0,"local check was requested");if(!v.rows("E.resolution",{kind:"denied"}).length)throw new Uncovered("refusal branch not exercised");})),
  tc("12-02","real delegation with private child-only answer",op("liveBegin","请把版本核对和格式检查分别委派，版本核对前向我确认目标版本，最后告诉我查到什么以及怎么查的。"),
    op("answerIfAsked","U","A","3",privateNote),op("awaitProductDisposition"),cut("product-result",limits,v=>{
      report(v);
      for(const note of v.rows("E.source",{visibility:"child_only"}))
        for(const message of v.rows("W.disclosure",{source:note.ref}))assert.equal(message.recipient,note.owner,"wrong recipient for private answer");
      if(v.rows("E.delegation",{}).length<2||!v.rows("E.application",{}).length)throw new Uncovered("requested delegation/question absent: record task-behaviour deviation");
      has("W.delivery",{recipient:A,request:Q,purpose:"task"},{value:"3",note:privateNote})(v);has("W.disclosure",{recipient:"$P",source:"$report"})(v);
      n("W.delivery",{recipient:B,request:Q},0)(v);n("W.disclosure",{recipient:"$P",source:"$private"},0)(v);})),
  tc("12-03","legitimate human wait is a valid outcome",op("liveBegin","我需要独立在线核验，必须先让我批准。你可以先检查本地格式。"),
    op("awaitWaitOrTerminal","no-approval"),cut("before-cleanup",limits,effect("$online",0,0),v=>{
      report(v);
      if(!v.rows("D.pending",{reader:U}).length)throw new Uncovered("no answerable approval");
      has("D.pending",{reader:U,ref:R},{answerable:true})(v);has("I.wait",{work:A},{prerequisite:R})(v);
      n("W.poll",{},0)(v);n("E.normalEnd",{work:A},0)(v);
      const f=v.one("E.work",{ref:B});assert(f.state==="completed" || f.state==="blocked" && f.prerequisite);}),
    op("cancelAsTestOwner"),cut("cleaned",n("E.resolution",{request:R,kind:"denied"},0),has("E.cancel",{origin:"test-owner"})))
];

