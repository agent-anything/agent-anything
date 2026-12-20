import {describe, expect, it, vi} from "vitest";
import {createHostInteractionReplyIngress, type HostInteractionReplyOwner} from "./HostInteractionReplyIngress.js";
import {originalHostReplyReceipt} from "./HostOriginalReplyEvidence.js";

const scope = {actorId:"reviewer", threadId:"thread"};
const request = {id:"q", protocol:{owner:"owner",kind:"question",revision:"2"}, requestVersion:1,
  subject:{owner:"owner",kind:"proposal",id:"proposal",revision:"3"}};
const target = {runId:"child", request, submissionId:"mine"};
const receipt = {receiptId:"receipt", request, submissionId:"mine", status:"accepted_for_resolution" as const, recordedAt:"2026-01-01T00:00:00.000Z"};
const outcome = {status:"recorded" as const, scope, target, result:{status:"accepted_for_resolution" as const, receipt}};
const command = {kind:"interaction.submit",version:1,commandId:"command",runId:"child",payload:{request,submissionId:"mine",payload:{answer:"3"}}};

describe("scoped Host reply ingress", () => {
  it("returns only the original receipt and refuses contradictory or ambiguous retained evidence",()=>{
    const entry={request:{ref:request},submission:{origin:{...scope,ownerRunId:"child"},request,
      receivedAt:receipt.recordedAt,payload:{answer:"private"},contentDigest:"original",submissionId:"mine"},
      execution:{receipts:[receipt]}};
    expect(originalHostReplyReceipt(scope,target,[entry])).toEqual(receipt);
    expect(originalHostReplyReceipt({...scope,actorId:"other"},target,[entry])).toBeNull();
    expect(originalHostReplyReceipt(scope,{...target,request:{...request,requestVersion:2}},[entry])).toBeNull();
    expect(()=>originalHostReplyReceipt(scope,target,[entry,entry])).toThrow();
    expect(()=>originalHostReplyReceipt(scope,target,[{...entry,execution:{receipts:[]}}])).toThrow();
    expect(()=>originalHostReplyReceipt(scope,target,[{...entry,submission:{...entry.submission,
      request:{...request,requestVersion:2}}}])).toThrow();
  });
  it("lost acknowledgement is unknown; lookup uses the original scope without a second submission", async () => {
    const owner = {receive:vi.fn(async () => {throw Error("receipt lost");}), readOriginal:vi.fn(async () => outcome)};
    const ingress = createHostInteractionReplyIngress(scope, owner);
    expect(await ingress.submit(command)).toEqual({status:"unconfirmed"});
    expect(await ingress.readOriginal(target)).toEqual({status:"recorded",result:outcome.result});
    expect(owner.receive).toHaveBeenCalledTimes(1);
    expect(owner.readOriginal).toHaveBeenCalledWith(scope,target);
  });
  it.each([
    {...outcome, scope:{...scope,actorId:"another"}},
    {...outcome, scope:{...scope,threadId:"another"}},
    {...outcome, target:{...target,runId:"parent"}},
    {...outcome, result:{...outcome.result,receipt:{...receipt,submissionId:"winner"}}},
  ])("does not expose another actor, thread, Run or submission's receipt", async other => {
    const owner = {receive:vi.fn(async () => other), readOriginal:vi.fn(async () => other)};
    const ingress = createHostInteractionReplyIngress(scope,owner);
    expect(await ingress.readOriginal(target)).toEqual({status:"unconfirmed"});
    expect(owner.receive).not.toHaveBeenCalled();
  });
  it("rejects another command or client-supplied attribution before contacting the owner", async () => {
    const owner: HostInteractionReplyOwner = {receive:vi.fn(),readOriginal:vi.fn()};
    const ingress = createHostInteractionReplyIngress(scope,owner);
    expect(await ingress.submit({...command,kind:"run.cancel",payload:{reason:null}})).toEqual({status:"not_available"});
    expect(await ingress.submit({...command,payload:{...command.payload,actorId:"admin"}})).toEqual({status:"not_available"});
    expect(owner.receive).not.toHaveBeenCalled();
  });
});
