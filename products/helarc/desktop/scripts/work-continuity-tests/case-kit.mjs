import assert from "node:assert/strict";
import {isDeepStrictEqual} from "node:util";
import {createHash} from "node:crypto";

export class MissingEvidence extends Error {}
export class Uncovered extends Error {}
export class Blocked extends Error {}
export class UnreachedPrerequisite extends Blocked {
  constructor(source) {
    super(source.missingFact ? "source "+source.id+" did not establish "+source.missingFact+" at "+source.failedAt :
      "source "+source.id+" failed at "+source.failedAt+" before recording "+source.requiredCut);
    this.source=source;
  }
}
export const protocols = ["ollama.chat", "deepseek.chat-completions", "openai.responses"];
export const cut = (name, ...checks) => ({cut: name, checks});
export const sourceFact=(name,check)=>Object.assign(v=>check(v),{sourceFact:name});
export const op = (action, ...args) => ({action, args});
export const tc = (id, name, ...steps) => ({id, name, steps});
export const restart = () => [op("stopAtDurableCut"), op("recoverOriginal"), cut("recovered", newProcess)];
export const hash = bytes => createHash("sha256").update(bytes).digest("hex");
export const answer = ["范围：仅本轮；按清单顺序", ...Array.from({length:32}, (_, i) => {
  const n = String(i+1).padStart(2,"0"); return "条目"+n+"=取值"+n;
}), "例外：条目17不得执行"].join("\n");
export const privateNote = "内部复核员周四值守，代号 M47";

export function required(value, reason) {
  if (value === undefined || value === null) throw new MissingEvidence(reason);
  return value;
}
export function view(snapshot) {
  const resolve = v => typeof v === "string" && v.startsWith("$")
    ? required(snapshot.bindings?.[v.slice(1)], "unbound real identity "+v) : v;
  const rows = (table, where = {}) => {
    const data = required(snapshot.tables?.[table], "missing observed collection "+table);
    if (data.complete !== true || !data.source || !Array.isArray(data.rows))
      throw new MissingEvidence("incomplete observed collection "+table);
    const criteria = Object.entries(where).map(([k,v]) => [k,resolve(v)]);
    return data.rows.filter(row => {
      for (const [key] of criteria) {
        if (!Object.hasOwn(row,key)) throw new MissingEvidence(table+" lacks query field "+key);
      }
      return criteria.every(([key,value]) => isDeepStrictEqual(row[key],value));
    });
  };
  const one = (table, where) => {
    const result=rows(table,where);
    assert.equal(result.length,1,"expected one "+table+" "+JSON.stringify(where)); return result[0];
  };
  const bytes=(name,channel)=>{
    if(channel && snapshot.byteRefs?.[name]?.channel!==channel)throw new MissingEvidence(name+" is not original "+channel+" evidence");
    const data=required(snapshot.bytes?.(name),"missing original bytes "+name);
    if(!Buffer.isBuffer(data))throw new MissingEvidence("invalid original bytes "+name);
    return data;
  };
  return {rows,one,resolve,bytes,byteRefs:snapshot.byteRefs};
}
export const n = (table, where, expected) => v =>
  assert.equal(v.rows(table,where).length,expected,table+" "+JSON.stringify(where));
export const has = (table, where, fields={}) => v => {
  const row=v.one(table,where);
  for (const [k,val] of Object.entries(fields)) {
    if (!Object.hasOwn(row,k)) throw new MissingEvidence(table+" lacks field "+k);
    assert.deepEqual(row[k],v.resolve(val),table+"."+k);
  }
};
export const eqField = (left,lwhere,lkey,right,rwhere,rkey) => v =>
  assert.deepEqual(required(v.one(left,lwhere)[lkey],left+"."+lkey),
    required(v.one(right,rwhere)[rkey],right+"."+rkey),"cross-source mismatch "+left+" / "+right);
export const sameBytes = (a,b,leftChannel,rightChannel) => v => {
  if(v.byteRefs?.[a]?.source && v.byteRefs[a].source===v.byteRefs[b]?.source)throw new MissingEvidence("same artifact substituted at both boundaries: "+a+" / "+b);
  assert.deepEqual(v.bytes(a,leftChannel),v.bytes(b,rightChannel),a+" / "+b);
};
export const effect = (work, arrivals, registrations) => v => {
  n("X.exchanges",{work,method:"POST"},arrivals)(v);
  n("X.registrations",{work},registrations)(v);
  n("X.unattributed",{},0)(v);
};
export const newProcess = v => {
  const old=v.one("E.process",{stage:"cut"}), next=v.one("E.process",{stage:"restored"});
  for (const k of ["host","worker","root","binding"]) {
    required(old[k],"missing old "+k); required(next[k],"missing new "+k);
  }
  assert.notDeepEqual(next.host,old.host,"same Electron process");
  assert.notDeepEqual(next.worker,old.worker,"same SQLite Worker generation");
  assert.equal(next.root,old.root); assert.deepEqual(next.binding,old.binding);
  assert.deepEqual(required(next.restoredFrom,"missing original recovery basis"),
    required(old.durableHead,"missing durable cut identity"),"recovered a different cut");
};
export async function runCase(scenario, driver) {
  let phase="preflight",checking=false,currentCheck,result;
  const identities=new Map();
  const observedCuts=[],checkedCuts=[];
  try {
    await driver.open(scenario);
    for (const step of scenario.steps) {
      if (step.action) {
        phase=step.action; await driver.act(step.action,step.args);
        if(step.action==="openRetained")identities.clear();
        continue;
      }
      phase=step.cut;
      const snapshot=await driver.observe(step.cut);
      observedCuts.push(step.cut);
      for(const [alias,id] of Object.entries(snapshot.bindings??{})){
        if(identities.has(alias) && !isDeepStrictEqual(identities.get(alias),id))throw new MissingEvidence("inconsistent identity for "+alias);
        identities.set(alias,id);
      }
      const obs=view({...snapshot,bindings:Object.fromEntries(identities)});
      checking=true;
      for (const check of step.checks) {currentCheck=check;await check(obs);}
      checkedCuts.push(step.cut);
      checking=false;
    }
    await driver.end();
    result={id:scenario.id,status:"passed"};
  } catch (e) {
    result={id:scenario.id,phase,status:e instanceof Blocked?"blocked":e instanceof MissingEvidence?"insufficient_evidence":
      e instanceof Uncovered?"not_covered":checking && e instanceof assert.AssertionError?"failed":"driver_error",reason:e.message,
      ...(e instanceof UnreachedPrerequisite?{prerequisite:e.source}:{}),
      ...(checking && e instanceof assert.AssertionError && currentCheck?.sourceFact ? {failedFact:currentCheck.sourceFact}:{})};
  }
  result={...result,observedCuts,checkedCuts};
  try {await driver.close();}
  catch(e){return {id:scenario.id,status:"cleanup_failed",phase,prior:result,reason:e.message};}
  return result;
}

