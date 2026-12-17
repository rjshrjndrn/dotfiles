# Run with kitty's python: kitty +launch kitty/tests/test_zen_toggle.py
import os
import sys
import unittest

sys.path.insert(0, os.path.join(os.path.dirname(__file__), '..', '.config', 'kitty'))
from zen_toggle import zen_spacing


class ZenSpacing(unittest.TestCase):
    def test_off_turns_on_with_10_percent_in_pt(self):
        # 2000px wide, 2px per pt (Retina) -> 200px -> 100pt
        self.assertEqual(zen_spacing(None, 2000, 2.0), ['padding-h=100.0'])

    def test_on_resets_to_default(self):
        self.assertEqual(zen_spacing(100.0, 2000, 2.0), ['padding-h=default'])

    def test_explicit_zero_padding_counts_as_on(self):
        self.assertEqual(zen_spacing(0.0, 2000, 2.0), ['padding-h=default'])

    def test_custom_percent(self):
        self.assertEqual(zen_spacing(None, 1000, 1.0, pct=0.2), ['padding-h=200.0'])


if __name__ == '__main__':
    unittest.main()
