import { settings, REMOTE_HOST_RE, REMOTE_DIR_RE } from './server/settings.ts';

/**
 * The analyser on another machine: the same worker (analyze.py --worker),
 * started over SSH, so that a computer with a graphics card does the work
 * while a small one runs the show.
 *
 * SSH because it is what the two machines already have: it brings the
 * encryption, the keys and the starting of the process, and the analyser goes
 * when the connection does. Nothing here listens on the network and no
 * password is stored: it only works where `ssh <host>` already logs in by
 * itself. The audio goes down the same connection (cli.py, `bytes`).
 */

export interface RemoteTarget {
  /** As given to ssh: a name from ~/.ssh/config, a host, or user@host. */
  host: string;
  /** The project's folder there, from the home folder unless it starts with /. */
  dir: string;
}

/** The machine the settings name, or null to analyse here. */
export function remoteTarget(): RemoteTarget | null {
  const host = String(settings.get('analysis.remoteHost') || '').trim();
  const dir = String(settings.get('analysis.remoteDir') || '').trim();
  return REMOTE_HOST_RE.test(host) && REMOTE_DIR_RE.test(dir) ? { host, dir } : null;
}

// Never ask for anything (there is nobody to answer), give up on a machine
// that is off within seconds, and notice one that goes away mid-analysis.
const SSH_OPTIONS = ['-T', '-o', 'BatchMode=yes', '-o', 'ConnectTimeout=5', '-o', 'ServerAliveInterval=5', '-o', 'ServerAliveCountMax=3'];

/** The command that runs the worker there; `env` is the analysis settings, all from fixed lists. */
export function workerCommand({ host, dir }: RemoteTarget, env: Record<string, string>): [string, string[]] {
  const vars = Object.entries(env).map(([name, value]) => `${name}=${value}`).join(' ');
  return ['ssh', [...SSH_OPTIONS, '--', host, `cd ${dir} && exec env ${vars} .venv/bin/python src/analyze.py --worker`]];
}

/** The command that says whether the machine is there and set up. */
export function probeCommand({ host, dir }: RemoteTarget): [string, string[]] {
  return ['ssh', [...SSH_OPTIONS, '--', host, `test -x ${dir}/.venv/bin/python`]];
}
