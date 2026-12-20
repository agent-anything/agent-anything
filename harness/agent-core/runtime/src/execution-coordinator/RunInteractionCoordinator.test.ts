import { describe, expect, it, vi } from "vitest";
import type { ExecutionFlowObservation } from "@agent-anything/observability/execution-flow";
import { RunInteractionCoordinator, type RunInteractionCheckpoint } from "./RunInteractionCoordinator.js";
import { RunCommitError } from "./RunCommitPort.js";
import {createFixture, openInput, submission} from "../../tests/interaction-fixture.js";

describe("RunInteractionCoordinator adverse conformance", () => {
  it("rejects foreign receipt scopes without disclosing or replacing an accepted submission",async()=>{
    const f=createFixture(),opened=await f.coordinator.open(openInput({}));
    if(opened.status!=="opened")throw new Error("Expected an open item.");
    const origin={actorId:"profile-A",threadId:"thread-1",ownerRunId:"run-1"};
    const input={...submission({request:opened.pending.request,submissionId:"same"}),origin};
    expect(await f.coordinator.submit({...input,origin:{...origin,ownerRunId:"other"}}))
      .toEqual({status:"rejected",code:"interaction_submission_invalid",receipt:null});
    expect((await f.coordinator.submit(input)).status).toBe("accepted_for_resolution");
    await opened.completion;
    for(const other of [{...origin,actorId:"profile-B"},{...origin,threadId:"thread-2"}])
      expect(await f.coordinator.submit({...input,origin:other})).toEqual({status:"rejected",code:"interaction_not_pending",receipt:null});
    const saved=f.coordinator.checkpoint(),record=saved.records[0]!;
    expect(()=>RunInteractionCoordinator.restore(f.dependencies,{...saved,records:[{...record,
      submission:{...record.submission!,origin:{...origin,ownerRunId:"other"}}}]})).toThrow();
    await f.coordinator.close();
  });
  it("binds the application and restored evidence to the exact work and request revision", async () => {
    const apply = vi.fn((input: {resolution: unknown}) => input.resolution);
    const fixture = createFixture({},apply);
    const origin = {work:{run:{id:"run-1"},id:"check",revision:"7"},condition:{owner:"user",id:"version",revision:"2"}};
    const opened = await fixture.coordinator.open(openInput({origin}));
    if(opened.status!=="opened")throw new Error("expected original interaction");
    await fixture.coordinator.submit(submission({request:opened.pending.request,submissionId:"one"}));
    await opened.completion;
    const saved=fixture.coordinator.checkpoint(),record=saved.records[0]!;
    expect(record.origin).toEqual(origin);
    expect(apply).toHaveBeenCalledWith(expect.objectContaining({application:record.application}));
    expect(RunInteractionCoordinator.restore(fixture.dependencies,saved).checkpoint()).toEqual(saved);
    const application=record.application!;
    for(const bad of [
      {...record,origin:{...origin,work:{...origin.work,run:{id:"other"}}}},
      {...record,application:{...application,resolution:{...application.resolution,resolutionRevision:"other"}}},
      {...record,application:{...application,owner:"other"}},
    ])expect(()=>RunInteractionCoordinator.restore(fixture.dependencies,{...saved,records:[bad]})).toThrow();
    expect(apply).toHaveBeenCalledTimes(1);
    await fixture.coordinator.close();
  });
  it("shares owned request history without freezing caller data or hiding lifecycle changes", async()=>{
    const fixture=createFixture(),subject={question:"Continue?",details:Array.from({length:1000},(_,id)=>({id,text:"original"}))};
    const opened=await fixture.coordinator.open(openInput({subject}));
    if(opened.status!=="opened")throw new Error("Expected opened request");
    const before=fixture.coordinator.checkpoint();
    subject.details[0]!.text="changed";
    expect(Object.isFrozen(subject)).toBe(false);
    const unchanged=fixture.coordinator.checkpoint();
    expect(unchanged.records[0]!.request).toBe(before.records[0]!.request);
    expect((before.records[0]!.request.subject as typeof subject).details[0]!.text).toBe("original");
    expect((await fixture.coordinator.submit(submission({request:opened.pending.request,submissionId:"owned-answer"}))).status).toBe("accepted_for_resolution");
    await opened.completion;
    const after=fixture.coordinator.checkpoint();
    expect(after.records[0]!.request).toBe(before.records[0]!.request);
    expect(before.records[0]!.settlement).toBeNull();
    expect(after.records[0]!.settlement).toMatchObject({status:"resolved"});
    expect(fixture.coordinator.checkpoint().records[0]!.settlement).toBe(after.records[0]!.settlement);
    const restored=RunInteractionCoordinator.restore(fixture.dependencies,after);
    expect(restored.checkpoint()).toEqual(after);
    await fixture.coordinator.close();await restored.close();
  });
  it.each(["submission", "application", "outcome"] as const)("restores the exact %s position without replaying an unknown application", async crash => {
    let saved!: RunInteractionCheckpoint;
    let coordinator!: RunInteractionCoordinator;
    const apply = vi.fn((input: {resolution: unknown}) => input.resolution);
    const fixture = createFixture({onChanged: async () => {
      saved = coordinator.checkpoint();
      const record = saved.records[0]!;
      if ((crash === "submission" && record.submission !== null) ||
          (crash === "application" && record.applicationStarted) ||
          (crash === "outcome" && record.outcome !== null)) throw new Error("worker acknowledgement lost");
    }}, apply);
    coordinator = fixture.coordinator;
    const opened = await coordinator.open(openInput());
    if (opened.status !== "opened") throw new Error("Expected opened request");
    const input = submission({request: opened.pending.request, submissionId: "saved-answer"});
    if (crash === "submission") await expect(coordinator.submit(input)).rejects.toBeInstanceOf(RunCommitError);
    else expect((await coordinator.submit(input)).status).toBe("accepted_for_resolution");
    await expect(opened.completion).rejects.toBeInstanceOf(RunCommitError);
    const callsBefore = apply.mock.calls.length;
    const resumed = RunInteractionCoordinator.restore({...fixture.dependencies, onChanged: async () => {}}, saved);
    if (crash === "application") {
      expect(resumed.getRecoveryIssues()).toEqual([{request: input.request, application: saved.records[0]!.application,
        code: "interaction_application_unconfirmed"}]);
      const application=saved.records[0]!.application!;
      await expect(resumed.observeUnconfirmedApplication(application)).resolves.toEqual({
        status:"unknown",application,reason:"original_protocol_has_no_observation"});
      await expect(resumed.observeUnconfirmedApplication({...application,owner:"other"})).rejects.toThrow(/original/);
      await expect(resumed.activateRestored()).rejects.toThrow("reconciled");
      expect(apply).toHaveBeenCalledTimes(0);
      await resumed.cancelAll("cancel-interrupted");
    } else {
      expect(resumed.getRecoveryIssues()).toEqual([]);
      await resumed.activateRestored();
      expect(await resumed.completion(input.request)).toMatchObject({status: "resolved", applicationValue: input.payload});
      expect(apply).toHaveBeenCalledTimes(crash === "submission" ? 1 : callsBefore);
      expect((await resumed.submit(input)).status).toBe("duplicate_identical");
      expect(resumed.checkpoint().records[0]!.request).toEqual(saved.records[0]!.request);
      expect(resumed.checkpoint().nextApplication).toBe(2);
    }
  });

  it("waits for submission persistence before acknowledging or applying the answer", async () => {
    let release!: () => void;
    let entered!: () => void;
    const waiting = new Promise<void>(resolve => {entered = resolve;});
    const held = new Promise<void>(resolve => {release = resolve;});
    const apply = vi.fn((input: {resolution: unknown}) => input.resolution);
    const fixture = createFixture({onChanged: async () => {entered(); await held;}}, apply);
    const opened = await fixture.coordinator.open(openInput());
    if (opened.status !== "opened") throw new Error("Expected opened request");
    let acknowledged = false;
    const accepted = fixture.coordinator.submit(submission({request: opened.pending.request, submissionId: "answer"}))
      .then(value => {acknowledged = true; return value;});
    await waiting;
    expect(acknowledged).toBe(false);
    expect(apply).not.toHaveBeenCalled();
    release();
    expect((await accepted).status).toBe("accepted_for_resolution");
    expect((await opened.completion).status).toBe("resolved");
  });

  it("restores an unanswered request with its original identity and expiry", async () => {
    const fixture = createFixture();
    const opened = await fixture.coordinator.open(openInput());
    if (opened.status !== "opened") throw new Error("Expected opened request");
    const saved = fixture.coordinator.checkpoint();
    const restored = RunInteractionCoordinator.restore(fixture.dependencies, saved);
    expect(restored.checkpoint()).toEqual(saved);
    expect(restored.getPendingProjections()).toEqual(fixture.coordinator.getPendingProjections());
    await restored.activateRestored();
    await expect(restored.activateRestored()).rejects.toThrow("already activated");
    await restored.cancelAll("cancel");
    expect(await restored.completion(opened.pending.request)).toMatchObject({status: "cancelled"});
    await fixture.coordinator.close();
  });

  it("distinguishes no submission from an accepted submission cancelled before resolution", async () => {
    for (const received of [false, true]) {
      const facts: ExecutionFlowObservation[] = [];
      const fixture = createFixture();
      const opened = (await fixture.coordinator.open(openInput({executionFlow: {observer: {observe: fact => {facts.push(fact);}}}})));
      if (opened.status !== "opened") throw new Error("Expected opened interaction");
      const submitted = received ? fixture.coordinator.submit(submission({request: opened.pending.request, submissionId: "accepted"})) : null;
      await fixture.coordinator.cancelAll("cancel");
      await submitted;
      expect((await opened.completion).status).toBe("cancelled");
      const receipts = facts.filter(fact => fact.kind === "constraint" && fact.checkId === "submission_receipt");
      expect(receipts).toHaveLength(1);
      expect(receipts[0]).toMatchObject({disposition: received ? "passed" : "not_evaluated"});
      expect(facts.some(fact => fact.kind === "material" && fact.name === "Interaction settlement")).toBe(true);
      expect(facts.some(fact => fact.kind === "material" && fact.name === "Interaction submission receipt")).toBe(received);
    }
  });
  it("rejects stale, wrong-subject, duplicate-conflicting, and late submissions", async () => {
    const fixture = createFixture();
    expect(fixture.coordinator.getAvailabilitySnapshot(
      { owner: "test-owner", kind: "question", revision: "1" },
      1,
    )).toMatchObject({
      revision: 0,
      activeCount: 0,
      protocolAvailable: true,
      hasCapacity: true,
    });
    const opened = (await fixture.coordinator.open(openInput()));
    expect(opened.status).toBe("opened");
    if (opened.status !== "opened") return;
    expect(fixture.coordinator.getAvailabilitySnapshot(
      opened.pending.request.protocol,
      1,
    )).toMatchObject({
      revision: 1,
      activeCount: 1,
      hasCapacity: false,
    });

    expect(await fixture.coordinator.submit(submission({
      request: { ...opened.pending.request, requestVersion: 2 },
      submissionId: "stale-version",
    }))).toMatchObject({ status: "rejected", code: "interaction_version_stale" });
    expect(await fixture.coordinator.submit(submission({
      request: {
        ...opened.pending.request,
        subject: { ...opened.pending.request.subject, id: "wrong-subject" },
      },
      submissionId: "wrong-subject",
    }))).toMatchObject({ status: "rejected", code: "interaction_not_pending" });

    const first = await fixture.coordinator.submit(submission({
      request: opened.pending.request,
      submissionId: "submission-1",
    }));
    const duplicate = await fixture.coordinator.submit(submission({
      request: opened.pending.request,
      submissionId: "submission-1",
    }));
    const conflict = await fixture.coordinator.submit(submission({
      request: opened.pending.request,
      submissionId: "submission-1",
      contentDigest: "sha256:different",
    }));
    expect(first.status).toBe("accepted_for_resolution");
    expect(duplicate.status).toBe("duplicate_identical");
    expect(conflict).toMatchObject({
      status: "rejected",
      code: "interaction_submission_conflict",
    });
    expect((await opened.completion).status).toBe("resolved");
    expect(fixture.coordinator.getAvailabilitySnapshot(
      opened.pending.request.protocol,
      1,
    )).toMatchObject({
      revision: 2,
      activeCount: 0,
      hasCapacity: true,
    });
    expect(await fixture.coordinator.submit(submission({
      request: opened.pending.request,
      submissionId: "late-submission",
    }))).toMatchObject({ status: "rejected", code: "interaction_not_pending" });
  });

  it("accepts transport before rejecting an ineligible responder semantically", async () => {
    const fixture = createFixture();
    const opened = (await fixture.coordinator.open(openInput()));
    if (opened.status !== "opened") throw new Error("Expected an opened Interaction.");

    expect((await fixture.coordinator.submit(submission({
      request: opened.pending.request,
      submissionId: "wrong-responder",
      payload: { actorId: "ineligible", answer: "yes" },
    }))).status).toBe("accepted_for_resolution");
    expect(await opened.completion).toMatchObject({
      status: "failed",
      owner: "test-owner",
      code: "interaction_submission_invalid",
    });
  });

  it("settles expiry, cancellation, invalidation, unavailability, and post-Run closure exactly", async () => {
    const expiring = createFixture();
    const expired = (await expiring.coordinator.open(openInput({
      expiresAt: "2026-08-14T00:00:00.001Z",
    })));
    if (expired.status !== "opened") throw new Error("Expected expiring Interaction.");
    expect(await expired.completion).toMatchObject({
      status: "expired",
      code: "interaction_expired",
    });

    const cancelling = createFixture();
    const cancelled = (await cancelling.coordinator.open(openInput()));
    if (cancelled.status !== "opened") throw new Error("Expected cancellable Interaction.");
    await cancelling.coordinator.cancelAll("cancel-request-1");
    expect(await cancelled.completion).toMatchObject({
      status: "cancelled",
      code: "interaction_cancelled",
    });

    const invalidating = createFixture();
    const invalidated = (await invalidating.coordinator.open(openInput()));
    if (invalidated.status !== "opened") throw new Error("Expected invalidatable Interaction.");
    expect(await invalidating.coordinator.invalidate(
      invalidated.pending.request,
      "subject_revision_stale",
    )).toBe(true);
    expect(await invalidated.completion).toMatchObject({
      status: "invalidated",
      code: "subject_revision_stale",
    });

    const unavailable = createFixture();
    expect((await unavailable.coordinator.open(openInput({
      protocol: { owner: "missing", kind: "question", revision: "1" },
    })))).toMatchObject({
      status: "unavailable",
      code: "interaction_protocol_unavailable",
    });
    await unavailable.coordinator.close();
    expect((await unavailable.coordinator.open(openInput()))).toMatchObject({
      status: "unavailable",
      code: "interaction_run_settled",
    });
  });
});
