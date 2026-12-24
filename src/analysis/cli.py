"""
Command line and worker entry points.

Three ways in:

    python src/analyze.py <file|url> [--target-duration S] [--report out.html]
        One-shot analysis to stdout as JSON, optionally also writing a debug
        report next to it.

    python src/analyze.py --worker
        Persistent NDJSON worker. One request per line on stdin, one response
        per line on stdout. This is how the Node server drives it, and it
        exists so the multi-second cost of importing librosa and loading the
        tagger is paid once per server rather than once per track.

    python src/analyze.py --live [--rate 22050]
        Reads raw 32-bit float mono PCM from stdin and writes musical events to
        stdout as NDJSON, as they happen.

stdout is reserved for machine-readable output in every mode. Everything human
goes to stderr — a stray print on stdout corrupts the protocol. The worker and
the one-shot analysis take it for themselves before anything else runs (see
_claim_stdout), so nothing a library does to `sys.stdout` can reach it.
"""

import json
import os
import sys
import tempfile
import time

from .config import DEFAULT
from . import model_adapters, models, pipeline, tagger


def _log(message):
    print(f'[analyze] {message}', file=sys.stderr, flush=True)


# ── Sources ─────────────────────────────────────────────────────────────────

def download(url):
    """Fetch a remote file to a temp path. Returns the path."""
    import urllib.request
    suffix = '.mp3' if '.mp3' in url else '.ogg'
    handle, path = tempfile.mkstemp(suffix=suffix)
    os.close(handle)
    try:
        urllib.request.urlretrieve(url, path)
    except BaseException:
        # The caller never learns the path of a download that failed, so this
        # is the only place that can remove it.
        try:
            os.remove(path)
        except OSError:
            pass
        raise
    return path


def resolve(source):
    """Return (path, should_delete)."""
    if source.startswith('http://') or source.startswith('https://'):
        return download(source), True
    return source, False


# ── Worker ──────────────────────────────────────────────────────────────────

def _claim_stdout():
    """
    Take stdout for the answers alone, and send everything else to stderr.

    Returns a stream on a copy of stdout's file descriptor; from then on
    `sys.stdout`, and descriptor 1 itself, are stderr. A library's print, a
    native library writing to descriptor 1, and a `contextlib.redirect_stdout`
    all end up in the log, and none of them can reach the answers.

    That last one is why this exists. `redirect_stdout` swaps `sys.stdout` for
    the whole process, and the pipeline runs models on threads of their own:
    S-KEY swapped it for a buffer while SongFormer, on another thread, swapped
    it for stderr, and the two put back each other's value. `sys.stdout` was
    left pointing at S-KEY's buffer, every reply after that was written into
    it, and the server waited ten minutes for an analysis that had finished.
    """
    sys.stdout.flush()
    channel = os.fdopen(os.dup(sys.stdout.fileno()), 'w', encoding='utf-8', newline='\n')
    os.dup2(sys.stderr.fileno(), sys.stdout.fileno())
    sys.stdout = sys.stderr
    return channel


def _encode_reply(response):
    """
    One reply line, always valid JSON.

    `json.dumps` writes NaN and Infinity as bare tokens by default, which no
    JSON parser accepts: the Node side would sit on the request until its
    timeout. Anything non-finite that got past the document's own clean-up is
    turned into null here, and if even that fails the reply becomes an error
    rather than an unreadable line.
    """
    from .pipeline import json_safe
    try:
        return json.dumps(json_safe(response), allow_nan=False)
    except (TypeError, ValueError) as exc:
        return json.dumps({'id': response.get('id'),
                           'error': f'result could not be encoded: {exc}'})


def watch_parent():
    """
    Exit when the parent process goes away.

    stdin EOF is the normal shutdown path; this is the safety net for the case
    where the server is SIGKILLed or the terminal is closed, which would
    otherwise leave a worker holding a PyTorch model resident forever.
    """
    import threading

    parent = os.getppid()

    def watcher():
        if os.name == 'nt':
            import ctypes
            kernel32 = ctypes.windll.kernel32
            SYNCHRONIZE = 0x00100000
            WAIT_TIMEOUT = 258
            handle = kernel32.OpenProcess(SYNCHRONIZE, False, parent)
            if not handle:
                os._exit(0)
            try:
                while kernel32.WaitForSingleObject(handle, 2000) == WAIT_TIMEOUT:
                    pass
            finally:
                kernel32.CloseHandle(handle)
        else:
            while True:
                try:
                    os.kill(parent, 0)
                except (ProcessLookupError, PermissionError):
                    break
                time.sleep(2)
        os._exit(0)

    threading.Thread(target=watcher, daemon=True).start()


def worker_loop(out=None):
    """
    Persistent NDJSON worker, answering on `out` (stdout, claimed by main).

    Request:  {"id": <any>, "source": "<path>", "targetDurationSec": <num|null>}
    Response: {"id": <same>, "result": {...}} or {"id": <same>, "error": "..."}

    A request with "bytes": <n> is followed by that many bytes of audio, for a
    worker on another machine than the file: `source` is then only its name.

    One request at a time, in order. The analysis already saturates the CPU
    across BLAS and the thread pools inside it, so serving two at once would
    make both slower and neither would finish first.
    """
    out = out or sys.stdout
    watch_parent()
    _forget_received()
    _warm_up()
    print('[analyzer] worker ready', file=sys.stderr, flush=True)

    # Bytes, since audio may come between the lines.
    requests = getattr(sys.stdin, 'buffer', sys.stdin)
    for line in iter(requests.readline, requests.read(0)):
        line = line.strip()
        if not line:
            continue
        request_id = None
        received = None
        try:
            request = json.loads(line)
            request_id = request.get('id')
            source = request.get('source')
            target = request.get('targetDurationSec')
            if request.get('bytes') is not None:
                source = received = _receive(requests, source, int(request['bytes']))
            if not source:
                response = {'id': request_id, 'error': 'missing source'}
            elif not os.path.isfile(source):
                response = {'id': request_id, 'error': f'File not found: {source}'}
            else:
                response = {'id': request_id,
                            'result': pipeline.analyze(source, target)}
        except Exception as exc:
            import traceback
            traceback.print_exc(file=sys.stderr)
            response = {'id': request_id, 'error': str(exc)}
        finally:
            if received:
                _remove(received)
        if models.gpu_fault():
            # A faulted GPU FFT stays broken for the life of the process. The
            # track has its answer; ask for a fresh worker for the next one.
            response['recycle'] = True
        out.write(_encode_reply(response) + '\n')
        out.flush()


_RECEIVED = 'lightshow-audio-'


def _forget_received(older_than=3600):
    """
    Remove copies left by a worker that was killed mid-track, which happens
    each time the playing track interrupts another. An hour old, so that a
    worker still busy keeps its own.
    """
    folder = tempfile.gettempdir()
    try:
        for name in os.listdir(folder):
            path = os.path.join(folder, name)
            if name.startswith(_RECEIVED) and time.time() - os.path.getmtime(path) > older_than:
                _remove(path)
    except OSError:
        pass


def _receive(stream, name, size):
    """The audio that follows a request, in a temporary file: its path."""
    # Only the ending is kept of the name, for the decoder.
    suffix = os.path.splitext(str(name or ''))[1]
    if not (suffix[1:].isalnum() and len(suffix) <= 6):
        suffix = ''
    handle, path = tempfile.mkstemp(prefix=_RECEIVED, suffix=suffix)
    left = size
    with os.fdopen(handle, 'wb') as out:
        while left > 0:
            chunk = stream.read(min(left, 1 << 20))
            if not chunk:
                break
            out.write(chunk)
            left -= len(chunk)
    if left > 0:
        _remove(path)
        raise EOFError('the audio stopped half way')
    return path


def _remove(path):
    try:
        os.remove(path)
    except OSError:
        pass


def _warm_up():
    """
    Pay the import and model-load costs before the first request arrives.

    librosa and numba in particular JIT on first use; without this the first
    track of the night is several seconds slower than every one after it, and
    that is exactly the track someone is standing there waiting for.

    Then the models, the beat model first: the docs always said the worker
    loaded them at start, and it never did — the first track loaded them
    itself, on the clock. The optional ones follow, from disk only.
    """
    try:
        import numpy as np
        import librosa
        silence = np.zeros(4096, dtype=np.float32)
        librosa.stft(silence, n_fft=1024, hop_length=256)
        librosa.onset.onset_strength(y=silence, sr=22050)
    except Exception as exc:
        _log(f'warm-up skipped: {exc}')
    try:
        loaded = models.warm_up()
        _log(f'models ready: {", ".join(loaded) or "none"} on {models.device()}'
             f'{", in RAM between passes" if models.offloading() else ""}')
    except Exception as exc:
        _log(f'model warm-up skipped: {exc}')
    if DEFAULT.enable_semantics:
        try:
            model_adapters.preload()
        except Exception as exc:
            _log(f'MuQ preload skipped: {exc}')
    if DEFAULT.enable_tagger:
        try:
            tagger.preload()
        except Exception as exc:
            _log(f'tagger preload skipped: {exc}')


# ── Live ────────────────────────────────────────────────────────────────────

def live_loop(rate, block=None):
    """
    Stream raw float32 mono PCM in on stdin, musical events out on stdout.

    The format is deliberately the dumbest one that works: the caller already
    has the samples as floats, and asking it to encode a container just so this
    process can decode it again would add latency to the one mode where latency
    is the whole point.

    Read a hop at a time, as the samples arrive. It used to wait for 4096
    samples, which is 186 ms at 22 kHz before anything was heard, however
    fast the analyser itself was.
    """
    import numpy as np
    from .realtime import StreamingAnalyzer

    analyzer = StreamingAnalyzer(DEFAULT.realtime, sample_rate=rate)
    block = int(block or DEFAULT.realtime.hop_length)
    stream = sys.stdin.buffer
    print(f'[analyzer] live mode at {rate} Hz, {block}-sample reads',
          file=sys.stderr, flush=True)

    pending = b''
    while True:
        raw = stream.read1(block * 4) if hasattr(stream, 'read1') else stream.read(block * 4)
        if not raw:
            break
        # A read ends wherever the pipe did, which need not be on a sample.
        raw = pending + raw
        whole = len(raw) - len(raw) % 4
        raw, pending = raw[:whole], raw[whole:]
        if not raw:
            continue
        samples = np.frombuffer(raw, dtype=np.float32)
        for event in analyzer.push(samples):
            sys.stdout.write(json.dumps(event.to_dict()) + '\n')
        sys.stdout.flush()


# ── One-shot ────────────────────────────────────────────────────────────────

def analyse_once(source, target_duration=None, report_path=None):
    path, temporary = resolve(source)
    try:
        if not os.path.isfile(path):
            raise FileNotFoundError(path)
        document = pipeline.analyze(path, target_duration)
        if report_path:
            write_report(document, path, report_path)
        return document
    finally:
        if temporary and os.path.exists(path):
            os.remove(path)


def write_report(document, audio_path, report_path):
    from . import report as report_mod
    peaks = None
    try:
        import librosa
        samples, _ = librosa.load(audio_path, sr=8000, mono=True)
        peaks = report_mod.waveform_peaks(samples)
    except Exception as exc:
        _log(f'waveform unavailable for the report: {exc}')
    html = report_mod.analysis_to_html(
        document, title=os.path.basename(audio_path), waveform=peaks)
    with open(report_path, 'w', encoding='utf-8') as handle:
        handle.write(html)
    _log(f'report written to {report_path}')


# ── Argument handling ───────────────────────────────────────────────────────

USAGE = """usage:
  analyze.py <file|url> [--target-duration SEC] [--report OUT.html] [--out OUT.json]
  analyze.py --worker
  analyze.py --live [--rate HZ]"""


def main(argv=None):
    argv = list(sys.argv[1:] if argv is None else argv)

    if '--worker' in argv:
        worker_loop(_claim_stdout())
        return 0

    if '--live' in argv:
        rate = DEFAULT.realtime.sample_rate
        if '--rate' in argv:
            rate = int(argv[argv.index('--rate') + 1])
        live_loop(rate)
        return 0

    target_duration, report_path, out_path = None, None, None
    positional = []
    index = 0
    while index < len(argv):
        argument = argv[index]
        if argument == '--target-duration' and index + 1 < len(argv):
            try:
                target_duration = float(argv[index + 1])
            except ValueError:
                json.dump({'error': f'Invalid --target-duration: {argv[index + 1]}'},
                          sys.stdout)
                return 1
            index += 2
            continue
        if argument == '--report' and index + 1 < len(argv):
            report_path = argv[index + 1]
            index += 2
            continue
        if argument == '--out' and index + 1 < len(argv):
            out_path = argv[index + 1]
            index += 2
            continue
        positional.append(argument)
        index += 1

    if not positional:
        json.dump({'error': USAGE}, sys.stdout)
        return 1

    out = _claim_stdout()
    try:
        document = analyse_once(positional[0], target_duration, report_path)
    except Exception as exc:
        json.dump({'error': str(exc)}, out)
        out.flush()
        return 1

    if out_path:
        with open(out_path, 'w', encoding='utf-8') as handle:
            json.dump(document, handle)
        _log(f'analysis written to {out_path}')
    else:
        json.dump(document, out)
    out.flush()
    return 0
