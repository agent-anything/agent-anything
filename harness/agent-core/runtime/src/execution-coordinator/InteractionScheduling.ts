import type {InteractionRequestRef} from "@agent-anything/interaction/protocol";

export interface InteractionScheduleTarget {
  readonly runId: string;
  readonly request: InteractionRequestRef;
}

/** Schedule notifications, never receipt validity, authorization or business outcomes. */
export interface InteractionScheduling {
  enqueueInterpretation(target: InteractionScheduleTarget, run: () => Promise<void>): void;
  armDeadline(target: InteractionScheduleTarget, expiresAt: string, due: () => Promise<void>): () => void;
}

export function systemInteractionScheduling(now: () => string): InteractionScheduling {
  return {
    enqueueInterpretation: (_target, run) => queueMicrotask(() => { void run(); }),
    armDeadline(_target, expiresAt, due) {
      const end = Date.parse(expiresAt);
      const maxDelay = 2_147_483_647;
      let timer: ReturnType<typeof setTimeout>;
      const arm = () => {
        const left = end - Date.parse(now());
        timer = setTimeout(left > maxDelay ? arm : () => { void due(); }, Math.max(0, Math.min(left, maxDelay)));
      };
      arm();
      return () => clearTimeout(timer);
    },
  };
}
