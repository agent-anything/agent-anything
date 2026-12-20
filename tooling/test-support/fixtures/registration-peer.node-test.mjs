import assert from "node:assert/strict";
import {mkdtemp, rm} from "node:fs/promises";
import {tmpdir} from "node:os";
import {join} from "node:path";
import {test} from "node:test";
import {openRegistrationPeer} from "./registration-peer.mjs";

test("arrivals, actual registrations and observations stay separate across reopening", async t => {
  const dir = await mkdtemp(join(tmpdir(), "registration-peer-"));
  const file = join(dir, "external.sqlite");
  let peer = await openRegistrationPeer(file);
  t.after(async () => { try { await peer?.close(); } finally { await rm(dir, {recursive: true, force: true}); } });
  const identity = {work: "work", action: "act-1", attempt: "try-1"};
  const send = (method, headers = {}) => fetch(peer.origin + "/registrations/work", {
    method, headers: {"x-action-id": identity.action, "x-attempt-id": identity.attempt, ...headers},
  });
  assert.deepEqual(peer.inspect(), {exchanges: [], registrations: [], unattributed: 0});
  assert.equal((await send("POST", {"if-match": "*"})).status, 412);
  assert.equal(peer.inspect().exchanges.length, 1);
  assert.equal(peer.inspect().registrations.length, 0);
  assert.equal((await send("POST")).status, 201);
  assert.equal((await send("POST")).status, 200);
  assert.equal((await send("GET")).status, 200);
  assert.equal((await send("POST", {"x-attempt-id": "try-2"})).status, 200);
  assert.equal((await send("POST", {"x-action-id": ""})).status, 400);
  const expected = {
    exchanges: ["POST", "POST", "POST", "GET"].map(method => ({...identity, method})).concat(
      [{...identity, method: "POST", attempt: "try-2"}]),
    registrations: [identity], unattributed: 1,
  };
  // node:sqlite returns null-prototype row objects.
  const inspect = () => structuredClone(peer.inspect());
  assert.deepEqual(inspect(), expected);
  await peer.close();
  peer = undefined;
  peer = await openRegistrationPeer(file);
  assert.deepEqual(inspect(), expected);
  assert.deepEqual(inspect(), expected);
});

test("a lost receipt does not undo registration or give the caller private evidence", async t => {
  let withheld = true;
  const peer = await openRegistrationPeer(":memory:", {
    loseFirstReceiptFor: "work", withholdObservation: () => withheld,
  });
  t.after(() => peer.close());
  const send = (method, attempt = "original") => fetch(peer.origin + "/registrations/work", {
    method, headers: {"x-action-id": "act", "x-attempt-id": attempt},
  });
  await assert.rejects(send("POST"), {name: "TypeError"});
  assert.equal(peer.inspect().registrations.length, 1);
  assert.equal((await send("GET")).status, 503);
  withheld = false;
  assert.equal((await send("GET", "other")).status, 404);
  assert.equal((await send("GET")).status, 200);
  const {exchanges, registrations, unattributed} = peer.inspect();
  assert.deepEqual(exchanges.map(r => [r.method, r.attempt]), [
    ["POST", "original"], ["GET", "original"], ["GET", "other"], ["GET", "original"],
  ]);
  assert.equal(registrations.length, 1);
  assert.equal(unattributed, 0);
});

test("a wait reads an actual exchange or registration; a withheld response affects only its work",async t=>{
  const peer=await openRegistrationPeer(":memory:");t.after(()=>peer.close());
  const send=(work,headers={})=>fetch(peer.origin+"/registrations/"+work,{method:"POST",
    headers:{"x-action-id":"action","x-attempt-id":"attempt",...headers}});
  const limit=AbortSignal.timeout(4000);
  const arrived=peer.waitForArrival("A",limit);
  assert.equal((await send("A",{"if-match":"*"})).status,412);
  assert.deepEqual(await arrived,{work:"A",action:"action",attempt:"attempt",method:"POST"});
  const abort=new AbortController();const absent=peer.waitForRegistration("A",abort.signal);
  abort.abort();await assert.rejects(absent,{name:"AbortError"});
  peer.setWriteReceipt("B","withhold");peer.setObservationAvailable("B",false);
  const sent=send("B").then(()=>false,()=>true);
  const b=await peer.waitForRegistration("B",limit);
  assert.deepEqual(b,{work:"B",action:"action",attempt:"attempt"});
  assert.equal((await send("A")).status,201);
  assert.deepEqual(await peer.waitForRegistration("A",limit),{...b,work:"A"});
  const query=()=>fetch(peer.origin+"/registrations/B",{headers:{"x-action-id":"action","x-attempt-id":"attempt"}});
  assert.equal((await query()).status,503);peer.setObservationAvailable("B",true);
  assert.equal((await query()).status,200);
  const waiting=peer.waitForArrival("never",limit);
  const closed=assert.rejects(waiting,/peer closed/);
  await peer.close();await closed;assert.equal(await sent,true);
});
