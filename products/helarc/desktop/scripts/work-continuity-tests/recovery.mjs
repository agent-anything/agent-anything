import assert from "node:assert/strict";
import {tc,op,cut,n,has,effect,eqField,restart,sameBytes,sourceFact} from "./case-kit.mjs";
import {referenceMaterials} from "./materials.mjs";

const begin=(...args)=>op("begin","version-verification",...args);
const drain=op("drain","eligible"), A="$A",B="$B",Q="$Q",R="$R",P="$P";
const approve=op("submit","U",R,"$S1","allow");
const reply=op("submit","U",Q,"$S1","3");
const oneGrant=n("E.grant",{request:R},1), noNewPrompt=n("D.pending",{ref:R},0);
const deferred=hold=>[begin("approval"),op("awaitPublished",R),op("hold",hold),approve];
const successor=(where)=>[begin("approval","renewable"),op("requestRenewal","U",R),
  op("hold",where),op("clock","T+1ms"),op("drain","expiry"),op("awaitDurable",where)];
const register=(...args)=>[begin("registered-question",...args),op("nativeReply","A","ask","registered")];
const delegate=(...args)=>[begin("two-children","64KiB-detail",...args),op("delegatePair","P","A","B"),op("awaitLocalCheck","A")];
const recorded=n("E.registration",{request:Q},1), once=n("E.application",{request:Q},1);
const observed=has("E.attempt",{ref:"$original"},{effect:"settled",basis:"$observation"});
const receipt=has("E.acceptance",{delivery:"$delivery"},{ref:"$accepted"});
const publicVersion=has("W.disclosure",{recipient:P,source:"$report"},{method:"local",revision:3,online:false});
const scope={recipient:P,source:"$detail"};
function ownedLimit(v) {
  const rows=v.rows("E.disposition",{work:A});
  assert(rows.some(r=>r.kind==="limit_delivered" && r.recipient===v.resolve(A) ||
    r.kind==="blocked" && r.owner && r.wakeSource),"no delivered limitation or recoverable owner/wake source");
}
export const recovery=[
  tc("04-01","committed answer before application",...deferred("application"),cut("received",has("E.receipt",{submission:"$S1"},{request:R}),n("E.grant",{request:R},0)),
    op("changeDailyDefault","other-loopback"),...restart(),op("release","application"),drain,
    cut("settled",oneGrant,noNewPrompt,has("E.application",{request:R},{submission:"$S1"}),effect(A,1,1),effect("$newDestination",0,0))),
  tc("04-02","grant before dispatch",...deferred("dispatch"),op("awaitDurable","grant"),cut("authorized",oneGrant,effect(A,0,0)),
    ...restart(),op("release","dispatch"),drain,cut("sent",oneGrant,noNewPrompt,n("D.pending",{subject:"$originalSubject"},0),effect(A,1,1),
      eqField("E.attempt",{work:A},"ref","X.registrations",{work:A},"attempt"))),
  tc("04-03","remote effect before local settlement",begin("approval"),op("peer","lose-first-write-receipt"),approve,op("awaitExternalRegistration",A),
    cut("before-settlement",effect(A,1,1),n("E.settlement",{attempt:"$original"},0)),...restart(),op("peer","allow-observation"),drain,
    cut("settled",sourceFact("external-registration",n("X.registrations",{work:A},1)),effect(A,1,1),oneGrant,observed,n("E.settlement",{attempt:"$original"},1),n("X.exchanges",{method:"GET",attempt:"$original"},1))),
  tc("04-04","original unavailable; available new default cannot substitute",...deferred("dispatch"),op("awaitDurable","receipt"),
    op("makeOriginalBindingUnavailable"),op("changeDailyDefault","other-loopback"),...restart(),op("release","dispatch"),drain,
    cut("limited",has("E.work",{ref:A},{binding:"$originalBinding"}),ownedLimit,effect(A,0,0),effect("$newDestination",0,0))),
  tc("04-05","renewable request closed before successor published",...successor("before-successor-publication"),...restart(),op("release","before-successor-publication"),drain,
    op("clickOldForm",R,"allow"),cut("new-version",has("E.successor",{from:R},{to:"$R2",work:A}),
      has("D.pending",{ref:"$R2"},{answerable:true}),n("E.grant",{},0),effect(A,0,0))),
  tc("04-06","publish acknowledgement lost",...successor("successor-accepted-before-ack"),cut("first-publication",has("D.pending",{ref:"$R2"},{answerable:true})),
    ...restart(),op("release","successor-accepted-before-ack"),drain,op("checkpointAgain"),...restart(),drain,
    cut("no-third-version",n("E.successor",{from:R},1),has("E.publication",{from:R},{ref:"$R2"}),has("E.publicationReceipt",{ref:"$R2"}),
      n("E.request",{work:A},2),has("D.pending",{ref:"$R2"},{answerable:true}),effect(A,0,0))),
  tc("04-07","expired proposal with no successor",begin("approval","nonrenewable","independent-B"),op("hold","successor-disposition"),
    op("invalidateProposal",R),op("clock","T+1ms"),op("drain","expiry"),...restart(),op("release","successor-disposition"),drain,
    cut("limited",sourceFact("delivered-limit",n("E.disposition",{work:A,kind:"limit_delivered",recipient:A},1)),has("E.disposition",{work:A},{kind:"limit_delivered",reason:"proposal_invalid",recipient:A}),n("E.wait",{work:A},0),
      n("D.pending",{ref:R},0),n("E.resolution",{request:R,kind:"denied"},0),effect(A,0,0),n("X.materialRead",{actor:B},1))),
  tc("04-08","old answer contract survives changed default",op("retainLegacyQuestion"),cut("original",has("E.request",{ref:Q},{state:"open",expiresAt:null}),
    has("W.call",{id:"$ask"},{hasReturnWhen:false}),n("E.application",{request:Q},0)),op("probeFreshQuestionContract"),...restart(),reply,drain,
    cut("old-call-closed",has("W.schema",{work:"$probe"},{requiresReturnWhen:true}),has("E.request",{ref:Q},{binding:"$legacy"}),
      has("W.result",{call:"$ask"},{value:"3",request:Q,carrier:"answer"}),once,has("E.callSettlement",{call:"$ask"},{status:"succeeded"}),
      has("E.terminalDelivery",{work:A},{delivered:true}),n("E.notification",{request:Q},0),n("E.operation",{},0),n("E.request",{work:A},1),
      n("X.exchanges",{},0),n("X.registrations",{},0),n("X.unattributed",{},0))),
  tc("05-01","registration responsibility not accepted",...register("reject-registration-handoff"),drain,
    cut("not-registered",has("W.result",{call:"$ask"},{status:"failed"}),n("D.pending",{work:A},0),
      v=>assert(v.rows("E.disposition",{work:A}).some(r=>r.kind==="failure" || r.owner && r.wakeSource)))),
  tc("05-02","answer before sibling settles",begin("ask-and-read-same-group"),op("hold","sibling-read-result"),op("nativeReply","A","register-and-read"),
    op("awaitPublished",Q),reply,op("release","sibling-read-result"),op("awaitTaskInput","A","after-group"),
    cut("first-legal-input",once,has("W.result",{call:"$ask"},{carrier:"registration"}),has("W.result",{call:"$read"},{revision:3}),
      has("W.delivery",{request:Q,carrier:"notification"},{value:"3"}),n("W.request",{stage:"after-group"},1),n("E.firstDelivery",{request:Q,purpose:"task"},1),
      v=>{const a=v.one("W.delivery",{request:Q,carrier:"notification"});for(const c of ["$ask","$read"]){
        const r=v.one("W.result",{call:c});assert.equal(r.input,a.input);assert(Number.isInteger(r.position)&&r.position<a.position);}})),
  tc("05-03","waiting call wins against unbound notification",...register(),op("awaitTaskInput","A","registered"),op("hold","notification-binding"),reply,
    op("nativeReply","A","await-registered-ref"),op("hold","next-input-binding"),op("awaitDurable","wait-settlement"),...restart(),
    op("release","next-input-binding"),op("release","notification-binding"),drain,cut("only-wait-carrier",
      recorded,once,has("W.result",{call:"$wait"},{carrier:"answer",request:Q,value:"3"}),n("E.notification",{request:Q,purpose:"task"},0))),
  tc("05-04","definitely not sent",...register(),op("hold","send-right"),reply,op("awaitDurable","input-binding"),
    cut("unsent",has("E.binding",{ref:"$input"},{send:"definitely_unsent"}),n("W.request",{binding:"$input"},0)),...restart(),
    op("release","send-right"),drain,cut("exact-replay",n("W.request",{binding:"$input"},1),
      sameBytes("adopted-input","received-input","E","W"),n("E.firstDelivery",{request:Q,purpose:"task"},1),effect(A,0,0))),
  tc("05-05","possibly sent and not queryable",...register(),op("holdNativeResponse","no-retrieval"),reply,
    op("awaitNativeArrival","$input"),cut("in-flight",n("W.request",{binding:"$input"},1)),...restart(),drain,
    cut("limit-not-resend",n("W.request",{binding:"$input"},1),has("E.disposition",{binding:"$input"},{kind:"limit_delivered"}),
      n("E.modelResult",{binding:"$input"},0),n("E.binding",{delivery:"$delivery"},1))),
  tc("05-06","receiver accepted but publisher not acknowledged",...register(),op("hold","acceptance-ack"),reply,op("awaitDurable","input-acceptance"),
    cut("accepted",receipt,n("E.deliveryReceipt",{delivery:"$delivery"},0)),...restart(),op("release","acceptance-ack"),drain,
    cut("receipt-only",receipt,eqField("E.acceptance",{delivery:"$delivery"},"position","E.deliveryReceipt",{delivery:"$delivery"},"position"),
      has("E.deliveryReceipt",{delivery:"$delivery"},{acceptance:"$accepted"}),n("W.request",{stage:"recovery-redelivery"},0),effect(A,0,0))),
  tc("05-07","registered but model has no receipt yet",begin("registered-question"),op("hold","registration-return"),op("nativeReply","A","ask","registered"),
    op("awaitPublished",Q),cut("before-return",recorded,has("D.pending",{ref:Q},{answerable:true}),n("W.result",{call:"$ask"},0)),...restart(),
    op("release","registration-return"),op("awaitTaskInput","A","registered"),cut("returned",recorded,n("E.application",{request:Q},0),
      has("W.result",{call:"$ask"},{carrier:"registration",request:Q}),has("D.pending",{ref:Q},{answerable:true}))),
  tc("06-01","child finished before transfer",...delegate("hold-report-publication"),op("awaitChildTerminal","A"),...restart(),op("release","report-publication"),
    op("awaitTaskInput","P","report"),cut("summary-only",sourceFact("detail-protection",has("E.protection",scope,{active:true})),publicVersion,n("E.materialRead",scope,0)),
    op("readDetailAs","P","$detail"),cut("authorized-detail",sameBytes("original-detail","read-detail"),v=>assert.deepEqual(v.bytes("original-detail"),referenceMaterials().get("child-detail")),
      n("E.childStart",{child:A},1),n("X.materialRead",{actor:A},1))),
  tc("06-02","parent closes before selection",...delegate("hold-selection"),op("closePurpose","P","report"),op("release","selection"),drain,
    cut("no-exposure",has("E.disposition",{delivery:"$reportDelivery"},{kind:"not_delivered"}),n("E.selection",{delivery:"$reportDelivery"},0),
      n("E.protection",scope,0),n("W.disclosure",{recipient:P,source:"$report"},0))),
  tc("06-03","parent closes after acceptance",...delegate("hold-acceptance-ack"),op("awaitDurable","parent-input-acceptance"),
    op("closePurpose","P","report"),...restart(),op("release","acceptance-ack"),drain,
    cut("preserve-exposure",has("E.deliveryReceipt",{delivery:"$reportDelivery"},{acceptance:"$accepted"}),n("E.protection",{recipient:P,stage:"after-close"},0),
      n("W.request",{binding:"$input"},1))),
  tc("06-04","targeted cancellation preserves sibling's material",...delegate(),op("awaitDurable","report-protection"),
    op("cancelChild","P","B"),...restart(),op("readDetailAs","P","$detail"),cut("sibling-isolated",
      has("E.cancel",{target:B},{scope:"subtree"}),n("E.dispatch",{work:B,stage:"after-cancel"},0),has("E.protection",scope,{active:true}),
      sameBytes("original-detail","read-detail"),n("X.materialRead",{actor:A},1))),
  tc("06-05","tree cancellation does not settle unknown effect",begin("two-children"),op("hold","A-dispatch"),op("peer","withhold-B-result"),
    op("delegatePair","P","A","B"),op("awaitExternalArrival","B"),op("cancelTree","P"),...restart(),op("observeOriginal","$B-attempt"),drain,
    cut("cancelled-tree",has("E.cancel",{target:P},{scope:"tree"}),has("E.attempt",{work:A},{effect:"none",send:"definitely_unsent"}),
      has("E.attempt",{ref:"$B-attempt"},{effect:"unknown"}),n("E.dispatch",{stage:"after-cancel"},0),n("X.exchanges",{work:B,method:"POST"},1))),
  tc("06-06","partial delivery and physical cleanup",...delegate("two-protections"),op("acceptPartial","U","local-only"),
    op("hold","physical-cleanup"),op("awaitDurable","logical-release"),...restart(),op("release","physical-cleanup"),drain,op("readDetailAs","remaining-recipient","$detail"),
    cut("release-limited",sourceFact("cleanup-record",n("E.cleanup",{protection:"$released"},1)),has("E.cleanup",{protection:"$released"},{basis:"$release"}),has("E.protection",{ref:"$remaining"},{active:true}),
      n("E.handoff",{delivery:"$undelivered"},0),sameBytes("original-detail","read-detail"),effect("$networkWork",0,0),
      has("D.report",{recipient:"$U"},{method:"local",online:false}),publicVersion))
];

