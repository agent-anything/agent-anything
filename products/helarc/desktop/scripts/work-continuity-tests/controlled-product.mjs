import {Blocked} from "./case-kit.mjs";
import {byId} from "./catalog.mjs";
import {selectOwnerComposition} from "./owner-compositions.mjs";

export async function createRig(id,context){
  const spec=byId.get(id);
  if(!spec)throw new Blocked("Unknown work-continuity case: "+id);
  const selected=await selectOwnerComposition(spec,context);
  if(selected)return selected;
  return (await import("./established-flows.mjs")).createRig(id,context);
}
