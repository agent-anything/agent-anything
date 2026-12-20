import {describe, expect, it, vi} from "vitest";
import type {InteractionScheduling} from "../src/execution-coordinator/InteractionScheduling.js";
import {NOW, createFixture, openInput, submission} from "./interaction-fixture.js";

const receiptTerms = {answers: "single", deadline: {kind: "trusted_receipt_before", clockId: "trusted-test-clock"}} as const;
const deadline = Date.parse(NOW) + 10;
const expiresAt = new Date(deadline).toISOString();

function finiteRequestSite() {
  let time = Date.parse(NOW);
  const now = () => new Date(time).toISOString();
  const deadlines = new Map<() => Promise<void>, number>();
  const interpretations: (() => Promise<void>)[] = [];
  const scheduling: InteractionScheduling = {
    enqueueInterpretation: (_target, run) => { interpretations.push(run); },
    armDeadline(_target, at, due) {
      deadlines.set(due, Date.parse(at));
      return () => { deadlines.delete(due); };
    },
  };
  const apply = vi.fn((input: {resolution: unknown}) => input.resolution);
  const {coordinator, protocol} = createFixture({now, scheduling}, apply, receiptTerms);
  return {
    coordinator, apply, now,
    open: () => coordinator.open(openInput({protocol, expiresAt})),
    at: (stamp: number) => { time = stamp; },
    async deliverDue() {
      for (const [due, end] of deadlines) if (end <= time) {
        deadlines.delete(due);
        await due();
      }
    },
    async interpret() { for (const run of interpretations.splice(0)) await run(); },
  };
}

describe("finite requests whose deadline applies at trusted receipt", () => {
  it("honors an accepted receipt even when expiry runs before interpretation", async () => {
    const site = finiteRequestSite();
    try {
      const opened = await site.open();
      if (opened.status !== "opened") throw Error("Expected a finite request");
      site.at(deadline - 1);
      const receipt = await site.coordinator.submit({...submission({request: opened.pending.request, submissionId: "timely"}), receivedAt: site.now()});
      expect(receipt).toMatchObject({status: "accepted_for_resolution", receipt: {recordedAt: site.now()}});
      expect(site.coordinator.checkpoint().records[0]!.resolution).toBeNull();
      site.at(deadline + 1);
      await site.deliverDue();
      expect(site.apply).not.toHaveBeenCalled();
      await site.interpret();
      expect(await opened.completion).toMatchObject({status: "resolved"});
      expect(site.apply).toHaveBeenCalledTimes(1);
      expect(site.coordinator.checkpoint().records[0]!.execution.receipts).toHaveLength(1);
    } finally { site.coordinator.dispose(); }
  });

  it.each([0, 1])("does not accept at deadline + %i ms just because notification has not fired", async offset => {
    const site = finiteRequestSite();
    try {
      const opened = await site.open();
      if (opened.status !== "opened") throw Error("Expected a finite request");
      site.at(deadline + offset);
      const receipt = await site.coordinator.submit({...submission({request: opened.pending.request, submissionId: "late"}), receivedAt: site.now()});
      await site.deliverDue();
      await site.interpret();
      expect(receipt).toMatchObject({status: "rejected", code: "interaction_receipt_deadline_elapsed"});
      expect(await opened.completion).toMatchObject({status: "expired"});
      expect(site.apply).not.toHaveBeenCalled();
    } finally { site.coordinator.dispose(); }
  });
});
