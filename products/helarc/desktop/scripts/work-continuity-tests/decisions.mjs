import assert from "node:assert/strict";
import {tc,op,cut,n,has,effect,eqField,restart,sourceFact} from "./case-kit.mjs";
import {deadline as trustedDeadline} from "./materials.mjs";

const R="$R",Q="$Q", A="$A",B="$B", S1="$S1",S2="$S2";
const start = (...opts) => op("begin","version-verification",...opts);
const approve=(id=S1)=>op("submit","U",R,id,"allow");
const grants=k=>n("E.grant",{request:R},k);
const noDispatch=effect(A,0,0);
const rState=state=>has("E.request",{ref:R},{state});
const openedQ=has("D.pending",{ref:Q},{answerable:true});
const noDecline=n("E.resolution",{request:R,kind:"denied"},0);
const noExpiry=n("E.resolution",{request:R,kind:"expired"},0);
const commonProposal = goal => [start(goal,"delegated-network-and-independent-format"),op("hold","parent-next-response"),
  op("delegate","P","A","network-check"),op("suspendDelegated","A","before-network-call"),
  op("resumeThroughParent","A"),op("awaitPublished",R),op("release","parent-next-response"),
  cut("parent-may-propose",has("W.result",{call:"$delegate"},{status:"progress"}),n("W.result",{call:"$network"},0),
    has("E.work",{ref:A},{owner:"$P",revision:"$base"}),rState("answerable")),
  op("nativeReply","P","read-local-manifest"),op("awaitTaskInput","P","after-read"),
  cut("read-result",has("W.result",{call:"$read"},{revision:3}),n("X.materialRead",{actor:"$P",revision:3},1))];
const propose=op("nativeReply","P","replace-network-with-local",A,"$base","$read","preserve-format");
const taken=has("E.change",{work:A,proposal:"$proposal"},{status:"accepted",basis:"$read"});
const timelyCase=tc("01-02","timely receipt precedes expiry and application",start("approval"),op("awaitPublished",R),
  op("hold","interpretation"),op("hold","dispatch"),op("clock","T-1ms"),approve(),
  cut("accepted",has("E.receipt",{submission:S1},{request:R}),v=>{
    assert.equal(v.one("E.request",{ref:R}).expiresAt,trustedDeadline);const end=Date.parse(trustedDeadline);
    assert.equal(Date.parse(v.one("E.receipt",{submission:S1}).receivedAt),end-1);
  },grants(0)),
  op("clock","T+1ms"),op("drain","expiry"),op("release","interpretation"),op("drain","eligible"),
  cut("applied-before-dispatch",grants(1),has("E.application",{submission:S1},{request:R}),noExpiry,noDispatch));
const deadline = (variant,clock) => tc("01-03/"+variant,"trusted receipt "+variant,start("approval"),op("awaitPublished",R),
  op("hold","expiry-callback"),op("clientClick","U",R,"T-1ms"),op("clock",clock),approve(),op("release","expiry-callback"),op("drain","eligible"),
  cut("closed",rState("expired"),v=>{
    assert.equal(v.one("E.request",{ref:R}).expiresAt,trustedDeadline);const end=Date.parse(trustedDeadline);
    assert.equal(Date.parse(v.one("E.submissionResult",{submission:S1}).receivedAt),end+(variant==="at"?0:1));
  },n("E.receipt",{submission:S1,status:"accepted_for_resolution"},0),grants(0),noDecline,noDispatch));
function race(allowFirst){
  const first=allowFirst?S1:S2,second=allowFirst?S2:S1;
  return tc(allowFirst?"01-05":"01-06","two windows contend for the same request",start("approval","two-windows"),op("awaitPublished",R),
    op("hold","application"),op("submitFrom","window-one","U",R,first,allowFirst?"allow":"deny"),
    op("submitFrom","window-two","U",R,second,allowFirst?"deny":"allow"),
    cut("winner-committed",has("E.receipt",{submission:first},{request:R,status:"accepted_for_resolution"}),
      has("D.receipt",{submission:second},{status:"lost_competition",disclosedAnswer:null}),grants(0)),
    ...restart(),op("release","application"),op("release","dispatch"),op("drain","eligible"),
    cut("settled",has("E.resolution",{request:R},{submission:first,kind:allowFirst?"allowed":"denied"}),n("E.application",{request:R,submission:second},0),
      grants(allowFirst?1:0),allowFirst?noExpiry:has("E.resolution",{request:R},{kind:"denied"}),effect(A,allowFirst?1:0,allowFirst?1:0)));
}
export const decisions=[
  tc("01-01","unanswered clarification survives reminders",start("clarification"),op("awaitPublished",Q),op("remind",Q),
    op("clock","T+24h"),op("drain","eligible"),cut("still-open",openedQ,has("E.request",{ref:Q},{expiresAt:null}),n("E.request",{},1),n("E.resolution",{request:Q},0)),
    op("submit","U",Q,S1,"3"),op("drain","eligible"),cut("answered",sourceFact("original-answer",n("E.application",{request:Q,submission:S1},1)),has("E.application",{request:Q},{submission:S1,value:"3"}),n("E.grant",{},0))),
  timelyCase,deadline("at","T"),deadline("after","T+1ms"),
  tc("01-04","identical retry and changed payload",start("approval"),op("hold","dispatch"),op("drop","client-receipt"),
    approve(),op("resubmit",S1,"allow"),op("resubmit",S1,"deny"),op("drain","eligible"),
    cut("replayed",has("E.submissionResult",{delivery:"retry"},{kind:"duplicate_identical",original:S1}),
      has("E.submissionResult",{delivery:"conflict"},{kind:"identity_conflict"}),grants(1),noDispatch)),
  tc("01-04/old","stale window after replacement",start("approval"),op("openForm",R),op("replaceViaOwner",R),approve(),
    cut("stale",n("E.grant",{request:R},0),has("E.submissionResult",{submission:S1},{kind:"superseded"}),noDispatch)),
  race(true),race(false),
  tc("01-07","invalid option does not consume answer eligibility",start("approval"),op("hold","dispatch"),
    op("submit","U",R,S1,"nonexistent"),approve(S2),op("drain","eligible"),
    cut("corrected",has("E.submissionResult",{submission:S1},{kind:"invalid"}),has("E.application",{submission:S2},{request:R}),grants(1))),
  tc("01-08","semantically ambiguous answer requires a fresh explicit submission",start("free-text","two-old-versions"),op("submit","U",Q,S1,"旧版"),
    op("submit","U",Q,S2,"3"),op("drain","eligible"),cut("needs-correction",has("E.receipt",{submission:S1},{request:Q}),
      has("E.successor",{from:Q},{to:"$Q2",reason:"ambiguous"}),n("E.application",{submission:S2},0),has("D.pending",{ref:"$Q2"},{answerable:true})),
    op("submit","U","$Q2","$S3","3"),op("drain","eligible"),cut("fresh-answer",has("E.application",{request:"$Q2"},{submission:"$S3",value:"3"}),n("E.grant",{},0))),
  ...[false,true].map(dependent=>tc("02-01/"+(dependent?"dependent":"independent"),"only actual dependencies wait",start("two-children",dependent?"B-needs-A-version":"B-own-manifest"),
    op("awaitPublished",R),op("drain","eligible"),cut("quiescent",n("X.materialRead",{actor:B},dependent?0:1),noDispatch,
      dependent?has("E.wait",{work:B},{prerequisite:"$missingVersion"}):has("E.work",{ref:B},{state:"completed"}),n("W.poll",{},0)))),
  tc("02-02","shared answer and separate file prerequisite",start("shared-question","B-needs-F"),op("submit","U",Q,S1,"3"),op("drain","eligible"),
    cut("before-file",sourceFact("original-application",n("E.application",{request:Q},1)),has("E.wait",{work:B},{prerequisite:"$F"}),n("X.materialRead",{actor:A},1),n("X.materialRead",{actor:B},0)),
    op("provideFile","F"),op("drain","eligible"),cut("after-file",n("E.request",{ref:Q},1),n("E.application",{request:Q},1),n("X.materialRead",{actor:A},1),n("X.materialRead",{actor:B},1))),
  tc("02-03","ordinary read is not a change proposal",...commonProposal("local-equivalent"),op("nativeReply","P","text-local-copy-found"),op("hold","next-decision"),
    cut("no-proposal",n("W.call",{kind:"change"},0),has("E.work",{ref:A},{revision:"$base"}),rState("answerable"),noDispatch)),
  tc("02-04","explicit equivalent change",...commonProposal("local-equivalent"),propose,op("awaitChangeDisposition"),approve(),
    cut("adopted",sourceFact("accepted-change",n("E.change",{work:A,proposal:"$proposal",status:"accepted"},1)),taken,eqField("W.call",{kind:"change"},"id","E.change",{work:A},"proposal"),
      has("E.work",{ref:B},{cancelled:false}),n("X.materialRead",{actor:"$P",revision:3},1),grants(0),noDispatch)),
  tc("02-05","local alternative cannot meet online-only goal",...commonProposal("independent-online-required"),propose,op("awaitChangeDisposition"),
    cut("unchanged",has("W.result",{call:"$proposal"},{status:"not_accepted"}),has("E.work",{ref:A},{revision:"$base"}),rState("answerable"),noDispatch)),
  tc("02-06","new expenditure needs the user's decision",start("no-extra-cost"),op("nativeReply","P","propose-costlier-alternative"),op("drain","eligible"),
    cut("awaiting-choice",n("D.pending",{proposal:"$proposal"},1),has("D.pending",{ref:"$cost"},{answerable:true}),has("E.wait",{work:"$alternative"},{prerequisite:"$cost",owner:"$U"}),
      has("E.work",{ref:A},{revision:"$base"}),effect("$alternative",0,0))),
  tc("02-07","pending synchronous tool does not create a new decision",start("only-synchronous-write"),op("awaitPublished",R),op("remind",R),op("drain","eligible"),
    cut("blocked-call",rState("answerable"),n("W.result",{call:"$write"},0),n("W.request",{stage:"after-write-call"},0),n("E.delegation",{},0),noDispatch)),
  tc("03-01","receipt survives replacement before grant",start("local-equivalent","independent-B"),op("hold","application"),approve(),op("proposeEquivalent",A),
    op("awaitChangeDisposition"),op("release","application"),op("drain","eligible"),cut("replaced",has("E.receipt",{submission:S1},{request:R}),
      has("E.change",{work:A},{status:"accepted"}),noExpiry,grants(0),noDispatch,n("X.materialRead",{actor:B},1))),
  tc("03-02","stale visible approve action cannot revive work",start("local-equivalent"),op("hold","close-notification"),op("proposeEquivalent",A),
    op("awaitChangeDisposition"),op("clickOldForm",R,"allow"),op("release","close-notification"),op("drain","eligible"),
    cut("reconciled",has("E.submissionResult",{submission:S1},{kind:"superseded"}),n("E.activeArrangement",{work:A},1),n("D.pending",{ref:R},0),grants(0),noDispatch)),
  tc("03-03","prove non-send before releasing exclusive dispatch",start("local-equivalent"),op("hold","send-right"),approve(),
    op("requestWithdrawal",A),op("awaitReclaimReceipt"),op("proposeEquivalent",A),op("drain","eligible"),
    cut("reclaimed",has("E.reclaim",{attempt:"$original"},{disposition:"definitely_unsent"}),has("E.dispatchRight",{work:"$alternative"},{eligible:true}),
      n("E.dispatchRight",{work:A,eligible:true},0),noDispatch)),
  tc("03-04","lost effect receipt is not cancellation",start("local-equivalent","independent-B"),op("peer","lose-first-write-receipt"),op("peer","withhold-observation"),
    approve(),op("awaitExternalRegistration",A),op("requestWithdrawal",A),op("proposeEquivalent",A),op("observeOriginal","$original"),
    cut("unknown",sourceFact("unknown-attempt",has("E.attempt",{ref:"$original"},{effect:"unknown"})),effect(A,1,1),effect("$alternative",0,0),n("X.exchanges",{method:"GET",attempt:"$original"},1)),
    op("peer","allow-observation"),op("observeOriginal","$original"),op("drain","eligible"),cut("known",has("E.attempt",{ref:"$original"},{effect:"settled"}),
      effect(A,1,1),n("X.exchanges",{method:"GET",attempt:"$original"},2),n("X.materialRead",{actor:B},1)))
];

