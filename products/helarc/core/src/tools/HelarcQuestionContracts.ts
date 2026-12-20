import type { ToolJsonObject } from "@agent-anything/tools/catalog";

function objectSchema(required: readonly string[], properties: Readonly<Record<string, ToolJsonObject>>): ToolJsonObject {
  return Object.freeze({type: "object", additionalProperties: false, required: Object.freeze([...required]), properties: Object.freeze({...properties})});
}

export const HELARC_QUESTION_FIELDS = {
      type: "array",
      minItems: 1,
      maxItems: 4,
      items: objectSchema(["id", "prompt", "allow_multiple"], {
        id: { type: "string", minLength: 1, maxLength: 128 },
        prompt: { type: "string", minLength: 1, maxLength: 4_096 },
        options: {
          type: "array",
          minItems: 1,
          maxItems: 8,
          items: objectSchema(["label", "description"], {
            label: { type: "string", minLength: 1, maxLength: 256 },
            description: { type: "string", minLength: 1, maxLength: 1_024 },
          }),
        },
        allow_multiple: { type: "boolean" },
      }),
    } satisfies ToolJsonObject;
export const HELARC_ANSWER_FIELDS = {
      type: "array",
      minItems: 1,
      maxItems: 4,
      items: objectSchema(["question_id", "selected_labels", "text"], {
        question_id: { type: "string", minLength: 1, maxLength: 128 },
        selected_labels: {
          type: "array",
          maxItems: 8,
          items: { type: "string", minLength: 1, maxLength: 256 },
        },
        text: { anyOf: [{ type: "string" }, { type: "null" }] },
      }),
    } satisfies ToolJsonObject;

const requestRef = {type: "string", minLength: 1, maxLength: 1024};
const factRef = {type: "string", minLength: 1, maxLength: 1024};
const answered = objectSchema(["status", "request_ref", "answers"], {
  status: {const: "answered"}, request_ref: requestRef, answers: HELARC_ANSWER_FIELDS,
});
const closed = objectSchema(["status", "request_ref", "reason"], {
  status: {const: "closed"}, request_ref: requestRef, reason: {type: "string", minLength: 1, maxLength: 256},
});

// Definitions are not admissions. Only a combination able to honor the complete promise may expose them.
export const HELARC_REGISTERABLE_QUESTION_CONTRACT = Object.freeze({
  name: "AskUserQuestion", revision: "2",
  description: "Ask for clarification. Use answered to wait for the answers, or registered to return the question reference while independent work continues. Registration is not an answer or an approval.",
  inputSchema: objectSchema(["questions", "return_when"], {
    questions: HELARC_QUESTION_FIELDS, return_when: {type: "string", enum: ["answered", "registered"]},
  }),
  outputSchema: {oneOf: [answered, closed, objectSchema(["status", "request_ref"], {
    status: {const: "registered"}, request_ref: requestRef,
  })]} satisfies ToolJsonObject,
});

export const HELARC_AWAIT_ANSWER_CONTRACT = Object.freeze({
  name: "AwaitUserAnswer", revision: "1",
  description: "Wait for an existing clarification using its exact reference. This does not open another question. If the answer was delivered earlier, the result refers to its source.",
  inputSchema: objectSchema(["request_ref"], {request_ref: requestRef}),
  outputSchema: {oneOf: [answered, closed, objectSchema(["status", "request_ref", "source_ref"], {
    status: {const: "previously_delivered"}, request_ref: requestRef, source_ref: factRef,
  })]} satisfies ToolJsonObject,
});
