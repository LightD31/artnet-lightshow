import type { Supervision } from './supervised.ts';

/**
 * Coming back after a crash, mid-show.
 *
 * A server that starts is disarmed (armed.ts): nobody may be there. One the
 * supervisor starts again seconds after a crash is another matter — the party
 * is still on, and a rig that stays dark until somebody finds the switch is
 * the crash made worse. So it is armed again by itself, but only when all of
 * this holds:
 *
 *  - it crashed or hung; a restart somebody asked for has that somebody there;
 *  - the outputs were armed when it did;
 *  - the look it had is back on stage. Without it the rig would light up on
 *    the default chase, through a blackout too;
 *  - it is not crashing over and over, which would only blink the rig.
 *
 * Every page says so (RecoveryBanner.jsx) until it is dismissed there.
 */

/** This many crashes in a row and the outputs stay off. */
export const MAX_CRASHES = 3;

export interface Recovery {
  /** When the last run ended, and why. */
  at: string;
  reason: string;
  /** Whether the outputs were armed again. */
  rearmed: boolean;
}

export function shouldRearm(supervised: Supervision, { wasArmed, lookBack }: { wasArmed: boolean; lookBack: boolean }): boolean {
  const exit = supervised.lastExit;
  return supervised.recovering && !!exit && !exit.asked && (exit.inARow ?? MAX_CRASHES) < MAX_CRASHES
    && wasArmed && lookBack;
}

let current: Recovery | null = null;

/** The crash this run came back from, for the pages; null on any other start. */
export function recovery(): Recovery | null { return current; }

export function noteRecovery(supervised: Supervision, rearmed: boolean): void {
  const exit = supervised.lastExit;
  current = supervised.recovering && exit && !exit.asked ? { at: exit.at, reason: exit.reason, rearmed } : null;
}
