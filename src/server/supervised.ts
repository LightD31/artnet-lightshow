/**
 * The server's side of being supervised (src/supervisor.ts runs it).
 *
 * The supervisor starts the server as a child process with an IPC channel and
 * tells it, through its environment, how it came to be running:
 *
 *   LIGHTSHOW_SUPERVISED=1   there is a supervisor to heartbeat to
 *   LIGHTSHOW_RESTARTS=n     how many times it has had to start the server again
 *   LIGHTSHOW_LAST_EXIT=…    why the run before this one ended (JSON)
 *   LIGHTSHOW_RECOVER=1      this is a restart: put the look back (look-store.ts)
 *
 * The server answers with 'ready' once it is listening and a heartbeat every
 * second after — a server whose main thread stops beating is hung, and the
 * supervisor restarts it — and exits with EXIT_RESTART when it wants starting
 * again (a setting that only applies on a restart), or EXIT_CONFIG when
 * starting again would only fail the same way.
 *
 * The supervisor stops it with a 'stop' message rather than a signal (on
 * Windows a signal from another process is an immediate kill, with no
 * blackout), and a server whose supervisor has gone — killed, crashed, ended
 * from the task manager — stops too, rather than live on holding the port with
 * nothing to start it again.
 */

/** Exit to be started again straight away (EX_TEMPFAIL). */
export const EXIT_RESTART = 75;
/** Exit because the configuration will not let the server start (EX_CONFIG): not restarted. */
export const EXIT_CONFIG = 78;

export interface LastExit {
  code: number | null;
  signal: string | null;
  /** In words: 'crashed with exit code 1', 'stopped responding'… */
  reason: string;
  at: string;
  /** Somebody asked for the restart; it did not crash. */
  asked?: boolean;
  /** Crashes in a row, this one included: a run that lasts a minute starts the count again. */
  inARow?: number;
}

export interface Supervision {
  supervised: boolean;
  restarts: number;
  lastExit: LastExit | null;
  /** A restart the look should survive. */
  recovering: boolean;
}

export function supervision(env: NodeJS.ProcessEnv = process.env): Supervision {
  let lastExit: LastExit | null = null;
  try {
    const parsed = env.LIGHTSHOW_LAST_EXIT ? JSON.parse(env.LIGHTSHOW_LAST_EXIT) : null;
    if (parsed && typeof parsed === 'object' && typeof parsed.reason === 'string') lastExit = parsed;
  } catch (_) { /* not from the supervisor */ }
  return {
    supervised: env.LIGHTSHOW_SUPERVISED === '1',
    restarts: Math.max(0, Number(env.LIGHTSHOW_RESTARTS) || 0),
    lastExit,
    recovering: env.LIGHTSHOW_RECOVER === '1',
  };
}

type Send = (message: unknown) => unknown;

/**
 * With a callback, because a write to a supervisor that has just died fails
 * later, not here: without one that failure is an uncaught exception.
 * listenToSupervisor hears that it has gone.
 */
const toSupervisor: Send | undefined = process.send
  ? (message) => process.send?.(message, undefined, undefined, () => {})
  : undefined;

/**
 * Tell the supervisor the server is up, and keep telling it the main thread
 * is alive. A no-op without one.
 */
export function startHeartbeat(send: Send | undefined = toSupervisor, everyMs = 1000): () => void {
  if (!send) return () => {};
  const beat = () => { try { send({ type: 'heartbeat' }); } catch (_) { /* the supervisor is gone */ } };
  try { send({ type: 'ready' }); } catch (_) { /* the supervisor is gone */ }
  const timer = setInterval(beat, everyMs);
  timer.unref();
  return () => clearInterval(timer);
}

/** What the supervisor can say to the server, besides starting it. */
export interface SupervisorHandlers {
  /** Asked to stop: black out and exit. */
  stop: (signal: string) => void;
  /** The channel to the supervisor closed: it is gone. */
  gone: () => void;
}

interface Channel {
  on(event: 'message', fn: (message: unknown) => void): unknown;
  on(event: 'disconnect', fn: () => void): unknown;
  connected?: boolean;
}

/** Listen to the supervisor. A no-op without one. */
export function listenToSupervisor(handlers: SupervisorHandlers,
  channel: Channel | null = process.send ? process as Channel : null): void {
  if (!channel) return;
  channel.on('message', (message) => {
    const m = (message && typeof message === 'object' ? message : {}) as { type?: unknown; signal?: unknown };
    if (m.type === 'stop') handlers.stop(typeof m.signal === 'string' && m.signal ? m.signal : 'SIGTERM');
  });
  // It may have gone while the server was still starting, before anything listened.
  if (channel.connected === false) { handlers.gone(); return; }
  channel.on('disconnect', () => handlers.gone());
}
