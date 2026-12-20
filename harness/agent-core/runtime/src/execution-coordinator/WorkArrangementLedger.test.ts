import {describe,expect,it,vi} from "vitest";
import {WorkArrangementLedger} from "./WorkArrangementLedger.js";
const fact=(id:string)=>({owner:"task",kind:"source",id,revision:"1"});
const work=(id:string)=>({run:{id:"child"},id,revision:"v1"});
const a=work("a"),b=work("b"),successor=work("local");
const proposal={ref:fact("proposal"),replace:[a] as const,preserve:[b],replacement:fact("local-path"),evidence:[fact("original")],constraints:[]};
const verified=()=>({basis:[fact("confirmed")] as const,successors:[successor] as const,remaining:[]});
function claim(w:typeof a){return {work:w,subject:{action:{id:w.id},revision:1},attempt:{action:{id:w.id},id:w.id+"-attempt",ordinal:1}};}
function open(){const l=new WorkArrangementLedger();for(const w of [a,b])l.entrust({work:w,condition:fact("permission")},w.id);return l;}
describe("entrusted work",()=>{
  it("recovers the original withdrawal receipt without freeing a claimed effect",()=>{
    const ledger=open(),request={ref:fact("withdraw"),work:a},original=ledger.claim(claim(a));
    const receipt=ledger.requestWithdrawal("child",request),checkpoint=ledger.checkpoint();
    const resumed=WorkArrangementLedger.restore(checkpoint,r=>r==="child");
    expect(resumed.readWithdrawal("child",request.ref)).toEqual(receipt);
    expect(resumed.requestWithdrawal("child",request)).toEqual(receipt);
    expect(resumed.checkpoint()).toEqual(checkpoint);
    expect(resumed.readClaim(claim(a))).toEqual(original);
    expect(resumed.propose("child",proposal,verified)).toMatchObject({kind:"not_accepted",reason:"original_dispatch_claimed"});
    expect(resumed.claim(claim(b)).kind).toBe("eligible");
    expect(resumed.readWithdrawal("another-owner",request.ref)).toBeNull();
    expect(()=>resumed.requestWithdrawal("another-owner",request)).toThrow("scope_invalid");
    expect(()=>resumed.requestWithdrawal("child",{...request,work:b})).toThrow("identity_conflict");
  });
  it("adopts only against the named revisions, fences the old effect and recovers the same claim",()=>{
    const l=open(),decided=l.propose("child",proposal,verified);
    expect(decided).toMatchObject({kind:"accepted",revisions:[successor]});
    const old=l.claim(claim(a));expect(old.kind).toBe("withheld");expect(l.claim(claim(b)).kind).toBe("eligible");
    const saved=l.checkpoint(),next=WorkArrangementLedger.restore(saved,r=>r==="child"),judge=vi.fn(verified);
    expect(next.propose("child",proposal,judge)).toEqual(decided);expect(judge).not.toHaveBeenCalled();
    expect(next.claim(claim(a))).toEqual(old);expect(next.checkpoint()).toEqual(saved);
    expect(()=>next.propose("child",{...proposal,constraints:[fact("different")]},judge)).toThrow("identity_conflict");
    expect(()=>next.claim({...claim(a),work:b})).toThrow("identity_conflict");
  });
  it("will not replace an occupied effect even with suitable content, nor infer suitability from evidence references",()=>{
    const l=open(),judge=vi.fn(verified);l.claim(claim(a));
    expect(l.propose("child",proposal,judge)).toMatchObject({kind:"not_accepted",reason:"original_dispatch_claimed"});
    expect(judge).not.toHaveBeenCalled();
    const second=open();expect(second.propose("child",proposal,()=>null)).toMatchObject({kind:"not_accepted",reason:"replacement_basis_unconfirmed"});
    expect(second.claim(claim(a)).kind).toBe("eligible");
    expect(()=>second.propose("parent",proposal,judge)).toThrow("scope_invalid");
  });
});
