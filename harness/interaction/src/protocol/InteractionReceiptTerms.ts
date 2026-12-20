import {fail, strictRecord, token} from "../contract/InteractionContractValidation.js";

/** Applies to one request version. The cutoff, if any, is the request's original expiresAt. */
export interface InteractionReceiptTerms {
  readonly answers: "single" | "protocol_defined";
  readonly deadline: {readonly kind: "none"} | {readonly kind: "trusted_receipt_before"; readonly clockId: string};
}

export function snapshotInteractionReceiptTerms(value: InteractionReceiptTerms, expiresAt: string | null): InteractionReceiptTerms {
  const path = "InteractionRequest.receiptTerms";
  strictRecord(value, path, ["answers","deadline"]);
  if (value.answers !== "single" && value.answers !== "protocol_defined") {
    return fail("interaction_contract_invalid","Unknown answer cardinality.",path);
  }
  strictRecord(value.deadline, path+".deadline", ["kind","clockId"]);
  if (value.deadline.kind === "none" && expiresAt === null) {
    strictRecord(value.deadline, path+".deadline", ["kind"]);
    return Object.freeze({answers: value.answers, deadline: Object.freeze({kind: "none"})});
  }
  if (value.deadline.kind === "trusted_receipt_before" && expiresAt !== null) {
    return Object.freeze({answers: value.answers, deadline: Object.freeze({kind: "trusted_receipt_before",
      clockId: token(value.deadline.clockId,path+".deadline.clockId")})});
  }
  return fail("interaction_contract_invalid","The receipt deadline must agree with the original cutoff.",path);
}
