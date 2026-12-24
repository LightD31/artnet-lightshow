"""
Which bar lines are drops, learned from drops people marked.

The rules in dynamics.py measure one step in one energy curve, scaled to the
track's own range. On that scale a pop chorus after a quiet verse looks exactly
like a club drop, and it was called one: 94 % of tracks without a single drop
were given a `proper` one. What tells the two apart is spread over the band and
over the bars either side — the bass leaving and coming back, the top end
climbing beforehand, how long the new level holds — and no one threshold says
it.

So every downbeat is described by how each part of the spectrum differs across
it, over 1 to 16 bars, and a small set of decision trees says how much that
looks like the drops in Raveform and unlike anything in the Harmonix Set. The
trees are a table in drop_model.json, read with numpy: nothing to download, no
GPU, and a few milliseconds a track. scripts/train-drops.py makes it.
"""

import functools
import json
import os

import numpy as np

MODEL_FILE = os.path.join(os.path.dirname(os.path.abspath(__file__)), 'drop_model.json')

#: Fewer downbeats than this and there are no phrases to compare.
MIN_DOWNBEATS = 24
#: Two drops are never closer than a phrase.
MIN_GAP_BARS = 8

_FRAME_CURVES = ('rms', 'flux', 'centroid', 'percussive_onset')
_BAND_CURVES = ('sub', 'bass', 'mid', 'high', 'air')


def _scaled(curve):
    lo, hi = np.percentile(curve, [5, 95])
    return np.clip((curve - lo) / (hi - lo + 1e-9), 0.0, 1.2)


def bar_length(downbeats):
    return float(np.median(np.diff(downbeats)))


def describe(features, bands, downbeats):
    """
    One row per downbeat: (rows, column names), or None for a track too short
    to have phrases.
    """
    downbeats = np.asarray(downbeats, dtype=float)
    if downbeats.size < MIN_DOWNBEATS or features.n_frames == 0:
        return None
    if any(name not in bands for name in _BAND_CURVES):
        return None
    times = features.times
    bar = bar_length(downbeats)
    curves = {name: getattr(features, name) for name in _FRAME_CURVES}
    curves.update({name: bands[name].raw for name in _BAND_CURVES})

    columns, names = [], []
    for name, curve in curves.items():
        total = np.concatenate([[0.0], np.cumsum(_scaled(np.asarray(curve)), dtype=float)])

        def mean(start, end, total=total):
            i = np.clip(np.searchsorted(times, start), 0, times.size - 1)
            j = np.minimum(np.maximum(i + 1, np.searchsorted(times, end)), times.size)
            return (total[j] - total[i]) / (j - i)

        after = {n: mean(downbeats, downbeats + n * bar) for n in (1, 4, 8, 16)}
        before = {n: mean(downbeats - n * bar, downbeats) for n in (1, 4, 8, 16)}
        for label, column in (
                ('after8', after[8]), ('before4', before[4]),
                ('step1', after[1] - before[1]), ('step4', after[4] - before[4]),
                ('step8', after[8] - before[8]), ('step16', after[16] - before[16]),
                # The last bar against the ones before it: the gap before a drop.
                ('gap', before[1] - before[4]),
                # The last phrase against what led to it: a build, or a breakdown.
                ('climb', before[4] - before[16]),
                ('hold', after[16] - after[4])):
            columns.append(column)
            names.append(f'{name}.{label}')
    columns.append(np.minimum(1.0, (downbeats - times[0]) / (16 * bar)))
    names.append('fromStart')
    columns.append(np.full(downbeats.size, np.log(240.0 / bar / 125.0)))
    names.append('tempo')
    columns.append(np.full(downbeats.size, float(np.mean(_scaled(np.asarray(features.percussive_onset))))))
    names.append('percussion')
    # As the trees were trained, so a value sitting on a threshold falls the same way.
    return np.array(columns, dtype=np.float32).T, names


@functools.lru_cache(maxsize=1)
def load_model():
    with open(MODEL_FILE, encoding='utf-8') as handle:
        model = json.load(handle)
    model['trees'] = [tuple(np.asarray(column) for column in tree) for tree in model['trees']]
    return model


def score(rows, model=None):
    """How much each row looks like a drop, 0..1."""
    model = model or load_model()
    total = np.full(rows.shape[0], float(model['base']))
    every = np.arange(rows.shape[0])
    for feature, threshold, left, right, value in model['trees']:
        node = np.zeros(rows.shape[0], dtype=int)
        # A leaf is its own child, so the walk is as long as the tree is deep.
        for _ in range(model['depth']):
            goes_left = rows[every, feature[node]] <= threshold[node]
            node = np.where(goes_left, left[node], right[node])
        total += value[node]
    return 1.0 / (1.0 + np.exp(-total))


def pick(downbeats, scores, threshold):
    """The indices of the drops: the best-scoring bar line of each phrase."""
    downbeats = np.asarray(downbeats, dtype=float)
    # Just under eight bars, or a tempo that breathes would refuse the next phrase.
    gap = MIN_GAP_BARS * bar_length(downbeats) * 0.95
    kept = []
    for i in np.argsort(-scores, kind='stable'):
        if scores[i] < threshold:
            break
        if all(abs(downbeats[i] - downbeats[j]) >= gap for j in kept):
            kept.append(int(i))
    return sorted(kept)
