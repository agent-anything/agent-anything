interface Registration {
  readonly work: string;
  readonly action: string;
  readonly attempt: string;
}
export interface RegistrationEvidence {
  readonly unattributed: number;
  readonly exchanges: readonly (Registration & {readonly method: "POST" | "GET"})[];
  readonly registrations: readonly Registration[];
}
export function openRegistrationPeer(databasePath: string, controls?: {
  readonly loseFirstReceiptFor?: string;
  readonly withholdObservation?: (work: string) => boolean;
}): Promise<{
  readonly origin: string;
  setWriteReceipt(work:string,mode:"normal"|"lose_first"|"withhold"):void;
  setObservationAvailable(work:string,available:boolean):void;
  holdObservation(work:string):void;
  releaseObservation(work:string):void;
  inspectObservations():readonly (Registration & {readonly receipt:string})[];
  waitForArrival(work:string,signal:AbortSignal):Promise<Registration & {readonly method:"POST"}>;
  waitForRegistration(work:string,signal:AbortSignal):Promise<Registration>;
  inspect(): RegistrationEvidence;
  close(): Promise<void>;
}>;
