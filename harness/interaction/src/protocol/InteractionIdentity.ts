import type { InteractionProtocolRef, InteractionRequestRef } from "./InteractionProtocol.js";

// These are local lookup keys, never public handles, persisted IDs or authority.
export function interactionProtocolKey(ref: InteractionProtocolRef): string {
  return JSON.stringify([ref.owner, ref.kind, ref.revision]);
}

function lineage(ref: InteractionRequestRef): readonly string[] {
  return [ref.protocol.owner, ref.protocol.kind, ref.protocol.revision, ref.id,
    ref.subject.owner, ref.subject.kind, ref.subject.id, ref.subject.revision];
}

export function interactionLineageKey(ref: InteractionRequestRef): string {
  return JSON.stringify(lineage(ref));
}

export function interactionRequestKey(ref: InteractionRequestRef): string {
  return JSON.stringify([...lineage(ref), ref.requestVersion]);
}
