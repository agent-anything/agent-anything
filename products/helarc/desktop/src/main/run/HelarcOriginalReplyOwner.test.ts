import {expect,it,vi} from "vitest";
import {submitHelarcActiveReply} from "./HelarcOriginalReplyOwner.js";

const input={submissionId:"answer",payload:{answer:"private"},request:{id:"q",requestVersion:1,
  protocol:{owner:"owner",kind:"question",revision:"2"},subject:{owner:"owner",kind:"request",id:"item",revision:"1"}}};
const origin={actorId:"profile",threadId:"thread",ownerRunId:"child"};
const denied={status:"rejected",code:"interaction_not_pending",receipt:null} as const;
function host(){
  return {sessionId:"thread",getProjection:vi.fn(()=>{throw new Error("No projection needed");}),
    submitInteraction:vi.fn(async()=>denied)};
}
it("does not turn access to an old anonymous Run into an authenticated reply entitlement",async()=>{
  const h=host(),access={actorId:"profile",permits:vi.fn(()=>true)};
  expect(await submitHelarcActiveReply(h,undefined,access,input)).toEqual(denied);
  expect(await submitHelarcActiveReply(h,undefined,undefined,{...input,origin})).toEqual(denied);
  expect(await submitHelarcActiveReply(h,"profile",undefined,input)).toEqual(denied);
  expect(await submitHelarcActiveReply(h,"original-profile",access,input)).toEqual(denied);
  expect(h.submitInteraction).not.toHaveBeenCalled();expect(access.permits).not.toHaveBeenCalled();
  await submitHelarcActiveReply(h,undefined,undefined,input);
  expect(h.submitInteraction).toHaveBeenCalledTimes(1);expect(h.submitInteraction).toHaveBeenCalledWith(input);
});
it("sends a scoped submission only after checking the original item's current entitlement",async()=>{
  const h=host(),access={actorId:"profile",permits:vi.fn().mockResolvedValueOnce(false).mockResolvedValueOnce(true)};
  await submitHelarcActiveReply(h,"profile",access,{...input,origin:{...origin,threadId:"other"}});
  expect(access.permits).not.toHaveBeenCalled();
  await submitHelarcActiveReply(h,"profile",access,{...input,origin});
  expect(h.submitInteraction).not.toHaveBeenCalled();
  await submitHelarcActiveReply(h,"profile",access,{...input,origin});
  expect(access.permits).toHaveBeenLastCalledWith({actorId:"profile",threadId:"thread"},
    {runId:"child",request:input.request,submissionId:"answer"},"submit");
  expect(h.submitInteraction).toHaveBeenCalledTimes(1);expect(h.submitInteraction).toHaveBeenCalledWith({...input,origin});
});
