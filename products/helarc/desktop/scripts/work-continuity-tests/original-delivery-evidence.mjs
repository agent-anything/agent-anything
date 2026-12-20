import assert from "node:assert/strict";
import {createHash} from "node:crypto";
import {isDeepStrictEqual as same} from "node:util";
import {MissingEvidence} from "./case-kit.mjs";
import {mappedItem,receivedBound} from "./native-answer-observer.mjs";

export async function originalOwner(s,runId,operation,input){
  const r=await s.host.command("original-owner",{runId,operation,input});
  if(!r.head||!r.observedFrom||r.operation!==operation||r.runId!==runId||!Object.hasOwn(r,"evidence"))
    throw new MissingEvidence("Original owner did not answer for the requested scope: "+operation);
  return r;
}
export function submissionDigest(text){return "sha256:"+createHash("sha256").update(text).digest("hex");}
// Do not use the publisher's candidate or an execution receipt as the observed bytes.
export function matchPublishedText(publication,observedParts){
  assert(publication && Array.isArray(publication.parts));
  const grants=publication.parts.filter(p=>p.kind==="text");
  assert.equal(grants.length,observedParts.length);
  for(const [i,part] of observedParts.entries()){
    assert.equal(typeof part.text,"string");assert.equal(part.recipient,publication.audience.parent);
    assert.equal(part.purpose,publication.audience.purpose);
    assert.equal(submissionDigest(part.text),grants[i].digest);assert(grants[i].grant?.revision&&grants[i].source?.revision);
  }
  assert.equal(observedParts.length?submissionDigest(observedParts.map(p=>p.text).join("\n")):null,publication.narrativeDigest);
}
export function firstUseInput(state,submission,slot,boundInputs){
  assert(state?.firstUse,"No original first-use receipt");
  const {terms,firstUse:r}=state;
  assert(same(r.request,submission.request)&&same(r.request,terms.request));assert.equal(r.submissionId,submission.submissionId);
  assert.equal(r.submissionDigest,submission.contentDigest);assert.equal(r.purpose,"task");
  const bound=receivedBound(boundInputs,slot);assert.equal(bound.run,terms.recipientRunId);
  assert.equal(bound.content.id,r.input.id);assert.equal(bound.content.digest,r.input.revision);
  const {item}=mappedItem(slot.body,r.position);
  return {bound,item,receipt:r};
}
export function indexedReadEvidence(work,authorized){
  if(!work||!Array.isArray(work.lookups)||!Number.isSafeInteger(work.loadedBodyBytes)||!Number.isSafeInteger(work.returnedBodyBytes))
    throw new MissingEvidence("Scoped investigation did not report its logical access path");
  const keys=new Set(authorized);
  return {lookups:work.lookups,foreign:work.lookups.filter(v=>!keys.has(v.key)),
    rows:work.lookups.reduce((n,l)=>n+l.returnedRows,0),loadedBodyBytes:work.loadedBodyBytes,returnedBodyBytes:work.returnedBodyBytes};
}
