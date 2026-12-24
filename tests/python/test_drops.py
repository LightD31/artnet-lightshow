"""The learned half of the drop detector: its table, its features, its picks."""

import types
import unittest

from support import needs_numpy


@needs_numpy
class DropModel(unittest.TestCase):
    def test_the_model_matches_the_columns_the_code_computes(self):
        """A column added or moved without retraining would feed every tree the
        wrong number, and nothing else would notice."""
        import numpy as np
        from analysis import drops
        rng = np.random.default_rng(1)
        times = np.arange(0, 120, 0.02)
        curve = lambda: rng.random(times.size)  # noqa: E731
        features = types.SimpleNamespace(times=times, n_frames=times.size, rms=curve(), flux=curve(),
                                         centroid=curve(), percussive_onset=curve())
        bands = {name: types.SimpleNamespace(raw=curve()) for name in drops._BAND_CURVES}
        rows, names = drops.describe(features, bands, np.arange(0, 118, 2.0))
        model = drops.load_model()
        self.assertEqual(names, model['columns'])
        self.assertEqual(rows.shape, (59, len(names)))
        scores = drops.score(rows)
        self.assertTrue(np.all((scores > 0) & (scores < 1)))

    def test_every_tree_ends_in_a_leaf_within_its_depth(self):
        import numpy as np
        from analysis import drops
        model = drops.load_model()
        for feature, threshold, left, right, value in model['trees']:
            reached = np.zeros(1, dtype=int)
            for _ in range(model['depth']):
                reached = np.unique(np.concatenate([left[reached], right[reached]]))
            np.testing.assert_array_equal(left[reached], reached)
            np.testing.assert_array_equal(right[reached], reached)

    def test_one_drop_a_phrase_the_best_one(self):
        import numpy as np
        from analysis import drops
        downbeats = np.arange(0, 80, 2.0)
        scores = np.zeros(40)
        scores[[10, 12, 24]] = (0.5, 0.9, 0.4)
        self.assertEqual(drops.pick(downbeats, scores, 0.3), [12, 24])

    def test_a_track_without_phrases_is_left_to_the_rules(self):
        import numpy as np
        from analysis import drops
        features = types.SimpleNamespace(times=np.arange(0, 20, 0.02), n_frames=1000)
        self.assertIsNone(drops.describe(features, {}, np.arange(0, 20, 2.0)))


if __name__ == '__main__':
    unittest.main()
