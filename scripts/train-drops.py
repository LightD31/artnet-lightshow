"""
Train the drop detector (src/analysis/drops.py) and write drop_model.json.

    python scripts/eval-dynamics.py --tracks 150      # fetches and caches the tracks
    python scripts/train-drops.py                     # cross-validates, then writes the model
    python scripts/train-drops.py --check             # cross-validates only

It trains on the `tune` split that eval-dynamics.py has cached and never opens
`test`. The figures it prints are cross-validated by track: each is scored by
a model that has not seen it.

The drops it learns from are marked in Raveform (Kim et al., CC BY 4.0,
huggingface.co/datasets/taejunkim/raveform). The Harmonix Set (Nieto et al.,
MIT) gives it music with none. Neither the audio nor the annotations are in
this repository; the model is a table of thresholds.
"""

import argparse
import importlib.util
import json
import pickle
import sys
from pathlib import Path

import numpy as np

ROOT = Path(__file__).resolve().parents[1]
sys.path.insert(0, str(ROOT / 'src'))

from analysis import drops  # noqa: E402
from analysis.config import DEFAULT  # noqa: E402

FOLDS = 5
TREES = dict(max_iter=150, max_depth=3, learning_rate=0.06, l2_regularization=5, random_state=0)


def evaluation():
    spec = importlib.util.spec_from_file_location('eval_dynamics', ROOT / 'scripts' / 'eval-dynamics.py')
    module = importlib.util.module_from_spec(spec)
    spec.loader.exec_module(module)
    return module


def cached_tracks(ev):
    key = ev.stage_key()
    for dataset, candidates in (('raveform', ev.raveform_candidates), ('harmonix', ev.harmonix_candidates)):
        for candidate in candidates('tune', 7):
            store = ev.EVAL / dataset / 'stages' / f'{candidate["id"]}.{key}.pkl'
            if not store.exists():
                continue
            _, frames, bands, grid = pickle.loads(store.read_bytes())
            described = drops.describe(frames, bands, grid.downbeats)
            marked = ev.raveform_reference(candidate['track'])[0] if dataset == 'raveform' else []
            track = {'dataset': dataset, 'marked': marked, 'rows': None,
                     'beat': 60.0 / candidate['track']['average_bpm'] if marked else None}
            if described:
                downbeats = np.asarray(grid.downbeats, dtype=float)
                bar = drops.bar_length(downbeats)
                labels = np.zeros(downbeats.size)
                for t in marked:
                    i = int(np.argmin(np.abs(downbeats - t)))
                    labels[i] = abs(downbeats[i] - t) < bar / 2
                track.update(rows=described[0], names=described[1], labels=labels, downbeats=downbeats)
            yield track


def fit(tracks):
    from sklearn.ensemble import HistGradientBoostingClassifier
    model = HistGradientBoostingClassifier(**TREES)
    return model.fit(np.vstack([t['rows'] for t in tracks]), np.concatenate([t['labels'] for t in tracks]))


def export(model, names):
    """The fitted trees as plain columns, a leaf pointing at itself."""
    trees = []
    for (tree,) in model._predictors:
        nodes = tree.nodes
        own = np.arange(nodes.size)
        leaf = nodes['is_leaf'].astype(bool)
        trees.append([
            np.where(leaf, 0, nodes['feature_idx']).astype(int).tolist(),
            [round(float(v), 7) for v in np.where(leaf, 0.0, nodes['num_threshold'])],
            np.where(leaf, own, nodes['left']).astype(int).tolist(),
            np.where(leaf, own, nodes['right']).astype(int).tolist(),
            [round(float(v), 6) for v in np.where(leaf, nodes['value'], 0.0)],
        ])
    return {
        'trainedOn': 'Raveform (CC BY 4.0) and Harmonix Set (MIT) annotations; see scripts/train-drops.py',
        'columns': names, 'depth': TREES['max_depth'], 'base': round(float(model._baseline_prediction.ravel()[0]), 6),
        'trees': trees,
    }


def report(ev, tracks, scores, threshold):
    marked = found = hit = pop = pop_hit = 0
    for track, scored in zip(tracks, scores):
        times = [] if scored is None else track['downbeats'][drops.pick(track['downbeats'], scored, threshold)]
        if track['dataset'] == 'raveform':
            marked += len(track['marked'])
            found += len(times)
            hit += ev.hits(track['marked'], times, track['beat'])
        else:
            pop += 1
            pop_hit += len(times) > 0
    f, precision, recall = ev.f_measure(hit, found, marked)
    print(f'  threshold {threshold:.2f}: F {f:.3f}, precision {precision:.3f}, recall {recall:.3f}; '
          f'{pop_hit} of {pop} tracks without drops given one')


def main():
    parser = argparse.ArgumentParser(description=__doc__, formatter_class=argparse.RawDescriptionHelpFormatter)
    parser.add_argument('--check', action='store_true', help='cross-validate without writing the model')
    args = parser.parse_args()
    ev = evaluation()
    tracks = list(cached_tracks(ev))
    usable = [t for t in tracks if t['rows'] is not None]
    if not usable:
        print('no cached tracks: run scripts/eval-dynamics.py first', file=sys.stderr)
        return 1
    print(f'{len(tracks)} tracks, {len(usable)} long enough, {sum(len(t["marked"]) for t in tracks)} marked drops')
    scores = {}
    for fold in range(FOLDS):
        model = export(fit([t for i, t in enumerate(usable) if i % FOLDS != fold]), usable[0]['names'])
        model = {**model, 'trees': [tuple(np.asarray(c) for c in tree) for tree in model['trees']]}
        for i, track in enumerate(usable):
            if i % FOLDS == fold:
                scores[id(track)] = drops.score(track['rows'], model)
    print('cross-validated:')
    for threshold in sorted({0.1, 0.2, 0.3, 0.4, 0.5, DEFAULT.dynamics.drop_proper_score}):
        report(ev, tracks, [scores.get(id(t)) for t in tracks], threshold)
    if not args.check:
        model = export(fit(usable), usable[0]['names'])
        Path(drops.MODEL_FILE).write_text(json.dumps(model, separators=(',', ':')) + '\n', encoding='utf-8')
        print(f'wrote {drops.MODEL_FILE}')
    return 0


if __name__ == '__main__':
    sys.exit(main())
