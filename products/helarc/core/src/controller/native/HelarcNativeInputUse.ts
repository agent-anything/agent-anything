import {modelInputValueDigest as digest,type ModelInputSourceRef} from "@agent-anything/model-interaction/input";
import {OPENAI_RESPONSES} from "@agent-anything/model-interaction/protocol";
import type {HelarcRetainedNativeInput} from "./HelarcRetainedNativeInput.js";
import {validateHelarcNativeWorkingSources} from "./HelarcNativeWorkingSources.js";

export interface NativeInputPortion {
  readonly group:string;
  readonly workingGroup:string|null;
  readonly address:{readonly kind:"wire"|"predecessor";readonly start:number;readonly count:number};
  readonly sources:readonly {readonly source:ModelInputSourceRef;readonly position:string}[];
  readonly deliveries:readonly string[];
}
export interface HelarcNativeInputUse {
  readonly rule:"input_portions_v2";
  readonly wireDigest:string;
  readonly manifestDigest:string;
  readonly portions:readonly NativeInputPortion[];
}

/** Intersect the manifest and working-source partitions. Neither partition is an authorization. */
export function freezeNativeInputUse(native:HelarcRetainedNativeInput):HelarcRetainedNativeInput {
  const {manifest,workingSources:working,predecessor,prefixGroups}=native;
  if(!working)throw new TypeError("native_input_use_source_inventory_missing");
  const items=manifest.groups.flatMap(g=>g.items);
  const system=manifest.protocol.id!==OPENAI_RESPONSES.id&&items[0]?.role==="system"?1:0;
  validateHelarcNativeWorkingSources(working,items.slice(system));
  if(!Number.isSafeInteger(prefixGroups)||prefixGroups<0||prefixGroups>manifest.groups.length||prefixGroups>0&&!predecessor)
    throw new TypeError("native_input_use_predecessor_invalid");
  const prefix=manifest.groups.slice(0,prefixGroups).reduce((n,g)=>n+g.items.length,0),portions:NativeInputPortion[]=[];
  let absolute=0,index=0;
  for(const group of manifest.groups){
    const end=absolute+group.items.length;
    while(absolute<end){
      const w=absolute<system?null:working.groups[index];
      if(w===undefined)throw new TypeError("native_input_use_uncovered");
      const limit=w?system+w.occurrence.start+w.occurrence.count:system,next=Math.min(end,limit);
      if(next<=absolute)throw new TypeError("native_input_use_position_invalid");
      const inherited=absolute<prefix;
      const sources=w?w.sources:group.sources.map(id=>({source:{owner:"native-manifest",kind:"instruction_basis",id,revision:null},position:""}));
      if(!sources.length)throw new TypeError("native_input_use_uncovered");
      portions.push({group:group.id,workingGroup:w?.id??null,address:{kind:inherited?"predecessor":"wire",
        start:inherited?absolute:absolute-prefix,count:next-absolute},sources,deliveries:group.deliveries});
      absolute=next;if(w&&absolute===limit)index++;
    }
  }
  return {...native,inputUse:{rule:"input_portions_v2",wireDigest:native.wire.digest,manifestDigest:digest(manifest),portions}};
}

export function assertNativeInputUse(native:HelarcRetainedNativeInput){
  if(native.inputUse&&digest(freezeNativeInputUse(native).inputUse)!==digest(native.inputUse))
    throw new TypeError("native_frozen_input_use_changed");
}
