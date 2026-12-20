import {APPROVAL_INTERACTION_PROTOCOL,SINGLE_ANSWER_APPROVAL_PROTOCOL} from "@agent-anything/permission";
import {HELARC_CLARIFICATION_PROTOCOL} from "@agent-anything/helarc/interaction";
import type {HostOriginalSubmission} from "@agent-anything/host/transport";

/** Installed human-facing bindings, not all protocols registered by a Run. */
export function humanReplyFamily(p:HostOriginalSubmission["request"]["protocol"]):"approval"|"clarification"|null {
  const matches=(r:typeof p)=>p.owner===r.owner && p.kind===r.kind && p.revision===r.revision;
  if(matches(APPROVAL_INTERACTION_PROTOCOL)||matches(SINGLE_ANSWER_APPROVAL_PROTOCOL))return "approval";
  if(matches(HELARC_CLARIFICATION_PROTOCOL))return "clarification";
  return null;
}
