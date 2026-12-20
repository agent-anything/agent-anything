import assert from "node:assert/strict";
import {decisions} from "./decisions.mjs";
import {recovery} from "./recovery.mjs";
import {modelInput} from "./model-input.mjs";
import {surfaces} from "./surfaces.mjs";
import {protocols} from "./case-kit.mjs";

export const cases=[...decisions,...recovery,...modelInput,...surfaces];
export const byId=new Map(cases.map(c=>[c.id,c]));
export const family=id=>id.split("/")[0];
export function readiness(id){
  const f=family(id);
  const groups=[
    ["01","trusted receipt, controlled clock, interpretation and permission dispatch gates"],
    ["02","actual delegated progress, work dependencies and explicit change proposals"],
    ["03","exclusive dispatch, withdrawal and original attempt observation"],
    ["04","durable work/receipt checkpoints and fresh Electron/SQLite Worker recovery"],
    ["05","per-purpose input binding and publisher/receiver acknowledgement gates"],
    ["06","formal delegation, scoped cancellation and material protection"],
    ["07","native tool/control contract and controlled protocol peer"],
    ["08","real representation selection, material versions and recipient grants"],
    ["09","actual Electron windows, keyboard focus and submission ingress"],
    ["10","read-only retained sources, original identities and permitted Inspector navigation"],
    ["11","ingress coverage, projection cursors, access control and bounded logical reads"],
    ["12","separately authorized real-model rig, enforced admission budget and semantic review"],
  ];
  return {formalDriver:f==="04-08"?"retained legacy question":f==="07-03"?"paired questions":"requires formal rig",
    required:groups.find(([g])=>id.startsWith(g+"-"))[1]};
}
const counts=[8,7,4,8,7,6,6,8,5,3,6,3];
const pad=n=>String(n).padStart(2,"0");
const expected=counts.flatMap((n,g)=>Array.from({length:n},(_,i)=>pad(g+1)+"-"+pad(i+1)));
export function audit() {
  assert.deepEqual([...new Set(cases.map(c=>family(c.id)))].sort(),expected);
  assert.equal(byId.size,cases.length,"duplicate test instance");
  for(const c of cases){
    assert(c.steps.length>=2 && c.steps.at(-1).cut);
    for(const s of c.steps)assert(s.action ? Array.isArray(s.args) : s.cut && s.checks.length && s.checks.every(f=>typeof f==="function"),c.id);
  }
  for(let i=1;i<=6;i++)assert.deepEqual(cases.filter(c=>family(c.id)==="07-"+pad(i)).map(c=>c.id.split("/")[1]).sort(),[...protocols].sort());
  for(const [id,variants] of [["01-03",["at","after"]],["08-08",["reference","verbatim"]],["02-01",["independent","dependent"]]]){
    assert.deepEqual(cases.filter(c=>family(c.id)===id).map(c=>c.id.split("/")[1]).sort(),variants.sort());
  }
  return {specifications:expected.length,instances:cases.length};
}
audit();

