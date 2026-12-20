export interface SharedAcceptancePart {
  readonly owner: string;
  readonly kind: string;
  readonly proposal: unknown;
}
export interface SharedAcceptanceProposal {
  readonly id: string;
  readonly scope: string;
  readonly actor: string;
  readonly parts: readonly SharedAcceptancePart[];
}
export interface SharedAcceptanceReceipt {
  readonly id: string;
  readonly digest: string;
  readonly sequence: number;
  readonly scope: string;
  readonly outcome: "accepted" | "rejected";
  readonly rejection: {readonly owner: string; readonly code: string} | null;
}
export interface SharedDispatchAcquisition {
  readonly receipt: SharedAcceptanceReceipt;
  /** Ephemeral: never reconstructed from a query or an earlier receipt. */
  readonly acquired: boolean;
}
export interface SharedAcceptancePort {
  acquireDispatch?(proposal: SharedAcceptanceProposal): Promise<SharedDispatchAcquisition>;
  accept(proposal: SharedAcceptanceProposal): Promise<SharedAcceptanceReceipt>;
  query(id: string): Promise<SharedAcceptanceReceipt | null>;
}

export async function acquireSharedDispatch(port:SharedAcceptancePort,proposal:SharedAcceptanceProposal):Promise<SharedAcceptanceReceipt>{
  if(!port.acquireDispatch)throw new TypeError("dispatch_acquisition_unavailable");
  const {receipt,acquired}=await port.acquireDispatch(proposal);
  if(receipt.outcome==="accepted"&&!acquired)throw new TypeError("dispatch_already_committed");
  return receipt;
}
