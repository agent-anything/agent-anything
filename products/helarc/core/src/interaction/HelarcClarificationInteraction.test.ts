import { describe, expect, it } from "vitest";
import { createHelarcClarificationContribution, snapshotHelarcRegisterableQuestion, snapshotHelarcQuestionResult,
  snapshotHelarcAwaitAnswerInput } from "./HelarcClarificationInteraction.js";

const NOW = "2026-08-21T00:00:00.000Z";

describe("Helarc clarification Interaction", () => {
  it("keeps registration, answers and previous delivery distinct even when an answer arrives immediately",()=>{
    const q=clarification(), ref="q@2";
    expect(()=>snapshotHelarcRegisterableQuestion(q)).toThrow();
    expect(snapshotHelarcRegisterableQuestion({...q,return_when:"registered"}).return_when).toBe("registered");
    const reg={status:"registered",request_ref:ref};
    const answered={status:"answered",request_ref:ref,answers:[{question_id:"scope",selected_labels:[],text:"revision 3"}]};
    expect(snapshotHelarcQuestionResult(reg,"registered",q)).toEqual(reg);
    expect(()=>snapshotHelarcQuestionResult({...reg,answers:[]},"registered",q)).toThrow();
    expect(()=>snapshotHelarcQuestionResult(answered,"registered",q)).toThrow();
    expect(()=>snapshotHelarcQuestionResult(reg,"answered",q)).toThrow();
    expect(snapshotHelarcQuestionResult(answered,"await",q)).toEqual(answered);
    const previous={status:"previously_delivered",request_ref:ref,source_ref:"delivery:accepted"};
    expect(snapshotHelarcQuestionResult(previous,"await",q)).toEqual(previous);
    expect(()=>snapshotHelarcQuestionResult(previous,"answered",q)).toThrow();
    expect(()=>snapshotHelarcQuestionResult({request_ref:ref,answers:answered.answers},"answered",q)).toThrow();
    expect(()=>snapshotHelarcAwaitAnswerInput({...reg,questions:[]})).toThrow();
  });
  it("keeps one exact Tool request correlated through submission and result", () => {
    const contribution = createHelarcClarificationContribution(NOW);
    const protocol = contribution.protocol.protocol;
    const request = protocol.createRequest({
      requestId: "clarification-1",
      requestVersion: 1,
      subject: clarification(),
      subjectRef: {
        owner: "helarc",
        kind: "clarification_tool_call",
        id: "tool-call-1",
        revision: "1",
      },
      correlation: {
        kind: "owner_operation",
        owner: "test",
        operationId: "clarification-test",
        operationRevision: "1",
      },
      parentRunAction: null,
      presentation: clarification(),
      expiresAt: null,
      createdAt: NOW,
    });
    const submission = protocol.validateSubmission(request, {
      answers: [{
        question_id: "scope",
        selected_labels: ["Current package"],
        text: "Include its tests.",
      }],
    });
    const resolution = protocol.resolve({
      request,
      submissionId: "submission-1",
      submission,
      receivedAt: NOW,
    });

    expect(protocol.apply({
      request,
      resolution,
      application: {owner: "helarc", applicationId: "apply-1",
        resolution: {request: request.ref, resolutionId: "resolve-1", resolutionRevision: "1"}},
      resolvedAt: NOW,
    })).toEqual({
      request_ref: "helarc:clarification:clarification-1@1",
      answers: [{
        question_id: "scope",
        selected_labels: ["Current package"],
        text: "Include its tests.",
      }],
    });
    expect(contribution.tool.descriptor.binding).toMatchObject({
      kind: "interaction",
      protocol: { owner: "helarc", kind: "clarification", revision: "1" },
      blockingScope: "run",
    });
  });

  it("rejects answers that do not match the exact active question options", () => {
    const protocol = createHelarcClarificationContribution(NOW).protocol.protocol;
    const request = protocol.createRequest({
      requestId: "clarification-2",
      requestVersion: 1,
      subject: clarification(),
      subjectRef: { owner: "helarc", kind: "clarification_tool_call", id: "tool-call-2", revision: "1" },
      correlation: { kind: "owner_operation", owner: "test", operationId: "clarification-test", operationRevision: "1" },
      parentRunAction: null,
      presentation: clarification(),
      expiresAt: null,
      createdAt: NOW,
    });

    expect(() => protocol.validateSubmission(request, {
      answers: [{ question_id: "scope", selected_labels: ["Unknown"], text: null }],
    })).toThrow("outside the active request");
  });
});

function clarification() {
  return {
    questions: [{
      id: "scope",
      prompt: "Which scope should be changed?",
      options: [{
        label: "Current package",
        description: "Limit the change to the active package.",
      }],
      allow_multiple: false,
    }],
  };
}
