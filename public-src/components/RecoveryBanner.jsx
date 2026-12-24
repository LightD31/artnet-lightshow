import { useState } from 'preact/hooks';
import { pick } from '../state.js';

const KEY = 'lightshow.recovery-seen';
const readSeen = () => { try { return localStorage.getItem(KEY); } catch { return null; } };
const writeSeen = (at) => { try { localStorage.setItem(KEY, at); } catch { /* private mode */ } };

/**
 * The server crashed and came back by itself (src/server/recovery.ts): said on
 * every view, with whether the rig is lit again, until it is dismissed on this
 * device. A later crash is another banner.
 */
export function RecoveryBanner() {
  const { recovery } = pick(['recovery']);
  const [seen, setSeen] = useState(readSeen);
  if (!recovery || seen === recovery.at) return null;
  const at = new Date(recovery.at).toLocaleTimeString([], { hour: '2-digit', minute: '2-digit' });
  return (
    <div class="recovery-banner" role="status">
      <p>
        <strong>The server restarted itself at {at}</strong> ({recovery.reason}).{' '}
        {recovery.rearmed
          ? 'The look is back and the outputs are armed again.'
          : 'The outputs are disarmed: arm them in Perform.'}
      </p>
      <button type="button" class="btn sm" onClick={() => { writeSeen(recovery.at); setSeen(recovery.at); }}>Dismiss</button>
    </div>
  );
}
