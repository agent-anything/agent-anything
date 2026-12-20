import {createHash} from "node:crypto";
import {mkdir, mkdtemp, readFile, readdir, writeFile, appendFile} from "node:fs/promises";
import {join,resolve} from "node:path";
import {pathToFileURL} from "node:url";
import {audit, byId, cases, family} from "./catalog.mjs";
import {protocols, runCase, Blocked, UnreachedPrerequisite} from "./case-kit.mjs";
import {bindOwners, ownerOperations} from "./owner-rig.mjs";
import {inspectRecordingBinding, recordCase} from "./record.mjs";
import {openBundle} from "./evidence.mjs";
import {isDeepStrictEqual} from "node:util";

const rounds = [
  {groups:["01","02","03"],first:["01-02","01-03","01-05","01-06","02-03","02-04","03-04"]},
  {groups:["04","05","06"],first:["04-03","05-04","05-05","05-06","04-05","04-06","04-07","06-01","06-06"]},
  {groups:["07","08"],first:protocols.flatMap(p=>["07-03/"+p,"07-04/"+p]).concat(["08-06","08-07","08-08"])},
  {groups:["09","10","11"],first:["09-02","10-01","10-02","10-03","11-01","11-02","11-03"]},
  {groups:["12"],first:["12-01","12-03","12-02"]},
];

export function schedule() {
  const rows=[];
  for(const [i,round] of rounds.entries()){
    const group=cases.filter(c=>round.groups.includes(c.id.slice(0,2)));
    const first=round.first.flatMap(key=>group.filter(c=>c.id===key||family(c.id)===key));
    const ordered=[...new Set([...first,...group])];
    for(const c of ordered){
      const actions=c.steps.filter(s=>s.action),cuts=c.steps.filter(s=>s.cut);
      rows.push({id:c.id,specification:family(c.id),name:c.name,round:i+1,live:i===4,
        operations:actions.map(({action,args})=>({action,args,owners:ownerOperations(action)})),
        cuts:cuts.map(s=>({name:s.cut,assertions:s.checks.length,sourceFacts:s.checks.flatMap(c=>c.sourceFact?[c.sourceFact]:[])})),
        retained:actions.filter(s=>s.action==="openRetained").map(s=>s.args)});
    }
  }
  if(rows.length!==audit().instances||new Set(rows.map(r=>r.id)).size!==rows.length)throw Error("incomplete suite order");
  const prior=new Map();
  for(const row of rows){
    for(const [id,cut,,fact] of row.retained)if(!fact || !prior.get(id)?.some(c=>c.name===cut && c.sourceFacts.includes(fact)))
      throw Error(row.id+" requires an unscheduled original cut: "+id+"/"+cut);
    prior.set(row.id,row.cuts);
  }
  return rows;
}

// A captured but failing cut may still be valid evidence for an investigator.
// Only stop at the actual read and only when the producer demonstrably never reached it.
export function requireReachedSource(results,id,requiredCut,fact){
  const source=results.get(id);
  if(source?.status!=="failed" || !source.site || !Array.isArray(source.observedCuts))return;
  if(!source.observedCuts.includes(requiredCut))
    throw new UnreachedPrerequisite({id,requiredCut,failedAt:source.phase,site:source.site});
  if(source.phase===requiredCut && fact && source.failedFact===fact)
    throw new UnreachedPrerequisite({id,requiredCut,failedAt:source.phase,site:source.site,missingFact:fact});
}

const externalCheckFiles=[
  "../question-continuity.mjs",
  "../fixtures/work-continuity-ports.cjs",
  ...["reverse-question-wire.mjs","register-verification.mjs","launch-question-host.mjs","native-verification-environment.mjs",
    "controlled-question-response.mjs","native-application-run.cjs","work-continuity-host.cjs","native-task-boundary.cjs","material-result-fence.cjs","input-selection-fence.cjs","delegated-work-owner.cjs",
    "question-continuity-peer.mjs","question-continuity-host.cjs","rendered-approval.cjs","approval-clock.cjs","cold-work-view.cjs"].map(n=>"../fixtures/"+n),
  "../../../../../tooling/test-support/fixtures/registration-peer.mjs",
];
async function suiteIdentity(rows){
  const digest=createHash("sha256").update(JSON.stringify(rows));
  const local=(await readdir(new URL(".",import.meta.url),{withFileTypes:true})).filter(e=>e.isFile()&&e.name.endsWith(".mjs")&&!e.name.endsWith(".node-test.mjs")).map(e=>e.name);
  for(const f of [...local,...externalCheckFiles].sort()){
    const content=await readFile(new URL("./"+f,import.meta.url));
    digest.update(JSON.stringify([f,content.length])).update(content);
  }
  return digest.digest("hex");
}

// Live prerequisites are the controlled mechanisms exercised by that specific case.
const prerequisites={"12-01":["01","02","03","07","09"],"12-03":["01","02","04","07","09"],
  "12-02":["04","05","06","07","08"]};
export function liveBlock(id,grant,results){
  if(!grant || grant.case!==id || !protocols.includes(grant.protocol))return "no case-scoped authorization";
  const unmet=cases.filter(c=>prerequisites[id].includes(c.id.slice(0,2)) &&
    (!c.id.startsWith("07-")||c.id.endsWith("/"+grant.protocol)) && results.get(c.id)?.status!=="passed");
  return unmet.length?"controlled prerequisites not passed: "+unmet.map(c=>c.id).join(", "):null;
}

// Live cases may be separately withheld. Their absence is not a controlled product verdict.
export function checkBaseline(rows,results){
  if(results.length!==rows.length || rows.some((row,i)=>row.id!==results[i]?.id))
    throw Error("baseline journal does not match the complete ordered inventory");
  const prior=new Map();
  const missing=rows.filter((row,i)=>{
    const r=results[i],p=r.prerequisite,up=p&&prior.get(p.id);
    const required=row.retained?.find(([id,cut])=>id===p?.id && cut===p?.requiredCut);
    const failureIndex=up?.row.cuts.findIndex(c=>c.name===p.failedAt)??-1;
    const covered=up?.row.cuts.slice(0,failureIndex+1).map(c=>c.name);
    const verified=r.status==="blocked" && r.phase==="openRetained" && required &&
      up?.result.status==="failed" && Boolean(p.site) && p.site===up.result.site && p.failedAt===up.result.phase &&
      failureIndex>=0 && (p.missingFact ?
        (p.failedAt===p.requiredCut && p.missingFact===required[3] && p.missingFact===up.result.failedFact &&
          up.row.cuts[failureIndex].sourceFacts.includes(p.missingFact)) :
        up.row.cuts.findIndex(c=>c.name===p.requiredCut)>failureIndex) &&
      JSON.stringify(up.result.observedCuts)===JSON.stringify(covered) &&
      JSON.stringify(up.result.checkedCuts)===JSON.stringify(covered.slice(0,-1));
    prior.set(row.id,{row,result:r});
    return !row.live && !["passed","failed"].includes(r.status) && !verified;
  });
  if(missing.length)throw Error("controlled baseline lacks product verdicts: "+missing.map(r=>r.id).join(", "));
}

// Do not authorize acceptance from a hand-edited journal or a missing retained recording.
// Replay both ends read-only; no desk, execution owner, or remote peer is started here.
async function verifyBlockedSources(results){
  const ids=new Set(results.filter(r=>r.status==="blocked" && r.prerequisite).flatMap(r=>[r.prerequisite.id,r.id]));
  for(const id of ids){
    const r=results.find(entry=>entry.id===id),{site,...expected}=r;
    const actual=await runCase(byId.get(id),await openBundle(site));
    if(!isDeepStrictEqual(actual,expected))throw Error("retained prerequisite evidence no longer matches: "+id);
  }
}

async function compose(mod,id,context) {
  if(typeof mod.createOwners==="function")return bindOwners(await mod.createOwners(id,context));
  if(typeof mod.createRig==="function")return mod.createRig(id,context);
  throw new Blocked("no formal composition factory");
}

// This is a binding inventory, not a product verdict. No site or retained fixture is opened.
export async function inspectControlledBindings(mod, rows=schedule()) {
  const gaps=[];
  for(const row of rows){
    if(row.live)continue;
    try{
      const rig=await compose(mod,row.id,{stage:"binding_inventory"});
      await inspectRecordingBinding(byId.get(row.id),rig);
    }catch(error){gaps.push({case:row.id,kind:error instanceof Blocked?"unbound":"driver_error",reason:error.message});}
  }
  return {controlled:rows.filter(r=>!r.live).length,liveDeferred:rows.filter(r=>r.live).length,gaps};
}

export async function runCampaign({stage,modulePath,base,baseline,grants={}}){
  if(!["baseline","acceptance"].includes(stage)||!modulePath||!base||Boolean(baseline)!==(stage==="acceptance"))
    throw Error("choose baseline or acceptance with the original baseline directory");
  const rows=schedule(),identity=await suiteIdentity(rows);
  const rigPath=resolve(modulePath);
  const rigIdentity=createHash("sha256").update(await readFile(rigPath)).digest("hex");
  if(baseline){
    const prior=JSON.parse(await readFile(join(resolve(baseline),"plan.json"),"utf8"));
    const priorSummary=JSON.parse(await readFile(join(resolve(baseline),"summary.json"),"utf8"));
    if(prior.stage!=="baseline"||prior.suite!==identity||prior.rig!==rigIdentity||priorSummary.total!==rows.length)
      throw Error("baseline unfinished or not comparable; reconcile the changed binding or case first");
    const journal=await readFile(join(resolve(baseline),"results.jsonl"),"utf8");
    const priorResults=journal.trimEnd().split("\n").map(line=>JSON.parse(line));
    checkBaseline(rows,priorResults);await verifyBlockedSources(priorResults);
  }
  const mod=await import(pathToFileURL(rigPath).href);
  const bindings=await inspectControlledBindings(mod,rows);
  if(bindings.gaps.length)throw new Blocked("campaign not started; controlled binding gaps: "+JSON.stringify(bindings.gaps));
  await mkdir(base,{recursive:true});const dir=await mkdtemp(join(base,stage+"-"));
  const results=new Map();let stopped=null;
  await writeFile(join(dir,"plan.json"),JSON.stringify({stage,suite:identity,rig:rigIdentity,baseline:baseline??null,rows},null,2),{flag:"wx"});
  for(const row of rows){
    const c=byId.get(row.id),grant=row.live?grants[row.id]:undefined;
    const block=row.live?liveBlock(row.id,grant,results):null;
    let result;
    if(stopped)result={status:"not_run",reason:stopped};
    else if(block)result={status:"blocked",phase:"preflight",reason:block};
    else {
      try{
        const context={stage,directory:dir,earlier:new Map(results)};
        const rig=await compose(mod,row.id,context);
        if(!rig)throw new Blocked("no formal rig for this instance");
        const driver=await recordCase(c,rig,dir,grant,(id,cut,fact)=>requireReachedSource(results,id,cut,fact));
        result={...await runCase(c,driver),site:driver.dir};
      }catch(e){result={status:e instanceof Blocked?"blocked":"driver_error",phase:"setup",reason:e.message};}
      if(result.status==="cleanup_failed")stopped="previous test isolation not restored: "+row.id;
    }
    result={...result,id:row.id};results.set(row.id,result);
    await appendFile(join(dir,"results.jsonl"),JSON.stringify(result)+"\n");
  }
  const counts={};for(const r of results.values())counts[r.status]=(counts[r.status]??0)+1;
  let gate=null;
  if(stage==="baseline"){
    try{checkBaseline(rows,[...results.values()]);await verifyBlockedSources([...results.values()]);gate={ready:true};}
    catch(error){gate={ready:false,reason:error.message};}
  }
  const summary={...audit(),total:results.size,judged:(counts.passed??0)+(counts.failed??0),controlledBaseline:gate,
    blockedByPriorFailure:[...results.values()].filter(r=>r.status==="blocked" && r.prerequisite).length,counts};
  await writeFile(join(dir,"summary.json"),JSON.stringify(summary,null,2),{flag:"wx"});
  return {dir,...summary};
}
