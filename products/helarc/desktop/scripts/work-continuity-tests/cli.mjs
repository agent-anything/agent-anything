import assert from "node:assert/strict";
import {readFile} from "node:fs/promises";
import {spawn} from "node:child_process";
import {resolve} from "node:path";
import {fileURLToPath,pathToFileURL} from "node:url";
import {audit,byId,cases,readiness} from "./catalog.mjs";
import {runCase} from "./case-kit.mjs";
import {openBundle} from "./evidence.mjs";
import {recordCase} from "./record.mjs";
import {bindOwners} from "./owner-rig.mjs";

const [cmd="list",id,arg,base,auth,...tail]=process.argv.slice(2);
assert(!tail.length,"unexpected arguments");
if(cmd==="bindings"){
  assert(id&&!arg,"bindings <rig.mjs>");
  const {inspectControlledBindings}=await import("./campaign.mjs");
  const report=await inspectControlledBindings(await import(pathToFileURL(resolve(id)).href));
  console.log(JSON.stringify(report,null,2));if(report.gaps.length)process.exitCode=1;
}else if(cmd==="schedule"){
  assert(!id,"schedule takes no arguments");
  const {schedule}=await import("./campaign.mjs");console.log(JSON.stringify(schedule(),null,2));
}else if(cmd==="baseline"||cmd==="acceptance"){
  assert(id&&arg&&(cmd==="acceptance"?base:!auth),"baseline <rig> <output> [grants.json] | acceptance <rig> <output> <baseline-dir> [grants.json]");
  const grantsPath=cmd==="baseline"?base:auth;
  const {runCampaign}=await import("./campaign.mjs");
  const summary=await runCampaign({stage:cmd,modulePath:id,base:arg,baseline:cmd==="acceptance"?base:undefined,
    grants:grantsPath?JSON.parse(await readFile(grantsPath,"utf8")):{}});
  console.log(JSON.stringify(summary,null,2));
  if(cmd==="baseline" ? !summary.controlledBaseline.ready : summary.counts.passed!==summary.total)process.exitCode=1;
}else if(cmd==="list"||cmd==="readiness"){
  console.log(audit());for(const s of cases)console.log(s.id,cmd==="list"?s.name:JSON.stringify(readiness(s.id)));
}else{
  const scenario=byId.get(id);assert(scenario,"choose an exact case instance using list");
  if(cmd==="steps"){console.log(scenario.steps.map((s,i)=>JSON.stringify([i+1,s.action??"observe",s.action?s.args:s.cut])).join("\n"));}
  else if(cmd==="import-paired"){
    assert(id.startsWith("07-03/")&&arg&&base&&!auth,"import-paired <07-03/protocol> <retained-site> <output-dir>");
    const {importPairedSite}=await import("./paired-site.mjs");
    const result=await importPairedSite(id.split("/")[1],resolve(arg),resolve(base));
    console.log(JSON.stringify(result,null,2));if(result.status!=="passed")process.exitCode=1;
  }else if(cmd==="investigate"){
    assert(id==="10-02"&&arg&&base&&auth,"investigate 10-02 <output-dir> <04-03-site> <02-04-site>");
    const {requireReachedSource}=await import("./campaign.mjs"),{createRig}=await import("./controlled-product.mjs");
    const earlier=new Map();for(const [key,path] of [["04-03",base],["02-04",auth]]){
      const site=resolve(path),result=await runCase(byId.get(key),await openBundle(site));
      assert(["passed","failed"].includes(result.status),"Invalid original baseline for "+key);
      earlier.set(key,{...result,site});
    }
    const rig=await createRig(id,{stage:"record",earlier}),driver=await recordCase(scenario,rig,resolve(arg),undefined,
      (key,cut,fact)=>requireReachedSource(earlier,key,cut,fact));
    const result=await runCase(scenario,driver);console.log(JSON.stringify({...result,directory:driver.dir},null,2));
    if(result.status!=="passed")process.exitCode=1;
  }else if(cmd==="replay"||cmd==="record"){
    assert(arg && (cmd==="record"?base:!base),"replay <id> <bundle> | record <id> <local-rig.mjs> <output-dir> [authorization.json]");
    assert(cmd!=="record" || !id.startsWith("12-") || auth,"live recording requires separate case-scoped authorization");
    const module=cmd==="record"?await import(pathToFileURL(resolve(arg))):null;
    const context={stage:"record",directory:base,earlier:new Map()};
    const rig=module?.createOwners?bindOwners(await module.createOwners(id,context)):await module?.createRig?.(id,context);
    assert(cmd!=="record" || rig,"record requires test owner bindings (createOwners) or a specialized driver (createRig)");
    const driver=rig?await recordCase(scenario,rig,resolve(base),auth?JSON.parse(await readFile(auth,"utf8")):undefined):await openBundle(resolve(arg));
    const result=await runCase(scenario,driver);
    console.log(JSON.stringify({...result,directory:driver.dir??arg},null,2));
    if(result.status!=="passed")process.exitCode=1;
  }else if(cmd==="formal"){
    let script,args;
    if(id.startsWith("07-03/")&&!arg){script="reverse-question-order.mjs";args=[id.split("/")[1]];}
    else if(id==="04-08"&&arg&&!base){script="question-continuity.mjs";args=["restore",arg];}
    else throw Error("No standalone formal driver for this instance; use record with a bound rig or replay a retained site. No case was run.");
    const child=spawn(process.execPath,[fileURLToPath(new URL("../"+script,import.meta.url)),...args],{stdio:"inherit",windowsHide:true});
    process.exitCode=await new Promise((ok,fail)=>{child.once("error",fail);child.once("close",code=>ok(code??1));});
  }else throw Error("Use list, steps, record, replay, import-paired or formal");
}

